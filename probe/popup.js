const main = document.querySelector('main');
function line(message) {
  const row = document.createElement('div');
  row.textContent = message;
  main.append(row);
}
async function check() {
  const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
  const run = allFrames => chrome.scripting.executeScript({
    target: {tabId: tab.id, allFrames}, files: ['inspect.js']
  });
  let frames;
  try { frames = await run(true); }
  catch { frames = await run(false); }
  main.replaceChildren();
  line(frames.length + ' frame(s) checked');
  let videos = 0;
  for (const frame of frames) for (const v of frame.result || []) {
    line('Video ' + (++videos) + (v.playing ? ' · playing' : ' · paused'));
    if (!v.tracks.length) line('No native caption or subtitle tracks detected.');
    for (const track of v.tracks) {
      const count = track.count === null ? 'cues unavailable' : track.count + ' cues';
      line(track.mode + ' · ' + count + (track.ahead ? ' · includes cues 30s ahead' : ''));
    }
  }
  if (!videos) line('No accessible video found.');
}
check().catch(() => { main.textContent = 'Cannot inspect this tab. Try a regular web page.'; });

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

const controls = document.querySelector('#controls');
controls.onclick = async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const buttons = [...controls.querySelectorAll('button')];
  for (const item of buttons) item.disabled = true;
  try {
    const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
    const [{result}] = await chrome.scripting.executeScript({
      target: {tabId: tab.id}, func: adjust, args: [Number(button.value)]
    });
    document.querySelector('#status').textContent = result;
  } catch {
    document.querySelector('#status').textContent = 'Shift failed. Reload the video page to restore timing.';
  } finally {
    for (const item of buttons) item.disabled = false;
  }
};
