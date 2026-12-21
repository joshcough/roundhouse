-- | To-dos #2138 and #2139: the To do lane on a phone. Its From chips sit behind one Filters button that names what is on,
-- | and a row's Reply says its word ("Reply", "Answer", "Ask Claude"). Where each is drawn is CSS (tests/board-touch.test.mjs);
-- | the page itself is measured by node board/tools/shots.mjs <port> --reply <out dir>.
module Test.TodoPhoneSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.TodosHelpers (Src(..), SrcFilter, Tab(..), noFilter, srcSummary)
import Component.TodosPanel as TodosPanel
import Data.Array (elem, elemIndex, filter, length, mapMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoGroupsSpec (props)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

rows :: Array Todo
rows = mapMaybe (\s -> parse s >>= decodeTodo)
  [ """{"id": 1, "title": "Plain one", "kind": "for-you", "tab": "forYou", "actions": ["done"]}"""
  , """{"id": 2, "title": "Which icon?", "kind": "for-you", "tab": "forYou", "source": "question", "options": ["a", "b"], "actions": ["done"]}"""
  , """{"id": 3, "title": "dana: per user?", "kind": "for-you", "tab": "forYou", "source": "review", "actions": ["done"]}"""
  ]

facts :: Boolean -> SrcFilter -> Array String
facts open src = htmlFacts (TodosPanel.renderWithFilters open ((props ForYou rows [] []) { src = src }))

spec :: Spec Unit
spec = describe "the To do lane on a phone (to-dos #2138, #2139)" do
  it "the Filters button names the filter that is on: All, a source, or one change's comments" do
    srcSummary noFilter `shouldEqual` "All"
    srcSummary (noFilter { from = Questions }) `shouldEqual` "Questions"
    srcSummary { from: Reviews, change: pure "shop-api!41" } `shouldEqual` "only shop-api!41"
  it "it is drawn once, after the tabs, shut or open, and the chips are always in the page (the CSS folds them)" do
    let shut = facts false (noFilter { from = Questions })
    length (filter (_ == "testid=ai.todos.filters.toggle") shut) `shouldEqual` 1
    (elemIndex "testid=ai.todos.tab.done" shut < elemIndex "testid=ai.todos.filters.toggle" shut) `shouldEqual` true
    elem "text=Questions" shut `shouldEqual` true
    elem "testid=ai.todos.from.question" shut `shouldEqual` true
    elem "text=▾" shut `shouldEqual` true
    elem "text=▴" (facts true noFilter) `shouldEqual` true
  it "the tabs over the lane's graph have no Filters button (the graph has no From chips)" do
    elem "testid=ai.todos.filters.toggle" (htmlFacts (TodosPanel.strip (props ForYou rows [] []))) `shouldEqual` false
  it "a row's Reply carries its word beside the mouse's ↩: Reply, Answer on a question, Ask Claude on a review comment" do
    let f = facts false noFilter
    map (\w -> length (filter (_ == "text=" <> w) f)) [ "↩", "Reply", "Answer", "Ask Claude" ] `shouldEqual` [ 3, 1, 1, 1 ]
