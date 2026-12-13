-- | The header's brand (to-do #267): the Roundhouse icon (the 180 px apple-touch-icon, the file the bridge and the
-- | app's BoardShell both serve beside index.html) drawn left of the "Roundhouse" title.
module Test.BrandSpec where

import Prelude

import Component.View (brand)
import Data.Array (elemIndex, filter)
import Data.Maybe (isJust)
import Data.String (Pattern(..), contains)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "the header's brand (#267)" do
  let facts = htmlFacts brand
  it "draws the Roundhouse icon from the 180 px apple-touch-icon" do
    filter (contains (Pattern "src=")) facts `shouldEqual` [ "src=apple-touch-icon.png" ]
    isJust (elemIndex "testid=board.brand.icon" facts) `shouldEqual` true
  it "puts the icon before (left of) the title" do
    let at x = elemIndex x facts
    (at "testid=board.brand.icon" < at "text=Roundhouse" && isJust (at "text=Roundhouse")) `shouldEqual` true
