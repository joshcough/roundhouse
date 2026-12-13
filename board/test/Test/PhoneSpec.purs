-- | Phone approvals through a relay (Bridge.Types.Phone): the status field decodes only when the bridge sends it (its
-- | setting on), the QR answer is checked before it is drawn, the dark runs are right, and the one POST each button makes.
module Test.PhoneSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (phoneForget, phonePair)
import Bridge.Types.Phone (decodeQr, phoneLine, qrRuns)
import Bridge.Types.Status (decodeStatus)
import Data.Argonaut.Core (stringify)
import Data.Array (replicate)
import Data.Maybe (Maybe(..), isJust, isNothing)
import Data.String (joinWith)
import Data.String.CodeUnits (fromCharArray)
import Data.Tuple (snd)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

spec :: Spec Unit
spec = describe "Phone approvals (relay)" do
  it "no `phone` in the status (the setting off): nothing to show" do
    case parse """{"aiState": "live", "approvals": "off"}""" >>= decodeStatus of
      Just st -> isNothing st.phone `shouldEqual` true
      Nothing -> fail "status does not decode"
  it "a paired phone and a pairing in progress decode into their lines" do
    case parse """{"phone": {"relay": "https://ntfy.sh", "paired": {"name": "iPhone", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null}}""" >>= decodeStatus of
      Just { phone: Just p } -> phoneLine p `shouldEqual` "Phone approvals: paired with iPhone (code AB12-CD34)."
      _ -> fail "phone does not decode"
    case parse """{"phone": {"relay": "https://ntfy.sh", "paired": null, "pairing": {"state": "failed", "expiresAt": 5, "why": "the typed code did not match the phone's"}}}""" >>= decodeStatus of
      Just { phone: Just p } -> phoneLine p `shouldEqual` "Pairing failed: the typed code did not match the phone's."
      _ -> fail "phone does not decode"
  it "a QR answer must be square rows of 0 and 1, at least 21 wide" do
    let
      row = fromCharArray (replicate 21 '1')
      ok = """{"rows": [""" <> joinRows (replicate 21 row) <> """], "expiresAt": 9}"""
      bad = """{"rows": ["012"], "expiresAt": 9}"""
    isJust (parse ok >>= decodeQr) `shouldEqual` true
    isNothing (parse bad >>= decodeQr) `shouldEqual` true
  it "dark runs: one rectangle per run, at its row and column" do
    qrRuns [ "0110", "1001" ] `shouldEqual` [ { x: 1, y: 0, w: 2 }, { x: 0, y: 1, w: 1 }, { x: 3, y: 1, w: 1 } ]
  it "Pair and Forget each post {} to their route" do
    let w1 = snd (runMock (world []) phonePair)
    w1.calls `shouldEqual` [ "POST ../v1/phone/pair" ]
    map stringify w1.posted `shouldEqual` [ "{}" ]
    let w2 = snd (runMock (world []) phoneForget)
    w2.calls `shouldEqual` [ "POST ../v1/phone/forget" ]
  where
  joinRows rs = joinWith ", " (map (\r -> "\"" <> r <> "\"") rs)
