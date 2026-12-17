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
    line((frame.frameId === 0 ? 'Main page' : 'Embedded frame ' + frame.frameId) + ' · video ' + (++videos) + (v.playing ? ' · playing' : ' · paused'));
    if (!v.tracks.length) line('No native caption or subtitle tracks detected.');
    for (const track of v.tracks) {
      const count = track.count === null ? 'cues unavailable' : track.count + ' cues';
      line(track.mode + ' · ' + count + (track.ahead ? ' · includes cues 30s ahead' : ''));
    }
  }
  if (!videos) line('No accessible video found.');
}
check().catch(() => { main.textContent = 'Cannot inspect this tab. Try a regular web page.'; });
