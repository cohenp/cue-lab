import assert from 'node:assert/strict';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {createWorker, PSM} from 'tesseract.js';
import {startMetrics, finishMetrics} from './sync-playback-metrics.mjs';
import {setTimeout as delay} from 'node:timers/promises';

const path = relative => fileURLToPath(new URL(relative, import.meta.url));
if (existsSync(path('../node_modules/.cue-chrome'))) process.env.PUPPETEER_CACHE_DIR ??= path('../node_modules/.cue-chrome');
assert(process.env.CUE_TIMING_VIDEO && process.env.CUE_TIMING_CAPTIONS,
  'Supply the padded dialogue WebM and its shifted cue JSON.');
process.env.CUE_TIMING_PORT = '0';
const {server} = await import('../timing-lab/serve.mjs');
const {default: puppeteer} = await import('puppeteer');
if (!server.listening) await once(server, 'listening');
let browser, ocr;
try {
  browser = await puppeteer.launch({pipe: true, enableExtensions: true, headless: !process.env.CUE_SYNC_HEADED,
    ignoreDefaultArgs: ['--mute-audio'], defaultViewport: {width: 1100, height: 900}});
  const extension = await browser.installExtension(path('../dist/cue-lab-sync'));
  const url = 'http://127.0.0.1:' + server.address().port;
  const fullBenchmark = process.env.CUE_SYNC_BENCHMARK === 'full';
  if (process.env.CUE_SYNC_BENCHMARK) {
    for (const arm of [false, true]) {
      const trial = await browser.newPage();
      try {
        await trial.goto(url);
        const player = await trial.waitForSelector('video');
        await player.evaluate(async (el, seekAt) => {
          if (!el.readyState) await new Promise(resolve => el.addEventListener('loadedmetadata', resolve, {once: true}));
          el.currentTime = seekAt;
          await el.play();
        }, fullBenchmark ? 6 : 34);
        if (arm) {
          await extension.triggerAction(trial);
          await trial.locator('[data-cue-lab-panel] >>> #arm').click();
          await trial.waitForFunction(() =>
            Number(document.querySelector('[data-cue-lab-panel]').shadowRoot.querySelector('#audio-buffer').dataset.total) > 0,
          {timeout: 12000});
        }
        await trial.waitForFunction(start => document.querySelector('video').currentTime >= start, {},
          fullBenchmark ? 10 : 38);
        await startMetrics(player);
        await delay(fullBenchmark ? 30000 : 5000);
        console.log(JSON.stringify({condition: arm ? 'capture armed' : 'capture off', ...await finishMetrics(player)}));
      } finally {
        await trial.close();
      }
    }
  }
  if (process.env.CUE_SYNC_REPEAT) {
    const offsets = process.env.CUE_SYNC_OFFSETS?.split(',').map(value => value.trim() ? Number(value) : NaN) ?? [4, 0];
    await repeatTimingTrials(browser, extension, url, Number(process.env.CUE_SYNC_REPEAT), offsets);
  } else if (!fullBenchmark) {
    const page = await browser.newPage();
    await page.goto(url);
    await page.waitForFunction(() => document.querySelector('video').textTracks[0]?.cues.length > 0);
    await page.$eval('input', input => { input.value = 0; input.dispatchEvent(new Event('input')); });
    const first = () => page.$eval('video', video => video.textTracks[0].cues[0].startTime);
    assert.equal(await first(), 27);
    const video = await page.$('video');
    await extension.triggerAction(page);
    const panel = '[data-cue-lab-panel]';
    await page.waitForSelector(panel);
    const click = selector => page.locator(panel + ' >>> ' + selector).click();
    const status = () => page.$eval(panel, el => {
      const result = el.shadowRoot.querySelector('#status');
      return {...result.dataset, message: result.textContent};
    });
    async function waitStatus(expected, timeout = 18000) {
      await page.waitForFunction(
        selector => document.querySelector(selector)?.shadowRoot.querySelector('#status')?.dataset.result,
        {}, panel);
      const deadline = Date.now() + timeout;
      while (Date.now() < deadline) {
        const current = await status();
        if (current.result === expected) return current;
        if (current.result === 'sync-error' || current.result === 'sync-uncertain') {
          throw new Error(JSON.stringify(current));
        }
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw new Error('Expected ' + expected + ', saw ' + JSON.stringify(await status()));
    }
    await video.evaluate(el => el.play());
    await click('#arm');
    await waitStatus('capture-armed');
    await click('#sync');
    await page.waitForFunction(selector => {
      const result = document.querySelector(selector).shadowRoot.querySelector('#status');
      return result.dataset.result === 'sync-error' && result.textContent.includes('30 seconds');
    }, {timeout: 6000}, panel);
    await page.waitForFunction(selector =>
      document.querySelector('video').currentTime >= 38 &&
      Number(document.querySelector(selector).shadowRoot.querySelector('#audio-buffer').dataset.total) >= 31,
    {timeout: 50000}, panel);
    await startMetrics(video);
    await click('#sync');
    await page.waitForFunction(selector => {
      const result = document.querySelector(selector).shadowRoot.querySelector('#status').dataset.result;
      return ['sync-suggested', 'sync-aligned', 'sync-error', 'sync-uncertain', 'capture-stopped'].includes(result);
    }, {timeout: 18000}, panel);
    const suggestion = await status();
    const syncMetrics = await finishMetrics(video);
    console.log(JSON.stringify({condition: 'Sync running', ...syncMetrics,
      resultMs: Math.round(syncMetrics.wallSeconds * 1000), result: suggestion.result, suggestion: suggestion.message,
      evidence: suggestion.evidence ? JSON.parse(suggestion.evidence) : undefined}));
    assert.equal(suggestion.result, 'sync-suggested', suggestion.message);
    assert.equal(suggestion.bufferSeconds, '30');
    assert(Number(suggestion.capturedSeconds) >= 31);
    const offset = Number(suggestion.message.match(/-?[\d.]+(?= s)/)?.[0]);
    assert(Math.abs(offset + 4) <= 0.5, suggestion.message);
    assert.equal(await first(), 27, 'Sync must only suggest a correction.');
    await click('#apply-sync');
    await waitStatus('shifted');
    assert(Math.abs(await first() - (27 + offset)) < 0.01);

    ocr = await createWorker('eng', 1, {
      langPath: path('../node_modules/@tesseract.js-data/eng/4.0.0_best_int'), cacheMethod: 'none'
    });
    await ocr.setParameters({tessedit_pageseg_mode: PSM.SINGLE_LINE});
    await video.evaluate(el => { el.controls = false; el.pause(); });
    async function seesLine(time) {
      await video.evaluate((el, target) => new Promise(resolve => {
        el.addEventListener('seeked', resolve, {once: true});
        el.currentTime = target;
      }), time);
      await new Promise(resolve => setTimeout(resolve, 200));
      const box = await video.boundingBox();
      const png = await page.screenshot({clip: {x: box.x + 30, y: box.y + box.height * 0.78,
        width: box.width - 60, height: box.height * 0.22}});
      const {data} = await ocr.recognize(Buffer.from(png));
      return /listen\s+celia/i.test(data.text);
    }
    assert(await seesLine(24), 'The shifted subtitle must be visible at 24 s.');
    assert(!(await seesLine(40)), 'The same subtitle must disappear when seeking away.');
    assert(await seesLine(24), 'The shifted subtitle must survive a seek away and back.');
    await click('[data-shift="0"]');
    await waitStatus('undone');
    assert.equal(await first(), 27);
    assert(!(await seesLine(24.1)), 'Undo must remove the subtitle from the shifted time.');
    assert(await seesLine(28), 'Undo must restore the subtitle at its original time.');
    console.log(JSON.stringify({offset, secondsBuffered: 30, visibleShift: true, seek: true, undo: true}));
  }
} finally {
  await ocr?.terminate();
  await browser?.close();
  server.close();
}

async function repeatTimingTrials(browser, extension, url, repeats, offsets) {
  assert(Number.isInteger(repeats) && repeats > 0, 'CUE_SYNC_REPEAT must be a positive integer.');
  assert(offsets.every(Number.isFinite), 'CUE_SYNC_OFFSETS must be a comma-separated list of numbers.');
  const firstStart = Number(process.env.CUE_SYNC_PLAY_FROM ?? 8);
  assert(Number.isFinite(firstStart) && firstStart >= 1, 'CUE_SYNC_PLAY_FROM must be at least one second.');
  const failures = [];
  for (let run = 1; run <= repeats; run++) {
    const trial = await browser.newPage();
    try {
      await trial.goto(url);
      await trial.waitForFunction(() => document.querySelector('video').textTracks[0]?.cues?.length > 0);
      const player = await trial.$('video');
      const playFrom = firstStart + run - 1;
      await player.evaluate((el, start) => { el.currentTime = start; }, playFrom - 1);
      await trial.waitForFunction(() => !document.querySelector('video').seeking);
      await extension.triggerAction(trial);
      const panel = '[data-cue-lab-panel]';
      const click = selector => trial.locator(panel + ' >>> ' + selector).click();
      const status = () => trial.$eval(panel, el => {
        const result = el.shadowRoot.querySelector('#status');
        return {...result.dataset, message: result.textContent};
      });
      await player.evaluate(el => el.play());
      // Let the seek and initial video playback settle before measuring the arm transition.
      await trial.waitForFunction(start => document.querySelector('video').currentTime >= start, {}, playFrom);
      await startMetrics(player);
      await click('#arm');
      await delay(2000);
      const startup = await finishMetrics(player);
      await startMetrics(player);
      await trial.waitForFunction(selector => {
        const root = document.querySelector(selector).shadowRoot;
        return Number(root.querySelector('#audio-buffer').dataset.total) >= 31 ||
          ['sync-error', 'capture-stopped'].includes(root.querySelector('#status').dataset.result);
      }, {timeout: 45000}, panel);
      const captureMetrics = await finishMetrics(player);
      const state = await status();
      console.log(JSON.stringify({run, condition: 'arming capture', ...startup}));
      console.log(JSON.stringify({run, condition: 'capture armed', ...captureMetrics, state: state.result}));
      assert.equal(state.result, 'capture-armed', state.message);
      if (!captureMetrics.frames || captureMetrics.stalls || startup.stalls) {
        failures.push(`Run ${run}, capture playback`);
      }
      for (const offset of run % 2 ? offsets : offsets.toReversed()) {
        await trial.$eval('input', (input, offset) => {
          input.removeAttribute('min');
          input.removeAttribute('max');
          input.value = offset - 4;
          input.dispatchEvent(new Event('input'));
        }, offset);
        const firstCueStart = await player.evaluate(el => el.textTracks[0].cues[0]?.startTime);
        assert(Math.abs(firstCueStart - (23 + offset)) < 1e-9, `Expected the fixture to inject ${offset} seconds.`);
        const {revision} = await status();
        await startMetrics(player);
        await click('#sync');
        await trial.waitForFunction((selector, revision) => {
          const result = document.querySelector(selector).shadowRoot.querySelector('#status');
          return result.dataset.revision !== revision && result.dataset.result !== 'sync-analyzing';
        }, {timeout: 18000}, panel, revision);
        const result = await status();
        const metrics = await finishMetrics(player);
        const evidence = result.evidence ? JSON.parse(result.evidence) : undefined;
        const correction = Number(result.message.match(/-?[\d.]+(?= s)/)?.[0]);
        const magnitude = Math.abs(offset);
        const expectedResult = magnitude > 30 ? 'sync-uncertain' : magnitude <= 0.5 ? 'sync-aligned' : 'sync-suggested';
        const correct = result.result === expectedResult &&
          (expectedResult !== 'sync-suggested' || (Math.abs(correction) <= 30 && Math.abs(correction + offset) <= 0.5));
        console.log(JSON.stringify({run, offset, result: result.result, message: result.message,
          resultMs: Math.round(metrics.wallSeconds * 1000), correct, ...metrics, evidence}));
        if (!correct || !metrics.frames || metrics.dropped || metrics.stalls) failures.push(`Run ${run}, offset ${offset}`);
      }
    } finally {
      await trial.close();
    }
  }
  assert.deepEqual(failures, []);
}
