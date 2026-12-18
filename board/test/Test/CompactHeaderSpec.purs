-- | Compact in the header (to-dos #1479, #1492): the button sits directly left of the Settings gear, after the
-- | connection chip, on every width; its greyed reason is words in the status line (a touch screen shows no tooltip).
module Test.CompactHeaderSpec where

import Prelude

import Bridge.Types.Status (decodeStatus)
import Component.Board (header, initialState)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, elemIndex, filter, findIndex)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Effect.Class (liftEffect)
import Effect.Ref as Ref
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "Compact in the header (#1492)" do
  it "the button is directly left of the gear, after the connection chip; the reason is in the status words" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live","compact":{"ready":false,"why":"1 worker is still running."}}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
      ids = filter (contains (Pattern "testid=")) f
      at x = elemIndex x ids
    map (_ + 1) (at "testid=board.compact") `shouldEqual` at "testid=board.settingsBtn"
    (at "testid=board.conn" < at "testid=board.compact") `shouldEqual` true
    (at "testid=board.compactWhy" < at "testid=board.conn") `shouldEqual` true
    elem "text=Compact waits: 1 worker is still running." f `shouldEqual` true
  it "no compact in the status: no button and no words" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live"}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
    findIndex (contains (Pattern "board.compact")) f `shouldEqual` Nothing
