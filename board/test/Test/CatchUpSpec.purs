-- | Catch up (docs/plans/2026-12-11-todo-catch-up.md): a done row the bridge serves `unseen` is Catch up's, counted on its
-- | tab, with how it ended; Done holds only seen rows; the graph's done boxes follow the same rule.
module Test.CatchUpSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.TodoGraph (tabGraph)
import Component.TodosHelpers (Tab(..), catchUpWhy, endedChip, nextTab, parseTab, questionStatusClass, readyCount, rowsOf, tabId, tabName, tabOf, tabs, unseenIds)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

rows :: Array Todo
rows = catMaybes
  [ row """{"id": 1, "title": "Open one", "kind": "for-you"}"""
  , row """{"id": 2, "title": "Auto", "kind": "for-you", "done": true, "doneAt": 50, "doneBy": "auto", "doneNote": "closed by change o/r!3 merged", "unseen": true}"""
  , row """{"id": 3, "title": "By Claude", "kind": "for-claude", "done": true, "doneAt": 40, "doneBy": "claude", "unseen": true}"""
  , row """{"id": 4, "title": "Mine", "kind": "for-you", "done": true, "doneAt": 30}"""
  , row """{"id": 5, "title": "Issue", "kind": "for-you", "source": "issue", "ext": "issue:github:o/r#1", "repo": "o/r", "done": true, "doneBy": "source", "unseen": true}"""
  , row """{"id": 6, "title": "Plan line", "kind": "for-you", "source": "plan", "ext": "plan:r:p:1", "repo": "r", "done": true, "doneBy": "source", "unseen": true}"""
  , row """{"id": 7, "title": "Q?", "kind": "for-you", "source": "question", "note": 7, "done": true, "doneBy": "source", "outcome": "timed out", "unseen": true}"""
  , row """{"id": 8, "title": "Stray", "kind": "for-you", "unseen": true}"""
  ]

spec :: Spec Unit
spec = describe "catch up" do
  it "is a tab between Open and Done, saved as catchup" do
    map tabName tabs `shouldEqual` [ "Needs you", "Claude's work", "Later", "Catch up", "Done" ]
    map tabName (parseTab (tabId CatchUp)) `shouldEqual` Just "Catch up"
    tabName (nextTab Open) `shouldEqual` "Catch up"
    tabName (nextTab CatchUp) `shouldEqual` "Done"
  it "holds the unseen done rows (newest first, as served); Done keeps the seen ones; an open row is never unseen" do
    map (tabName <<< tabOf) rows `shouldEqual` [ "Needs you", "Catch up", "Catch up", "Done", "Catch up", "Catch up", "Catch up", "Needs you" ]
    map _.id (rowsOf CatchUp "" rows).ready `shouldEqual` [ 2, 3, 5, 6, 7 ]
    map _.id (rowsOf Done "" rows).ready `shouldEqual` [ 4 ]
    readyCount CatchUp rows `shouldEqual` 5
    readyCount Done rows `shouldEqual` 0
    unseenIds rows `shouldEqual` [ 2, 3, 5, 6, 7 ]
  it "says how each ended; a question keeps its own chip" do
    map endedChip rows `shouldEqual` [ Nothing, Just "Auto-closed", Just "Done by Claude", Just "Done", Just "Issue closed", Just "Plan done", Just "Timed out", Nothing ]
    map questionStatusClass [ "Auto-closed", "Done by Claude", "Issue closed", "Plan done", "Done", "Timed out", "Claude ticked", "Plan ticked", "Ticked" ] `shouldEqual` [ "q-info", "q-info", "q-info", "q-info", "q-ok", "q-miss", "q-info", "q-info", "q-ok" ]
  it "says why a row is worth a look (to-do #150); none on a row with no reason" do
    let
      why s = row ("{\"id\": 9, \"title\": \"W\", \"kind\": \"for-you\", \"done\": true, \"doneBy\": \"claude\", \"unseen\": true" <> s <> "}") >>= catchUpWhy
    map why [ ", \"catchUp\": \"money\"", ", \"catchUp\": \"others\"", ", \"catchUp\": \"against-pref\"", ", \"catchUp\": \"yours\"", ", \"catchUp\": \"failure\"", "" ]
      `shouldEqual` [ Just "Money", Just "Sent to others", Just "Against your preference", Just "Your to-do", Just "Failed", Nothing ]
  it "the graph's done boxes follow: unseen under Catch up, seen under Done" do
    let
      n id unseen = { id, type: "todo", todo: Just 1, kind: Just "for-you", title: Just id, status: Just "done", order: Nothing, agent: Nothing, change: Nothing, label: Nothing, problem: Nothing, unseen }
      g = { last: 1, days: 7, nodes: [ n "t1" true, n "t2" false ], edges: [] }
    map _.id (tabGraph CatchUp g).graph.nodes `shouldEqual` [ "t1" ]
    map _.id (tabGraph Done g).graph.nodes `shouldEqual` [ "t2" ]
