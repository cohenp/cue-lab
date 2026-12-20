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
  assert.equal(estimate(repeating, repeating, 30, 30, 30, undefined, 'correlation'), null);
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

test('a small change in capture start does not split dialogue evidence at the wrong point', () => {
  const voice = [[23.98, 24.84], [25.23, 26.09], [27.08, 27.91], [28.33, 30.25],
    [32.14, 33.03], [34.22, 35.62]];
  const captions = [[23, 26], [26.5, 28], [28, 30], [32, 33], [33.5, 35.5]];
  for (const start of [10.6, 11.4]) {
    for (const delay of [0, 4]) {
      const cues = captions.map(([first, last]) => [first + delay, last + delay]);
      const result = estimate(voice, cues, start, 30, 30, undefined, 'speech');
      assert(result && Math.abs(result.seconds + delay) <= 0.5, `start ${start}, delay ${delay}`);
    }
  }
});

test('a wider search detects matches just beyond the correction limit', () => {
  const voice = [[25.410, 26.142], [32.386, 32.702], [35.650, 36.254], [37.666, 38.526],
    [39.170, 39.486], [39.842, 40.606], [41.602, 42.590], [43.810, 44.338],
    [45.646, 46.542], [47.138, 48.094]];
  const captions = [[23, 24], [24.5, 25.7], [26, 27], [31, 33], [33.5, 34.5], [35, 36],
    [37, 38.5], [40, 41], [41.5, 44.5], [45, 48]].map(([start, end]) => [start + 31, end + 31]);
  const start = 25.376;
  assert.equal(estimate(voice, captions, start, 30, 30, undefined, 'speech')?.seconds, -28.9);

  let diagnostics;
  assert.equal(estimate(voice, captions, start, 30, 40, data => { diagnostics = data; }, 'speech', 30), null);
  assert.equal(diagnostics.best.offset, -30.9);
  assert(diagnostics.rejectedBy.includes('best match exceeds the correction limit'));
});

test('wide searches keep valid corrections and reject strong matches outside the limit', () => {
  for (const delay of [-35, -31, -30, -10, 0, 7, 30, 31, 35]) {
    const result = estimate(speech, shifted(delay), 0, 30, 40, undefined, false, 30);
    if (Math.abs(delay) <= 30) assert.equal(result?.seconds, -delay || 0);
    else assert.equal(result, null);
  }
});

test('energy agreement cannot bypass the correction limit', () => {
  const evidence = offset => ({best: {offset, score: 0.9}, rejectedBy: []});
  assert.equal(corroborate(evidence(30), evidence(29.9), 30)?.seconds, 29.9);
  assert.equal(corroborate(evidence(30.1), evidence(29.9), 30), null);
  assert.equal(corroborate(evidence(-29.9), evidence(-30.1), 30), null);
});

test('caption pauses disambiguate densely captioned dialogue', () => {
  // FlyStream replay, rounded to the estimator's 100 ms resolution. No subtitle text or audio.
  const voice = [[0.1,3.9],[4.1,6],[6.2,12.8],[13.3,13.8],[13.9,15],[18.8,20.9],[21.1,26.6],[27,29.7]];
  const delayed = [[-41.5,-39.6],[-39.6,-37.8],[-37.7,-36.6],[-35.4,-34.1],[-34,-31.9],[-31.8,-30],
    [-29.5,-28.2],[-28.1,-25.8],[-25.7,-23.4],[-22.8,-21.3],[-21.2,-19],[-18.6,-16.3],[-12.4,-10.4],
    [-10.3,-7.7],[-7.6,-4.6],[-4.5,-2.9],[-2.9,-0.4],[-0.3,2.6],[2.7,5],[5.2,7.7],[7.7,11],[11.1,13],
    [13,16.5],[16.6,20],[20.1,22.2],[25.5,26.8],[26.9,30],[30.1,31.6],[31.7,33.9],[34,36.6],[36.7,38.7],
    [38.8,40.8],[40.9,44.4],[44.5,45.8],[45.9,49],[49.1,52.1],[52.2,55.6],[55.7,58.1],[58.2,59.8],
    [59.9,61.3],[61.4,63.6],[63.7,66.1],[66.1,67.5],[67.6,69.3],[69.4,72.1]];
  for (const offset of [7, 0]) {
    const captions = delayed.map(([start, end]) => [start + offset - 7, end + offset - 7]);
    assert.equal(estimate(voice, captions, 0, 30, 40, undefined, false, 30), null);
    let diagnostic;
    const match = estimate(voice, captions, 0, 30, 40, value => { diagnostic = value; }, 'correlation', 30);
    assert(match && Math.abs(match.seconds + offset) <= 0.5);
    assert(diagnostic.gap >= 0.08);
  }
  const retryWindows = [
    {offset: 7, start: 0.4, speech: [[0.6,1.3],[1.4,3.9],[4.1,6],[6.2,12.8],[13.3,15],[18.9,20.9],
      [21.2,26.6],[27,29.7],[29.9,30.4]]},
    {offset: 0, start: 1.6, speech: [[1.7,3.9],[4.1,6],[6.3,12.8],[13.3,15],[18.8,20.9],[21.1,26.6],
      [27,29.7],[29.9,31.6]]}
  ];
  for (const {offset, start, speech} of retryWindows) {
    const captions = delayed.map(([first, last]) => [first + offset - 7, last + offset - 7]);
    const match = estimate(speech, captions, start, 30, 40, undefined, 'correlation', 30);
    assert(match && Math.abs(match.seconds + offset) <= 0.5);
  }
  assert.equal(estimate(voice, [[-40, 70]], 0, 30, 40, undefined, 'correlation', 30), null);
});
