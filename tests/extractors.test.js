import test from 'node:test';
import assert from 'node:assert/strict';
import { extractFromHtml } from '../lib/html-extractor.js';
import { parseHlsManifest, parseDashManifest } from '../lib/manifest-parser.js';
import { normalizeYtdlpInfo, parseYtdlpProgressLine } from '../lib/ytdlp.js';
import {
  sanitizeFilename,
  ensureExtension,
  parseIsoDuration,
  formatDuration,
  formatBytes,
  resolveUrl
} from '../lib/utils.js';

test('sanitizeFilename handles Windows reserved names and unsafe characters', () => {
  assert.equal(sanitizeFilename('CON.mp4'), 'CON_file.mp4');
  assert.equal(sanitizeFilename('ma:video*?<test>|.mp4'), 'ma video test.mp4');
  assert.equal(sanitizeFilename('../../../etc/passwd'), 'etc passwd');
  assert.equal(sanitizeFilename(''), 'video');
  assert.equal(ensureExtension('film.webm', 'mp4'), 'film.mp4');
  assert.equal(ensureExtension('clip', '.mp4'), 'clip.mp4');
});

test('duration, bytes, and URL helpers work accurately', () => {
  assert.equal(parseIsoDuration('PT1H2M3S'), 3723);
  assert.equal(formatDuration(3723), '1:02:03');
  assert.equal(formatDuration(125), '2:05');
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 Mo');
  assert.equal(resolveUrl('//cdn.example.com/v.mp4', 'https://site.example/page'), 'https://cdn.example.com/v.mp4');
  assert.equal(resolveUrl('javascript:alert(1)', 'https://site.example/'), null);
  assert.equal(resolveUrl('blob:https://site.example/123', 'https://site.example/'), null);
});

test('extractFromHtml extracts video, sources, tracks, og:video, JSON-LD, scripts, and embeds', () => {
  const html = `
    <!DOCTYPE html>
    <html>
      <head>
        <title>Super Démo</title>
        <meta property="og:title" content="Super Démo Vidéo" />
        <meta property="og:image" content="/thumb.jpg" />
        <meta property="og:video" content="https://cdn.example.com/og.mp4" />
        <meta property="og:video:width" content="1920" />
        <meta property="og:video:height" content="1080" />
        <script type="application/ld+json">
          {
            "@context": "https://schema.org",
            "@type": "VideoObject",
            "name": "LD Video",
            "duration": "PT4M15S",
            "contentUrl": "https://cdn.example.com/ld-video.mp4",
            "embedUrl": "https://player.vimeo.com/video/123456"
          }
        </script>
      </head>
      <body>
        <video poster="/poster.jpg" width="1280" height="720">
          <source src="/videos/main.mp4" type="video/mp4" />
          <source src="/videos/main.webm" type="video/webm" />
          <track kind="subtitles" src="/subs/fr.vtt" srclang="fr" label="Français" />
        </video>
        <iframe src="https://www.youtube.com/embed/dQw4w9WgXcQ"></iframe>
        <script>
          const config = { stream: "https:\\/\\/cdn.example.com\\/hls\\/master.m3u8?token=abc" };
        </script>
      </body>
    </html>
  `;

  const res = extractFromHtml(html, 'https://example.org/watch/1');
  assert.equal(res.title, 'Super Démo Vidéo');
  assert.equal(res.thumbnail, 'https://example.org/thumb.jpg');
  assert.equal(res.duration, 255);
  assert.equal(res.durationFormatted, '4:15');

  const urls = res.tracks.map((t) => t.url);
  assert.ok(urls.includes('https://cdn.example.com/og.mp4'));
  assert.ok(urls.includes('https://cdn.example.com/ld-video.mp4'));
  assert.ok(urls.includes('https://example.org/videos/main.mp4'));
  assert.ok(urls.includes('https://example.org/videos/main.webm'));
  assert.ok(urls.includes('https://example.org/subs/fr.vtt'));
  assert.ok(urls.includes('https://cdn.example.com/hls/master.m3u8?token=abc'));

  assert.equal(res.manifests.length, 1);
  assert.equal(res.manifests[0].protocol, 'hls');

  const platforms = res.embeds.map((e) => e.platform);
  assert.ok(platforms.includes('YouTube'));
  assert.ok(platforms.includes('Vimeo'));
});

test('extractFromHtml detects anti-bot challenge page without attempting bypass', () => {
  const challengeHtml = `<html><head><title>Just a moment...</title></head><body><div id="challenge-platform"></div></body></html>`;
  const res = extractFromHtml(challengeHtml, 'https://blocked.example/');
  assert.equal(res.challengeDetected, 'Cloudflare');
  assert.ok(res.warnings.some((w) => w.code === 'BOT_PROTECTION'));
});

