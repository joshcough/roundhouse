-- | Batch 2's should-fixes (2026-12-09): the Markdown parser is stack-safe, pictures leave memory when they leave the
-- | screen (capped), and a one-tap card ignores clicks for its first 400 ms.
module Test.ShouldFixSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (dropImageUrl)
import Component.CardsHelpers (armCards, armMs, armed)
import Data.Array (length, range, replicate, (!!))
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.String (joinWith)
import Data.Tuple (Tuple(..), snd)
import Component.ImagesHelpers (imagePlan, maxImages)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Markdown (Block(..), Inline(..), parse, spanWhile) as MD
import Data.List as L

spec :: Spec Unit
spec = do
  describe "Markdown is stack-safe" do
    it "a 20,000-line paragraph parses (one Para, 19,999 breaks)" do
      let blocks = MD.parse (joinWith "\n" (map (\i -> "line " <> show i) (range 1 20000)))
      length blocks `shouldEqual` 1
      case blocks !! 0 of
        Just (MD.Para xs) -> length xs `shouldEqual` 39999
        _ -> 1 `shouldEqual` 0
    it "20,000 bullets, numbered lines, quote lines and a 20,000-line code block each parse" do
      let many f = joinWith "\n" (map f (range 1 20000))
      case MD.parse (many (\i -> "- item " <> show i)) of
        [ MD.Bullets xs ] -> length xs `shouldEqual` 20000
        _ -> 1 `shouldEqual` 0
      case MD.parse (many (\i -> show (i `mod` 9 + 1) <> ". n")) of
        [ MD.Numbered xs ] -> length xs `shouldEqual` 20000
        _ -> 1 `shouldEqual` 0
      length (MD.parse (many (\_ -> "> q"))) `shouldEqual` 1
      case MD.parse ("```\n" <> many (\i -> "code " <> show i) <> "\n```\nafter") of
        [ MD.CodeBlock _, MD.Para [ MD.Plain "after" ] ] -> pure unit
        other -> show other `shouldEqual` "a code block then a paragraph"
    it "20,000 alternating blocks (heading, blank, rule) parse in order" do
      let blocks = MD.parse (joinWith "\n" (replicate 10000 "# h\n---"))
      length blocks `shouldEqual` 20000
      (blocks !! 1) `shouldEqual` Just MD.Rule
    it "spanWhile keeps order and stops at the first line that fails" do
      let r = MD.spanWhile (_ /= "x") (L.fromFoldable [ "a", "b", "x", "c" ])
      r.init `shouldEqual` [ "a", "b" ]
      L.length r.rest `shouldEqual` 2

  describe "pictures held as object URLs" do
    let held = M.fromFoldable [ Tuple "img_a" "blob:a", Tuple "img_b" "blob:b", Tuple "img_c" "" ]
    it "a picture no longer on screen is revoked and dropped; a loading one is dropped without a revoke" do
      let p = imagePlan maxImages [ "img_b", "img_d" ] held
      M.toUnfoldable p.keep `shouldEqual` [ Tuple "img_b" "blob:b" ]
      p.revoke `shouldEqual` [ "blob:a" ]
      p.fetch `shouldEqual` [ "img_d" ]
    it "nothing on screen (Chat hidden, rows closed): every URL is revoked" do
      let p = imagePlan maxImages [] held
      M.size p.keep `shouldEqual` 0
      p.revoke `shouldEqual` [ "blob:a", "blob:b" ]
    it "the map is capped: only the newest `cap` pictures are kept or fetched" do
      let ids = map (\i -> "img_" <> show (1000 + i)) (range 1 60)
      let p0 = imagePlan maxImages ids M.empty
      length p0.fetch `shouldEqual` maxImages
      (p0.fetch !! 0) `shouldEqual` Just "img_1013"
      let full = M.fromFoldable (map (\i -> Tuple i ("blob:" <> i)) ids)
      let p1 = imagePlan maxImages ids full
      M.size p1.keep `shouldEqual` maxImages
      length p1.revoke `shouldEqual` 12
      p1.fetch `shouldEqual` []
    it "a duplicate id on screen is fetched once" do
      (imagePlan 3 [ "img_x", "img_x", "img_y" ] M.empty).fetch `shouldEqual` [ "img_x", "img_y" ]
    it "the mock bridge records a revoke" do
      (snd (runMock (world []) (dropImageUrl "blob:a"))).calls `shouldEqual` [ "REVOKE blob:a" ]

  describe "one-tap arm delay" do
    it "a card drawn at t ignores clicks until t + 400 ms" do
      let m = armCards 1000.0 [ "q1" ] M.empty
      armed 1000.0 m "q1" `shouldEqual` false
      armed 1399.0 m "q1" `shouldEqual` false
      armed (1000.0 + armMs) m "q1" `shouldEqual` true
      armed 5000.0 m "nope" `shouldEqual` false
    it "a card already drawn keeps its time; a new one gets now; a gone one is dropped" do
      let m1 = armCards 1000.0 [ "q1" ] M.empty
      let m2 = armCards 3000.0 [ "q1", "q2" ] m1
      M.lookup "q1" m2 `shouldEqual` Just 1000.0
      M.lookup "q2" m2 `shouldEqual` Just 3000.0
      M.member "q1" (armCards 4000.0 [ "q2" ] m2) `shouldEqual` false
