# Hands-free: talk, it sends, the answer is read aloud, it listens again (story #323)

The owner: match what competitors have, "especially Roundhouse". Competitor analysis ranked a hands-free voice loop #2.
This plan adds one switch to the app's chat. On, the app listens, sends after a pause, reads Claude's answer aloud and
listens again, with no tap in between.

## How the pieces work today (read, not guessed)

- **The chat is the web board.** iPhone and iPad show the bundled board (`board/src`, PureScript) in a WKWebView
  (`BoardShellView`, app/App/Sources/BoardShell.swift). The composer, Send, the notes, question cards and Allow / Deny
  cards are all drawn by `Component/ChatPanel.purs` and run by `Component/Board.purs`.
- **Speak.** The page's Speak button posts `{v:1, op:"dictation", action:"start"|"stop"|"cancel", draft}` to the app's
  `nrNative` handler. `BoardDictation` (BoardNative.swift) runs the engine (`SpeechDictation`: SpeechAnalyzer /
  DictationTranscriber on iOS 26+, else SFSpeechRecognizer in 50 s segments), the microphone (`ChatAudio`: an
  AVAudioEngine input tap; `DictationSession` owns the AVAudioSession, `.record` / `.measurement`), and sends the box
  back as `nr-native` events `{kind:"dictation", listening, refining, note, was, text}` through `DictationPacer`. Send
  while listening posts `stop` and sends when the event says listening and refining are over (`sendPlan`,
  `sendWaiting`). The engine stops itself after 30 s without words (`DictationTimeout`); the app stops it at 600 s and
  when the scene goes to the background. A native "Listening" capsule with Stop shows whenever the microphone is on.
- **Note speech.** `NoteSpeaker` + `SystemSpeech` (AVSpeechSynthesizer, the device's own voice) + `SpeechText.plain`
  (Markdown to words) live in swift/Sources/BridgeChat/NoteSpeech.swift. Only BridgeChat's native window (`AIWindow`,
  which other apps embed) uses them ("Read new notes aloud", the 🔊 button). **The board shell has no speech at all
  today.** `NoteSpeaker.silentLaunch` (a `-uitest` launch, any process with XCTest loaded, `-mute`, `NR_MUTE=1`)
  never makes a synthesizer.
- **"Dictation never leaves this device".** Now one choice in Settings > Dictation ("This iPad only", ...), saved as
  `DictationPrivacy.keepOnDevice`. On: every recognition request has `requiresOnDeviceRecognition`, no clip goes to
  the Mac, and a device that cannot recognise speech itself refuses to start with a sentence saying why.
- **Question cards.** `status.cards` (`QuestionCard`: questions, each with options and `multi`). A tap runs
  `CardPick` → `CardsHelpers.toggle` → `answer` → `answerCard` (POST, `{answers, byIndex}`). One single-choice
  question answers on the tap (`answersOnTap`).
- **Allow / Deny cards.** `status.holds`. In the app the page never decides one: its button posts `{op:"cards"}` and
  the app opens its own sheet (`PermissionCardsView`, or `PhoneApprovalsView` behind Face ID on the relay).
- **Fakes.** `NR_FAKE_DICTATION` runs `ScriptedDictation` with `SilentDictationAudio` (no microphone). Simulators run
  only through app/tools/unittest.sh and uitest.sh, which source app/tools/silent-sim.sh (volume 0 or no run).

## Design in one paragraph

