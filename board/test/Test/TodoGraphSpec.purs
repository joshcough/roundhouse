-- | #2032: the To do lane's graph follows the lane's tab (linked rows of other tabs kept and dimmed), and the lone rows
-- | group by kind in the order For you, For Claude, Open.
module Test.TodoGraphSpec where

import Prelude

import Bridge.Types.Graph (Node)
import Component.TodoGraph (groupOf, tabGraph)
import Component.TodosHelpers (Tab(..))
import Data.Array (concat)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Graph.Layout as L
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

n :: String -> Int -> String -> String -> Node
n id t kind status = { id, type: "todo", todo: Just t, kind: Just kind, title: Just id, status: Just status, order: Nothing, agent: Nothing, change: Nothing, label: Nothing, problem: Nothing, unseen: false }

e :: String -> String -> { from :: String, to :: String, done :: Boolean, problem :: Boolean }
e from to = { from, to, done: false, problem: false }

spec :: Spec Unit
spec = describe "To do graph: tab filter and lone grouping (#2032)" do
  let
    ag = { id: "a1", type: "agent", todo: Nothing, kind: Nothing, title: Nothing, status: Just "working", order: Nothing, agent: Just "a1", change: Nothing, label: Just "a1", problem: Nothing, unseen: false }
    g =
      { last: 0
      , days: 7
      , nodes: [ n "t1" 1 "for-you" "ready", n "t2" 2 "for-claude" "blocked", n "t3" 3 "for-claude" "ready", n "t4" 4 "open" "ready", n "t5" 5 "for-you" "ready", n "t6" 6 "open" "ready", n "t7" 7 "for-claude" "ready", ag, n "t8" 8 "for-you" "done" ]
      , edges: [ e "t1" "t2", e "t3" "t2", e "t2" "t4", e "a1" "t5" ]
      }
  it "keeps the tab's rows plus the rows linked to them, dimmed" do
    let r = tabGraph ForYou g
    map _.id r.graph.nodes `shouldEqual` [ "t1", "t2", "t5", "a1" ]
    r.dim `shouldEqual` [ "t2" ]
    map (\x -> Tuple x.from x.to) r.graph.edges `shouldEqual` [ Tuple "t1" "t2", Tuple "a1" "t5" ]
  it "keeps a chain through the tab: For Claude sees both neighbours" do
    let r = tabGraph ForClaude g
    map _.id r.graph.nodes `shouldEqual` [ "t1", "t2", "t3", "t4", "t7" ]
    r.dim `shouldEqual` [ "t1", "t4" ]
    map (\x -> Tuple x.from x.to) r.graph.edges `shouldEqual` [ Tuple "t1" "t2", Tuple "t3" "t2", Tuple "t2" "t4" ]
  it "Open and Done filter the same way" do
    (tabGraph Open g).dim `shouldEqual` [ "t2" ]
    map _.id (tabGraph Done g).graph.nodes `shouldEqual` [ "t8" ]
  it "groups the lone rows For you, For Claude, Open when they span kinds; one kind stays one grid" do
    let mixed = (tabGraph ForClaude g).graph { edges = [] }
    let l = L.makeGrouped (g { edges = [] }) 3 0.0 groupOf
    map _.key l.loneGroups `shouldEqual` [ 0, 1, 2, 3 ]
    l.lone `shouldEqual` [ "t1", "t5", "t8", "t3", "t7", "t2", "t4", "t6", "a1" ]
    let one = L.makeGrouped (mixed { nodes = [ n "t3" 3 "for-claude" "ready", n "t7" 7 "for-claude" "ready" ] }) 3 0.0 groupOf
    one.loneGroups `shouldEqual` []
    one.lone `shouldEqual` [ "t3", "t7" ]
    concat [ map _.key l.loneGroups ] `shouldEqual` [ 0, 1, 2, 3 ]
