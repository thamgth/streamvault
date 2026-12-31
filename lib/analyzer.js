import { safeFetch, readResponseTextWithLimit, validatePublicUrl, validateSafeReferer } from './security.js';
import { extractFromHtml } from './html-extractor.js';
import {
  isHlsManifestText,
  isDashManifestText,
  parseHlsManifest,
  parseDashManifest
} from './manifest-parser.js';
import { runYtdlpExtract, buildCliCommands } from './ytdlp.js';
import {
  guessExtensionFromUrlOrMime,
  getDomain,
  getQualityRank,
  isHlsUrl,
  isDashUrl
} from './utils.js';

function deduplicateTracks(tracks) {
  const map = new Map();
  for (const track of tracks) {
    const key = track.isPreset
      ? `preset::${track.id}`
      : (track.downloadMethod === 'ytdlp' && track.formatId
        ? `ytdlp::${track.formatId}`
        : `${track.protocol}::${(track.url || '').split('#')[0]}`);

    if (!map.has(key)) {
      map.set(key, track);
    } else {
      const existing = map.get(key);
      // Merge helpful metadata
      if (!existing.height && track.height) existing.height = track.height;
      if (!existing.width && track.width) existing.width = track.width;
      if (!existing.filesize && track.filesize) existing.filesize = track.filesize;
      if (!existing.codecLabel && track.codecLabel) existing.codecLabel = track.codecLabel;
      if (!existing.thumbnail && track.thumbnail) existing.thumbnail = track.thumbnail;
      if (track.drmProtected) {
        existing.drmProtected = true;
        existing.downloadMethod = 'blocked';
      }
    }
  }
  return [...map.values()].sort((a, b) => {
    if (a.isRecommended && !b.isRecommended) return -1;
    if (!a.isRecommended && b.isRecommended) return 1;
    if (a.isPreset && !b.isPreset) return -1;
    if (!a.isPreset && b.isPreset) return 1;
    return getQualityRank(b) - getQualityRank(a);
  });
}

function decorateTracks(tracks, pageUrl) {
  return tracks.map((track, idx) => ({
    ...track,
    id: track.id || `track-${idx + 1}`,
    commands: buildCliCommands(track, pageUrl)
  }));
}

