-- | A started to-do (claude-skills docs/plans/2026-12-12-instructions-to-code.md, item 1): the row's worker as served
-- | (bridge/todos.mjs `work` and `stage`), and the chip's words: in progress, waiting for merge, needs your answer, or
-- | why it is open again.
module Test.TodoWorkSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, workChip)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

chip :: String -> Maybe { text :: String, problem :: Boolean, agent :: String }
chip s = todo s >>= workChip 0.0

spec :: Spec Unit
spec = describe "to-do worker (started rows)" do
  it "a started row says In progress with its worker; an older bridge's row (no work) has no chip" do
    chip """{"id": 1, "title": "a", "kind": "for-claude", "stage": "started", "work": {"agent": "ag1", "label": "Build it"}}""" `shouldEqual` Just { text: "In progress · Build it", problem: false, agent: "ag1" }
    chip """{"id": 2, "title": "b", "kind": "for-claude"}""" `shouldEqual` Nothing
  it "waiting for merge, needs your answer (orange), and back to open when the worker did not finish (orange)" do
    map _.text (chip """{"id": 3, "title": "c", "stage": "started", "work": {"agent": "a", "label": "W", "st": "merge"}}""") `shouldEqual` Just "In progress · W · waiting for merge"
    chip """{"id": 4, "title": "d", "stage": "started", "work": {"agent": "a", "label": "W", "st": "decision"}}""" `shouldEqual` Just { text: "In progress · W · needs your answer", problem: true, agent: "a" }
    chip """{"id": 5, "title": "e", "work": {"agent": "a", "label": "W", "st": "failed"}}""" `shouldEqual` Just { text: "Worker failed · W", problem: true, agent: "a" }
  it "its worker quiet 20 min (to-dos #405, #1067): 'Quiet for <how long> · last: <last thing> · <worker>', not orange, still started" do
    let t = todo """{"id": 7, "title": "g", "kind": "for-claude", "stage": "started", "work": {"agent": "a", "label": "W", "st": "stuck", "stuck": {"what": "Wait for main CI run", "since": 0}}}"""
    (t >>= workChip (190.0 * 60000.0)) `shouldEqual` Just { text: "Quiet for 3h 10m · last: Wait for main CI run · W", problem: false, agent: "a" }
    map _.started t `shouldEqual` Just true
  it "a done row shows no worker chip" do
    chip """{"id": 6, "title": "f", "done": true, "stage": "started", "work": {"agent": "a", "label": "W"}}""" `shouldEqual` Nothing
