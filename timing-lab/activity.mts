import type {Interval} from './align.mts';

// Energy-based baseline for quiet speech. Music and loud background sound can trigger it.
export function detectActivity(samples: Float32Array, sampleRate: number, dialogueBand = false): Interval[] {
  const frame = Math.round(sampleRate * 0.02);
  const energies: number[] = [];
  const bass = 1 - Math.exp(-2 * Math.PI * 120 / sampleRate);
  const treble = 1 - Math.exp(-2 * Math.PI * 3200 / sampleRate);
  let low = 0;
  let mid = 0;
  for (let from = 0; from + frame <= samples.length; from += frame) {
    let squares = 0;
    for (let index = from; index < from + frame; index++) {
      const sample = samples[index];
      if (dialogueBand) {
        low += bass * (sample - low);
        mid += treble * (sample - low - mid);
      }
      squares += (dialogueBand ? mid : sample) ** 2;
    }
    energies.push(Math.sqrt(squares / frame));
  }
  const sorted = energies.toSorted((a, b) => a - b);
  const threshold = Math.max(0.004, (sorted[Math.floor(sorted.length / 5)] ?? 0) * (dialogueBand ? 4 : 3));
  const maxGap = dialogueBand ? 15 : 10;
  const intervals: Interval[] = [];
  let start = -1;
  let last = -1;
  const step = frame / sampleRate;
  for (let index = 0; index <= energies.length + maxGap; index++) {
    if (energies[index] >= threshold) {
      if (start < 0) start = index;
      last = index;
    } else if (start >= 0 && index - last >= maxGap) {
      if (last - start >= 5) intervals.push([start * step, (last + 1) * step]);
      start = -1;
    }
  }
  return intervals;
}
