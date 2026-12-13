-- | #2026: the MR graph, drawn by the to-do graph's own layout (Graph.Layout) and boxes (GraphPanel). Built from what
-- | the board already polls, nothing fetched for it: each live change from GET /v1/changes, an arrow from the change it
-- | is based on to it (the stack the bridge computes and the MRs list indents: its `kids`); the agent on a change on
-- | its box; and each open to-do that waits on, or closes on, a change in it, with an arrow from that change.
-- | A to-do drawn there that names another live MR (a `!N` in its title, or its source change link) also gets a
-- | `mentions` edge from that MR, drawn dashed: "!71: rebase…" sits under !71 too, while it waits on !69.
module Component.MrGraph
  ( mrGraph
  , mentions
  , mentionKey
  , namesRef
  , changeNode
  ) where

import Prelude

import Bridge.Types.Change (Change)
import Bridge.Types.Graph (Edge, Graph, Node)
import Bridge.Types.Todo (Todo, Wait(..))
import Component.ChangesHelpers (lookText)
import Data.Array (concatMap, elem, filter, length, mapMaybe, nubByEq, null)
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), indexOf, joinWith, take)
import Data.String.CodeUnits as CU

changeNode :: String -> String
changeNode id = "c:" <> id

-- | `from to` of an edge, as GraphPanel's Props.dashed lists the mention edges.
mentionKey :: Edge -> String
mentionKey e = e.from <> " " <> e.to

-- | The title names `ref` ("!71") as a word: not in "!710", not in "x!71".
namesRef :: String -> String -> Boolean
namesRef ref title = go 0
  where
  n = CU.length ref
  go from = case indexOf (Pattern ref) (CU.drop from title) of
    Nothing -> false
    Just j ->
      let
        i = from + j
        before = if i == 0 then Nothing else CU.charAt (i - 1) title
        after = CU.charAt (i + n) title
      in
        if not (maybe false word before) && not (maybe false digit after) then true else go (i + 1)
  digit c = c >= '0' && c <= '9'
  word c = digit c || (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')

mrGraph :: Array Change -> Array Todo -> Graph
mrGraph changes todos =
  { last: 0, days: 0, nodes: map node live <> map todoNode open, edges: nubByEq same (stack <> waits) <> mentions changes todos }
  where
  live = changes -- the caller passes the shared visible set (ChangesHelpers.visible): merged and closed too
  ids = map _.id live
  stack = concatMap (\c -> map (\k -> edge (changeNode c.id) (changeNode k) false) (filter (\k -> elem k ids) c.kids)) live
  open = filter (\t -> not t.done && not (null (onOf ids t))) todos
  waits = concatMap (\t -> map (\x -> edge (changeNode x.c) ("t" <> show t.id) x.problem) (onOf ids t)) open
  edge from to problem = { from, to, done: false, problem } :: Edge
  same a b = a.from == b.from && a.to == b.to
  node c =
    { id: changeNode c.id
    , type: "change"
    , todo: Nothing
    , kind: Nothing
    , title: Just c.title
    , status: Just
        ( c.ref <> (if c.state == "open" then "" else " · " <> c.state) <> case c.agentLabel of
            Just a -> " · " <> a
            Nothing -> ""
        )
    , order: Nothing
    , agent: c.agentLabel
    , change: Just c.id
    , label: Just c.ref
    , problem: if null c.look then Nothing else Just (joinWith ", " (map lookText c.look))
    , unseen: false
    } :: Node
  todoNode t =
    { id: "t" <> show t.id
    , type: "todo"
    , todo: Just t.id
    , kind: Just t.kind
    , title: Just t.title
    , status: Just (if null t.waits then "ready" else "blocked")
    , order: t.order
    , agent: Nothing
    , change: Nothing
    , label: Nothing
    , problem: Nothing
    , unseen: t.unseen
    } :: Node

-- | A to-do's change waits (orange when the bridge marked the wait) and closes-on changes, among the live ones.
onOf :: Array String -> Todo -> Array { c :: String, problem :: Boolean }
onOf ids t =
  mapMaybe
    ( \w -> case w of
        WaitChange c _ p | elem c ids -> Just { c, problem: p /= Nothing }
        _ -> Nothing
    )
    t.waits
    <> map (\c -> { c, problem: false }) (filter (\c -> elem c ids) t.closesOnChanges)

-- | The dashed edges: from each live MR (a `!` ref) that an open, drawn to-do names (in its title, or as its source
-- | change link) to that to-do, unless a solid edge (a wait or closes-on) already joins them. A ref two repos share is
-- | matched in the to-do's own repo only; still ambiguous, no edge.
mentions :: Array Change -> Array Todo -> Array Edge
mentions changes todos = concatMap ofTodo drawn
  where
  live = changes -- the caller passes the shared visible set (ChangesHelpers.visible): merged and closed too
  ids = map _.id live
  drawn = filter (\t -> not t.done && not (null (onOf ids t))) todos
  ofTodo t =
    let
      solid = map _.c (onOf ids t)
      repoOf = case t.repo of
        Just r -> Just r
        Nothing -> t.from >>= _.repo
      named = filter (\c -> take 1 c.ref == "!" && namesRef c.ref t.title) live
      pick c =
        let
          same = filter (\d -> d.ref == c.ref) named
          mine = filter (\d -> repoOf /= Nothing && d.repo == repoOf) same
        in
          length same == 1 || (length mine == 1 && elem c.id (map _.id mine))
      byLink = filter (\c -> Just c.id == (t.from >>= _.change)) live
      targets = nubByEq (\a b -> a.id == b.id) (filter pick named <> byLink)
    in
      map (\c -> { from: changeNode c.id, to: "t" <> show t.id, done: false, problem: false }) (filter (\c -> not (elem c.id solid)) targets)
