-- | #2032: the To do lane's graph follows the lane's tab (For you / For Claude / Open / Done, the filter the list uses).
-- | A to-do of another tab stays, dimmed, when an edge joins it to a to-do of the tab (so a chain is not cut); an agent or
-- | merge-request box joined to one stays as it is. Rows with no edge are grouped by kind in GraphPanel (`groupOf`).
module Component.TodoGraph
  ( tabGraph
  , groupOf
  , groupName
  , kindClass
  ) where

import Prelude

import Bridge.Types.Graph (Graph, Node, isDone, isTodo)
import Component.TodosHelpers (Tab(..))
import Data.Array (elem, filter, nub)
import Data.Maybe (Maybe(..))

-- | The tab a to-do box belongs to (the list's rule: done, else its kind, an unknown kind reads as For you).
nodeTab :: Node -> Tab
nodeTab n
  | isDone n && n.unseen = CatchUp
  | isDone n = Done
  | n.kind == Just "for-claude" = ForClaude
  | n.kind == Just "open" = Open
  | otherwise = ForYou

-- | The graph of a tab, and the ids of the to-dos kept only for their link (drawn dimmed).
tabGraph :: Tab -> Graph -> { graph :: Graph, dim :: Array String }
tabGraph tab g =
  { graph: g { nodes = kept, edges = filter (\e -> elem e.from keptIds && elem e.to keptIds) g.edges }
  , dim: map _.id (filter (\n -> isTodo n && not (inTab n)) kept)
  }
  where
  inTab n = isTodo n && nodeTab n == tab
  mine = map _.id (filter inTab g.nodes)
  linked = nub (g.edges >>= \e -> (if elem e.from mine then [ e.to ] else []) <> (if elem e.to mine then [ e.from ] else []))
  kept = filter (\n -> elem n.id mine || elem n.id linked) g.nodes
  keptIds = map _.id kept

-- | Lone-box group order, by kind (done or not): For you, For Claude, Open, then anything else.
groupOf :: Node -> Int
groupOf n
  | not (isTodo n) = 3
  | n.kind == Just "for-claude" = 1
  | n.kind == Just "open" = 2
  | otherwise = 0

groupName :: Int -> String
groupName = case _ of
  0 -> "For you"
  1 -> "For Claude"
  2 -> "Open"
  _ -> "Other"

-- | The kind colour class of a to-do box (kind-you green, kind-claude blue, kind-open grey); none for other boxes.
kindClass :: Node -> String
kindClass n
  | not (isTodo n) = ""
  | otherwise = case n.kind of
      Just "for-claude" -> "kind-claude"
      Just "open" -> "kind-open"
      _ -> "kind-you"
