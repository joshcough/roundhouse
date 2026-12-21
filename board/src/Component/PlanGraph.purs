-- | Story #177 AC3: the Plan lane's graph. Every story the list shows is a box; an arrow goes from the story (or issue)
-- | that blocks to the story that waits. A closed story or an issue that is not a story on the list is kept only when an
-- | arrow joins it to a story shown (so a chain is not cut) and is drawn dimmed. Drawn by GraphPanel with the to-do
-- | graph's layout (Graph.Layout); a story box's target is "story:<ref>", which opens its page (Board.jump).
-- | Story #399: the work order. Rows stay the dependency layers; inside a row the boxes go left to right in work order
-- | (the layout keeps it: GraphPanel's `ordered`); each Up next box carries its number (the list's 1, 2, 3), a story being
-- | worked on "Now", the next one up a "Next up" accent, and a story planned before its own blocker a warning.
module Component.PlanGraph
  ( storyGraph
  , storyNode
  , nextUp
  ) where

import Prelude

import Bridge.Types.Graph (Edge, Graph, Node)
import Bridge.Types.Story (Story, StoryLink)
import Component.GraphPanel (Badge)
import Component.PlanHelpers (PlanFilter, aheadOfBlocker, findStory, groups, noPlanFilter, orderOf, shortRef)
import Control.Alt ((<|>))
import Data.Array (concatMap, elem, filter, find, head, mapWithIndex, null, nub, nubByEq)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (toLower)
import Data.Tuple (Tuple(..))

-- | A story's box: its reference as the id and the label, its title, and its state as the status.
storyNode :: Story -> Node
storyNode s =
  { id: s.ref, type: "story", todo: Nothing, kind: Nothing, title: Just s.title, status: Just s.state, order: s.rank, agent: Nothing, change: Nothing, label: Just (shortRef s.ref), problem: Nothing, unseen: false }

-- | An issue that blocks a shown story and is not a story on the list: its reference, no target.
issueNode :: StoryLink -> Node
issueNode l =
  { id: l.ref, type: "issue", todo: Nothing, kind: Nothing, title: Just (fromMaybe l.ref l.title), status: Just (if l.open then "open" else "closed"), order: Nothing, agent: Nothing, change: Nothing, label: Just (shortRef l.ref), problem: Nothing, unseen: false }

-- | The next one up: the first Up next story that is ready and nobody is on (GET /v1/stories's `next`).
nextUp :: Array Story -> Maybe String
nextUp all = _.ref <$> find (\s -> s.state == "ready" && null s.on) (groups noPlanFilter all).upNext

-- | The graph of the stories the list shows (its filters apply), the ids drawn dimmed (kept only for an arrow), and each
-- | story box's badge (story #399), by its id.
storyGraph :: PlanFilter -> Array Story -> { graph :: Graph, dim :: Array String, badges :: Map String Badge }
storyGraph f all =
  let
    g = groups f all
    shown = g.inProgress <> g.upNext -- closed stories only when an arrow joins them (dimmed); story #399: the ones being worked on first
    shownRefs = map (toLower <<< _.ref) shown
    isShown r = elem (toLower r) shownRefs
    -- arrows: blocker → the story that waits, from each shown story's Blocked by and Blocks
    into s = map (\b -> { from: b.ref, to: s.ref, done: not b.open, problem: false }) s.blockedBy
    outOf s = map (\b -> { from: s.ref, to: b.ref, done: not s.open, problem: false }) (filter (\b -> isShown b.ref) s.blocks)
    edges = nubByEq (\a b -> toLower a.from == toLower b.from && toLower a.to == toLower b.to) (concatMap into shown <> concatMap outOf shown) :: Array Edge
    -- the ends not shown: a story on the list (closed, or filtered out) or an outside issue
    extraRefs = nub (filter (not <<< isShown) (concatMap (\e -> [ e.from, e.to ]) edges))
    extra = map (\r -> case findStory r all of
        Just s -> storyNode s
        Nothing -> issueNode (fromMaybe { ref: r, open: true, title: Nothing } (linkOf r))) extraRefs
    -- an outside issue's link as a shown story names it (one with a title first)
    linkOf r =
      let
        ls = filter (\l -> toLower l.ref == toLower r) (concatMap (\s -> s.blockedBy <> s.blocks) shown)
      in
        head (filter (\l -> l.title /= Nothing) ls) <|> head ls
    -- story #399: the layout's order is the work order: the ones being worked on first, then Up next by number
    nums = orderOf all
    next = nextUp all
    badgeOf s = case M.lookup (toLower s.ref) nums of
      Just n ->
        let
          ahead = aheadOfBlocker nums s
          isNext = Just s.ref == next
        in
          { text: show n
          , tone: if ahead /= Nothing then "warn" else "num"
          , next: isNext
          , sub: case ahead of
              Just a -> Just ("Blocked by " <> show a.n)
              Nothing -> if isNext then Just "Next up" else Nothing
          , label: "Number " <> show n <> " in the work order" <> (if isNext then ", next up" else "") <> case ahead of
              Just a -> ". Planned before its blocker, " <> a.title <> ", number " <> show a.n
              Nothing -> ""
          }
      Nothing -> { text: "Now", tone: "now", next: false, sub: Nothing, label: "Being worked on now" }
  in
    { graph: { last: 0, days: 0, nodes: mapWithIndex (\i s -> (storyNode s) { order = Just i }) shown <> extra, edges }
    , dim: extraRefs
    , badges: M.fromFoldable (map (\s -> Tuple s.ref (badgeOf s)) (filter _.open shown))
    }
