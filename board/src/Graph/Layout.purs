-- | Where every box and arrow of the to-do graph goes: a port of the app's TodoGraphLayout
-- | (swift/Sources/BridgeChat/TodoGraph.swift, as at the build commit), so the board and the app draw the same picture.
-- | tests/fixtures/graph-layout.json pins it: both suites assert every box, every line's points, the crossings and the
-- | size. Keep each step in the Swift order; every comparison is on ASCII ids and (barycenter, old index) pairs as there.
module Graph.Layout
  ( Rect
  , Point
  , Line
  , Layout
  , boxW
  , boxH
  , gapX
  , gapY
  , margin
  , loneHeader
  , make
  , makeGrouped
  , makeOrdered
  , makeRanked
  , loneSub
  , rank
  , roundAway
  ) where

import Prelude

import Data.Array (catMaybes, concat, cons, filter, foldl, index, length, mapWithIndex, modifyAt, range, reverse, snoc, sortBy, unsafeIndex, updateAt)
import Data.Array as A
import Data.Foldable (maximum, minimum, sum)
import Data.Int (ceil, floor, toNumber)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.Number (round)
import Data.Number as N
import Data.Set (Set)
import Data.Set as S
import Data.String (length) as Str
import Data.String.CodeUnits (fromCharArray)
import Data.Tuple (Tuple(..), snd)
import Partial.Unsafe (unsafePartial)
import Data.Unfoldable (replicate)
import Bridge.Types.Graph (Edge, Graph, Node, isBlocked)

type Rect = { x :: Number, y :: Number, w :: Number, h :: Number }
type Point = { x :: Number, y :: Number }
type Line = { from :: String, to :: String, points :: Array Point, done :: Boolean, problem :: Boolean, back :: Boolean }
type Layout =
  { boxes :: Map String Rect
  , lines :: Array Line
  , lone :: Array String
  , loneHeaderY :: Maybe Number
  , loneGroups :: Array { key :: Int, y :: Number }
  , size :: { w :: Number, h :: Number }
  , crossings :: Int
  }

boxW :: Number
boxW = 188.0

boxH :: Number
boxH = 72.0

gapX :: Number
gapX = 24.0

gapY :: Number
gapY = 56.0

partGap :: Number
partGap = 44.0

margin :: Number
margin = 16.0

loneHeader :: Number
loneHeader = 36.0

slotW :: Number
slotW = 14.0

-- | Swift's `.rounded()`: to nearest, a half away from zero (Math.round sends -2.5 to -2).
roundAway :: Number -> Number
roundAway v = if v < 0.0 then negate (round (negate v)) else round v

-- | [a, b): empty when b <= a (PureScript's `range` counts down instead).
upto :: Int -> Int -> Array Int
upto a b = if b <= a then [] else range a (b - 1)

pad :: Int -> Int -> String
pad n v = let s = show v in fromCharArray (replicate (n - Str.length s) '0') <> s

-- | Ready (and done) first, then blocked; then the step; then to-dos by number, others by id.
rank :: Node -> String
rank n =
  (if isBlocked n then "1" else "0")
    <> pad 5 (fromMaybe 99999 n.order)
    <> case n.todo of
      Just t -> "t" <> pad 9 t
      Nothing -> "x" <> n.id

empty :: Layout
empty = { boxes: M.empty, lines: [], lone: [], loneHeaderY: Nothing, loneGroups: [], size: { w: 0.0, h: 0.0 }, crossings: 0 }

type Part = { boxes :: Array (Tuple String Rect), lines :: Array Line, w :: Number, h :: Number, crossings :: Int }

-- | `room`: the width the window has for the drawing (0: parts stacked); it also sets how many lone boxes go in a grid
-- | row, else `columns`.
make :: Graph -> Int -> Number -> Layout
make g columns room = makeGrouped g columns room (const 0)

-- | The height of a lone group's small heading.
loneSub :: Number
loneSub = 24.0

-- | #2032: `make`, with the lone boxes (rows with no edges) split by `group` when it gives more than one value among
-- | them: each group, in ascending key order, gets a small heading (`loneGroups`: its key and y) and its own grid
-- | under it, in rank order. One group (or `const 0`): the single grid `make` always drew, `loneGroups` empty.
makeGrouped :: Graph -> Int -> Number -> (Node -> Int) -> Layout
makeGrouped = build false

-- | Story #399 (the Plan's graph): `make`, keeping the given order. Inside each row the boxes stay in rank order (no
-- | sweeps to cut crossings: a few crossings cost less than an order that lies), and the linked boxes are one drawing
-- | (not a part per connected group side by side), so each row runs left to right across the whole width in order. Not in the Swift app (tests/fixtures/graph-layout.json pins `make` only).
makeOrdered :: Graph -> Int -> Number -> Layout
makeOrdered g columns room = build true g columns room (const 0)

