import {
  resolveUrl,
  decodeHtmlEntities,
  unescapeScriptUrl,
  parseIsoDuration,
  formatDuration,
  guessExtensionFromUrlOrMime,
  isVideoUrl,
  isAudioUrl,
  isSubtitleUrl,
  isHlsUrl,
  isDashUrl,
  getDomain
} from './utils.js';

function parseTagAttributes(attrText) {
  const attrs = {};
  if (!attrText) return attrs;
  const re = /([a-zA-Z0-9_:@.-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  let m;
  while ((m = re.exec(attrText)) !== null) {
    const key = m[1].toLowerCase();
    const rawVal = m[2] ?? m[3] ?? m[4] ?? '';
    attrs[key] = decodeHtmlEntities(rawVal);
  }
  return attrs;
}

const EMBED_PLATFORM_PATTERNS = [
  { name: 'YouTube', pattern: /(?:youtube\.com\/embed\/|youtube-nocookie\.com\/embed\/|youtu\.be\/)/i },
  { name: 'Vimeo', pattern: /player\.vimeo\.com\/video\//i },
  { name: 'Dailymotion', pattern: /dailymotion\.com\/embed\/video\//i },
  { name: 'Twitch', pattern: /player\.twitch\.tv\//i },
  { name: 'TikTok', pattern: /tiktok\.com\/embed\//i },
  { name: 'Streamable', pattern: /streamable\.com\/e\//i },
  { name: 'Loom', pattern: /loom\.com\/embed\//i },
  { name: 'Wistia', pattern: /fast\.wistia\.(?:net|com)\/embed\//i },
  { name: 'Rumble', pattern: /rumble\.com\/embed\//i },
  { name: 'PeerTube', pattern: /\/videos\/embed\//i },
  { name: 'Facebook', pattern: /facebook\.com\/plugins\/video\.php/i },
  { name: 'X / Twitter', pattern: /platform\.twitter\.com\/embed/i },
  { name: 'Brightcove', pattern: /players\.brightcove\.net\//i },
  { name: 'JW Player', pattern: /content\.jwplatform\.com\/players\//i }
];

const ANTI_BOT_MARKERS = [
  { name: 'Cloudflare', pattern: /cf-browser-verification|challenge-platform|__cf_chl_opt|Attention Required!\s*\|\s*Cloudflare|Just a moment\.\.\./i },
  { name: 'CAPTCHA', pattern: /class="g-recaptcha"|hcaptcha\.com\/1\/api\.js|challenges\.cloudflare\.com\/turnstile/i }
];

function detectEmbedPlatform(url) {
  for (const entry of EMBED_PLATFORM_PATTERNS) {
    if (entry.pattern.test(url)) return entry.name;
  }
  return null;
}

function classifyMediaUrl(url, explicitMime = '') {
  const mime = String(explicitMime || '').toLowerCase();
  if (isHlsUrl(url) || mime.includes('mpegurl')) {
    return { category: 'stream', protocol: 'hls', ext: 'm3u8' };
  }
  if (isDashUrl(url) || mime.includes('dash+xml')) {
    return { category: 'stream', protocol: 'dash', ext: 'mpd' };
  }
  if (isSubtitleUrl(url) || mime.startsWith('text/vtt') || mime.includes('subrip')) {
    return {
      category: 'subtitle',
      protocol: 'direct',
      ext: guessExtensionFromUrlOrMime(url, mime).replace('.', '')
    };
  }
  if (isAudioUrl(url) || mime.startsWith('audio/')) {
    return {
      category: 'audio',
      protocol: 'direct',
      ext: guessExtensionFromUrlOrMime(url, mime).replace('.', '')
    };
  }
  return {
    category: 'muxed',
    protocol: 'direct',
    ext: guessExtensionFromUrlOrMime(url, mime).replace('.', '')
  };
}

function flattenJsonLd(data, out = []) {
  if (!data) return out;
  if (Array.isArray(data)) {
    for (const item of data) flattenJsonLd(item, out);
    return out;
  }
  if (typeof data === 'object') {
    out.push(data);
    if (data['@graph']) flattenJsonLd(data['@graph'], out);
    if (data.hasPart) flattenJsonLd(data.hasPart, out);
    if (data.video) flattenJsonLd(data.video, out);
    if (data.mainEntity) flattenJsonLd(data.mainEntity, out);
  }
  return out;
}

function isMediaCandidateUrl(url) {
  if (!url) return false;
  if (/\.(?:jpg|jpeg|png|gif|webp|avif|svg|ico|css|js|mjs|woff2?|ttf|json|xml)(\?|#|$)/i.test(url)) {
    return false;
  }
  return isVideoUrl(url) || isAudioUrl(url) || isHlsUrl(url) || isDashUrl(url);
}

export function extractFromHtml(html, pageUrl) {
  const source = String(html || '');
  const tracks = [];
  const embeds = [];
  const manifests = [];
  const seenUrls = new Set();
  const seenEmbeds = new Set();
  const seenManifests = new Set();
  const warnings = [];

  let title = '';
  let description = '';
  let thumbnail = null;
  let duration = null;

  // Detect anti-bot / CAPTCHA markers (informational only, never bypassed)
  let challengeDetected = null;
  for (const marker of ANTI_BOT_MARKERS) {
    if (marker.pattern.test(source.slice(0, 60000))) {
      // Only flag if page looks like an actual challenge page (small or explicit title)
      const isShortPage = source.length < 25000;
      const isExplicitTitle = /<title[^>]*>[^<]*(?:Just a moment|Attention Required|Verify you are human|Un instant|Bot check)/i.test(source);
      if (isShortPage || isExplicitTitle) {
        challengeDetected = marker.name;
        break;
      }
    }
  }

  function addTrack(url, info = {}) {
    const resolved = resolveUrl(url, pageUrl);
    if (!resolved) return;
    const key = resolved.split('#')[0];
    if (seenUrls.has(key)) {
      // Enrich existing track if it lacked metadata
      const existing = tracks.find((t) => t.url.split('#')[0] === key);
      if (existing) {
        if (!existing.width && info.width) existing.width = info.width;
        if (!existing.height && info.height) existing.height = info.height;
        if (!existing.mimeType && info.mimeType) existing.mimeType = info.mimeType;
        if (!existing.thumbnail && info.thumbnail) existing.thumbnail = info.thumbnail;
        if (existing.height && (!existing.qualityLabel || existing.qualityLabel === 'Direct')) {
          existing.qualityLabel = `${existing.height}p`;
        }
      }
      return;
    }
    seenUrls.add(key);

    const classified = classifyMediaUrl(resolved, info.mimeType);
    const category = info.category || classified.category;
    const protocol = info.protocol || classified.protocol;
    const ext = info.ext || classified.ext;

    if (protocol === 'hls' || protocol === 'dash') {
      if (!seenManifests.has(key)) {
        seenManifests.add(key);
        manifests.push({ url: resolved, protocol, source: info.source || 'HTML' });
      }
    }

    tracks.push({
      id: `html-${tracks.length + 1}`,
      url: resolved,
      category,
      protocol,
      ext,
      mimeType: info.mimeType || (protocol === 'hls' ? 'application/vnd.apple.mpegurl' : (protocol === 'dash' ? 'application/dash+xml' : '')),
      width: info.width ? Number(info.width) || null : null,
      height: info.height ? Number(info.height) || null : null,
      language: info.language || undefined,
      label: info.label || undefined,
      thumbnail: info.thumbnail ? resolveUrl(info.thumbnail, pageUrl) : null,
      qualityLabel: info.qualityLabel
        || (info.height ? `${info.height}p` : null)
        || (protocol === 'hls' ? 'Flux HLS' : (protocol === 'dash' ? 'Flux DASH' : (category === 'audio' ? 'Audio' : (category === 'subtitle' ? (info.label || info.language || 'Sous-titres') : 'Direct')))),
      source: info.source || 'HTML',
      drmProtected: false,
      encrypted: false,
      drmSystems: [],
      encryptionMethods: [],
      downloadMethod: protocol === 'hls' ? 'hls' : (protocol === 'dash' ? 'ytdlp' : 'direct'),
      domain: getDomain(resolved)
    });
  }

  function addEmbed(url, sourceLabel) {
    const resolved = resolveUrl(url, pageUrl);
    if (!resolved) return;
    const platform = detectEmbedPlatform(resolved);
    if (!platform) return;
    const key = resolved.split('#')[0];
    if (seenEmbeds.has(key)) return;
    seenEmbeds.add(key);
    embeds.push({
      url: resolved,
      platform,
      source: sourceLabel,
      domain: getDomain(resolved)
    });
  }

  // 1. <title>
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(source);
  if (titleMatch) {
    title = decodeHtmlEntities(titleMatch[1].replace(/\s+/g, ' ').trim());
  }

  // 2. <meta> tags (OpenGraph & Twitter)
  const metaRe = /<meta\b([^>]*)>/gi;
  let metaMatch;
  let ogVideoWidth = null;
  let ogVideoHeight = null;
  let ogVideoType = '';
  const ogVideos = [];

  while ((metaMatch = metaRe.exec(source)) !== null) {
    const attrs = parseTagAttributes(metaMatch[1]);
    const prop = (attrs.property || attrs.name || '').toLowerCase();
    const content = attrs.content || '';
    if (!content) continue;

    if (prop === 'og:title' && content.length > 2) title = content;
    if ((prop === 'og:description' || prop === 'description') && !description) description = content;
    if ((prop === 'og:image' || prop === 'og:image:secure_url' || prop === 'twitter:image') && !thumbnail) {
      thumbnail = resolveUrl(content, pageUrl);
    }
    if (prop === 'og:video:width' || prop === 'twitter:player:width') ogVideoWidth = Number(content) || ogVideoWidth;
    if (prop === 'og:video:height' || prop === 'twitter:player:height') ogVideoHeight = Number(content) || ogVideoHeight;
    if (prop === 'og:video:type') ogVideoType = content;
    if (
      prop === 'og:video' ||
      prop === 'og:video:url' ||
      prop === 'og:video:secure_url' ||
      prop === 'twitter:player:stream'
    ) {
      ogVideos.push({ url: content, prop });
    }
  }

  for (const ov of ogVideos) {
    if (detectEmbedPlatform(ov.url)) {
      addEmbed(ov.url, ov.prop);
    } else if (isMediaCandidateUrl(ov.url) || /^video\//i.test(ogVideoType) || /mpegurl|dash\+xml/i.test(ogVideoType)) {
      addTrack(ov.url, {
        mimeType: ogVideoType,
        width: ogVideoWidth,
        height: ogVideoHeight,
        thumbnail,
        source: `meta ${ov.prop}`
      });
    } else {
      // Some sites put a player URL in og:video; record as embed only if clearly video-related
      addTrack(ov.url, {
        mimeType: ogVideoType || '',
        width: ogVideoWidth,
        height: ogVideoHeight,
        thumbnail,
        source: `meta ${ov.prop}`
      });
    }
  }

  // 3. <video> blocks with inner <source> and <track>
  const videoBlockRe = /<video\b([^>]*)>([\s\S]*?)<\/video>/gi;
  let videoMatch;
  while ((videoMatch = videoBlockRe.exec(source)) !== null) {
    const vAttrs = parseTagAttributes(videoMatch[1]);
    const inner = videoMatch[2];
    const poster = vAttrs.poster ? resolveUrl(vAttrs.poster, pageUrl) : thumbnail;
    if (!thumbnail && poster) thumbnail = poster;

    const vSrc = vAttrs.src || vAttrs['data-src'] || vAttrs['data-video-src'];
    if (vSrc) {
      addTrack(vSrc, {
        width: vAttrs.width,
        height: vAttrs.height,
        thumbnail: poster,
        source: '<video>'
      });
    }

    const innerSourceRe = /<source\b([^>]*)>/gi;
    let sMatch;
    while ((sMatch = innerSourceRe.exec(inner)) !== null) {
      const sAttrs = parseTagAttributes(sMatch[1]);
      const src = sAttrs.src || sAttrs['data-src'];
      if (src) {
        addTrack(src, {
          mimeType: sAttrs.type || '',
          width: sAttrs.width || vAttrs.width,
          height: sAttrs.height || vAttrs.height,
          label: sAttrs.label || sAttrs.size || '',
          thumbnail: poster,
          source: '<video> > <source>'
        });
      }
    }

    const innerTrackRe = /<track\b([^>]*)>/gi;
    let tMatch;
    while ((tMatch = innerTrackRe.exec(inner)) !== null) {
      const tAttrs = parseTagAttributes(tMatch[1]);
      const kind = (tAttrs.kind || '').toLowerCase();
      if (tAttrs.src && (!kind || kind === 'subtitles' || kind === 'captions')) {
        addTrack(tAttrs.src, {
          category: 'subtitle',
          language: tAttrs.srclang || '',
          label: tAttrs.label || tAttrs.srclang || 'Sous-titres',
          source: '<track>'
        });
      }
    }
  }

  // Also catch self-closing <video .../> or standalone <source ...>
  const standaloneVideoRe = /<video\b([^>]*?)\/?>/gi;
  let svMatch;
  while ((svMatch = standaloneVideoRe.exec(source)) !== null) {
    const attrs = parseTagAttributes(svMatch[1]);
    const src = attrs.src || attrs['data-src'] || attrs['data-video-src'];
    if (src) {
      addTrack(src, {
        width: attrs.width,
        height: attrs.height,
        thumbnail: attrs.poster || thumbnail,
        source: '<video>'
      });
    }
  }

  const standaloneSourceRe = /<source\b([^>]*)>/gi;
  let ssMatch;
  while ((ssMatch = standaloneSourceRe.exec(source)) !== null) {
    const attrs = parseTagAttributes(ssMatch[1]);
    const src = attrs.src || attrs['data-src'];
    const type = attrs.type || '';
    if (src && (type.startsWith('video/') || type.startsWith('audio/') || /mpegurl|dash\+xml/i.test(type) || isMediaCandidateUrl(src))) {
      addTrack(src, {
        mimeType: type,
        width: attrs.width,
        height: attrs.height,
        label: attrs.label || '',
        source: '<source>'
      });
    }
  }

  // 4. JSON-LD VideoObject
  const ldRe = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let ldMatch;
  while ((ldMatch = ldRe.exec(source)) !== null) {
    const rawJson = ldMatch[1].trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      const nodes = flattenJsonLd(parsed);
      for (const node of nodes) {
        const typeVal = Array.isArray(node['@type']) ? node['@type'].join(' ') : String(node['@type'] || '');
        if (!/VideoObject|MediaObject|Movie|TVEpisode|Clip/i.test(typeVal)) continue;

        if (node.name && !title) title = String(node.name);
        if (node.description && !description) description = String(node.description);
        if (node.thumbnailUrl && !thumbnail) {
          const thumbCandidate = Array.isArray(node.thumbnailUrl) ? node.thumbnailUrl[0] : node.thumbnailUrl;
          thumbnail = resolveUrl(String(thumbCandidate), pageUrl);
        }
        if (node.duration && !duration) {
          duration = parseIsoDuration(String(node.duration));
        }

        if (node.contentUrl && typeof node.contentUrl === 'string') {
          addTrack(node.contentUrl, {
            mimeType: node.encodingFormat || '',
            width: node.width?.value || node.width,
            height: node.height?.value || node.height,
            thumbnail: Array.isArray(node.thumbnailUrl) ? node.thumbnailUrl[0] : node.thumbnailUrl,
            source: 'JSON-LD VideoObject'
          });
        }
        if (node.embedUrl && typeof node.embedUrl === 'string') {
          addEmbed(node.embedUrl, 'JSON-LD embedUrl');
        }
      }
    } catch {
      // Ignore malformed JSON-LD blocks
    }
  }

  // 5. <iframe> embedded players
  const iframeRe = /<iframe\b([^>]*)>/gi;
  let ifMatch;
  while ((ifMatch = iframeRe.exec(source)) !== null) {
    const attrs = parseTagAttributes(ifMatch[1]);
    const src = attrs.src || attrs['data-src'] || attrs['data-lazy-src'];
    if (!src) continue;
    addEmbed(src, '<iframe>');
  }

  // 6. <a href="..."> direct video links
  const linkRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let aMatch;
  while ((aMatch = linkRe.exec(source)) !== null) {
    const attrs = parseTagAttributes(aMatch[1]);
    if (!attrs.href) continue;
    if (isVideoUrl(attrs.href) || isHlsUrl(attrs.href) || isDashUrl(attrs.href)) {
      const textLabel = decodeHtmlEntities(aMatch[2].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim());
      addTrack(attrs.href, {
        label: textLabel ? textLabel.slice(0, 60) : undefined,
        source: 'Lien <a href>'
      });
    }
  }

  // 7. Inline scripts & data attributes containing direct media URLs
  const scriptRe = /<script\b(?![^>]*src=)[^>]*>([\s\S]*?)<\/script>/gi;
  let scMatch;
  const mediaUrlInScriptRe = /https?(?::|\\u003A|\\x3A)(?:\/\/|\\\/\\\/|\\u002F\\u002F)[^\s"'<>\\),;]+?\.(?:mp4|webm|m3u8|mpd|mov|m4v|mp3|m4a)(?:(?:\?|\\u003F)[^\s"'<>),;]*)?/gi;
  const simpleMediaUrlRe = /https?:\/\/[^\s"'<>\\),;]+?\.(?:mp4|webm|m3u8|mpd|mov|m4v|mp3|m4a)(?:\?[^\s"'<>\\),;]*)?/gi;

  while ((scMatch = scriptRe.exec(source)) !== null) {
    const body = scMatch[1];
    if (!body || body.length > 500000) continue;
    if (!/\.(?:mp4|webm|m3u8|mpd|mov|m4v|mp3|m4a)/i.test(body)) continue;

    const unescaped = unescapeScriptUrl(body);
    let uMatch;
    while ((uMatch = simpleMediaUrlRe.exec(unescaped)) !== null) {
      const candidate = uMatch[0].replace(/\\+$/, '').replace(/[)\]}]+$/, '');
      if (isMediaCandidateUrl(candidate)) {
        addTrack(candidate, { source: 'Script de la page' });
      }
    }
    while ((uMatch = mediaUrlInScriptRe.exec(body)) !== null) {
      const candidate = unescapeScriptUrl(uMatch[0]).replace(/\\+$/, '');
      if (isMediaCandidateUrl(candidate)) {
        addTrack(candidate, { source: 'Script de la page' });
      }
    }
  }

  // 8. Check common data-* attributes with media URLs
  const dataAttrRe = /\bdata-(?:video|src|url|file|stream|hls|mp4|media|source|m3u8|mpd)[a-z0-9_-]*\s*=\s*["']([^"']+)["']/gi;
  let dMatch;
  while ((dMatch = dataAttrRe.exec(source)) !== null) {
    const val = decodeHtmlEntities(dMatch[1]);
    if (isMediaCandidateUrl(val)) {
      addTrack(val, { source: 'Attribut data-*' });
    }
  }

  if (challengeDetected) {
    warnings.push({
      level: 'error',
      code: 'BOT_PROTECTION',
      message: `Ce site affiche une page de protection anti-bot (${challengeDetected} / CAPTCHA). StreamVault ne contourne pas les protections anti-bot ni les CAPTCHAs.`
    });
  }

  return {
    title: title || getDomain(pageUrl) || 'Page web',
    description: description ? description.slice(0, 320) : '',
    thumbnail,
    duration,
    durationFormatted: formatDuration(duration),
    tracks,
    manifests,
    embeds,
    warnings,
    challengeDetected
  };
}
