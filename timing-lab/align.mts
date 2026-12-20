export type Interval = readonly [start: number, end: number];
type Score = {offset: number; score: number; overlapSeconds: number; captionSeconds: number; quality?: number};
type Diagnostics = {best?: Score; peakAlternative?: Score; rejectedBy: string[]} & Record<string, unknown>;
const minimumOverlap = 0.65;
const minimumLead = 0.08;

// All times use the video clock, in seconds. A negative correction advances cues.
export function estimate(speech: Interval[], cues: Interval[], start: number, duration = 30, range = 30,
  report?: (data: Diagnostics) => void, fixedCoverage: boolean | 'speech' | 'correlation' = false,
  maxCorrection = range) {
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
  const correlation = fixedCoverage === 'correlation';
  if (correlation) {
    // A one-tick gap between lines is usually a caption transition, not a pause.
    for (let i = 1; i < subtitles.length - 1; i++) {
      if (subtitles[i - 1] && subtitles[i + 1]) subtitles[i] = 1;
    }
  }
  const active = reference.reduce((count, tick) => count + tick, 0);
  if (active < ticks * 2 || length - active < ticks * 2) {
    report?.({rejectedBy: ['insufficient speech or silence'], speechSeconds: active / ticks});
    return null;
  }
  const weights = correlation ? pauseWeights(reference, 2 * ticks) : undefined;
  const weightedLength = weights?.reduce((sum, value) => sum + value, 0) ?? 0;
  const weightedActive = weights?.reduce((sum, value, index) => sum + value * reference[index], 0) ?? 0;
  const scores: Score[] = [];
  for (let offset = -radius; offset <= radius; offset++) {
    let overlap = 0;
    let captioned = 0;
    let weightedOverlap = 0;
    let weightedCaptioned = 0;
    for (let index = 0; index < length; index++) {
      const caption = subtitles[index + radius - offset];
      captioned += caption;
      overlap += reference[index] * caption;
      if (weights && caption) {
        weightedCaptioned += weights[index];
        weightedOverlap += reference[index] * weights[index];
      }
    }
    const score = weights ? binaryCorrelation(weightedOverlap, weightedActive, weightedCaptioned, weightedLength)
      : 2 * overlap / (active + captioned);
    const quality = weights ? binaryCorrelation(overlap, active, captioned, length) : undefined;
    scores.push({offset: offset / ticks, score, quality, overlapSeconds: overlap / ticks, captionSeconds: captioned / ticks});
  }
  if (fixedCoverage && !correlation) {
    // A candidate should not gain confidence by pushing captions outside the sample.
    const maxCaptionSeconds = scores.reduce((max, candidate) => Math.max(max, candidate.captionSeconds), 0);
    for (const candidate of scores) {
      candidate.score = fixedCoverage === 'speech' ? candidate.overlapSeconds / (active / ticks)
        : 2 * candidate.overlapSeconds / (active / ticks + maxCaptionSeconds);
    }
  }
  const ranked = scores.toSorted((a, b) => Math.abs(b.score - a.score) < 1e-12 ? 0 : b.score - a.score);
  const [best] = ranked;
  let bestPeakEnd = scores.indexOf(best);
  if (correlation) {
    // Ranking keeps the first point of a tie. The flat top is a single match.
    while (Math.abs(scores[bestPeakEnd + 1]?.score - best.score) < 1e-12) bestPeakEnd++;
  }
  const distinct = (candidate: Score) => Math.abs(Math.round(candidate.offset * ticks) -
    Math.round(best.offset * ticks)) > ticks / 2;
  const alternative = ranked.find(distinct);
  const peaks = report || fixedCoverage ? scores.filter((candidate, index) => distinct(candidate) &&
    (!correlation || index !== bestPeakEnd) &&
    candidate.score + 1e-12 >= (scores[index - 1]?.score ?? -Infinity) &&
    candidate.score > (scores[index + 1]?.score ?? -Infinity) + 1e-12) : [];
  const peakAlternative = peaks.toSorted((a, b) => b.score - a.score)[0];
  const rival = fixedCoverage ? peakAlternative : alternative;
  const gap = rival ? best.score - rival.score : null;
  const rejectedBy = [];
  if (Math.abs(best.offset) > maxCorrection || (correlation && Math.abs(scores[bestPeakEnd].offset) > maxCorrection)) {
    rejectedBy.push('best match exceeds the correction limit');
  }
  if ((best.quality ?? best.score) < minimumOverlap) rejectedBy.push('overlap below 0.65');
  if (gap !== null && gap + 1e-12 < minimumLead) rejectedBy.push('lead over alternative below 0.08');
  if (fixedCoverage === 'speech') {
    // Caption dwell time is not speech. Require detected speech in both halves
    // and a useful match in both, so one coincidental line cannot drive a shift.
    // Let the split move by one second toward a balance of speech so minor
    // changes in when Sync was pressed do not decide which half gets a line.
    const midpoint = Math.ceil(length / 2);
    let balance = 0;
    let split = 0;
    for (; split < length && balance * 2 < active; split++) balance += reference[split];
    split = Math.max(midpoint - ticks, Math.min(midpoint + ticks, split));
    const totals = [0, 0];
    const matches = [0, 0];
    const offset = Math.round(best.offset * ticks);
    for (let index = 0; index < length; index++) {
      const half = index < split ? 0 : 1;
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

function binaryCorrelation(overlap: number, speech: number, captions: number, total: number) {
  // Subtract the overlap expected from speech and caption coverage alone.
  const scale = Math.sqrt(speech * (total - speech) * captions * (total - captions));
  return scale ? (total * overlap - speech * captions) / scale : 0;
}

function pauseWeights(speech: Uint8Array, maxPauseWeight: number) {
  const weights = new Float64Array(speech.length).fill(1);
  let start = 0;
  while (start < speech.length) {
    if (speech[start]) { start++; continue; }
    let end = start + 1;
    while (end < speech.length && !speech[end]) end++;
    // One long pause should not decide the ranking on its own.
    weights.fill(Math.min(1, maxPauseWeight / (end - start)), start, end);
    start = end;
  }
  return weights;
}

// Voice activity locates the dialogue. Energy can refine the timing only when it
// independently points to the same region and voice activity rules out another peak.
export function corroborate(voice: Diagnostics | undefined, energy: Diagnostics | undefined, maxCorrection = Infinity) {
  if (!voice?.best || !energy?.best) return null;
  const {best, peakAlternative} = voice;
  if (Math.abs(best.offset) > maxCorrection || Math.abs(energy.best.offset) > maxCorrection) return null;
  if (energy.best.score < minimumOverlap || best.score < minimumOverlap ||
      (peakAlternative && best.score - peakAlternative.score < minimumLead) ||
      Math.round(Math.abs(best.offset - energy.best.offset) * 10) > 5) return null;
  const offset = energy.best.offset;
  return {seconds: Math.abs(offset) <= 0.5 ? 0 : offset, score: best.score};
}
