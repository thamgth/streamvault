import http from 'node:http';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { analyzeUrl } from './lib/analyzer.js';
import { detectEngines } from './lib/ytdlp.js';
import { DownloadManager } from './lib/downloader.js';
import { SettingsStore, openNativeFolderPicker } from './lib/settings.js';
import {
  createCsrfToken,
  timingSafeEquals,
  isAllowedLocalHost,
  isAllowedOrigin,
  safeFetch,
  validateSafeReferer
} from './lib/security.js';
import {
  sanitizeFilename,
  guessExtensionFromUrlOrMime,
  ensureExtension
} from './lib/utils.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PUBLIC_DIR = path.join(__dirname, 'public');
const DEFAULT_DOWNLOADS_DIR = process.env.STREAMVAULT_DOWNLOADS_DIR
  ? path.resolve(process.env.STREAMVAULT_DOWNLOADS_DIR)
  : path.join(__dirname, 'downloads');
const DEFAULT_DATA_DIR = process.env.STREAMVAULT_DATA_DIR
  ? path.resolve(process.env.STREAMVAULT_DATA_DIR)
  : path.join(__dirname, 'data');
const DEFAULT_BIN_DIR = process.env.STREAMVAULT_BIN_DIR
  ? path.resolve(process.env.STREAMVAULT_BIN_DIR)
  : path.join(__dirname, 'bin');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.ts': 'video/mp2t',
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.wav': 'audio/wav',
  '.vtt': 'text/vtt; charset=utf-8',
  '.srt': 'text/plain; charset=utf-8'
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

async function readJsonBody(req, maxBytes = 64 * 1024) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > maxBytes) {
      throw new Error('Requête trop volumineuse.');
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw.trim()) return {};
  return JSON.parse(raw);
}

function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' https: http: data:; media-src 'self' https: http: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self';"
  );
}

function encodeContentDisposition(filename, inline = false) {
  const safe = sanitizeFilename(filename, 'video.mp4');
  const ascii = safe.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  const utf8 = encodeURIComponent(safe);
  const type = inline ? 'inline' : 'attachment';
  return `${type}; filename="${ascii}"; filename*=UTF-8''${utf8}`;
}

