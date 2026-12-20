(() => {
let shift;

function setTiming(cue, [start, end]) {
  if (start > cue.endTime) cue.endTime = end;
  cue.startTime = start;
  cue.endTime = end;
}

function hasTiming(cue, [start, end]) {
  return cue.startTime === start && cue.endTime === end;
}

function restore() {
  if (!shift) return ['undo-unavailable', 'No shift to undo in this frame.'];
  const {video, track, entries} = shift;
  shift = undefined;
  const live = new Set(video.isConnected && [...video.textTracks].includes(track) ? track.cues : []);
  let restored = 0;
  for (const [cue, {original, applied}] of entries) {
    if (!live.has(cue) || !hasTiming(cue, applied)) continue;
    try {
      setTiming(cue, original);
      if (hasTiming(cue, original)) restored++;
    } catch {
      // Leave other cues eligible for restoration.
    }
  }
  if (restored === entries.size) return ['undone', 'Original times restored.'];
  const message = `Restored ${restored} of ${entries.size} cues. The player changed the track or its timing.`;
  return [restored ? 'undo-partial' : 'undo-unavailable', message];
}

function subtitleTracks(video) {
  return [...video.textTracks].filter(track => ['captions', 'subtitles'].includes(track.kind));
}

function selectTrack() {
  const videos = [...document.querySelectorAll('video')].filter(v => !v.paused && !v.ended);
  if (videos.length !== 1) return {error: 'Play one video to shift subtitles.'};
  const [video] = videos;
  const tracks = subtitleTracks(video);
  const readable = tracks.filter(track => track.mode !== 'disabled' && track.cues?.length);
  if (readable.length !== 1 || tracks.some(track => track.mode === 'showing' && !track.cues?.length)) {
    return {error: 'Shift requires one readable track and no showing track still loading.'};
  }
  const [track] = readable;
  return {video, track};
}

function adjust(seconds) {
  if (seconds === 0) return restore();
  const {video, track, error} = selectTrack();
  if (error) return ['refused', error];
  const cues = [...track.cues];
  if (shift && (shift.video !== video || shift.track !== track || shift.entries.size !== cues.length ||
      cues.some(cue => !shift.entries.has(cue) || !hasTiming(cue, shift.entries.get(cue).applied)))) {
    return ['invalidated', 'Player changed the track or cue timing. Use Undo before shifting again.'];
  }
  shift ??= {video, track, entries: new Map()};
  for (const cue of cues) {
    const original = shift.entries.get(cue)?.original ?? [cue.startTime, cue.endTime];
    const end = original[1] + seconds;
    const start = original[0] + seconds;
    // Negative cues stay inactive. Only cues that cross zero need clipping.
    const applied = [end > 0 ? Math.max(0, start) : start, end];
    try {
      setTiming(cue, applied);
      if (!hasTiming(cue, applied)) throw new Error('Cue rejected the timestamp.');
      shift.entries.set(cue, {original, applied});
    } catch {
      shift.entries.set(cue, {original, applied: [cue.startTime, cue.endTime]});
      const [, message] = restore();
      return ['write-failed', 'Shift failed. ' + message];
    }
  }
  return ['shifted', `Shifted ${cues.length} cues by ${seconds}s. Check visible playback.`];
}


function inspect() {
  return Array.from(document.querySelectorAll('video'), video => ({
    playing: !video.paused && !video.ended,
    tracks: subtitleTracks(video).map(track => ({mode: track.mode, count: track.cues?.length ?? null}))
  }));
}
const mountKey = '__cueLabPrivatePanel';
if (globalThis[mountKey]?.isConnected) {
  globalThis[mountKey].shadowRoot.querySelector('button').focus();
  return;
}

const host = document.createElement('div');
host.setAttribute('data-cue-lab-panel', '');
host.style.cssText = 'all:initial;position:fixed;top:16px;right:16px;z-index:2147483647;max-width:calc(100vw - 32px)';
const shadow = host.attachShadow({mode: 'open'});
shadow.innerHTML = `
<style>
section { box-sizing:border-box; width:328px; max-width:100%; background:#13212d; color:#f4fbff;
  border:1px solid #58798a; border-radius:12px; padding:14px; font:14px/1.4 system-ui;
  box-shadow:0 8px 30px #0009 }
h2 { margin:0 0 8px; color:#a9ffdf; font-size:17px }
p { margin:8px 0 }
div { display:flex; gap:6px; flex-wrap:wrap }
button { font:inherit; color:#f4fbff; background:#274455; border:1px solid #7497aa;
  border-radius:6px; padding:6px 8px; cursor:pointer }
button:focus-visible { outline:2px solid #a9ffdf }
</style>
<section aria-label="Cue Lab private test">
  <h2>Cue Lab test panel</h2>
  <p id="tracks" aria-live="polite"></p>
  <div>
    <button data-shift="-5">5s earlier</button>
    <button data-shift="5">5s later</button>
    <button data-shift="0">Undo</button>
    <button id="refresh">Refresh tracks</button>
    <button id="close">Close</button>
  </div>
  <div>
    <button id="arm">Arm 30-second audio buffer</button>
    <button id="sync" disabled>Sync</button>
    <button id="apply-sync" disabled>Apply correction</button>
  </div>
  <p id="audio-buffer"></p>
  <p id="status" role="status">Play one video with subtitles enabled.</p>
</section>`;
const status = shadow.querySelector('#status');
const arm = shadow.querySelector('#arm');
const sync = shadow.querySelector('#sync');
const applySync = shadow.querySelector('#apply-sync');
const buffer = shadow.querySelector('#audio-buffer');
let armed;
let proposal;
const send = (operation, payload) => chrome.runtime.sendMessage({target: 'cue-worker', operation, ...payload});
const resetProposal = () => { proposal = undefined; applySync.disabled = true; };
const mediaEvents = ['seeking', 'ratechange', 'emptied', 'pause', 'waiting', 'ended'];

function disarm() {
  if (!armed) return;
  clearInterval(armed.timer);
  for (const event of mediaEvents) armed.video.removeEventListener(event, interrupted);
  armed = undefined;
  arm.textContent = 'Arm 30-second audio buffer';
  sync.disabled = true;
  buffer.textContent = '';
  delete buffer.dataset.total;
  resetProposal();
  return send('stop').catch(() => {});
}
function interrupted() {
  void disarm();
  report('capture-stopped', 'Playback changed. Arm again to collect a continuous sample.');
}
arm.onclick = async event => {
  if (!event.isTrusted) return;
  arm.disabled = true;
  try {
    if (armed) {
      await disarm();
      report('capture-stopped', 'Audio buffer cleared.');
      return;
    }
    const target = selectTrack();
    if (target.error || target.video.playbackRate !== 1) throw new Error(target.error || 'Play at normal speed to sync.');
    armed = target;
    for (const event of mediaEvents) target.video.addEventListener(event, interrupted);
    const result = await send('arm');
    if (result.error) throw new Error(result.error);
    if (armed !== target) return;
    sync.disabled = false;
    target.timer = setInterval(async () => {
      const state = await send('status').catch(() => null);
      if (armed !== target) return;
      if (!videoStillPresent(target)) { interrupted(); return; }
      if (state?.error) { interrupted(); return; }
      if (!state) return;
      buffer.textContent = `${Math.floor(state.seconds)} / 30 seconds buffered`;
      buffer.dataset.total = state.total;
    }, 500);
    arm.textContent = 'Stop audio buffer';
    report('capture-armed', 'Buffering tab audio locally. Sync is ready after 30 seconds of playback.');
  } catch (error) {
    await disarm();
    report('sync-error', error.message);
  } finally {
    arm.disabled = false;
  }
};
function videoStillPresent(target) {
  return host.isConnected && target.video.isConnected;
}
sync.onclick = async event => {
  if (!event.isTrusted || !armed) return;
  resetProposal();
  const target = armed;
  const {video, track} = target;
  const selected = selectTrack();
  if (selected.video !== video || selected.track !== track || shift) {
    return report('sync-error', 'Select the original track and undo any current shift before syncing.');
  }
  const mediaTime = video.currentTime;
  const measuredAt = performance.timeOrigin + performance.now();
  const entries = Array.from(track.cues, cue => [cue, [cue.startTime, cue.endTime]]);
  sync.disabled = true;
  report('sync-analyzing', 'Checking buffered audio against the selected captions…');
  try {
    const result = await send('sync', {mediaTime, measuredAt, cues: entries.map(([, times]) => times)});
    if (armed !== target) return;
    if (result.error) throw new Error(result.error);
    status.dataset.bufferSeconds = String(result.secondsBuffered);
    status.dataset.capturedSeconds = String(result.secondsCaptured);
    status.dataset.evidence = JSON.stringify(result.evidence);
    if (!result.correction) return report('sync-uncertain', 'No reliable correction.');
    const {seconds} = result.correction;
    if (!seconds) return report('sync-aligned', 'No timing shift needed.');
    proposal = {video, track, entries, seconds};
    applySync.disabled = false;
    report('sync-suggested', `Suggested correction: ${seconds.toFixed(1)} s.`);
  } catch (error) {
    if (armed === target) report('sync-error', error.message);
  } finally {
    if (armed === target) sync.disabled = false;
  }
};
applySync.onclick = event => {
  if (!event.isTrusted || !proposal) return;
  const {video, track, entries, seconds} = proposal;
  resetProposal();
  const selected = selectTrack();
  const live = new Set(track.cues);
  if (shift || selected.video !== video || selected.track !== track || live.size !== entries.length ||
      entries.some(([cue, times]) => !live.has(cue) || !hasTiming(cue, times))) {
    return report('invalidated', 'Caption timing changed. Run Sync again.');
  }
  void disarm();
  apply(seconds);
};
let revision = 0;
function report(result, message) {
  status.textContent = message;
  status.dataset.result = result;
  status.dataset.revision = String(++revision);
}
function refresh(announce = false) {
  const videos = inspect();
  const summary = shadow.querySelector('#tracks');
  summary.dataset.videos = JSON.stringify(videos);
  summary.textContent = videos.map((video, index) => {
    const tracks = video.tracks.map(track =>
      track.mode + (track.count === null ? ' (cues unavailable)' : ' (' + track.count + ' cues)')
    ).join(', ');
    return 'Video ' + (index + 1) + (video.playing ? ' playing' : ' paused') +
      ' · ' + (tracks || 'no browser subtitle tracks');
  }).join(' | ') || 'No video found in the main page.';
  if (announce) report('refreshed', 'Track list refreshed.');
}
function apply(seconds) {
  try {
    report(...adjust(seconds));
  } catch {
    report('error', 'Shift failed. Reload the page to restore the original timing.');
  }
  refresh();
}
for (const button of shadow.querySelectorAll('[data-shift]')) {
  button.addEventListener('click', () => { resetProposal(); apply(Number(button.dataset.shift)); });
}
shadow.querySelector('#refresh').addEventListener('click', () => refresh(true));
shadow.querySelector('#close').addEventListener('click', () => {
  void disarm();
  if (shift) apply(0);
  host.remove();
  delete globalThis[mountKey];
});
document.documentElement.append(host);
globalThis[mountKey] = host;
refresh();
})();
