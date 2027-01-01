-- | To-do #2005 (the Fable review of #1999, chat #1946/#1947 on his iPhone over the relay): a "Claude asks" card that
-- | vanished on a tap with no trace, Send greyed by an empty box with only a hover title, "Claude not running" twice in
-- | the header, a reply quote showing the raw "QUESTION: … Options: …" line, and an option tapped offline that said
-- | "Not sent… tap again" instead of waiting in the queue like a message. (The folded card on a phone is measured on the
-- | real page: node board/tools/shots.mjs <port> --phone-cards <out dir>.)
module Test.PhoneCardsSpec where

import Prelude

import Bridge.NativeHelpers (CardsEvent)
import Bridge.Types.Status (Hold, QuestionCard, decodeHold)
import Bridge.Types.Thread (ThreadRow(..))
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.CardsHelpers (answeredText)
import Component.ChatHelpers (Item(..), ReplyRows, answeredWords, items, localTraces, questionQuote, quoteShown, replyChip, replyOf)
import Component.ConnHelpers (connWordsShown)
import Component.HoldHelpers (Here(..), holdHere, holdsWords, whyNot)
import Component.NoteQuestions (QLook(..), noteQuestions)
import Component.Outbox (Outgoing, answerOf, queuedAnswers, sendNoteOf)
import Data.Argonaut.Core (fromString)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, mapMaybe)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

