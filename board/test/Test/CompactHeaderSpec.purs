-- | Compact in the header (to-dos #1479, #1492): the button sits directly left of the Settings gear, after the
-- | connection chip, on every width; no standing reason line (#1559): a blocked press shows why, beside the button.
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
  it "the button is directly left of the gear, after the connection chip; no standing reason line" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live","compact":{"ready":false,"why":"1 worker is still running."}}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
      ids = filter (contains (Pattern "testid=")) f
      at x = elemIndex x ids
    map (_ + 1) (at "testid=board.compact") `shouldEqual` at "testid=board.settingsBtn"
    (at "testid=board.conn" < at "testid=board.compact") `shouldEqual` true
    at "testid=board.compactWhy" `shouldEqual` Nothing
    elem "text=Compact waits: 1 worker is still running." f `shouldEqual` false
  it "no compact in the status: no button and no words" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live"}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
    findIndex (contains (Pattern "board.compact")) f `shouldEqual` Nothing
  it "a blocked press's answer shows at the button, in the status words" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live","compact":{"ready":false,"why":"1 question is waiting for you."}}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st, compactNote = Just { text: "Can't compact yet: 1 question is waiting for you.", at: 0.0 } }))
    elem "text=Can't compact yet: 1 question is waiting for you." f `shouldEqual` true
  -- story #357: with `session` (Clear and Restart) the header draws one Claude chip in Compact's place, opening a menu
  it "with session: one Claude chip directly left of the gear, no separate Compact button" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser sessionJson) >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
      ids = filter (contains (Pattern "testid=")) f
      at x = elemIndex x ids
    map (_ + 1) (at "testid=board.session") `shouldEqual` at "testid=board.settingsBtn"
    at "testid=board.compact" `shouldEqual` Nothing
    at "testid=board.sessionMenu" `shouldEqual` Nothing
  it "the open menu lists Compact, Clear and Restart; a greyed one says why; Restart's question names what stops" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser sessionJson) >>= decodeStatus
      base = (initialState { key: "k", token: ref, native: false }) { status = st, sessionMenu = true }
      f = htmlFacts (header base)
      g = htmlFacts (header (base { sessionAsk = Just "restart" }))
    map (\k -> elem ("testid=board.session." <> k) f) [ "compact", "clear", "restart" ] `shouldEqual` [ true, true, true ]
    elem "text=Not now: Claude is in the middle of a turn." f `shouldEqual` true
    elem "text=Restart Claude?" g `shouldEqual` true
    elem "text=Claude quits and starts again in the same folder and profile, with an empty conversation. It is in the middle of a turn: that turn stops. 2 running workers stop with it. 1 waiting card closes. To-dos, stories and files stay." g `shouldEqual` true
    elem "text=Restart Claude" g `shouldEqual` true
    elem "text=Cancel" g `shouldEqual` true
  where
  sessionJson = """{"aiState":"live","compact":{"ready":false,"why":"Claude is in the middle of a turn."},"session":{"clear":{"ready":false,"why":"Claude is in the middle of a turn."},"restart":{"ready":true,"why":"","midTurn":true,"workers":2,"cards":1}}}"""
