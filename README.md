# Cue Lab

A Chrome extension prototype for adjusting subtitle timing on HTML5 video. Cue Lab reads native subtitle cues and can apply a reversible five-second shift. It runs locally and requires no account, backend or API key.

## Load the extension

1. Open `chrome://extensions` and enable **Developer mode**.
2. Select **Load unpacked** and choose `probe/` for the popup or `private-panel/` for the in-page testing controls.
3. On a page with a playing video and captions enabled, click the Cue Lab toolbar action. The private panel can also open with **Alt+Shift+Y** if the shortcut is available.

Both builds inspect browser subtitle cues. Manual shifts target the main page and require an unambiguous readable track. Reload clears changes. The private panel also restores its shift when closed if the player has preserved the edited cues.

## Development

There is no JavaScript build step. Run `python tests/check.py` with Playwright and Chromium installed to check track inspection. For syntax checks, run `node --check` on JavaScript files in both extension folders.

Use the [compatibility checklist](docs/compatibility-checklist.csv) to record subtitle access, timestamp edits, visible changes, persistence after seeking and Undo as separate results. See the [player research](docs/player-families.md) for what has been verified and the [original survey](FIELDNOTES.md) for earlier observations.

Automatic sync is a future milestone. The current priority is verifying that manual shifts visibly work across different player implementations.
