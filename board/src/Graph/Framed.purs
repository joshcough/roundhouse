-- | Story #428 (docs/plans/2026-12-21-jira-epics.md): the Jira graph in a frame per epic. Each group's boxes (its
-- | stories) are laid out on their own by Graph.Layered with the arrows between them, the rows from the arrows in the frame
-- | only, and the boxes with no arrow in the group in a grid (up to four columns when the frame has no arrow). #2046 (#1974,
-- | #1976): only arrows inside one frame are drawn (an arrow between frames is a "Waits on" line on the box, never a
-- | line across the drawing). #2053: the frames sit in columns (masonry), as many as make the drawing about the
-- | panel's shape; one column on a phone.
module Graph.Framed
  ( Frame
  , Framed
  , makeFramed
  , headH
  , frameGap
  , frameMinW
  , gridRoom
  , narrowRoom
  ) where

import Prelude

import Bridge.Types.Graph (Graph)
import Data.Array (concatMap, elem, filter, foldl, length, mapWithIndex, nub)
import Data.Foldable (maximum, minimum)
import Data.Int (toNumber)
import Data.Array as A
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Graph.Layered (makeRankedIn)
import Graph.Layout (Layout, Rect, boxH, boxW, gapX, margin)

-- | A group's frame: its key (as the caller named it) and its rectangle (the header sits in the headH above it).
type Frame = { key :: String, rect :: Rect }

type Framed = { layout :: Layout, frames :: Array Frame }

headH :: Number
headH = 46.0

frameGap :: Number
frameGap = 22.0

frameMinW :: Number
frameMinW = 236.0

-- | The room a frame's grid of boxes with no arrow gets: two columns at most, so frames fit side by side.
gridRoom :: Number
gridRoom = 2.0 * (boxW + gapX) - gapX + 2.0 * margin

-- | Under this much room (a phone, a lane) the frames stack in one column.
narrowRoom :: Number
narrowRoom = 600.0