build :: Boolean -> Graph -> Int -> Number -> (Node -> Int) -> Layout
build ordered g columns room group
  | A.null g.nodes = empty
  | otherwise =
      let
        nodes = sortBy (\a b -> compare (rank a) (rank b)) g.nodes
        ids = S.fromFoldable (map _.id nodes)
        edges = (foldl dedupe { seen: S.empty, out: [] } g.edges).out
        dedupe acc e =
          let
            k = e.from <> "\x01" <> e.to
          in
            if e.from /= e.to && S.member e.from ids && S.member e.to ids && not (S.member k acc.seen) then { seen: S.insert k acc.seen, out: snoc acc.out e }
            else acc
        linked = S.fromFoldable (concat (map (\e -> [ e.from, e.to ]) edges))
        byId = foldl (\m n -> if M.member n.id m then m else M.insert n.id n m) M.empty nodes
        rankOf id = maybe' (M.lookup id byId)
        maybe' = case _ of
          Just n -> rank n
          Nothing -> ""
        -- connected parts (union-find), each listed in rank order; the biggest part first
        linkedNodes = filter (\n -> S.member n.id linked) nodes
        parent0 = M.fromFoldable (map (\n -> Tuple n.id n.id) linkedNodes)
        parent = foldl union parent0 edges
        union p e =
          let
            a = find p e.from
            b = find p e.to
          in
            if a == b then p else if rankOf a < rankOf b then M.insert b a p else M.insert a b p
        grouped = foldl
          ( \acc n ->
              let
                r = find parent n.id
              in
                case M.lookup r acc.partOf of
                  Just i -> acc { parts = fromMaybe acc.parts (modifyAt i (\xs -> snoc xs n.id) acc.parts) }
                  Nothing -> { partOf: M.insert r (length acc.parts) acc.partOf, parts: snoc acc.parts [ n.id ] }
          )
          { parts: [], partOf: M.empty }
          linkedNodes
        -- ordered: one drawing for every linked box, so a row is one row across the whole width, in order
        parts = if ordered then (if A.null linkedNodes then [] else [ map _.id linkedNodes ]) else map snd (sortBy (\(Tuple i a) (Tuple j b) -> if length a /= length b then compare (length b) (length a) else compare i j) (mapWithIndex Tuple grouped.parts))
        rs = map (\part -> let set = S.fromFoldable part in layoutPart ordered Nothing part (filter (\e -> S.member e.from set) edges) byId) parts
        -- parts side by side while they fit `room` (a wide window), else stacked (a phone); each row of parts centred in the widest
        rowsAcc = foldl
          ( \acc (Tuple i r) -> case A.last acc.rows of
              Just lastRow | not (A.null lastRow) && room > 0.0 && acc.rowW + partGap + r.w <= room ->
                { rows: fromMaybe acc.rows (modifyAt (length acc.rows - 1) (\xs -> snoc xs i) acc.rows), rowW: acc.rowW + partGap + r.w }
              _ -> { rows: snoc acc.rows [ i ], rowW: r.w }
          )
          { rows: [], rowW: 0.0 }
          (mapWithIndex Tuple rs)
        rows = rowsAcc.rows
        partAt i = fromMaybe { boxes: [], lines: [], w: 0.0, h: 0.0, crossings: 0 } (index rs i)
        widthOf row = sum (map (\i -> (partAt i).w) row) + toNumber (max 0 (length row - 1)) * partGap
        width0 = fromMaybe 0.0 (maximum (map widthOf rows))
        placed = foldl
          ( \acc row ->
              let
                inner = foldl
                  ( \a i ->
                      let
                        r = partAt i
                      in
                        { x: a.x + r.w + partGap
                        , h: max a.h r.h
                        , boxes: foldl (\m (Tuple id f) -> M.insert id (f { x = f.x + a.x, y = f.y + acc.y }) m) a.boxes r.boxes
                        , lines: a.lines <> map (\l -> l { points = map (\p -> { x: p.x + a.x, y: p.y + acc.y }) l.points }) r.lines
                        , crossings: a.crossings + r.crossings
                        }
                  )
                  { x: margin + roundAway ((width0 - widthOf row) / 2.0), h: 0.0, boxes: acc.boxes, lines: acc.lines, crossings: acc.crossings }
                  row
              in
                { y: acc.y + inner.h + partGap, boxes: inner.boxes, lines: inner.lines, crossings: inner.crossings }
          )
          { y: margin, boxes: M.empty, lines: [], crossings: 0 }
          rows
        y1 = if A.null rows then placed.y else placed.y + gapY / 2.0 - partGap
        loneNodes = filter (\n -> not (S.member n.id linked)) nodes
        keys = A.nub (sortBy compare (map group loneNodes))
        grouped' = A.length keys > 1
        lone = if grouped' then concat (map (\k -> map _.id (filter (\n -> group n == k) loneNodes)) keys) else map _.id loneNodes
        cols = if room > 0.0 then max 1 (floor ((room + gapX) / (boxW + gapX))) else max 1 columns
        top = y1 + loneHeader
        -- each group's heading y, grid top and members
        gs = (foldl (\acc k -> let ids = map _.id (filter (\n -> group n == k) loneNodes) in { y: acc.y + loneSub + toNumber ((length ids + cols - 1) / cols) * (boxH + gapX), out: snoc acc.out { key: k, y: acc.y, ids } }) { y: top, out: [] } keys)
        loneBoxes =
          if grouped' then foldl (\m gr -> foldl (\m2 (Tuple i id) -> M.insert id { x: margin + toNumber (i `mod` cols) * (boxW + gapX), y: gr.y + loneSub + toNumber (i / cols) * (boxH + gapX), w: boxW, h: boxH } m2) m (mapWithIndex Tuple gr.ids)) placed.boxes gs.out
          else foldl
            (\m (Tuple i id) -> M.insert id { x: margin + toNumber (i `mod` cols) * (boxW + gapX), y: top + toNumber (i / cols) * (boxH + gapX), w: boxW, h: boxH } m)
            placed.boxes
            (mapWithIndex Tuple lone)
        loneRows = (length lone + cols - 1) / cols
        hasLone = not (A.null lone)
        width = if hasLone then max width0 (toNumber (min cols (length lone)) * (boxW + gapX) - gapX) else width0
        y2 =
          if hasLone && grouped' then gs.y - gapX + margin
          else if hasLone then top + toNumber loneRows * (boxH + gapX) - gapX + margin
          else if not (A.null parts) then y1 + margin - gapY / 2.0
          else y1
      in
        { boxes: if hasLone then loneBoxes else placed.boxes
        , lines: placed.lines
        , lone
        , loneHeaderY: if hasLone then Just y1 else Nothing
        , loneGroups: if grouped' then map (\gr -> { key: gr.key, y: gr.y }) gs.out else []
        , size: { w: N.ceil (width + 2.0 * margin), h: N.ceil y2 }
        , crossings: placed.crossings
        }
      where
      find p x = case M.lookup x p of
        Just q | q /= x -> find p q
        _ -> x