export async function analyzeUrl(rawUrl, options = {}) {
  const {
    mode = 'auto',
    referer,
    engines,
    allowPrivate = false
  } = options;

  const validated = await validatePublicUrl(rawUrl, { allowPrivate });
  const targetUrl = validated.href;
  const safeReferer = validateSafeReferer(referer);

  const warnings = [];
  let tracks = [];
  let embeds = [];
  let title = getDomain(targetUrl) || 'Analyse';
  let description = '';
  let thumbnail = null;
  let duration = null;
  let durationFormatted = null;
  let uploader = '';
  let extractionMethod = 'direct';
  let finalUrl = targetUrl;
  let ytdlpError = null;
  let hasDrm = false;

  const shouldTryYtdlpFirst =
    (mode === 'ytdlp' || mode === 'auto') &&
    engines?.ytdlp?.available &&
    !isHlsUrl(targetUrl) &&
    !isDashUrl(targetUrl);

  // If mode is explicitly ytdlp and yt-dlp is missing
  if (mode === 'ytdlp' && !engines?.ytdlp?.available) {
    throw new Error('Le moteur yt-dlp n’est pas installé. Passez en mode « Auto » ou exécutez install-engines.bat.');
  }

  // Known platform shortcut: prefer yt-dlp on video platforms in Auto mode
  const isKnownPlatform = /(?:youtube\.com|youtu\.be|vimeo\.com|dailymotion\.com|twitch\.tv|tiktok\.com|twitter\.com|x\.com|reddit\.com|instagram\.com|facebook\.com|fb\.watch|rumble\.com|streamable\.com|loom\.com|bilibili\.com)/i.test(validated.hostname);

  if (mode === 'ytdlp' || (shouldTryYtdlpFirst && isKnownPlatform)) {
    try {
      const ytResult = await runYtdlpExtract(engines.ytdlp.path, targetUrl, { referer: safeReferer });
      return {
        url: targetUrl,
        finalUrl: ytResult.webpageUrl || targetUrl,
        domain: getDomain(ytResult.webpageUrl || targetUrl),
        title: ytResult.title,
        description: ytResult.description,
        uploader: ytResult.uploader,
        thumbnail: ytResult.thumbnail,
        duration: ytResult.duration,
        durationFormatted: ytResult.durationFormatted,
        extractionMethod: `yt-dlp (${ytResult.extractor})`,
        hasDrm: ytResult.hasDrm,
        tracks: decorateTracks(deduplicateTracks(ytResult.tracks), ytResult.webpageUrl || targetUrl),
        embeds: [],
        warnings: ytResult.warnings
      };
    } catch (err) {
      if (mode === 'ytdlp') throw err;
      ytdlpError = err;
      if (err.code !== 'UNSUPPORTED_URL') {
        warnings.push({
          level: 'warning',
          code: 'YTDLP_PARTIAL',
          message: `${err.message} — Bascule vers l’analyse HTML/flux directe.`
        });
      }
    }
  }

  // Direct HTTP inspection (handles direct videos, HLS, DASH, and HTML pages)
  const reqHeaders = {};
  if (safeReferer) reqHeaders.Referer = safeReferer;

  let response;
  try {
    ({ response, finalUrl } = await safeFetch(targetUrl, {
      headers: reqHeaders,
      timeoutMs: 18000,
      allowPrivate
    }));
  } catch (err) {
    // Fallback to yt-dlp if direct fetch failed and yt-dlp is installed
    if (mode === 'auto' && engines?.ytdlp?.available && !ytdlpError) {
      const ytResult = await runYtdlpExtract(engines.ytdlp.path, targetUrl, { referer: safeReferer });
      return {
        url: targetUrl,
        finalUrl: ytResult.webpageUrl || targetUrl,
        domain: getDomain(ytResult.webpageUrl || targetUrl),
        title: ytResult.title,
        description: ytResult.description,
        uploader: ytResult.uploader,
        thumbnail: ytResult.thumbnail,
        duration: ytResult.duration,
        durationFormatted: ytResult.durationFormatted,
        extractionMethod: `yt-dlp (${ytResult.extractor})`,
        hasDrm: ytResult.hasDrm,
        tracks: decorateTracks(deduplicateTracks(ytResult.tracks), ytResult.webpageUrl || targetUrl),
        embeds: [],
        warnings: ytResult.warnings
      };
    }
    throw err;
  }

  if (response.status === 401 || response.status === 403) {
    const bodyPreview = await readResponseTextWithLimit(response, 32 * 1024);
    const isCf = /cloudflare|cf-browser-verification|Just a moment/i.test(bodyPreview);
    warnings.push({
      level: 'error',
      code: isCf ? 'BOT_PROTECTION' : 'ACCESS_DENIED',
      message: isCf
        ? `Accès bloqué par une protection anti-bot (HTTP ${response.status}). StreamVault ne contourne pas les CAPTCHAs ni les contrôles anti-bot.`
        : `Accès refusé par le site (HTTP ${response.status}). Cette page nécessite peut-être une authentification ou un abonnement.`
    });
    return {
      url: targetUrl,
      finalUrl,
      domain: getDomain(finalUrl),
      title: getDomain(finalUrl),
      description: '',
      uploader: '',
      thumbnail: null,
      duration: null,
      durationFormatted: null,
      extractionMethod: 'HTTP bloqué',
      hasDrm: false,
      tracks: [],
      embeds: [],
      warnings
    };
  }

  if (!response.ok) {
    if (response.body) try { await response.body.cancel(); } catch { /* ignore */ }
    throw new Error(`Le serveur distant a renvoyé une erreur HTTP ${response.status}.`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const contentLength = Number(response.headers.get('content-length')) || null;

  // Case A: Direct video or audio file!
  if (contentType.startsWith('video/') || contentType.startsWith('audio/')) {
    if (response.body) try { await response.body.cancel(); } catch { /* ignore */ }
    const ext = guessExtensionFromUrlOrMime(finalUrl, contentType).replace('.', '');
    const isAudio = contentType.startsWith('audio/');
    const pathBase = decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || '');
    title = pathBase || getDomain(finalUrl) || 'Vidéo directe';

    tracks.push({
      id: 'direct-1',
      url: finalUrl,
      category: isAudio ? 'audio' : 'muxed',
      protocol: 'direct',
      ext,
      mimeType: contentType.split(';')[0].trim(),
      filesize: contentLength,
      qualityLabel: isAudio ? `Audio direct (${ext.toUpperCase()})` : `Vidéo directe (${ext.toUpperCase()})`,
      source: 'Fichier direct',
      drmProtected: false,
      encrypted: false,
      drmSystems: [],
      encryptionMethods: [],
      downloadMethod: 'direct',
      domain: getDomain(finalUrl),
      isRecommended: true
    });

    return {
      url: targetUrl,
      finalUrl,
      domain: getDomain(finalUrl),
      title,
      description: '',
      uploader: '',
      thumbnail: null,
      duration: null,
      durationFormatted: null,
      extractionMethod: 'Lien média direct',
      hasDrm: false,
      tracks: decorateTracks(tracks, finalUrl),
      embeds: [],
      warnings
    };
  }

  const text = await readResponseTextWithLimit(response, 6 * 1024 * 1024);

  // Case B: HLS Manifest (.m3u8)
  if (
    contentType.includes('mpegurl') ||
    isHlsUrl(finalUrl) ||
    isHlsManifestText(text)
  ) {
    const parsedHls = parseHlsManifest(text, finalUrl);
    extractionMethod = parsedHls.isMaster ? 'Manifeste HLS (Master)' : 'Manifeste HLS (Média)';
    hasDrm = parsedHls.hasDrm;
    duration = parsedHls.duration;
    durationFormatted = parsedHls.duration ? parsedHls.tracks[0]?.durationFormatted || null : null;
    tracks = parsedHls.tracks;

    if (parsedHls.hasDrm) {
      warnings.push({
        level: 'error',
        code: 'DRM_PROTECTED',
        message: `Flux HLS protégé par DRM (${parsedHls.drmSystems.join(', ')}). StreamVault ne contourne jamais les DRM.`
      });
    } else if (parsedHls.isEncrypted) {
      warnings.push({
        level: 'warning',
        code: 'ENCRYPTED_STREAM',
        message: `Flux HLS chiffré (${parsedHls.encryptionMethods.join(', ')}). Le téléchargement direct est bloqué pour respecter le chiffrement.`
      });
    } else if (parsedHls.isLive) {
      warnings.push({
        level: 'warning',
        code: 'LIVE_STREAM',
        message: 'Flux en direct (LIVE) détecté : le téléchargement natif fonctionne uniquement sur les vidéos à la demande (VOD).'
      });
    }

    return {
      url: targetUrl,
      finalUrl,
      domain: getDomain(finalUrl),
      title: decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || 'Flux HLS'),
      description: '',
      uploader: '',
      thumbnail: null,
      duration,
      durationFormatted,
      extractionMethod,
      hasDrm,
      tracks: decorateTracks(deduplicateTracks(tracks), finalUrl),
      embeds: [],
      warnings
    };
  }

  // Case C: DASH Manifest (.mpd)
  if (
    contentType.includes('dash+xml') ||
    isDashUrl(finalUrl) ||
    isDashManifestText(text)
  ) {
    const parsedDash = parseDashManifest(text, finalUrl);
    extractionMethod = 'Manifeste DASH (MPD)';
    hasDrm = parsedDash.hasDrm;
    tracks = parsedDash.tracks;

    if (parsedDash.hasDrm) {
      warnings.push({
        level: 'error',
        code: 'DRM_PROTECTED',
        message: `Flux DASH protégé par DRM (${parsedDash.drmSystems.join(', ')}). StreamVault ne contourne jamais les DRM.`
      });
    } else if (!engines?.ytdlp?.available) {
      warnings.push({
        level: 'warning',
        code: 'ENGINE_RECOMMENDED',
        message: 'Installez yt-dlp et ffmpeg (via install-engines.bat) pour télécharger et fusionner automatiquement les pistes DASH.'
      });
    }

    return {
      url: targetUrl,
      finalUrl,
      domain: getDomain(finalUrl),
      title: decodeURIComponent(new URL(finalUrl).pathname.split('/').pop() || 'Flux DASH'),
      description: '',
      uploader: '',
      thumbnail: null,
      duration: null,
      durationFormatted: null,
      extractionMethod,
      hasDrm,
      tracks: decorateTracks(deduplicateTracks(tracks), finalUrl),
      embeds: [],
      warnings
    };
  }

  // Case D: HTML Webpage
  const htmlResult = extractFromHtml(text, finalUrl);
  title = htmlResult.title;
  description = htmlResult.description;
  thumbnail = htmlResult.thumbnail;
  duration = htmlResult.duration;
  durationFormatted = htmlResult.durationFormatted;
  embeds = htmlResult.embeds;
  tracks = [...htmlResult.tracks];
  warnings.push(...htmlResult.warnings);
  extractionMethod = 'Analyse HTML5';

  // Deep-inspect up to 4 discovered HLS/DASH manifests to list individual quality tracks!
  const manifestsToExpand = htmlResult.manifests.slice(0, 4);
  if (manifestsToExpand.length > 0) {
    await Promise.allSettled(
      manifestsToExpand.map(async (m) => {
        try {
          const { response: mResp, finalUrl: mFinal } = await safeFetch(m.url, {
            headers: { Referer: finalUrl },
            timeoutMs: 10000,
            allowPrivate
          });
          if (!mResp.ok) return;
          const mText = await readResponseTextWithLimit(mResp, 2 * 1024 * 1024);

          if (m.protocol === 'hls' || isHlsManifestText(mText)) {
            const parsed = parseHlsManifest(mText, mFinal);
            if (parsed.hasDrm || parsed.isEncrypted) {
              hasDrm = hasDrm || parsed.hasDrm;
              warnings.push({
                level: parsed.hasDrm ? 'error' : 'warning',
                code: parsed.hasDrm ? 'DRM_PROTECTED' : 'ENCRYPTED_STREAM',
                message: parsed.hasDrm
                  ? `Un flux HLS intégré est protégé par DRM (${parsed.drmSystems.join(', ')}).`
                  : `Un flux HLS intégré est chiffré (${parsed.encryptionMethods.join(', ')}).`
              });
            }
            if (parsed.tracks.length > 0) {
              // Replace generic placeholder track for this manifest with detailed variants
              tracks = tracks.filter((t) => t.url.split('#')[0] !== m.url.split('#')[0] || t.protocol !== 'hls');
              tracks.push(...parsed.tracks);
              extractionMethod = 'HTML5 + Manifeste HLS';
            }
          } else if (m.protocol === 'dash' || isDashManifestText(mText)) {
            const parsed = parseDashManifest(mText, mFinal);
            if (parsed.hasDrm) {
              hasDrm = true;
              warnings.push({
                level: 'error',
                code: 'DRM_PROTECTED',
                message: `Un flux DASH intégré est protégé par DRM (${parsed.drmSystems.join(', ')}).`
              });
            }
            if (parsed.tracks.length > 0) {
              tracks = tracks.filter((t) => t.url.split('#')[0] !== m.url.split('#')[0] || t.protocol !== 'dash');
              tracks.push(...parsed.tracks);
              extractionMethod = extractionMethod.includes('HLS')
                ? 'HTML5 + HLS + DASH'
                : 'HTML5 + Manifeste DASH';
            }
          }
        } catch {
          // Keep original manifest entry if expansion fails
        }
      })
    );
  }

  // If HTML found no direct playable tracks and yt-dlp is available in auto mode, try yt-dlp!
  if (tracks.length === 0 && mode === 'auto' && engines?.ytdlp?.available && !ytdlpError && !htmlResult.challengeDetected) {
    try {
      const ytResult = await runYtdlpExtract(engines.ytdlp.path, targetUrl, { referer: safeReferer });
      return {
        url: targetUrl,
        finalUrl: ytResult.webpageUrl || targetUrl,
        domain: getDomain(ytResult.webpageUrl || targetUrl),
        title: ytResult.title || title,
        description: ytResult.description || description,
        uploader: ytResult.uploader,
        thumbnail: ytResult.thumbnail || thumbnail,
        duration: ytResult.duration || duration,
        durationFormatted: ytResult.durationFormatted || durationFormatted,
        extractionMethod: `yt-dlp (${ytResult.extractor})`,
        hasDrm: ytResult.hasDrm,
        tracks: decorateTracks(deduplicateTracks(ytResult.tracks), ytResult.webpageUrl || targetUrl),
        embeds,
        warnings: [...warnings, ...ytResult.warnings]
      };
    } catch (err) {
      if (err.code !== 'UNSUPPORTED_URL') {
        warnings.push({
          level: 'warning',
          code: 'YTDLP_FAILED',
          message: err.message
        });
      }
    }
  }

  if (tracks.length === 0 && embeds.length > 0 && !engines?.ytdlp?.available) {
    warnings.push({
      level: 'info',
      code: 'EMBED_NEEDS_YTDLP',
      message: `${embeds.length} lecteur(s) intégré(s) détecté(s) (${[...new Set(embeds.map((e) => e.platform))].join(', ')}). Installez yt-dlp (install-engines.bat) pour extraire leurs pistes.`
    });
  }

  return {
    url: targetUrl,
    finalUrl,
    domain: getDomain(finalUrl),
    title,
    description,
    uploader,
    thumbnail,
    duration,
    durationFormatted,
    extractionMethod,
    hasDrm,
    tracks: decorateTracks(deduplicateTracks(tracks), finalUrl),
    embeds,
    warnings
  };
}
