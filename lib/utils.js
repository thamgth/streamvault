import path from 'node:path';

const WINDOWS_RESERVED_NAMES = new Set([
  'CON', 'PRN', 'AUX', 'NUL',
  'COM1', 'COM2', 'COM3', 'COM4', 'COM5', 'COM6', 'COM7', 'COM8', 'COM9',
  'LPT1', 'LPT2', 'LPT3', 'LPT4', 'LPT5', 'LPT6', 'LPT7', 'LPT8', 'LPT9'
]);

const VIDEO_EXT_RE = /\.(mp4|webm|mov|mkv|m4v|ogv|ogg|avi|flv|3gp|wmv|ts|m2ts)(\?|#|$)/i;
const AUDIO_EXT_RE = /\.(mp3|m4a|aac|opus|ogg|oga|flac|wav|weba)(\?|#|$)/i;
const SUBTITLE_EXT_RE = /\.(vtt|srt|ass|ssa|ttml|dfxp)(\?|#|$)/i;
const HLS_EXT_RE = /\.m3u8(\?|#|$)/i;
const DASH_EXT_RE = /\.mpd(\?|#|$)/i;

export function isVideoUrl(url) {
  return VIDEO_EXT_RE.test(String(url || ''));
}

export function isAudioUrl(url) {
  return AUDIO_EXT_RE.test(String(url || ''));
}

export function isSubtitleUrl(url) {
  return SUBTITLE_EXT_RE.test(String(url || ''));
}

export function isHlsUrl(url) {
  return HLS_EXT_RE.test(String(url || ''));
}

export function isDashUrl(url) {
  return DASH_EXT_RE.test(String(url || ''));
}

export function resolveUrl(candidate, baseUrl) {
  if (!candidate || typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed || trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('javascript:') || trimmed.startsWith('mailto:') || trimmed.startsWith('#')) {
    return null;
  }
  try {
    const normalized = trimmed.startsWith('//')
      ? `${new URL(baseUrl).protocol}${trimmed}`
      : trimmed;
    const parsed = new URL(normalized, baseUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    return parsed.href;
  } catch {
    return null;
  }
}

export function sanitizeFilename(name, fallback = 'video', maxLen = 120) {
  const raw = String(name || '')
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '');

  let base = raw || fallback;
  const ext = path.extname(base);
  let stem = ext ? base.slice(0, -ext.length).trim() : base;
  const safeExt = ext.replace(/[^a-zA-Z0-9.]/g, '').slice(0, 10);

  if (!stem) stem = fallback;
  if (WINDOWS_RESERVED_NAMES.has(stem.toUpperCase())) {
    stem = `${stem}_file`;
  }

  const maxStem = Math.max(12, maxLen - safeExt.length);
  if (stem.length > maxStem) {
    stem = stem.slice(0, maxStem).trim();
  }
  return `${stem}${safeExt}`;
}

export function ensureExtension(filename, ext) {
  const cleanExt = ext.startsWith('.') ? ext.toLowerCase() : `.${ext.toLowerCase()}`;
  const safe = sanitizeFilename(filename, 'video');
  const current = path.extname(safe).toLowerCase();
  if (current === cleanExt) return safe;
  const stem = current && /^\.[a-z0-9]{1,5}$/.test(current)
    ? safe.slice(0, -current.length)
    : safe;
  return sanitizeFilename(`${stem}${cleanExt}`, `video${cleanExt}`);
}

export function guessExtensionFromUrlOrMime(url, mimeType = '') {
  const lowerMime = String(mimeType || '').toLowerCase().split(';')[0].trim();
  const mimeMap = {
    'video/mp4': '.mp4',
    'video/webm': '.webm',
    'video/ogg': '.ogv',
    'video/quicktime': '.mov',
    'video/x-matroska': '.mkv',
    'video/x-flv': '.flv',
    'video/x-msvideo': '.avi',
    'video/3gpp': '.3gp',
    'video/mp2t': '.ts',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'audio/x-m4a': '.m4a',
    'audio/aac': '.aac',
    'audio/ogg': '.ogg',
    'audio/opus': '.opus',
    'audio/webm': '.weba',
    'audio/flac': '.flac',
    'audio/wav': '.wav',
    'text/vtt': '.vtt',
    'application/x-subrip': '.srt',
    'application/vnd.apple.mpegurl': '.m3u8',
    'application/x-mpegurl': '.m3u8',
    'audio/mpegurl': '.m3u8',
    'application/dash+xml': '.mpd'
  };
  if (mimeMap[lowerMime]) return mimeMap[lowerMime];

  try {
    const pathname = new URL(url).pathname;
    const ext = path.extname(pathname).toLowerCase();
    if (/^\.(mp4|webm|mov|mkv|m4v|ogv|ogg|avi|flv|3gp|wmv|ts|m2ts|mp3|m4a|aac|opus|flac|wav|weba|vtt|srt|m3u8|mpd)$/.test(ext)) {
      return ext;
    }
  } catch {
    // ignore
  }
  return '.mp4';
}

export function decodeHtmlEntities(str) {
  if (!str) return '';
  return String(str)
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    })
    .replace(/&#(\d+);/g, (_, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : _;
    });
}

export function unescapeScriptUrl(raw) {
  if (!raw) return '';
  return String(raw)
    .replace(/\\u002F/gi, '/')
    .replace(/\\u003A/gi, ':')
    .replace(/\\u003F/gi, '?')
    .replace(/\\u003D/gi, '=')
    .replace(/\\u0026/gi, '&')
    .replace(/\\u0025/gi, '%')
    .replace(/\\x2F/gi, '/')
    .replace(/\\x3A/gi, ':')
    .replace(/\\x3F/gi, '?')
    .replace(/\\x3D/gi, '=')
    .replace(/\\x26/gi, '&')
    .replace(/\\\//g, '/')
    .replace(/&amp;/gi, '&');
}

export function parseIsoDuration(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const match = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/i.exec(iso.trim());
  if (!match) return null;
  const days = Number(match[1] || 0);
  const hours = Number(match[2] || 0);
  const minutes = Number(match[3] || 0);
  const seconds = Number(match[4] || 0);
  const total = days * 86400 + hours * 3600 + minutes * 60 + seconds;
  return total > 0 ? total : null;
}

export function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return null;
  const units = ['o', 'Ko', 'Mo', 'Go', 'To'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function parseContentDispositionFilename(header) {
  if (!header || typeof header !== 'string') return null;
  const utf8Match = /filename\*\s*=\s*(?:UTF-8''|utf-8'')([^;]+)/i.exec(header);
  if (utf8Match) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      // fall through
    }
  }
  const plainMatch = /filename\s*=\s*("([^"]+)"|[^;]+)/i.exec(header);
  if (plainMatch) {
    return (plainMatch[2] || plainMatch[1]).trim();
  }
  return null;
}

export function getDomain(url) {
  try {
    return new URL(url).hostname.replace(/^www\./i, '');
  } catch {
    return '';
  }
}

export function getQualityRank(track) {
  if (!track) return 0;
  const height = Number(track.height) || 0;
  const width = Number(track.width) || 0;
  const bitrate = Number(track.bandwidth || track.tbr || 0);
  const hasBoth = track.category === 'muxed' ? 1e12 : 0;
  const streamBonus = track.category === 'video' ? 5e11 : 0;
  const audioBonus = track.category === 'audio' ? 2e11 : 0;
  return hasBoth + streamBonus + audioBonus + height * 1e6 + width * 100 + bitrate;
}