The loop is a pure state machine in the board (PureScript), because the board already owns everything the loop
decides about: Send, the notes, the cards, the answer path. It is the same code for any shell and it can be shown in
headless Chromium. The app adds only what a page cannot do: the microphone and recogniser (as today), a voice, the
end-of-speech pause, echo cancelling with barge-in, and the scene's lifecycle. The app also ends hands-free by itself
(background, interruption, its capsule's Stop) whatever the page says.

## The state machine

New module `board/src/Component/HandsFree.purs`, no effects, no DOM:
`step :: Config -> Input -> Model -> { model :: Model, effects :: Array Effect }`.

Phases: `Idle`, `Listening`, `Sending`, `Waiting`, `Speaking`, `Interrupted`, `Stopped why`.

Model: phase, `since` (ms), `baseT` (newest note time at switch-on: nothing older is ever read), `read` (note ids
read or queued), `queue :: Array Item`, `reading :: Maybe Item`, `card :: Maybe QuestionCard` (read, waiting for a
spoken option; cleared as soon as `Cards` no longer lists it), `words` (are dictated words in the box now), `quietSince`
(last time something was heard or read), `falseBargeIns` (count this session), `reread` (ids read a second time).
`Item = NoteItem {id, text} | QuestionItem QuestionCard | HoldItem Hold | SayItem String`.

Inputs: `SwitchOn now cards holds newestNoteT`, `SwitchOff`, `Tap`, `Key`, `Hidden` (page hidden, Chat off screen,
Settings or Starred opened), `Tick now`, `Words text` (the box's dictated words changed), `Heard text` (the app: an utterance ended by a pause), `Silence` (the engine
ended with no words), `SendOk now`, `SendFailed text`, `AnswerOk`, `AnswerFailed text`, `Notes rows`, `Cards cards`,
`Holds holds`, `Spoke id`, `BargeIn`, `NativeEnded why`.

Effects (the whole list; there is no constructor that decides an Allow / Deny card):
`Listen`, `Quiet` (mic to gate only, voice off), `Speak id text bargeIn`, `End` (everything off), `SendText text`,
`AnswerCard cardId questionIndex label`, `ClearDraft`.

Transitions:

| From | Input | To | Effects |
|---|---|---|---|
| Idle, Stopped | SwitchOn, nothing open | Listening | Listen |
| Idle, Stopped | SwitchOn, a hold or question card open | Speaking | Speak (hold first, then cards) |
| Listening, Waiting, Interrupted | Heard = a stop phrase | Stopped "you said stop" | End, ClearDraft |
| Listening, Waiting | Heard, a card waits and an option matches | Sending | Quiet, ClearDraft, AnswerCard |
| Listening, Waiting | Heard, anything else not blank | Sending | Quiet, SendText |
| Interrupted | Heard of at most 3 words that are a run of the item being read (echo) | false barge-in (below) | ClearDraft |
| Interrupted | Heard, anything else | as Listening | as Listening |
| Interrupted | Tick, 3 s with no `Words` and nothing heard | false barge-in (below) | none |
| false barge-in | first time for this item | Speaking | Quiet, Speak the same item from its start with `bargeIn` false; `falseBargeIns` + 1 |
| false barge-in | the item was already read twice | Listening | Listen |
| Sending | SendOk, queue empty | Waiting | Listen |
| Sending | SendOk or AnswerOk, queue not empty | Speaking | Speak |
| Sending | AnswerOk, queue empty | Speaking | Speak "Answered: <label>." (a SayItem), then Waiting |
| Sending | SendFailed, AnswerFailed, Tick past 30 s | Stopped "not sent: ..." | End (the box keeps the words; "Not sent: Retry" shows as today) |
| Waiting | Tick past `waitMax` 90 s | Listening | none (a later answer is still read) |
| Listening, Waiting | Notes, Cards or Holds give an item, and no words are in the box | Speaking | Speak |
| Listening, Waiting | the same while words are in the box | same phase | item queued; read after SendOk |
| Speaking | Spoke, queue not empty | Speaking | Speak next |
| Speaking | Spoke, the item was a HoldItem | Stopped "Allow or Deny needs your tap" | End |
| Speaking | Spoke, queue empty | Listening (or Waiting when a message is unanswered) | Listen |
| Speaking | BargeIn (only a NoteItem or SayItem can get one) | Interrupted | none (the app already stopped the voice and listens); the queue stays |
| Speaking, Sending, Interrupted | Notes, Cards or Holds give an item | same phase | item queued |
| any | entering Listening or Waiting with the queue not empty and no words in the box | Speaking | Speak next (instead of Listen) |
| Speaking | Tick past 120 s on one item | as Spoke | Quiet first |
| Listening, Waiting | Silence | same phase | Listen |
| Listening, Waiting | Tick or Silence with `quietSince` over 5 min | Stopped "nothing heard for 5 minutes" | End |
| any but Idle, Stopped | SwitchOff, Tap, Key | Stopped "" | End |
| any but Idle, Stopped | Hidden, NativeEnded why | Stopped why | End |
| Stopped | Tick past 6 s | Idle | none |
| Idle, Stopped | anything but SwitchOn | unchanged | none |

Rules the tests pin: `Listen` is never emitted from `Speaking` except through `Spoke` or the Interrupted path; after
`Stopped` nothing but `SwitchOn` produces an effect; `SendText` never carries a stop phrase; a QuestionItem and a
HoldItem are always spoken with `bargeIn` false; once `falseBargeIns` is 2 every later `Speak` has `bargeIn` false
(the session is half-duplex from then on); the queue is never left unread on the way into Listening or Waiting.

The driver (Board.purs) turns effects into what exists: `SendText` sets the box and runs `SendNow`; `AnswerCard` runs
`answer c (M.singleton 0 [ label ])` (the tap's own path, as the to-do row's card answer does); the rest are `nrNative`
messages (below). A 250 ms ticker runs only while the phase is not Idle. `SendNow` and `answer` return nothing, so the
driver reads the result from the state once the call is back: `SendOk` when `sendError` is Nothing and the sent words
have left the box, else `SendFailed` (this also covers a send `canSendWith` refused: too long, or one already going);
`AnswerOk` when the card's id is in `answered`, else `AnswerFailed` with `cardError`.

## What counts as Claude's answer

Every `Note` row the chat draws as a bubble (not `routine`) with `t > baseT` and an id not yet read, in arrival
order: the coordinator's one-sentence receipt, then later results. His own messages are never read. `Waiting` is only
the label between a send and the first such note; it ends on that note or after 90 s, and a note that comes later is
still read. No extra polling: the board already asks for the thread and the status every 3 s (`nextPolls`), and
`nextPolls` is not touched. The app reads the note's words through `SpeechText.plain`, at most 1,500
characters, then "The rest is on screen."

## End of speech

The app decides, not the page: `PauseDetector` (new, pure, swift/Sources/BridgeChat/HandsFree.swift). With at least
one word heard, the utterance ends when 1.6 s have passed since the later of the last change of `partial` and the last
voiced audio frame (`VoiceGate`). The app then calls `engine.finish()` (the corrected last words), waits until
`partial` has been still for 0.4 s (1.5 s at most), and sends `heard` with the cleaned text. UserDefaults
`handsFreePause` (0.8 to 5 s) changes it on a device without a build.

## Echo and barge-in (the choice)

Chosen: **voice-processing input (Apple's echo canceller) + an energy gate, and the recogniser is not fed while the
voice speaks.** Three layers, so a weak one never makes a loop:

1. For a hands-free session `HandsFreeAudio` (new, ChatAudio.swift) opens the session once as `.playAndRecord`, mode
   `.voiceChat`, options `.defaultToSpeaker`, `.duckOthers` (no Bluetooth option in this story: the built-in
   microphone and speaker only), and a fresh AVAudioEngine with `inputNode.setVoiceProcessingEnabled(true)` (set
   before the tap, while stopped; the tap's format is read after it, voice processing changes it). Also before the
   start: `mainMixerNode` connected to `outputNode` (voice processing puts both sides of the engine in one unit), and
   `inputNode.voiceProcessingOtherAudioDuckingConfiguration` set to advanced ducking off, level `.min` (iOS 17, the
   app's floor): the synthesizer does not play through this engine, so without it voice processing turns the reading
   down as "other audio". The category never changes between turns (#1880). The voice is
   `SystemSpeech(appSession: true)` (`usesApplicationAudioSession = true`), so it plays in that session; on iOS the
   canceller's reference is what the device plays, so it should remove the voice from the microphone (not proved
   here: see the false barge-in rule, which makes the loop work even if it does not).
   - `HandsFreeAudio` is a `DictationAudio`, but the recogniser does not own it: `open()` / `close()` own the session
     and the AVAudioEngine for the whole hands-free session; `startDictationAudio` only attaches the recogniser's
     sink and `stopDictationAudio` only detaches it (`SpeechDictation.finish()` and `stop()` call it at the end of
     every utterance, and `ChatAudio`'s version switches the session off). `BoardDictation.start` takes the audio to
     use, since its `audio` is fixed at init today.
   - One `DictationSession` for the app, shared by `ChatAudio` and `HandsFreeAudio`, its `configured` a mode (record,
     mixing, hands-free) instead of a Bool. Two owners would each cache the category they last set: after a
     hands-free session `ChatAudio` would skip `configure` and plain Speak would record under `.playAndRecord` /
     `.voiceChat`. With one owner plain Speak is untouched (`.record`, `.measurement`, no voice processing); a test
     pins "Speak after hands-free configures record again".
2. While the voice speaks, the tap's buffers go only to `VoiceGate`; no recognition request or analyzer exists then.
   Claude's words cannot become his words, whatever the canceller leaves.
3. Barge-in: `VoiceGate` (pure) takes each buffer's RMS. Voiced when 12 of the last 16 buffers (about 250 of 340 ms)
   are over -35 dBFS (`handsFreeGateDb`). On voiced while speaking (and only when that `speak` allowed barge-in): the
   voice stops at once, the engine starts, and the page gets `bargeIn`. The recogniser is not there yet when it is
   asked for: `SpeechDictation.begin` awaits the permission check and `LiveSession.start()` before it calls
   `startDictationAudio`. So `HandsFreeAudio` holds every buffer while no sink is attached (at most 5 s): from 0.6 s
   before the gate opened on a barge-in, from the voice's end after an ordinary `Spoke` (the hold is emptied there:
   it has the voice's tail), from the request on a plain `listen`. `startDictationAudio` hands the held buffers to
   the sink first, then the live ones, in order, under the tap's lock. Words said while the recogniser starts are
   not lost, on a barge-in or on any turn. The page's echo rule covers the 0.6 s: an utterance of at most 3 words
   after a barge-in that is a run of the text being read is dropped.
4. A false barge-in heals itself (the machine's rows): a barge-in followed by nothing, or only by echo, reads the item
   again from its start without barge-in, and after two of them the rest of the session is half-duplex. Without
   this a canceller that is weaker than hoped on the real speaker would cut every answer off after a quarter second
   and never read it, and the only cure would be a UserDefaults key, which cannot be set on a phone without a Mac.

Fallback: if `setVoiceProcessingEnabled` throws, or UserDefaults `handsFreeBargeIn` is false, or the page's `speak`
says `bargeIn` false (cards, holds, a second reading, a session with two false barge-ins), the reading is
half-duplex: the gate is ignored while the voice speaks, so there is no barge-in by voice (the reading ends by itself
or by a tap). If a device try shows the canceller does not remove the synthesizer's voice, the next step (not built
now) is `AVSpeechSynthesizer.write` into a player node on the same engine. Not chosen: an energy gate without echo cancelling (the phone's own speaker trips it), and feeding the
recogniser during the reading and treating words as barge-in (residual echo is recognised as words).

## Stop words

`stop`, `stop listening`, `stop hands-free`, `hands-free off`, `goodbye`. Rule: the **whole** utterance, lower-cased,
every non-letter turned into a space, spaces collapsed, equals a phrase ("Stop.", "Hands free off!" match; "stop the
build" does not and is sent). A match ends hands-free, clears the box and is never sent (no `SendText`; tested).

## Cards

- **Question card.** Read when it opens: "Question. <question> Option 1: <label>. Option 2: <label>. Say the option
  or its number." One single-choice question (`answersOnTap`) then waits for a spoken option. `matchOption labels
  heard` (pure): normalised as above, then in order: equals a label; a number in range ("2", "two", "to", "too",
  "option two", "number 2", "second", "the second one"; one..ten, first..tenth, with the homophones won, to, too, for);
  contains exactly one label as a run of whole words (when one contained label contains the others, the longest),
  with at most two other words and none of them a negation (no, not, don, dont, never, without, except): "deploy
  please" answers Deploy; "don't deploy, run the tests first" answers nothing and is sent as a message.
  A match answers through `answer` (the tap's path) and says "Answered: <label>." No match: the words are sent as an
  ordinary message, as typing them would be; the card stays open on screen with its own expiry and default.
- A question card and an Allow / Deny card are read with `bargeIn` false (a tap still ends the reading). The
  reading is the question and its labels, so the words he would say are words being read: with barge-in the echo rule
  would drop a spoken label, and without the echo rule an echo of "Option 1: Yes" could answer the card by itself.
  The option is said after the reading, when the recogniser has heard none of it.
- A card with several questions or multi-select is read ("... This one needs the screen.") and cannot be answered by
  voice. "Other…" is never filled by voice.
- **Allow / Deny card.** Read: "Claude needs permission. <head or what>. Allow or deny it on the screen. Hands-free is
  off." Then hands-free ends (`Stopped`): he must tap anyway, and a tap ends hands-free. The machine has no effect
  that decides a hold, so "allow", "yes" or "approve" can do nothing; the app's sheet and Face ID are unchanged.

## The on-device setting

Hands-free uses the same `SpeechDictation` and the same `DictationPrivacy` rule as Speak: with "This iPad only" every
request stays on the device, and a device that cannot do that refuses; the refusal's sentence ends hands-free and is
shown. In hands-free the Mac's pass never runs in any mode (`recordsClip = false`, `refiner.begin` not called), so a
turn is not held up and no clip leaves. The voice is the device's own (AVSpeechSynthesizer); nothing is sent to
speak.

## Lifecycle: never in the background

- App: `BoardHandsFree` ends the session (engine cancelled, voice stopped, session off, `ended` to the page) when the
  scene is `.background`; when it is `.inactive` while listening or speaking (not while a start waits on the
  permission alert); when a native sheet opens (cards, relay, attach, Settings); when the page unloads; on an
  AVAudioSession interruption, a media-services reset, or a route change of kind old-device-unavailable; and on the
  capsule's Stop. `listen` and `speak` are refused unless the app is active. The app has no `audio` background mode,
  and a test pins that.
- The screen must not lock by itself: nobody touches it in hands-free, so auto-lock (30 s to a few minutes) would put
  the scene in the background and end the loop mid-conversation. `UIApplication.shared.isIdleTimerDisabled` is true
  from the session's start to its end (every way of ending, tested through a seam), false otherwise.
- Page: `visibilitychange` to hidden, Chat no longer on screen (`chatOn` false), Settings or Starred opened → `Hidden`.
- The switch is never remembered: a launch or a reload starts with it off.
- The switch is disabled until one thread answer has come from the bridge in this page load (a new flag set where
  `PollThread` succeeds; `threadLoaded` will not do, kept rows and this device's history set it too). `baseT` taken
  from kept rows would be old, and the first poll would then read aloud every note that came while the app was shut.

## What the page and the app say to each other (v 1, additions)

Page → app, `nrNative`: `{v:1, op:"handsfree", action:"listen"}`, `{..., action:"speak", id (≤ 64), text (≤ 8,000),
bargeIn (a Bool; anything else is false)}`,
`{..., action:"quiet"}`, `{..., action:"end"}`. Anything else is dropped, as today.
App → page, `nr-native`: `{kind:"handsfree", event:"listening" | "heard" | "silence" | "spoke" | "bargeIn" | "ended",
text?, id?, why?}`. The existing `dictation` events still fill the box, so he sees his words as he speaks.
`window.nrNativeFeatures.handsFree` is true only on an iPhone or iPad with dictation offered.

The stand-in for the shots run (a seam that has to be built: today nothing outside the app can offer a feature).
`Native.js` reads features only when `location.protocol` is `nr-board:`, which headless Chromium on the dev bridge
never is; `Board.purs` reads them only `when s0.native`; `postImpl` refuses a `webkit` `nrNative` handler outside the
app; and `Link.install` overwrites `globalThis.nrLink` at start, so a stand-in put there before the load is gone.
So: outside the app only, `globalThis.nrNativeStandIn = {features: {handsFree: true}, postMessage}` (set by the shots
run with `Page.addScriptToEvaluateOnNewDocument`). `featuresImpl` takes `handsFree` from it (dictation and attach
stay false), `postImpl` sends it the `op:"handsfree"` messages, and the board reads the features whether or not it is
`native` (the `nr-native` listener is already on in a browser, `shellOn`). The row and the driver depend on the
`handsFree` feature alone, never on `s.native` or `s.speak`. Inside the app the stand-in is never looked at.

## What he sees

- One new row at the top of the composer (ChatPanel.purs, above `.compose-row`), drawn only when the app offers
  hands-free. Off: a dim caption "Talk and listen without tapping" and a switch labelled "Hands-free" (`role="switch"`,
  `aria-checked`, 44 px target, test id `ai.chat.handsfree`). The switch is disabled while the box has words or
  pictures (title: "Send or clear your message first"), and until the first thread answer (Lifecycle).
- On: the caption becomes the state line (`role="status"`, test id `ai.chat.handsfree.state`), a symbol and words,
  never colour alone: "Listening…", "Sending…", "Waiting for Claude…", "Reading Claude's answer", "Go ahead…"
  (interrupted). Under it, dim and small: "Say “stop” or tap anywhere to end." Stopped shows "Hands-free is off: <why>."
  for 6 s (nothing when he ended it himself). Speak is disabled while it is on.
- Tap anywhere: while on, a passive capture `pointerdown` listener on the document sends `Tap`, except on the switch
  itself (which sends `SwitchOff` once). The tap is not swallowed: it still does what it was aimed at. Any key does
  the same. The native capsule reads "Hands-free" with Stop for the whole session (the microphone is never on without
  a native sign).
- Style guide (the suite's README.md and tokens.json; the builder's brief gives the path): `accent` for the switch when on, `dim` for captions, no new
  colours, spacing 4 / 8 / 12 / 16, 44 pt targets, no motion under `prefers-reduced-motion`.

## How tests stay silent

- Board tests (`spago test`) and the shots run have no audio API at all: the page never plays or records; Chromium is
  launched with `--mute-audio` as shots.mjs does already.
- Swift package tests feed numbers and strings to pure types. `HandsFreeVoice` follows `NoteSpeaker`: `silent`
  (default `NoteSpeaker.silentLaunch`, true in any XCTest process) never calls `makeEngine`; it records the words in
  `spoken` and reports done after `silentSeconds`. A test asserts `madeEngine == false`.
- App: `BoardHandsFree.make()` builds `HandsFreeAudio` and `SystemSpeech` only when the launch is not silent and no
  fake is asked for; otherwise a silent audio (no AVAudioEngine) and the silent voice. On a simulator
  (`#if targetEnvironment(simulator)`) it is always the silent pair, whatever the launch: a simulator started by hand
  is not a `-uitest` launch, and its voice and microphone are this Mac's. A unit test pins that under
  XCTest. No test constructs AVAudioEngine or AVSpeechSynthesizer.
- Simulators only through app/tools/unittest.sh and app/tools/uitest.sh (silent-sim.sh), one class at a time.

## Done-test

| AC | Proof |
|---|---|
| AC1 | HandsFreeSpec: "on listens", "a pause sends what was heard", "the answer is read, then it listens again with no tap", "two notes are read in order", "a note while he speaks waits until his message has gone", "waiting ends after waitMax and a late answer is still read". HandsFreeUITests `testTalkSendReadListenAgain` (stub bridge, fakes). Shots: every state. |
| AC2 | HandsFreeSpec: "each stop phrase ends it and is never sent" (case, punctuation), "stop inside a sentence is sent", "a tap, a key or the switch ends it from every phase", "hidden ends it", "the app's ended ends it", "nothing heard for five minutes ends it", "after Stopped only SwitchOn has an effect". BoardHandsFreeTests: `testTheScreenStaysOnOnlyWhileHandsFreeIsOn`, `testBackgroundEndsTheSession`, `testInactiveEndsItOnceListening`, `testASheetEndsIt`, `testListenIsRefusedWhenNotInFront`, `testNoAudioBackgroundMode`. Shots: a pointerdown on the log turns it off; one on the switch toggles once. |
| AC3 | HandsFreeSpec: "no Listen while Speaking", "barge-in goes to Interrupted and keeps the queue", "the interrupted note is not read again", "an utterance that is only the words being read is dropped". HandsFreeTests: `testGateNeedsSustainedVoice`, `testGateIgnoresAClick`, `testHeldBuffersReachTheSinkFirstAndInOrder`, `testTheHoldIsEmptiedAfterSpoke`. HandsFreeSpec also: "a barge-in with nothing heard reads the item again without barge-in, once", "two false barge-ins make the session half-duplex", "the queue is read after an interruption". BoardHandsFreeTests: `testTheEngineIsNotRunningWhileSpeaking`, `testBargeInStopsTheVoiceAndListens`, `testNoBargeInWhenTheSpeakSaysSo`. DictationSessionTests: `testSpeakAfterHandsFreeConfiguresRecordAgain`. On a real device: see "Not provable here". |
| AC4 | HandsFreeSpec: "a single-choice card is read with numbered options", "matchOption" (label, number, ordinal, homophone, contained label, ambiguous is none), "a spoken option answers the card and sends nothing", "no match is sent as a message", "a sentence with a negation or more than two other words answers nothing", "cards and holds are spoken without barge-in", "several questions or multi-select: read, not answerable", "a hold is read, then hands-free ends", "allow, yes, approve with a hold open: no AnswerCard, no decision". Shots: card read, hold read then off. |
| AC5 | BoardHandsFreeTests: `testHandsFreeNeverRecordsAClipOrUsesTheMac`, `testTheOnDeviceRefusalEndsItWithItsWords`, `testATestLaunchMakesNoVoiceAndNoAudioEngine` (and the simulator rule, by reading the `#if`). HandsFreeTests: `testSilentVoiceRecordsWordsAndMakesNoEngine`. DictationPrivacyTests unchanged and green (the engine's rule is not touched). |
| AC6 | board/test/Test/HandsFreeSpec.purs as a whole (every row of the table above, by name), and HandsFreeTests for `PauseDetector` (`testEndsAfterThePause`, `testVoiceWithoutNewWordsHoldsItOpen`, `testNoWordsNeverEnds`). |

Screens for the reviewer (fresh, first-time user, headless Chromium only, then a confirmation pass):
`node board/tools/shots.mjs <port> --handsfree <out>` against a throwaway `board/tools/dev.mjs` bridge, at 390 px touch
and 1194 px, Default and Huge text. No app and no microphone: before the page loads the run installs a stand-in for
the app (`nrNativeStandIn`, see "What the page and the app say to each other") that records what the page posts and
says hands-free is offered; it then moves the page
with fake `nr-native` events (`dictation` words, `heard`, `spoke`, `bargeIn`, `ended`), notes posted to the dev
bridge, and a seeded question card and hold. One screenshot per state: off, listening, listening with words, sending,
waiting, speaking, interrupted, a question card being read, answered, a hold read and off, stopped by "stop". It
also checks: the switch is at least 44 px, the box keeps its width (as `--composer`), a pointerdown ends it.

In the app without a microphone (silent simulator, uitest.sh only): `NR_FAKE_DICTATION` gains `turns` (one list of
partials per listen; after the last, listens hear nothing), and `NR_FAKE_SPEECH` = `{"seconds": 2, "bargeIn": [1]}`
(the silent voice "reads" for that long; the listed readings are interrupted halfway). `HandsFreeUITests` attaches a
screenshot at each state.

Not provable here (the owner's iPhone): the echo canceller with the real speaker, the gate's level, the pause's feel,
the reading's loudness under voice processing. Bluetooth is not in this story. The PR says "Part of #323" until a
device try confirms AC3. The three UserDefaults knobs are for a device on a Mac's cable only (a phone alone cannot set
them); the loop does not depend on them (the false barge-in rule).

## Sweep

- **iPhone, iPad** (bundled board in the shell): everything above.
- **Mac app**: no switch. With its own bridge it shows the bridge's page (`MacShellView`), which has no `nrNative` and
  no Speak today; when it shows the bundled board, `handsFree` is false on a Mac (a keyboard is there, and voice
  processing on a Mac is untested). Speak is unchanged.
- **Browser board on the Mac**: no dictation, so no switch (a test pins: no feature, no row).
- **Android**: the board is shared, so the machine and the row ship in it, but the Capacitor shell has no dictation
  or voice bridge, so the row is not drawn. A follow-up story can supply the four messages; nothing else changes.
- **BridgeChat's native window** (`AIWindow`, in apps that embed it): nothing now. `VoiceGate`, `PauseDetector` and
  `HandsFreeVoice` live in BridgeChat so a later story can reuse them; it would need the machine's Swift twin.

## Questions (the builder uses the default)

1. Pause before sending? Default 1.6 s (`handsFreePause` to tune).
2. Is "stop" alone a stop word, so it cannot be sent to Claude by voice? Default yes (type it to send it).
3. After an Allow / Deny card is read? Default: hands-free turns off. (Other: keep listening and ignore it.)
4. A spoken answer that matches no option? Default: sent as an ordinary message. (Other: ask once more first.)
5. Long answers? Default: the first 1,500 characters, then "The rest is on screen."
6. Does a scroll count as "tapping anywhere"? Default yes, as the AC says.
7. Which notes are read while on? Default: every note the chat shows as a bubble, workers' results included.
8. Voice? Default: the device's own voice for its language at the normal rate, as `SystemSpeech` today.
9. Mac app? Default: no switch in this story.
10. Can his voice interrupt the reading of a question card or an Allow / Deny card? Default no (a tap can): see Cards.
    Claude's answers are interruptible by voice as AC3 says.

## Steps (one builder, this worktree, in order)

1. (mechanical) Changelog entries for both changelogs (since folded into CHANGELOG.md and app/CHANGELOG.md 1.1).
2. (judgment) The machine and its tests: `board/src/Component/HandsFree.purs` (step, stop phrases, `matchOption`,
   echo rule, the cards' and hold's words), `board/test/Test/HandsFreeSpec.purs`, registered in `board/test/Main.purs`.
3. (mechanical) Messages and events: `board/src/Bridge/NativeHelpers.purs` (`handsFreeMessage`,
   `decodeHandsFreeEvent`), `board/src/Bridge/Native.js` and `Native.purs` (`handsFree` in the features; the
   `nrNativeStandIn` seam for a page outside the app; `Link.js` is not touched), `board/test/Test/NativeSpec.purs`.
4. (judgment) The driver: `board/src/Component/Action.purs` (`HandsFreeToggle`, `HandsFreeTap`, `HandsFreeTick`),
   `board/src/Component/Board.purs` (state, effects, inputs from `NativeEvent`, the thread, the status, Send's and
   `answer`'s results, `Visibility`, `chatOn`, Settings; the ticker; the capture listener; the "first thread answer"
   flag; features read without `s0.native`), `board/src/Utils/Dom.js` and `Dom.purs` if the listener needs a helper.
5. (judgment) The row: `board/src/Component/ChatPanel.purs`, `board/static/board.css` (style guide).
6. (mechanical) `board/tools/shots.mjs`: the `--handsfree` mode.
7. (judgment) Swift package: new `swift/Sources/BridgeChat/HandsFree.swift` (`VoiceGate`, `PauseDetector`,
   `HandsFreeSpeech.words`, `HandsFreeVoice`); `NoteSpeech.swift` (`SystemSpeech(appSession:)`);
   `DictationSession.swift` (a hands-free mode beside record and mixing, `configured` a mode; one instance for the app); `ScriptedDictation.swift` (`turns`);
   `UITestLaunch.swift` (`NR_FAKE_SPEECH` in the list); tests `swift/Tests/BridgeChatTests/HandsFreeTests.swift`,
   `DictationSessionTests.swift`.
8. (judgment) App: `app/App/Sources/BoardNative.swift` (the `handsfree` message, `featuresScript`, the event script,
   `BoardDictation.start(draft:handsFree:)` with its audio), new `app/App/Sources/BoardHandsFree.swift` (also the idle
   timer and the simulator rule), `app/App/Sources/ChatAudio.swift` (`HandsFreeAudio` with the held buffers; the shared
   session), `app/App/Sources/BoardShell.swift` (the handler, the capsule,
   scene phase, sheets, unload); tests `app/App/Tests/BoardNativeTests.swift`, new
   `app/App/Tests/BoardHandsFreeTests.swift`.
9. (mechanical) `app/App/UITests/HandsFreeUITests.swift`.
10. (mechanical) `docs/app.md`: a short "Hands-free" part under Settings, and the two fakes under Tests.
11. (mechanical) Run only what the change touches, each through `tools/light.sh`, one at a time:
    `cd board && npm test`; `cd swift && swift test --filter 'HandsFreeTests|DictationSessionTests|DictationTests'`;
    `app/tools/unittest.sh BoardNativeTests`, then `BoardHandsFreeTests`; `app/tools/uitest.sh HandsFreeUITests`;
    the `--handsfree` shots; `node tools/built-files.mjs --restore` before every commit, then `--guard`. Not the
    whole suite.
12. (judgment) UI review: the fresh reviewer walks the shots and the running headless page as a new user, the builder
    fixes, a confirmation pass signs off before the merge.

## Plan review (Fable, 2026-12-18) and what changed

Read against the code in this worktree (Board.purs, ChatPanel's inputs, Native.js, Link.js, shots.mjs,
BoardNative.swift, BoardShell.swift, ChatAudio.swift, DictationSession.swift, SpeechDictation.swift,
LiveSession.swift, NoteSpeech.swift, ScriptedDictation.swift). Nothing was built or run. Each finding: what breaks,
then the fix, which is already in the body above.

1. **A false barge-in loses the answer for good.** The gate is the only thing that decides a barge-in, the
   interrupted item "is not read again", and whether the canceller removes the synthesizer's voice on the real
   speaker cannot be proved here. If it does not, every answer stops after a quarter second and is never read: AC1
   fails on the owner's phone, and the cure offered (a UserDefaults key) cannot be set on a phone alone. Fix: a
   barge-in followed by nothing in 3 s, or only by echo, reads the item again from its start without barge-in; two
   of them make the rest of the session half-duplex. In the machine, so it is tested.
2. **A spoken option is dropped as echo, or an echo answers the card.** A card's reading is its question and labels,
   so after a barge-in the echo rule ("only words of the item being read") drops "yes" or "option two"; putting the
   option match first instead lets the voice's own "Option 1: Yes" answer the card. Fix: cards and holds are spoken
   with `bargeIn` false (`speak` gains the field); the option is said after the reading. The "BargeIn on a HoldItem"
   row is gone. Question 10 tells the owner.
3. **The queue can sit unread.** Items arriving in Speaking, Sending or Interrupted had no row, and Interrupted went
   to Listening on a tick with the queue left as it was: a second note or a card would wait until some later note
   happened to arrive. Fix: two rows (queue in those phases; entering Listening or Waiting with a queue speaks next).
4. **"Contains one label" answers a card from a sentence.** "Don't deploy, run the tests first" contains only
   "Deploy" as a label and would answer Deploy. Fix: at most two other words, none a negation; else it is a message.
5. **The recogniser owns the audio today.** `SpeechDictation.finish()` and `stop()` call `stopDictationAudio`, and
   `ChatAudio`'s tears the engine down and switches the session off, at the end of every utterance. "Opened once,
   never changes between turns" cannot hold with that shape. Fix: `HandsFreeAudio.open/close` own session and engine;
   the `DictationAudio` calls only attach and detach the sink; `BoardDictation.start` takes the audio.
6. **The first words of a turn are lost.** The replay was "the last 0.6 s at the gate", but the recogniser takes the
   tap only after `begin` has awaited the permission check and `LiveSession.start()`. Everything said in between
   was dropped, on a barge-in and on every ordinary listen. Fix: buffers are held while no sink is attached (5 s at
   most) and handed over first, in order.
7. **Plain Speak breaks after hands-free.** `DictationSession` caches the category it last set, per instance. A
   second owner for hands-free leaves `ChatAudio`'s cache saying "record", so it skips `configure` and Speak records
   under `.playAndRecord` / `.voiceChat`. Fix: one shared session, `configured` a three-way mode, one test.
8. **Voice processing turns the reading down.** The synthesizer does not play through the voice-processing engine, so
   it is "other audio" and is ducked by default. Fix: `voiceProcessingOtherAudioDuckingConfiguration`, advanced off,
   level `.min` (iOS 17, the app's floor). Also the mixer connected to the output before the start, and the tap's
   format read after voice processing is enabled.
9. **The screen locks and ends the loop.** Nobody touches the screen in hands-free; auto-lock sends the scene to the
   background and "never in the background" ends the session in the middle of a conversation. Fix: the idle timer is
   off exactly while hands-free is on.
10. **Notes from before the switch are read aloud.** `baseT` from rows the board kept from last time is old; switch on
    before the first poll and every note that came while the app was shut is read. `threadLoaded` does not guard it
    (kept rows and local history set it). Fix: the switch is disabled until one thread answer from the bridge.
11. **The shots stand-in cannot work as written.** `featuresImpl` needs `location.protocol === "nr-board:"`, the board
    reads features only when `native`, `postImpl` refuses a `webkit` `nrNative` handler outside the app, and
    `Link.install` overwrites `globalThis.nrLink`. No existing shots mode has a working stand-in (`--composer` injects
    a button into the DOM). Fix: the `nrNativeStandIn` seam in `Native.js`, and the row and driver gated on the
    `handsFree` feature alone.
12. **A simulator started by hand would speak and listen on this Mac.** `silentLaunch` covers `-uitest`, XCTest and
    `-mute` only. Fix: on a simulator the silent voice and silent audio always, at compile time.
13. **Send and answer give the driver no result.** `SendNow` and `answer` return Unit, and `SendNow` does nothing at
    all when `canSendWith` says no. Fix: the driver reads `sendError`, the box, `answered` and `cardError` after the
    call; a refused send is `SendFailed`, not a 30 s wait.

Cut:
- The 2 s thread poll while Waiting: the board polls thread and status every 3 s already; changing `nextPolls`
  (shared, tested) buys one second.
- `.allowBluetooth`: not needed for any AC, cannot be tried here, and a hands-free-profile route changes the sample
  rate and the canceller's behaviour mid-session. Built-in microphone and speaker only; a headset is a later story.

Checked and true as the plan says: `answer c (M.singleton 0 [ label ])` is the tap's path and is already used that
way; `answersOnTap` is one question, not multi; a page never decides a hold in the app; `SystemSpeech` sets
`usesApplicationAudioSession = false` today and reports done only on a natural finish; the engine stops itself after
30 s without words; `setVoiceProcessingEnabled` and the ducking configuration exist at the app's iOS 17 floor;
shots.mjs launches Chromium with `--mute-audio`; `Page.addScriptToEvaluateOnNewDocument` is already used there.

**Not raised**
- The echo rule compares with the note's Markdown, the voice reads `SpeechText.plain` of it: close enough for 3 words.
- A real "yes" of three words or fewer that is also in the note is treated as echo and the note is read again.
- Nothing heard for 5 minutes ends hands-free even while a long job is still being waited for.
- Taps on the app's own native strip do not reach the page's listener; its capsule has Stop.
- A send in hands-free goes as a reply if a reply chip was open at switch-on.
- A note that arrives just as he starts to speak is read over his first word; the gate then treats him as a barge-in.
- Each listen starts the recogniser anew (permission check, `LiveSession.start`); the held buffers cover the gap.
- The three UserDefaults knobs stay; they are not a remedy on a phone, and the plan no longer says they are.
- `.voiceChat` changes the microphone's sound for the recogniser; only a device try can say if accuracy suffers.
