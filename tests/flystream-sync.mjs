import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {action, closeCaptionRecognizer, dismissPlayerPopup, locateCue, move, navigate, observe,
  setCaptions, startPlayer, timingMatches} from './compatibility.mjs';
import {startMetrics, finishMetrics} from './sync-playback-metrics.mjs';
const {default: puppeteer} = await import('puppeteer');

const player = process.env.CUE_SYNC_PLAYER ?? 'FlyStream';
const pilots = {
  FlyStream: {url: 'https://flystream.net/', path: '/movie/1585?play=1&t=106'},
  Cinefork: {url: 'https://cinefork.net/', path: '/media/tmdb-movie-771-home-alone'}
};
const pilot = pilots[player];
assert(pilot, 'CUE_SYNC_PLAYER must be FlyStream or Cinefork.');
const site = {site: player, url: pilot.url};
const title = new URL(pilot.path, site.url).href;
const panel = '[data-cue-lab-panel]';
const injectedDelay = Number(process.env.CUE_FLYSTREAM_DELAY ?? 0);
assert(Number.isFinite(injectedDelay) && Math.abs(injectedDelay) <= 30,
  'CUE_FLYSTREAM_DELAY must be between -30 and 30 seconds.');
const requestedStart = process.env.CUE_FLYSTREAM_START ?? '146';
const checkApply = process.env.CUE_FLYSTREAM_APPLY === '1';
const browser = await puppeteer.launch({pipe: true, headless: false, enableExtensions: true,
  ignoreDefaultArgs: ['--mute-audio'], defaultViewport: {width: 1280, height: 800}});
try {
  await browser.defaultBrowserContext().setDownloadBehavior({policy: 'deny'});
  const extension = await browser.installExtension(fileURLToPath(new URL('../dist/cue-lab-sync', import.meta.url)));
  const page = await browser.newPage();
  page.on('popup', popup => void popup.close().catch(() => {}));
  for (const url of [site.url, title]) {
    const barrier = await navigate(page, url, site);
    if (barrier) throw new Error(barrier);
  }
  await dismissPlayerPopup(page);
  const video = await startPlayer(page, site);
  assert(video, 'Could not confirm feature playback.');
  const report = {detail: {}};
  await setCaptions(page, video, site, report);
  const tracks = await video.evaluate(el => [...el.textTracks]
    .filter(track => track.mode !== 'disabled' && track.cues?.length)
    .map(track => ({mode: track.mode, count: track.cues.length})));
  console.log(JSON.stringify({title: await page.title(), source: report.server ?? null,
    playback: await video.evaluate(el => el.currentTime), tracks, controls: report.detail}));
  assert.equal(tracks.length, 1, 'The intended player must have one readable caption track.');
  if (player === 'Cinefork') assert.equal(tracks[0].mode, 'showing', 'Cinefork must be using native captions.');
  const sceneStart = requestedStart === 'quiet' ? await findQuietSection(video) : Number(requestedStart);
  assert(Number.isFinite(sceneStart) && sceneStart >= 0, 'Could not choose a test section.');
  console.log(JSON.stringify({sceneStart, requestedStart}));
  async function seekToTestSection() {
    await video.evaluate((el, start) => { el.currentTime = start; }, sceneStart);
    await page.waitForFunction((el, start) => !el.seeking && !el.paused &&
      el.currentTime >= start + 0.5 && el.currentTime < start + 1.5, {timeout: 15000}, video, sceneStart);
  }
  await seekToTestSection();
  if (injectedDelay && process.env.CUE_FLYSTREAM_COMPARE !== '0') {
    await startMetrics(video);
    await page.waitForFunction(el => el.currentTime >= el.cueLabMetrics.time + 31, {timeout: 50000}, video);
    console.log(JSON.stringify({condition: 'capture off', ...await finishMetrics(video)}));
    await seekToTestSection();
  }
  await dismissPlayerPopup(page);
  await page.waitForFunction(el => {
    const playing = [...document.querySelectorAll('video')].filter(video => !video.paused && !video.ended);
    return playing.length === 1 && playing[0] === el;
  }, {timeout: 10000}, video);
  await extension.triggerAction(page);
  const click = selector => page.locator(panel + ' >>> ' + selector).setTimeout(6000).click();
  const status = () => page.$eval(panel, el => {
    const result = el.shadowRoot.querySelector('#status');
    return {result: result.dataset.result, revision: result.dataset.revision, message: result.textContent,
      bufferSeconds: result.dataset.bufferSeconds,
      evidence: result.dataset.evidence ? JSON.parse(result.dataset.evidence) : undefined};
  });
  await click('#arm');
  await startMetrics(video);
  await page.waitForFunction(selector => {
    const root = document.querySelector(selector)?.shadowRoot;
    return Number(root?.querySelector('#audio-buffer')?.dataset.total) >= 31 ||
      ['sync-error', 'capture-stopped'].includes(root?.querySelector('#status')?.dataset.result);
  }, {timeout: 55000}, panel);
  const armed = await status();
  console.log(JSON.stringify({condition: 'capture armed', ...await finishMetrics(video)}));
  assert.equal(armed.result, 'capture-armed', armed.message);
  const checkControl = process.env.CUE_FLYSTREAM_CONTROL === '1';
  const offsets = checkControl && injectedDelay ? [0, injectedDelay] : [injectedDelay];
  if (process.env.CUE_FLYSTREAM_EARLY === '1') offsets.splice(1, 0, -7);
  const failures = [];
  for (const delay of offsets) {
    const result = await runSync(page, video, click, status, delay, checkApply && delay === injectedDelay);
    if (requestedStart === 'quiet' && result.sync.result === 'sync-uncertain') continue;
    if (delay && !result.matchingSuggestion) failures.push(`${delay} s: ${result.sync.message}`);
    if (!delay && checkControl && result.sync.result !== 'sync-aligned') {
      failures.push(`Original captions: ${result.sync.message}`);
    }
  }
  assert.deepEqual(failures, []);
} finally {
  await Promise.all([browser.close(), closeCaptionRecognizer()]);
}

