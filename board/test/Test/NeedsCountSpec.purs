-- | To-do #2149: a To do tab's number is the number of rows that tab lists. The bridge's counts (the app icon's badge)
-- | leave out questions, issues, plans, CI and blocked rows, so "Needs you 7" stood over 11 rows and stayed 7 when a
-- | question was answered.
module Test.NeedsCountSpec where

import Prelude

import Bridge.Types.Todo (Todo)
import Component.TodosHelpers (Src(..), Tab(..))
import Component.TodosPanel as TodosPanel
import Data.Array (filter, length, mapMaybe)
import Data.Foldable (for_)
import Data.Int (fromString)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), stripPrefix)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoGroupsSpec (props)
import Test.TodoIdleSpec (rows)
import Test.TodoPicturesSpec (htmlFacts)

mine :: Array Todo
mine = rows
  [ """{"id": 1, "title": "Sign in", "kind": "for-you", "tab": "forYou"}"""
  , """{"id": 2, "title": "Which icon?", "kind": "for-you", "source": "question", "ext": "question:note:4:0", "options": ["a", "b"], "tab": "forYou"}"""
  , """{"id": 3, "title": "Ship it tonight?", "kind": "for-you", "source": "question", "ext": "question:note:4:1", "tab": "forYou"}"""
  , """{"id": 4, "title": "An issue", "kind": "for-you", "source": "issue", "ext": "issue:o/r#4", "tab": "forYou"}"""
  , """{"id": 5, "title": "A plan step", "kind": "for-you", "source": "plan", "ext": "plan:x", "tab": "forYou"}"""
  , """{"id": 6, "title": "CI is red", "kind": "for-you", "source": "ci", "ext": "ci:o/r", "tab": "forYou"}"""
  , """{"id": 7, "title": "dana: per user?", "kind": "for-you", "source": "review", "ext": "review:o/r#7", "tab": "forYou"}"""
  , """{"id": 8, "title": "Test the build", "kind": "for-you", "tab": "forYou", "blocked": true}"""
  , """{"id": 9, "title": "Build it", "kind": "for-claude", "tab": "forClaude"}"""
  , """{"id": 10, "title": "Upload it", "kind": "for-claude", "tab": "forClaude", "blocked": true}"""
  , """{"id": 11, "title": "Parked", "kind": "for-you", "tab": "open"}"""
  , """{"id": 12, "title": "Closed by itself", "kind": "for-claude", "done": true, "unseen": true, "tab": "catchUp"}"""
  ]

-- | How many rows the panel draws (the Blocked group open).
drawn :: TodosPanel.Props -> Int
drawn p = length (mapMaybe (\f -> stripPrefix (Pattern "testid=ai.todos.row.") f >>= fromString) (htmlFacts (TodosPanel.render p)))

on :: Tab -> Array Todo -> TodosPanel.Props
on tab ts = props tab ts [] []

spec :: Spec Unit
spec = describe "to-do #2149: a tab's number is the rows it lists" do
  it "every tab: questions, issues, plans, CI, reviews and blocked rows are counted, as they are listed" do
    for_ [ ForYou, ForClaude, Open, CatchUp ] \tab -> do
      let p = on tab mine
      { tab: TodosPanel.tabCount p tab, rows: drawn p } `shouldEqual` { tab: drawn p, rows: drawn p }
    TodosPanel.tabCount (on ForYou mine) ForYou `shouldEqual` 8
  it "answering two questions takes two off the number" do
    TodosPanel.tabCount (on ForYou (filter (\t -> t.id /= 2 && t.id /= 3) mine)) ForYou `shouldEqual` 6
  it "a From chip or typed words narrow the list and the number alike" do
    let
      asked = (on ForYou mine) { src = { from: Questions, change: Nothing } }
      typed = (on ForYou mine) { filter = "build" }
    for_ [ asked, typed ] \p -> TodosPanel.tabCount p ForYou `shouldEqual` drawn p
    [ drawn asked, drawn typed ] `shouldEqual` [ 2, 1 ]
  it "a folded Blocked group's rows are still counted (its heading says how many)" do
    TodosPanel.tabCount ((on ForYou mine) { folded = true }) ForYou `shouldEqual` 8
