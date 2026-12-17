import {createServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {stripTypeScriptTypes} from 'node:module';

const routes = new Map([
  ['/', ['index.html', 'text/html']],
  ['/scenario.mjs', ['scenario.mjs', 'text/javascript']],
  ['/worker.mjs', ['worker.mjs', 'text/javascript']],
  ['/align.js', ['align.mts', 'text/javascript']],
  ['/activity.js', ['activity.mts', 'text/javascript']],
  ['/silero.mjs', ['silero.mjs', 'text/javascript']],
  ['/silero.onnx', ['../dist/timing-models/silero-vad-v6.2.onnx', 'application/octet-stream']],
  ['/captions.json', ['../tests/fixtures/quiet-dialogue.json', 'application/json']],
  ['/video.webm', ['../tests/fixtures/quiet-dialogue.webm', 'video/webm']]
]);
for (const name of ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm']) {
  routes.set('/ort/' + name, ['../node_modules/onnxruntime-web/dist/' + name,
    name.endsWith('.wasm') ? 'application/wasm' : 'text/javascript']);
}
if (process.env.CUE_TIMING_VIDEO || process.env.CUE_TIMING_CAPTIONS) {
  if (!process.env.CUE_TIMING_VIDEO || !process.env.CUE_TIMING_CAPTIONS) {
    throw new Error('Supply both CUE_TIMING_VIDEO and CUE_TIMING_CAPTIONS.');
  }
  routes.set('/video.webm', [process.env.CUE_TIMING_VIDEO, 'video/webm', true]);
  routes.set('/captions.json', [process.env.CUE_TIMING_CAPTIONS, 'application/json', true]);
}
export const server = createServer(async (request, response) => {
  const route = routes.get(new URL(request.url, 'http://localhost').pathname);
  if (!route) return response.writeHead(404).end();
  try {
    const [name, type, local] = route;
    let body = await readFile(local ? name : new URL(name, import.meta.url));
    if (name.endsWith('.mts')) body = Buffer.from(stripTypeScriptTypes(body.toString()));
    const range = type === 'video/webm' && /^bytes=(\d+)-(\d*)$/.exec(request.headers.range ?? '');
    if (range) {
      const start = Number(range[1]);
      const end = Math.min(range[2] ? Number(range[2]) : body.length - 1, body.length - 1);
      if (start > end) return response.writeHead(416, {'Content-Range': 'bytes */' + body.length}).end();
      return response.writeHead(206, {'Content-Type': type, 'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start}-${end}/${body.length}`}).end(body.subarray(start, end + 1));
    }
    response.writeHead(200, {'Content-Type': type}).end(body);
  } catch {
    response.writeHead(500).end('Could not load the timing lab.');
  }
}).listen(Number(process.env.CUE_TIMING_PORT ?? 4178), '127.0.0.1', function () {
  console.log('Cue Lab timing fixture: http://127.0.0.1:' + this.address().port);
});