test('parseHlsManifest parses master playlist variants and audio groups', () => {
  const m3u8 = `
    #EXTM3U
    #EXT-X-VERSION:4
    #EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Français",LANGUAGE="fr",DEFAULT=YES,URI="audio/fr.m3u8"
    #EXT-X-STREAM-INF:BANDWIDTH=1500000,RESOLUTION=1280x720,FRAME-RATE=30,CODECS="avc1.4d401f,mp4a.40.2",AUDIO="aud"
    720p/index.m3u8
    #EXT-X-STREAM-INF:BANDWIDTH=4500000,RESOLUTION=1920x1080,FRAME-RATE=60,CODECS="avc1.64002a,mp4a.40.2",AUDIO="aud"
    1080p/index.m3u8
  `;
  const parsed = parseHlsManifest(m3u8, 'https://cdn.example.com/live/master.m3u8');
  assert.equal(parsed.isMaster, true);
  assert.equal(parsed.hasDrm, false);
  assert.equal(parsed.isEncrypted, false);
  assert.equal(parsed.tracks.length, 3);
  const hd = parsed.tracks.find((t) => t.height === 1080);
  assert.ok(hd);
  assert.equal(hd.url, 'https://cdn.example.com/live/1080p/index.m3u8');
  assert.equal(hd.fps, 60);
  assert.equal(hd.codecLabel, 'H.264 + AAC');
});

test('parseHlsManifest detects DRM and AES-128 encryption', () => {
  const drmM3u8 = `
    #EXTM3U
    #EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key.example",KEYFORMAT="com.apple.streamingkeydelivery"
    #EXTINF:6.0,
    seg0.ts
    #EXT-X-ENDLIST
  `;
  const parsed = parseHlsManifest(drmM3u8, 'https://cdn.example.com/drm.m3u8');
  assert.equal(parsed.hasDrm, true);
  assert.equal(parsed.isEncrypted, true);
  assert.ok(parsed.drmSystems.includes('FairPlay'));
  assert.equal(parsed.tracks[0].downloadMethod, 'blocked');
});

test('parseDashManifest parses representations and detects Widevine DRM', () => {
  const mpd = `<?xml version="1.0"?>
  <MPD type="static">
    <Period>
      <AdaptationSet contentType="video" mimeType="video/mp4">
        <ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed" />
        <Representation id="1" bandwidth="2500000" width="1920" height="1080" codecs="avc1.640028" frameRate="30000/1001" />
      </AdaptationSet>
      <AdaptationSet contentType="audio" mimeType="audio/mp4" lang="fr">
        <Representation id="2" bandwidth="128000" codecs="mp4a.40.2" />
      </AdaptationSet>
    </Period>
  </MPD>`;
  const parsed = parseDashManifest(mpd, 'https://cdn.example.com/manifest.mpd');
  assert.equal(parsed.hasDrm, true);
  assert.ok(parsed.drmSystems.includes('Widevine'));
  assert.equal(parsed.tracks.length, 2);
  assert.equal(parsed.tracks[0].downloadMethod, 'blocked');
  assert.equal(parsed.tracks[0].height, 1080);
});

test('normalizeYtdlpInfo builds merged video+audio presets per resolution and MP3 preset', () => {
  const info = {
    title: 'Test YT',
    duration: 95,
    extractor_key: 'Youtube',
    webpage_url: 'https://www.youtube.com/watch?v=abc',
    formats: [
      { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 128, filesize: 1000000, url: 'https://rr.example/a' },
      { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, width: 1920, fps: 30, filesize: 5000000, url: 'https://rr.example/v1080' },
      { format_id: '136', ext: 'mp4', vcodec: 'avc1.4d401f', acodec: 'none', height: 720, width: 1280, fps: 30, filesize: 3000000, url: 'https://rr.example/v720' },
      { format_id: '18', ext: 'mp4', vcodec: 'avc1.42001E', acodec: 'mp4a.40.2', height: 360, width: 640, filesize: 1500000, url: 'https://rr.example/m' }
    ]
  };
  const normalized = normalizeYtdlpInfo(info, info.webpage_url);
  assert.equal(normalized.tracks[0].id, 'ytdlp-merged-1080p');
  assert.equal(normalized.tracks[0].isRecommended, true);
  assert.equal(normalized.tracks[0].category, 'muxed');
  assert.equal(normalized.tracks[0].filesize, 6000000);
  assert.match(normalized.tracks[0].formatId, /137\+bestaudio/);

  const merged720 = normalized.tracks.find((t) => t.id === 'ytdlp-merged-720p');
  assert.ok(merged720);
  assert.equal(merged720.category, 'muxed');
  assert.equal(merged720.filesize, 4000000);
  assert.match(merged720.formatId, /136\+bestaudio/);

  const merged360 = normalized.tracks.find((t) => t.id === 'ytdlp-merged-360p');
  assert.ok(merged360);
  assert.equal(merged360.formatId, '18');

  const mp3Preset = normalized.tracks.find((t) => t.id === 'ytdlp-best-audio-mp3');
  assert.ok(mp3Preset);
  assert.equal(mp3Preset.audioOnly, true);
  assert.equal(mp3Preset.ext, 'mp3');

  const prog = parseYtdlpProgressLine('[download]  54.2% of   20.00MiB at    2.50MiB/s ETA 00:04');
  assert.equal(prog.progress, 54.2);
  assert.equal(prog.totalBytes, 20 * 1024 * 1024);
  assert.equal(prog.speedBps, Math.round(2.5 * 1024 * 1024));
  assert.equal(prog.eta, '00:04');
});
