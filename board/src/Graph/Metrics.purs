-- | To-do #1940: how tidy a drawn graph is, in numbers the tests pin (the Jira graph's layered layout): how many pairs
-- | of arrows cross, how long the arrows are in all, how many run within 15 degrees of straight down, and the size.
module Graph.Metrics
  ( Metrics
  , measure
  ) where

import Prelude

import Data.Array (concat, filter, length, mapWithIndex, zipWith)
import Data.Array as A
import Data.Foldable (sum)
import Data.Int (round)
import Data.Maybe (Maybe(..))
import Data.Number (abs, atan2, pi, sqrt)
import Data.Tuple (Tuple(..))
import Graph.Layout (Layout, Point)

type Metrics = { crossings :: Int, length :: Int, vertical :: Int, edges :: Int, width :: Int, height :: Int }

type Seg = { line :: Int, a :: Point, b :: Point, from :: String, to :: String }

-- | `crossings`: pairs of segments of two different arrows that cross (arrows that share a box never count);
-- | `length`: every arrow's drawn length, summed; `vertical`: arrows whose start and end are within 15 degrees of
-- | straight down (of `edges`).
measure :: Layout -> Metrics
measure lay =
  let
    segsOf i l = zipWith (\a b -> { line: i, a, b, from: l.from, to: l.to }) l.points (A.drop 1 l.points)
    segs = concat (mapWithIndex segsOf lay.lines)
    n = length segs
    pairs = concat (map (\i -> map (Tuple i) (A.range (i + 1) (n - 1))) (if n < 2 then [] else A.range 0 (n - 2)))
    at i = A.index segs i
    crosses (Tuple i j) = case at i, at j of
      Just s, Just t -> s.line /= t.line && s.from /= t.from && s.from /= t.to && s.to /= t.from && s.to /= t.to && proper s t
      _, _ -> false
    len l = sum (zipWith (\a b -> dist a b) l.points (A.drop 1 l.points))
    steep l = case A.head l.points, A.last l.points of
      Just a, Just b -> abs (atan2 (b.x - a.x) (b.y - a.y)) <= 15.0 * pi / 180.0
      _, _ -> false
  in
    { crossings: length (filter crosses pairs)
    , length: round (sum (map len lay.lines))
    , vertical: length (filter steep lay.lines)
    , edges: length lay.lines
    , width: round lay.size.w
    , height: round lay.size.h
    }
  where
  dist a b = sqrt ((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y))
  cross o a b = (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x)
  proper s t =
    let
      d1 = cross s.a s.b t.a
      d2 = cross s.a s.b t.b
      d3 = cross t.a t.b s.a
      d4 = cross t.a t.b s.b
    in
      d1 * d2 < 0.0 && d3 * d4 < 0.0

