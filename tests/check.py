from pathlib import Path
from playwright.sync_api import sync_playwright
from shutil import which

root = Path(__file__).resolve().parents[1] / 'probe'
with sync_playwright() as p:
    browser = p.chromium.launch(executable_path=which('chromium'))
    page = browser.new_page()
    page.set_content('<video></video><div>Custom caption</div><iframe srcdoc="<video></video>"></iframe>')
    script = (root / 'inspect.js').read_text()
    empty = [{'playing': False, 'tracks': []}]
    assert page.evaluate(script) == empty
    assert page.frames[1].evaluate(script) == empty
    page.evaluate("""() => {
      const v = document.querySelector('video')
      v.addTextTrack('metadata')
      const t = v.addTextTrack('subtitles')
      t.mode = 'hidden'
      t.addCue(new VTTCue(1, 3, 'private'))
      t.addCue(new VTTCue(40, 44, 'private'))
    }""")
    for mode in ['hidden', 'showing', 'disabled']:
        page.evaluate("m => document.querySelector('video').textTracks[1].mode=m", mode)
        track = dict(mode=mode, count=None if mode=='disabled' else 2, ahead=mode!='disabled')
        assert page.evaluate(script) == [dict(playing=False, tracks=[track])]
        assert page.evaluate("document.querySelector('video').textTracks[1].mode") == mode
    browser.close()
    print('Frame scope, custom overlay, metadata exclusion and 3 track modes passed')
