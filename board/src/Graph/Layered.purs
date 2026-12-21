-- | To-do #1940 (the Jira graph; the app does not draw it, so tests/fixtures/graph-layout.json does not pin it): a
-- | layered (Sugiyama) drawing whose arrows run as straight down as they can.
-- |
-- | 1. Rows are given (`ranks`: 0 at the top, a story free to start; a box it does not name: 0). An arrow that goes up
-- |    or stays in its row is a back arrow (a curve), left out of the steps below.
-- | 2. A box with no arrow at all goes in a compact grid under the drawing ("No links"), not in the top row.
-- | 3. Each connected group of boxes is drawn on its own, side by side (the biggest first), so groups never cross.
-- | 4. An arrow that skips rows gets a bend slot in each row it passes, so it runs between the boxes.
-- | 5. Crossings: each row sorted by the median place of its neighbours in the row above (sweeping down) or below
-- |    (sweeping up), 24 sweeps, each followed by swapping neighbours in a row while that crosses fewer arrows; the
-- |    order with the fewest crossings wins.
-- | 6. Places: priority placement. Row by row, each box moves to the median x of its neighbours in the row before;
-- |    bend slots go first (they keep a long arrow straight), then boxes with more arrows; one can push a box of lower
-- |    priority aside but never one of higher. Seven passes, down then up, ending down, so most arrows are vertical.
module Graph.Layered
  ( makeRanked
  , makeRankedIn
  , gridCols
  , gridColsIn
  ) where

import Prelude

import Bridge.Types.Graph (Edge, Graph)
import Data.Array (concat, cons, filter, foldl, index, length, mapWithIndex, range, reverse, snoc, sortBy, unsafeIndex, updateAt)
import Data.Array as A
import Data.Foldable (maximum, minimum, sum)
import Data.Int (ceil, floor, toNumber)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Number as N
import Data.Set as S
import Data.Tuple (Tuple(..), snd)
import Graph.Layout (Layout, Line, Rect, boxH, boxW, gapX, gapY, loneHeader, margin, rank, roundAway)
import Partial.Unsafe (unsafePartial)

partGap :: Number
partGap = 44.0

slotW :: Number
slotW = 14.0

-- | [a, b): empty when b <= a.
upto :: Int -> Int -> Array Int
upto a b = if b <= a then [] else range a (b - 1)

-- | How many columns the grid of boxes with no link gets: about the drawing's width, 4 to 6 (one row of 15 meant
-- | panning 3000 px sideways at 100%), then evened out so the last row is not a stub (15: 3 rows of 5, not 6, 6, 3).
gridCols :: Number -> Int -> Int
gridCols graphW n
  | n <= 0 = 1
  | otherwise =
      let
        fit = min n (max 4 (min 6 (floor ((graphW + gapX) / (boxW + gapX)))))
        rows = ceil (toNumber n / toNumber fit)
      in
        ceil (toNumber n / toNumber rows)

-- | Story #428: the grid's columns in a room `room` wide (an epic's frame in a lane or on a phone): as many as fit
-- | the room or the drawing over it, 1 to 6, evened out the same way.
gridColsIn :: Number -> Number -> Int -> Int
gridColsIn room graphW n
  | n <= 0 = 1
  | otherwise =
      let
        fitsIn w = floor ((w + gapX) / (boxW + gapX))
        fit = min n (max 1 (min 6 (max (fitsIn (room - 2.0 * margin)) (fitsIn graphW))))
        rows = ceil (toNumber n / toNumber fit)
      in
        ceil (toNumber n / toNumber rows)

type Comp = { boxes :: Array (Tuple String Rect), lines :: Array Line, w :: Number, crossings :: Int }

makeRanked :: Graph -> Map String Int -> Layout
makeRanked = makeRankedIn 0.0

