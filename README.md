# Cue Lab

A Chrome extension prototype for adjusting subtitle timing on HTML5 video. Cue Lab reads native subtitle cues and can apply a reversible five-second shift. It runs locally and requires no account, backend or API key.

## Load the extension

1. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose `probe/` for the popup or `private-panel/` for the in-page testing controls.
3. On a page with a playing video and captions enabled, click the Cue Lab toolbar action. The private panel can also open with **Alt+Shift+Y** if the shortcut is available.

Both builds inspect browser subtitle cues. Use the private panel to shift the main-page video. Shifting requires one readable track and no showing track that is still loading. Undo and Close restore cues still on the live track whose timestamps match Cue Lab’s last write. Reload clears changes.

## Development

Run `node timing-lab/serve.mjs` and open `http://127.0.0.1:4178` for the local timing fixture. It decodes an original, quiet scene voiced by Windows text-to-speech, detects speech activity in a worker and applies the estimate to a real browser subtitle track. The detector uses audio energy as a baseline. No tab capture, microphone access or audio upload is involved. Run `node --test timing-lab/align.test.mjs` to check the estimator and `node timing-lab/playback-test.mjs` to compare idle playback, a +4-second delay and already-synced playback in Chrome for Testing.

To compare Silero, save the [Silero v6.2 ONNX model](https://raw.githubusercontent.com/snakers4/silero-vad/v6.2/src/silero_vad/data/silero_vad.onnx) to `dist/timing-models/silero-vad-v6.2.onnx`. Open the lab with `?detector=silero` or set `CUE_TIMING_DETECTOR=silero` for the playback test. Both detectors use the same alignment thresholds. Set `CUE_TIMING_VIDEO` and `CUE_TIMING_CAPTIONS` to absolute paths for a local WebM and its JSON cues. Set `CUE_TIMING_REPORT_ONLY=1` to record inaccurate or inconclusive timing results without ending the comparison early.

Use `?detector=hybrid` or `CUE_TIMING_DETECTOR=hybrid` to try agreement between Silero and the energy detector. If Silero cannot establish a precise offset alone, hybrid mode requires its best distinct peak to clear the existing confidence margin and the energy detector to agree within half a second. A hybrid estimate within half a second of zero is left unchanged.

If neither hybrid check accepts a result, the lab can also score how much detected speech falls inside the captions. This handles captions that remain visible after a line ends. This fallback requires speech and a strong match in both halves of the clip, along with a clear lead over competing offsets.

Use `?detector=energy-refined` or `CUE_TIMING_DETECTOR=energy-refined` for the experimental model-free detector. It emphasizes the dialogue frequency range and joins short gaps. Alignment uses a constant caption-coverage budget and compares distinct peaks using the existing confidence thresholds. The original energy and hybrid modes remain available for comparison.

There is no JavaScript build step. Run `npm ci` followed by `npx puppeteer browsers install chrome` to set up Chrome for Testing. Run `node tests/compatibility.mjs --fixture` for a local extension test, or `node tests/compatibility.mjs` for the full checklist. Add `--site FlyStream` to run one site, `--headed` to see the test browser, or `--out <directory>` to start a separate report. The runner writes each result to `dist/compatibility` by default and skips completed entries on restart. It uses an isolated browser profile and keeps subtitle text and screenshots out of reports.

Use `--retry-browser-errors` for one additional attempt at inconclusive browser-control failures. The JSONL journal preserves the earlier result and the CSV and Markdown reports show the latest result for each site.

To exercise the two playback recipes in headed Chrome, run `node tests/compatibility.mjs --headed --site FlyStream --site Cinefork --out dist/compatibility-pilots`. The pilot waits for a feature-length video whose clock is advancing. Cinefork uses its Native video subtitles setting. Reports record setup progress separately from Cue Lab’s timing checks.

Run `python tests/check.py` with Playwright and Chromium installed to check track inspection. For syntax checks, run `node --check` on JavaScript files in both extension folders.

Use the [compatibility checklist](docs/compatibility-checklist.csv) to record subtitle access, timestamp edits, visible changes, persistence after seeking and Undo as separate results. See the [player research](docs/player-families.md) for what has been verified and the [original survey](FIELDNOTES.md) for earlier observations.

Automatic sync is a future milestone. The current priority is verifying that manual shifts visibly work across different player implementations.
