-- | Dismiss (to-do #255): a source's row (issue, plan, ci) is never ticked by hand, but he may hide it until its source
-- | reports something new. The row's bar has "Dismiss" exactly when the bridge serves the action; a dismissed row sits on
-- | Done with an un-tick (the bridge's undo brings it back) and a "Dismissed" chip; the write is {action: dismiss}.
module Test.TodoDismissSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (dismissTodo)
import Bridge.Types.Todo (Todo, canTick, decodeTodo, handActions)
import Component.RowActions (todoBar)
import Component.TodosHelpers (Tab(..), statusChip, tabOf)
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

extras :: Todo -> Array String
extras t = map (\e -> e.key <> ":" <> e.label) (todoBar t).extras

spec :: Spec Unit
spec = describe "to-do dismiss (a source's row)" do
  it "an open source row the bridge serves dismiss on gets a Dismiss button and no tick box" do
    let ci = todo """{"id": 86, "title": "GitHub Actions minutes are used up", "kind": "for-you", "source": "ci", "ext": "ci:github:billing", "repo": "o/r", "actions": ["delete", "dismiss"], "tab": "forYou"}"""
    map extras ci `shouldEqual` Just [ "dismiss:Dismiss" ]
    map canTick ci `shouldEqual` Just false
  it "no Dismiss on a quick row or a done one; an open source row has it (the board's own rule, views/todos.mjs)" do
    map extras (todo """{"id": 1, "title": "Sign in", "actions": ["done", "delete"]}""") `shouldEqual` Just []
    map extras (todo """{"id": 3, "title": "Fix login", "source": "issue", "ext": "issue:github:o/r#12", "repo": "o/r"}""") `shouldEqual` Just [ "dismiss:Dismiss" ]
    map extras (todo """{"id": 86, "title": "x", "source": "ci", "repo": "o/r", "done": true, "actions": ["undo", "delete"], "tab": "done"}""") `shouldEqual` Just []
  it "a dismissed row is on Done (out of the open lists), with an un-tick (Undo) and its Dismissed chip" do
    let d = todo """{"id": 86, "title": "x", "kind": "for-you", "source": "ci", "repo": "o/r", "done": true, "doneBy": "dismissed", "dismissedAt": 5, "dismissedBy": "user", "actions": ["undo", "delete"], "tab": "done", "status": {"text": "Dismissed", "tone": "ok"}}"""
    map (\t -> tabOf t == Done) d `shouldEqual` Just true
    map canTick d `shouldEqual` Just true
    map handActions d `shouldEqual` Just [ "undo", "delete" ]
    (d >>= statusChip false) `shouldEqual` Just { text: "Dismissed", tone: "ok" }
  it "Dismiss posts exactly {action: dismiss} to the row's action path" do
    let Tuple _ w = runMock (world [ Tuple "action" (Right (fromObject O.empty)) ]) (dismissTodo 86)
    w.calls `shouldEqual` [ "POST ../v1/todos/86/action" ]
    map stringify w.posted `shouldEqual` [ """{"action":"dismiss"}""" ]