function findQuietSection(video) {
  return video.evaluate(el => {
    const track = [...el.textTracks].find(track => track.mode !== 'disabled' && track.cues?.length);
    const cues = [...track.cues].filter(cue => cue.endTime > 230 && cue.startTime < 560);
    const candidates = [];
    for (let start = 230; start <= 525; start += 5) {
      const end = start + 30;
      const sample = cues.filter(cue => cue.endTime > start && cue.startTime < end);
      const covered = new Set();
      for (const cue of sample) {
        for (let i = Math.max(start * 10, Math.round(cue.startTime * 10));
          i < Math.min(end * 10, Math.round(cue.endTime * 10)); i++) covered.add(i);
      }
      if (sample.length >= 4 && covered.size >= 45 && covered.size <= 125) {
        candidates.push({start, captionSeconds: covered.size / 10});
      }
    }
    return candidates.sort((a, b) => Math.abs(a.captionSeconds - 8) - Math.abs(b.captionSeconds - 8))[0]?.start;
  });
}

async function runSync(page, video, click, status, injectedDelay, checkApply) {
  const shiftedTrack = injectedDelay ? await video.evaluateHandle((el, delay) => {
    const [track] = [...el.textTracks].filter(item => item.mode !== 'disabled' && item.cues?.length);
    if (!track) throw new Error('No readable caption track remained after capture.');
    const entries = [...track.cues].map(cue => ({cue, start: cue.startTime, end: cue.endTime}));
    for (const {cue, start, end} of entries) {
      if (delay < 0) cue.startTime = start + delay;
      cue.endTime = end + delay;
      cue.startTime = start + delay;
    }
    return {track, entries};
  }, injectedDelay) : undefined;
  const countShifted = () => shiftedTrack.evaluate(({track, entries}, delay) => {
    const live = new Set(track.cues);
    const shifted = entries.filter(({cue, start, end}) => live.has(cue) &&
      cue.startTime === start + delay && cue.endTime === end + delay).length;
    const mode = track.mode;
    return {shifted, originalCount: entries.length, liveCount: live.size, mode};
  }, injectedDelay);
  try {
    const verifyDelay = async () => {
      const timing = await countShifted();
      assert(timing.mode !== 'disabled' && timing.shifted === timing.originalCount &&
        timing.shifted === timing.liveCount, 'The player changed tracks or rewrote the injected cue times.');
      return timing.shifted;
    };
    if (shiftedTrack) console.log(JSON.stringify({injectedDelay, cuesShifted: await verifyDelay()}));
    const {revision} = await status();
    await startMetrics(video);
    await click('#sync');
    await page.waitForFunction((selector, revision) => {
      const result = document.querySelector(selector)?.shadowRoot?.querySelector('#status');
      return result?.dataset.revision !== revision && result?.dataset.result !== 'sync-analyzing';
    }, {timeout: 18000}, panel, revision);
    const sync = await status();
    const playback = await finishMetrics(video);
    if (process.env.CUE_FLYSTREAM_TRACE && sync.evidence?.start !== undefined) {
      const start = sync.evidence.start;
      const cueTimes = await video.evaluate((el, start) => [...el.textTracks]
        .filter(track => track.mode !== 'disabled' && track.cues?.length)
        .flatMap(track => [...track.cues]
          .filter(cue => cue.endTime >= start - 40 && cue.startTime <= start + 70)
          .map(cue => [cue.startTime, cue.endTime])), start);
      console.log(JSON.stringify({condition: 'timing trace', injectedDelay, start, cueTimes, speech: sync.evidence.intervals}));
    }
    if (!shiftedTrack) {
      console.log(JSON.stringify({sync, injectedDelay, ...playback}));
      return {sync};
    }
    const cuesStillShifted = await verifyDelay();
    const suggestion = sync.result === 'sync-suggested' ? Number(sync.message.match(/-?[\d.]+(?= s)/)?.[0]) : null;
    const matchingSuggestion = suggestion !== null && Math.abs(suggestion + injectedDelay) <= 0.5;
    console.log(JSON.stringify({sync, injectedDelay, cuesStillShifted, suggestion, matchingSuggestion, ...playback}));
    if (checkApply && matchingSuggestion) await verifyApplySeekUndo(page, video, suggestion);
    return {sync, matchingSuggestion};
  } finally {
    if (shiftedTrack) {
      const restored = await shiftedTrack.evaluate(({entries}) => {
        for (const {cue, start, end} of entries) {
          cue.startTime = start;
          cue.endTime = end;
        }
        return entries.filter(({cue, start, end}) => cue.startTime === start && cue.endTime === end).length;
      });
      console.log(JSON.stringify({cuesRestored: restored}));
      await shiftedTrack.dispose();
    }
  }
}

