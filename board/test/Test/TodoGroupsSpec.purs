-- | To-do groups (story #358): rows of one hand-made group (any size) or one story (2+ rows on the tab) sit together under
-- | a header at the top of For you, For Claude and Later; the header folds to one line with its count; its button moves
-- | every row it can to Later or brings them back; the opened row's Group field puts a row in a group or takes it out.
module Test.TodoGroupsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (groupTodo, laterTodos)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), groupNames, groupsOf, noFilter)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Core (fromObject, stringify)
import Data.Array (elem, mapMaybe)
import Data.Either (Either(..))
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

-- two rows on one story, two in a hand-made group (one of them also on a story: the group wins), one story row alone, one plain row
rows :: Array Todo
rows = mapMaybe todo
  [ """{"id": 1, "title": "Plain one", "kind": "for-you", "detail": "d", "tab": "forYou", "actions": ["done", "delete", "later"]}"""
  , """{"id": 2, "title": "Story A first", "kind": "for-you", "detail": "d", "tab": "forYou", "story": "o/r#5", "actions": ["done", "delete", "later"]}"""
  , """{"id": 3, "title": "Release notes", "kind": "for-you", "detail": "d", "tab": "forYou", "group": "Release prep", "story": "o/r#5", "actions": ["done", "delete", "later"]}"""
  , """{"id": 4, "title": "Story A second", "kind": "for-you", "detail": "d", "tab": "forYou", "story": "o/r#5", "actions": ["done", "delete", "later"]}"""
  , """{"id": 5, "title": "Tag the build", "kind": "for-you", "detail": "d", "tab": "forYou", "group": "release  prep", "actions": ["done", "delete"]}"""
  , """{"id": 6, "title": "Lone story row", "kind": "for-you", "detail": "d", "tab": "forYou", "story": "o/r#9", "actions": ["done", "delete", "later"]}"""
  ]

parked :: Array Todo
parked = mapMaybe todo
  [ """{"id": 40, "title": "EU trader status", "kind": "for-you", "detail": "d", "tab": "open", "turn": "later", "group": "Taxes", "later": {"for": "you", "tag": "For you"}, "actions": ["done", "delete", "back"]}"""
  , """{"id": 41, "title": "Tidy the logs", "kind": "for-claude", "detail": "d", "tab": "open", "turn": "later", "group": "Taxes", "later": {"for": "claude", "tag": "For Claude"}, "actions": ["done", "delete", "foryou", "back"]}"""
  ]

props :: Tab -> Array Todo -> Array String -> Array Int -> TodosPanel.Props
props tab todos groupFolds open =
  { refs: noRefs, todos, tab, folded: false, filter: "", now: 1000.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, counts: Nothing, scope: Nothing, images: M.empty, zoomed: [], stories: M.singleton "todo:2" { ref: "o/r#5", title: "Story A" }, groupFolds, dropAsk: Nothing }

facts :: Tab -> Array Todo -> Array String -> Array Int -> Array String
facts tab todos f open = htmlFacts (TodosPanel.render (props tab todos f open))

spec :: Spec Unit
spec = describe "to-do groups (story #358)" do
  it "AC1: a story's rows make a group (2+), a hand-made group any size, the group's name wins, case-blind; the rest stay ungrouped" do
    let g = groupsOf ForYou rows
    map (\x -> { key: x.key, ids: map _.id x.rows }) g.groups `shouldEqual` [ { key: "s:o/r#5", ids: [ 2, 4 ] }, { key: "g:release prep", ids: [ 3, 5 ] } ]
    map _.id g.rest `shouldEqual` [ 1, 6 ]
    map _.name g.groups `shouldEqual` [ "o/r#5", "Release prep" ]
    groupNames rows `shouldEqual` [ "Release prep" ]
  it "Catch up and Done never group" do
    map _.key (groupsOf Done rows).groups `shouldEqual` []
    map _.key (groupsOf CatchUp rows).groups `shouldEqual` []
  it "AC1: the panel draws each group's header (kind, name with the story's title, count) before the ungrouped rows" do
    let f = facts ForYou rows [] []
    elem "testid=ai.todos.group.0" f `shouldEqual` true
    elem "text=Story" f `shouldEqual` true
    elem "text=r#5 · Story A" f `shouldEqual` true
    elem "text=Group" f `shouldEqual` true
    elem "text=Release prep" f `shouldEqual` true
    elem "text=Not in a group 2" f `shouldEqual` true
    TodosPanel.rowIds (props ForYou rows [] []) `shouldEqual` [ "todo:2", "todo:4", "todo:3", "todo:5", "todo:1", "todo:6" ]
  it "AC2: a folded group is its header only, still with its count; the cursor skips its rows" do
    let f = facts ForYou rows [ "g:release prep" ] []
    elem "testid=ai.todos.row.3" f `shouldEqual` false
    elem "testid=ai.todos.row.5" f `shouldEqual` false
    elem "testid=ai.todos.group.1.count" f `shouldEqual` true
    elem "aria-expanded=false" f `shouldEqual` true
    TodosPanel.rowIds (props ForYou rows [ "g:release prep" ] []) `shouldEqual` [ "todo:2", "todo:4", "todo:1", "todo:6" ]
  it "AC3: the button counts the rows that can move ('Move all 2' / 'Move 1' when one cannot); on Later it brings them all back" do
    let f = facts ForYou rows [] []
    elem "text=Move all 2 to Later" f `shouldEqual` true
    elem "text=Move it to Later" f `shouldEqual` true
    elem "text=Bring all 2 back" (facts Open parked [] []) `shouldEqual` true
  it "the opened row's Group field: Put in group on a row without one, Move to group and Take out on one with one" do
    let f = facts ForYou rows [] [ 1, 3 ]
    elem "testid=ai.todos.group.input.1" f `shouldEqual` true
    elem "text=Put in group" f `shouldEqual` true
    elem "testid=ai.todos.group.clear.1" f `shouldEqual` false
    elem "testid=ai.todos.group.clear.3" f `shouldEqual` true
    elem "text=Move to group" f `shouldEqual` true
  it "posts exactly {ids, later} for a group and {action: group, group} for one row" do
    let Tuple _ w = runMock (world [ Tuple "later" (Right (fromObject O.empty)), Tuple "action" (Right (fromObject O.empty)) ]) (laterTodos [ 3, 5 ] true *> laterTodos [ 40 ] false *> groupTodo 7 "Taxes" *> groupTodo 7 "")
    w.calls `shouldEqual` [ "POST ../v1/todos/later", "POST ../v1/todos/later", "POST ../v1/todos/7/action", "POST ../v1/todos/7/action" ]
    map stringify w.posted `shouldEqual` [ """{"ids":[3,5],"later":true}""", """{"ids":[40],"later":false}""", """{"action":"group","group":"Taxes"}""", """{"action":"group","group":""}""" ]
  it "while he searches the matches are a plain list: no group header, nothing hidden in a folded group" do
    let f = htmlFacts (TodosPanel.render ((props ForYou rows [ "g:release prep" ] []) { filter = "release" }))
    elem "testid=ai.todos.group.0" f `shouldEqual` false
    elem "testid=ai.todos.row.3" f `shouldEqual` true
  it "the filter finds a group's rows by the group's name" do
    let f = htmlFacts (TodosPanel.render ((props ForYou rows [] []) { filter = "prep" }))
    elem "testid=ai.todos.row.5" f `shouldEqual` true
    elem "testid=ai.todos.row.1" f `shouldEqual` false
