import {cp, mkdir, readFile, writeFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';

const root = new URL('../', import.meta.url);
const out = new URL('dist/cue-lab-sync/', root);
const model = new URL('dist/timing-models/silero-vad-v6.2.onnx', root);
await readFile(model);
await cp(new URL('private-panel/', root), out, {recursive: true});
await mkdir(new URL('ort/', out), {recursive: true});
await cp(model, new URL('silero.onnx', out));
for (const name of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  await cp(new URL('node_modules/onnxruntime-web/dist/' + name, root), new URL('ort/' + name, out));
}
for (const name of ['align', 'activity']) {
  const source = await readFile(new URL(name + '.mts', import.meta.url), 'utf8');
  await writeFile(new URL(name + '.js', out), stripTypeScriptTypes(source));
}
await cp(new URL('silero.mjs', import.meta.url), new URL('silero.mjs', out));
await cp(new URL('worker.mjs', import.meta.url), new URL('estimator.mjs', out));
console.log('Load unpacked from dist/cue-lab-sync');
