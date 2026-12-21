-- | To-do #2167: the To do chips' time words (a start time, a recurring row's chip, a finished run) are made by the
-- | board, at draw time, in the device's time zone (views/todos.mjs by FFI); the served words (the Mac's zone) are not
-- | drawn. tests/todo-chip-times.test.mjs proves the words in two zones; this proves the board draws its own.
module Test.TodoTimesSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, repeatWords, runWords, startWords)
import Component.TodosHelpers (chipsOf, runOfText)
import Data.Argonaut.Parser (jsonParser)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual, shouldNotEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

now :: Number
now = 1800000000000.0

spec :: Spec Unit
spec = describe "the To do chips' times in the device's zone (#2167)" do
  it "a start time's chip: the board's own words from the time, not the served (Mac's) words" do
    let t = row """{"id": 3, "title": "T", "kind": "for-you", "notBefore": 1800100000000, "waits": [{"notBefore": 1800100000000, "label": "from MAC TIME"}], "chips": [{"kind": "time", "id": "1800100000000", "role": "from", "text": "from MAC TIME", "tone": "plain"}]}"""
    (t <#> \x -> map _.label (chipsOf now x)) `shouldEqual` Just [ startWords 1800100000000.0 false false now ]
    (t <#> \x -> map _.label (chipsOf now x)) `shouldNotEqual` Just [ "from MAC TIME" ]
    (t <#> \x -> map _.role (chipsOf now x)) `shouldEqual` Just [ "" ]
  it "a recurring row's chip: its schedule as served, the next time in the device's zone" do
    let t = row """{"id": 4, "title": "R", "kind": "for-you", "notBefore": 1800100000000, "repeat": {"text": "daily 07:00", "next": 1800100000000, "runs": 2}, "chips": [{"kind": "repeat", "id": "4", "role": "repeats", "text": "daily 07:00 · next MAC TIME", "tone": "plain"}]}"""
    (t <#> \x -> map _.label (chipsOf now x)) `shouldEqual` Just [ repeatWords "daily 07:00" 1800100000000.0 0.0 false now ]
    (t <#> \x -> map _.role (chipsOf now x)) `shouldEqual` Just [ "repeats" ]
    repeatWords "daily 07:00" 0.0 0.0 true now `shouldEqual` "daily 07:00 · paused"
    repeatWords "daily 07:00" 0.0 0.0 false now `shouldEqual` "daily 07:00 · due now"
  it "a finished run: Run n at when it was ticked (doneAt, else created), in the device's zone" do
    let t = row """{"id": 9, "title": "R", "kind": "for-you", "done": true, "doneAt": 1800000300000, "created": 1700000000000, "runOf": {"todo": 4, "n": 3, "text": "Run 3 · MAC TIME"}}"""
    (runOfText now <$> t) `shouldEqual` Just (runWords 3 1800000300000.0 now)
    let u = row """{"id": 10, "title": "R", "kind": "for-you", "done": true, "created": 1800000300000, "runOf": {"todo": 4, "n": 1, "text": "Run 1 · MAC TIME"}}"""
    (runOfText now <$> u) `shouldEqual` Just (runWords 1 1800000300000.0 now)
  it "the other chips keep the bridge's words" do
    let t = row """{"id": 5, "title": "W", "kind": "for-you", "waits": [{"todo": 3, "title": "T"}], "chips": [{"kind": "todo", "id": "3", "role": "waits", "text": "#3 T", "tone": "plain"}]}"""
    (t <#> \x -> map _.label (chipsOf now x)) `shouldEqual` Just [ "#3 T" ]
