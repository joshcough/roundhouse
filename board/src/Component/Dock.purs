-- | The board's dock layout (docs/plans/2026-12-11-board-dock-layout.md): the open panels as a split tree (side by
-- | side or stacked, any depth), each split's kids sized by weights that sum to 1. Drag a panel onto another's edge
-- | (or the board's) and it docks there; a closed panel keeps a home (the lanes it sat beside, the edge, its weight) so
-- | it comes back where it was. Pure: no DOM. Saved as board.dock; board.lanes (Component.Lanes) stays the truth for
-- | which lanes are open, and `sync` brings the tree in line with it.
module Component.Dock
  ( Axis(..)
  , Tree(..)
  , Edge(..)
  , Target(..)
  , Home
  , Dock
  , Rect
  , Divider
  , Size
  , emptyDock
  , normalise
  , lanesOf
  , dock
  , remove
  , reopen
  , sync
  , rects
  , dividers
  , resize
  , even
  , evenAt
  , minSize
  , kidLanes
  , hit
  , preview
  , order
  , fromLanes
  , encode
  , decode
  , edgeSlug
  , edgeName
  , boardEdge
  ) where

import Prelude

import Component.Lanes (Lane(..), Layout, laneSlug, parseLane, room, shownLanes, widths)
import Data.Argonaut.Core (Json, fromArray, fromNumber, fromObject, fromString, stringify, toArray, toNumber, toObject, toString)
import Data.Array (concatMap, deleteAt, elem, filter, foldl, index, init, insertAt, last, length, mapMaybe, mapWithIndex, null, snoc, take, uncons, updateAt, zip, (..))
import Data.Array as A
import Data.Foldable (minimumBy)
import Data.Function (on)
import Data.Int as Int
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.Number (isFinite)
import Data.Tuple (Tuple(..), fst, snd)
import Foreign.Object as O
import Utils.Json (parse)

-- | Row: kids side by side (left to right); Col: stacked (top to bottom).
data Axis = Row | Col

derive instance Eq Axis
instance Show Axis where
  show Row = "Row"
  show Col = "Col"

data Tree = Leaf Lane | Split Axis (Array { weight :: Number, tree :: Tree })

derive instance Eq Tree
instance Show Tree where
  show (Leaf l) = "Leaf " <> show l
  show (Split a ks) = "Split " <> show a <> " " <> show (map (\k -> Tuple k.weight k.tree) ks)

data Edge = EdgeLeft | EdgeRight | EdgeTop | EdgeBottom

derive instance Eq Edge
instance Show Edge where
  show = edgeSlug

-- | OnPane: beside one open panel; OnBoard: along the whole board's outer edge.
data Target = OnPane Lane | OnBoard

derive instance Eq Target
instance Show Target where
  show (OnPane l) = "OnPane " <> show l
  show OnBoard = "OnBoard"

-- | Where a closed panel was: every lane of the kid it sat beside (empty: the board's edge), the side of that kid it
-- | was on, and its weight in that split.
type Home = { at :: Array Lane, edge :: Edge, weight :: Number }

-- | The open panels (Nothing only before the first sync) and the closed ones' homes.
type Dock = { tree :: Maybe Tree, homes :: Map Lane Home }

-- | Fractions of the board, 0..1.
type Rect = { x :: Number, y :: Number, w :: Number, h :: Number }

-- | The line between kids `index` and `index + 1` of the split at `path`.
type Divider = { path :: Array Int, index :: Int, axis :: Axis, rect :: Rect }

type Size = { w :: Number, h :: Number }

emptyDock :: Dock
emptyDock = { tree: Nothing, homes: M.empty }

edgeSlug :: Edge -> String
edgeSlug = case _ of
  EdgeLeft -> "left"
  EdgeRight -> "right"
  EdgeTop -> "top"
  EdgeBottom -> "bottom"

-- | The ⋯ menu's words: Left, Right, Above, Below.
edgeName :: Edge -> String
edgeName = case _ of
  EdgeLeft -> "Left"
  EdgeRight -> "Right"
  EdgeTop -> "Above"
  EdgeBottom -> "Below"

parseEdge :: String -> Maybe Edge
parseEdge = case _ of
  "left" -> Just EdgeLeft
  "right" -> Just EdgeRight
  "top" -> Just EdgeTop
  "bottom" -> Just EdgeBottom
  _ -> Nothing

edgeAxis :: Edge -> Axis
edgeAxis e = if e == EdgeLeft || e == EdgeRight then Row else Col

before :: Edge -> Boolean
before e = e == EdgeLeft || e == EdgeTop

-- ---------------------------------------------------------------- the tree's shape

-- | The invariants: no empty split; a split of one kid is that kid; a split inside a split of the same axis is
-- | flattened into it (weights multiplied through); weights positive and finite (else equal), summing to 1.
normalise :: Tree -> Tree
normalise t = fromMaybe t (norm t)

norm :: Tree -> Maybe Tree
norm = case _ of
  Leaf l -> Just (Leaf l)
  Split ax ks0 ->
    let
      ks1 = mapMaybe (\k -> (\t -> { weight: k.weight, tree: t }) <$> norm k.tree) ks0
      ks2 = fixWeights ks1
      flat = concatMap
        ( \k -> case k.tree of
            Split ax2 inner | ax2 == ax -> map (\i -> { weight: i.weight * k.weight, tree: i.tree }) inner
            _ -> [ k ]
        )
        ks2
    in
      case flat of
        [] -> Nothing
        [ k ] -> Just k.tree
        _ -> Just (Split ax (fixWeights flat))

fixWeights :: forall r. Array { weight :: Number | r } -> Array { weight :: Number | r }
fixWeights ks =
  let
    ok w = isFinite w && w > 0.0
    good = filter (\k -> ok k.weight) ks
    mean = if null good then 1.0 else sum (map _.weight good) / Int.toNumber (length good)
    ks1 = map (\k -> if ok k.weight then k else k { weight = mean }) ks
    total = sum (map _.weight ks1)
  in
    map (\k -> k { weight = k.weight / total }) ks1

-- | Every lane in the tree, in reading order.
lanesOf :: Tree -> Array Lane
lanesOf = case _ of
  Leaf l -> [ l ]
  Split _ ks -> concatMap (lanesOf <<< _.tree) ks

-- | Reading order of the open panels (View.panes: `1 2 3` and the first-lane fallbacks).
order :: Dock -> Array Lane
order d = maybe [] lanesOf d.tree

pathOf :: Lane -> Tree -> Maybe (Array Int)
pathOf l = case _ of
  Leaf x -> if x == l then Just [] else Nothing
  Split _ ks -> A.findMap identity (mapWithIndex (\i k -> A.cons i <$> pathOf l k.tree) ks)

getAt :: Array Int -> Tree -> Maybe Tree
getAt p t = case uncons p of
  Nothing -> Just t
  Just { head: i, tail } -> case t of
    Split _ ks -> index ks i >>= \k -> getAt tail k.tree
    Leaf _ -> Nothing

modifyAt :: Array Int -> (Tree -> Tree) -> Tree -> Tree
modifyAt p f t = case uncons p of
  Nothing -> f t
  Just { head: i, tail } -> case t of
    Split ax ks -> Split ax (fromMaybe ks (index ks i >>= \k -> updateAt i (k { tree = modifyAt tail f k.tree }) ks))
    Leaf _ -> t

-- | The longest common prefix of paths: the smallest subtree holding all of them.
commonPrefix :: Array (Array Int) -> Array Int
commonPrefix ps = case uncons ps of
  Nothing -> []
  Just { head: p, tail } -> foldl pre p tail
  where
  pre a b = map fst (A.takeWhile (\(Tuple x y) -> x == y) (zip a b))

-- ---------------------------------------------------------------- ops

-- | Put `lane` on `edge` of the subtree at `path` with the weight `w` (a fraction of the split it lands in; Nothing:
-- | half of the subtree's share, or 1/(n+1) along the whole board). A sibling when the subtree's parent runs along the
-- | edge's axis; else the subtree is wrapped in a new split of that axis.
dockAt :: Lane -> Array Int -> Edge -> Maybe Number -> Tree -> Tree
dockAt lane path edge w t =
  let
    ax = edgeAxis edge
    leaf = Leaf lane
    pair sub = Split ax (if before edge then [ { weight: wNew, tree: leaf }, { weight: 1.0 - wNew, tree: sub } ] else [ { weight: 1.0 - wNew, tree: sub }, { weight: wNew, tree: leaf } ])
      where
      wNew = fromMaybe 0.5 w
  in
    normalise case init path, last path of
      Just pp, Just i | Just (Split pax ks) <- getAt pp t, pax == ax ->
        modifyAt pp (const (Split ax (insertKid ks i))) t
        where
        insertKid kids i' =
          let
            at = if before edge then i' else i' + 1
          in
            case w of
              -- its old share, taken from the neighbour it comes back beside (the inverse of remove), never all of it
              Just wn ->
                let
                  take' = maybe wn (\k -> min wn (k.weight * 0.9)) (index kids i')
                  ks1 = fromMaybe kids (index kids i' >>= \k -> updateAt i' (k { weight = k.weight - take' }) kids)
                in
                  fromMaybe ks1 (insertAt at { weight: take', tree: leaf } ks1)
              Nothing ->
                let
                  half = maybe 0.0 (\k -> k.weight / 2.0) (index kids i')
                  ks1 = fromMaybe kids (index kids i' >>= \k -> updateAt i' (k { weight = half }) kids)
                in
                  fromMaybe ks1 (insertAt at { weight: half, tree: leaf } ks1)
      _, _ -> case t, path of
        Split pax ks, [] | pax == ax ->
          let
            wn = fromMaybe (1.0 / Int.toNumber (length ks + 1)) w
            ks1 = map (\k -> k { weight = k.weight * (1.0 - wn) }) ks
          in
            Split ax (if before edge then A.cons { weight: wn, tree: leaf } ks1 else snoc ks1 { weight: wn, tree: leaf })
        _, _ -> modifyAt path pair t

-- | Take a lane out of the tree (no home kept): its share goes to its neighbour (the kid after it, else before it), so
-- | the panels elsewhere keep their sizes. The last one: unchanged.
takeOut :: Lane -> Tree -> Tree
takeOut lane t = maybe t _.tree (cut lane t)

-- | A lane cut out of the tree: the tree left, the neighbour that took its share (its lanes, and the side of it the
-- | lane was on) and the share. Nothing for the last lane or one not open.
cut :: Lane -> Tree -> Maybe { tree :: Tree, home :: Home }
cut lane t = do
  p <- pathOf lane t
  pp <- init p
  i <- last p
  parent <- getAt pp t
  case parent of
    Split ax ks -> do
      k <- index ks i
      let
        hasNext = i + 1 < length ks
        n = if hasNext then i + 1 else i - 1
      nb <- index ks n
      ks1 <- updateAt n (nb { weight = nb.weight + k.weight }) ks
      ks2 <- deleteAt i ks1
      let
        edge = case hasNext, ax of
          true, Row -> EdgeLeft
          true, Col -> EdgeTop
          false, Row -> EdgeRight
          false, Col -> EdgeBottom
      pure { tree: normalise (modifyAt pp (const (Split ax ks2)) t), home: { at: lanesOf nb.tree, edge, weight: k.weight } }
    Leaf _ -> Nothing

-- | Dock `lane` onto a target's edge: out of where it was, then beside the open panel (or along the board's edge).
-- | Onto itself, onto a panel not open, or `lane` not open: unchanged.
dock :: Lane -> Target -> Edge -> Dock -> Dock
dock lane target edge d = fromMaybe d do
  t <- d.tree
  _ <- pathOf lane t
  case target of
    OnPane b | b == lane -> Nothing
    OnPane b -> do
      _ <- pathOf b t
      let t1 = takeOut lane t
      p <- pathOf b t1
      pure d { tree = Just (dockAt lane p edge Nothing t1) }
    OnBoard ->
      let
        t1 = takeOut lane t
      in
        if t1 == t then Nothing -- the only panel: already the whole board
        else pure d { tree = Just (dockAt lane [] edge (boardWeight edge t1) t1) }

-- | Along the board's edge: wrapping the whole board, a third; joining a split of that axis, 1/(n+1) (dockAt's default).
boardWeight :: Edge -> Tree -> Maybe Number
boardWeight edge = case _ of
  Split ax _ | ax == edgeAxis edge -> Nothing
  _ -> Just (1.0 / 3.0)

-- | Close a panel: out of the tree (its share to the kid after it, else before it), its home kept (that kid's lanes,
-- | the side of it, the share). The last open panel: refused.
remove :: Lane -> Dock -> Dock
remove lane d = case d.tree >>= cut lane of
  Just c -> { tree: Just c.tree, homes: M.insert lane c.home d.homes }
  Nothing -> d

-- | Open a panel at its home: on the edge of the smallest subtree holding the home's lanes that are still open, at its
-- | old weight (0.1..0.9). None open or no home: the board's right edge. Already open: unchanged.
reopen :: Lane -> Dock -> Dock
reopen lane d = case d.tree of
  Nothing -> d { tree = Just (Leaf lane), homes = M.delete lane d.homes }
  Just t
    | isJust (pathOf lane t) -> d
    | otherwise ->
        let
          home = M.lookup lane d.homes
          paths = maybe [] (\h -> mapMaybe (\l -> pathOf l t) h.at) home
          t1 = case home of
            Just h | not (null paths) -> dockAt lane (commonPrefix paths) h.edge (Just (clamp 0.1 0.9 h.weight)) t
            _ -> dockAt lane [] EdgeRight (boardWeight EdgeRight t) t
        in
          { tree: Just t1, homes: M.delete lane d.homes }

-- | The tree brought in line with the lanes that should be open (never empty): the missing ones reopened first, then
-- | the others closed, so a lane is never left in the tree without a pane.
sync :: Array Lane -> Dock -> Dock
sync want d =
  let
    d1 = foldl (\acc l -> reopen l acc) d want
    extra = filter (\l -> not (elem l want)) (order d1)
  in
    if null want then d else foldl (\acc l -> remove l acc) d1 extra

-- ---------------------------------------------------------------- geometry

unit' :: Rect
unit' = { x: 0.0, y: 0.0, w: 1.0, h: 1.0 }

kidRects :: Axis -> Rect -> Array { weight :: Number, tree :: Tree } -> Array Rect
kidRects ax r ks =
  let
    step acc k =
      let
        rr = if ax == Row then { x: r.x + acc.at * r.w, y: r.y, w: k.weight * r.w, h: r.h } else { x: r.x, y: r.y + acc.at * r.h, w: r.w, h: k.weight * r.h }
      in
        { at: acc.at + k.weight, out: snoc acc.out rr }
  in
    (foldl step { at: 0.0, out: [] } ks).out

-- | Each open panel's place, fractions of the board.
rects :: Tree -> Array { lane :: Lane, rect :: Rect }
rects = go unit'
  where
  go r = case _ of
    Leaf l -> [ { lane: l, rect: r } ]
    Split ax ks -> concatMap (\(Tuple kr k) -> go kr k.tree) (zip (kidRects ax r ks) ks)

-- | Every divider: the line between two neighbouring kids (a zero-width rect for a Row, zero-height for a Col).
dividers :: Tree -> Array Divider
dividers = go [] unit'
  where
  go p r = case _ of
    Leaf _ -> []
    Split ax ks ->
      let
        krs = kidRects ax r ks
        here = mapMaybe
          ( \i -> (\kr -> { path: p, index: i, axis: ax, rect: if ax == Row then { x: kr.x + kr.w, y: r.y, w: 0.0, h: r.h } else { x: r.x, y: kr.y + kr.h, w: r.w, h: 0.0 } }) <$> index krs i
          )
          (if length ks < 2 then [] else 0 .. (length ks - 2))
      in
        here <> concatMap (\(Tuple i (Tuple kr k)) -> go (snoc p i) kr k.tree) (mapWithIndex Tuple (zip krs ks))

rectAt :: Array Int -> Tree -> Rect
rectAt p0 = go p0 unit'
  where
  go p r t = case uncons p, t of
    Just { head: i, tail }, Split ax ks -> maybe r (\kr -> maybe r (\k -> go tail kr k.tree) (index ks i)) (index (kidRects ax r ks) i)
    _, _ -> r

-- | The smallest size a subtree can be drawn at, in px: Chat 320 x 160, the others 280 x 160; a Row adds widths and
-- | takes the tallest, a Col the reverse.
minSize :: Tree -> Size
minSize = case _ of
  Leaf l -> { w: if l == LChat then 320.0 else 280.0, h: 160.0 }
  Split ax ks ->
    let
      ms = map (minSize <<< _.tree) ks
    in
      if ax == Row then { w: sum (map _.w ms), h: foldl max 0.0 (map _.h ms) }
      else { w: foldl max 0.0 (map _.w ms), h: sum (map _.h ms) }

-- | A divider dragged to `pos` (a fraction of the board along its axis: x for a Row, y for a Col) on a board of `size`
-- | px. Only the two kids beside it change, each kept at its minimum or more; with no room for both minimums (panes
-- | already squeezed) each is kept at a quarter of the pair or more, so the divider still moves.
resize :: Size -> Divider -> Number -> Dock -> Dock
resize size dv pos d = fromMaybe d do
  t <- d.tree
  node <- getAt dv.path t
  case node of
    Split ax ks | ax == dv.axis -> do
      a <- index ks dv.index
      b <- index ks (dv.index + 1)
      let
        r = rectAt dv.path t
        start = if ax == Row then r.x else r.y
        extent = if ax == Row then r.w else r.h
        px = if ax == Row then size.w else size.h
        before' = sum (map _.weight (take dv.index ks))
        pairW = a.weight + b.weight
        pairPx = pairW * extent * px
        minOf k = let m = minSize k.tree in (if ax == Row then m.w else m.h)
        roomy = minOf a + minOf b <= pairPx
        loA = if roomy then minOf a / (extent * px) else pairW / 4.0
        loB = if roomy then minOf b / (extent * px) else pairW / 4.0
        want = if extent <= 0.0 || px <= 0.0 then a.weight else (pos - start) / extent - before'
        wa = clamp loA (pairW - loB) want
      if not (isFinite wa) then Nothing else pure unit
      ks1 <- updateAt dv.index (a { weight = wa }) ks
      ks2 <- updateAt (dv.index + 1) (b { weight = pairW - wa }) ks1
      pure d { tree = Just (modifyAt dv.path (const (Split ax ks2)) t) }
    _ -> Nothing

-- | The split holding `lane` gets equal weights (the ⋯ menu's Even sizes, a divider's double-click).
even :: Lane -> Dock -> Dock
even lane d = fromMaybe d do
  t <- d.tree
  p <- pathOf lane t
  pp <- init p
  node <- getAt pp t
  case node of
    Split ax ks -> pure d { tree = Just (modifyAt pp (const (Split ax (map (_ { weight = 1.0 / Int.toNumber (length ks) }) ks))) t) }
    Leaf _ -> Nothing

-- | The split at `path` gets equal weights (a divider's double-click).
evenAt :: Array Int -> Dock -> Dock
evenAt p d = fromMaybe d do
  t <- d.tree
  node <- getAt p t
  case node of
    Split ax ks -> pure d { tree = Just (modifyAt p (const (Split ax (map (_ { weight = 1.0 / Int.toNumber (length ks) }) ks))) t) }
    Leaf _ -> Nothing

-- | The lanes on each side of a divider (its aria-label).
kidLanes :: Divider -> Tree -> Maybe (Tuple (Array Lane) (Array Lane))
kidLanes dv t = do
  node <- getAt dv.path t
  case node of
    Split _ ks -> do
      a <- index ks dv.index
      b <- index ks (dv.index + 1)
      pure (Tuple (lanesOf a.tree) (lanesOf b.tree))
    Leaf _ -> Nothing

-- | How close to the board's outer edge, in px, a drop docks along the whole board (left, right, bottom; a pointer up
-- | to 24 px outside the board counts too). The top strip is only 3 px inside, because the top row's title lines
-- | (the drag handles) start 6 px below the board's top: a sideways drag along them must land on a panel.
boardEdge :: Number
boardEdge = 8.0

-- | Where a drop of `lane` at the pointer (fractions of a board of `size` px) would dock: at the board's outer edge,
-- | along it; else on the pane under the pointer (not the dragged one), on its nearest edge.
hit :: Size -> Array { lane :: Lane, rect :: Rect } -> Lane -> { x :: Number, y :: Number } -> Maybe { target :: Target, edge :: Edge }
hit size rs lane pt
  | (pt.x * size.w) < -24.0 || (pt.x * size.w) > size.w + 24.0 || (pt.y * size.h) < -24.0 || (pt.y * size.h) > size.h + 24.0 = Nothing
  | length rs > 1 && (pt.x * size.w) < boardEdge = Just { target: OnBoard, edge: EdgeLeft }
  | length rs > 1 && (pt.x * size.w) > size.w - boardEdge = Just { target: OnBoard, edge: EdgeRight }
  | length rs > 1 && (pt.y * size.h) < 3.0 = Just { target: OnBoard, edge: EdgeTop }
  | length rs > 1 && (pt.y * size.h) > size.h - boardEdge = Just { target: OnBoard, edge: EdgeBottom }
  | otherwise =
      do
        p <- A.find (\p -> inside p.rect) rs
        if p.lane == lane then Nothing else pure unit
        let
          dx = (pt.x - p.rect.x) / p.rect.w
          dy = (pt.y - p.rect.y) / p.rect.h
          e = fromMaybe (Tuple EdgeLeft 0.0) (minimumBy (compare `on` snd) [ Tuple EdgeLeft dx, Tuple EdgeRight (1.0 - dx), Tuple EdgeTop dy, Tuple EdgeBottom (1.0 - dy) ])
        pure { target: OnPane p.lane, edge: fst e }
      where
      inside r = pt.x >= r.x && pt.x < r.x + r.w && pt.y >= r.y && pt.y < r.y + r.h

-- | The drop highlight: the half of the target pane the panel would take, or a third of the board along its edge.
preview :: Array { lane :: Lane, rect :: Rect } -> Target -> Edge -> Maybe Rect
preview rs target edge = do
  r <- case target of
    OnBoard -> Just unit'
    OnPane l -> _.rect <$> A.find (\p -> p.lane == l) rs
  let f = if target == OnBoard then 1.0 / 3.0 else 0.5
  pure case edge of
    EdgeLeft -> r { w = r.w * f }
    EdgeRight -> r { x = r.x + r.w * (1.0 - f), w = r.w * f }
    EdgeTop -> r { h = r.h * f }
    EdgeBottom -> r { y = r.y + r.h * (1.0 - f), h = r.h * f }

-- ---------------------------------------------------------------- migration and saving

-- | The default and the migration from board.lanes: one row of the shown lanes in his order, each as wide as the lanes
-- | drew it at this window width (Chat's 400 px, his dragged widths). Hidden lanes get no home (they come back on the
-- | right). `lanes`: every lane the board knows (a shown Jira gets its place before the bridge has said it has Jira).
fromLanes :: Number -> Layout -> Array Lane -> Dock
fromLanes width layout lanes =
  let
    shown = shownLanes layout lanes
    ws = widths layout (room width 0.0 (length shown)) shown
    kids = map (\(Tuple l w) -> { weight: w, tree: Leaf l }) (zip shown ws)
  in
    { tree: case kids of
        [] -> Nothing
        [ k ] -> Just k.tree
        _ -> Just (normalise (Split Row kids))
    , homes: M.empty
    }

-- | { v: 1, tree, homes }: a leaf is its lane's slug; a split { s: "row" | "col", kids: [{ w, t }] }; a home
-- | { at: [slugs], edge, w }.
encode :: Dock -> String
encode d = stringify $ fromObject $ O.fromFoldable
  ( [ Tuple "v" (fromNumber 1.0) ]
      <> maybe [] (\t -> [ Tuple "tree" (enc t) ]) d.tree
      <> [ Tuple "homes" (fromObject (O.fromFoldable (map (\(Tuple l h) -> Tuple (laneSlug l) (encHome h)) (M.toUnfoldable d.homes :: Array (Tuple Lane Home))))) ]
  )
  where
  enc = case _ of
    Leaf l -> fromString (laneSlug l)
    Split ax ks -> fromObject (O.fromFoldable [ Tuple "s" (fromString (if ax == Row then "row" else "col")), Tuple "kids" (fromArray (map (\k -> fromObject (O.fromFoldable [ Tuple "w" (fromNumber k.weight), Tuple "t" (enc k.tree) ])) ks)) ])
  encHome h = fromObject (O.fromFoldable [ Tuple "at" (fromArray (map (fromString <<< laneSlug) h.at)), Tuple "edge" (fromString (edgeSlug h.edge)), Tuple "w" (fromNumber h.weight) ])

-- | Read board.dock. Not JSON, not v 1, deeper than 8, or no lane in it: Nothing (the caller migrates). Unknown and
-- | repeated lanes dropped, bad weights made equal, then normalised.
decode :: Maybe String -> Maybe Dock
decode text = do
  s <- text
  j <- parse s
  o <- toObject j
  v <- O.lookup "v" o >>= toNumber
  if v /= 1.0 then Nothing else pure unit
  tj <- O.lookup "tree" o
  if depthOf tj > 8 then Nothing else pure unit
  raw <- dec 0 tj
  t <- dedupe raw
  let
    hs = fromMaybe O.empty (O.lookup "homes" o >>= toObject)
    open = lanesOf t
    homes = M.fromFoldable (mapMaybe (\(Tuple k hv) -> parseLane k >>= \l -> if elem l open then Nothing else Tuple l <$> decHome hv) (O.toUnfoldable hs :: Array (Tuple String Json)))
  pure { tree: Just (normalise t), homes }
  where
  dec :: Int -> Json -> Maybe Tree
  dec depth jv
    | depth > 8 = Nothing
    | Just l <- toString jv >>= parseLane = Just (Leaf l)
    | otherwise = do
        so <- toObject jv
        ax <- O.lookup "s" so >>= toString >>= case _ of
          "row" -> Just Row
          "col" -> Just Col
          _ -> Nothing
        ks <- O.lookup "kids" so >>= toArray
        let
          kids = mapMaybe
            ( \kv -> do
                ko <- toObject kv
                kt <- O.lookup "t" ko >>= dec (depth + 1)
                pure { weight: fromMaybe 0.0 (O.lookup "w" ko >>= toNumber), tree: kt }
            )
            ks
        norm (Split ax kids)

  -- how deep the saved splits nest (a leaf 0): over 8 refuses the whole tree
  depthOf :: Json -> Int
  depthOf jv = case toObject jv >>= O.lookup "kids" >>= toArray of
    Just ks -> 1 + foldl max 0 (map (\kv -> maybe 0 depthOf (toObject kv >>= O.lookup "t")) ks)
    Nothing -> 0
  decHome hv = do
    ho <- toObject hv
    edge <- O.lookup "edge" ho >>= toString >>= parseEdge
    let
      at = mapMaybe (\x -> toString x >>= parseLane) (fromMaybe [] (O.lookup "at" ho >>= toArray))
      w0 = fromMaybe 0.25 (O.lookup "w" ho >>= toNumber)
    pure { at, edge, weight: if isFinite w0 && w0 > 0.0 && w0 < 1.0 then w0 else 0.25 }

-- | Each lane once (the first kept).
dedupe :: Tree -> Maybe Tree
dedupe t0 = norm (snd (go [] t0))
  where
  go seen = case _ of
    Leaf l -> if elem l seen then Tuple seen (Split Row []) else Tuple (snoc seen l) (Leaf l)
    Split ax ks ->
      let
        step acc k = let Tuple s2 t2 = go acc.seen k.tree in { seen: s2, out: snoc acc.out { weight: k.weight, tree: t2 } }
        r = foldl step { seen, out: [] } ks
      in
        Tuple r.seen (Split ax r.out)

-- ---------------------------------------------------------------- helpers

sum :: Array Number -> Number
sum = foldl (+) 0.0
