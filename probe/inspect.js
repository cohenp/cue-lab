// Return counts only. Never change modes to force a download.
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
})))()
