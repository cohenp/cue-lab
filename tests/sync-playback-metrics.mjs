export async function startMetrics(video) {
  await video.evaluate(el => {
    const quality = el.getVideoPlaybackQuality();
    const sample = {started: performance.now(), time: el.currentTime,
      frames: quality.totalVideoFrames, dropped: quality.droppedVideoFrames, stalls: 0};
    sample.onWaiting = () => sample.stalls++;
    el.addEventListener('waiting', sample.onWaiting);
    el.cueLabMetrics = sample;
  });
}

export function finishMetrics(video) {
  return video.evaluate(el => {
    const sample = el.cueLabMetrics;
    el.removeEventListener('waiting', sample.onWaiting);
    delete el.cueLabMetrics;
    const quality = el.getVideoPlaybackQuality();
    return {
      start: sample.time,
      mediaSeconds: el.currentTime - sample.time,
      wallSeconds: (performance.now() - sample.started) / 1000,
      frames: quality.totalVideoFrames - sample.frames,
      dropped: quality.droppedVideoFrames - sample.dropped,
      stalls: sample.stalls
    };
  });
}
