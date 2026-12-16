-- | Lanes (#2008): every case of the shared tests/fixtures/lanes-layout.json (the app's LanesTests reads the same file),
-- | then the sweeps: every width 320 to 2200 × the 16 hidden sets × 3 orders (widths sum to the room exactly, none
-- | under its minimum, never empty), walking the width up then down never flaps, and a jitter smaller than the 20 px
-- | gap never changes the count twice.
module Test.LanesSpec where

import Prelude

import Component.Lanes (Dir(..), Lane(..), Layout, capacity, decode, dragTo, hide, lanes, laneSlug, migrate, minimum, move, onScreen, parseLane, resetWidth, room, showLane, wide, widths)
import Component.Lanes as Lanes
import Data.Argonaut.Core (Json, isNull, toBoolean, toNumber, toObject, toString)
import Data.Array (all, elem, filter, foldl, length, mapMaybe, range, zip, (!!))
import Data.Foldable (for_)
import Data.Int (toNumber) as Int
import Data.Int (fromNumber)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (arr, field, num, obj, parse, str, strs)

laneList :: Obj' -> String -> Array Lane
laneList o k = mapMaybe parseLane (strs o k)

type Obj' = O.Object Json

-- | A layout as the fixture writes it: {v, order, hidden, widths, last}.
layoutOf :: Json -> Layout
layoutOf j =
  let
    o = fromMaybe O.empty (toObject j)
    ws = fromMaybe O.empty (field o "widths" >>= toObject)
  in
    { order: laneList o "order"
    , hidden: laneList o "hidden"
    , widths: M.fromFoldable (mapMaybe (\l -> Tuple l <$> (O.lookup (laneSlug l) ws >>= toNumber)) lanes)
    , last: str o "last" >>= parseLane
    , graph: laneList o "graph"
    }

-- | Compare whole layouts through their saved text (order, hidden, widths, last).
same :: String -> Layout -> Layout -> Aff Unit
same name got want = when (Lanes.encode got /= Lanes.encode want) (fail (name <> ":\n  got  " <> Lanes.encode got <> "\n  want " <> Lanes.encode want))

prevOf :: Obj' -> Maybe Int
prevOf c = field c "previous" >>= \p -> if isNull p then Nothing else toNumber p >>= fromNumber

availableOf :: Obj' -> Array Lane
availableOf c = case field c "available" of
  Just _ -> laneList c "available"
  Nothing -> lanes

hiddenSets :: Array (Array Lane)
hiddenSets = map (\m -> filter (\l -> bit l m) lanes) (range 0 15)
  where
  bit l m = case l of
    LChat -> m `mod` 2 == 1
    LAgents -> (m / 2) `mod` 2 == 1
    LTodos -> (m / 4) `mod` 2 == 1
    LMrs -> (m / 8) `mod` 2 == 1
    LJira -> false -- the web board's extra lanes are not in the shared table
    LPlan -> false

orders :: Array (Array Lane)
orders = [ lanes, [ LMrs, LTodos, LAgents, LChat ], [ LAgents, LChat, LMrs, LTodos ] ]

spec :: Spec Unit
spec = describe "Lanes (the shared lanes-layout.json, and the sweeps)" do
  it "gives every shared fixture case exactly" do
    text <- liftEffect (readTextFile UTF8 "../tests/fixtures/lanes-layout.json")
    let doc = fromMaybe O.empty (parse text >>= obj)
    let cases = mapMaybe obj (arr doc "cases")
    (length cases >= 100) `shouldEqual` true
    for_ cases \c -> do
      let name = fromMaybe "?" (str c "name")
      let width = fromMaybe 0.0 (num c "width")
      case str c "kind" of
        Just "capacity" -> Tuple name (capacity (prevOf c) width) `shouldEqual` Tuple name (fromMaybe 0 (field c "expect" >>= toNumber >>= fromNumber))
        Just "layout" -> do
          let l = fromMaybe Lanes.defaultLayout (layoutOf <$> field c "layout")
          let want = fromMaybe O.empty (field c "expect" >>= toObject)
          let cap = capacity (prevOf c) width
          let on = onScreen l cap (availableOf c)
          let ws = widths l (room width (fromMaybe 1.0 (num c "grip")) (length on)) on
          Tuple name cap `shouldEqual` Tuple name (fromMaybe 0 (num want "capacity" >>= fromNumber))
          Tuple name (map laneSlug on) `shouldEqual` Tuple name (strs want "onScreen")
          Tuple name ws `shouldEqual` Tuple name (mapMaybe toNumber (arr want "widths"))
        Just "action" -> do
          let l = fromMaybe Lanes.defaultLayout (layoutOf <$> field c "layout")
          let a = fromMaybe O.empty (field c "action" >>= toObject)
          let lane = fromMaybe LChat (str a "lane" >>= parseLane)
          let av = availableOf a
          let
            after = case str a "do" of
              Just "hide" -> hide av lane l
              Just "show" -> showLane lane l
              Just "move" -> move av (if str a "dir" == Just "left" then MoveLeft else MoveRight) lane l
              Just "wide" -> wide (fromMaybe 0.0 (num a "window")) l
              Just "resetWidth" -> resetWidth lane l
              Just "drag" -> dragTo { width: fromMaybe 0.0 (num a "width"), previous: prevOf a, available: av, grip: fromMaybe 1.0 (num a "grip") } lane (fromMaybe 0.0 (num a "to")) l
              _ -> l
          same name after (fromMaybe Lanes.defaultLayout (layoutOf <$> field c "expect"))
        Just "decode" -> same name (decode (field c "json" >>= toString)) (fromMaybe Lanes.defaultLayout (layoutOf <$> field c "expect"))
        Just "migrate" -> case field c "web" of
          Just w -> same name (migrate (toString w)) (fromMaybe Lanes.defaultLayout (layoutOf <$> field c "expect"))
          Nothing -> pure unit -- the app's chatHidden migration (Swift only)
        _ -> fail (name <> ": unknown kind")

  it "sweeps 320 to 2200 × 16 hidden sets × 3 orders: widths sum to the room exactly, none under its minimum, never empty" do
    for_ orders \order -> for_ hiddenSets \hidden -> do
      let l = Lanes.defaultLayout { order = order, hidden = hidden }
      let
        bad = foldl
          ( \acc w -> case acc of
              Just _ -> acc
              Nothing ->
                let
                  wn = Int.toNumber w
                  on = onScreen l (capacity Nothing wn) lanes
                  r = room wn 1.0 (length on)
                  ws = widths l r on
                in
                  if length on == 0 then Just ("empty at " <> show w)
                  else if foldl (+) 0.0 ws /= r then Just ("sum " <> show ws <> " /= " <> show r <> " at " <> show w)
                  else if not (all (\(Tuple x lane) -> x >= minimum lane) (zip ws on)) then Just ("under a minimum " <> show ws <> " at " <> show w)
                  else Nothing
          )
          Nothing
          (range 320 2200)
      for_ bad \e -> fail (show order <> " hidden " <> show hidden <> ": " <> e)

  it "sweeps with dragged widths (the app's 12 px grips too): sums and minimums hold, the saved widths are never rewritten" do
    let l = Lanes.defaultLayout { widths = M.fromFoldable [ Tuple LChat 900.0, Tuple LAgents 700.0, Tuple LTodos 290.0 ] }
    for_ [ 1.0, 12.0 ] \grip -> for_ (range 320 2200) \w -> do
      let wn = Int.toNumber w
      let on = onScreen l (capacity Nothing wn) lanes
      let r = room wn grip (length on)
      let ws = widths l r on
      when (foldl (+) 0.0 ws /= r || not (all (\(Tuple x lane) -> x >= minimum lane) (zip ws on))) (fail ("at " <> show w <> " grip " <> show grip <> ": " <> show ws))
    M.lookup LChat l.widths `shouldEqual` Just 900.0

  it "walking the width up then down changes the count at most once per threshold (no flapping)" do
    let
      walk ws = foldl (\acc w -> let c = capacity acc.prev (Int.toNumber w) in { prev: Just c, changes: acc.changes + (if Just c /= acc.prev && acc.prev /= Nothing then 1 else 0), seq: acc.seq <> [ c ] }) { prev: Nothing, changes: 0, seq: [] } ws
      up = walk (range 320 2200)
      down = walk (range 2200 320)
    up.changes `shouldEqual` 3
    down.changes `shouldEqual` 3
    -- the count only rises on the way up and only falls on the way down
    all (\i -> fromMaybe 0 (up.seq !! i) <= fromMaybe 0 (up.seq !! (i + 1))) (range 0 (length up.seq - 2)) `shouldEqual` true
    all (\i -> fromMaybe 0 (down.seq !! i) >= fromMaybe 0 (down.seq !! (i + 1))) (range 0 (length down.seq - 2)) `shouldEqual` true

  it "a jitter under the 20 px gap never changes the count twice, from any width and any count" do
    for_ (range 320 2200) \w -> for_ (range 1 4) \p -> do
      let
        wn = Int.toNumber w
        steps = [ wn, wn - 9.0, wn + 9.0, wn - 9.0, wn + 9.0, wn ]
        r = foldl (\acc x -> let c = capacity acc.prev x in { prev: Just c, changes: acc.changes + (if Just c /= acc.prev then 1 else 0) }) { prev: Just p, changes: 0 } steps
      when (r.changes > 2) (fail ("flaps at " <> show w <> " from " <> show p))
      -- after settling at w, the jitter changes it at most once
      let settled = capacity (Just p) wn
      let r2 = foldl (\acc x -> let c = capacity acc.prev x in { prev: Just c, changes: acc.changes + (if Just c /= acc.prev then 1 else 0) }) { prev: Just settled, changes: 0 } (filter (_ /= wn) steps)
      when (r2.changes > 1) (fail ("flaps after settling at " <> show w <> " from " <> show p))

  it "the default at 1500 with nothing dragged is today's 400 | 366 | 366 | 366 (365 last: three 1 px grips)" do
    let on = onScreen Lanes.defaultLayout (capacity Nothing 1500.0) lanes
    widths Lanes.defaultLayout (room 1500.0 1.0 (length on)) on `shouldEqual` [ 400.0, 366.0, 366.0, 365.0 ]

  it "encode then decode gives the same layout; the chip-only rule: show never hides" do
    let l = { order: [ LMrs, LChat, LAgents, LTodos ], hidden: [ LAgents ], widths: M.fromFoldable [ Tuple LChat 520.0 ], last: Just LMrs, graph: [ LMrs ] }
    same "round trip" (decode (Just (Lanes.encode l))) l
    for_ lanes \x -> (length (showLane x l).hidden <= length l.hidden) `shouldEqual` true
    elem LAgents (showLane LAgents l).hidden `shouldEqual` false
