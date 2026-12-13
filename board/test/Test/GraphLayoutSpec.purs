-- | The board draws the same graph as the app (web board review R5): every case of tests/fixtures/graph-layout.json
-- | (written by the Swift layout) gives the same boxes, line points (to 0.01), crossings, lone grid and size here.
module Test.GraphLayoutSpec where

import Prelude

import Bridge.Types.Graph (decodeGraph)
import Data.Argonaut.Core (Json, toArray, toNumber, toObject)
import Data.Array (length, mapMaybe, sort, zip)
import Data.Foldable (for_)
import Data.Map as M
import Data.Set as S
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Number (abs)
import Data.Tuple (Tuple(..))
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Graph.Layout as L
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (arr, bool, field, intOr, num, obj, parse, str, strs)

nums :: Json -> Array Number
nums j = fromMaybe [] (toArray j) # mapMaybe toNumber

close :: String -> Array Number -> Array Number -> Aff Unit
close what got want = do
  length got `shouldEqual` length want
  for_ (zip got want) \(Tuple a b) -> when (abs (a - b) > 0.01) (fail (what <> ": " <> show got <> " /= " <> show want))

spec :: Spec Unit
spec = describe "Graph.Layout (the Swift TodoGraphLayout, ported)" do
  it "lays out every shared fixture case exactly as the app does" do
    text <- liftEffect (readTextFile UTF8 "../tests/fixtures/graph-layout.json")
    let doc = fromMaybe O.empty (parse text >>= obj)
    let cases = mapMaybe obj (arr doc "cases")
    length cases `shouldEqual` 7
    for_ cases \c -> do
      let name = fromMaybe "?" (str c "name")
      let g = field c "graph" >>= decodeGraph
      case g of
        Nothing -> fail (name <> ": graph did not decode")
        Just graph -> do
          let l = L.make graph (intOr 3 c "columns") (fromMaybe 0.0 (num c "room"))
          let want = fromMaybe O.empty (field c "expect" >>= obj)
          l.crossings `shouldEqual` intOr (-1) want "crossings"
          l.lone `shouldEqual` strs want "lone"
          close (name <> " size") [ l.size.w, l.size.h ] (fromMaybe [] (field want "size" <#> nums))
          close (name <> " loneHeaderY") (maybe' l.loneHeaderY) (fromMaybe [] (field want "loneHeaderY" >>= toNumber <#> pure))
          let wb = fromMaybe O.empty (field want "boxes" >>= toObject)
          sort (S.toUnfoldable (M.keys l.boxes) :: Array String) `shouldEqual` sort (O.keys wb)
          for_ (O.toUnfoldable wb :: Array (Tuple String Json)) \(Tuple id r) ->
            close (name <> " box " <> id)
              ( case M.lookup id l.boxes of
                  Just b -> [ b.x, b.y, b.w, b.h ]
                  Nothing -> []
              )
              (nums r)
          let wl = mapMaybe obj (arr want "lines")
          length l.lines `shouldEqual` length wl
          for_ (zip l.lines wl) \(Tuple a b) -> do
            [ a.from, a.to ] `shouldEqual` [ fromMaybe "" (str b "from"), fromMaybe "" (str b "to") ]
            [ a.done, a.problem, a.back ] `shouldEqual` [ bool b "done" == Just true, bool b "problem" == Just true, bool b "back" == Just true ]
            let wp = arr b "points"
            length a.points `shouldEqual` length wp
            for_ (zip a.points wp) \(Tuple p q) -> close (name <> " point") [ p.x, p.y ] (nums q)
          pure unit
  it "terminates on a loop and gives the same answer for the same input" do
    let n id = { id, type: "todo", todo: Just 1, kind: Nothing, title: Nothing, status: Just "blocked", order: Nothing, agent: Nothing, change: Nothing, label: Nothing, problem: Nothing, unseen: false }
    let g = { last: 0, days: 7, nodes: [ n "a", n "b", n "c" ], edges: [ e "a" "b", e "b" "c", e "c" "a" ] }
    let l1 = L.make g 3 0.0
    M.size l1.boxes `shouldEqual` 3
    (L.make g 3 0.0).lines `shouldEqual` l1.lines
  it "rounds a half away from zero, as Swift does" do
    [ L.roundAway 2.5, L.roundAway (-2.5), L.roundAway (-2.4), L.roundAway 0.5 ] `shouldEqual` [ 3.0, -3.0, -2.0, 1.0 ]
  where
  e from to = { from, to, done: false, problem: false }
  maybe' = case _ of
    Just v -> [ v ]
    Nothing -> []