note :: Int -> Number -> String -> Boolean -> ThreadRow
note id t text routine = Note { id, t, from: "terminal", text, routine, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

card :: QuestionCard
card = { id: "card-1", app: "chat", questions: [ { question: "Which colour?", header: "", multi: false, options: [ { label: "Blue", description: "" }, { label: "Gold", description: "" } ] } ], waitUntil: Nothing }

two :: QuestionCard
two = card { questions = card.questions <> [ { question: "Which size?", header: "", multi: true, options: [ { label: "S", description: "" }, { label: "M", description: "" } ] } ] }

todo :: String -> Maybe Todo
todo s = hush (jsonParser s) >>= decodeTodo

rowsOf :: Array Todo -> ReplyRows
rowsOf todos = { todos, agents: [], changes: [], one: "MR" }

traceOf :: Item -> Maybe String
traceOf = case _ of
  Trace x -> Just x.text
  _ -> Nothing

at :: String -> CardsEvent
at road = { road, device: "iPhone", left: [] }

holdOf :: String -> Maybe Hold
holdOf phone = hush (jsonParser ("""{"id": "ask-1", "kind": "blocked", "tool": "Bash", "summary": "ls", "what": "List", "retry": true""" <> phone <> "}")) >>= decodeHold

spec :: Spec Unit
spec = describe "phone cards (#2005)" do
  describe "what the phone can do with a card that asks for permission (#4150)" do
    let
      here road now phone = map (holdHere (at road) now) (holdOf phone)
      whole = """, "phone": {"cut": false, "until": 5000}"""
      cut = """, "phone": {"cut": true, "until": 5000}"""
    it "a whole one is answered here; a cut one never allowed; one past its time is the Mac's, cut or not" do
      here "paired" 4000.0 whole `shouldEqual` Just CanAnswer
      here "paired" 4000.0 cut `shouldEqual` Just TooLong
      here "paired" 5001.0 whole `shouldEqual` Just TimeOver
      here "paired" 5001.0 cut `shouldEqual` Just TimeOver
    it "an older bridge says nothing of the phone: as before; off the paired approvals the limits do not count" do
      here "paired" 4000.0 "" `shouldEqual` Just CanAnswer
      here "direct" 9000.0 cut `shouldEqual` Just CanAnswer
      here "none" 4000.0 whole `shouldEqual` Just NotPaired
    it "the header counts only what can be allowed here, and promises nothing for the rest" do
      holdsWords [ CanAnswer ] `shouldEqual` "1 card to allow or deny"
      holdsWords [ CanAnswer, TooLong, CanAnswer ] `shouldEqual` "2 cards to allow or deny"
      holdsWords [ TooLong ] `shouldEqual` "1 card for the Mac"
      holdsWords [ TooLong, TimeOver ] `shouldEqual` "2 cards for the Mac"
      holdsWords [ NotPaired ] `shouldEqual` "1 card waiting"
    it "the card says why in words" do
      whyNot "iPhone" TooLong `shouldEqual` "This is too long to read in full on this iPhone, so it can be allowed on the Mac only. \"Leave it\" only hides this card here."
      whyNot "iPhone" TimeOver `shouldEqual` "Your time to answer on this iPhone is over. Answer it on the Mac. \"Leave it\" only hides this card here."
      whyNot "" CanAnswer `shouldEqual` ""
  describe "an answered card leaves a line" do
    it "the bridge's routine \"Answered: …\" note is a line in the log (what he answered); other routine notes stay hidden" do
      let its = items 0.0 5000.0 [ note 1 1000.0 "Got it (#12)." true, note 2 2000.0 "Answered: Which colour? \x2192 Gold" true, note 3 3000.0 "Done." false ]
      mapMaybe traceOf its `shouldEqual` [ "Answered: Gold \x00B7 Which colour?" ]
      ( its # mapMaybe case _ of
          Theirs x -> Just x.text
          _ -> Nothing
      ) `shouldEqual` [ "Done." ]
      map replyOf (mapMaybe (\i -> traceOf i <#> const i) its) `shouldEqual` [ Nothing ]
    it "the board's own words for its answer match the bridge's note, several questions joined" do
      answeredText card (M.singleton 0 [ "Gold" ]) `shouldEqual` "Answered: Which colour? \x2192 Gold"
      answeredText two (M.fromFoldable [ Tuple 0 [ "Blue" ], Tuple 1 [ "S", "M" ] ]) `shouldEqual` "Answered: Which colour? \x2192 Blue; Which size? \x2192 S,M"
      answeredWords "Answered: Which colour? \x2192 Blue; Which size? \x2192 S,M" `shouldEqual` "Answered: Blue; S,M"
      answeredWords "Answered: Gold" `shouldEqual` "Answered: Gold"
      answeredWords "Answered: Which icon? \x2192 Moon" `shouldEqual` "Answered: Moon \x00B7 Which icon?"
    it "the line shows at once; once the bridge's note is in the thread that note is the line (never two)" do
      let t = { key: "card-1", text: "Answered: Gold \x00B7 Which colour?", full: "Answered: Which colour? \x2192 Gold", at: 10000.0 }
      map _.text (localTraces [] [ t ]) `shouldEqual` [ "Answered: Gold \x00B7 Which colour?" ]
      localTraces [ note 9 10500.0 "Answered: Which colour? \x2192 Gold" true ] [ t ] `shouldEqual` []
      -- the same answer long before is an older card: it does not hide this one
      map _.key (localTraces [ note 2 (10000.0 - 3600000.0) "Answered: Which colour? \x2192 Gold" true ] [ t ]) `shouldEqual` [ "card-1" ]
  describe "Send with an empty box" do
    it "a tap says why in words for a few seconds; a picture still uploading says it goes by itself" do
      sendNoteOf { waitUpload: false, hintAt: 0.0, now: 9000.0 } `shouldEqual` Nothing
      sendNoteOf { waitUpload: false, hintAt: 8000.0, now: 9000.0 } `shouldEqual` Just "Nothing to send yet: type a message or attach a picture first"
      sendNoteOf { waitUpload: false, hintAt: 8000.0, now: 14000.0 } `shouldEqual` Nothing
      sendNoteOf { waitUpload: true, hintAt: 0.0, now: 9000.0 } `shouldEqual` Just "Sends by itself once the upload finishes"
  describe "the header says Claude's state once" do
    it "the words beside the dot step back when a notice says the same; they stay with no such notice" do
      let off = { cls: "ai-deaf", label: "Claude not running", tip: "" }
      connWordsShown off [ "ai-offline" ] `shouldEqual` false
      connWordsShown off [ "not-listening" ] `shouldEqual` false
      connWordsShown off [] `shouldEqual` true
      connWordsShown off [ "relay-budget" ] `shouldEqual` true
      connWordsShown { cls: "bad", label: "Mac not answering", tip: "" } [ "ai-offline" ] `shouldEqual` true
      connWordsShown { cls: "ok", label: "", tip: "" } [] `shouldEqual` false
    it "to-do #2291: the first round's grey words never stand beside a notice (the header grew twice on open)" do
      connWordsShown { cls: "", label: "Connecting…", tip: "" } [ "ai-offline" ] `shouldEqual` false
      connWordsShown { cls: "", label: "Updating…", tip: "" } [ "relay-budget" ] `shouldEqual` false
      connWordsShown { cls: "", label: "Connecting…", tip: "" } [] `shouldEqual` true
  describe "a reply quote of a question reads as the question" do
    it "the QUESTION line becomes its sentence: no Options, no default or expiry; the note's other words stay" do
      questionQuote "QUESTION: Ship the fix tonight? Options: Yes (recommended) | No [default: Yes; expires: 1h]" `shouldEqual` "Ship the fix tonight?"
      questionQuote "Two ways to go.\nQUESTION: Ship it? Options: Yes | No" `shouldEqual` "Two ways to go.\nShip it?"
      questionQuote "QUESTION: Ship it? Opt…" `shouldEqual` "Ship it? Opt…"
      questionQuote "No question here." `shouldEqual` "No question here."
      -- the bridge's stored quote has the note's lines joined: the QUESTION starts mid-line
      questionQuote "The Piano build is uploaded. QUESTION: Submit it tonight? Options: tonight | tomorrow (recommended) [default: tomorrow" `shouldEqual` "The Piano build is uploaded. Submit it tonight?"
    it "a sent reply's quote of a question row reads \"Claude asked\" and the question, never the row's number or its Options" do
      quoteShown { kind: "todo", id: 31, snippet: "Ship build 2 tonight? Options: tonight | tomorrow (recommended)", work: "", ref: "", who: "To-do #31" } `shouldEqual` { who: "Claude asked", text: "Ship build 2 tonight?" }
      quoteShown { kind: "todo", id: 3, snippet: "Sign in to Xcode", work: "", ref: "", who: "To-do #3" } `shouldEqual` { who: "To-do #3", text: "Sign in to Xcode" }
      quoteShown { kind: "note", id: 5, snippet: "Uploaded. QUESTION: Ship it? Options: Yes | No", work: "", ref: "", who: "Claude" } `shouldEqual` { who: "Claude", text: "Uploaded. Ship it?" }
    it "Reply on such a note, and on its question row, quotes the question only" do
      let its = items 0.0 5000.0 [ note 7 1000.0 "QUESTION: Ship it? Options: Yes (recommended) | No [default: Yes; expires: 1h]" false ]
      map _.snippet (mapMaybe replyOf its) `shouldEqual` [ "Ship it?" ]
      let ts = catMaybes [ todo """{"id": 31, "title": "Ship it? Options: Yes (recommended) | No", "source": "question", "note": 7, "options": ["Yes", "No"]}""" ]
      replyChip (rowsOf ts) { kind: "todo", id: 31, ref: "", snippet: "" } `shouldEqual` Just "Re: to-do #31 Ship it?"
  describe "an option tapped with the bridge away waits in the queue" do
    let
      a = { key: 4, id: 30, option: "Gold", question: "Which colour?", reply: fromString "r", at: 1000.0 }

      queued :: Array Outgoing
      queued = catMaybes [ answerOf a [] ]
    it "it is a message in the queue: the option's words, replying to the question's row, with the question as its chip" do
      map (\o -> { text: o.text, chip: o.chip, qid: o.qid, key: o.key }) queued `shouldEqual` [ { text: "Gold", chip: Just "Claude asked: Which colour?", qid: Just 30, key: 4 } ]
    it "never twice: a second tap while one waits queues nothing" do
      map _.key (answerOf a { key = 5, option = "Blue" } queued) `shouldEqual` Nothing
      queuedAnswers queued `shouldEqual` [ { id: 30, option: "Gold" } ]
    it "the note's card says it waits, with no buttons; once it lands it says Sent" do
      let
        rows = catMaybes [ todo """{"id": 30, "title": "Which colour? Options: Blue | Gold", "kind": "for-you", "source": "question", "note": 5, "options": ["Blue", "Gold"]}""" ]
        cin = { now: 1000.0, tz: 0.0, picking: [], queued: queuedAnswers queued, sent: [], errors: [] }
      map _.look (noteQuestions cin (Just rows)) `shouldEqual` [ Queued "Gold" ]
      map _.look (noteQuestions cin { queued = [], sent = [ { id: 30, option: "Gold" } ] } (Just rows)) `shouldEqual` [ Sent "Gold" ]
