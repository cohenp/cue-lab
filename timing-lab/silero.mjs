import {env, InferenceSession, Tensor} from './ort/ort.wasm.min.mjs';

env.wasm.numThreads = 1;
env.wasm.wasmPaths = new URL('./ort/', import.meta.url).href;
let session;

export async function sileroActivity(samples, sampleRate) {
  if (sampleRate !== 16000) throw new Error('Silero requires 16 kHz input in this lab.');
  session ??= InferenceSession.create(new URL('./silero.onnx', import.meta.url).href, {executionProviders: ['wasm']});
  const model = await session;
  const frame = 512;
  const context = 64;
  const input = new Float32Array(context + frame);
  let state = new Tensor('float32', new Float32Array(256), [2, 1, 128]);
  const rate = new Tensor('int64', BigInt64Array.of(BigInt(sampleRate)), []);
  const intervals = [];
  let start = null;
  let silence = null;
  function close(end) {
    if (start !== null && end - start >= 0.25) {
      intervals.push([Math.max(0, start - 0.03), Math.min(samples.length / sampleRate, end + 0.03)]);
    }
    start = silence = null;
  }
  for (let offset = 0; offset < samples.length; offset += frame) {
    input.fill(0, context);
    input.set(samples.subarray(offset, offset + frame), context);
    const {output, stateN} = await model.run({
      input: new Tensor('float32', input, [1, input.length]), state, sr: rate
    });
    state = stateN;
    input.copyWithin(0, frame, frame + context);
    const time = offset / sampleRate;
    if (output.data[0] >= 0.5) {
      start ??= time;
      silence = null;
    } else if (start !== null && output.data[0] < 0.35) {
      silence ??= time;
      if (time - silence >= 0.1) close(silence);
    }
  }
  close(silence ?? samples.length / sampleRate);
  return intervals;
}