-- | To-do #1928 (the Jira graph; the app does not draw it, so tests/fixtures/graph-layout.json does not pin it): every
-- | box in one drawing, its row given by `ranks` (0 at the top; a box it does not name: 0), not by the longest path,
-- | and no grid of boxes with no link: a box free to start is in the top row whatever else. An arrow that goes up or
-- | stays in its row is drawn as a back arrow. Ordering inside a row and the x placement are `make`'s, but the top row
-- | is packed from the left edge.
makeRanked :: Graph -> Map String Int -> Layout
makeRanked g ranks
  | A.null g.nodes = empty
  | otherwise =
      let
        nodes = sortBy (\a b -> compare (rank a) (rank b)) g.nodes
        ids = S.fromFoldable (map _.id nodes)
        edges = (foldl dedupe { seen: S.empty, out: [] } g.edges).out
        dedupe acc e =
          let
            k = e.from <> "\x01" <> e.to
          in
            if e.from /= e.to && S.member e.from ids && S.member e.to ids && not (S.member k acc.seen) then { seen: S.insert k acc.seen, out: snoc acc.out e }
            else acc
        byId = foldl (\m n -> if M.member n.id m then m else M.insert n.id n m) M.empty nodes
        part = A.nub (map _.id nodes)
        r = layoutPart false (Just ranks) part edges byId
        -- the top row packed from the left, in the order the layout gave it: every story free to start side by side,
        -- the first screen shows as many as fit (no hunting sideways for the next one)
        -- (its nodes' `order` first: the Jira graph puts stories not started before ones in progress)
        orderOf id = maybe 99999 (\n -> fromMaybe 99999 n.order) (M.lookup id byId)
        -- a box with a visible arrow (it blocks one or waits on one) goes before one with none, which sits at the right end
        linkedIds = S.fromFoldable (concat (map (\e -> [ e.from, e.to ]) edges))
        isolated id = if S.member id linkedIds then 0 else 1
        topIds = map (\(Tuple id _) -> id) (sortBy (\(Tuple a f) (Tuple b g) -> compare (Tuple (isolated a) (Tuple (orderOf a) f.x)) (Tuple (isolated b) (Tuple (orderOf b) g.x))) (filter (\(Tuple _ f) -> f.y == 0.0) r.boxes))
        topX = M.fromFoldable (mapWithIndex (\i id -> Tuple id (toNumber i * (boxW + gapX))) topIds)
        boxes0 = map (\(Tuple id f) -> Tuple id (case M.lookup id topX of
          Just x -> f { x = x }
          Nothing -> f)) r.boxes
        mid id = (\x -> x + boxW / 2.0) <$> M.lookup id topX
        moveEnds l =
          let
            pts = case mid l.from, A.uncons l.points of
              Just x, Just { head, tail } -> cons (head { x = x }) tail
              _, _ -> l.points
            pts' = case (if l.back then mid l.to else Nothing), A.unsnoc pts of
              Just x, Just { init, last } -> snoc init (last { x = x })
              _, _ -> pts
          in
            l { points = pts' }
        w = max r.w (toNumber (length topIds) * (boxW + gapX) - gapX)
        shift p = { x: p.x + margin, y: p.y + margin }
      in
        { boxes: M.fromFoldable (map (\(Tuple id f) -> Tuple id (f { x = f.x + margin, y = f.y + margin })) boxes0)
        , lines: map (\l -> let l' = moveEnds l in l' { points = map shift l'.points }) r.lines
        , lone: []
        , loneHeaderY: Nothing
        , loneGroups: []
        , size: { w: N.ceil (w + 2.0 * margin), h: N.ceil (r.h + 2.0 * margin) }
        , crossings: r.crossings
        }

type DState = { layer :: Map String Int, visiting :: Set String }

-- | `fixed`: each box's layer given (makeRanked), else the longest path from the part's sources.
-- | `ordered` (story #399, the Plan graph): keep the given order inside each row, no crossing sweeps.
layoutPart :: Boolean -> Maybe (Map String Int) -> Array String -> Array Edge -> Map String Node -> Part
layoutPart ordered fixed part edges byId =
  let
    -- layers: longest path from the part's sources; a loop is cut where it closes (visited set)
    preds = foldl (\m e -> M.alter (\v -> Just (snoc (fromMaybe [] v) e.from)) e.to m) M.empty edges

    depth :: String -> DState -> Tuple Int DState
    depth id st = case M.lookup id st.layer of
      Just l -> Tuple l st
      Nothing
        | S.member id st.visiting -> Tuple (-1) st
        | otherwise ->
            let
              st1 = st { visiting = S.insert id st.visiting }
              Tuple d st2 = foldl
                (\(Tuple d0 s) p -> let Tuple x s' = depth p s in Tuple (if x >= 0 then max d0 (x + 1) else d0) s')
                (Tuple 0 st1)
                (fromMaybe [] (M.lookup id preds))
            in
              Tuple d (st2 { visiting = S.delete id st2.visiting, layer = M.insert id d st2.layer })
    layer = case fixed of
      Just given -> M.fromFoldable (map (\id -> Tuple id (max 0 (fromMaybe 0 (M.lookup id given)))) part)
      Nothing -> (foldl (\st id -> snd (depth id st)) { layer: M.empty, visiting: S.empty } part).layer
    layerOf s = fromMaybe 0 (M.lookup s layer)
    count = fromMaybe 0 (maximum (M.values layer)) + 1
    -- slots: the boxes plus a bend slot per layer an arrow passes through
    layers0 = foldl (\ls id -> fromMaybe ls (modifyAt (layerOf id) (\xs -> snoc xs id) ls)) (replicate count []) part
    routed = foldl
      ( \acc (Tuple i e) ->
          let
            a = layerOf e.from
            b = layerOf e.to
          in
            if b <= a then acc { routes = snoc acc.routes { e, bends: [], back: true } }
            else
              let
                slots = map (\k -> Tuple k ("~" <> show i <> "~" <> show k)) (if b - a > 1 then upto (a + 1) b else [])
                chain = [ e.from ] <> map snd slots <> [ e.to ]
              in
                { layers: foldl (\ls (Tuple k s) -> fromMaybe ls (modifyAt k (\xs -> snoc xs s) ls)) acc.layers slots
                , slotLayer: foldl (\m (Tuple k s) -> M.insert s k m) acc.slotLayer slots
                , segs: acc.segs <> map (\j -> Tuple (at chain j) (at chain (j + 1))) (upto 0 (length chain - 1))
                , routes: snoc acc.routes { e, bends: map snd slots, back: false }
                }
      )
      { layers: layers0, slotLayer: layer, segs: [], routes: [] }
      (mapWithIndex Tuple edges)
    slotLayer = routed.slotLayer
    segs = routed.segs
    up = foldl (\m (Tuple a b) -> M.alter (\v -> Just (snoc (fromMaybe [] v) a)) b m) M.empty segs
    down = foldl (\m (Tuple a b) -> M.alter (\v -> Just (snoc (fromMaybe [] v) b)) a m) M.empty segs
    -- order: rank first (bend slots after their source's place), then barycenter sweeps; the fewest crossings wins
    key s = case M.lookup s byId of
      Just n -> rank n
      Nothing -> "~" <> s
    posOf ls = foldl (\m l -> foldl (\m2 (Tuple i s) -> M.insert s (toNumber i) m2) m (mapWithIndex Tuple l)) M.empty ls
    sorted0 = map (sortBy (\a b -> compare (key a) (key b))) routed.layers
    cross pos =
      sum $ map
        ( \li ->
            let
              ps = map (\(Tuple a b) -> Tuple (get pos a) (get pos b)) (filter (\(Tuple a _) -> M.lookup a slotLayer == Just li) segs)
              n = length ps
            in
              sum $ map (\i -> length (filter (\j -> let Tuple a b = at ps i in let Tuple c d = at ps j in (a - c) * (b - d) < 0.0) (upto (i + 1) (max (i + 1) n)))) (upto 0 n)
        )
        (upto 0 (max 0 (count - 1)))
    sweep st it =
      if st.bestN <= 0 then st
      else
        let
          downward = it `mod` 2 == 0
          order = if downward then upto 1 (max 1 count) else reverse (upto 0 (max 0 (count - 1)))
          nb = if downward then up else down
          step s0 li =
            let
              l = fromMaybe [] (index s0.layers li)
              keyed = mapWithIndex
                ( \i s ->
                    let
                      ns = fromMaybe [] (M.lookup s nb)
                    in
                      { s, b: if A.null ns then fromMaybe 0.0 (M.lookup s s0.pos) else foldl (\acc x -> acc + fromMaybe 0.0 (M.lookup x s0.pos)) 0.0 ns / toNumber (length ns), i }
                )
                l
              l' = map _.s (sortBy (\p q -> if p.b /= q.b then compare p.b q.b else compare p.i q.i) keyed)
            in
              { layers: fromMaybe s0.layers (updateAt li l' s0.layers), pos: foldl (\m (Tuple i s) -> M.insert s (toNumber i) m) s0.pos (mapWithIndex Tuple l') }
          after = foldl step { layers: st.layers, pos: st.pos } order
          n = cross after.pos
        in
          if n < st.bestN then { layers: after.layers, pos: after.pos, best: after.layers, bestN: n } else st { layers = after.layers, pos = after.pos }
    pos0 = posOf sorted0
    swept = if ordered then { layers: sorted0, pos: pos0, best: sorted0, bestN: cross pos0 } else foldl sweep { layers: sorted0, pos: pos0, best: sorted0, bestN: cross pos0 } (upto 0 8)
    layers = swept.best
    -- x: packed, then pulled toward the middle of what each waits on (down) and what waits on it (up), order and
    -- spacing kept: the mean of a left-packed and a right-packed placement keeps both
    w s = if M.member s byId then boxW else slotW
    x0 = foldl (\m l -> (foldl (\acc s -> { at: acc.at + w s + gapX, m: M.insert s (acc.at + w s / 2.0) acc.m }) { at: 0.0, m } l).m) M.empty layers
    place l want xm =
      if A.null l then xm
      else
        let
          gap i = w (at l (i - 1)) / 2.0 + gapX + w (at l i) / 2.0
          wants = map (\s -> fromMaybe 0.0 (M.lookup s want)) l
          n = length l
          a = foldl (\acc i -> fromMaybe acc (updateAt i (max (at acc i) (at acc (i - 1) + gap i)) acc)) wants (upto 1 n)
          b = foldl (\acc i -> fromMaybe acc (updateAt i (min (at acc i) (at acc (i + 1) - gap (i + 1))) acc)) wants (reverse (upto 0 (n - 1)))
        in
          foldl (\m (Tuple i s) -> M.insert s (roundAway ((at a i + at b i) / 2.0)) m) xm (mapWithIndex Tuple l)
    pass xm p =
      let
        downward = p `mod` 2 == 0
        order = if downward then upto 0 count else reverse (upto 0 count)
        nb = if downward then up else down
      in
        foldl
          ( \m li ->
              let
                l = fromMaybe [] (index layers li)
                want = foldl
                  ( \wm s ->
                      let
                        ns = fromMaybe [] (M.lookup s nb)
                      in
                        M.insert s (if A.null ns then get m s else foldl (\acc q -> acc + get m q) 0.0 ns / toNumber (length ns)) wm
                  )
                  M.empty
                  l
              in
                place l want m
          )
          xm
          order
    x1 = foldl pass x0 (upto 0 4)
    allSlots = concat layers
    lo = fromMaybe 0.0 (minimum (map (\s -> get x1 s - w s / 2.0) allSlots))
    x = map (\v -> v - lo) x1
    hi = fromMaybe 0.0 (maximum (map (\s -> get x s + w s / 2.0) allSlots))
    top k = toNumber k * (boxH + gapY)
    boxes = catMaybes (concat (map (map (\s -> if M.member s byId then Just (Tuple s { x: get x s - boxW / 2.0, y: top (layerOf s), w: boxW, h: boxH }) else Nothing)) layers))
    lines = map
      ( \r ->
          let
            a = { x: get x r.e.from, y: top (layerOf r.e.from) + boxH }
            b = { x: get x r.e.to, y: top (layerOf r.e.to) }
            mids = map (\s -> { x: get x s, y: top (fromMaybe 0 (M.lookup s slotLayer)) + boxH / 2.0 }) r.bends
          in
            { from: r.e.from, to: r.e.to, points: cons a mids <> [ b ], done: r.e.done, problem: r.e.problem, back: r.back }
      )
      routed.routes
  in
    { boxes, lines, w: hi, h: top (count - 1) + boxH, crossings: swept.bestN }
  where
  get m s = fromMaybe 0.0 (M.lookup s m)

  at :: forall a. Array a -> Int -> a
  at xs i = case index xs i of
    Just v -> v
    Nothing -> unsafePartial (unsafeIndex xs i) -- never reached: every index above is in range
