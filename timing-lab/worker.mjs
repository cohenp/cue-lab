import {corroborate, estimate} from './align.js';
import {detectActivity} from './activity.js';

const maxCorrection = 30;
const hybridSearchRange = 40;
const minimumPauseSpeechCoverage = 0.4;

self.onmessage = async ({data: {samples, sampleRate, cues, start, duration, detector, diagnostics}}) => {
  const started = performance.now();
  try {
    const refinedEnergy = detector === 'energy-refined';
    const hybrid = detector === 'hybrid';
    const searchRange = hybrid ? hybridSearchRange : maxCorrection;
    const localSpeech = detector === 'silero' || hybrid
      ? await (await import('./silero.mjs')).sileroActivity(samples, sampleRate)
      : detectActivity(samples, sampleRate, refinedEnergy);
    const toMediaClock = intervals => intervals.map(([first, last]) => [first + start, last + start]);
    const speech = toMediaClock(localSpeech);
    let alignment;
    const initial = estimate(speech, cues, start, duration, searchRange,
      diagnostics || hybrid ? data => { alignment = data; } : undefined, refinedEnergy, maxCorrection);
    let energyAlignment;
    if (!initial && hybrid) {
      estimate(toMediaClock(detectActivity(samples, sampleRate)), cues, start, duration, searchRange,
        data => { energyAlignment = data; }, false, maxCorrection);
    }
    const agreement = initial ?? corroborate(alignment, energyAlignment, maxCorrection);
    let speechAlignment;
    const speechFallback = !agreement && hybrid
      ? estimate(speech, cues, start, duration, searchRange, data => { speechAlignment = data; }, 'speech', maxCorrection)
      : null;
    let correlationAlignment;
    const overlapBest = alignment?.best?.offset;
    // Give the pause check enough speech to compare, even when a window has several breaks.
    const correlation = !agreement && !speechFallback && hybrid &&
      alignment?.speechSeconds >= duration * minimumPauseSpeechCoverage &&
      Math.abs(overlapBest) <= maxCorrection
      ? estimate(speech, cues, start, duration, searchRange, data => { correlationAlignment = data; },
        'correlation', maxCorrection)
      : null;
    const pauseMatch = correlation && Math.round(Math.abs(correlation.seconds - overlapBest) * 10) <= 5
      ? {seconds: overlapBest, score: correlation.score} : null;
    const result = agreement ?? speechFallback ?? pauseMatch;
    const correction = result && (hybrid || refinedEnergy) && Math.abs(result.seconds) <= 0.5
      ? {...result, seconds: 0} : result;
    self.postMessage({correction, elapsed: performance.now() - started,
      ...(diagnostics ? {diagnostics: {speech, cues, duration, alignment, energyAlignment, speechAlignment,
        correlationAlignment,
        decision: initial ? 'single detector' : agreement ? 'detector agreement' :
          speechFallback ? 'speech coverage in both halves' : pauseMatch ? 'caption pauses' : 'abstained'}} : {})});
  } catch (error) {
    self.postMessage({error: error.message});
  }
};