export async function createAppServer(options = {}) {
  const downloadsDir = options.downloadsDir || DEFAULT_DOWNLOADS_DIR;
  const dataDir = options.dataDir || DEFAULT_DATA_DIR;
  const binDir = options.binDir || DEFAULT_BIN_DIR;
  const allowPrivate = Boolean(options.allowPrivate);
  const csrfToken = createCsrfToken();

  let enginesCache = await detectEngines(binDir);
  let enginesCacheTime = Date.now();
  const getEngines = async (force = false) => {
    if (force || Date.now() - enginesCacheTime > 30000) {
      enginesCache = await detectEngines(binDir);
      enginesCacheTime = Date.now();
    }
    return enginesCache;
  };

  const settingsStore = new SettingsStore({
    dataDir,
    defaultDownloadsDir: downloadsDir
  });
  await settingsStore.init();

  const downloadManager = new DownloadManager({
    downloadsDir: settingsStore.data.downloadsDir,
    dataDir,
    getEngines,
    allowPrivate
  });
  await downloadManager.init();

  const sseClients = new Set();
  const broadcastSse = (event, data) => {
    const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const clientRes of sseClients) {
      try {
        clientRes.write(payload);
      } catch {
        sseClients.delete(clientRes);
      }
    }
  };

  downloadManager.on('update', (job) => broadcastSse('job', job));
  downloadManager.on('deleted', (id) => broadcastSse('deleted', { id }));

  const server = http.createServer(async (req, res) => {
    const addr = server.address();
    const expectedPort = typeof addr === 'object' && addr ? addr.port : (options.port || 3847);

    try {
      // Protect against DNS rebinding attacks
      if (!isAllowedLocalHost(req.headers.host, expectedPort)) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Accès refusé (en-tête Host non autorisé).');
        return;
      }

      const urlObj = new URL(req.url || '/', `http://127.0.0.1:${expectedPort}`);
      const pathname = decodeURIComponent(urlObj.pathname);
      const method = (req.method || 'GET').toUpperCase();

      // Mutating API routes require valid loopback Origin + CSRF token
      const isMutatingApi = pathname.startsWith('/api/') && !['GET', 'HEAD', 'OPTIONS'].includes(method);
      if (isMutatingApi) {
        if (!isAllowedOrigin(req.headers.origin, expectedPort)) {
          return sendJson(res, 403, { error: 'Origine non autorisée.' });
        }
        const sentToken = String(req.headers['x-streamvault-token'] || '');
        if (!timingSafeEquals(sentToken, csrfToken)) {
          return sendJson(res, 403, { error: 'Jeton de session invalide. Rechargez la page.' });
        }
      }

      // ---- API routes ----
      if (pathname === '/api/health' && method === 'GET') {
        return sendJson(res, 200, { ok: true, name: 'StreamVault', version: '1.0.0' });
      }

      if (pathname === '/api/status' && method === 'GET') {
        const force = urlObj.searchParams.get('refresh') === '1';
        const engines = await getEngines(force);
        return sendJson(res, 200, {
          name: 'StreamVault',
          version: '1.4.0',
          port: expectedPort,
          downloadsDir: settingsStore.data.downloadsDir,
          binDir,
          activeDownloads: downloadManager.getActiveCount(),
          settings: settingsStore.getPublicState(),
          engines
        });
      }

      if (pathname === '/api/settings' && method === 'GET') {
        return sendJson(res, 200, settingsStore.getPublicState());
      }

      if (pathname === '/api/settings' && method === 'POST') {
        const body = await readJsonBody(req);
        const updated = body.resetDownloadsDir
          ? await settingsStore.resetDownloadsDir()
          : await settingsStore.update({
            downloadsDir: body.downloadsDir,
            askBeforeDownload: body.askBeforeDownload
          });
        downloadManager.setDownloadsDir(updated.downloadsDir);
        return sendJson(res, 200, updated);
      }

      if (pathname === '/api/pick-folder' && method === 'POST') {
        const body = await readJsonBody(req);
        const result = await openNativeFolderPicker(body.initialDir || settingsStore.data.downloadsDir);
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/analyze' && method === 'POST') {
        const body = await readJsonBody(req);
        const targetUrl = String(body.url || '').trim();
        const mode = ['auto', 'direct', 'ytdlp'].includes(body.mode) ? body.mode : 'auto';
        const referer = body.referer ? String(body.referer).trim() : undefined;
        if (!targetUrl) {
          return sendJson(res, 400, { error: 'Veuillez coller une URL valide.' });
        }
        const engines = await getEngines();
        const result = await analyzeUrl(targetUrl, { mode, referer, engines, allowPrivate });
        return sendJson(res, 200, result);
      }

      if (pathname === '/api/proxy-download' && method === 'GET') {
        const targetUrl = String(urlObj.searchParams.get('url') || '').trim();
        const requestedName = String(urlObj.searchParams.get('filename') || '').trim();
        const inline = urlObj.searchParams.get('inline') === '1';
        const referer = validateSafeReferer(urlObj.searchParams.get('referer'));

        if (!targetUrl) {
          return sendJson(res, 400, { error: 'Paramètre url manquant.' });
        }

        const headers = {};
        if (referer) headers.Referer = referer;
        if (req.headers.range) headers.Range = req.headers.range;

        const { response, finalUrl } = await safeFetch(targetUrl, {
          headers,
          timeoutMs: 30000,
          allowPrivate
        });

        if (!response.ok && response.status !== 206) {
          if (response.body) try { await response.body.cancel(); } catch { /* ignore */ }
          return sendJson(res, response.status === 404 ? 404 : 502, {
            error: `Impossible de récupérer la ressource distante (HTTP ${response.status}).`
          });
        }

        const mime = response.headers.get('content-type') || 'application/octet-stream';
        const lowerMime = mime.toLowerCase();
        // Refuse proxying HTML pages as fake video downloads
        if (lowerMime.includes('text/html') && !inline) {
          if (response.body) try { await response.body.cancel(); } catch { /* ignore */ }
          return sendJson(res, 400, {
            error: 'Ce lien renvoie une page HTML et non un fichier vidéo direct.'
          });
        }

        const ext = guessExtensionFromUrlOrMime(finalUrl, mime);
        const filename = requestedName
          ? (path.extname(requestedName) ? sanitizeFilename(requestedName) : ensureExtension(requestedName, ext))
          : sanitizeFilename(decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || `video${ext}`));

        const outHeaders = {
          'Content-Type': mime,
          'Content-Disposition': encodeContentDisposition(filename, inline),
          'X-Content-Type-Options': 'nosniff',
          'Cache-Control': 'no-store'
        };
        const len = response.headers.get('content-length');
        const range = response.headers.get('content-range');
        const acceptRanges = response.headers.get('accept-ranges');
        if (len) outHeaders['Content-Length'] = len;
        if (range) outHeaders['Content-Range'] = range;
        if (acceptRanges) outHeaders['Accept-Ranges'] = acceptRanges;

        res.writeHead(response.status, outHeaders);
        if (!response.body) {
          res.end();
          return;
        }

        const reader = response.body.getReader();
        req.on('close', () => {
          reader.cancel().catch(() => {});
        });
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!res.write(Buffer.from(value))) {
            await new Promise((resolve) => res.once('drain', resolve));
          }
        }
        res.end();
        return;
      }

      if (pathname === '/api/downloads/events' && method === 'GET') {
        res.writeHead(200, {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          Connection: 'keep-alive',
          'X-Content-Type-Options': 'nosniff'
        });
        res.write(`event: snapshot\ndata: ${JSON.stringify(downloadManager.listJobs())}\n\n`);
        sseClients.add(res);
        const keepAlive = setInterval(() => {
          try { res.write(': ping\n\n'); } catch { clearInterval(keepAlive); }
        }, 20000);
        keepAlive.unref();
        req.on('close', () => {
          clearInterval(keepAlive);
          sseClients.delete(res);
        });
        return;
      }

      if (pathname === '/api/downloads' && method === 'GET') {
        return sendJson(res, 200, { jobs: downloadManager.listJobs() });
      }

      if (pathname === '/api/downloads' && method === 'POST') {
        const body = await readJsonBody(req);
        if (body.drmProtected) {
          return sendJson(res, 403, {
            error: 'Ce contenu est protégé par DRM : StreamVault refuse de le télécharger ou de le contourner.'
          });
        }
        const job = await downloadManager.startDownload({
          url: body.url,
          pageUrl: body.pageUrl,
          title: body.title,
          filename: body.filename,
          method: ['direct', 'hls', 'ytdlp'].includes(body.method) ? body.method : 'direct',
          formatId: body.formatId,
          audioOnly: Boolean(body.audioOnly),
          ext: body.ext,
          referer: body.referer,
          targetDir: body.targetDir || undefined
        });
        return sendJson(res, 201, { job });
      }

      const cancelMatch = /^\/api\/downloads\/([a-f0-9-]+)\/cancel$/i.exec(pathname);
      if (cancelMatch && method === 'POST') {
        const job = downloadManager.cancelJob(cancelMatch[1]);
        if (!job) return sendJson(res, 404, { error: 'Téléchargement introuvable.' });
        return sendJson(res, 200, { job });
      }

      const fileMatch = /^\/api\/downloads\/([a-f0-9-]+)\/file$/i.exec(pathname);
      if (fileMatch && method === 'GET') {
        const job = downloadManager.getJob(fileMatch[1]);
        if (!job || job.status !== 'completed' || !downloadManager.isSafeJobFile(job)) {
          return sendJson(res, 404, { error: 'Fichier introuvable ou non terminé.' });
        }
        let stat;
        try {
          stat = await fsp.stat(job.filePath);
        } catch {
          return sendJson(res, 404, { error: 'Le fichier a été déplacé ou supprimé.' });
        }

        const ext = path.extname(job.filePath).toLowerCase();
        const mime = MIME_TYPES[ext] || 'application/octet-stream';
        const inline = urlObj.searchParams.get('inline') === '1';
        const range = req.headers.range;

        if (range) {
          const m = /bytes=(\d*)-(\d*)/.exec(range);
          if (m) {
            const start = m[1] ? Number(m[1]) : 0;
            const end = m[2] ? Math.min(Number(m[2]), stat.size - 1) : stat.size - 1;
            if (start >= 0 && start <= end && end < stat.size) {
              res.writeHead(206, {
                'Content-Type': mime,
                'Content-Range': `bytes ${start}-${end}/${stat.size}`,
                'Accept-Ranges': 'bytes',
                'Content-Length': end - start + 1,
                'Content-Disposition': encodeContentDisposition(job.filename, inline),
                'X-Content-Type-Options': 'nosniff'
              });
              fs.createReadStream(job.filePath, { start, end }).pipe(res);
              return;
            }
          }
        }

        res.writeHead(200, {
          'Content-Type': mime,
          'Content-Length': stat.size,
          'Accept-Ranges': 'bytes',
          'Content-Disposition': encodeContentDisposition(job.filename, inline),
          'X-Content-Type-Options': 'nosniff'
        });
        fs.createReadStream(job.filePath).pipe(res);
        return;
      }

      const revealMatch = /^\/api\/downloads\/([a-f0-9-]+)\/reveal$/i.exec(pathname);
      if (revealMatch && method === 'POST') {
        const job = downloadManager.getJob(revealMatch[1]);
        if (!job || !downloadManager.isSafeJobFile(job)) {
          return sendJson(res, 404, { error: 'Fichier introuvable.' });
        }
        if (process.platform === 'win32') {
          execFile('explorer.exe', [`/select,${job.filePath}`], { windowsHide: false }, () => {});
        } else if (process.platform === 'darwin') {
          execFile('open', ['-R', job.filePath], () => {});
        } else {
          execFile('xdg-open', [path.dirname(job.filePath)], () => {});
        }
        return sendJson(res, 200, { ok: true });
      }

      const delMatch = /^\/api\/downloads\/([a-f0-9-]+)$/i.exec(pathname);
      if (delMatch && method === 'DELETE') {
        const deleteFile = urlObj.searchParams.get('deleteFile') === '1';
        const removed = await downloadManager.deleteJob(delMatch[1], deleteFile);
        if (!removed) return sendJson(res, 404, { error: 'Téléchargement introuvable.' });
        return sendJson(res, 200, { ok: true });
      }

      if (pathname === '/api/open-downloads-folder' && method === 'POST') {
        const activeDir = settingsStore.data.downloadsDir;
        await fsp.mkdir(activeDir, { recursive: true });
        if (process.platform === 'win32') {
          execFile('explorer.exe', [activeDir], { windowsHide: false }, () => {});
        } else if (process.platform === 'darwin') {
          execFile('open', [activeDir], () => {});
        } else {
          execFile('xdg-open', [activeDir], () => {});
        }
        return sendJson(res, 200, { ok: true, downloadsDir: activeDir });
      }

      if (pathname.startsWith('/api/')) {
        return sendJson(res, 404, { error: 'Route API introuvable.' });
      }

      // ---- Static UI files ----
      setSecurityHeaders(res);

      let relPath = pathname === '/' ? '/index.html' : pathname;
      // Normalize and block traversal
      const resolvedPublic = path.resolve(PUBLIC_DIR);
      const targetPath = path.resolve(PUBLIC_DIR, `.${path.normalize(relPath)}`);
      if (!targetPath.startsWith(resolvedPublic + path.sep) && targetPath !== resolvedPublic) {
        res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Interdit.');
        return;
      }

      let stat;
      try {
        stat = await fsp.stat(targetPath);
      } catch {
        // Fallback to index.html for unknown non-asset paths
        if (!path.extname(relPath)) {
          const indexHtml = await fsp.readFile(path.join(PUBLIC_DIR, 'index.html'), 'utf8');
          const injected = indexHtml.replace('__STREAMVAULT_TOKEN__', csrfToken);
          res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
          res.end(injected);
          return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('Fichier introuvable.');
        return;
      }

      if (stat.isDirectory()) {
        res.writeHead(403);
        res.end('Interdit.');
        return;
      }

      const ext = path.extname(targetPath).toLowerCase();
      if (ext === '.html') {
        const html = await fsp.readFile(targetPath, 'utf8');
        const injected = html.replace('__STREAMVAULT_TOKEN__', csrfToken);
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        res.end(injected);
        return;
      }

      const mime = MIME_TYPES[ext] || 'application/octet-stream';
      res.writeHead(200, {
        'Content-Type': mime,
        'Content-Length': stat.size,
        'Cache-Control': 'no-cache'
      });
      fs.createReadStream(targetPath).pipe(res);
    } catch (err) {
      if (res.headersSent) {
        res.end();
        return;
      }
      const message = err?.message || 'Erreur interne du serveur.';
      sendJson(res, 400, { error: message });
    }
  });

  server.on('close', () => {
    for (const clientRes of sseClients) {
      try { clientRes.end(); } catch { /* ignore */ }
    }
    sseClients.clear();
  });

  return { server, downloadManager, csrfToken, getEngines };
}

