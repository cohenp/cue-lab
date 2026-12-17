# Cue Lab player families

Group by the selected subtitle path. A domain can use different paths for different titles, servers, or settings. Static code establishes that a path exists. Selecting that path and observing a visible change are separate checks.

| Family or case | Evidence | What one test can tell us |
|---|---|---|
| FlyStream hidden cues with a custom renderer | Playback module CvTkLytW.js reads activeCues on cuechange, draws the line itself and caches original timestamps. Your Windows screenshot confirms 1,394 readable cues. | Tests whether this renderer follows edited timestamps and whether its cache overwrites them. No second site verified in this family. |
| Sleepy and Basement | Current entry bundles bix3u5tq4k.js and b7ct19uqf6.js share app code forwarding the selected SRT text and delay through player.captions and current video time through player.captionTime. Both offer native subtitles and the same delay controls. Shared asset fwikqumwuz.js is byte-identical, SHA-256 2c23faa36b3e457932a8bafb947a8b70528c088840a37f65c79cea4532fbd3d5. | Strong related-code evidence. Use one as the first test. Default and native modes should be recorded separately. The shared asset alone proves nothing about caption compatibility, and a pass transfers only as a prediction until the second site shows the same track behaviour. |
| Cinefork, FMFAU and StreamWatch in native mode | App bundles index-nrsIKPFC.js, index-Cv1HSvnz.js and index-6M9ChAdv.js have app-level SRT data, text/vtt blob creation and an explicit native track element with kind subtitles, srcLang and a conditional source on the video. | Same browser-facing path in native mode. A representative test is meaningful. Player re-render, language changes and cue replacement may still differ. No claim for custom mode. |
| kstream and Aether | kstream exposes SRT, native-mode UI and VTT blob code, but inspected entry did not establish how it attaches the native track. Aether entry bundle was unresolved. | Both remain unclassified for compatibility. |
| SweetFox and Cuebox | SweetFox watch.js has an explicit local WebVTT import. Cuebox constructs native cues in its preview player. | Separate paths. Neither establishes how automatically supplied subtitles work during film playback. |
| moanatv | Playback bundle toggles existing enabled tracks between hidden and showing. | Candidate for the shared native-track adapter. Renderer and cue rewrite behaviour remain unverified. |
| Cinejoy, CineLite, Atlantic, Flixer, MeowTV | Cinejoy disables native HLS rendering in one linked path. CineLite loads an iframe. Atlantic stores subtitle text and delay. Flixer offers a delay control. MeowTV contains HLS library code. | Separate leads. They do not prove access to writable cues or membership in any family above. |

Other entries remain unclassified. The directory label “External Subs” cannot distinguish an uploaded file, a complete hidden track, a sparse live track, or a site renderer with no readable timeline. Shared HLS dependencies and similar screens are insufficient.

## Two short tests

1. **FlyStream**, using the same source where Cue Lab read 1,394 cues. Pick an identifiable line. Apply **5s later**, replay the same passage, and check whether the line appears five seconds later. Seek away and return. Check whether it stays shifted, then verify **Undo**. A “Shifted” message by itself confirms only a write.
2. **Cinefork**, one representative for the explicit native track family. Enable **Native subtitles** if the setting is available. With one caption source selected, repeat the same test. If the popup has no readable cues, record that and stop. If this case is unavailable, use FMFAU or StreamWatch in native mode. Sleepy/Basement is the next family to spot-check when convenient.

## Engineering decision

Stop blanket domain testing. Build one adapter that checks for a unique readable track in the playing video and treats hidden tracks as eligible. Test shift, visible rendering, seek and undo independently. When a player replaces the track or rewrites timestamps, invalidate the candidate instead of stacking shifts. Keep iframe and custom-only cases explicit. A local SRT/VTT import can supply timings when the site only draws the current line, provided there is an accessible video and the original captions can be turned off.

Expand later through opt-in, local compatibility receipts. Export only player capability, frame scope, track mode, cue count, seek outcome and user-confirmed visible result. Record a site label and selected provider only when the tester chooses to include them. No audio or subtitle text, accounts, backend or paid APIs. Group by matching runtime behaviour and spot-check a second implementation before advertising family-wide support.
