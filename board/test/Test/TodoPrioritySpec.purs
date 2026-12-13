-- | To-do priority (msg 183): the row's level as served (absent or unknown: normal), whether he set it, the chip's
-- | next level, and the one write the chip sends.
module Test.TodoPrioritySpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (priorityTodo)
import Bridge.Types.Todo (Todo, decodeTodo, nextPriority)
import Component.RowActions (priorityWord)
import Data.Argonaut.Core (fromObject, stringify)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

spec :: Spec Unit
spec = describe "to-do priority" do
  it "decodes the level and his mark; an older bridge's row (no field) and an unknown word read as normal" do
    map (\t -> Tuple t.priority t.prioMine) (todo """{"id": 1, "title": "a", "priority": "high", "prioBy": "josh"}""") `shouldEqual` Just (Tuple "high" true)
    map (\t -> Tuple t.priority t.prioMine) (todo """{"id": 5, "title": "a", "priority": "high", "prioBy": "user"}""") `shouldEqual` Just (Tuple "high" true)
    map (\t -> Tuple t.priority t.prioMine) (todo """{"id": 2, "title": "b", "priority": "low"}""") `shouldEqual` Just (Tuple "low" false)
    map _.priority (todo """{"id": 3, "title": "c"}""") `shouldEqual` Just "normal"
    map _.priority (todo """{"id": 4, "title": "d", "priority": "urgent"}""") `shouldEqual` Just "normal"
  it "one click moves normal → high → low → normal; and the words" do
    map nextPriority [ "normal", "high", "low" ] `shouldEqual` [ "high", "low", "normal" ]
    map priorityWord [ "high", "normal", "low" ] `shouldEqual` [ "High", "Normal", "Low" ]
  it "the chip posts exactly {action: priority, priority} to the row's action path" do
    let Tuple _ w = runMock (world [ Tuple "action" (Right (fromObject O.empty)) ]) (priorityTodo 7 "high")
    w.calls `shouldEqual` [ "POST ../v1/todos/7/action" ]
    map stringify w.posted `shouldEqual` [ """{"action":"priority","priority":"high"}""" ]
