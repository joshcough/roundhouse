-- | To-do #3383: the board's own drop-down: where it goes, what a search leaves, what a typed letter lands on, and that
-- | no panel draws the browser's own <select> (nothing can be pressed, and no picture taken, while one is open).
module Test.PickMenuSpec where

import Prelude

import Component.Menu as Menu
import Data.Array (filter)
import Data.String (Pattern(..), contains)
import Data.Traversable (traverse)
import Data.String.CodeUnits (takeRight)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile, readdir)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.PickMenu (Rect, matching, place, typeTo)

screen :: Rect
screen = { left: 8.0, right: 367.0, top: 8.0, bottom: 804.0 }

at :: Number -> Number -> Rect
at left top = { left, right: left + 100.0, top, bottom: top + 44.0 }

spec :: Spec Unit
spec = describe "the board's own drop-down (to-do #3383)" do
  it "goes under its button, and from the button's right side when it would leave the screen" do
    place { button: at 20.0 100.0, menu: { w: 200.0, h: 300.0 }, room: screen, was: "" } `shouldEqual` { x: 20.0, y: 148.0, w: 200.0, h: 300.0, side: "below" }
    (place { button: at 260.0 100.0, menu: { w: 200.0, h: 300.0 }, room: screen, was: "" }).x `shouldEqual` 160.0
    (place { button: at 40.0 100.0, menu: { w: 500.0, h: 300.0 }, room: screen, was: "" }) `shouldEqual` { x: 8.0, y: 148.0, w: 359.0, h: 300.0, side: "below" }

  it "goes over its button when there is no room below, and as tall as fits when neither side has room" do
    place { button: at 20.0 700.0, menu: { w: 200.0, h: 300.0 }, room: screen, was: "" } `shouldEqual` { x: 20.0, y: 396.0, w: 200.0, h: 300.0, side: "over" }
    place { button: at 20.0 300.0, menu: { w: 200.0, h: 900.0 }, room: screen, was: "" } `shouldEqual` { x: 20.0, y: 348.0, w: 200.0, h: 456.0, side: "below" }

  it "keeps its side while a search changes its height" do
    (place { button: at 20.0 500.0, menu: { w: 200.0, h: 100.0 }, room: screen, was: "over" }) `shouldEqual` { x: 20.0, y: 396.0, w: 200.0, h: 100.0, side: "over" }

  it "a search leaves the rows with every typed word in their short or whole name, whatever the case or accents" do
    let rows = [ Menu.row "" "All projects", Menu.whole "acme/shop-api" (Menu.row "a" "shop-api"), Menu.row "b" "Café menu" ]
    map _.v (matching rows "SHOP acme") `shouldEqual` [ "a" ]
    map _.v (matching rows "cafe") `shouldEqual` [ "b" ]
    map _.v (matching rows "  ") `shouldEqual` [ "", "a", "b" ]
    map _.v (matching rows "zzz") `shouldEqual` []

  it "typed letters make a word; the same letter again goes to the next row; after a second it starts again" do
    let
      names = [ "5 minutes", "Daily", "Default", "Off" ]
      one = typeTo { names, lit: 0, typed: "", at: -10000.0, letter: "d", now: 0.0 }
      again = typeTo { names, lit: one.row, typed: one.typed, at: one.at, letter: "D", now: 200.0 }
    [ one.row, again.row ] `shouldEqual` [ 1, 2 ]
    (typeTo { names, lit: 1, typed: "d", at: 0.0, letter: "e", now: 200.0 }).row `shouldEqual` 2
    (typeTo { names, lit: 1, typed: "d", at: 0.0, letter: "o", now: 1500.0 }).row `shouldEqual` 3
    (typeTo { names, lit: 1, typed: "", at: 0.0, letter: "x", now: 1500.0 }).row `shouldEqual` (-1)

  it "no panel draws a <select>: every drop-down is Component.Menu's" do
    let dir = "src/Component/"
    files <- liftEffect (filter (\f -> takeRight 5 f == ".purs") <$> readdir dir)
    old <- traverse (\f -> { f, text: _ } <$> liftEffect (readTextFile UTF8 (dir <> f))) files
    map _.f (filter (contains (Pattern "HH.select ") <<< _.text) old) `shouldEqual` []
