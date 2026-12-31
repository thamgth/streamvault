import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { formatDuration, getDomain } from './utils.js';

const execFileAsync = promisify(execFile);

const IS_WIN = process.platform === 'win32';
const YTDLP_NAMES = IS_WIN ? ['yt-dlp.exe', 'yt-dlp'] : ['yt-dlp'];
const FFMPEG_NAMES = IS_WIN ? ['ffmpeg.exe', 'ffmpeg'] : ['ffmpeg'];

async function fileExists(p) {
  try {
    const stat = await fs.stat(p);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function resolveBinary(names, binDir) {
  // 1. Check local ./bin directory first
  if (binDir) {
    for (const name of names) {
      const candidate = path.join(binDir, name);
      if (await fileExists(candidate)) {
        return { path: candidate, location: 'local' };
      }
    }
  }

  // 2. Check common macOS/Linux package manager paths (Homebrew Apple Silicon & Intel, MacPorts, ~/.local/bin)
  if (!IS_WIN) {
    const unixDirs = [
      '/opt/homebrew/bin',
      '/usr/local/bin',
      '/opt/local/bin',
      process.env.HOME ? path.join(process.env.HOME, '.local', 'bin') : null
    ].filter(Boolean);
    for (const dir of unixDirs) {
      for (const name of names) {
        const candidate = path.join(dir, name);
        if (await fileExists(candidate)) {
          return { path: candidate, location: 'homebrew/system' };
        }
      }
    }
  }

  // 3. Check PATH
  const primaryName = names[0];
  try {
    const cmd = IS_WIN ? 'where.exe' : 'which';
    const { stdout } = await execFileAsync(cmd, [primaryName], { timeout: 4000, windowsHide: true });
    const firstLine = stdout.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    if (firstLine && (await fileExists(firstLine))) {
      return { path: firstLine, location: 'system' };
    }
  } catch {
    // not found in PATH
  }
  return null;
}

async function getBinaryVersion(binPath, args) {
  try {
    const { stdout, stderr } = await execFileAsync(binPath, args, { timeout: 6000, windowsHide: true });
    const line = `${stdout}\n${stderr}`.split(/\r?\n/).map((l) => l.trim()).find(Boolean);
    return line || 'installé';
  } catch {
    return null;
  }
}

export async function detectEngines(binDir) {
  const [ytdlpInfo, ffmpegInfo] = await Promise.all([
    resolveBinary(YTDLP_NAMES, binDir),
    resolveBinary(FFMPEG_NAMES, binDir)
  ]);

  const [ytdlpVersion, ffmpegVersion] = await Promise.all([
    ytdlpInfo ? getBinaryVersion(ytdlpInfo.path, ['--version']) : null,
    ffmpegInfo ? getBinaryVersion(ffmpegInfo.path, ['-version']) : null
  ]);

  return {
    node: {
      available: true,
      version: process.version,
      location: 'system'
    },
    ytdlp: {
      available: Boolean(ytdlpInfo),
      path: ytdlpInfo?.path || null,
      location: ytdlpInfo?.location || null,
      version: ytdlpVersion
    },
    ffmpeg: {
      available: Boolean(ffmpegInfo),
      path: ffmpegInfo?.path || null,
      location: ffmpegInfo?.location || null,
      version: ffmpegVersion ? ffmpegVersion.split(' ').slice(0, 3).join(' ') : null
    }
  };
}

function summarizeCodec(codec) {
  if (!codec || codec === 'none') return null;
  const low = String(codec).toLowerCase();
  if (low.startsWith('avc1') || low.startsWith('h264')) return 'H.264';
  if (low.startsWith('hvc1') || low.startsWith('hev1') || low.startsWith('h265')) return 'H.265';
  if (low.startsWith('av01') || low.startsWith('av1')) return 'AV1';
  if (low.startsWith('vp09') || low.startsWith('vp9')) return 'VP9';
  if (low.startsWith('vp08') || low.startsWith('vp8')) return 'VP8';
  if (low.startsWith('mp4a')) return 'AAC';
  if (low.startsWith('opus')) return 'Opus';
  if (low.startsWith('mp3')) return 'MP3';
  if (low.startsWith('vorbis')) return 'Vorbis';
  if (low.startsWith('flac')) return 'FLAC';
  return codec.split('.')[0];
}

export function killProcessTree(proc) {
  if (!proc || !proc.pid) return;
  if (proc.exitCode !== null || proc.signalCode !== null) return;

  if (IS_WIN) {
    // Kill entire process tree on Windows (yt-dlp bootloader + Python child + ffmpeg)
    execFile('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, timeout: 2500 }, (err) => {
      if (err && proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      }
    });
    // Guarantee direct child is terminated even if taskkill is slow or unavailable
    setTimeout(() => {
      if (proc.exitCode === null && proc.signalCode === null) {
        try { proc.kill('SIGKILL'); } catch { /* ignore */ }
      }
    }, 350).unref();
  } else {
    try {
      proc.kill('SIGTERM');
    } catch { /* ignore */ }
    setTimeout(() => {
      try {
        if (proc.exitCode === null && proc.signalCode === null) {
          proc.kill('SIGKILL');
        }
      } catch { /* ignore */ }
    }, 1500).unref();
  }
}

function formatQualityHeading(height, fps) {
  const fpsSuffix = fps && fps > 35 ? `${Math.round(fps)}` : '';
  if (height >= 2160) return `4K · 2160p${fpsSuffix}`;
  if (height >= 1440) return `2K · 1440p${fpsSuffix}`;
  return `${height}p${fpsSuffix}`;
}

export function normalizeYtdlpInfo(info, originalUrl) {
  if (!info || typeof info !== 'object') {
    throw new Error('Réponse yt-dlp invalide.');
  }

  const title = info.title || info.fulltitle || getDomain(originalUrl) || 'Vidéo';
  const duration = Number(info.duration) || null;
  const thumbnail = info.thumbnail || (Array.isArray(info.thumbnails) && info.thumbnails.length > 0 ? info.thumbnails[info.thumbnails.length - 1].url : null);
  const uploader = info.uploader || info.channel || info.extractor_key || '';
  const hasDrm = Boolean(info.has_drm);
  const tracks = [];
  const warnings = [];

  if (hasDrm) {
    warnings.push({
      level: 'error',
      code: 'DRM_PROTECTED',
      message: 'Cette vidéo est protégée par un système DRM. StreamVault refuse de contourner les DRM.'
    });
  }

  const formats = Array.isArray(info.formats) ? info.formats : [];
  const rawVideoCandidates = [];
  const rawAudioCandidates = [];

  for (const fmt of formats) {
    if (!fmt || (!fmt.url && !fmt.format_id)) continue;
    if (fmt.ext === 'mhtml') continue; // skip storyboard sprite sheets

    const hasVideo = fmt.vcodec && fmt.vcodec !== 'none';
    const hasAudio = fmt.acodec && fmt.acodec !== 'none';
    let category = 'stream';
    if (hasVideo && hasAudio) category = 'muxed';
    else if (hasVideo) category = 'video';
    else if (hasAudio) category = 'audio';
    else continue;

    const protoRaw = String(fmt.protocol || 'https').toLowerCase();
    const protocol = protoRaw.includes('m3u8') ? 'hls' : (protoRaw.includes('dash') ? 'dash' : 'direct');
    const fmtDrm = Boolean(fmt.has_drm || hasDrm);
    const height = Number(fmt.height) || null;
    const width = Number(fmt.width) || null;
    const fps = Number(fmt.fps) || null;
    const tbr = Number(fmt.tbr) || null;
    const abr = Number(fmt.abr) || null;
    const filesize = Number(fmt.filesize || fmt.filesize_approx || 0) || null;
    const vLabel = summarizeCodec(fmt.vcodec);
    const aLabel = summarizeCodec(fmt.acodec);
    const codecLabel = [vLabel, aLabel].filter(Boolean).join(' + ') || null;

    if (!fmtDrm && hasVideo && height) {
      rawVideoCandidates.push({ fmt, hasAudio, height, width, fps, tbr, filesize, vLabel, aLabel });
    }
    if (!fmtDrm && hasAudio && !hasVideo) {
      rawAudioCandidates.push({ fmt, abr, tbr, filesize, aLabel });
    }

    let qualityLabel = fmt.format_note || '';
    if (category === 'audio') {
      qualityLabel = `Audio${abr ? ` · ${Math.round(abr)} kbps` : (tbr ? ` · ${Math.round(tbr)} kbps` : '')}${fmt.language ? ` · ${fmt.language}` : ''}`;
    } else if (height) {
      qualityLabel = formatQualityHeading(height, fps);
    } else if (!qualityLabel) {
      qualityLabel = fmt.ext ? fmt.ext.toUpperCase() : 'Flux';
    }

    tracks.push({
      id: `ytdlp-${fmt.format_id}`,
      formatId: fmt.format_id,
      pageUrl: info.webpage_url || originalUrl,
      url: fmt.url || info.webpage_url || originalUrl,
      category,
      protocol,
      ext: fmt.ext || (category === 'audio' ? 'm4a' : 'mp4'),
      mimeType: category === 'audio' ? `audio/${fmt.ext || 'mp4'}` : `video/${fmt.ext || 'mp4'}`,
      width,
      height,
      fps: fps ? Math.round(fps * 100) / 100 : null,
      tbr: tbr ? Math.round(tbr) : null,
      bitrateKbps: tbr ? Math.round(tbr) : (abr ? Math.round(abr) : null),
      bandwidth: tbr ? Math.round(tbr * 1000) : null,
      filesize,
      codecs: [hasVideo ? fmt.vcodec : null, hasAudio ? fmt.acodec : null].filter(Boolean).join(', ') || null,
      codecLabel,
      language: fmt.language || undefined,
      qualityLabel,
      source: `yt-dlp (${info.extractor_key || 'auto'})`,
      drmProtected: fmtDrm,
      encrypted: fmtDrm,
      drmSystems: fmtDrm ? ['DRM'] : [],
      encryptionMethods: fmtDrm ? ['DRM'] : [],
      downloadMethod: fmtDrm ? 'blocked' : 'ytdlp',
      canMergeWithBestAudio: category === 'video' && !fmtDrm,
      domain: getDomain(fmt.url || originalUrl)
    });
  }

  // Pick best compatible audio stream (for merged preset metadata & size estimates)
  const bestAudio = [...rawAudioCandidates].sort((a, b) => {
    const aM4a = a.fmt.ext === 'm4a' ? 1 : 0;
    const bM4a = b.fmt.ext === 'm4a' ? 1 : 0;
    if (aM4a !== bM4a) return bM4a - aM4a;
    return (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
  })[0] || null;

  const hasAnyAudio = rawAudioCandidates.length > 0 || rawVideoCandidates.some((v) => v.hasAudio);

  // Build clean merged "Vidéo + Audio" presets for every distinct resolution!
  if (!hasDrm && rawVideoCandidates.length > 0 && hasAnyAudio) {
    const byHeight = new Map();
    for (const item of rawVideoCandidates) {
      const existing = byHeight.get(item.height);
      const score = (c) => {
        const isH264 = c.vLabel === 'H.264' ? 4 : (c.vLabel === 'VP9' ? 2 : (c.vLabel === 'AV1' ? 1 : 0));
        const isMp4 = c.fmt.ext === 'mp4' ? 3 : 0;
        const fpsBonus = (c.fps || 0) > 35 ? 2 : 0;
        return isH264 * 10000 + isMp4 * 1000 + fpsBonus * 100 + (c.tbr || 0) * 0.01;
      };
      if (!existing || score(item) > score(existing)) {
        byHeight.set(item.height, item);
      }
    }

    const sortedHeights = [...byHeight.keys()].sort((a, b) => b - a);
    const mergedPresets = [];

    for (let i = 0; i < sortedHeights.length; i += 1) {
      const h = sortedHeights[i];
      const chosen = byHeight.get(h);
      const isTop = i === 0;
      const mergedSize = chosen.hasAudio
        ? chosen.filesize
        : (chosen.filesize && bestAudio?.filesize ? chosen.filesize + bestAudio.filesize : chosen.filesize || null);

      const audioLabel = chosen.hasAudio
        ? (chosen.aLabel || 'Audio')
        : (bestAudio?.aLabel || 'Audio');
      const formatExpr = chosen.hasAudio
        ? chosen.fmt.format_id
        : `${chosen.fmt.format_id}+bestaudio[ext=m4a]/${chosen.fmt.format_id}+bestaudio/best[height<=${h}]`;

      mergedPresets.push({
        id: `ytdlp-merged-${h}p`,
        formatId: formatExpr,
        pageUrl: info.webpage_url || originalUrl,
        url: info.webpage_url || originalUrl,
        category: 'muxed',
        protocol: 'ytdlp',
        ext: 'mp4',
        mimeType: 'video/mp4',
        width: chosen.width,
        height: h,
        fps: chosen.fps ? Math.round(chosen.fps * 100) / 100 : null,
        tbr: chosen.tbr ? Math.round(chosen.tbr + (chosen.hasAudio ? 0 : (bestAudio?.abr || bestAudio?.tbr || 0))) : null,
        bitrateKbps: chosen.tbr ? Math.round(chosen.tbr + (chosen.hasAudio ? 0 : (bestAudio?.abr || bestAudio?.tbr || 0))) : null,
        bandwidth: chosen.tbr ? Math.round((chosen.tbr + (chosen.hasAudio ? 0 : (bestAudio?.abr || bestAudio?.tbr || 0))) * 1000) : null,
        filesize: mergedSize,
        codecLabel: `${chosen.vLabel || 'Vidéo'} + ${audioLabel} · Fusion auto`,
        qualityLabel: `${formatQualityHeading(h, chosen.fps)} · Vidéo + Audio`,
        source: `yt-dlp (${info.extractor_key || 'auto'})`,
        drmProtected: false,
        encrypted: false,
        drmSystems: [],
        encryptionMethods: [],
        downloadMethod: 'ytdlp',
        isPreset: true,
        isRecommended: isTop,
        domain: getDomain(originalUrl)
      });
    }

    // Insert all merged presets at the very front!
    tracks.unshift(...mergedPresets);
  } else if (!hasDrm && tracks.some((t) => t.category === 'video' || t.category === 'muxed')) {
    const maxHeight = tracks.reduce((max, t) => Math.max(max, t.height || 0), 0);
    tracks.unshift({
      id: 'ytdlp-best-merged',
      formatId: 'bestvideo+bestaudio/best',
      pageUrl: info.webpage_url || originalUrl,
      url: info.webpage_url || originalUrl,
      category: 'muxed',
      protocol: 'ytdlp',
      ext: 'mp4',
      mimeType: 'video/mp4',
      height: maxHeight || null,
      qualityLabel: maxHeight ? `Meilleure qualité (${maxHeight}p) · Vidéo + Audio` : 'Meilleure qualité (auto)',
      codecLabel: 'Fusion vidéo + audio',
      source: `yt-dlp (${info.extractor_key || 'auto'})`,
      drmProtected: false,
      encrypted: false,
      drmSystems: [],
      encryptionMethods: [],
      downloadMethod: 'ytdlp',
      isPreset: true,
      isRecommended: true,
      domain: getDomain(originalUrl)
    });
  }

  // Add a convenient "Audio seul (MP3)" preset
  if (!hasDrm && hasAnyAudio) {
    tracks.push({
      id: 'ytdlp-best-audio-mp3',
      formatId: 'bestaudio/best',
      pageUrl: info.webpage_url || originalUrl,
      url: info.webpage_url || originalUrl,
      category: 'audio',
      protocol: 'ytdlp',
      ext: 'mp3',
      mimeType: 'audio/mpeg',
      bitrateKbps: bestAudio?.abr ? Math.round(bestAudio.abr) : (bestAudio?.tbr ? Math.round(bestAudio.tbr) : null),
      filesize: bestAudio?.filesize || null,
      codecLabel: 'MP3 (meilleure piste audio)',
      qualityLabel: 'Audio seul · MP3 (haute qualité)',
      source: `yt-dlp (${info.extractor_key || 'auto'})`,
      drmProtected: false,
      encrypted: false,
      drmSystems: [],
      encryptionMethods: [],
      downloadMethod: 'ytdlp',
      audioOnly: true,
      isPreset: true,
      domain: getDomain(originalUrl)
    });
  }

  // Subtitles
  const subs = info.subtitles || {};
  for (const [lang, list] of Object.entries(subs)) {
    if (!Array.isArray(list)) continue;
    const preferred = list.find((s) => s.ext === 'vtt') || list.find((s) => s.ext === 'srt') || list[0];
    if (!preferred || !preferred.url) continue;
    tracks.push({
      id: `ytdlp-sub-${lang}`,
      url: preferred.url,
      category: 'subtitle',
      protocol: 'direct',
      ext: preferred.ext || 'vtt',
      mimeType: 'text/vtt',
      language: lang,
      qualityLabel: `Sous-titres · ${preferred.name || lang}`,
      source: 'yt-dlp (sous-titres)',
      drmProtected: false,
      encrypted: false,
      downloadMethod: 'direct',
      domain: getDomain(preferred.url)
    });
  }

  return {
    title,
    description: typeof info.description === 'string' ? info.description.slice(0, 320) : '',
    uploader,
    thumbnail,
    duration,
    durationFormatted: formatDuration(duration),
    extractor: info.extractor_key || info.extractor || 'yt-dlp',
    webpageUrl: info.webpage_url || originalUrl,
    tracks,
    warnings,
    hasDrm
  };
}

export async function runYtdlpExtract(ytdlpPath, targetUrl, options = {}) {
  const { referer, timeoutMs = 45000 } = options;
  const args = [
    '--dump-single-json',
    '--no-playlist',
    '--no-warnings',
    '--skip-download',
    '--socket-timeout', '15'
  ];
  if (referer) {
    args.push('--referer', referer);
  }
  args.push('--', targetUrl);

  try {
    const { stdout } = await execFileAsync(ytdlpPath, args, {
      timeout: timeoutMs,
      maxBuffer: 25 * 1024 * 1024,
      windowsHide: true
    });
    const parsed = JSON.parse(stdout);
    return normalizeYtdlpInfo(parsed, targetUrl);
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || '').trim();
    if (/DRM/i.test(stderr)) {
      throw new Error('Contenu protégé par DRM : StreamVault ne contourne pas les DRM.');
    }
    if (/Unsupported URL/i.test(stderr)) {
      const e = new Error('URL non reconnue par yt-dlp.');
      e.code = 'UNSUPPORTED_URL';
      throw e;
    }
    if (/Sign in|Login|Private video|members-only|cookies/i.test(stderr)) {
      throw new Error('Cette vidéo nécessite une connexion ou est privée (non accessible publiquement).');
    }
    throw new Error(stderr ? `yt-dlp : ${stderr.split(/\r?\n/)[0].slice(0, 260)}` : 'Échec de l’analyse yt-dlp.');
  }
}

export function spawnYtdlpDownload(ytdlpPath, params) {
  const {
    url,
    outputTemplate,
    formatId = 'bestvideo+bestaudio/best',
    audioOnly = false,
    ffmpegPath = null,
    referer = null,
    signal
  } = params;

  const args = [
    '--no-playlist',
    '--newline',
    '--progress',
    '--no-warnings',
    '--no-mtime',
    '--socket-timeout', '20',
    '--retries', '3',
    '-o', outputTemplate
  ];

  if (ffmpegPath) {
    args.push('--ffmpeg-location', path.dirname(ffmpegPath));
  }
  if (referer) {
    args.push('--referer', referer);
  }

  if (audioOnly) {
    if (ffmpegPath) {
      args.push('-f', 'bestaudio/best', '-x', '--audio-format', 'mp3', '--audio-quality', '0');
    } else {
      args.push('-f', 'bestaudio[ext=m4a]/bestaudio/best');
    }
  } else {
    args.push('-f', formatId);
    if (ffmpegPath) {
      args.push('--merge-output-format', 'mp4');
    }
  }

  args.push('--', url);

  const proc = spawn(ytdlpPath, args, { windowsHide: true });

  if (signal) {
    const onAbort = () => killProcessTree(proc);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  return proc;
}

export function parseYtdlpProgressLine(line) {
  // Example: [download]  42.3% of   15.20MiB at    3.12MiB/s ETA 00:03
  const m = /\[download\]\s+(\d+(?:\.\d+)?)%(?:\s+of\s+~?\s*([\d.]+)([KMGTP]?i?B))?(?:\s+at\s+([\d.]+)([KMGTP]?i?B)\/s)?(?:\s+ETA\s+(\S+))?/i.exec(line);
  if (!m) return null;

  const toBytes = (val, unit) => {
    const n = Number(val);
    if (!Number.isFinite(n)) return null;
    const u = String(unit || '').toUpperCase();
    const mult = {
      B: 1,
      KB: 1e3, KIB: 1024,
      MB: 1e6, MIB: 1024 ** 2,
      GB: 1e9, GIB: 1024 ** 3,
      TB: 1e12, TIB: 1024 ** 4
    }[u] || 1;
    return Math.round(n * mult);
  };

  return {
    progress: Math.min(100, Math.max(0, Number(m[1]))),
    totalBytes: m[2] ? toBytes(m[2], m[3]) : null,
    speedBps: m[4] ? toBytes(m[4], m[5]) : null,
    eta: m[6] && m[6] !== 'Unknown' ? m[6] : null
  };
}

export function buildCliCommands(track, pageUrl = '') {
  const safeUrl = (track.downloadMethod === 'ytdlp' && track.pageUrl) ? track.pageUrl : track.url;
  const q = (s) => `"${String(s || '').replace(/"/g, '\\"')}"`;
  const commands = {};

  if (track.protocol === 'hls' || track.protocol === 'dash') {
    commands.ffmpeg = `ffmpeg -i ${q(track.url)} -c copy -bsf:a aac_adtstoasc output.mp4`;
    commands.ytdlp = `yt-dlp -o "%(title)s.%(ext)s" ${q(track.url)}`;
  } else if (track.downloadMethod === 'ytdlp') {
    if (track.audioOnly) {
      commands.ytdlp = `yt-dlp -f "bestaudio/best" -x --audio-format mp3 -o "%(title)s.%(ext)s" ${q(safeUrl)}`;
    } else {
      const fmt = track.isPreset
        ? track.formatId
        : (track.formatId && track.formatId !== 'bestvideo+bestaudio/best'
          ? (track.category === 'video' ? `${track.formatId}+bestaudio/best` : track.formatId)
          : 'bestvideo+bestaudio/best');
      commands.ytdlp = `yt-dlp -f ${q(fmt)} --merge-output-format mp4 -o "%(title)s.%(ext)s" ${q(safeUrl)}`;
    }
    if (track.url && track.url !== safeUrl) {
      commands.curl = `curl -L -o "video.${track.ext || 'mp4'}" ${q(track.url)}`;
    }
  } else {
    const refPart = pageUrl ? `-H ${q(`Referer: ${pageUrl}`)} ` : '';
    commands.curl = `curl -L ${refPart}-o "video.${track.ext || 'mp4'}" ${q(track.url)}`;
    commands.ytdlp = `yt-dlp -o "%(title)s.%(ext)s" ${q(track.url)}`;
  }

  return commands;
}
