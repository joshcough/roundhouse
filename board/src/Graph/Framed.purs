-- | Story #428 (docs/plans/2026-12-21-jira-epics.md): the Jira graph in a frame per epic. Each group's boxes (its
-- | stories) are laid out on their own by Graph.Layered with the arrows between them, the given rows kept (empty rows
-- | closed up) and the boxes with no arrow in the group in a grid fitted to the room. The frames stand in one column,
-- | as wide as the widest, a header's room above each. An arrow between two groups runs square through a gutter on the
-- | left: out under the blocker, left to its own lane in the gutter, along it, right over the waiting box and down into
-- | it; its level steps are in the gaps between rows, so it never crosses a box.
module Graph.Framed
  ( Frame
  , Framed
  , makeFramed
  , headH
  , frameGap
  , laneGap
  , frameMinW
  , crossKey
  ) where

import Prelude

import Bridge.Types.Graph (Graph)
import Data.Array (concatMap, elem, filter, foldl, length, mapWithIndex, nub, sort)
import Data.Array as A
import Data.Foldable (maximum)
import Data.Int (toNumber)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Ord (abs)
import Data.Tuple (Tuple(..))
import Graph.Layered (makeRankedIn)
import Graph.Layout (Layout, Line, Rect)

-- | A group's frame: its key (as the caller named it) and its rectangle (the header sits in the headH above it).
type Frame = { key :: String, rect :: Rect }

-- | cross: the arrows between groups ("from to", crossKey), drawn in the accent colour.
type Framed = { layout :: Layout, frames :: Array Frame, cross :: Array String }

headH :: Number
headH = 34.0

frameGap :: Number
frameGap = 22.0

laneGap :: Number
laneGap = 10.0

frameMinW :: Number
frameMinW = 236.0

crossKey :: String -> String -> String
crossKey from to = from <> " " <> to

-- | room: the width to fit the grids to; groupOf: a box's group; order: the groups' keys in the order drawn (a group
-- | with no box is left out; a box whose group is not named goes in none and is not drawn).
makeFramed :: Number -> Graph -> Map String Int -> (String -> String) -> Array String -> Framed
makeFramed room g ranks groupOf order =
  let
    groups = filter (\k -> A.any (\n -> groupOf n.id == k) g.nodes) (nub order)
    drawn = filter (\n -> elem (groupOf n.id) groups) g.nodes
    ids = map _.id drawn
    edges = filter (\e -> e.from /= e.to && elem e.from ids && elem e.to ids) g.edges
    -- the shortest runs nearest the frames, so a long run crosses fewer others
    at k = fromMaybe 0 (A.elemIndex k groups)
    span e = abs (at (groupOf e.from) - at (groupOf e.to))
    cross = A.sortBy (comparing span) (filter (\e -> groupOf e.from /= groupOf e.to) edges)
    gutter = if A.null cross then 0.0 else 8.0 + laneGap * toNumber (length cross)
    inner = room - gutter
    lay k =
      let
        ns = filter (\n -> groupOf n.id == k) drawn
        es = filter (\e -> groupOf e.from == k && groupOf e.to == k) edges
        linked = nub (concatMap (\e -> [ e.from, e.to ]) es)
        used = sort (nub (map (\i -> fromMaybe 0 (M.lookup i ranks)) linked))
        dense = M.fromFoldable (map (\i -> Tuple i (fromMaybe 0 (A.elemIndex (fromMaybe 0 (M.lookup i ranks)) used))) linked)
      in
        { key: k, l: makeRankedIn inner (g { nodes = ns, edges = es }) dense }
    laid = map lay groups
    fw = max frameMinW (fromMaybe 0.0 (maximum (map _.l.size.w laid)))
    placed = foldl
      ( \acc x ->
          let
            top = acc.y + headH
            shift (r :: Rect) = r { x = r.x + gutter, y = r.y + top }
          in
            { y: top + x.l.size.h + frameGap
            , frames: A.snoc acc.frames { key: x.key, rect: { x: gutter, y: top, w: fw, h: x.l.size.h } }
            , boxes: acc.boxes <> map (\(Tuple i r) -> Tuple i (shift r)) (M.toUnfoldable x.l.boxes)
            , lines: acc.lines <> map (\ln -> ln { points = map (\p -> { x: p.x + gutter, y: p.y + top }) ln.points }) x.l.lines
            , crossings: acc.crossings + x.l.crossings
            }
      )
      { y: 0.0, frames: [], boxes: [], lines: [], crossings: 0 }
      laid
    boxes = M.fromFoldable placed.boxes
    route k e = case M.lookup e.from boxes, M.lookup e.to boxes of
      Just s, Just d ->
        let
          lane = gutter - 6.0 - laneGap * toNumber k
          off = 4.0 + 2.5 * toNumber (k `mod` 5)
          sx = s.x + s.w / 2.0 + 22.0
          dx = d.x + d.w / 2.0 - 22.0
          sy = s.y + s.h + off
          dy = d.y - off
        in
          [ { from: e.from, to: e.to, points: [ { x: sx, y: s.y + s.h }, { x: sx, y: sy }, { x: lane, y: sy }, { x: lane, y: dy }, { x: dx, y: dy }, { x: dx, y: d.y } ], done: e.done, problem: e.problem, back: false } :: Line ]
      _, _ -> []
    crossLines = concatMap (\(Tuple k e) -> route k e) (mapWithIndex Tuple cross)
    h = if A.null laid then 0.0 else placed.y - frameGap
  in
    { layout:
        { boxes
        , lines: placed.lines <> crossLines
        , lone: []
        , loneHeaderY: Nothing
        , loneGroups: []
        , size: { w: gutter + fw, h }
        , crossings: placed.crossings
        }
    , frames: placed.frames
    , cross: map (\e -> crossKey e.from e.to) cross
    }
