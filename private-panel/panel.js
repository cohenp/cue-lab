(() => {
function adjust(seconds) {
  const key = '__cueLabShift';
  const saved = globalThis[key];
  if (saved && saved.entries.some(({cue, applied}) =>
    cue.startTime !== applied[0] || cue.endTime !== applied[1])) {
    return 'Player changed cue timing. Reload the page to clear this test.';
  }
  function set(cue, [start, end]) {
    if (start > cue.endTime) cue.endTime = end;
    cue.startTime = start;
    cue.endTime = end;
  }
  if (seconds === 0) {
    if (!saved) return 'No shift to undo in this frame.';
    for (const {cue, original} of saved.entries) set(cue, original);
    delete globalThis[key];
    return 'Original times restored.';
  }
  const videos = [...document.querySelectorAll('video')].filter(v => !v.paused && !v.ended);
  const tracks = videos.flatMap(v => [...v.textTracks]).filter(t =>
    ['captions', 'subtitles'].includes(t.kind) && t.mode !== 'disabled' && t.cues?.length);
  const visible = tracks.filter(t => t.mode === 'showing');
  const candidates = visible.length ? visible : tracks;
  if (videos.length !== 1 || candidates.length !== 1) return 'Play one video with one readable track.';
  const cues = [...candidates[0].cues];
  if (saved && (saved.track !== candidates[0] || saved.entries.length !== cues.length ||
      cues.some(cue => !saved.originals.has(cue)))) {
    return 'Track changed. Undo before shifting another track.';
  }
  const originals = saved?.originals ?? new Map(cues.map(c => [c, [c.startTime, c.endTime]]));
  const entries = cues.map(cue => {
    const original = originals.get(cue);
    const start = Math.max(0, original[0] + seconds);
    return {cue, original, applied: [start, Math.max(start + 0.001, original[1] + seconds)]};
  });
  for (const {cue, applied} of entries) set(cue, applied);
  globalThis[key] = {track: candidates[0], originals, entries};
  return 'Shifted ' + entries.length + ' cues by ' + seconds + 's. Check visible playback.';
}


function inspect() {
// Return counts only. Never change track modes.
return (
(() => Array.from(document.querySelectorAll('video'), video => ({
  playing: !video.paused && !video.ended,
  tracks: Array.from(video.textTracks)
    .filter(t => ['subtitles', 'captions'].includes(t.kind))
    .map(t => ({
      mode: t.mode,
      count: t.cues?.length ?? null,
      // Relative reach helps spot live tracks with only a few buffered cues.
      ahead: t.cues ? Array.from(t.cues).some(c => c.startTime >= video.currentTime + 30) : false
    }))
})))()); }
const mountKey = '__cueLabPrivatePanel';
if (globalThis[mountKey]?.isConnected) {
  globalThis[mountKey].shadowRoot.querySelector('button').focus();
  return;
}

const host = document.createElement('div');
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
  <p id="status" role="status">Play one video with subtitles enabled.</p>
</section>`;
const status = shadow.querySelector('#status');
function refresh() {
  const videos = inspect();
  shadow.querySelector('#tracks').textContent = videos.map((video, index) => {
    const tracks = video.tracks.map(track =>
      track.mode + (track.count === null ? ' (cues unavailable)' : ' (' + track.count + ' cues)')
    ).join(', ');
    return 'Video ' + (index + 1) + (video.playing ? ' playing' : ' paused') +
      ' · ' + (tracks || 'no browser subtitle tracks');
  }).join(' | ') || 'No video found in the main page.';
}
function apply(seconds) {
  try {
    status.textContent = adjust(seconds);
  } catch {
    status.textContent = 'Shift failed. Reload the page to restore the original timing.';
  }
  refresh();
}
for (const button of shadow.querySelectorAll('[data-shift]')) {
  button.addEventListener('click', () => apply(Number(button.dataset.shift)));
}
shadow.querySelector('#refresh').addEventListener('click', refresh);
shadow.querySelector('#close').addEventListener('click', () => {
  if (globalThis.__cueLabShift) {
    apply(0);
    if (globalThis.__cueLabShift) return;
  }
  host.remove();
  delete globalThis[mountKey];
});
document.documentElement.append(host);
globalThis[mountKey] = host;
refresh();
})();
