# Cue Lab

A disposable Chrome experiment for one question. Can we see enough of the subtitle timeline to estimate a 30-second error? Only inspect players you trust. The lab does not synchronize anything yet.

## Try it

1. Extract the ZIP. In desktop Chrome open `chrome://extensions`, enable Developer mode, choose **Load unpacked** and select the **probe** folder.
2. On a trusted HTML5 player with captions enabled, click the extension. Reopen it after toggling captions, switching language or seeking. Remove it when finished.
3. Record just the track mode, count and whether there are cues 30 seconds ahead. The popup forgets the result when closed. No data leaves the device.

The extension runs on demand with activeTab and scripting. No network calls, storage, microphone or audio capture. It reads video state and timing metadata in accessible frames. It does not include shadow roots. A hidden track can feed a custom overlay. A disabled track may have unavailable cues. A large count can still represent the wrong language or a partial buffer. The 30-second indicator is a diagnostic, not a guarantee of coverage.

## Decisions to make together

- **Initial scope.** Try native tracks first. If two unrelated players expose complete cues, test a manual reversible shift on local fixtures. For 30 seconds early, add 30 seconds. For 16 seconds late, subtract 16. Check reset, seeking, negative start times and newly loaded cues.
- **Rendering.** Compare changing cue times in place against a separate overlay. The first preserves native rendering but players can replace cues. The second needs fullscreen, styling and duplicate-caption handling. A custom overlay that shows only the current line may require a file fallback. Past dialogue alone cannot reveal future lines.
- **Permissions.** Cross-origin frames can require additional permission. Decide together whether to request specific optional access or leave them unsupported. Avoid blanket access.
- **Detection.** Keep speech detection, recognition and model packaging open. Require local inference and no paid APIs, hosted backend or developer-funded downloads. Benchmark music, silence, language changes, wrong cuts and correctly timed controls. Measure how often we decline as well as incorrect corrections.

[Survey of 27 groups](FIELDNOTES.md) · [Chrome activeTab](https://developer.chrome.com/docs/extensions/develop/concepts/activeTab) · [Chrome scripting](https://developer.chrome.com/docs/extensions/reference/api/scripting) · [TextTrack cues](https://developer.mozilla.org/en-US/docs/Web/API/TextTrack/cues)

## Development

No build step. With Python Playwright and Chromium installed, run `python tests/check.py`. It exercises the inspection function on synthetic pages, separately in each frame. It does not test Chrome permission prompts, the popup integration or third-party players.