-- | Story #428: makeRanked with the grid of boxes with no link fitted to `room` (0: the drawing's width, 4 to 6).
makeRankedIn :: Number -> Graph -> Map String Int -> Layout
makeRankedIn room g ranks
  | A.null g.nodes = { boxes: M.empty, lines: [], lone: [], loneHeaderY: Nothing, loneGroups: [], size: { w: 0.0, h: 0.0 }, crossings: 0 }
  | otherwise =
      let
        nodes = sortBy (\a b -> compare (rank a) (rank b)) g.nodes
        order = A.nub (map _.id nodes)
        ids = S.fromFoldable order
        edges = (foldl dedupe { seen: S.empty, out: [] } g.edges).out
        dedupe acc e =
          let
            k = e.from <> "\x01" <> e.to
          in
            if e.from /= e.to && S.member e.from ids && S.member e.to ids && not (S.member k acc.seen) then { seen: S.insert k acc.seen, out: snoc acc.out e }
            else acc
        layerOf id = max 0 (fromMaybe 0 (M.lookup id ranks))
        linkedSet = S.fromFoldable (concat (map (\e -> [ e.from, e.to ]) edges))
        linked = filter (\id -> S.member id linkedSet) order
        lone = filter (\id -> not (S.member id linkedSet)) order
        laid = map (\c -> let s = S.fromFoldable c in layoutComp layerOf c (filter (\e -> S.member e.from s) edges)) (components linked edges)
        placed = foldl
          ( \acc c ->
              { x: acc.x + c.w + partGap
              , boxes: acc.boxes <> map (\(Tuple id r) -> Tuple id (r { x = r.x + acc.x })) c.boxes
              , lines: acc.lines <> map (\l -> l { points = map (\p -> p { x = p.x + acc.x }) l.points }) c.lines
              , crossings: acc.crossings + c.crossings
              }
          )
          { x: 0.0, boxes: [], lines: [], crossings: 0 }
          laid
        graphW = if A.null laid then 0.0 else placed.x - partGap
        graphH = if A.null linked then 0.0 else rowY (fromMaybe 0 (maximum (map layerOf linked))) + boxH
        cols = if room > 0.0 then gridColsIn room graphW (length lone) else gridCols graphW (length lone)
        headY = if A.null linked then 0.0 else graphH + gapY / 2.0
        -- #2046: in a frame (a room given) the grid has no heading over it, so no room is kept for one
        gridTop = headY + (if room > 0.0 then 0.0 else loneHeader)
        loneBoxes = mapWithIndex (\i id -> Tuple id { x: toNumber (i `mod` cols) * (boxW + gapX), y: gridTop + toNumber (i / cols) * (boxH + gapX), w: boxW, h: boxH }) lone
        rows = (length lone + cols - 1) / cols
        gridW = if A.null lone then 0.0 else toNumber (min cols (length lone)) * (boxW + gapX) - gapX
        h = if A.null lone then graphH else gridTop + toNumber rows * (boxH + gapX) - gapX
      in
        { boxes: M.fromFoldable (map (\(Tuple id r) -> Tuple id (r { x = r.x + margin, y = r.y + margin })) (placed.boxes <> loneBoxes))
        , lines: map (\l -> l { points = map (\p -> { x: p.x + margin, y: p.y + margin }) l.points }) placed.lines
        , lone
        , loneHeaderY: if A.null lone then Nothing else Just (headY + margin)
        , loneGroups: []
        , size: { w: N.ceil (max graphW gridW + 2.0 * margin), h: N.ceil (h + 2.0 * margin) }
        , crossings: placed.crossings
        }

rowY :: Int -> Number
rowY k = toNumber k * (boxH + gapY)

-- | The connected groups, each in the given order; the biggest first (then the one whose first box comes first).
components :: Array String -> Array Edge -> Array (Array String)
components order edges =
  let
    adj = foldl (\m e -> M.insertWith (<>) e.to [ e.from ] (M.insertWith (<>) e.from [ e.to ] m)) M.empty edges
    reach seen0 start =
      let
        go st = case A.uncons st.todo of
          Nothing -> st
          Just { head, tail } ->
            let
              next = filter (\n -> not (S.member n st.seen)) (fromMaybe [] (M.lookup head adj))
            in
              go { seen: foldl (flip S.insert) st.seen next, todo: tail <> next }
      in
        (go { seen: S.insert start seen0, todo: [ start ] }).seen
    grouped = foldl
      ( \acc id ->
          if S.member id acc.seen then acc
          else
            let
              s = reach acc.seen id
              fresh = S.difference s acc.seen
            in
              { seen: s, groups: snoc acc.groups (filter (\x -> S.member x fresh) order) }
      )
      { seen: S.empty, groups: [] }
      order
  in
    map snd (sortBy (\(Tuple i a) (Tuple j b) -> compare (length b) (length a) <> compare i j) (mapWithIndex Tuple grouped.groups))

