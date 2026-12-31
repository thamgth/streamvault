import { resolveUrl, formatDuration, getDomain } from './utils.js';

const DRM_KEYSYSTEM_MAP = [
  { pattern: /edef8ba9-79d6-4ace-a3c8-27dcd51d21ed|widevine/i, name: 'Widevine' },
  { pattern: /9a04f079-9840-4286-ab92-e65be0885f95|playready/i, name: 'PlayReady' },
  { pattern: /94ce86fb-07ff-4f43-adb8-93d2fa968ca2|com\.apple\.streamingkeydelivery|fairplay/i, name: 'FairPlay' },
  { pattern: /1077efec-c0b2-4d02-ace3-3c1e52e2fb4b|clearkey/i, name: 'ClearKey' },
  { pattern: /e2719d58-a985-b3c9-781a-b030af78d30e|clearkey/i, name: 'ClearKey' },
  { pattern: /3d5e6d35-9b9a-41e8-b843-dd3c6e72c42c|chinarcd/i, name: 'ChinaDRM' }
];

function parseHlsAttributes(attrStr) {
  const attrs = {};
  const re = /([A-Z0-9-]+)=("([^"]*)"|[^,]*)/gi;
  let m;
  while ((m = re.exec(attrStr)) !== null) {
    attrs[m[1].toUpperCase()] = m[3] !== undefined ? m[3] : m[2];
  }
  return attrs;
}

function detectKeySystem(text) {
  for (const entry of DRM_KEYSYSTEM_MAP) {
    if (entry.pattern.test(text)) return entry.name;
  }
  return null;
}

function summarizeCodec(codecStr) {
  if (!codecStr) return null;
  const parts = codecStr.split(',').map((s) => s.trim()).filter(Boolean);
  const labels = parts.map((p) => {
    const low = p.toLowerCase();
    if (low.startsWith('avc1') || low.startsWith('avc3')) return 'H.264';
    if (low.startsWith('hev1') || low.startsWith('hvc1')) return 'H.265/HEVC';
    if (low.startsWith('av01')) return 'AV1';
    if (low.startsWith('vp09') || low.startsWith('vp9')) return 'VP9';
    if (low.startsWith('vp08') || low.startsWith('vp8')) return 'VP8';
    if (low.startsWith('mp4a.40.2') || low.startsWith('mp4a.40.5')) return 'AAC';
    if (low.startsWith('mp4a')) return 'AAC';
    if (low.startsWith('opus')) return 'Opus';
    if (low.startsWith('ec-3')) return 'E-AC-3';
    if (low.startsWith('ac-3')) return 'AC-3';
    if (low.startsWith('flac')) return 'FLAC';
    if (low.startsWith('wvtt')) return 'WebVTT';
    return p;
  });
  return [...new Set(labels)].join(' + ');
}

export function isHlsManifestText(text) {
  return /^\s*#EXTM3U/i.test(String(text || '').slice(0, 1024));
}

