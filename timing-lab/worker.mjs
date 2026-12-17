import {corroborate, estimate} from './align.js';
import {detectActivity} from './activity.js';

self.onmessage = async ({data: {samples, sampleRate, cues, start, duration, detector, diagnostics}}) => {
  const started = performance.now();
  try {
    const refinedEnergy = detector === 'energy-refined';
    const speech = detector === 'silero' || detector === 'hybrid'
      ? await (await import('./silero.mjs')).sileroActivity(samples, sampleRate)
      : detectActivity(samples, sampleRate, refinedEnergy);
    let alignment;
    const initial = estimate(speech, cues, start, duration, 30,
      diagnostics || detector === 'hybrid' ? data => { alignment = data; } : undefined, refinedEnergy);
    let energyAlignment;
    if (!initial && detector === 'hybrid') {
      estimate(detectActivity(samples, sampleRate), cues, start, duration, 30,
        data => { energyAlignment = data; });
    }
    const agreement = initial ?? corroborate(alignment, energyAlignment);
    let speechAlignment;
    const speechFallback = !agreement && detector === 'hybrid'
      ? estimate(speech, cues, start, duration, 30, data => { speechAlignment = data; }, 'speech')
      : null;
    const result = agreement ?? speechFallback;
    const correction = result && (detector === 'hybrid' || refinedEnergy) && Math.abs(result.seconds) <= 0.5
      ? {...result, seconds: 0} : result;
    self.postMessage({correction, elapsed: performance.now() - started,
      ...(diagnostics ? {diagnostics: {speech, cues, duration, alignment, energyAlignment, speechAlignment,
        decision: initial ? 'single detector' : agreement ? 'detector agreement' :
          speechFallback ? 'speech coverage in both halves' : 'abstained'}} : {})});
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
