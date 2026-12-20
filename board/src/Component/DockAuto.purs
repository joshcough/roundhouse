-- | The board's automatic arrangement on narrow windows (2026-12-11: "on narrower windows like the iPad, should
-- | the board stack panels by itself instead of squeezing them all side by side?" Yes). A rule on top of his saved
-- | dock (board.dock), never written into it: when the window is too narrow for the saved layout's shape (its panes
-- | side by side need more than the window at their minimums: Chat 320 px, the others 280), the board draws columns
-- | instead, Chat in its own column
-- | and the extra panels stacked in the right-hand one. When the window widens again the saved layout comes back
-- | exactly. Drags made while the arrangement shows rearrange it for that width bucket only (saved per bucket as
-- | board.dockAuto); they never touch his saved layout. Pure: no DOM.
module Component.DockAuto
  ( fits
  , autoOn
  , floored
  , bucket
  , arrange
  , autoDock
  , drawnDock
  , Autos
  , encodeAutos
  , decodeAutos
  ) where

import Prelude

import Component.Dock (Axis(..), Dock, Tree(..), lanesOf, minSize)
import Component.Dock as Dock
import Component.Lanes (Lane(..))
import Data.Argonaut.Core (Json, fromObject, stringify, toObject)
import Data.Array (all, drop, filter, foldl, length, mapMaybe, take, zip, zipWith)
import Data.Int as Int
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), maybe)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (parse)

-- | Per width bucket (`bucket`), the arrangement he made there by hand.
type Autos = Map Int Dock

