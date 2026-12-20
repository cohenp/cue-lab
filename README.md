# Cue Lab

Cue Lab is a Chrome extension for fixing out-of-sync subtitles on HTML5 video. The idea is simple: if subtitles are not in time with the video, wither a few seconds ahead of or behind the dialogue, the extension should automatically re-align them for perfect synchronization. 

The extension supports manual timing adjustments and the automatic sync feature that estimates the delay by comparing speech in the video's audio with subtitle timestamps is still in development. Everything runs locally, without a backend or API key.

## What works so far

- Inspect native HTML5 subtitle tracks and shift cues by five seconds.
- Undo timing changes without reloading the page.
- Capture a 30-second window of playback audio and estimate a subtitle offset.
- Review and apply a suggested correction, or leave the subtitles unchanged if the estimate is inconclusive.

Cue Lab is still a prototype. It relies on access to native browser subtitle tracks, so it does not work with every video player. 

## How automatic sync works

Rather than transcribing the audio or comparing spoken words with subtitle text, Cue Lab looks at **when people are speaking** and compares that with **when subtitles appear**.

The timing lab compares four approaches to voice activity detection:

| Mode | Method |
| --- | --- |
| `energy` | Audio energy baseline |
| `silero` | Silero voice activity detection using an ONNX model |
| `hybrid` | Agreement between neural and energy-based estimates, with additional alignment checks |
| `energy-refined` | Frequency-focused audio analysis with short-gap smoothing |

The alignment algorithm scores candidate offsets using speech activity, subtitle coverage and pauses. Hybrid mode searches up to 40 seconds in either direction, but limits suggested corrections to 30 seconds. If competing offsets are too close in confidence, the estimator can decline to suggest a correction.

Corrections are applied directly to existing subtitle cue timestamps through the browser's TextTrack API, rather than through a separate subtitle overlay.

## Try it locally

### Manual subtitle adjustment

1. Clone this repository.
2. Open `chrome://extensions` and enable Developer mode.
3. Click **Load unpacked** and select the `private-panel/` directory.
4. Open an HTML5 video with a readable subtitle track and enable captions.
5. Open Cue Lab from the extension toolbar.

The `probe/` directory can also be loaded separately as a subtitle inspection tool.

### Experimental automatic sync

Requires Chrome 116 or later and Node.js.

Download the [Silero v6.2 ONNX model](https://raw.githubusercontent.com/snakers4/silero-vad/v6.2/src/silero_vad/data/silero_vad.onnx) and save it to `dist/timing-models/silero-vad-v6.2.onnx`.

```sh
npm ci
node timing-lab/package-extension.mjs
```

Load `dist/cue-lab-sync` as an unpacked extension. While a video is playing, open the panel, select **Arm 30-second audio buffer**, wait 30 seconds and select **Sync**. Review the estimate before applying it. Use **Undo** to restore the original timing.

Audio capture is initiated by the user and held in memory. No audio is uploaded.

## Development and testing

The timing lab provides a controlled environment for comparing detectors and testing known subtitle offsets.

```sh
node timing-lab/serve.mjs
```

Open `http://127.0.0.1:4178`. Switch detectors using `?detector=silero`, `?detector=hybrid` or `?detector=energy-refined`.

To set up the automated browser tests:

```sh
npm ci
npx puppeteer browsers install chrome
```

```sh
node --test timing-lab/align.test.mjs
node timing-lab/playback-test.mjs
node tests/compatibility.mjs --fixture
```

The test suite covers alignment accuracy, already-synchronized playback, visible subtitle changes, seeking and undo behavior. Additional integration tests in `tests/extension-sync.mjs` use local audio fixtures and support repeated captures, configurable offsets and playback performance benchmarks.

## Repository structure

| Directory | Purpose |
| --- | --- |
| `probe/` | Subtitle track inspection |
| `private-panel/` | Manual timing controls |
| `timing-lab/` | Speech detection, alignment and extension packaging |
| `tests/` | Automated browser and integration tests |
| `docs/` | Player research and compatibility tracking |

## Current limitations

The main challenge is compatibility across different video players. Some players use custom subtitle rendering instead of native HTML5 tracks, which prevents Cue Lab from accessing their cues. In the future Cue Lab will be able to access and sync the subtitles as well. Automatic synchronization also depends on the audio containing enough useful speech and pauses to distinguish the correct offset from other candidates.

The current focus is improving player compatibility and testing automatic sync against a wider range of real audio.

For more background, see the [player research](docs/player-families.md), [compatibility checklist](docs/compatibility-checklist.csv) and [field notes](FIELDNOTES.md).
