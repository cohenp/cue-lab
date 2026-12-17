export type Interval = readonly [start: number, end: number];
type Score = {offset: number; score: number; overlapSeconds: number; captionSeconds: number};
type Diagnostics = {best?: Score; peakAlternative?: Score; rejectedBy: string[]} & Record<string, unknown>;
const minimumOverlap = 0.65;
const minimumLead = 0.08;

// All times use the video clock, in seconds. A negative correction advances cues.
export function estimate(speech: Interval[], cues: Interval[], start: number, duration = 30, range = 30,
  report?: (data: Diagnostics) => void, fixedCoverage: boolean | 'speech' = false) {
  const ticks = 10;
  const length = Math.round(duration * ticks);
  const radius = Math.round(range * ticks);
  const origin = Math.round(start * ticks);
  const mask = (intervals: Interval[], from: number, size: number) => {
    const bits = new Uint8Array(size);
    for (const [first, last] of intervals) {
      const a = Math.max(0, Math.round(first * ticks) - from);
      const b = Math.min(size, Math.round(last * ticks) - from);
      if (a < b) bits.fill(1, a, b);
    }
    return bits;
  };
  const reference = mask(speech, origin, length);
  const subtitles = mask(cues, origin - radius, length + 2 * radius);
  const active = reference.reduce((count, tick) => count + tick, 0);
  if (active < ticks * 2 || length - active < ticks * 2) {
    report?.({rejectedBy: ['insufficient speech or silence'], speechSeconds: active / ticks});
    return null;
  }
  const scores: Score[] = [];
  for (let offset = -radius; offset <= radius; offset++) {
    let overlap = 0;
    let captioned = 0;
    for (let index = 0; index < length; index++) {
      const caption = subtitles[index + radius - offset];
      captioned += caption;
      overlap += reference[index] * caption;
    }
    scores.push({offset: offset / ticks, score: 2 * overlap / (active + captioned),
      overlapSeconds: overlap / ticks, captionSeconds: captioned / ticks});
  }
  if (fixedCoverage) {
    // A candidate should not gain confidence by pushing captions outside the sample.
    const maxCaptionSeconds = scores.reduce((max, candidate) => Math.max(max, candidate.captionSeconds), 0);
    for (const candidate of scores) {
      candidate.score = fixedCoverage === 'speech' ? candidate.overlapSeconds / (active / ticks)
        : 2 * candidate.overlapSeconds / (active / ticks + maxCaptionSeconds);
    }
  }
  const ranked = scores.toSorted((a, b) => b.score - a.score);
  const [best] = ranked;
  const distinct = (candidate: Score) => Math.abs(Math.round(candidate.offset * ticks) -
    Math.round(best.offset * ticks)) > ticks / 2;
  const alternative = ranked.find(distinct);
  const peaks = report || fixedCoverage ? scores.filter((candidate, index) => distinct(candidate) &&
    candidate.score >= (scores[index - 1]?.score ?? -Infinity) &&
    candidate.score > (scores[index + 1]?.score ?? -Infinity)) : [];
  const peakAlternative = peaks.toSorted((a, b) => b.score - a.score)[0];
  const rival = fixedCoverage ? peakAlternative : alternative;
  const gap = rival ? best.score - rival.score : null;
  const rejectedBy = [];
  if (best.score < minimumOverlap) rejectedBy.push('overlap below 0.65');
  if (gap !== null && gap + 1e-12 < minimumLead) rejectedBy.push('lead over alternative below 0.08');
  if (fixedCoverage === 'speech') {
    // Caption dwell time is not speech. Require detected speech in both halves
    // and a useful match in both, so one coincidental line cannot drive a shift.
    const totals = [0, 0];
    const matches = [0, 0];
    const offset = Math.round(best.offset * ticks);
    for (let index = 0; index < length; index++) {
      const half = index < length / 2 ? 0 : 1;
      totals[half] += reference[index];
      matches[half] += reference[index] * subtitles[index + radius - offset];
    }
    if (active < 5 * ticks || totals.some((total, index) => total < 1.5 * ticks || matches[index] / total < 0.65)) {
      rejectedBy.push('speech match not supported in both halves');
    }
  }
  report?.({best, alternative, gap, peakAlternative, rejectedBy, speechSeconds: active / ticks,
    checkpoints: scores.filter(candidate => [0, -4].includes(candidate.offset))});
  if (rejectedBy.length) return null;
  return {seconds: best.offset, score: best.score};
}

// Voice activity locates the dialogue. Energy can refine the timing only when it
// independently points to the same region and voice activity rules out another peak.
export function corroborate(voice: Diagnostics | undefined, energy: Diagnostics | undefined) {
  if (!voice?.best || !energy?.best) return null;
  const {best, peakAlternative} = voice;
  if (energy.best.score < minimumOverlap || best.score < minimumOverlap ||
      (peakAlternative && best.score - peakAlternative.score < minimumLead) ||
      Math.round(Math.abs(best.offset - energy.best.offset) * 10) > 5) return null;
  const offset = energy.best.offset;
  return {seconds: Math.abs(offset) <= 0.5 ? 0 : offset, score: best.score};
}
