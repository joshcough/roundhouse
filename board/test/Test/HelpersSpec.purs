-- | The board's pure logic: the chat, the poll plan, the panes per width, the keys, links, times, and the one write.
module Test.HelpersSpec where

import Prelude

import Bridge.Api (forgetToken)
import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (sendMessage)
import Bridge.Types.Thread (ThreadRow(..))
import Component.BoardHelpers (Pane(..), Poll(..), boardView, nextPolls)
import Component.Lanes (Lane(..))
import Component.Lanes as Lanes
import Component.ChangesHelpers (safeUrl)
import Component.ChatHelpers (Item(..), Piece(..), ReturnKey(..), afterSent, canSend, composerHeight, composerRows, items, mergeRows, pieces, returnKey, seenToSend, unseen)
import Data.Argonaut.Core (fromObject, fromString, stringify)
import Data.Array (filter, length, replicate)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..))
import Data.String (joinWith)
import Data.String.CodeUnits (fromCharArray)
import Data.Tuple (Tuple(..))
import Effect.Class (liftEffect)
import Effect.Ref as Ref
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Keys (KeyAction(..), keyToAction)
import Utils.Time (ago, span, stamp)

msg :: Int -> Number -> String -> ThreadRow
msg id t text = Msg { from: Nothing, id, t, text, device: Nothing, receivedAt: Just t, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

note :: Int -> Number -> String -> Boolean -> ThreadRow
note id t text routine = Note { id, t, from: "terminal", text, routine, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

poll0 :: { visible :: Boolean, failures :: Int, lastRound :: Number, agentsAllAt :: Number, todosLast :: Int, changesHint :: Maybe Int, changesSeen :: Maybe Int, changesAt :: Number, graphOn :: Boolean, graphLast :: Maybe Int }
poll0 = { visible: true, failures: 0, lastRound: 0.0, agentsAllAt: 100000.0, todosLast: 5, changesHint: Just 1, changesSeen: Just 1, changesAt: 100000.0, graphOn: false, graphLast: Nothing }

spec :: Spec Unit
spec = do
  describe "chat" do
    it "a 401 forgets the kept token (the form then starts empty)" do
      t <- liftEffect do
        ref <- Ref.new "old-token"
        forgetToken ref
        Ref.read ref
      t `shouldEqual` ""
    it "makes only http(s) links" do
      pieces "see https://a.example/x." `shouldEqual` [ Text "see ", Link "https://a.example/x", Text "." ]
      pieces "javascript:alert(1) data:text/html,x" `shouldEqual` [ Text "javascript:alert(1) data:text/html,x" ]
    it "Return sends, Shift-Return makes a line, composing never sends" do
      returnKey { key: "Enter", shift: false, composing: false, touch: false } `shouldEqual` SendIt
      returnKey { key: "Enter", shift: true, composing: false, touch: false } `shouldEqual` Newline
      returnKey { key: "Enter", shift: false, composing: true, touch: false } `shouldEqual` LetBe
    it "msgs #657-#659: on a touch screen's keyboard Return is a new line, never a send (only Send sends)" do
      returnKey { key: "Enter", shift: false, composing: false, touch: true } `shouldEqual` LetBe
      returnKey { key: "Enter", shift: true, composing: false, touch: true } `shouldEqual` LetBe
    it "msg #660: a send's answer takes only the sent words out of the box; words typed meanwhile stay" do
      afterSent "So the next time we should pass apples" "So the next time we should pass apples security test" `shouldEqual` "security test"
      afterSent "hi" "hi" `shouldEqual` ""
      afterSent "hi " "hi" `shouldEqual` ""
      afterSent "hi there" "hi the" `shouldEqual` ""
      afterSent "hi" "hello" `shouldEqual` "hello"
    it "sends only real text under the limit, once at a time" do
      canSend { draft: "  ", sending: false } `shouldEqual` false
      canSend { draft: "hi", sending: true } `shouldEqual` false
      canSend { draft: "hi", sending: false } `shouldEqual` true
      canSend { draft: fromCharArray (replicate 20001 'a'), sending: false } `shouldEqual` false
    it "grows the composer 1 to 8 rows" do
      composerRows "" `shouldEqual` 1
      composerHeight 40.0 320.0 `shouldEqual` 40.0
      composerHeight 900.0 320.0 `shouldEqual` 320.0
      composerHeight 320.0 320.0 `shouldEqual` 320.0
      composerRows (joinWith "\n" (replicate 20 "x")) `shouldEqual` 8
    it "folds routine acks, puts a time line where ten minutes passed" do
      let rows = [ msg 1 0.0 "a", note 1 1000.0 "Got it (#1)." true, note 2 2000.0 "done" false, msg 2 900000.0 "b" ]
      let is = items 0.0 1000000.0 rows
      length (filter sep is) `shouldEqual` 2
      length is `shouldEqual` 5
    it "gives every bubble its own time, the full date on hover (msg 213)" do
      -- 2026-12-11 10:42 UTC (a Friday); tz 0
      let now = 1796985720000.0
      stamp 0.0 now (now - 3600000.0) `shouldEqual` "9:42 AM"
      stamp 0.0 now (now - 13.0 * 3600000.0) `shouldEqual` "Yesterday 9:42 PM"
      stamp 0.0 now (now - 8.0 * 86400000.0) `shouldEqual` "Dec 3, 10:42 AM"
      stamp 0.0 now (now - 365.0 * 86400000.0) `shouldEqual` "Dec 11 2025, 10:42 AM"
      stamp 300.0 now now `shouldEqual` "5:42 AM" -- five hours west
      let
        times = map
          ( case _ of
              Mine x -> x.at <> " | " <> x.full
              Theirs x -> x.at <> " | " <> x.full
              Separator s -> "-- " <> s <> " --"
              Trace x -> "~ " <> x.text
          )
      times (items 0.0 now [ msg 1 (now - 3600000.0) "a", note 2 (now - 3540000.0) "b" false ])
        `shouldEqual` [ "-- Today 9:42 AM --", "9:42 AM | Fri Dec 11 2026, 9:42 AM", "9:43 AM | Fri Dec 11 2026, 9:43 AM" ]
    it "starts a new time line at midnight even inside ten minutes" do
      let midnight = 1796947200000.0 -- 2026-12-11 00:00 UTC
      let is = items 0.0 (midnight + 3600000.0) [ msg 1 (midnight - 120000.0) "late", msg 2 (midnight + 60000.0) "early" ]
      length (filter sep is) `shouldEqual` 2
    it "counts only new real notes" do
      unseen 1500.0 [ note 1 1000.0 "x" false, note 2 2000.0 "y" true, note 3 3000.0 "z" false ] `shouldEqual` 1
    it "tells the bridge the seen time once per load, then only a newer one (to-do #2424)" do
      seenToSend 0.0 5000.0 `shouldEqual` Just 5000.0
      seenToSend 5000.0 5000.0 `shouldEqual` Nothing
      seenToSend 5000.0 6000.0 `shouldEqual` Just 6000.0
      seenToSend 0.0 0.0 `shouldEqual` Nothing
    it "merges pages once per row, the newest copy winning" do
      let read = Msg { from: Nothing, id: 1, t: 0.0, text: "a", device: Nothing, receivedAt: Just 0.0, deliveredAt: Just 1.0, readAt: Just 2.0, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }
      mergeRows [ msg 1 0.0 "a", note 1 5.0 "n" false ] [ read ] `shouldEqual` [ read, note 1 5.0 "n" false ]
  describe "polling (plan D5)" do
    it "nothing while hidden, nothing before 3 s" do
      nextPolls poll0 { visible = false } 200000.0 `shouldEqual` []
      nextPolls poll0 { lastRound = 199000.0 } 200000.0 `shouldEqual` []
    it "10 s after five failures (#141: 1, 2, 4, 8 s before that: ReconnectSpec)" do
      nextPolls poll0 { failures = 5, lastRound = 195000.0 } 200000.0 `shouldEqual` []
      length (nextPolls poll0 { failures = 5, lastRound = 189000.0, agentsAllAt = 195000.0, changesAt = 195000.0 } 200000.0) `shouldEqual` 4
    it "changes on a hint or every 30 s; the graph only on screen and when to-dos moved" do
      nextPolls poll0 110000.0 `shouldEqual` [ PollAgents, PollTodos, PollStatus, PollThread ]
      nextPolls poll0 { changesHint = Just 2 } 110000.0 `shouldEqual` [ PollAgents, PollTodos, PollStatus, PollThread, PollChanges ]
      nextPolls poll0 140000.0 `shouldEqual` [ PollAgentsAll, PollTodos, PollStatus, PollThread, PollChanges ]
      nextPolls poll0 { graphOn = true } 110000.0 `shouldEqual` [ PollAgents, PollTodos, PollStatus, PollThread, PollGraph ]
      nextPolls poll0 { graphOn = true, graphLast = Just 5 } 110000.0 `shouldEqual` [ PollAgents, PollTodos, PollStatus, PollThread ]
  describe "panes per width (the lanes; the rest is in tests/fixtures/lanes-layout.json)" do
    it "lanes: today's wide row at 1500; grips right of every lane but the last" do
      let v = boardView { layout: Lanes.defaultLayout, cap: 4, width: 1500.0 }
      v.panes `shouldEqual` [ Chat, Agents, Todos, Changes ]
      v.widths `shouldEqual` [ 400.0, 366.0, 366.0, 365.0 ]
      v.grips `shouldEqual` [ LChat, LAgents, LTodos ]
  describe "keys" do
    it "letters never act inside a text box; Esc always does" do
      keyToAction { key: "c", inText: true, mod: false } `shouldEqual` Nothing
      keyToAction { key: "Escape", inText: true, mod: false } `shouldEqual` Just Escape
      keyToAction { key: "c", inText: false, mod: false } `shouldEqual` Just KeyChat
      keyToAction { key: "g", inText: false, mod: false } `shouldEqual` Just GraphKey
      keyToAction { key: "4", inText: false, mod: false } `shouldEqual` Nothing
      keyToAction { key: "r", inText: false, mod: true } `shouldEqual` Nothing
  describe "links and times" do
    it "an MR link is only http(s)" do
      safeUrl (Just "javascript:alert(1)") `shouldEqual` Nothing
      safeUrl (Just "https://git.example/x") `shouldEqual` Just "https://git.example/x"
      safeUrl (Just "/relative") `shouldEqual` Nothing
    it "spans" do
      span 30000.0 `shouldEqual` "under 1m"
      span 3900000.0 `shouldEqual` "1h 05m"
      ago 1000.0 `shouldEqual` "just now"
  describe "the one write" do
    it "posts only {text} to ../v1/terminal" do
      let Tuple _ w = runMock (world [ Tuple "terminal" (Right (fromObject O.empty)) ]) (sendMessage "hello")
      w.calls `shouldEqual` [ "POST ../v1/terminal" ]
      map stringify w.posted `shouldEqual` [ stringify (fromObject (O.fromFoldable [ Tuple "text" (fromString "hello") ])) ]
  where
  sep = case _ of
    Separator _ -> true
    _ -> false
