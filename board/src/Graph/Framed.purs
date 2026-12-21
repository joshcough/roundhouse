-- | Story #428 (docs/plans/2026-12-21-jira-epics.md): the Jira graph in a frame per epic. Each group's boxes (its
-- | stories) are laid out on their own by Graph.Layered with the arrows between them, the rows from the arrows in the frame
-- | only, and the boxes with no arrow in the group in a grid (up to four columns when the frame has no arrow). #2046 (#1974,
-- | #1976): only arrows inside one frame are drawn (an arrow between frames is a "Waits on" line on the box, never a
-- | line across the drawing), and the frames sit side by side, left to right in their order, a new row of frames when
-- | the room runs out (one column on a phone).
module Graph.Framed
  ( Frame
  , Framed
  , makeFramed
  , headH
  , frameGap
  , frameMinW
  , gridRoom
  ) where

import Prelude

import Bridge.Types.Graph (Graph)
import Data.Array (elem, filter, foldl, nub)
import Data.Array as A
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Graph.Layered (makeRankedIn)
import Graph.Layout (Layout, Rect, boxW, gapX, margin)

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
        -- a frame with no arrow (the linked tickets, often) is a grid only: up to four columns, so it is not a tower
        l = makeRankedIn (min (max 0.0 room) (if A.null es then 2.0 * gridRoom - 2.0 * margin + gapX else gridRoom)) (g { nodes = ns, edges = es }) (depths ids es ranks)
      in
        { key: k, l, w: max frameMinW l.size.w }
    -- shelves: left to right while the room lasts, then a new row under the tallest frame of the row
    placed = foldl
      ( \acc x ->
          let
            wrap = acc.x > 0.0 && acc.x + x.w > room
            x0 = if wrap then 0.0 else acc.x
            rowY = if wrap then acc.y + acc.rowH + frameGap else acc.y
            rowH0 = if wrap then 0.0 else acc.rowH
            top = rowY + headH
            shift (r :: Rect) = r { x = r.x + x0, y = r.y + top }
          in
            { x: x0 + x.w + frameGap
            , y: rowY
            , rowH: max rowH0 (headH + x.l.size.h)
            , w: max acc.w (x0 + x.w)
            , frames: A.snoc acc.frames { key: x.key, rect: { x: x0, y: top, w: x.w, h: x.l.size.h } }
            , boxes: acc.boxes <> map (\(Tuple i r) -> Tuple i (shift r)) (M.toUnfoldable x.l.boxes)
            , lines: acc.lines <> map (\ln -> ln { points = map (\p -> { x: p.x + x0, y: p.y + top }) ln.points }) x.l.lines
            , crossings: acc.crossings + x.l.crossings
            }
      )
      { x: 0.0, y: 0.0, rowH: 0.0, w: 0.0, frames: [], boxes: [], lines: [], crossings: 0 }
      (map lay groups)
  in
    { layout:
        { boxes: M.fromFoldable placed.boxes
        , lines: placed.lines
        , lone: []
        , loneHeaderY: Nothing
        , loneGroups: []
        , size: { w: placed.w, h: if A.null groups then 0.0 else placed.y + placed.rowH }
        , crossings: placed.crossings
        }
    , frames: placed.frames
    }
