-- | #2013: Reply on a to-do row and on a chat bubble. The chip over the box, the one write (only kind and id: the bridge
-- | quotes the stored text), the quote a bubble answers, and `q`.
module Test.ReplySpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (sendReply)
import Bridge.Types.Thread (ThreadRow(..), decodeRow)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.ChatHelpers (Item(..), ReplyRows, items, lastNoteReply, quoteWho, replyChip, replyOf)
import Data.Argonaut.Core (fromObject, stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, mapMaybe)
import Data.Either (Either(..), hush)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Keys (KeyAction(..), keyToAction)

todo :: String -> Maybe Todo
todo s = hush (jsonParser s) >>= decodeTodo

row :: String -> Maybe ThreadRow
row s = hush (jsonParser s) >>= decodeRow

rows :: Array Todo -> ReplyRows
rows todos = { todos, agents: [], changes: [], one: "MR" }

note :: Int -> Boolean -> String -> ThreadRow
note id routine text = Note { id, t: 1000.0, from: "terminal", text, routine, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

spec :: Spec Unit
spec = describe "reply (#2013)" do
  it "a to-do's chip names its number and its title while the row is in the list" do
    let ts = catMaybes [ todo """{"id": 3, "title": "Sign in to Xcode"}""" ]
    replyChip (rows ts) { kind: "todo", id: 3, ref: "", snippet: "" } `shouldEqual` Just "Re: to-do #3 Sign in to Xcode"
    replyChip (rows ts) { kind: "todo", id: 9, ref: "", snippet: "" } `shouldEqual` Nothing
    replyChip (rows []) { kind: "msg", id: 4, ref: "", snippet: "is it signed?" } `shouldEqual` Just "Replying to you: is it signed?"
    replyChip (rows []) { kind: "note", id: 5, ref: "", snippet: "Yes." } `shouldEqual` Just "Replying to Claude: Yes."
  it "the send carries only text and replyTo {kind, id}: never a title or snippet" do
    let Tuple _ w = runMock (world [ Tuple "terminal" (Right (fromObject O.empty)) ]) (sendReply "start this" "todo" 3)
    w.calls `shouldEqual` [ "POST ../v1/terminal" ]
    map stringify w.posted `shouldEqual` [ """{"text":"start this","replyTo":{"kind":"todo","id":3}}""" ]
    let Tuple _ w2 = runMock (world [ Tuple "terminal" (Right (fromObject O.empty)) ]) (sendReply "why?" "note" 12)
    map stringify w2.posted `shouldEqual` [ """{"text":"why?","replyTo":{"kind":"note","id":12}}""" ]
  it "Reply under a bubble: his message quotes its row (msg), Claude's note its id (note), on one line" do
    let its = items 0.0 2000.0 (catMaybes [ row """{"kind": "msg", "id": 4, "t": 1000, "text": "first\nsecond"}""", row """{"kind": "note", "id": 5, "t": 1001, "text": "an answer"}""" ])
    mapMaybe replyOf its `shouldEqual` [ { kind: "msg", id: 4, ref: "", snippet: "first second" }, { kind: "note", id: 5, ref: "", snippet: "an answer" } ]
  it "a row's stored quote is decoded and named as Roundhouse names it; an old row has none" do
    let r = row """{"kind": "msg", "id": 6, "t": 1, "text": "go", "replyTo": {"kind": "todo", "id": 3, "snippet": "Sign in to Xcode", "who": "To-do #3"}}"""
    let
      q = case r of
        Just (Msg m) -> m.replyTo
        _ -> Nothing
    q `shouldEqual` Just { kind: "todo", id: 3, snippet: "Sign in to Xcode", work: "", ref: "", who: "To-do #3" }
    map quoteWho q `shouldEqual` Just "To-do #3"
    quoteWho { kind: "msg", id: 1, snippet: "", work: "", ref: "", who: "" } `shouldEqual` "Unknown" -- the bridge serves who on every quote (board.mjs servedQuote)
    ( case row """{"kind": "note", "id": 7, "t": 1, "text": "x"}""" of
        Just (Note n) -> n.replyTo
        _ -> Just { kind: "?", id: 0, snippet: "", work: "", ref: "", who: "" }
    ) `shouldEqual` Nothing
    ( case items 0.0 2.0 (catMaybes [ r ]) of
        [ _, Mine x ] -> x.replyTo
        _ -> Nothing
    ) `shouldEqual` q
  it "q with no to-do under the cursor answers Claude's last note, never a routine ack" do
    lastNoteReply [ note 1 false "real one", note 2 true "Got it (#4)." ] `shouldEqual` Just { kind: "note", id: 1, ref: "", snippet: "real one" }
    lastNoteReply [] `shouldEqual` Nothing
  it "q is the reply key (r stays refresh); not while typing" do
    keyToAction { key: "q", inText: false, mod: false } `shouldEqual` Just ReplyKey
    keyToAction { key: "q", inText: true, mod: false } `shouldEqual` Nothing
    keyToAction { key: "r", inText: false, mod: false } `shouldEqual` Just Refresh
