import assert from 'node:assert/strict';
import {test} from 'node:test';
import {corroborate, estimate} from './align.mts';
import {speech, shifted} from './scenario.mjs';

for (const offset of [-30, -6, 0, 4, 16, 30]) {
  test('recovers injected delay ' + offset, () => {
    assert.equal(estimate(speech, shifted(offset), 0)?.seconds, -offset || 0);
  });
}
test('abstains on silence or ambiguous repeated patterns', () => {
  assert.equal(estimate([], speech, 0), null);
  assert.equal(estimate(speech, [], 0), null);
  const repeating = Array.from({length: 40}, (_, index) => [index * 2, index * 2 + 1]);
  assert.equal(estimate(repeating, repeating, 30), null);
  assert.equal(estimate(repeating, repeating, 30, 30, 30, undefined, true), null);
});

test('fixed coverage keeps the same caption budget for alternative offsets', () => {
  let diagnostics;
  const result = estimate(speech, shifted(4), 0, 30, 30, value => { diagnostics = value; }, true);
  assert.equal(result?.seconds, -4);
  const [corrected, unchanged] = diagnostics.checkpoints;
  assert(corrected.captionSeconds > unchanged.captionSeconds);
  assert(Math.abs(corrected.score / corrected.overlapSeconds -
    unchanged.score / unchanged.overlapSeconds) < 1e-10);
});

test('speech coverage tolerates caption dwell time when both halves support the offset', () => {
  const voice = [[3.49, 3.838], [4.674, 6.078], [15.49, 16.19], [17.506, 18.462],
    [19.074, 19.39], [19.746, 20.478], [21.538, 22.494], [23.714, 24.222],
    [25.762, 26.398], [27.074, 27.966]];
  const captions = [[3, 4], [4.5, 5.7], [6, 7], [11, 13], [13.5, 14.5],
    [15, 16], [17, 18.5], [20, 21], [21.5, 24.5], [25, 28]];
  for (const delay of [0, 4]) {
    const cues = captions.map(([start, end]) => [start + delay, end + delay]);
    assert.equal(estimate(voice, cues, 0), null);
    assert.equal(estimate(voice, cues, 0, 30, 30, undefined, 'speech')?.seconds, -delay || 0);
    assert.equal(estimate(voice.slice(2), cues, 0, 30, 30, undefined, 'speech'), null);
  }
});

test('a broad voice peak can be refined by nearby energy evidence', () => {
  const score = (offset, score) => ({offset, score, overlapSeconds: 0, captionSeconds: 0});
  for (const expected of [-4, 0, 6]) {
    const voice = {best: score(expected + 0.5, 0.93),
      peakAlternative: score(expected + 1.9, 0.84), rejectedBy: ['ambiguous shoulder']};
    const energy = {best: score(expected, 0.69), rejectedBy: []};
    assert.equal(corroborate(voice, energy)?.seconds, expected);
    assert.equal(corroborate(voice, {...energy, best: score(expected - 0.1, 0.69)}), null);
    assert.equal(corroborate({...voice, peakAlternative: score(expected + 1.9, 0.9)}, energy), null);
    assert.equal(corroborate(voice, {...energy, best: score(expected, 0.64)}), null);
  }
});