-- | Each box's row inside its frame: 0 for a box no arrow in the frame points at, else one under the longest chain
-- | above it; a loop is cut where it closes. ranks (the whole graph's) only break no ties here; kept for the caller.
depths :: forall r. Array String -> Array { from :: String, to :: String | r } -> Map String Int -> Map String Int
depths ids es _ = (foldl (\st k -> (go k st).st) { memo: M.empty, seen: [] } ids).memo
  where
  preds k = map _.from (filter (\e -> e.to == k) es)
  go k st = case M.lookup k st.memo of
    Just d -> { d, st }
    Nothing
      | elem k st.seen -> { d: -1, st }
      | otherwise ->
          let
            r = foldl (\acc q -> let x = go q acc.st in { d: if x.d >= 0 then max acc.d (x.d + 1) else acc.d, st: x.st }) { d: 0, st: st { seen = A.snoc st.seen k } } (preds k)
          in
            { d: r.d, st: r.st { seen = filter (_ /= k) r.st.seen, memo = M.insert k r.d r.st.memo } }

-- | room: the width to fill; groupOf: a box's group; order: the groups' keys in the order drawn (a group with no box is
-- | left out; a box whose group is not named goes in none and is not drawn). Only the edges inside one group are laid
-- | out and drawn.
makeFramed :: Number -> Graph -> Map String Int -> (String -> String) -> Array String -> Framed
makeFramed room g ranks groupOf order =
  let
    groups = filter (\k -> A.any (\n -> groupOf n.id == k) g.nodes) (nub order)
    drawn = filter (\n -> elem (groupOf n.id) groups) g.nodes
    lay k =
      let
        ns = filter (\n -> groupOf n.id == k) drawn
        ids = map _.id ns
        es = filter (\e -> e.from /= e.to && elem e.from ids && elem e.to ids) g.edges
        -- #2046: rows from the arrows inside the frame only (a chain through another epic no longer pushes a story
        -- down an empty column); the given ranks order a row's ties
        -- a frame with no arrow (the linked tickets, often) is a grid only: 2 to 4 columns, the count that keeps it
        -- closest to square (#2053), so it is neither a tower nor a band
        n = length ns
        gridSide c = max (toNumber c * (boxW + gapX)) (toNumber ((n + c - 1) / c) * (boxH + gapX))
        gridCols = fromMaybe 2 (A.head (A.sortWith gridSide [ 2, 3, 4 ]))
        roomFor c = toNumber c * (boxW + gapX) - gapX + 2.0 * margin
        l = makeRankedIn (min (max 0.0 room) (if A.null es then roomFor gridCols else gridRoom)) (g { nodes = ns, edges = es }) (depths ids es ranks)
      in
        { key: k, l, w: max frameMinW l.size.w }
    items = map lay groups
    -- #2053: columns, masonry style: each frame, tallest first, goes into the column that is shortest so far; a column is as
    -- wide as its widest frame. The column count is the one that lets the whole drawing fit the panel biggest (the
    -- panel taken as half as tall as it is wide); on a phone or in a lane (room under narrowRoom) one column.
    place sorted k =
      let
        hOf x = headH + x.l.size.h + frameGap
        -- tallest first into the shortest column (so a tall frame gets a column of its own); then each column lists
        -- its frames in their order, and the columns go left to right by their first frame
        step acc ix =
          let
            c = fromMaybe 0 (A.findIndex (_ == fromMaybe 0.0 (minimum acc.hs)) acc.hs)
          in
            { hs: fromMaybe acc.hs (A.modifyAt c (\v -> v + hOf ix.x) acc.hs), at: A.snoc acc.at { i: ix.i, x: ix.x, c } }
        r = foldl step { hs: A.replicate k 0.0, at: [] } ((if sorted then A.sortWith (\ix -> negate (hOf ix.x)) else identity) (mapWithIndex (\i x -> { i, x }) items))
        inCol c = A.sortWith _.i (filter (\a -> a.c == c) r.at)
        firstOf c = fromMaybe 0 (_.i <$> A.head (inCol c))
        used = A.sortWith firstOf (filter (\c -> not (A.null (inCol c))) (A.range 0 (k - 1)))
        colW c = fromMaybe 0.0 (maximum (map (_.x.w) (inCol c)))
        col acc c =
          let
            ys = foldl (\st a -> { y: st.y + hOf a.x, out: A.snoc st.out { i: a.i, x: a.x, left: acc.left, top: st.y } }) { y: 0.0, out: [] } (inCol c)
          in
            { left: acc.left + colW c + frameGap, out: acc.out <> ys.out }
        cs = foldl col { left: 0.0, out: [] } used
        w = max 0.0 (cs.left - frameGap)
        h = max 0.0 (fromMaybe 0.0 (maximum r.hs) - frameGap)
      in
        { w, h, at: map (\a -> { x: a.x, left: a.left, top: a.top }) (A.sortWith _.i cs.out), cost: if sorted then 1.15 else 1.0 }
    -- rows of frames (shelves) up to a width t, in their order: better than columns when the frames are wide and short
    shelf t =
      let
        r = foldl
          ( \acc x ->
              let
                wrap = acc.x > 0.0 && acc.x + x.w > t
                x0 = if wrap then 0.0 else acc.x
                y0 = if wrap then acc.y + acc.rowH + frameGap else acc.y
              in
                { x: x0 + x.w + frameGap, y: y0, rowH: max (if wrap then 0.0 else acc.rowH) (headH + x.l.size.h), w: max acc.w (x0 + x.w), at: A.snoc acc.at { x, left: x0, top: y0 } }
          )
          { x: 0.0, y: 0.0, rowH: 0.0, w: 0.0, at: [] }
          items
      in
        { w: r.w, h: r.y + r.rowH, at: r.at, cost: 1.0 }
    tries =
      if room < narrowRoom then [ place false 1 ]
      else concatMap (\k -> [ place false k, place true k ]) (A.range 1 (max 1 (length items))) <> map (\f -> shelf (room * f)) [ 0.75, 1.0, 1.25, 1.5, 2.0, 2.5, 3.0, 4.0 ]
    -- the try that lets the whole drawing show biggest in a panel half as tall as it is wide; tallest-first columns
    -- (out of the chips' reading order) only when they show it a good deal bigger
    score p = p.cost * max (p.w / max 1.0 room) (p.h / max 1.0 (room / 2.0))
    best = fromMaybe (place false 1) (A.head (A.sortWith score tries))
    placed = foldl
      ( \acc a ->
          let
            top = a.top + headH
            shift (r :: Rect) = r { x = r.x + a.left, y = r.y + top }
          in
            { frames: A.snoc acc.frames { key: a.x.key, rect: { x: a.left, y: top, w: a.x.w, h: a.x.l.size.h } }
            , boxes: acc.boxes <> map (\(Tuple i r) -> Tuple i (shift r)) (M.toUnfoldable a.x.l.boxes)
            , lines: acc.lines <> map (\ln -> ln { points = map (\p -> { x: p.x + a.left, y: p.y + top }) ln.points }) a.x.l.lines
            , crossings: acc.crossings + a.x.l.crossings
            }
      )
      { frames: [], boxes: [], lines: [], crossings: 0 }
      best.at
  in
    { layout:
        { boxes: M.fromFoldable placed.boxes
        , lines: placed.lines
        , lone: []
        , loneHeaderY: Nothing
        , loneGroups: []
        , size: { w: best.w, h: if A.null groups then 0.0 else best.h }
        , crossings: placed.crossings
        }
    , frames: placed.frames
    }
