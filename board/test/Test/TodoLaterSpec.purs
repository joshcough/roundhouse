-- | Later (story #253): any for-you or for-claude row can be parked in Later and brought back. Parked, it sits on the
-- | Later tab with its owner's tag ("For you" / "For Claude", the bridge's words); a closed parked row has "Bring back"
-- | in its bar, and the opened row has "Move to Later" or "Bring back to <column>". The closed row stays compact.
module Test.TodoLaterSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (laterTodo)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Refs (noRefs)
import Component.RowActions (todoBar)
import Component.TodosHelpers (Tab(..), noFilter, ownerOf, tabOf)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Core (fromObject, stringify)
import Data.Array (elem, elemIndex, filter, length)
import Data.Either (Either(..))
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

parked :: Maybe Todo
parked = todo """{"id": 40, "title": "EU trader status", "kind": "for-you", "detail": "d", "tab": "open", "turn": "later", "later": {"for": "you", "tag": "For you"}, "actions": ["done", "delete", "back"]}"""

parkedClaude :: Maybe Todo
parkedClaude = todo """{"id": 41, "title": "Tidy the logs", "kind": "for-claude", "detail": "d", "tab": "open", "turn": "later", "later": {"for": "claude", "tag": "For Claude"}, "actions": ["done", "delete", "foryou", "back"]}"""

mine :: Maybe Todo
mine = todo """{"id": 42, "title": "Sign in", "kind": "for-you", "detail": "d", "tab": "forYou", "turn": "you", "actions": ["done", "delete", "later"]}"""

facts :: Tab -> Maybe Todo -> Array Int -> Array String
facts tab t open = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos: fromMaybe [] (pure <$> t), tab, folded: false, filter: "", now: 1000.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held: [], groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

extras :: Todo -> Array String
extras t = map (\e -> e.key <> ":" <> e.label) (todoBar t).extras

spec :: Spec Unit
spec = describe "to-do Later and Bring back (story #253)" do
  it "a parked row is on Later and keeps its owner as a tag" do
    map (\t -> tabOf t == Open) parked `shouldEqual` Just true
    (parked >>= ownerOf) `shouldEqual` Just { key: "you", text: "For you" }
    (parkedClaude >>= ownerOf) `shouldEqual` Just { key: "claude", text: "For Claude" }
    (mine >>= ownerOf) `shouldEqual` Just { key: "you", text: "You" }
  it "a parked row's bar has Bring back; a row in its own column has none (Later is in the opened row)" do
    map extras parked `shouldEqual` Just [ "back:Bring back" ]
    map extras mine `shouldEqual` Just []
  it "closed, a parked row is still its compact head: the tag, no detail" do
    let f = facts Open parked []
    elem "testid=ai.todos.owner.40" f `shouldEqual` true
    elem "text=For you" f `shouldEqual` true
    elem "testid=ai.todos.info.40" f `shouldEqual` false
  it "closed, Bring back is inside the row and not in its floating bar; opened, only the detail has it (to-do #2133)" do
    let f = facts Open parked []
    length (filter (_ == "text=Bring back") f) `shouldEqual` 1
    (elemIndex "testid=ai.todos.back.40" f < elemIndex "testid=ai.todos.actions.40" f) `shouldEqual` true
    elem "testid=ai.todos.back.40" (facts Open parked [ 40 ]) `shouldEqual` false
    elem "testid=ai.todos.back.42" (facts ForYou mine []) `shouldEqual` false
  it "opened: Move to Later on a row in its column, Bring back to its owner's column on a parked one" do
    let m = facts ForYou mine [ 42 ]
    elem "testid=ai.todos.info.later.42" m `shouldEqual` true
    elem "text=Move to Later" m `shouldEqual` true
    elem "text=Bring back to Needs you" (facts Open parked [ 40 ]) `shouldEqual` true
    elem "text=Bring back to Claude's work" (facts Open parkedClaude [ 41 ]) `shouldEqual` true
    elem "testid=ai.todos.info.later.40" (facts Open parked [ 40 ]) `shouldEqual` false
  it "Later and Bring back post exactly {action: later} and {action: back}" do
    let Tuple _ w = runMock (world [ Tuple "action" (Right (fromObject O.empty)) ]) (laterTodo 40 true *> laterTodo 40 false)
    w.calls `shouldEqual` [ "POST ../v1/todos/40/action", "POST ../v1/todos/40/action" ]
    map stringify w.posted `shouldEqual` [ """{"action":"later"}""", """{"action":"back"}""" ]