export function parseHlsManifest(text, manifestUrl) {
  const lines = String(text || '').split(/\r?\n/).map((l) => l.trim());
  const isMaster = lines.some((l) => l.startsWith('#EXT-X-STREAM-INF'));
  const isLive = !lines.some((l) => l.startsWith('#EXT-X-ENDLIST'));

  let hasDrm = false;
  let isEncrypted = false;
  const drmSystems = new Set();
  const encryptionMethods = new Set();

  for (const line of lines) {
    if (line.startsWith('#EXT-X-KEY:') || line.startsWith('#EXT-X-SESSION-KEY:')) {
      const attrs = parseHlsAttributes(line.slice(line.indexOf(':') + 1));
      const method = (attrs.METHOD || '').toUpperCase();
      if (method && method !== 'NONE') {
        isEncrypted = true;
        encryptionMethods.add(method);
        const keyformat = attrs.KEYFORMAT || '';
        const detected = detectKeySystem(`${keyformat} ${line}`);
        if (detected) {
          hasDrm = true;
          drmSystems.add(detected);
        } else if (method.includes('SAMPLE-AES') || method === 'AES-256') {
          hasDrm = true;
          drmSystems.add(method);
        }
      }
    }
  }

  const tracks = [];
  const segments = [];
  let totalDuration = 0;

  if (isMaster) {
    const audioGroups = [];
    const subtitleGroups = [];

    for (const line of lines) {
      if (line.startsWith('#EXT-X-MEDIA:')) {
        const attrs = parseHlsAttributes(line.slice('#EXT-X-MEDIA:'.length));
        const type = (attrs.TYPE || '').toUpperCase();
        const uri = attrs.URI ? resolveUrl(attrs.URI, manifestUrl) : null;
        if (type === 'AUDIO' && uri) {
          const entry = {
            url: uri,
            language: attrs.LANGUAGE || '',
            name: attrs.NAME || attrs.LANGUAGE || 'Audio',
            groupId: attrs['GROUP-ID'] || '',
            isDefault: (attrs.DEFAULT || '').toUpperCase() === 'YES'
          };
          audioGroups.push(entry);
          tracks.push({
            id: `hls-audio-${tracks.length + 1}`,
            url: uri,
            category: 'audio',
            protocol: 'hls',
            ext: 'm3u8',
            mimeType: 'application/vnd.apple.mpegurl',
            qualityLabel: `Audio · ${entry.name}`,
            language: entry.language || undefined,
            source: 'HLS Master (audio)',
            drmProtected: hasDrm,
            encrypted: isEncrypted,
            drmSystems: [...drmSystems],
            encryptionMethods: [...encryptionMethods],
            downloadMethod: hasDrm || isEncrypted ? 'blocked' : 'hls',
            isLive: false,
            domain: getDomain(uri)
          });
        } else if (type === 'SUBTITLES' && uri) {
          const entry = {
            url: uri,
            language: attrs.LANGUAGE || '',
            name: attrs.NAME || attrs.LANGUAGE || 'Sous-titres',
            groupId: attrs['GROUP-ID'] || ''
          };
          subtitleGroups.push(entry);
          tracks.push({
            id: `hls-sub-${tracks.length + 1}`,
            url: uri,
            category: 'subtitle',
            protocol: 'hls',
            ext: 'm3u8',
            mimeType: 'text/vtt',
            qualityLabel: `Sous-titres · ${entry.name}`,
            language: entry.language || undefined,
            source: 'HLS Master (sous-titres)',
            drmProtected: false,
            encrypted: false,
            downloadMethod: 'hls',
            domain: getDomain(uri)
          });
        }
      }
    }

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (!line.startsWith('#EXT-X-STREAM-INF:')) continue;
      const attrs = parseHlsAttributes(line.slice('#EXT-X-STREAM-INF:'.length));
      // Next non-empty, non-comment line is the variant URI
      let variantLine = '';
      for (let j = i + 1; j < lines.length; j += 1) {
        if (!lines[j]) continue;
        if (lines[j].startsWith('#')) continue;
        variantLine = lines[j];
        i = j;
        break;
      }
      const variantUrl = resolveUrl(variantLine, manifestUrl);
      if (!variantUrl) continue;

      let width = null;
      let height = null;
      if (attrs.RESOLUTION && /^\d+x\d+$/i.test(attrs.RESOLUTION)) {
        const [w, h] = attrs.RESOLUTION.toLowerCase().split('x').map(Number);
        width = w;
        height = h;
      }
      const bandwidth = Number(attrs['AVERAGE-BANDWIDTH'] || attrs.BANDWIDTH || 0) || null;
      const fps = Number(attrs['FRAME-RATE'] || 0) || null;
      const codecs = attrs.CODECS || null;
      const codecLabel = summarizeCodec(codecs);
      const hasSeparateAudio = Boolean(attrs.AUDIO && audioGroups.some((g) => g.groupId === attrs.AUDIO));
      const hasAudioCodec = codecs ? /(mp4a|opus|ec-3|ac-3|flac)/i.test(codecs) : !hasSeparateAudio;
      const category = hasAudioCodec && !hasSeparateAudio ? 'muxed' : (hasSeparateAudio ? 'video' : 'stream');

      tracks.push({
        id: `hls-var-${tracks.length + 1}`,
        url: variantUrl,
        masterUrl: manifestUrl,
        category,
        protocol: 'hls',
        ext: 'mp4',
        mimeType: 'application/vnd.apple.mpegurl',
        width,
        height,
        fps: fps ? Math.round(fps * 100) / 100 : null,
        bandwidth,
        bitrateKbps: bandwidth ? Math.round(bandwidth / 1000) : null,
        codecs,
        codecLabel,
        qualityLabel: height ? `${height}p` : (bandwidth ? `${Math.round(bandwidth / 1000)} kbps` : 'Flux HLS'),
        source: 'HLS Master',
        drmProtected: hasDrm,
        encrypted: isEncrypted,
        drmSystems: [...drmSystems],
        encryptionMethods: [...encryptionMethods],
        downloadMethod: hasDrm || isEncrypted ? 'blocked' : 'hls',
        domain: getDomain(variantUrl)
      });
    }
  } else {
    // Media playlist
    let pendingDuration = 0;
    let initSegmentUrl = null;
    for (const line of lines) {
      if (line.startsWith('#EXT-X-MAP:')) {
        const attrs = parseHlsAttributes(line.slice('#EXT-X-MAP:'.length));
        if (attrs.URI) {
          initSegmentUrl = resolveUrl(attrs.URI, manifestUrl);
        }
      } else if (line.startsWith('#EXTINF:')) {
        const durPart = line.slice('#EXTINF:'.length).split(',')[0];
        const dur = Number(durPart);
        if (Number.isFinite(dur) && dur > 0) {
          pendingDuration = dur;
          totalDuration += dur;
        }
      } else if (line && !line.startsWith('#')) {
        const segUrl = resolveUrl(line, manifestUrl);
        if (segUrl) {
          segments.push({ url: segUrl, duration: pendingDuration });
        }
        pendingDuration = 0;
      }
    }

    tracks.push({
      id: 'hls-media-1',
      url: manifestUrl,
      category: 'stream',
      protocol: 'hls',
      ext: initSegmentUrl ? 'mp4' : 'ts',
      mimeType: 'application/vnd.apple.mpegurl',
      duration: totalDuration || null,
      durationFormatted: formatDuration(totalDuration),
      segmentCount: segments.length,
      qualityLabel: isLive ? 'Flux HLS (Direct)' : `Flux HLS (${segments.length} segments)`,
      source: 'HLS Media',
      drmProtected: hasDrm,
      encrypted: isEncrypted,
      drmSystems: [...drmSystems],
      encryptionMethods: [...encryptionMethods],
      downloadMethod: hasDrm || isEncrypted || isLive ? 'blocked' : 'hls',
      isLive,
      domain: getDomain(manifestUrl)
    });

    return {
      type: 'hls',
      isMaster: false,
      isLive,
      hasDrm,
      isEncrypted,
      drmSystems: [...drmSystems],
      encryptionMethods: [...encryptionMethods],
      duration: totalDuration || null,
      initSegmentUrl,
      segments,
      tracks
    };
  }

  return {
    type: 'hls',
    isMaster: true,
    isLive: false,
    hasDrm,
    isEncrypted,
    drmSystems: [...drmSystems],
    encryptionMethods: [...encryptionMethods],
    duration: null,
    segments: [],
    tracks
  };
}

