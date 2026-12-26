-- | Story #323 (docs/plans/2026-12-18-hands-free.md): the hands-free loop's state machine, listen, send, speak, listen,
-- | with interrupt and stop (AC6), and the rules behind AC1 to AC4.
module Test.HandsFreeSpec where

import Prelude

import Bridge.Types.Status (Hold, QuestionCard)
import Bridge.Types.Thread (ThreadRow(..))
import Component.HandsFree (Effect(..), Input(..), Model, Phase(..), Step, active, cardWords, config, holdWords, idle, isEcho, matchOption, lineOf, step, stopPhrase)
import Data.Array (any, elem, filter, foldl, length)
import Data.Maybe (Maybe(..))
import Data.Traversable (for_)
import Data.Tuple (Tuple(..))
import Data.String.CodeUnits as SCU
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

note :: Int -> Number -> String -> ThreadRow
note id t text = Note { id, t, from: "terminal", text, routine: false, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

msg :: Int -> Number -> String -> ThreadRow
msg id t text = Msg { id, t, text, device: Nothing, receivedAt: Nothing, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

card1 :: QuestionCard
card1 = { id: "c1", app: "", waitUntil: Nothing, questions: [ { question: "Which one?", header: "", multi: false, options: [ { label: "Deploy", description: "" }, { label: "Run the tests", description: "" } ] } ] }

cardMulti :: QuestionCard
cardMulti = card1 { id = "c2", questions = [ { question: "Which ones?", header: "", multi: true, options: [ { label: "A", description: "" }, { label: "B", description: "" } ] } ] }

hold1 :: Hold
hold1 = { id: "h1", kind: "permission", tool: "Bash", summary: "rm the build folder", worker: "", reason: "", retry: false, what: "Run rm -r build", head: Nothing, allow: Nothing, deny: Nothing }

on :: Step
on = step config 0.0 (SwitchOn { cards: [], holds: [], newestNoteT: 100.0 }) idle

-- | Runs inputs at the given times from a model; the last step and every effect on the way.
run :: Model -> Array { at :: Number, i :: Input } -> { model :: Model, effects :: Array Effect, all :: Array Effect }
run m0 xs = foldl (\acc x -> let r = step config x.at x.i acc.model in { model: r.model, effects: r.effects, all: acc.all <> r.effects }) { model: m0, effects: [], all: [] } xs

at :: Number -> Input -> { at :: Number, i :: Input }
at t i = { at: t, i }

speaks :: Array Effect -> Array String
speaks es = es >>= case _ of
  Speak s -> [ s.id ]
  _ -> []

isSpeak :: Effect -> Boolean
isSpeak = case _ of
  Speak _ -> true
  _ -> false

isSend :: Effect -> Boolean
isSend = case _ of
  SendText _ -> true
  _ -> false

isAnswer :: Effect -> Boolean
isAnswer = case _ of
  AnswerCard _ -> true
  _ -> false

bargeOf :: Array Effect -> Array Boolean
bargeOf es = es >>= case _ of
  Speak s -> [ s.bargeIn ]
  _ -> []

-- | What the line says.
says :: Model -> Maybe String
says m = map _.text (lineOf "" m)

-- | A model in Speaking note 7 (after a send and the answer).
speakingNote :: Model
speakingNote = (run on.model [ at 1000.0 (Heard "hello there"), at 1500.0 SendOk, at 3000.0 (Notes [ msg 1 1200.0 "hello there", note 7 2000.0 "All done, the build is green." ]) ]).model

spec :: Spec Unit
spec = describe "Hands-free (story #323)" do
  describe "listen, send, speak, listen (AC1)" do
    it "on listens" do
      on.model.phase `shouldEqual` Listening
      on.effects `shouldEqual` [ Listen ]
    it "a pause sends what was heard" do
      let r = step config 1000.0 (Heard " deploy the app ") on.model
      r.model.phase `shouldEqual` Sending
      r.effects `shouldEqual` [ Quiet, SendText "deploy the app" ]
    it "the answer is read, then it listens again with no tap" do
      let r1 = run on.model [ at 1000.0 (Heard "hello there"), at 1500.0 SendOk ]
      r1.model.phase `shouldEqual` Waiting
      r1.effects `shouldEqual` [ ClearDraft, Listen ]
      let r2 = run r1.model [ at 3000.0 (Notes [ msg 1 1200.0 "hello there", note 7 2000.0 "All done." ]) ]
      r2.model.phase `shouldEqual` Speaking
      r2.effects `shouldEqual` [ Quiet, Speak { id: "n7", text: "All done.", bargeIn: true } ]
      let r3 = run r2.model [ at 5000.0 (Spoke "n7") ]
      r3.model.phase `shouldEqual` Listening
      r3.effects `shouldEqual` [ ClearDraft, Listen ]
    it "an answer that came while sending is not waited for again (code review 13)" do
      let r = run on.model [ at 1000.0 (Heard "hello"), at 1200.0 (Notes [ note 7 1100.0 "Hi." ]), at 1500.0 SendOk, at 3000.0 (Spoke "n7") ]
      r.model.phase `shouldEqual` Listening
    it "two notes are read in order" do
      let r = run on.model [ at 1000.0 (Notes [ note 7 200.0 "One.", note 8 300.0 "Two." ]), at 2000.0 (Spoke "n7"), at 3000.0 (Spoke "n8") ]
      speaks r.all `shouldEqual` [ "n7", "n8" ]
      r.model.phase `shouldEqual` Listening
    it "a note is read once, and notes from before the switch never" do
      let r = run on.model [ at 1000.0 (Notes [ note 6 50.0 "Old.", note 7 200.0 "New." ]), at 2000.0 (Spoke "n7"), at 2500.0 (Notes [ note 6 50.0 "Old.", note 7 200.0 "New." ]) ]
      speaks r.all `shouldEqual` [ "n7" ]
    it "routine notes and his own messages are not read" do
      let routine = Note { id: 9, t: 500.0, from: "terminal", text: "Working…", routine: true, reaction: Nothing, images: [], replyTo: Nothing, starred: false }
      let r = run on.model [ at 1000.0 (Notes [ routine, msg 3 600.0 "mine" ]) ]
      speaks r.all `shouldEqual` []
    it "a note while he speaks waits until his message has gone" do
      let r1 = run on.model [ at 500.0 (Words true), at 900.0 (Notes [ note 7 200.0 "Hi." ]) ]
      speaks r1.all `shouldEqual` []
      r1.model.phase `shouldEqual` Listening
      let r2 = run r1.model [ at 1500.0 (Heard "my question"), at 2000.0 SendOk ]
      speaks r2.effects `shouldEqual` [ "n7" ]
    it "waiting ends after waitMax and a late answer is still read" do
      let r1 = run on.model [ at 1000.0 (Heard "hello"), at 1500.0 SendOk, at 30000.0 (Words true), at 30500.0 (Words false), at 95000.0 Tick ]
      r1.model.phase `shouldEqual` Listening
      let r2 = run r1.model [ at 120000.0 (Notes [ note 7 110000.0 "Late." ]) ]
      speaks r2.effects `shouldEqual` [ "n7" ]
    it "a blank utterance or silence just listens again" do
      (step config 1000.0 (Heard "  ") on.model).effects `shouldEqual` [ Listen ]
      (step config 1000.0 Silence on.model).effects `shouldEqual` [ Listen ]
    it "a refused send ends hands-free and keeps the words" do
      let r = run on.model [ at 1000.0 (Heard "hello"), at 1500.0 (SendFailed "the bridge is not answering") ]
      r.model.phase `shouldEqual` Stopped "not sent: the bridge is not answering"
      r.effects `shouldEqual` [ End ]
    it "a send that never answers ends it after 30 s" do
      let r = run on.model [ at 1000.0 (Heard "hello"), at 32000.0 Tick ]
      r.model.phase `shouldEqual` Stopped "not sent in time"

  describe "stop (AC2)" do
    it "each stop phrase ends it and is never sent" do
      for_ [ "stop", "Stop.", "STOP!", "Stop listening", "hands-free off", "Hands free off!", "stop hands-free", "Goodbye." ] \p -> do
        let r = step config 1000.0 (Heard p) on.model
        r.model.phase `shouldEqual` Stopped "you said stop"
        r.effects `shouldEqual` [ End, ClearDraft ]
        any isSend r.effects `shouldEqual` false
    it "stop inside a sentence is sent" do
      stopPhrase "stop the build" `shouldEqual` false
      (step config 1000.0 (Heard "stop the build") on.model).effects `shouldEqual` [ Quiet, SendText "stop the build" ]
    it "a tap, a key or the switch ends it from every phase" do
      let
        phases =
          [ on.model
          , (step config 1000.0 (Heard "hi") on.model).model
          , (run on.model [ at 1000.0 (Heard "hi"), at 1500.0 SendOk ]).model
          , speakingNote
          , (step config 4000.0 BargeIn speakingNote).model
          ]
      for_ phases \m -> for_ [ Tuple Tap "you touched the screen", Tuple Key "you pressed a key", Tuple SwitchOff "" ] \(Tuple i why) -> do
        let r = step config 9000.0 i m
        r.model.phase `shouldEqual` Stopped why
        r.effects `shouldEqual` [ End ]
    it "hidden ends it" do
      (step config 1000.0 (Hidden "Chat left the screen") on.model).model.phase `shouldEqual` Stopped "Chat left the screen"
    it "the app's ended ends it" do
      let r = step config 1000.0 (NativeEnded "the app left the screen") speakingNote
      r.model.phase `shouldEqual` Stopped "the app left the screen"
      r.effects `shouldEqual` [ End ]
    it "nothing heard for five minutes ends it" do
      (step config 301000.0 Tick on.model).model.phase `shouldEqual` Stopped "nothing heard for 5 minutes"
      (step config 301000.0 Silence on.model).model.phase `shouldEqual` Stopped "nothing heard for 5 minutes"
    it "after Stopped only SwitchOn has an effect" do
      let stopped = (step config 1000.0 Tap on.model).model
      for_ [ Tap, Key, SwitchOff, Tick, Heard "hello", Silence, SendOk, Spoke "n7", BargeIn, Notes [ note 7 2000.0 "x" ], Cards [ card1 ], Holds [ hold1 ], Words true, NativeEnded "x", Hidden "x" ] \i ->
        (step config 2000.0 i stopped).effects `shouldEqual` []
      (step config 2000.0 (SwitchOn { cards: [], holds: [], newestNoteT: 0.0 }) stopped).effects `shouldEqual` [ Listen ]
    it "why it is off stays until he touches the line, or turns it on again (to-do #3255)" do
      let stopped = (step config 1000.0 (Hidden "x") on.model).model
      says stopped `shouldEqual` Just "Hands-free is off: x."
      (map _.off (lineOf "" stopped)) `shouldEqual` Just true
      (run stopped [ at 4000.0 Tick, at 900000.0 Tick, at 900001.0 Tap, at 900002.0 (Stage "hearing") ]).model.phase `shouldEqual` Stopped "x"
      let r = step config 7500.0 Dismiss stopped
      r.model.phase `shouldEqual` Idle
      r.effects `shouldEqual` []
      active stopped `shouldEqual` false
    it "his own switch shows no reason; a touch says so (UI review 5)" do
      says (step config 1000.0 SwitchOff on.model).model `shouldEqual` Nothing
      says (step config 1000.0 Tap on.model).model `shouldEqual` Just "Hands-free is off: you touched the screen."

  describe "the line says what it is doing (to-do #3255)" do
    let stage w m = (step config 1000.0 (Stage w) m).model
    it "from the switch to the send" do
      says on.model `shouldEqual` Just "Turning the microphone on…"
      says (stage "permission" on.model) `shouldEqual` Just "Allow the microphone, and it begins…"
      says (stage "opening" on.model) `shouldEqual` Just "Turning the microphone on…"
      says (stage "listening" on.model) `shouldEqual` Just "Listening. Talk now."
      says (stage "hearing" on.model) `shouldEqual` Just "Hearing you"
      says (stage "ending" on.model) `shouldEqual` Just "Sending in a moment…"
      says (step config 2000.0 (Heard "hi") (stage "ending" on.model)).model `shouldEqual` Just "Sending…"
    it "his words as they come, the newest ones when they are many" do
      map _.words (lineOf " testing testing " (stage "hearing" on.model)) `shouldEqual` Just "testing testing"
      let long = "please open the settings page and then show me the list of workers that finished this morning"
      map _.words (lineOf long (stage "hearing" on.model)) `shouldEqual` Just "…then show me the list of workers that finished this morning"
    it "the bar shows only while the microphone moves it" do
      let level w = map _.level (lineOf "" (stage w on.model))
      map level [ "permission", "opening", "listening", "hearing", "ending" ] `shouldEqual` map Just [ false, false, true, true, false ]
    it "waiting, reading, interrupted" do
      let waiting = (run on.model [ at 1000.0 (Heard "hi"), at 1500.0 SendOk ]).model
      says waiting `shouldEqual` Just "Waiting for Claude…"
      says (stage "opening" waiting) `shouldEqual` Just "Waiting for Claude…"
      says (stage "listening" waiting) `shouldEqual` Just "Waiting for Claude…"
      says (stage "hearing" waiting) `shouldEqual` Just "Hearing you"
      says (stage "listening" speakingNote) `shouldEqual` Just "Reading the answer…"
      says (stage "listening" (step config 4000.0 BargeIn speakingNote).model) `shouldEqual` Just "Stopped reading. Listening…"

  describe "a whole conversation, driven by fakes (to-do #3255)" do
    it "speech, pause, send, note, read, listen again, stop: each line in its turn, nothing sent twice" do
      let
        steps =
          [ Tuple (Stage "opening") "Turning the microphone on…"
          , Tuple (Stage "listening") "Listening. Talk now."
          , Tuple (Stage "hearing") "Hearing you"
          , Tuple (Words true) "Hearing you"
          , Tuple (Stage "ending") "Sending in a moment…"
          , Tuple (Heard "Testing testing 123") "Sending…"
          , Tuple SendOk "Waiting for Claude…"
          , Tuple (Words false) "Waiting for Claude…"
          , Tuple (Stage "listening") "Waiting for Claude…"
          , Tuple (Notes [ msg 1 1200.0 "Testing testing 123" ]) "Waiting for Claude…"
          , Tuple (Notes [ msg 1 1200.0 "Testing testing 123", note 7 2000.0 "I hear you." ]) "Reading the answer…"
          , Tuple (Spoke "n7") "Listening. Talk now."
          , Tuple (Stage "hearing") "Hearing you"
          , Tuple (Stage "ending") "Sending in a moment…"
          , Tuple (Heard "stop") "Hands-free is off: you said stop."
          ]
        end = foldl (\acc (Tuple i _) -> let r = step config acc.now i acc.model in { now: acc.now + 700.0, model: r.model, all: acc.all <> r.effects, lines: acc.lines <> [ says r.model ] }) { now: 1000.0, model: on.model, all: on.effects, lines: [] } steps
      end.lines `shouldEqual` map (\(Tuple _ w) -> Just w) steps
      end.all `shouldEqual`
        [ Listen, Quiet, SendText "Testing testing 123", ClearDraft, Listen, Quiet, Speak { id: "n7", text: "I hear you.", bargeIn: true }, ClearDraft, Listen, End, ClearDraft ]

  describe "echo and interrupt (AC3)" do
    it "no Listen while Speaking" do
      let r = run speakingNote [ at 3100.0 (Words false), at 3200.0 Tick, at 3300.0 (Heard "hello"), at 3400.0 Silence, at 3500.0 (Notes [ note 8 2500.0 "more" ]) ]
      elem Listen r.all `shouldEqual` false
      r.model.phase `shouldEqual` Speaking
    it "barge-in goes to Interrupted and keeps the queue" do
      let m = (run speakingNote [ at 3100.0 (Notes [ note 8 2500.0 "Second." ]) ]).model
      let r = step config 3500.0 BargeIn m
      r.model.phase `shouldEqual` Interrupted
      r.effects `shouldEqual` []
      length r.model.queue `shouldEqual` 1
    it "the interrupted note is not read again when he says something, and the queue is read after" do
      let m = (run speakingNote [ at 3100.0 (Notes [ note 8 2500.0 "Second." ]), at 3500.0 BargeIn, at 3600.0 (Words true) ]).model
      let r1 = step config 5000.0 (Heard "wait, use the other branch") m
      r1.effects `shouldEqual` [ Quiet, SendText "wait, use the other branch" ]
      let r2 = step config 5500.0 SendOk r1.model
      speaks r2.effects `shouldEqual` [ "n8" ]
    it "an utterance that is only the words being read is dropped" do
      isEcho "the build is green" "All done, the build is green." `shouldEqual` false -- four words: not echo
      isEcho "build is green" "All done, the build is green." `shouldEqual` true
      isEcho "deploy now" "All done, the build is green." `shouldEqual` false
      let m = (step config 3500.0 BargeIn speakingNote).model
      let r = step config 4000.0 (Heard "Build is green") m
      any isSend r.effects `shouldEqual` false
      r.effects `shouldEqual` [ Quiet, Speak { id: "n7", text: "All done, the build is green.", bargeIn: false }, ClearDraft ]
    it "a barge-in with nothing heard reads the item again without barge-in, once" do
      let m = (step config 3500.0 BargeIn speakingNote).model
      let r1 = step config 6600.0 Tick m
      r1.model.phase `shouldEqual` Speaking
      r1.effects `shouldEqual` [ Quiet, Speak { id: "n7", text: "All done, the build is green.", bargeIn: false } ]
      -- the second reading cannot be cut off by voice; if it somehow was, it is not read a third time
      let r2 = run r1.model [ at 7000.0 BargeIn ]
      r2.model.phase `shouldEqual` Speaking
    it "two false barge-ins make the session half-duplex" do
      let
        r = run speakingNote
          [ at 3500.0 BargeIn
          , at 6600.0 Tick
          , at 8000.0 (Spoke "n7")
          , at 9000.0 (Notes [ note 8 8500.0 "Two." ])
          , at 9500.0 BargeIn
          , at 12600.0 Tick
          , at 14000.0 (Spoke "n8")
          , at 15000.0 (Notes [ note 9 14500.0 "Three." ])
          ]
      r.model.falseBargeIns `shouldEqual` 2
      bargeOf r.effects `shouldEqual` [ false ]
    it "the queue is read after an interruption that was echo" do
      let m = (run speakingNote [ at 3100.0 (Notes [ note 8 2500.0 "Second." ]), at 3500.0 BargeIn, at 6600.0 Tick ]).model
      let r = step config 9000.0 (Spoke "n7") m
      speaks r.effects `shouldEqual` [ "n8" ]
    it "a stop phrase while interrupted stops" do
      let m = (step config 3500.0 BargeIn speakingNote).model
      (step config 4000.0 (Heard "stop") m).model.phase `shouldEqual` Stopped "you said stop"

  describe "cards (AC4)" do
    it "a single-choice card is read with numbered options" do
      cardWords card1 `shouldEqual` "Question. Which one? Option 1: Deploy. Option 2: Run the tests. Say the option or its number."
    it "several questions or multi-select: read, not answerable" do
      cardWords cardMulti `shouldEqual` "Question. Which ones? Option 1: A. Option 2: B. This one needs the screen."
      let r = run on.model [ at 1000.0 (Cards [ cardMulti ]), at 2000.0 (Spoke "qc2"), at 3000.0 (Heard "A") ]
      any isAnswer r.all `shouldEqual` false
      r.effects `shouldEqual` [ Quiet, SendText "A" ]
    it "matchOption" do
      let labels = [ "Deploy", "Run the tests", "Run" ]
      matchOption labels "deploy." `shouldEqual` Just "Deploy"
      matchOption labels "Run the tests" `shouldEqual` Just "Run the tests"
      matchOption labels "2" `shouldEqual` Just "Run the tests"
      matchOption labels "option two" `shouldEqual` Just "Run the tests"
      matchOption labels "number 1" `shouldEqual` Just "Deploy"
      matchOption labels "the second one" `shouldEqual` Just "Run the tests"
      matchOption labels "first" `shouldEqual` Just "Deploy"
      matchOption labels "too" `shouldEqual` Just "Run the tests"
      matchOption labels "won" `shouldEqual` Just "Deploy"
      matchOption labels "four" `shouldEqual` Nothing
      matchOption labels "deploy please" `shouldEqual` Just "Deploy"
      matchOption labels "please run the tests now" `shouldEqual` Just "Run the tests"
      matchOption [ "Yes", "No" ] "yes" `shouldEqual` Just "Yes"
      matchOption [ "Deploy", "Wait" ] "deploy or wait" `shouldEqual` Nothing -- ambiguous
    it "a sentence with a negation or more than two other words answers nothing" do
      matchOption [ "Deploy", "Wait" ] "don't deploy, run the tests first" `shouldEqual` Nothing
      matchOption [ "Deploy", "Wait" ] "not deploy" `shouldEqual` Nothing
      matchOption [ "Deploy", "Wait" ] "I think we should deploy" `shouldEqual` Nothing
    it "a spoken option answers the card and sends nothing" do
      let r1 = run on.model [ at 1000.0 (Cards [ card1 ]) ]
      r1.effects `shouldEqual` [ Quiet, Speak { id: "qc1", text: cardWords card1, bargeIn: false } ]
      let r2 = run r1.model [ at 4000.0 (Spoke "qc1"), at 6000.0 (Heard "option two") ]
      r2.effects `shouldEqual` [ Quiet, ClearDraft, AnswerCard { card: card1, label: "Run the tests" } ]
      any isSend r2.all `shouldEqual` false
      let r3 = step config 6500.0 (AnswerOk "Run the tests") r2.model
      r3.effects `shouldEqual` [ Speak { id: "say:answered run the tests", text: "Answered: Run the tests.", bargeIn: true } ]
    it "an option called Stop is that option while its card waits (code review 10)" do
      let c = card1 { id = "c9", questions = [ { question: "Now?", header: "", multi: false, options: [ { label: "Stop", description: "" }, { label: "Go on", description: "" } ] } ] }
      let r = run on.model [ at 1000.0 (Cards [ c ]), at 4000.0 (Spoke "qc9"), at 6000.0 (Heard "Stop.") ]
      r.effects `shouldEqual` [ Quiet, ClearDraft, AnswerCard { card: c, label: "Stop" } ]
    it "a note read while a card waits cannot be cut off, so no echo answers the card (code review 11)" do
      let r = run on.model [ at 1000.0 (Cards [ card1 ]), at 4000.0 (Spoke "qc1"), at 5000.0 (Notes [ note 7 4500.0 "Option 2 is safer." ]) ]
      r.effects `shouldEqual` [ Quiet, Speak { id: "n7", text: "Option 2 is safer.", bargeIn: false } ]
    it "the line after a long answer has an id the app can send back (code review 5)" do
      let long = "Run every test in the whole repository, then the slow ones on the Mac"
      let c = card1 { id = "c8", questions = [ { question: "Which?", header: "", multi: false, options: [ { label: long, description: "" }, { label: "No", description: "" } ] } ] }
      let r = run on.model [ at 1000.0 (Cards [ c ]), at 4000.0 (Spoke "qc8"), at 6000.0 (Heard long), at 6500.0 (AnswerOk long) ]
      case r.effects of
        [ Speak s ] -> do
          (SCU.length s.id <= 64) `shouldEqual` true
          let back = step config 8000.0 (Spoke (SCU.take 64 s.id)) r.model
          back.model.phase `shouldEqual` Listening
        es -> show es `shouldEqual` "one Speak"

    it "no match is sent as a message" do
      let r = run on.model [ at 1000.0 (Cards [ card1 ]), at 4000.0 (Spoke "qc1"), at 6000.0 (Heard "what does deploy do exactly") ]
      r.effects `shouldEqual` [ Quiet, SendText "what does deploy do exactly" ]
    it "a card answered elsewhere is no longer answered by voice" do
      let r = run on.model [ at 1000.0 (Cards [ card1 ]), at 4000.0 (Spoke "qc1"), at 5000.0 (Cards []), at 6000.0 (Heard "deploy") ]
      r.effects `shouldEqual` [ Quiet, SendText "deploy" ]
    it "cards and holds are spoken without barge-in" do
      let r = run on.model [ at 1000.0 (Cards [ card1 ]), at 1100.0 (Holds [ hold1 ]), at 2000.0 BargeIn ]
      bargeOf r.all `shouldEqual` [ false ]
      r.model.phase `shouldEqual` Speaking
      let r2 = step config 0.0 (SwitchOn { cards: [ card1 ], holds: [ hold1 ], newestNoteT: 0.0 }) idle
      bargeOf r2.effects `shouldEqual` [ false ]
      speaks r2.effects `shouldEqual` [ "hh1" ]
    it "a hold is read, then hands-free ends" do
      holdWords hold1 `shouldEqual` "Claude needs permission. Run rm -r build. Allow or deny it on the screen. Hands-free is off."
      let r = run on.model [ at 1000.0 (Holds [ hold1 ]), at 5000.0 (Spoke "hh1") ]
      r.model.phase `shouldEqual` Stopped "Allow or Deny needs your tap"
      r.effects `shouldEqual` [ End ]
    it "allow, yes, approve with a hold open: no AnswerCard, no decision" do
      for_ [ "allow", "yes", "approve", "Allow it", "option 1" ] \w -> do
        let r = run on.model [ at 1000.0 (Words true), at 1100.0 (Holds [ hold1 ]), at 2000.0 (Heard w) ]
        any isAnswer r.all `shouldEqual` false
        filter isSpeak r.all `shouldEqual` []
        r.effects `shouldEqual` [ Quiet, SendText w ]