layoutComp :: (String -> Int) -> Array String -> Array Edge -> Comp
layoutComp layerOf part edges =
  let
    boxSet = S.fromFoldable part
    isBox s = S.member s boxSet
    routed = foldl
      ( \acc (Tuple i e) ->
          let
            a = layerOf e.from
            b = layerOf e.to
          in
            if b <= a then acc { routes = snoc acc.routes { e, bends: [], back: true } }
            else
              let
                slots = map (\k -> Tuple k ("~" <> show i <> "~" <> show k)) (upto (a + 1) b)
                chain = [ e.from ] <> map snd slots <> [ e.to ]
              in
                acc
                  { slotLayer = foldl (\m (Tuple k s) -> M.insert s k m) acc.slotLayer slots
                  , slots = acc.slots <> map snd slots
                  , segs = acc.segs <> map (\j -> Tuple (at chain j) (at chain (j + 1))) (upto 0 (length chain - 1))
                  , routes = snoc acc.routes { e, bends: map snd slots, back: false }
                  }
      )
      { slotLayer: M.empty, slots: [], segs: [], routes: [] }
      (mapWithIndex Tuple edges)
    layerOfS s = case M.lookup s routed.slotLayer of
      Just k -> k
      Nothing -> layerOf s
    all = part <> routed.slots
    count = fromMaybe 0 (maximum (map layerOfS all)) + 1
    layers0 = foldl (\ls s -> fromMaybe ls (A.modifyAt (layerOfS s) (\xs -> snoc xs s) ls)) (A.replicate count []) all
    segs = routed.segs
    up = foldl (\m (Tuple a b) -> M.insertWith (\old new -> old <> new) b [ a ] m) M.empty segs
    down = foldl (\m (Tuple a b) -> M.insertWith (\old new -> old <> new) a [ b ] m) M.empty segs
    nbs m s = fromMaybe [] (M.lookup s m)
    posOf ls = foldl (\m l -> foldl (\m2 (Tuple i s) -> M.insert s (toNumber i) m2) m (mapWithIndex Tuple l)) M.empty ls
    get m s = fromMaybe 0.0 (M.lookup s m)
    -- crossings between each row and the next: pairs of segments whose ends swap order
    segsFrom = foldl (\m (Tuple a b) -> M.insertWith (<>) (layerOfS a) [ Tuple a b ] m) M.empty segs
    cross pos = sum $ map
      ( \li ->
          let
            ps = map (\(Tuple a b) -> Tuple (get pos a) (get pos b)) (fromMaybe [] (M.lookup li segsFrom))
            n = length ps
          in
            sum $ map (\i -> let Tuple a b = at ps i in length (filter (\j -> let Tuple c d = at ps j in (a - c) * (b - d) < 0.0) (upto (i + 1) n))) (upto 0 n)
      )
      (upto 0 count)
    median xs = case sortBy compare xs of
      [] -> Nothing
      s ->
        let
          n = length s
        in
          Just (if n `mod` 2 == 1 then at s (n / 2) else (at s (n / 2 - 1) + at s (n / 2)) / 2.0)
    -- one row sorted by the median place of its neighbours (none: it keeps its place)
    sortRow pos nb l =
      let
        keyed = mapWithIndex (\i s -> { s, i, k: fromMaybe (toNumber i) (median (map (get pos) (nbs nb s))) }) l
      in
        map _.s (sortBy (\p q -> compare p.k q.k <> compare p.i q.i) keyed)
    -- crossings among u's and v's arrows (to the rows above and below) with u left of v
    pairCross pos u v =
      let
        c nb = sum (map (\a -> length (filter (\b -> get pos a > get pos b) (nbs nb v))) (nbs nb u))
      in
        c up + c down
    transposeRow pos l0 =
      let
        pass l = foldl
          ( \acc i ->
              let
                u = at acc i
                v = at acc (i + 1)
              in
                if pairCross pos v u < pairCross pos u v then fromMaybe acc (updateAt i v acc >>= updateAt (i + 1) u) else acc
          )
          l
          (upto 0 (length l - 1))
        go k l = if k <= 0 then l else let l' = pass l in if l' == l then l else go (k - 1) l'
      in
        go 4 l0
    sweep st it =
      if st.bestN <= 0 then st
      else
        let
          downward = it `mod` 2 == 0
          rowsOrder = if downward then upto 1 count else reverse (upto 0 (count - 1))
          nb = if downward then up else down
          step s0 li =
            let
              l' = sortRow s0.pos nb (fromMaybe [] (index s0.layers li))
            in
              { layers: fromMaybe s0.layers (updateAt li l' s0.layers), pos: foldl (\m (Tuple i s) -> M.insert s (toNumber i) m) s0.pos (mapWithIndex Tuple l') }
          sorted = foldl step { layers: st.layers, pos: st.pos } rowsOrder
          swapped = foldl
            ( \s0 li ->
                let
                  l' = transposeRow s0.pos (fromMaybe [] (index s0.layers li))
                in
                  { layers: fromMaybe s0.layers (updateAt li l' s0.layers), pos: foldl (\m (Tuple i s) -> M.insert s (toNumber i) m) s0.pos (mapWithIndex Tuple l') }
            )
            sorted
            (upto 0 count)
          n = cross swapped.pos
        in
          if n < st.bestN then { layers: swapped.layers, pos: swapped.pos, best: swapped.layers, bestN: n } else st { layers = swapped.layers, pos = swapped.pos }
    -- four starts: the given order, depth first from the top row (what a box blocks lands next to it), the same from
    -- the right, and depth first up from the bottom row; the one that ends with the fewest crossings wins (the first
    -- on a tie)
    dfsLayers nb roots =
      let
        visit st s =
          if S.member s st.seen then st
          else foldl visit { seen: S.insert s st.seen, ls: fromMaybe st.ls (A.modifyAt (layerOfS s) (\xs -> snoc xs s) st.ls) } (nbs nb s)
      in
        (foldl visit { seen: S.empty, ls: A.replicate count [] } roots).ls
    run ls = let p = posOf ls in foldl sweep { layers: ls, pos: p, best: ls, bestN: cross p } (upto 0 24)
    starts =
      [ layers0
      , dfsLayers down (filter (\s -> layerOfS s == 0) all <> all)
      , map reverse (dfsLayers down (reverse (filter (\s -> layerOfS s == 0) all) <> all))
      , dfsLayers up (filter (\s -> layerOfS s == count - 1) all <> reverse all)
      ]
    swept = foldl (\b s -> let r = run s in if r.bestN < b.bestN then r else b) (run layers0) (A.drop 1 starts)
    layers = swept.best
    -- places
    w s = if isBox s then boxW else slotW
    sepOf a b = w a / 2.0 + (if isBox a && isBox b then gapX else if isBox a || isBox b then 16.0 else 8.0) + w b / 2.0
    x0 = foldl (\m l -> (foldl (\acc s -> { at: acc.at + w s + gapX, m: M.insert s (acc.at + w s / 2.0) acc.m }) { at: 0.0, m } l).m) M.empty layers
    placeRow mutual xm nb back l =
      let
        n = length l
        sep i = sepOf (at l (i - 1)) (at l i)
        prio s = if isBox s then length (nbs nb s) else 1000000
        -- a median neighbour itself, so one arrow at least runs straight down. Of two medians, the one that has this box
        -- for its own (left) median the other way, so two boxes sharing a neighbour do not both reach for it (A over
        -- C and D, B over C: D under A, C under B); else (or not `mutual`) the left one
        byX ns = sortBy (\a b -> compare (get xm a) (get xm b)) ns
        lowMed ns = A.index ns ((length ns - 1) / 2)
        want s = case byX (nbs nb s) of
          [] -> get xm s
          ns ->
            let
              cands = A.nub (A.catMaybes [ lowMed ns, A.index ns (length ns / 2) ])
              mine u = mutual && lowMed (byX (nbs back u)) == Just s
            in
              get xm (fromMaybe (at ns ((length ns - 1) / 2)) (A.find mine cands))
        byPrio = sortBy (\i j -> compare (prio (at l j)) (prio (at l i)) <> compare i j) (upto 0 n)
        step st i =
          let
            cur = at st.xs i
            d = want (at l i)
          in
            if d > cur then
              let
                fixedRight = A.find (\k -> at st.fixed k) (upto (i + 1) n)
                limit = case fixedRight of
                  Just k -> at st.xs k - sum (map sep (upto (i + 1) (k + 1)))
                  Nothing -> d
                xs1 = fromMaybe st.xs (updateAt i (max cur (min d limit)) st.xs)
                xs2 = foldl (\xs k -> fromMaybe xs (updateAt k (max (at xs k) (at xs (k - 1) + sep k)) xs)) xs1 (upto (i + 1) n)
              in
                { xs: xs2, fixed: fromMaybe st.fixed (updateAt i true st.fixed) }
            else if d < cur then
              let
                fixedLeft = A.find (\k -> at st.fixed k) (reverse (upto 0 i))
                limit = case fixedLeft of
                  Just k -> at st.xs k + sum (map sep (upto (k + 1) (i + 1)))
                  Nothing -> d
                xs1 = fromMaybe st.xs (updateAt i (min cur (max d limit)) st.xs)
                xs2 = foldl (\xs k -> fromMaybe xs (updateAt k (min (at xs k) (at xs (k + 1) - sep (k + 1))) xs)) xs1 (reverse (upto 0 i))
              in
                { xs: xs2, fixed: fromMaybe st.fixed (updateAt i true st.fixed) }
            else st { fixed = fromMaybe st.fixed (updateAt i true st.fixed) }
        done = foldl step { xs: map (get xm) l, fixed: A.replicate n false } byPrio
      in
        foldl (\m (Tuple i s) -> M.insert s (at done.xs i) m) xm (mapWithIndex Tuple l)
    placePass mutual xm p =
      let
        downward = p `mod` 2 == 0
        rowsOrder = if downward then upto 1 count else reverse (upto 0 (count - 1))
        nb = if downward then up else down
      in
        foldl (\m li -> placeRow mutual m nb (if downward then down else up) (fromMaybe [] (index layers li))) xm rowsOrder
    -- both ways of picking between two medians; the one with the shorter arrows in all wins (mutual on a tie)
    spread xm = sum (map (\(Tuple a b) -> N.abs (get xm a - get xm b)) segs)
    xMutual = foldl (placePass true) x0 (upto 0 7)
    xLeft = foldl (placePass false) x0 (upto 0 7)
    x1 = if spread xLeft < spread xMutual then xLeft else xMutual
    allSlots = concat layers
    lo = fromMaybe 0.0 (minimum (map (\s -> get x1 s - w s / 2.0) allSlots))
    x s = roundAway (get x1 s - lo)
    hi = fromMaybe 0.0 (maximum (map (\s -> x s + w s / 2.0) allSlots))
    boxes = map (\s -> Tuple s { x: x s - boxW / 2.0, y: rowY (layerOf s), w: boxW, h: boxH }) part
    lines = map
      ( \r ->
          let
            a = { x: x r.e.from, y: rowY (layerOf r.e.from) + boxH }
            b = { x: x r.e.to, y: rowY (layerOf r.e.to) }
            mids = concat (map (\s -> let k = layerOfS s in [ { x: x s, y: rowY k }, { x: x s, y: rowY k + boxH } ]) r.bends)
          in
            { from: r.e.from, to: r.e.to, points: cons a mids <> [ b ], done: r.e.done, problem: r.e.problem, back: r.back }
      )
      routed.routes
  in
    { boxes, lines, w: hi, crossings: swept.bestN }

at :: forall a. Array a -> Int -> a
at xs i = unsafePartial (unsafeIndex xs i)