function parseXmlAttrs(attrString) {
  const attrs = {};
  const re = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(attrString)) !== null) {
    attrs[m[1]] = m[2];
  }
  return attrs;
}

export function isDashManifestText(text) {
  return /<MPD[\s>]/i.test(String(text || '').slice(0, 4096));
}

export function parseDashManifest(text, manifestUrl) {
  const xml = String(text || '');
  const mpdMatch = /<MPD\b([^>]*)>/i.exec(xml);
  const mpdAttrs = mpdMatch ? parseXmlAttrs(mpdMatch[1]) : {};
  const isLive = (mpdAttrs.type || 'static').toLowerCase() === 'dynamic';

  // Detect ContentProtection DRM tags
  let hasDrm = false;
  const drmSystems = new Set();
  const cpRe = /<ContentProtection\b([^>]*)(?:\/>|>([\s\S]*?)<\/ContentProtection>)/gi;
  let cpMatch;
  while ((cpMatch = cpRe.exec(xml)) !== null) {
    const attrs = parseXmlAttrs(cpMatch[1]);
    const combined = `${attrs.schemeIdUri || ''} ${attrs.value || ''} ${cpMatch[2] || ''}`;
    const detected = detectKeySystem(combined);
    if (detected) {
      hasDrm = true;
      drmSystems.add(detected);
    } else if (attrs.schemeIdUri && !/mp4protection/i.test(attrs.schemeIdUri)) {
      hasDrm = true;
      drmSystems.add('DRM');
    } else if (/cenc|cbcs|cens/i.test(combined)) {
      hasDrm = true;
      drmSystems.add('CENC');
    }
  }

  const tracks = [];
  const adaptRe = /<AdaptationSet\b([^>]*)>([\s\S]*?)<\/AdaptationSet>/gi;
  let adaptMatch;
  let index = 0;

  while ((adaptMatch = adaptRe.exec(xml)) !== null) {
    const adaptAttrs = parseXmlAttrs(adaptMatch[1]);
    const adaptBody = adaptMatch[2];
    const adaptMime = adaptAttrs.mimeType || '';
    const adaptContentType = (adaptAttrs.contentType || '').toLowerCase();
    const adaptLang = adaptAttrs.lang || '';

    const repRe = /<Representation\b([^>]*)(?:\/>|>([\s\S]*?)<\/Representation>)/gi;
    let repMatch;
    while ((repMatch = repRe.exec(adaptBody)) !== null) {
      index += 1;
      const repAttrs = parseXmlAttrs(repMatch[1]);
      const repBody = repMatch[2] || '';
      const mimeType = repAttrs.mimeType || adaptMime || '';
      const codecs = repAttrs.codecs || adaptAttrs.codecs || null;
      const width = Number(repAttrs.width || adaptAttrs.width || 0) || null;
      const height = Number(repAttrs.height || adaptAttrs.height || 0) || null;
      const bandwidth = Number(repAttrs.bandwidth || 0) || null;
      const fpsRaw = repAttrs.frameRate || adaptAttrs.frameRate || '';
      let fps = null;
      if (fpsRaw) {
        if (fpsRaw.includes('/')) {
          const [num, den] = fpsRaw.split('/').map(Number);
          if (den) fps = Math.round((num / den) * 100) / 100;
        } else {
          fps = Number(fpsRaw) || null;
        }
      }

      let category = 'stream';
      if (adaptContentType === 'audio' || mimeType.startsWith('audio/')) {
        category = 'audio';
      } else if (adaptContentType === 'text' || mimeType.startsWith('text/') || /vtt|ttml/i.test(mimeType)) {
        category = 'subtitle';
      } else if (adaptContentType === 'video' || mimeType.startsWith('video/') || height) {
        category = 'video';
      }

      // Check for direct BaseURL inside representation
      const baseUrlMatch = /<BaseURL[^>]*>([^<]+)<\/BaseURL>/i.exec(repBody);
      const directUrl = baseUrlMatch ? resolveUrl(baseUrlMatch[1].trim(), manifestUrl) : null;

      tracks.push({
        id: `dash-rep-${index}`,
        url: directUrl || manifestUrl,
        masterUrl: manifestUrl,
        category,
        protocol: 'dash',
        ext: category === 'audio' ? 'm4a' : (category === 'subtitle' ? 'vtt' : 'mp4'),
        mimeType: mimeType || 'application/dash+xml',
        width,
        height,
        fps,
        bandwidth,
        bitrateKbps: bandwidth ? Math.round(bandwidth / 1000) : null,
        codecs,
        codecLabel: summarizeCodec(codecs),
        language: adaptLang || undefined,
        qualityLabel: height
          ? `${height}p`
          : (category === 'audio'
            ? `Audio${adaptLang ? ` · ${adaptLang}` : ''}${bandwidth ? ` · ${Math.round(bandwidth / 1000)} kbps` : ''}`
            : (bandwidth ? `${Math.round(bandwidth / 1000)} kbps` : 'Flux DASH')),
        source: 'DASH MPD',
        drmProtected: hasDrm,
        encrypted: hasDrm,
        drmSystems: [...drmSystems],
        encryptionMethods: hasDrm ? [...drmSystems] : [],
        downloadMethod: hasDrm ? 'blocked' : (directUrl ? 'direct' : 'ytdlp'),
        isLive,
        domain: getDomain(directUrl || manifestUrl)
      });
    }
  }

  return {
    type: 'dash',
    isLive,
    hasDrm,
    isEncrypted: hasDrm,
    drmSystems: [...drmSystems],
    tracks
  };
}
