-- | To-do #1999 (chat #1946, his iPhone over the relay): a question Claude asked with --ask is a note plus a [question]
-- | row. The note in Chat drew only its raw "QUESTION: … Options: … [default: …; expires: …]" line: nothing to tap, and
-- | when it expired nothing changed. Now the note carries a card per question row: its options as buttons while open,
-- | and once it is answered, expired or closed, how it ended instead of the buttons.
module Test.NoteQuestionsSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.NoteQuestions (QLook(..), noteQuestions, questionsByNote, withoutQuestionLines)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple.Nested ((/\))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

-- 2026-12-21 15:20 UTC; tz 0
now :: Number
now = 1797866400000.0

rows :: Array Todo
rows = catMaybes
  [ row """{"id": 30, "title": "Which colour for the header? Options: Blue (recommended) | Gold", "kind": "for-you", "source": "question", "note": 5, "created": 1797866000000, "expiresAt": 1797868200000, "default": "Blue", "options": ["Blue", "Gold"], "recommended": "Blue"}"""
  , row """{"id": 31, "title": "Ship the fix tonight? Options: Yes (recommended) | No", "kind": "for-you", "source": "question", "note": 6, "created": 1797866000000, "expiresAt": 1797866300000, "default": "Yes", "options": ["Yes", "No"], "recommended": "Yes"}"""
  , row """{"id": 32, "title": "Ship the fix tonight? Options: Yes | No", "kind": "for-you", "source": "question", "note": 7, "created": 1797866000000, "done": true, "outcome": "timed out", "doneNote": "Claude went with: Yes", "options": ["Yes", "No"]}"""
  , row """{"id": 33, "title": "Which colour?", "kind": "for-you", "source": "question", "note": 8, "created": 1797866000000, "done": true, "outcome": "answered", "doneNote": "Answered: Gold", "options": ["Blue", "Gold"]}"""
  , row """{"id": 34, "title": "Which branch?", "kind": "for-you", "source": "question", "ask": "card-aaaaaa", "note": 9, "options": ["main", "release"]}"""
  , row """{"id": 35, "title": "Sign in", "kind": "for-you", "note": 5}"""
  ]

idle :: { now :: Number, tz :: Number, picking :: Array Int, queued :: Array { id :: Int, option :: String }, sent :: Array { id :: Int, option :: String }, errors :: Array { id :: Int, text :: String } }
idle = { now, tz: 0.0, picking: [], queued: [], sent: [], errors: [] }

spec :: Spec Unit
spec = describe "a question in a note (#1999)" do
  it "an open question: its words, its options as buttons (Claude's pick marked), when it expires and what Claude goes with" do
    noteQuestions idle (M.lookup 5 (questionsByNote rows))
      `shouldEqual`
        [ { id: 30, question: "Which colour for the header?", options: [ { value: "Blue", label: "Blue", recommended: true }, { value: "Gold", label: "Gold", recommended: false } ], look: Open "Expires 3:50 PM · if you don't answer, Claude goes with Blue", error: Nothing } ]
  it "only the note's own [question] rows: not a card's row (its card answers it), not another kind of row" do
    M.keys (questionsByNote rows) `shouldEqual` (M.keys (M.fromFoldable [ 5 /\ 0, 6 /\ 0, 7 /\ 0, 8 /\ 0 ]))
  it "past its expiry it settles at once, before the bridge's row closes: no buttons, what Claude goes with" do
    map _.look (noteQuestions idle (M.lookup 6 (questionsByNote rows))) `shouldEqual` [ Settled { word: "Expired", line: "Claude goes with Yes", cls: "q-miss" } ]
  it "a closed row says how it ended, in the bridge's words" do
    map _.look (noteQuestions idle (M.lookup 7 (questionsByNote rows))) `shouldEqual` [ Settled { word: "Expired", line: "Claude went with: Yes", cls: "q-miss" } ]
    map _.look (noteQuestions idle (M.lookup 8 (questionsByNote rows))) `shouldEqual` [ Settled { word: "Answered", line: "You said: Gold", cls: "q-ok" } ]
  it "his tap: Sending while it is on its way, Sent until the row closes; a refusal shows on the card with the buttons back" do
    map _.look (noteQuestions idle { picking = [ 30 ], sent = [ { id: 30, option: "Gold" } ] } (M.lookup 5 (questionsByNote rows))) `shouldEqual` [ Sending ]
    map _.look (noteQuestions idle { sent = [ { id: 30, option: "Gold" } ] } (M.lookup 5 (questionsByNote rows))) `shouldEqual` [ Sent "Gold" ]
    map _.error (noteQuestions idle { errors = [ { id: 30, text: "the bridge is not answering" } ] } (M.lookup 5 (questionsByNote rows))) `shouldEqual` [ Just "the bridge is not answering" ]
  it "no rows (the To do list not read yet): nothing, so the note is drawn as before" do
    noteQuestions idle Nothing `shouldEqual` []
  it "the QUESTION lines leave the note's words when its cards are drawn; the rest stays" do
    withoutQuestionLines "Two ways to go.\nQUESTION: Ship it? Options: Yes (recommended) | No [default: Yes; expires: 1h]\nSay if unsure." `shouldEqual` "Two ways to go.\nSay if unsure."
    withoutQuestionLines "QUESTION: Ship it? Options: Yes | No" `shouldEqual` ""
