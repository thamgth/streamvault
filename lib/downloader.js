import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { safeFetch, readResponseTextWithLimit, validateSafeReferer } from './security.js';
import { parseHlsManifest } from './manifest-parser.js';
import { spawnYtdlpDownload, parseYtdlpProgressLine, killProcessTree } from './ytdlp.js';
import { sanitizeFilename, ensureExtension, guessExtensionFromUrlOrMime, parseContentDispositionFilename } from './utils.js';
import { validateAndEnsureDirectory } from './settings.js';

function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0 || seconds > 86400 * 7) return null;
  const s = Math.round(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

async function getUniqueFilePath(dir, filename) {
  const safe = sanitizeFilename(filename, 'video.mp4');
  const ext = path.extname(safe);
  const stem = ext ? safe.slice(0, -ext.length) : safe;

  let candidate = path.join(dir, safe);
  let counter = 1;
  while (true) {
    try {
      await fsp.access(candidate);
      candidate = path.join(dir, `${stem} (${counter})${ext}`);
      counter += 1;
      if (counter > 999) {
        return path.join(dir, `${stem}_${Date.now()}${ext}`);
      }
    } catch {
      return candidate;
    }
  }
}

export class DownloadManager extends EventEmitter {
  constructor(options) {
    super();
    this.downloadsDir = options.downloadsDir;
    this.dataDir = options.dataDir;
    this.stateFile = path.join(this.dataDir, 'downloads.json');
    this.getEngines = options.getEngines;
    this.allowPrivate = Boolean(options.allowPrivate);
    this.jobs = new Map();
    this.controllers = new Map();
    this.processes = new Map();
    this.tempTags = new Map();
    this.persistTimer = null;
  }

  setDownloadsDir(dir) {
    if (dir && path.isAbsolute(dir)) {
      this.downloadsDir = path.resolve(dir);
    }
  }

  async init() {
    await fsp.mkdir(this.downloadsDir, { recursive: true });
    await fsp.mkdir(this.dataDir, { recursive: true });
    try {
      const raw = await fsp.readFile(this.stateFile, 'utf8');
      const items = JSON.parse(raw);
      if (Array.isArray(items)) {
        for (const item of items) {
          if (!item || !item.id) continue;
          // Jobs that were running before restart are marked interrupted
          if (item.status === 'downloading' || item.status === 'queued' || item.status === 'merging') {
            item.status = 'cancelled';
            item.error = 'Interrompu lors du redémarrage du serveur.';
          }
          this.jobs.set(item.id, item);
        }
      }
    } catch {
      // No saved state yet
    }
  }

  schedulePersist() {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.persistNow().catch(() => {});
    }, 350);
    this.persistTimer.unref();
  }

  async persistNow() {
    const list = this.listJobs().slice(0, 120);
    const tmp = `${this.stateFile}.tmp`;
    await fsp.writeFile(tmp, JSON.stringify(list, null, 2), 'utf8');
    await fsp.rename(tmp, this.stateFile);
  }

  listJobs() {
    return [...this.jobs.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  getActiveCount() {
    let count = 0;
    for (const job of this.jobs.values()) {
      if (job.status === 'queued' || job.status === 'downloading' || job.status === 'merging') {
        count += 1;
      }
    }
    return count;
  }

  getJob(id) {
    return this.jobs.get(id) || null;
  }

  emitUpdate(job, immediate = false) {
    this.emit('update', { ...job });
    if (immediate) {
      this.persistNow().catch(() => {});
    } else {
      this.schedulePersist();
    }
  }

  async _cleanupTaggedPartials(tag, dir) {
    if (!tag) return;
    const baseDir = dir ? path.resolve(dir) : path.resolve(this.downloadsDir);
    try {
      const entries = await fsp.readdir(baseDir);
      for (const name of entries) {
        if (!name.includes(`[${tag}]`)) continue;
        const full = path.resolve(baseDir, name);
        if (!full.startsWith(baseDir + path.sep)) continue;
        try { await fsp.unlink(full); } catch { /* ignore locked file briefly */ }
      }
    } catch { /* ignore */ }
  }

  async startDownload(params) {
    const {
      url,
      title = 'video',
      filename,
      method = 'direct',
      formatId,
      audioOnly = false,
      ext,
      referer,
      pageUrl,
      targetDir
    } = params;

    if (!url || typeof url !== 'string') {
      throw new Error('URL de téléchargement manquante.');
    }

    const destinationDir = targetDir
      ? await validateAndEnsureDirectory(targetDir)
      : await validateAndEnsureDirectory(this.downloadsDir);

    const safeReferer = validateSafeReferer(referer || pageUrl);
    const id = crypto.randomUUID();
    const chosenExt = ext ? String(ext).replace(/^\./, '').toLowerCase() : (audioOnly ? 'mp3' : 'mp4');
    const baseName = sanitizeFilename(filename || title || 'video', 'video');
    const displayName = ensureExtension(baseName, chosenExt);

    const job = {
      id,
      url,
      pageUrl: pageUrl || null,
      title: String(title || displayName).slice(0, 180),
      filename: displayName,
      targetDir: destinationDir,
      filePath: null,
      method,
      audioOnly: Boolean(audioOnly),
      status: 'queued',
      progress: 0,
      downloadedBytes: 0,
      totalBytes: null,
      speedBps: null,
      eta: null,
      segmentsDone: 0,
      segmentsTotal: 0,
      error: null,
      createdAt: Date.now(),
      completedAt: null
    };

    this.jobs.set(id, job);
    const controller = new AbortController();
    this.controllers.set(id, controller);
    this.emitUpdate(job, true);

    // Run asynchronously in background
    this._runJob(job, { formatId, safeReferer, controller }).catch((err) => {
      const wasCancelled = controller.signal.aborted || job.status === 'cancelled';
      if (wasCancelled) {
        job.status = 'cancelled';
        job.error = 'Téléchargement annulé.';
      } else {
        job.status = 'error';
        job.error = err?.message || 'Erreur inconnue pendant le téléchargement.';
      }
      job.speedBps = null;
      job.eta = null;
      const tag = this.tempTags.get(id);
      this.controllers.delete(id);
      this.processes.delete(id);
      this.tempTags.delete(id);
      if (wasCancelled && tag) {
        setTimeout(() => this._cleanupTaggedPartials(tag, job.targetDir), 800).unref();
      }
      this.emitUpdate(job, true);
    });

    return { ...job };
  }

  async _runJob(job, { formatId, safeReferer, controller }) {
    const engines = await this.getEngines();

    if (job.method === 'ytdlp') {
      if (!engines.ytdlp.available) {
        throw new Error('yt-dlp n’est pas installé sur ce PC. Installez-le via install-engines.bat ou choisissez un lien direct.');
      }
      await this._runYtdlpJob(job, engines, { formatId, safeReferer, controller });
    } else if (job.method === 'hls') {
      if (engines.ffmpeg.available) {
        await this._runFfmpegHlsJob(job, engines.ffmpeg.path, { safeReferer, controller });
      } else {
        await this._runNativeHlsJob(job, { safeReferer, controller });
      }
    } else {
      await this._runDirectJob(job, { safeReferer, controller });
    }

    this.controllers.delete(job.id);
    this.processes.delete(job.id);
    this.tempTags.delete(job.id);
  }

  async _runDirectJob(job, { safeReferer, controller }) {
    job.status = 'downloading';
    this.emitUpdate(job, true);

    const headers = {};
    if (safeReferer) headers.Referer = safeReferer;

    const { response, finalUrl } = await safeFetch(job.url, {
      headers,
      timeoutMs: 30000,
      allowPrivate: this.allowPrivate,
      signal: controller.signal
    });

    if (!response.ok) {
      if (response.body) try { await response.body.cancel(); } catch { /* ignore */ }
      throw new Error(`Le serveur distant a répondu HTTP ${response.status}.`);
    }

    const mime = response.headers.get('content-type') || '';
    const cdName = parseContentDispositionFilename(response.headers.get('content-disposition'));
    const guessedExt = guessExtensionFromUrlOrMime(finalUrl, mime);
    const preferredName = cdName || job.filename || `video${guessedExt}`;
    const finalName = path.extname(preferredName) ? sanitizeFilename(preferredName) : ensureExtension(preferredName, guessedExt);

    const filePath = await getUniqueFilePath(job.targetDir || this.downloadsDir, finalName);
    const tmpPath = `${filePath}.part`;
    job.filename = path.basename(filePath);
    job.totalBytes = Number(response.headers.get('content-length')) || null;

    if (!response.body) {
      throw new Error('Réponse vide du serveur distant.');
    }

    const writer = fs.createWriteStream(tmpPath);
    const reader = response.body.getReader();
    let downloaded = 0;
    let lastTick = Date.now();
    let lastBytes = 0;

    try {
      while (true) {
        if (controller.signal.aborted || job.status === 'cancelled') {
          throw new Error('cancelled');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (controller.signal.aborted || job.status === 'cancelled') {
          throw new Error('cancelled');
        }
        const buf = Buffer.from(value);
        if (!writer.write(buf)) {
          await new Promise((res) => writer.once('drain', res));
        }
        downloaded += buf.length;
        job.downloadedBytes = downloaded;

        const now = Date.now();
        if (now - lastTick >= 250 && !controller.signal.aborted && job.status !== 'cancelled') {
          const dt = (now - lastTick) / 1000;
          const speed = (downloaded - lastBytes) / dt;
          job.speedBps = Math.max(0, Math.round(speed));
          if (job.totalBytes && job.totalBytes > 0) {
            job.progress = Math.min(99.9, Math.round((downloaded / job.totalBytes) * 1000) / 10);
            job.eta = speed > 0 ? formatEta((job.totalBytes - downloaded) / speed) : null;
          }
          lastTick = now;
          lastBytes = downloaded;
          this.emitUpdate(job);
        }
      }

      await new Promise((resolve, reject) => {
        writer.end((err) => (err ? reject(err) : resolve()));
      });

      if (controller.signal.aborted || job.status === 'cancelled') {
        try { await fsp.unlink(tmpPath); } catch { /* ignore */ }
        throw new Error('cancelled');
      }
      await fsp.rename(tmpPath, filePath);
      job.filePath = filePath;
      job.filename = path.basename(filePath);
      job.downloadedBytes = downloaded;
      job.totalBytes = downloaded;
      job.progress = 100;
      job.status = 'completed';
      job.completedAt = Date.now();
      job.speedBps = null;
      job.eta = null;
      this.emitUpdate(job, true);
    } catch (err) {
      writer.destroy();
      try { await reader.cancel(); } catch { /* ignore */ }
      try { await fsp.unlink(tmpPath); } catch { /* ignore */ }
      throw err;
    }
  }

  async _runNativeHlsJob(job, { safeReferer, controller }) {
    job.status = 'downloading';
    this.emitUpdate(job, true);

    const headers = {};
    if (safeReferer) headers.Referer = safeReferer;

    // Fetch playlist
    const fetchManifest = async (targetUrl) => {
      const { response, finalUrl } = await safeFetch(targetUrl, {
        headers,
        timeoutMs: 20000,
        allowPrivate: this.allowPrivate,
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`Impossible de lire la playlist HLS (HTTP ${response.status}).`);
      }
      const text = await readResponseTextWithLimit(response, 4 * 1024 * 1024);
      return { text, finalUrl };
    };

    let { text, finalUrl } = await fetchManifest(job.url);
    let parsed = parseHlsManifest(text, finalUrl);

    if (parsed.hasDrm || parsed.isEncrypted) {
      throw new Error('Flux HLS chiffré ou protégé par DRM : StreamVault ne contourne pas le chiffrement ni les DRM.');
    }

    // If user sent a master playlist, pick best quality video variant automatically
    if (parsed.isMaster) {
      const videoVariants = parsed.tracks
        .filter((t) => t.category !== 'audio' && t.category !== 'subtitle')
        .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.bandwidth || 0) - (a.bandwidth || 0));
      if (!videoVariants.length) {
        throw new Error('Aucune variante vidéo trouvée dans la playlist HLS.');
      }
      const chosen = videoVariants[0];
      ({ text, finalUrl } = await fetchManifest(chosen.url));
      parsed = parseHlsManifest(text, finalUrl);
      if (parsed.hasDrm || parsed.isEncrypted) {
        throw new Error('Flux HLS chiffré ou protégé par DRM : StreamVault ne contourne pas le chiffrement ni les DRM.');
      }
    }

    if (parsed.isLive) {
      throw new Error('Les flux HLS en direct (LIVE) ne sont pas pris en charge en téléchargement natif. Utilisez ffmpeg si disponible.');
    }
    if (!parsed.segments.length) {
      throw new Error('Aucun segment vidéo trouvé dans ce flux HLS.');
    }

    const outExt = parsed.initSegmentUrl ? '.mp4' : '.ts';
    const filePath = await getUniqueFilePath(job.targetDir || this.downloadsDir, ensureExtension(job.filename, outExt));
    const tmpPath = `${filePath}.part`;
    job.filename = path.basename(filePath);
    job.segmentsTotal = parsed.segments.length;
    job.segmentsDone = 0;

    const writer = fs.createWriteStream(tmpPath);
    let downloaded = 0;
    const startTime = Date.now();

    const downloadOne = async (segUrl) => {
      const { response } = await safeFetch(segUrl, {
        headers,
        timeoutMs: 25000,
        allowPrivate: this.allowPrivate,
        signal: controller.signal
      });
      if (!response.ok) {
        throw new Error(`Échec segment HLS (HTTP ${response.status}).`);
      }
      const ab = await response.arrayBuffer();
      return Buffer.from(ab);
    };

    try {
      if (parsed.initSegmentUrl) {
        const initBuf = await downloadOne(parsed.initSegmentUrl);
        writer.write(initBuf);
        downloaded += initBuf.length;
      }

      const concurrency = 3;
      for (let i = 0; i < parsed.segments.length; i += concurrency) {
        if (controller.signal.aborted) throw new Error('cancelled');
        const batch = parsed.segments.slice(i, i + concurrency);
        const buffers = await Promise.all(batch.map((seg) => downloadOne(seg.url)));

        for (const buf of buffers) {
          if (!writer.write(buf)) {
            await new Promise((res) => writer.once('drain', res));
          }
          downloaded += buf.length;
          job.segmentsDone += 1;
        }

        const elapsed = Math.max(0.1, (Date.now() - startTime) / 1000);
        const speed = downloaded / elapsed;
        job.downloadedBytes = downloaded;
        job.speedBps = Math.round(speed);
        job.progress = Math.min(99.5, Math.round((job.segmentsDone / job.segmentsTotal) * 1000) / 10);
        const remainingSegs = job.segmentsTotal - job.segmentsDone;
        const avgPerSeg = elapsed / Math.max(1, job.segmentsDone);
        job.eta = formatEta(remainingSegs * avgPerSeg);
        this.emitUpdate(job);
      }

      await new Promise((resolve, reject) => {
        writer.end((err) => (err ? reject(err) : resolve()));
      });

      if (controller.signal.aborted || job.status === 'cancelled') {
        try { await fsp.unlink(tmpPath); } catch { /* ignore */ }
        throw new Error('cancelled');
      }
      await fsp.rename(tmpPath, filePath);
      job.filePath = filePath;
      job.downloadedBytes = downloaded;
      job.totalBytes = downloaded;
      job.progress = 100;
      job.status = 'completed';
      job.completedAt = Date.now();
      job.speedBps = null;
      job.eta = null;
      this.emitUpdate(job, true);
    } catch (err) {
      writer.destroy();
      try { await fsp.unlink(tmpPath); } catch { /* ignore */ }
      throw err;
    }
  }

  async _runFfmpegHlsJob(job, ffmpegPath, { safeReferer, controller }) {
    // Safety pre-check: verify manifest is not DRM/encrypted before invoking ffmpeg
    const headers = {};
    if (safeReferer) headers.Referer = safeReferer;
    const { response, finalUrl } = await safeFetch(job.url, {
      headers,
      timeoutMs: 20000,
      allowPrivate: this.allowPrivate,
      signal: controller.signal
    });
    if (!response.ok) {
      throw new Error(`Impossible de lire la playlist HLS (HTTP ${response.status}).`);
    }
    const text = await readResponseTextWithLimit(response, 4 * 1024 * 1024);
    const parsed = parseHlsManifest(text, finalUrl);
    if (parsed.hasDrm || parsed.isEncrypted) {
      throw new Error('Flux HLS chiffré ou protégé par DRM : StreamVault ne contourne pas le chiffrement ni les DRM.');
    }

    job.status = 'downloading';
    this.emitUpdate(job, true);

    const filePath = await getUniqueFilePath(job.targetDir || this.downloadsDir, ensureExtension(job.filename, '.mp4'));
    job.filename = path.basename(filePath);

    const args = ['-y', '-loglevel', 'error'];
    if (safeReferer) {
      args.push('-headers', `Referer: ${safeReferer}\r\n`);
    }
    args.push('-i', finalUrl, '-c', 'copy', '-bsf:a', 'aac_adtstoasc', '-movflags', '+faststart', filePath);

    const proc = spawn(ffmpegPath, args, { windowsHide: true });
    this.processes.set(job.id, proc);
    let stderrBuf = '';
    proc.stderr.on('data', (chunk) => { stderrBuf += chunk.toString('utf8'); });

    const onAbort = () => killProcessTree(proc);
    if (controller.signal.aborted) onAbort();
    else controller.signal.addEventListener('abort', onAbort, { once: true });

    try {
      await new Promise((resolve, reject) => {
        proc.on('error', reject);
        proc.on('close', (code) => {
          controller.signal.removeEventListener('abort', onAbort);
          if (controller.signal.aborted || job.status === 'cancelled') {
            return reject(new Error('cancelled'));
          }
          if (code !== 0) {
            return reject(new Error(`ffmpeg : ${stderrBuf.trim().slice(0, 240) || `code ${code}`}`));
          }
          resolve();
        });
      });
    } catch (err) {
      try { await fsp.unlink(filePath); } catch { /* ignore */ }
      throw err;
    }

    const stat = await fsp.stat(filePath);
    job.filePath = filePath;
    job.downloadedBytes = stat.size;
    job.totalBytes = stat.size;
    job.progress = 100;
    job.status = 'completed';
    job.completedAt = Date.now();
    this.emitUpdate(job, true);
  }

  async _runYtdlpJob(job, engines, { formatId, safeReferer, controller }) {
    job.status = 'downloading';
    this.emitUpdate(job, true);

    const outDir = job.targetDir || this.downloadsDir;
    const stem = sanitizeFilename(path.parse(job.filename).name, 'video', 90);
    const uniqueSuffix = job.id.slice(0, 6);
    this.tempTags.set(job.id, uniqueSuffix);
    const template = path.join(outDir, `${stem} [${uniqueSuffix}].%(ext)s`);

    const proc = spawnYtdlpDownload(engines.ytdlp.path, {
      url: job.pageUrl || job.url,
      outputTemplate: template,
      formatId: formatId || 'bestvideo+bestaudio/best',
      audioOnly: job.audioOnly,
      ffmpegPath: engines.ffmpeg.available ? engines.ffmpeg.path : null,
      referer: safeReferer,
      signal: controller.signal
    });
    this.processes.set(job.id, proc);

    let detectedOutputPath = null;
    let lastErrorLine = '';

    const handleLine = (rawLine) => {
      if (controller.signal.aborted || job.status === 'cancelled') return;
      const line = rawLine.trim();
      if (!line) return;

      const prog = parseYtdlpProgressLine(line);
      if (prog) {
        job.progress = prog.progress;
        if (prog.totalBytes) {
          job.totalBytes = prog.totalBytes;
          job.downloadedBytes = Math.round((prog.progress / 100) * prog.totalBytes);
        }
        if (prog.speedBps !== null) job.speedBps = prog.speedBps;
        job.eta = prog.eta;
        this.emitUpdate(job);
        return;
      }

      if (/^\[Merger\] Merging formats into "(.+)"$/i.test(line)) {
        const m = /"(.+)"/.exec(line);
        if (m) detectedOutputPath = m[1];
        job.status = 'merging';
        this.emitUpdate(job, true);
        return;
      }
      if (/^\[ExtractAudio\] Destination: (.+)$/i.test(line)) {
        const m = /Destination: (.+)$/i.exec(line);
        if (m) detectedOutputPath = m[1].trim();
        job.status = 'merging';
        this.emitUpdate(job, true);
        return;
      }
      if (/^\[download\] Destination: (.+)$/i.test(line)) {
        const m = /Destination: (.+)$/i.exec(line);
        if (m) detectedOutputPath = m[1].trim();
        return;
      }
      if (/has already been downloaded/i.test(line)) {
        const m = /^\[download\]\s+(.+?)\s+has already been downloaded/i.exec(line);
        if (m) detectedOutputPath = m[1].trim();
        return;
      }
      if (/^ERROR:/i.test(line)) {
        lastErrorLine = line.replace(/^ERROR:\s*/i, '');
      }
    };

    let stdoutBuf = '';
    let stderrBuf = '';

    await new Promise((resolve, reject) => {
      proc.stdout.on('data', (chunk) => {
        stdoutBuf += chunk.toString('utf8');
        const parts = stdoutBuf.split(/\r?\n/);
        stdoutBuf = parts.pop() || '';
        for (const p of parts) handleLine(p);
      });
      proc.stderr.on('data', (chunk) => {
        stderrBuf += chunk.toString('utf8');
        const parts = stderrBuf.split(/\r?\n/);
        stderrBuf = parts.pop() || '';
        for (const p of parts) handleLine(p);
      });
      proc.on('error', reject);
      proc.on('close', (code) => {
        if (stdoutBuf) handleLine(stdoutBuf);
        if (stderrBuf) handleLine(stderrBuf);
        if (controller.signal.aborted) {
          return reject(new Error('cancelled'));
        }
        if (code !== 0) {
          return reject(new Error(lastErrorLine || `yt-dlp s’est arrêté avec le code ${code}.`));
        }
        resolve();
      });
    });

    // Locate resulting file if yt-dlp changed extension during merge
    if (!detectedOutputPath || !fs.existsSync(detectedOutputPath)) {
      const entries = await fsp.readdir(outDir);
      const match = entries.find((name) => name.includes(`[${uniqueSuffix}]`) && !name.endsWith('.part'));
      if (match) detectedOutputPath = path.join(outDir, match);
    }

    if (detectedOutputPath && fs.existsSync(detectedOutputPath)) {
      const stat = await fsp.stat(detectedOutputPath);
      job.filePath = detectedOutputPath;
      job.filename = path.basename(detectedOutputPath);
      job.downloadedBytes = stat.size;
      job.totalBytes = stat.size;
    }

    job.progress = 100;
    job.status = 'completed';
    job.completedAt = Date.now();
    job.speedBps = null;
    job.eta = null;
    this.emitUpdate(job, true);
  }

  cancelJob(id) {
    const job = this.jobs.get(id);
    if (!job) return null;

    job.status = 'cancelled';
    job.error = 'Téléchargement annulé.';
    job.speedBps = null;
    job.eta = null;

    const controller = this.controllers.get(id);
    if (controller) {
      controller.abort(new Error('cancelled'));
      this.controllers.delete(id);
    }

    const proc = this.processes.get(id);
    if (proc) {
      killProcessTree(proc);
      this.processes.delete(id);
    }

    const tag = this.tempTags.get(id);
    if (tag) {
      setTimeout(() => this._cleanupTaggedPartials(tag, job.targetDir), 900).unref();
    }

    this.emitUpdate(job, true);
    return { ...job };
  }

  async deleteJob(id, deleteFile = false) {
    const job = this.jobs.get(id);
    if (!job) return false;

    const controller = this.controllers.get(id);
    if (controller) {
      controller.abort(new Error('cancelled'));
      this.controllers.delete(id);
    }

    const proc = this.processes.get(id);
    if (proc) {
      killProcessTree(proc);
      this.processes.delete(id);
    }

    const tag = this.tempTags.get(id);
    if (tag) {
      this.tempTags.delete(id);
      setTimeout(() => this._cleanupTaggedPartials(tag), 800).unref();
    }

    if (deleteFile && job.filePath && this.isSafeJobFile(job)) {
      try { await fsp.unlink(path.resolve(job.filePath)); } catch { /* ignore */ }
    }

    this.jobs.delete(id);
    await this.persistNow();
    this.emit('deleted', id);
    return true;
  }

  isSafeJobFile(job) {
    if (!job || !job.filePath) return false;
    const baseDir = path.resolve(job.targetDir || this.downloadsDir);
    const resolvedFile = path.resolve(job.filePath);
    return resolvedFile.startsWith(baseDir + path.sep);
  }
}