function openBrowser(url) {
  if (process.platform === 'win32') {
    execFile('cmd.exe', ['/c', 'start', '', url], { windowsHide: true }, () => {});
  } else if (process.platform === 'darwin') {
    execFile('open', [url], () => {});
  } else {
    execFile('xdg-open', [url], () => {});
  }
}

async function startStandalone() {
  const preferredPort = Number(process.env.PORT) || 3847;
  const shouldOpen = process.argv.includes('--open');
  const { server, getEngines } = await createAppServer({ port: preferredPort });

  const tryListen = (port) =>
    new Promise((resolve, reject) => {
      const onError = (err) => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = () => {
        server.off('error', onError);
        resolve(server.address().port);
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(port, '127.0.0.1');
    });

  let actualPort;
  try {
    actualPort = await tryListen(preferredPort);
  } catch (err) {
    if (err.code === 'EADDRINUSE') {
      actualPort = await tryListen(0);
    } else {
      throw err;
    }
  }

  const engines = await getEngines();
  const appUrl = `http://127.0.0.1:${actualPort}`;
  console.log('');
  console.log('  ╔══════════════════════════════════════════════════════╗');
  console.log('  ║  StreamVault — Extracteur & Téléchargeur Vidéo Local ║');
  console.log('  ╚══════════════════════════════════════════════════════╝');
  console.log(`  Interface locale : ${appUrl}`);
  console.log(`  Dossier vidéos   : ${DEFAULT_DOWNLOADS_DIR}`);
  console.log(`  Moteur Node.js   : ${engines.node.version} (HTML5 / HLS / DASH prêts)`);
  console.log(`  Moteur yt-dlp    : ${engines.ytdlp.available ? `✓ ${engines.ytdlp.version} (${engines.ytdlp.location})` : '○ non installé (optionnel — lancez install-engines.bat)'}`);
  console.log(`  Moteur ffmpeg    : ${engines.ffmpeg.available ? `✓ ${engines.ffmpeg.version} (${engines.ffmpeg.location})` : '○ non installé (optionnel — lancez install-engines.bat)'}`);
  console.log('  Sécurité         : écoute uniquement sur 127.0.0.1');
  console.log('  Appuyez sur Ctrl+C pour arrêter le serveur.');
  console.log('');

  if (shouldOpen) {
    openBrowser(appUrl);
  }
}

// Run when invoked directly via `node server.js`
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  startStandalone().catch((err) => {
    console.error('Erreur au démarrage de StreamVault :', err);
    process.exit(1);
  });
}
