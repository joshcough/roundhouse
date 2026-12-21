-- | The dock layout (docs/plans/2026-12-11-board-dock-layout.md): dock onto every edge, close and reopen at the old
-- | home (his example: Chat left, Work upper right, To do below it, MRs closed and back), sync, divider resize, a
-- | 500-op walk that keeps every invariant, persist and the migration from board.lanes.
module Test.DockSpec where

import Prelude

import Component.Dock (Axis(..), Dock, Edge(..), Rect, Target(..), Tree(..), decode, dividers, dock, emptyDock, encode, even, fromLanes, hit, lanesOf, normalise, order, preview, rects, remove, reopen, resize, sync)
import Component.DockAuto (arrange, autoDock, autoOn, bucket, decodeAutos, drawnDock, encodeAutos, fits, floored)
import Component.Lanes (Lane(..), allLanes, defaultLayout)
import Data.Array (all, filter, find, foldl, index, length, nub, sort, zip, (..))
import Data.Foldable (for_)
import Data.Int as Int
import Data.Map as M
import Data.Maybe (Maybe(..), fromJust, fromMaybe, isJust, isNothing, maybe)
import Partial.Unsafe (unsafePartial)
import Data.Number (abs)
import Data.Tuple (Tuple(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)

leaf :: Number -> Lane -> { weight :: Number, tree :: Tree }
leaf w l = { weight: w, tree: Leaf l }

row :: Array { weight :: Number, tree :: Tree } -> Tree
row = Split Row

col :: Array { weight :: Number, tree :: Tree } -> Tree
col = Split Col

-- | The default four columns, equal.
four :: Dock
four = { tree: Just (row [ leaf 0.25 LChat, leaf 0.25 LAgents, leaf 0.25 LTodos, leaf 0.25 LMrs ]), homes: M.empty }

rectOf :: Lane -> Dock -> Maybe Rect
rectOf l d = (_.rect) <$> (find (\r -> r.lane == l) (maybe' d))
  where
  maybe' x = case x.tree of
    Just t -> rects t
    Nothing -> []

near :: Number -> Number -> Boolean
near a b = abs (a - b) < 1.0e-9

-- | His layout, step by step: Work onto To do's top edge, then MRs closed.
his :: Dock
his = remove LMrs (dock LAgents (OnPane LTodos) EdgeTop four)

-- | Same shape, weights within 1e-9.
sameTree :: Tree -> Tree -> Boolean
sameTree a b = case a, b of
  Leaf x, Leaf y -> x == y
  Split ax ks, Split ay ls -> ax == ay && length ks == length ls && all (\(Tuple k l) -> near k.weight l.weight && sameTree k.tree l.tree) (zip ks ls)
  _, _ -> false

sameDock :: Dock -> Dock -> Boolean
sameDock a b = case a.tree, b.tree of
  Just x, Just y -> sameTree x y && M.keys a.homes == M.keys b.homes
  Nothing, Nothing -> true
  _, _ -> false

-- | Every invariant: each lane once, no split of fewer than 2, no same-axis nesting, weights sum to 1, rects tile the
-- | unit square.
valid :: Tree -> Boolean
valid t = nub (lanesOf t) == lanesOf t && shape Nothing t && tiles
  where
  shape parent = case _ of
    Leaf _ -> true
    Split ax ks -> length ks >= 2 && parent /= Just ax && near 1.0 (foldl (+) 0.0 (map _.weight ks)) && all (\k -> k.weight > 0.0 && shape (Just ax) k.tree) ks
  rs = map _.rect (rects t)
  area = foldl (+) 0.0 (map (\r -> r.w * r.h) rs)
  overlap r s = r.x + 1.0e-9 < s.x + s.w && s.x + 1.0e-9 < r.x + r.w && r.y + 1.0e-9 < s.y + s.h && s.y + 1.0e-9 < r.y + r.h
  pairs = do
    i <- 0 .. (length rs - 1)
    j <- 0 .. (length rs - 1)
    if i < j then [ Tuple i j ] else []
  tiles = near 1.0 area && all (\(Tuple i j) -> not (fromMaybe false (overlap <$> index rs i <*> index rs j))) pairs

edges :: Array Edge
edges = [ EdgeLeft, EdgeRight, EdgeTop, EdgeBottom ]

-- | A small deterministic generator (no randomness in the test run).
lcg :: Int -> Int
lcg s = (s * 1103515245 + 12345) `mod` 2147483647

pick :: forall a. Int -> Array a -> Maybe a
pick s xs = index xs (abs' s `mod` (max 1 (length xs)))
  where
  abs' n = if n < 0 then -n else n

-- | One random op from a seed.
step :: Int -> Dock -> Dock
step s d =
  let
    s1 = lcg s
    s2 = lcg s1
    s3 = lcg s2
    l = fromMaybe LChat (pick s1 allLanes)
    e = fromMaybe EdgeLeft (pick s2 edges)
  in
    case s `mod` 6 of
      0 -> remove l d
      1 -> reopen l d
      2 -> dock l (if s3 `mod` 5 == 0 then OnBoard else OnPane (fromMaybe LChat (pick s3 allLanes))) e d
      3 -> case d.tree of
        Just t -> case pick s2 (dividers t) of
          Just dv -> resize { w: 1500.0, h: 900.0 } dv (Int.toNumber (s3 `mod` 1000) / 1000.0) d
          Nothing -> d
        Nothing -> d
      4 -> even l d
      _ -> sync (filter (\x -> (Int.toNumber (s3 `mod` 7)) /= Int.toNumber (laneIx x)) allLanes) d
  where
  laneIx x = fromMaybe 0 (find (\(Tuple _ y) -> y == x) (zip (0 .. 4) allLanes) <#> \(Tuple i _) -> i)

walk :: Int -> Int -> Dock -> Array Dock
walk seed n d0 = (foldl (\acc _ -> let s = lcg acc.s in { s, d: step s acc.d, out: acc.out <> [ step s acc.d ] }) { s: seed, d: d0, out: [] } (1 .. n)).out

spec :: Spec Unit
spec = describe "Dock (the board's split layout)" do
  describe "dock" do
    it "onto each edge of a pane in a row: left / right become siblings, top / bottom a new stack" do
      -- the dragged panel's share goes to its neighbour (after it, else before), so the others keep their sizes
      (dock LMrs (OnPane LAgents) EdgeLeft four).tree `shouldEqual` Just (row [ leaf 0.25 LChat, leaf 0.125 LMrs, leaf 0.125 LAgents, leaf 0.5 LTodos ])
      (dock LChat (OnPane LTodos) EdgeRight four).tree `shouldEqual` Just (row [ leaf 0.5 LAgents, leaf 0.125 LTodos, leaf 0.125 LChat, leaf 0.25 LMrs ])
      (dock LAgents (OnPane LTodos) EdgeTop four).tree `shouldEqual` Just (row [ leaf 0.25 LChat, { weight: 0.5, tree: col [ leaf 0.5 LAgents, leaf 0.5 LTodos ] }, leaf 0.25 LMrs ])
      (dock LAgents (OnPane LTodos) EdgeBottom four).tree `shouldEqual` Just (row [ leaf 0.25 LChat, { weight: 0.5, tree: col [ leaf 0.5 LTodos, leaf 0.5 LAgents ] }, leaf 0.25 LMrs ])
    it "into a stack along its axis: a sibling in it, no nesting" do
      let d = dock LMrs (OnPane LTodos) EdgeBottom (dock LAgents (OnPane LTodos) EdgeTop four)
      d.tree `shouldEqual` Just (row [ leaf 0.25 LChat, { weight: 0.75, tree: col [ leaf 0.5 LAgents, leaf 0.25 LTodos, leaf 0.25 LMrs ] } ])
    it "along the board's edge: joins a row at 1/(n+1), wraps a row in a stack at a third" do
      (dock LMrs OnBoard EdgeLeft four).tree `shouldEqual` Just (row [ leaf 0.25 LMrs, leaf 0.1875 LChat, leaf 0.1875 LAgents, leaf 0.375 LTodos ])
      sameTree' (dock LMrs OnBoard EdgeBottom four).tree (col [ { weight: 2.0 / 3.0, tree: row [ leaf 0.25 LChat, leaf 0.25 LAgents, leaf 0.5 LTodos ] }, leaf (1.0 / 3.0) LMrs ])
      sameTree' (dock LChat OnBoard EdgeTop four).tree (col [ leaf (1.0 / 3.0) LChat, { weight: 2.0 / 3.0, tree: row [ leaf 0.5 LAgents, leaf 0.25 LTodos, leaf 0.25 LMrs ] } ])
      (dock LChat OnBoard EdgeRight four).tree `shouldEqual` Just (row [ leaf 0.375 LAgents, leaf 0.1875 LTodos, leaf 0.1875 LMrs, leaf 0.25 LChat ])
    it "onto itself, onto a closed panel, or a closed panel dragged: unchanged" do
      dock LChat (OnPane LChat) EdgeLeft four `shouldEqual` four
      dock LChat (OnPane LJira) EdgeLeft four `shouldEqual` four
      dock LJira (OnPane LChat) EdgeLeft four `shouldEqual` four
      let one = { tree: Just (Leaf LChat), homes: M.empty }
      dock LChat OnBoard EdgeLeft one `shouldEqual` one
    it "his layout: Chat left full height, Work upper right, To do below it, each full to the right edge" do
      -- Chat keeps its quarter (400 px stays 400 px); the stack takes what Work and MRs had
      his.tree `shouldEqual` Just (row [ leaf 0.25 LChat, { weight: 0.75, tree: col [ leaf 0.5 LAgents, leaf 0.5 LTodos ] } ])
      rectOf LChat his `shouldEqual` Just { x: 0.0, y: 0.0, w: 0.25, h: 1.0 }
      rectOf LAgents his `shouldEqual` Just { x: 0.25, y: 0.0, w: 0.75, h: 0.5 }
      rectOf LTodos his `shouldEqual` Just { x: 0.25, y: 0.5, w: 0.75, h: 0.5 }
      rectOf LMrs his `shouldEqual` Nothing
  describe "remove" do
    it "the weights still sum to 1, a split of one collapses, the home is kept" do
      let d = remove LAgents four
      d.tree `shouldEqual` Just (row [ leaf 0.25 LChat, leaf 0.5 LTodos, leaf 0.25 LMrs ])
      M.lookup LAgents d.homes `shouldEqual` Just { at: [ LTodos ], edge: EdgeLeft, weight: 0.25 }
      M.lookup LMrs (remove LMrs four).homes `shouldEqual` Just { at: [ LTodos ], edge: EdgeRight, weight: 0.25 }
      (remove LChat four).homes `shouldEqual` M.singleton LChat { at: [ LAgents ], edge: EdgeLeft, weight: 0.25 }
      (remove LTodos his).tree `shouldEqual` Just (row [ leaf 0.25 LChat, leaf 0.75 LAgents ])
    it "the last open panel: refused" do
      let one = { tree: Just (Leaf LTodos), homes: M.empty }
      remove LTodos one `shouldEqual` one
  describe "reopen" do
    it "back beside its old neighbour on the same edge with its old weight" do
      sameDock (reopen LAgents (remove LAgents four)) four `shouldEqual` true
      sameDock (reopen LChat (remove LChat four)) four `shouldEqual` true
    it "his MRs: back right of the Work / To do stack, full height (the same tree)" do
      let three = { tree: Just (row [ leaf 0.3 LChat, { weight: 0.4, tree: col [ leaf 0.5 LAgents, leaf 0.5 LTodos ] }, leaf 0.3 LMrs ]), homes: M.empty }
      let closed = remove LMrs three
      M.lookup LMrs closed.homes `shouldEqual` Just { at: [ LAgents, LTodos ], edge: EdgeRight, weight: 0.3 }
      sameDock (reopen LMrs closed) three `shouldEqual` true
      let jira = { tree: Just (row [ leaf 0.5 LJira, { weight: 0.5, tree: col [ leaf 0.5 LAgents, leaf 0.5 LTodos ] } ]), homes: M.empty }
      sameDock (reopen LJira (remove LJira jira)) jira `shouldEqual` true
    it "with Work closed meanwhile, MRs comes back right of To do" do
      let three = { tree: Just (row [ leaf 0.3 LChat, { weight: 0.4, tree: col [ leaf 0.5 LAgents, leaf 0.5 LTodos ] }, leaf 0.3 LMrs ]), homes: M.empty }
      let d = reopen LMrs (remove LAgents (remove LMrs three))
      (map lanesOf d.tree) `shouldEqual` Just [ LChat, LTodos, LMrs ]
      (rectOf LMrs d <#> _.h) `shouldEqual` Just 1.0
    it "its neighbours all closed, or never open (Jira): the board's right edge" do
      let d = reopen LMrs (remove LChat (remove LMrs (remove LTodos (remove LAgents four))))
      order d `shouldEqual` [ LChat, LMrs ]
      order (reopen LJira four) `shouldEqual` [ LChat, LAgents, LTodos, LMrs, LJira ]
      (reopen LJira four).homes `shouldEqual` M.empty
    it "into an empty dock: the whole board" do
      (reopen LChat emptyDock).tree `shouldEqual` Just (Leaf LChat)
  describe "sync" do
    it "opens the missing (at home), closes the rest, and never leaves an empty board" do
      (sync [ LChat ] { tree: Just (Leaf LJira), homes: M.empty }).tree `shouldEqual` Just (Leaf LChat)
      order (sync [ LChat, LTodos ] four) `shouldEqual` [ LChat, LTodos ]
      sync [] four `shouldEqual` four
    it "is idempotent and equals closing / opening one by one" do
      let d = sync [ LChat, LAgents, LTodos ] (dock LAgents (OnPane LTodos) EdgeTop four)
      sync [ LChat, LAgents, LTodos ] d `shouldEqual` d
      d `shouldEqual` remove LMrs (dock LAgents (OnPane LTodos) EdgeTop four)
      sameDock (sync [ LChat, LAgents, LTodos, LMrs ] d) (dock LAgents (OnPane LTodos) EdgeTop four) `shouldEqual` true
  describe "resize" do
    let size = { w: 1500.0, h: 900.0 }
    it "only the two kids beside the divider change" do
      let dv = fromMaybe' (index (dividers (fromMaybe (Leaf LChat) four.tree)) 1)
      let d = resize size dv 0.55 four
      (map (map (\r -> Int.round (r.rect.w * 1000.0))) (rects <$> d.tree)) `shouldEqual` Just [ 250, 300, 200, 250 ]
    it "minimums hold at 1500 x 900 and 700 x 500" do
      let dv = fromMaybe' (index (dividers (fromMaybe (Leaf LChat) four.tree)) 0)
      (rectOf LChat (resize size dv 0.0 four) <#> \r -> Int.round (r.w * 1500.0)) `shouldEqual` Just 320
      (rectOf LAgents (resize size dv 1.0 four) <#> \r -> Int.round (r.w * 1500.0)) `shouldEqual` Just 280
      let two = { tree: Just (col [ leaf 0.5 LAgents, leaf 0.5 LTodos ]), homes: M.empty }
      let dv2 = fromMaybe' (index (dividers (fromMaybe (Leaf LChat) two.tree)) 0)
      (rectOf LAgents (resize { w: 700.0, h: 500.0 } dv2 0.0 two) <#> \r -> Int.round (r.h * 500.0)) `shouldEqual` Just 160
      (rectOf LTodos (resize { w: 700.0, h: 500.0 } dv2 1.0 two) <#> \r -> Int.round (r.h * 500.0)) `shouldEqual` Just 160
    it "no room for both minimums (four columns at 834): the divider still moves, each kid a quarter of the pair or more" do
      let dv = fromMaybe' (index (dividers (fromMaybe (Leaf LChat) four.tree)) 1)
      let d = resize { w: 834.0, h: 900.0 } dv 0.45 four
      (rectOf LAgents d <#> \r -> Int.round (r.w * 1000.0)) `shouldEqual` Just 200
      (rectOf LTodos (resize { w: 834.0, h: 900.0 } dv 1.0 four) <#> \r -> Int.round (r.w * 1000.0)) `shouldEqual` Just 125
    it "even: the panel's split gets equal sizes" do
      let dv = fromMaybe' (index (dividers (fromMaybe (Leaf LChat) four.tree)) 1)
      sameDock (even LAgents (resize { w: 1500.0, h: 900.0 } dv 0.6 four)) four `shouldEqual` true
  describe "hit and preview" do
    let rs = fromMaybe [] (rects <$> his.tree)
    it "the board's outer edge, the nearest edge of the pane under the pointer, never the dragged pane" do
      hit { w: 1000.0, h: 800.0 } rs LTodos { x: 0.005, y: 0.5 } `shouldEqual` Just { target: OnBoard, edge: EdgeLeft }
      hit { w: 1000.0, h: 800.0 } rs LTodos { x: 0.995, y: 0.5 } `shouldEqual` Just { target: OnBoard, edge: EdgeRight }
      hit { w: 1000.0, h: 800.0 } rs LChat { x: 0.75, y: 0.45 } `shouldEqual` Just { target: OnPane LAgents, edge: EdgeBottom }
      hit { w: 1000.0, h: 800.0 } rs LChat { x: 0.55, y: 0.25 } `shouldEqual` Just { target: OnPane LAgents, edge: EdgeLeft }
      hit { w: 1000.0, h: 800.0 } rs LTodos { x: 0.12, y: 0.05 } `shouldEqual` Just { target: OnPane LChat, edge: EdgeTop }
      hit { w: 1000.0, h: 800.0 } rs LChat { x: 0.12, y: 0.5 } `shouldEqual` Nothing
      hit { w: 1000.0, h: 800.0 } rs LChat { x: 1.5, y: 0.5 } `shouldEqual` Nothing
      -- the top strip is 3 px: a sideways drag along the top row's title lines (6-36 px down) lands on a panel
      hit { w: 1000.0, h: 800.0 } rs LTodos { x: 0.12, y: 10.0 / 800.0 } `shouldEqual` Just { target: OnPane LChat, edge: EdgeTop }
      hit { w: 1000.0, h: 800.0 } rs LTodos { x: 0.5, y: 1.0 / 800.0 } `shouldEqual` Just { target: OnBoard, edge: EdgeTop }
      hit { w: 1000.0, h: 800.0 } rs LTodos { x: 0.5, y: -10.0 / 800.0 } `shouldEqual` Just { target: OnBoard, edge: EdgeTop }
    it "the highlight is the half of the target the panel would take, or a third of the board" do
      preview rs (OnPane LTodos) EdgeTop `shouldEqual` Just { x: 0.25, y: 0.5, w: 0.75, h: 0.25 }
      preview rs OnBoard EdgeLeft `shouldEqual` Just { x: 0.0, y: 0.0, w: 1.0 / 3.0, h: 1.0 }
  describe "a 500-op walk" do
    it "keeps every invariant after every op, and each state saves and reads back" do
      for_ [ 1, 7, 42 ] \seed -> do
        let ds = walk seed 500 four
        for_ ds \d -> case d.tree of
          Just t -> do
            unless (valid t) (fail ("invalid tree: " <> show t))
            unless (fromMaybe false (sameDock d <$> decode (Just (encode d)))) (fail ("round trip: " <> encode d))
          Nothing -> fail "the tree went empty"
  describe "persist" do
    it "reads back what it saved, homes too" do
      let d = remove LMrs (dock LAgents (OnPane LTodos) EdgeTop four)
      decode (Just (encode d)) `shouldEqual` Just d
    it "garbage, v 2, no tree, depth 9: Nothing (the caller migrates)" do
      for_ [ Nothing, Just "", Just "{", Just "[]", Just "{\"v\":2,\"tree\":\"chat\"}", Just "{\"v\":1}", Just "{\"v\":1,\"tree\":\"nope\"}" ] \t -> isNothing (decode t) `shouldEqual` true
      let deep n = if n == 0 then "\"chat\"" else "{\"s\":\"row\",\"kids\":[{\"w\":1,\"t\":" <> deep (n - 1) <> "},{\"w\":1,\"t\":\"todos\"}]}"
      isNothing (decode (Just ("{\"v\":1,\"tree\":" <> deep 9 <> "}"))) `shouldEqual` true
      isJust (decode (Just ("{\"v\":1,\"tree\":" <> deep 8 <> "}"))) `shouldEqual` true
    it "a repeated lane kept once, unknown lanes dropped, zero and bad weights made equal" do
      ((_.tree) <$> decode (Just "{\"v\":1,\"tree\":{\"s\":\"row\",\"kids\":[{\"w\":0,\"t\":\"chat\"},{\"w\":\"x\",\"t\":\"todos\"},{\"w\":1,\"t\":\"chat\"},{\"w\":1,\"t\":\"zzz\"}]}}")) `shouldEqual` Just (Just (row [ leaf 0.5 LChat, leaf 0.5 LTodos ]))
      ((_.tree) <$> decode (Just "{\"v\":1,\"tree\":{\"s\":\"col\",\"kids\":[{\"w\":3,\"t\":\"agents\"}]}}")) `shouldEqual` Just (Just (Leaf LAgents))
    it "a home for an open lane is dropped" do
      ((_.homes) <$> decode (Just "{\"v\":1,\"tree\":\"chat\",\"homes\":{\"chat\":{\"at\":[],\"edge\":\"right\",\"w\":0.3},\"mrs\":{\"at\":[\"chat\"],\"edge\":\"left\",\"w\":0.3}}}")) `shouldEqual` Just (M.singleton LMrs { at: [ LChat ], edge: EdgeLeft, weight: 0.3 })
  describe "migrate from board.lanes" do
    it "the default: one row, Chat 400 px at 1500, the rest equal" do
      let d = fromLanes 1500.0 defaultLayout allLanes
      order d `shouldEqual` [ LChat, LAgents, LTodos, LMrs ]
      (map (\r -> Int.round (r.rect.w * 1500.0)) (fromMaybe [] (rects <$> d.tree))) `shouldEqual` [ 400, 367, 367, 366 ]
    it "Chat hidden, Chat dragged to 600, a moved order, a shown Jira in its place" do
      order (fromLanes 1500.0 defaultLayout { hidden = [ LChat ] } allLanes) `shouldEqual` [ LAgents, LTodos, LMrs ]
      (rectOf LChat (fromLanes 1500.0 defaultLayout { widths = M.singleton LChat 600.0 } allLanes) <#> \r -> Int.round (r.w * 1500.0)) `shouldEqual` Just 600
      order (fromLanes 1500.0 defaultLayout { order = [ LAgents, LChat, LTodos, LMrs ] } allLanes) `shouldEqual` [ LAgents, LChat, LTodos, LMrs ]
      order (fromLanes 1500.0 defaultLayout { order = [ LChat, LJira, LAgents, LTodos, LMrs ] } allLanes) `shouldEqual` [ LChat, LJira, LAgents, LTodos, LMrs ]
    it "then a sync without Jira keeps Jira's home, so it comes back in its place" do
      let d = sync [ LChat, LAgents, LTodos, LMrs ] (fromLanes 1500.0 defaultLayout { order = [ LChat, LJira, LAgents, LTodos, LMrs ] } allLanes)
      order d `shouldEqual` [ LChat, LAgents, LTodos, LMrs ]
      order (sync [ LChat, LJira, LAgents, LTodos, LMrs ] d) `shouldEqual` [ LChat, LJira, LAgents, LTodos, LMrs ]
  describe "auto stack (narrow windows: an automatic arrangement over his saved layout, never written into it)" do
    let
      saved = fromLanes 1500.0 defaultLayout allLanes
      px w l t = fromMaybe 0.0 ((\r -> r.w * w) <$> (find (\r -> r.lane == l) (rects t) <#> _.rect))
      at w l t = find (\r -> r.lane == l) (rects t) <#> _.rect
      onAuto w = autoOn w saved.tree
    it "his four columns fit at 1500, 1366 and 1194; at 1024 and 834 the arrangement shows" do
      map onAuto [ 1500.0, 1366.0, 1194.0, 1024.0, 834.0, 700.0 ] `shouldEqual` [ false, false, false, true, true, true ]
    it "width buckets: 834 -> 2 columns, 1024 -> 3, 1194 and 1366 -> 4" do
      map bucket [ 700.0, 834.0, 1024.0, 1194.0, 1366.0 ] `shouldEqual` [ 2, 2, 3, 4, 4 ]
    it "834 (iPad portrait): Chat its own full-height column, Work / To do / MRs stacked on the right" do
      let t = fromMaybe' (arrange 834.0 (order saved))
      t `shouldEqual` normalise t
      lanesOf t `shouldEqual` [ LChat, LAgents, LTodos, LMrs ]
      (at 834.0 LChat t <#> \r -> r.x == 0.0 && r.y == 0.0 && near r.h 1.0) `shouldEqual` Just true
      (px 834.0 LChat t >= 320.0 && px 834.0 LAgents t >= 280.0) `shouldEqual` true
      (map (\l -> (at 834.0 l t) <#> \r -> Tuple (Int.round (r.x * 834.0)) (Int.round (r.h * 300.0))) [ LAgents, LTodos, LMrs ]) `shouldEqual` [ Just (Tuple 437 100), Just (Tuple 437 100), Just (Tuple 437 100) ]
      fits 834.0 t `shouldEqual` true
    it "1024: Chat, Work, then To do over MRs" do
      let t = fromMaybe' (arrange 1024.0 (order saved))
      t `shouldEqual` row [ leaf (368.0 / 1024.0) LChat, leaf (328.0 / 1024.0) LAgents, { weight: 328.0 / 1024.0, tree: col [ leaf 0.5 LTodos, leaf 0.5 LMrs ] } ]
    it "Chat first even when he moved it; Chat closed: the first lane leads" do
      lanesOf (fromMaybe' (arrange 834.0 [ LAgents, LTodos, LChat ])) `shouldEqual` [ LChat, LAgents, LTodos ]
      (arrange 834.0 [ LAgents, LTodos, LMrs ]) `shouldEqual` Just (row [ leaf 0.5 LAgents, { weight: 0.5, tree: col [ leaf 0.5 LTodos, leaf 0.5 LMrs ] } ])
      arrange 834.0 [ LTodos ] `shouldEqual` Just (Leaf LTodos)
    it "five panels at 1366: four columns, the last two stacked" do
      let five = [ LChat, LJira, LAgents, LTodos, LMrs ]
      autoOn 1366.0 (fromLanes 1500.0 defaultLayout { order = five } allLanes).tree `shouldEqual` true
      ( map (\k -> lanesOf k.tree) <$>
          ( case arrange 1366.0 five of
              Just (Split Row ks) -> Just ks
              _ -> Nothing
          )
      ) `shouldEqual` Just [ [ LChat ], [ LJira ], [ LAgents ], [ LTodos, LMrs ] ]
    it "a hand-made arrangement is that bucket's; his saved layout is untouched and comes back when wide" do
      let
        shown = autoDock 834.0 M.empty saved
        mine = dock LMrs (OnPane LChat) EdgeBottom shown
        autos = M.singleton (bucket 834.0) mine
      autoDock 834.0 autos saved `shouldEqual` mine
      autoDock 1024.0 autos saved `shouldEqual` autoDock 1024.0 M.empty saved
      autoOn 1500.0 saved.tree `shouldEqual` false
      saved `shouldEqual` fromLanes 1500.0 defaultLayout allLanes
      decodeAutos (Just (encodeAutos autos)) `shouldEqual` autos
      decodeAutos (Just "nope") `shouldEqual` M.empty
    it "a hand-made arrangement that no longer fits (a panel opened, a narrower window): the automatic one instead" do
      let
        tooWide = { tree: Just (row [ leaf 0.34 LAgents, leaf 0.33 LTodos, leaf 0.33 LMrs ]), homes: M.empty }
        autos = M.singleton 2 tooWide
      autoDock 870.0 autos saved `shouldEqual` tooWide
      autoDock 700.0 autos saved `shouldEqual` autoDock 700.0 M.empty saved
    it "the shape fits but a weight squeezes a pane: drawn floored to the minimum, weights still summing to 1" do
      let t = row [ leaf 0.75 LChat, leaf 0.25 LAgents ]
      autoOn 1100.0 (Just t) `shouldEqual` false
      let f = floored 1100.0 t
      (px 1100.0 LAgents f >= 280.0 - 1.0e-6 && near (px 1100.0 LChat f + px 1100.0 LAgents f) 1100.0) `shouldEqual` true
      floored 1500.0 t `shouldEqual` t
      let deep = row [ leaf 0.8 LChat, { weight: 0.2, tree: col [ leaf 0.5 LAgents, { weight: 0.5, tree: row [ leaf 0.5 LTodos, leaf 0.5 LMrs ] } ] } ]
      (all (\l -> px 1300.0 l (floored 1300.0 deep) >= 280.0 - 1.0e-6) [ LAgents, LTodos, LMrs ]) `shouldEqual` true
      (px 1300.0 LChat (floored 1300.0 deep) >= 320.0) `shouldEqual` true
  describe "drawnDock (to-do #1905: no empty column)" do
    let
      -- his saved dock with Plan between Chat and Work, on a bridge whose code host has no Plan lane
      withPlan = { tree: Just (row [ leaf 0.34 LChat, leaf 0.33 LPlan, leaf 0.33 LAgents ]), homes: M.empty }
      want = [ LChat, LAgents ]
      drawnLanes d = maybe [] (map _.lane <<< rects) d.tree
      edges d = maybe [] (map (\r -> Tuple r.rect.x (r.rect.x + r.rect.w)) <<< rects) d.tree
    it "a saved lane this bridge does not have is not drawn, and the panels drawn tile the board with no gap" do
      let d = drawnDock true 1500.0 want M.empty withPlan
      drawnLanes d `shouldEqual` want
      case edges d of
        [ Tuple a b, Tuple c e ] -> (near a 0.0 && near b c && near e 1.0) `shouldEqual` true
        es -> fail ("two panels side by side, got " <> show (length es))
    it "the same in a narrow window's arrangement, saved by hand with that lane in it" do
      let autos = M.singleton (bucket 900.0) { tree: Just (row [ leaf 0.5 LChat, { weight: 0.5, tree: col [ leaf 0.5 LPlan, leaf 0.5 LAgents ] } ]), homes: M.empty }
      sort (drawnLanes (drawnDock true 900.0 want autos withPlan)) `shouldEqual` sort want
    it "a lane that should be open is drawn as he saved it" do
      drawnLanes (drawnDock true 1500.0 [ LChat, LPlan, LAgents ] M.empty withPlan) `shouldEqual` [ LChat, LPlan, LAgents ]
      (drawnDock true 1500.0 [ LChat, LPlan, LAgents ] M.empty withPlan).tree `shouldEqual` (floored 1500.0 <$> withPlan.tree)
  describe "normalise" do
    it "flattens same-axis nesting and collapses one-kid splits" do
      normalise (row [ leaf 0.5 LChat, { weight: 0.5, tree: row [ leaf 0.5 LAgents, leaf 0.5 LTodos ] } ]) `shouldEqual` row [ leaf 0.5 LChat, leaf 0.25 LAgents, leaf 0.25 LTodos ]
      normalise (col [ { weight: 1.0, tree: row [ leaf 1.0 LChat, leaf 1.0 LMrs ] } ]) `shouldEqual` row [ leaf 0.5 LChat, leaf 0.5 LMrs ]
      sort (lanesOf (normalise (row [ leaf 1.0 LChat, leaf 1.0 LMrs ]))) `shouldEqual` [ LChat, LMrs ]
  where
  sameTree' a b = (fromMaybe false (sameTree b <$> a)) `shouldEqual` true

  fromMaybe' :: forall a. Maybe a -> a
  fromMaybe' m = unsafePartial (fromJust m)
