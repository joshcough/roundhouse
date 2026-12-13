-- | Issue #52: an open to-do whose named change merged or closed, with nothing to close it by itself, is served `ended`
-- | (bridge/todos.mjs); the row shows an orange "MR ended: still needed?" chip whose tap ticks it done.
module Test.TodoEndedSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, endedFlag)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

flag :: String -> Maybe String
flag s = todo s >>= endedFlag <#> _.text

spec :: Spec Unit
spec = describe "to-do whose change ended (issue #52)" do
  it "an open row with ended shows the chip with the change and its state" do
    flag """{"id": 1, "title": "Tell the team about !68", "kind": "for-claude", "ended": {"change": "grp/shop!68", "label": "!68", "state": "closed"}}""" `shouldEqual` Just "MR ended (!68 closed): still needed? · Done"
    (todo """{"id": 2, "title": "b", "ended": {"change": "o/r#9", "state": "merged"}}""" >>= _.ended) `shouldEqual` Just { change: "o/r#9", label: "o/r#9", state: "merged" }
  it "no chip on a row without it (an older bridge), on a done row, or on a bad value" do
    flag """{"id": 3, "title": "c"}""" `shouldEqual` Nothing
    flag """{"id": 4, "title": "d", "done": true, "ended": {"change": "x!1", "state": "merged"}}""" `shouldEqual` Nothing
    flag """{"id": 5, "title": "e", "ended": "x!1"}""" `shouldEqual` Nothing