async function verifyApplySeekUndo(page, video, correction) {
  const cue = await locateCue(video);
  assert(cue, 'Could not find a caption to sample for Apply, seek, and Undo.');
  const observeCue = async start => await observe(page, video, cue, start, true) ||
    await observe(page, video, cue, start);
  assert.equal(await action(page, '#apply-sync'), 'shifted');
  let applied, visible, survivedSeek, visibleAfterSeek, undone, visibleAfterUndo;
  try {
    applied = timingMatches(await locateCue(video, cue), cue, correction);
    visible = Boolean(applied && await observeCue(cue.start + correction));
    const seeked = await move(video, cue.start + 21) && await move(video, cue.start + correction + 0.35);
    survivedSeek = Boolean(seeked && timingMatches(await locateCue(video, cue), cue, correction));
    visibleAfterSeek = Boolean(survivedSeek && await observeCue(cue.start + correction));
  } finally {
    undone = await action(page, '[data-shift="0"]') === 'undone' &&
      timingMatches(await locateCue(video, cue), cue, 0);
    visibleAfterUndo = Boolean(undone && await observeCue(cue.start));
    console.log(JSON.stringify({applySeekUndo: {applied, visible, survivedSeek, visibleAfterSeek, undone, visibleAfterUndo}}));
  }
  assert(applied && survivedSeek && undone, 'Could not verify Apply, seek persistence, and Undo by cue timestamps.');
}
