import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  isPrivateOrReservedIp,
  validatePublicUrl,
  isAllowedLocalHost,
  isAllowedOrigin
} from '../lib/security.js';
import { createAppServer } from '../server.js';

test('isPrivateOrReservedIp blocks loopback, private, metadata, and IPv6 local addresses', () => {
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.0.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('0.0.0.0'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('::ffff:127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('fe80::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);
  assert.equal(isPrivateOrReservedIp('93.184.216.34'), false);
  assert.equal(isPrivateOrReservedIp('2606:2800:220:1:248:1893:25c8:1946'), false);
});

test('validatePublicUrl blocks unsafe schemes and localhost', async () => {
  await assert.rejects(() => validatePublicUrl('file:///etc/passwd'));
  await assert.rejects(() => validatePublicUrl('ftp://example.com/v.mp4'));
  await assert.rejects(() => validatePublicUrl('http://127.0.0.1:8080/secret'));
  await assert.rejects(() => validatePublicUrl('http://localhost/admin'));
  await assert.rejects(() => validatePublicUrl('http://user:pass@93.184.216.34/'));
});

test('Host and Origin validation enforces loopback only', () => {
  assert.equal(isAllowedLocalHost('127.0.0.1:3847', 3847), true);
  assert.equal(isAllowedLocalHost('localhost:3847', 3847), true);
  assert.equal(isAllowedLocalHost('evil.com', 3847), false);
  assert.equal(isAllowedOrigin('http://127.0.0.1:3847', 3847), true);
  assert.equal(isAllowedOrigin('https://evil.example', 3847), false);
});

test('End-to-end API workflow: analyze HTML, expand HLS, direct download, HLS download, Range preview, DRM refusal, CSRF check', async () => {
  // Fake remote media payload
  const fakeMp4 = Buffer.from('FAKE_MP4_HEADER_STREAMVAULT_DATA_0123456789');
  const seg1 = Buffer.from('SEG1_BYTES_');
  const seg2 = Buffer.from('SEG2_BYTES!');

  const mockOrigin = http.createServer((req, res) => {
    const u = req.url || '/';
    if (u === '/page') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(`
        <html>
          <head><title>Ma Page Test</title></head>
          <body>
            <video poster="/poster.png">
              <source src="/clip.mp4" type="video/mp4" />
              <source src="/master.m3u8" type="application/vnd.apple.mpegurl" />
            </video>
          </body>
        </html>
      `);
      return;
    }
    if (u === '/clip.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': fakeMp4.length });
      res.end(fakeMp4);
      return;
    }
    if (u === '/master.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(`#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\n/vod.m3u8\n`);
      return;
    }
    if (u === '/vod.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(`#EXTM3U\n#EXTINF:2.0,\n/seg1.ts\n#EXTINF:2.0,\n/seg2.ts\n#EXT-X-ENDLIST\n`);
      return;
    }
    if (u === '/seg1.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(seg1);
      return;
    }
    if (u === '/seg2.ts') {
      res.writeHead(200, { 'Content-Type': 'video/mp2t' });
      res.end(seg2);
      return;
    }
    if (u === '/drm.m3u8') {
      res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl' });
      res.end(`#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,KEYFORMAT="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed",URI="skd://x"\n#EXTINF:2.0,\n/seg1.ts\n#EXT-X-ENDLIST\n`);
      return;
    }
    if (u === '/slow.mp4') {
      res.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': 1024 * 1024 });
      let sent = 0;
      const timer = setInterval(() => {
        if (res.writableEnded || res.destroyed) {
          clearInterval(timer);
          return;
        }
        res.write(Buffer.alloc(4096, 65));
        sent += 4096;
        if (sent >= 1024 * 1024) {
          clearInterval(timer);
          res.end();
        }
      }, 60);
      req.on('close', () => clearInterval(timer));
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });

  await new Promise((resolve) => mockOrigin.listen(0, '127.0.0.1', resolve));
  const mockPort = mockOrigin.address().port;
  const mockBase = `http://127.0.0.1:${mockPort}`;

  const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'streamvault-test-'));
  const downloadsDir = path.join(tmpRoot, 'downloads');
  const dataDir = path.join(tmpRoot, 'data');
  const binDir = path.join(tmpRoot, 'bin');

  const { server, csrfToken } = await createAppServer({
    downloadsDir,
    dataDir,
    binDir,
    allowPrivate: true // ONLY for loopback mock server inside test
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const appPort = server.address().port;
  const appBase = `http://127.0.0.1:${appPort}`;

  try {
    // 1. CSRF check: mutating API without token must fail 403
    const noTokenResp = await fetch(`${appBase}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: `${mockBase}/page` })
    });
    assert.equal(noTokenResp.status, 403);

    // 2. HTML page index serves injected token & CSP header
    const indexResp = await fetch(`${appBase}/`);
    assert.equal(indexResp.status, 200);
    assert.ok(indexResp.headers.get('content-security-policy'));
    const html = await indexResp.text();
    assert.ok(html.includes(csrfToken));

    // 3. Status endpoint
    const statusResp = await fetch(`${appBase}/api/status`);
    assert.equal(statusResp.status, 200);
    const status = await statusResp.json();
    assert.equal(status.name, 'StreamVault');
    assert.equal(status.engines.node.available, true);

    // 4. Analyze HTML page with embedded mp4 + HLS master expansion
    const analyzeResp = await fetch(`${appBase}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/page`, mode: 'direct' })
    });
    assert.equal(analyzeResp.status, 200);
    const analysis = await analyzeResp.json();
    assert.equal(analysis.title, 'Ma Page Test');
    assert.ok(analysis.tracks.some((t) => t.url === `${mockBase}/clip.mp4`));
    assert.ok(analysis.tracks.some((t) => t.url === `${mockBase}/vod.m3u8` && t.height === 360));

    // 5. Proxy download endpoint
    const proxyResp = await fetch(`${appBase}/api/proxy-download?url=${encodeURIComponent(`${mockBase}/clip.mp4`)}&filename=test.mp4`);
    assert.equal(proxyResp.status, 200);
    assert.match(proxyResp.headers.get('content-disposition') || '', /attachment/);
    const proxiedBuf = Buffer.from(await proxyResp.arrayBuffer());
    assert.deepEqual(proxiedBuf, fakeMp4);

    // 6. DRM download request refused with 403
    const drmDlResp = await fetch(`${appBase}/api/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/drm.m3u8`, method: 'hls', drmProtected: true })
    });
    assert.equal(drmDlResp.status, 403);

    // 7. Direct download job completes and supports Range preview
    const dlResp = await fetch(`${appBase}/api/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/clip.mp4`, title: 'Clip Test', method: 'direct', ext: 'mp4' })
    });
    assert.equal(dlResp.status, 201);
    const { job: createdJob } = await dlResp.json();

    const waitForDone = async (id) => {
      for (let i = 0; i < 40; i += 1) {
        await new Promise((r) => setTimeout(r, 80));
        const jResp = await fetch(`${appBase}/api/downloads`);
        const { jobs } = await jResp.json();
        const found = jobs.find((j) => j.id === id);
        if (found && ['completed', 'error', 'cancelled'].includes(found.status)) return found;
      }
      throw new Error('Timeout waiting for download job');
    };

    const doneDirect = await waitForDone(createdJob.id);
    assert.equal(doneDirect.status, 'completed');
    assert.equal(doneDirect.totalBytes, fakeMp4.length);

    const rangeResp = await fetch(`${appBase}/api/downloads/${createdJob.id}/file?inline=1`, {
      headers: { Range: 'bytes=0-9' }
    });
    assert.equal(rangeResp.status, 206);
    const slice = Buffer.from(await rangeResp.arrayBuffer());
    assert.deepEqual(slice, fakeMp4.subarray(0, 10));

    // 8. Native HLS VOD download job (when ffmpeg unavailable or bypassed)
    const hlsDlResp = await fetch(`${appBase}/api/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/vod.m3u8`, title: 'VOD HLS', method: 'hls', ext: 'ts' })
    });
    assert.equal(hlsDlResp.status, 201);
    const { job: hlsJob } = await hlsDlResp.json();
    const doneHls = await waitForDone(hlsJob.id);
    assert.equal(doneHls.status, 'completed');
    const hlsFileResp = await fetch(`${appBase}/api/downloads/${hlsJob.id}/file`);
    const hlsBytes = Buffer.from(await hlsFileResp.arrayBuffer());
    assert.deepEqual(hlsBytes, Buffer.concat([seg1, seg2]));

    // 9. Analyzing DRM manifest directly reports DRM warning and blocks download
    const drmAnalyzeResp = await fetch(`${appBase}/api/analyze`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/drm.m3u8`, mode: 'direct' })
    });
    const drmResult = await drmAnalyzeResp.json();
    assert.equal(drmResult.hasDrm, true);
    assert.equal(drmResult.tracks[0].downloadMethod, 'blocked');

    // 10. Static path traversal attempt blocked
    const travResp = await fetch(`${appBase}/..%2fserver.js`);
    assert.ok(travResp.status === 403 || travResp.status === 404);

    // 11. Active streaming download cancels cleanly and stays cancelled
    const slowResp = await fetch(`${appBase}/api/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/slow.mp4`, title: 'Slow Cancel Test', method: 'direct', ext: 'mp4' })
    });
    assert.equal(slowResp.status, 201);
    const { job: slowJob } = await slowResp.json();
    await new Promise((r) => setTimeout(r, 200));

    const cancelResp = await fetch(`${appBase}/api/downloads/${slowJob.id}/cancel`, {
      method: 'POST',
      headers: { 'X-StreamVault-Token': csrfToken }
    });
    assert.equal(cancelResp.status, 200);
    const { job: cancelledJob } = await cancelResp.json();
    assert.equal(cancelledJob.status, 'cancelled');

    await new Promise((r) => setTimeout(r, 300));
    const checkJobsResp = await fetch(`${appBase}/api/downloads`);
    const { jobs: afterJobs } = await checkJobsResp.json();
    const persisted = afterJobs.find((j) => j.id === slowJob.id);
    assert.equal(persisted.status, 'cancelled');
    const dirEntries = await fs.readdir(downloadsDir);
    assert.equal(dirEntries.some((name) => name.includes('Slow Cancel Test')), false);

    // 12. Settings API: custom download folder, askBeforeDownload toggle, per-download targetDir, and reset
    const customDir = path.join(tmpRoot, 'custom-videos');
    const setResp = await fetch(`${appBase}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ downloadsDir: customDir, askBeforeDownload: true })
    });
    assert.equal(setResp.status, 200);
    const updatedSettings = await setResp.json();
    assert.equal(path.resolve(updatedSettings.downloadsDir), path.resolve(customDir));
    assert.equal(updatedSettings.askBeforeDownload, true);

    const customDlResp = await fetch(`${appBase}/api/downloads`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ url: `${mockBase}/clip.mp4`, title: 'Custom Dir Clip', method: 'direct', ext: 'mp4', targetDir: customDir })
    });
    assert.equal(customDlResp.status, 201);
    const { job: customJob } = await customDlResp.json();
    const doneCustom = await waitForDone(customJob.id);
    assert.equal(doneCustom.status, 'completed');
    assert.ok(doneCustom.filePath.startsWith(path.resolve(customDir)));

    const resetResp = await fetch(`${appBase}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-StreamVault-Token': csrfToken },
      body: JSON.stringify({ resetDownloadsDir: true })
    });
    assert.equal(resetResp.status, 200);
    const resetSettings = await resetResp.json();
    assert.equal(path.resolve(resetSettings.downloadsDir), path.resolve(downloadsDir));
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await new Promise((resolve) => mockOrigin.close(resolve));
    await fs.rm(tmpRoot, { recursive: true, force: true }).catch(() => {});
  }
});
