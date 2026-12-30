-- | To-do #3954: the clock the board is drawn with stands still between steps, so an idle board draws nothing.
module Test.DrawClockSpec (spec) where

import Prelude

import Component.DrawClock (Pace(..), drawnLastOk, drawnNow)
import Data.Array (nub, range)
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), isJust)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Same (alike, same, steady)

spec :: Spec Unit
spec = describe "to-do #3954: an idle board draws nothing" do
  let
    t0 = 1700000040000.0
    minute = map (\i -> t0 + 1000.0 * toNumber i) (range 0 59)
  it "draws the clock every 10 s, every second while something counts, once a minute off the screen" do
    map (\p -> nub (map (drawnNow p) minute)) [ Calm, Away ] `shouldEqual` [ map (\i -> t0 + 10000.0 * toNumber i) (range 0 5), [ t0 ] ]
    map (drawnNow EverySecond) minute `shouldEqual` minute
  it "a round every 3 s is nothing to draw while the bridge answers; its true time while something counts" do
    nub (map (\t -> drawnLastOk Calm t (t - 2000.0)) (map (_ + t0) [ 0.0, 3000.0, 9000.0 ])) `shouldEqual` [ t0 ]
    drawnLastOk EverySecond t0 (t0 - 2000.0) `shouldEqual` (t0 - 2000.0)
    drawnLastOk Calm t0 0.0 `shouldEqual` 0.0 -- never answered stays "Connecting…"
  it "an answer that says the same is the value held until now; one difference deep down is a new one" do
    let
      one n = { id: 1, why: Just { text: "a", at: [ 1.0, n ] } }
      old = one 2.0
    same old (steady old (one 2.0)) `shouldEqual` true
    same old (steady old (one 3.0)) `shouldEqual` false
    alike (Just 1) Nothing `shouldEqual` false
    alike [ 1, 2 ] [ 1 ] `shouldEqual` false
    isJust (steady (Just 1) Nothing) `shouldEqual` false
