# Live dictation: words on screen as you speak (story #281)

The owner (#1469-#1470): in the Claude app spoken words appear at once; in Roundhouse on the iPhone there are pauses. This plan
finds where the time goes between his voice and the box, fixes the parts we own, and gives him a measured readout on
his own phone so the part we cannot run here (Apple's recogniser on a real microphone) is measured too.

## How a word travels today

1. `SpeechDictation` (swift/Sources/BridgeChatDictation): an `SFSpeechAudioBufferRecognitionRequest` per 50 s segment,
   partial results on, on-device whenever the phone can (always on an iPhone), the custom language model when on-device.
   Each result hops to the main actor, goes through `DictationText.place` / `join`, and sets `partial` (~9 ms, measured).
2. `BoardDictation` (app/App/Sources/BoardNative.swift) observes `partial`, fixes it up, and sends EVERY change to the
   page: `evaluateJavaScript` of an `nr-native` CustomEvent, fire and forget, no back pressure.
3. The page (board/src/Component/Board.purs, `NativeEvent`): two `H.modify_` calls per event, so the whole Board is
   diffed and drawn twice, plus a `localStorage` write of the draft, for every partial (about 5 a second).
4. The box (`#composer`) is read-only while listening and grows to 40% of the window; past that the new words land
   below its visible part, and nothing scrolls it, so on a long dictation the screen looks frozen.

## Causes we can see in code (and fix here)

- C1 page work per partial: two full renders + a storage write. When a render costs more than the gap between partials
  (a long chat on an iPhone), events queue up in WebKit and the box falls further and further behind, then catches up
  in a burst: exactly "a lot of pauses".
- C2 no back pressure: native sends every partial even while the page is still busy with the last one.
- C3 the newest words hidden in a full box (long dictations).
- C4 unknown share of the recogniser itself (on-device model, custom language model, a pause ending a segment and the
  next task's start). Cannot be measured headless or without his microphone; we measure it on his phone instead (T1).

## Changes

1. Page (Board.purs `NativeEvent`): one state update per event (the draft is still stored each time, R8). The composer follows its end while the app is listening
   (Utils/Dom.js: the `value` setter already fits the box; when the box is read-only it also sets `scrollTop` to the
   bottom). Nothing changes for typed text.
2. Native pacing, `DictationPacer` (new, swift/Sources/BridgeChat, pure, `@MainActor`): at most one dictation event in
   flight to the page. A newer event while one is in flight replaces the waiting one, merged: `was` stays the first
   unsent one (what the page has), `text` and the flags are the newest. `evaluateJavaScript`'s completion releases the
   next; a completion that never comes is let go after 1 s, so a page that went away cannot freeze dictation. State
   only events (listening / refining / note) are never lost: the merged one carries the newest flags.
   `BoardShellPage.send` gets a completion; `BoardDictation.emit` goes through the pacer.
3. Measurement, `DictationTiming` (new, swift/Sources/BridgeChat, pure): fed by `BoardDictation` with the clock
   (injected for tests): listening started, each engine result (its arrival, and how far behind the voice it was:
   `Dictation.lag`, which SpeechDictation already computes as `worstLag` per result and will now publish), each page
   update applied (the pacer's completion). Summary when listening ends:
   - first words: listening start to the first words in the box;
   - recogniser: the worst spoken-to-result lag;
   - screen: the worst result-to-box delay;
   - plus updates count, segments, on-device yes/no and custom model yes/no (for the log only).
   Logged (os Logger, public numbers only, no words) and kept in UserDefaults `dictationLastTiming` (numbers only).
4. T1 readout: Settings > General > Dictation gets one dim line at the end of the card, only after a dictation:
   "Last dictation: first words after 0.8 s. Slowest word reached the screen 1.2 s after you said it (recogniser 1.0 s,
   screen 0.2 s)." The app sends it as a `note` pref with key `dictationTiming`; Settings.purs draws that key as the
   card's caption and keeps the current single-outcome line as it is. This is what the owner reads after a try (AC1 "recorded
   run", AC4), and it says whether any pause left is the recogniser's or ours.
5. SpeechDictation: publish the per-result lag (`lag` on the `Dictation` base, default 0) and count segments in the end
   log line. No change to the request (on-device, the custom model, punctuation): the defaults and both privacy modes
   stay exactly as they are (AC3). If his readout shows the recogniser is the slow part, the follow-up is an engine on
   iOS 26's `SpeechAnalyzer` / `SpeechTranscriber` (volatile results, built for live captions), which stays on the device
   in both modes; noted as the next story, not built blind here.

## Proof here (no simulator, no microphone)

- AC1 before/after, headless: `node board/tools/shots.mjs <port> --dictation <out>` (new mode; headless Chromium with a
  throwaway profile, against a throwaway `board/tools/dev.mjs` bridge). A 390 px touch phone, Chat with a few hundred
  notes, 150 fake `nr-native` dictation events at 5 a second, each the whole text so far (as Apple's partials). It prints
  per-event handling time (median, p95, max) and the longest gap between box updates, checks the newest word is in view
  at the end, and saves screenshots. Run on origin/main's page and on this branch's; both numbers go in the PR.
- Swift: `swift test --filter DictationPacerTests` and `DictationTimingTests` (fake clock; merge rules; a lost
  completion; first words / worst lag / screen delay; the Settings line's words, including no line before a dictation).
- Board: `spago test` NativeChatSpec additions only if a pure helper is added (the scroll rule lives in Dom.js and is
  proved by the shots run).
- Compile: the app target builds for generic iOS (`xcodebuild ... -destination generic/platform=iOS build`), wrapped in
  light.sh, once, in the background. No simulator boots.
- Built files restored with `node tools/built-files.mjs --restore` before each commit; changelog
  entries for both changelogs (since folded into CHANGELOG.md and app/CHANGELOG.md 1.1).

## Not provable here (for the owner's iPhone)

- AC1 on the device and AC4: dictate in both privacy modes, read the Settings line, compare with the Claude app.
- AC2's recogniser share (C4): the readout's recogniser number says if it remains; if it does, the SpeechAnalyzer story.
- The PR says "Part of #281" unless his try closes AC2 and AC4.

## UI review

The new Settings line and the composer while dictating, walked by a fresh reviewer from screenshots and the running
headless page (style guide: dim caption like the card's other notes, no new colours, 44 px targets untouched).

## Plan review (Fable, 2026-12-18) and what changed

- Baseline measured before building (`--dictation`, main's page, 300 notes, CPU x4): page work per event median 28 ms,
  p95 32 ms; each word in the box at most 55 ms after it was due; longest gap between updates 225 ms. So on the page
  side C1/C2 are small in Chromium; the clear page fault is C3: at the end the newest words were NOT in view (FAILED).
  WebKit on a phone may be slower, so the pacer stays, as a guard, not as the claimed fix.
- R1 pacer merge: `text = newer.text ?? waiting.text`, `was = waiting.was ?? newer.was`, flags newest (a state-only event
  must never drop held text). Tested exactly.
- R2 `cancel()` strips `was/text` from a held event (no stray words after a send).
- R3 `BoardShellPage.send` always calls the completion (not loaded, JS error), so the pacer never waits its 1 s itself.
- R4 timing also records segment ends and, per segment, start to first result (the restart cost), and the longest gap
  between engine results while words were coming; the device try's steps name `dictationModel=false` for the A/B.
- R5 recogniser lag is sampled only when a result's spoken end moved forward; median and worst; the log says how many
  results had timestamps.
- R6 the line reports per-update totals (voice to box) and first words from the first spoken word, not from Speak.
  Screen time stops at the JS completion (said so in code; a paint is at most a frame later).
- R8 dropped change: the draft is still stored on every partial (a WebContent crash reloads the page).
