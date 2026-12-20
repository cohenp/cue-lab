const sampleRate = 16000;
const windowSeconds = 30;
let capture;

async function stop() {
  if (!capture) return;
  const previous = capture;
  capture = undefined;
  previous.stream?.getTracks().forEach(track => track.stop());
  previous.estimator?.terminate();
  await previous.context?.close();
}

async function handle({operation, tabId, streamId, cues, mediaTime, measuredAt}) {
  if (operation === 'arm') {
    if (capture) throw new Error('Stop the current tab capture before arming again.');
    const next = capture = {tabId, cursor: 0, size: 0, total: 0};
    try {
      const model = await fetch(chrome.runtime.getURL('silero.onnx'));
      if (!model.ok) throw new Error('Use the packaged Sync build with the local Silero model.');
      await model.body.cancel();
      if (capture !== next) throw new Error('Audio capture was cancelled.');
      const stream = await navigator.mediaDevices.getUserMedia({video: false, audio: {
        mandatory: {chromeMediaSource: 'tab', chromeMediaSourceId: streamId}
      }});
      if (capture !== next) {
        stream.getTracks().forEach(track => track.stop());
        throw new Error('Audio capture was cancelled.');
      }
      next.stream = stream;
      stream.getAudioTracks()[0].addEventListener('ended', () => { if (capture === next) void stop(); });
      // Use the audible output's clock for both playback and capture.
      const context = next.context = new AudioContext();
      const capacity = windowSeconds * context.sampleRate;
      next.pcm = new Float32Array(capacity);
      const source = next.source = context.createMediaStreamSource(stream);
      source.connect(context.destination);
      await context.audioWorklet.addModule('pcm-worklet.js');
      const tap = next.tap = new AudioWorkletNode(context, 'pcm-tap');
      tap.onprocessorerror = () => { next.processorFailed = true; };
      tap.port.onmessage = ({data: {samples, endFrame}}) => {
        const first = Math.min(samples.length, capacity - next.cursor);
        next.pcm.set(samples.subarray(0, first), next.cursor);
        next.pcm.set(samples.subarray(first), 0);
        next.cursor = (next.cursor + samples.length) % capacity;
        next.size = Math.min(capacity, next.size + samples.length);
        next.total += samples.length;
        next.endFrame = endFrame;
      };
      source.connect(tap).connect(context.destination);
      await context.resume();
      next.estimator = new Worker('./estimator.mjs', {type: 'module'});
      return {};
    } catch (error) {
      if (capture === next) await stop();
      throw error;
    }
  }
  if (operation === 'stop') {
    if (capture?.tabId === tabId) await stop();
    return {};
  }
  if (capture?.tabId !== tabId || !capture.estimator) throw new Error('Arm audio capture first.');
  if (capture.processorFailed) throw new Error('The audio processor could not buffer the tab.');
  const job = capture;
  const {pcm, cursor, size, total, estimator, context, endFrame} = job;
  const nativeRate = context.sampleRate;
  const capacity = pcm.length;
  if (operation === 'status') return {seconds: size / nativeRate, total: total / nativeRate};
  if (size < capacity) throw new Error(`Play continuously until 30 seconds of audio are buffered (${(size / nativeRate).toFixed(1)} s so far).`);
  if (capture.pending) throw new Error('Sync is already running.');
  const {contextTime, performanceTime} = context.getOutputTimestamp();
  const endAt = performance.timeOrigin + performanceTime + 1000 * (endFrame / nativeRate - contextTime);
  const endDelta = (endAt - measuredAt) / 1000;
  if (!Number.isFinite(endDelta) || Math.abs(endDelta) > 0.5 || !performanceTime) {
    throw new Error('Could not match the audio buffer to the video clock. Try Sync again.');
  }
  const start = mediaTime + endDelta - windowSeconds;
  job.pending = true;
  try {
    const resampler = new OfflineAudioContext(1, windowSeconds * sampleRate, sampleRate);
    const snapshot = resampler.createBuffer(1, capacity, nativeRate);
    const channel = snapshot.getChannelData(0);
    channel.set(pcm.subarray(cursor));
    channel.set(pcm.subarray(0, cursor), capacity - cursor);
    const source = resampler.createBufferSource();
    source.buffer = snapshot;
    source.connect(resampler.destination);
    source.start();
    const rendered = await resampler.startRendering();
    if (capture !== job) throw new Error('Audio capture stopped before Sync finished.');
    const samples = rendered.getChannelData(0);
    return await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('Timing analysis timed out. Arm capture again.'));
        if (capture === job) void stop().catch(() => {});
      }, 15000);
      estimator.onmessage = ({data}) => {
        clearTimeout(timeout);
        const {alignment, speechAlignment, correlationAlignment, decision} = data.diagnostics ?? {};
        resolve({correction: data.correction, error: data.error, secondsBuffered: size / nativeRate,
          secondsCaptured: total / nativeRate, evidence: {
            speechSeconds: alignment?.speechSeconds, best: alignment?.best?.offset,
            score: alignment?.best?.score, decision,
            rejectedBy: correlationAlignment?.rejectedBy ?? speechAlignment?.rejectedBy ?? alignment?.rejectedBy,
            correlation: correlationAlignment && {best: correlationAlignment.best, rival: correlationAlignment.peakAlternative,
              gap: correlationAlignment.gap},
            start, endDelta, intervals: data.diagnostics?.speech
          }});
      };
      estimator.onerror = () => { clearTimeout(timeout); reject(new Error('Timing worker could not load.')); };
      estimator.postMessage({samples, sampleRate, cues, start, duration: windowSeconds,
        detector: 'hybrid', diagnostics: true},
        [samples.buffer]);
    });
  } finally {
    job.pending = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message.target !== 'cue-capture' || sender.tab) return;
  handle(message).then(respond, error => respond({error: error.message}));
  return true;
});
