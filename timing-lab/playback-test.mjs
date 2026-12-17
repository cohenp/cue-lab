import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {once} from 'node:events';

const cache = fileURLToPath(new URL('../node_modules/.cue-chrome', import.meta.url));
if (existsSync(cache)) process.env.PUPPETEER_CACHE_DIR ??= cache;
process.env.CUE_TIMING_PORT = '0';
const {default: puppeteer} = await import('puppeteer');
const {server} = await import('./serve.mjs');
if (!server.listening) await once(server, 'listening');
let browser;
try {
  browser = await puppeteer.launch({pipe: true});
  for (const offset of [null, 4, 0]) {
    const page = await browser.newPage();
    try {
      const detector = process.env.CUE_TIMING_DETECTOR ?? 'energy';
      await page.goto('http://127.0.0.1:' + server.address().port + '/?detector=' + encodeURIComponent(detector) +
        (process.env.CUE_TIMING_DIAGNOSTICS ? '&diagnostics' : ''));
      await page.waitForFunction(() => document.querySelector('video').textTracks.length > 0);
      const result = await page.evaluate(async offset => {
        const video = document.querySelector('video');
        const input = document.querySelector('input');
        const status = document.querySelector('#status');
        let stalls = 0;
        await video.play();
        const warmupDeadline = performance.now() + 5000;
        while (video.currentTime < 0.5 && performance.now() < warmupDeadline) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        if (video.currentTime < 0.5) throw new Error('Fixture playback did not advance.');
        video.addEventListener('waiting', () => stalls++);
        const before = video.getVideoPlaybackQuality();
        const time = video.currentTime;
        const start = performance.now();
        let responseMs = null;
        if (offset !== null) {
          input.value = offset;
          input.dispatchEvent(new Event('input'));
          document.querySelector('#estimate').click();
          while (input.disabled && performance.now() - start < 15000) {
            await new Promise(resolve => setTimeout(resolve, 10));
          }
          responseMs = Math.round(performance.now() - start);
        }
        await new Promise(resolve => setTimeout(resolve, Math.max(0, 4500 - (performance.now() - start))));
        const after = video.getVideoPlaybackQuality();
        return {offset, status: status.textContent.trim(), responseMs, stalls,
          ...(status.dataset.diagnostics ? {diagnostics: JSON.parse(status.dataset.diagnostics)} : {}),
          frames: after.totalVideoFrames - before.totalVideoFrames,
          dropped: after.droppedVideoFrames - before.droppedVideoFrames,
          mediaSeconds: Number((video.currentTime - time).toFixed(2))};
      }, offset);
      console.log(JSON.stringify({detector, ...result}));
      assert(!result.status.startsWith('Detector failed:') && result.status !== 'Estimating…', result.status);
      if (!process.env.CUE_TIMING_REPORT_ONLY) {
        if (offset === 4) assert.match(result.status, /Suggested correction: -4\.0 s/);
        if (offset === 0) assert.match(result.status, /Already synced/);
      }
      assert(result.frames > 0 && result.mediaSeconds > 3);
    } finally {
      await page.close();
    }
  }
} finally {
  await browser?.close();
  server.close();
}