-- | The narrowest a pane is drawn: Chat 320 px, the others 280 (Dock.minSize's leaves).
minW :: Lane -> Number
minW l = if l == LChat then 320.0 else 280.0

-- | The tree's shape has room on a board `width` px wide: its columns' minimums side by side fit (Dock.minSize).
-- | Its weights may still squeeze a pane; `floored` fixes that for drawing.
fits :: Number -> Tree -> Boolean
fits width t = (minSize t).w <= width + 0.5

-- | Whether the automatic arrangement shows: the saved tree's shape does not fit the window. Pure of the window's
-- | width (which no layout changes), so no hysteresis is needed and a reload draws the same.
autoOn :: Number -> Maybe Tree -> Boolean
autoOn width = maybe false (not <<< fits width)

-- | The tree as drawn on a board `width` px wide: in each side-by-side split, a kid under its minimum width is given
-- | its minimum, taken from the others in proportion to their weights (repeated until none is under). Draw-only: the
-- | weights saved are not changed by it. A shape with no room (fits false) is returned as it is.
floored :: Number -> Tree -> Tree
floored width t = if fits width t then go width t else t
  where
  go w = case _ of
    Leaf l -> Leaf l
    Split Col ks -> Split Col (map (\k -> k { tree = go w k.tree }) ks)
    Split Row ks ->
      let
        mins = map (\k -> (minSize k.tree).w / w) ks
        ws = settle (length ks) mins (map _.weight ks) (map (const false) ks)
      in
        Split Row (zipWith (\k kw -> { weight: kw, tree: go (kw * w) k.tree }) ks ws)

  -- up to n rounds: pin every kid under its minimum at it, share what is left among the free ones by weight
  settle :: Int -> Array Number -> Array Number -> Array Boolean -> Array Number
  settle n mins ws pinned =
    let
      pinned1 = zipWith (||) pinned (zipWith (<) ws (map (_ - 1.0e-9) mins))
      fixedSum = sum (zipWith (\p m -> if p then m else 0.0) pinned1 mins)
      freeSum = sum (zipWith (\p x -> if p then 0.0 else x) pinned1 ws)
      ws1 = zipWith3 (\p m x -> if p then m else if freeSum > 0.0 then x * (1.0 - fixedSum) / freeSum else x) pinned1 mins ws
    in
      if n <= 0 || pinned1 == pinned then ws1 else settle (n - 1) mins ws1 pinned1
  zipWith3 f as bs cs = zipWith (\(Tuple a b) c -> f a b c) (zip as bs) cs
  sum = foldl (+) 0.0

-- | How many columns the arrangement draws at this width (Chat's 320 then 280 each): 834 -> 2, 1024 -> 3, 1366 -> 4.
-- | Also the key his hand-made arrangements are saved under.
bucket :: Number -> Int
bucket width = max 2 (1 + Int.floor ((width - 320.0) / 280.0))

-- | The arrangement for these open lanes (his reading order) at this width: Chat first in a column of its own, then
-- | one column per lane, the extra lanes stacked (equal heights) in the right-hand column. Each column gets its
-- | minimum plus an equal share of the room left.
arrange :: Number -> Array Lane -> Maybe Tree
arrange width lanes0 =
  let
    lanes = (if all (_ /= LChat) lanes0 then [] else [ LChat ]) <> filter (_ /= LChat) lanes0
    n = length lanes
    k = min n (bucket width)
    singles = take (k - 1) lanes
    rest = drop (k - 1) lanes
    stack = case rest of
      [ l ] -> Leaf l
      _ -> Split Col (map (\l -> { weight: 1.0 / Int.toNumber (length rest), tree: Leaf l }) rest)
    columns = map (\l -> Tuple (minW l) (Leaf l)) singles <> [ Tuple (foldl (\m l -> max m (minW l)) 0.0 rest) stack ]
    need = foldl (\a (Tuple m _) -> a + m) 0.0 columns
    spare = max 0.0 (width - need) / Int.toNumber (length columns)
    total = need + spare * Int.toNumber (length columns)
  in
    case lanes of
      [] -> Nothing
      [ l ] -> Just (Leaf l)
      _ -> Just (Dock.normalise (Split Row (map (\(Tuple m t) -> { weight: (m + spare) / total, tree: t }) columns)))

-- | What the board draws while the arrangement shows: his hand-made one for this bucket (kept in line with the open
-- | panels by the caller's sync), else the arrangement of the saved tree's open lanes.
autoDock :: Number -> Autos -> Dock -> Dock
autoDock width autos saved = case M.lookup (bucket width) autos of
  Just d | Just t <- d.tree, fits width t -> d -- one that no longer fits (a panel opened, a narrower window): the automatic one
  _ -> { tree: arrange width (maybe [] lanesOf saved.tree), homes: M.empty }

-- | To-do #1905: the dock the board draws on a board `width` px wide, from his saved dock and arrangements, always in
-- | line with `want` (the lanes that should be open, Board.wantOpen). Kept pure of when the caller last synced: a lane
-- | that is in the saved tree but no longer on this bridge (Plan once the bridge says its code host has none, a tab he
-- | hid) is never drawn, so it can never hold a column that renders nothing beside panels the tab bar shows as on.
drawnDock :: Boolean -> Number -> Array Lane -> Autos -> Dock -> Dock
drawnDock dockMode width want autos saved =
  let
    synced = Dock.sync want saved
    d = if dockMode && autoOn width synced.tree then autoDock width (map (Dock.sync want) autos) synced else synced
  in
    if dockMode then d { tree = floored width <$> d.tree } else d

-- | board.dockAuto: { "<bucket>": <a board.dock value>, ... }.
encodeAutos :: Autos -> String
encodeAutos autos = stringify $ fromObject $ O.fromFoldable $ mapMaybe
  (\(Tuple k d) -> Tuple (show k) <$> parse (Dock.encode d))
  (M.toUnfoldable autos :: Array (Tuple Int Dock))

decodeAutos :: Maybe String -> Autos
decodeAutos text = maybe M.empty identity do
  s <- text
  o <- parse s >>= toObject
  pure $ M.fromFoldable $ mapMaybe
    ( \(Tuple k v) -> do
        b <- Int.fromString k
        d <- Dock.decode (Just (stringify v))
        pure (Tuple b d)
    )
    (O.toUnfoldable o :: Array (Tuple String Json))

