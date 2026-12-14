-- | Phone approvals through a relay (Bridge.Types.Phone): the status field decodes only when the bridge sends it (its
-- | setting on), the QR answer is checked before it is drawn, the dark runs are right, and the one POST each button makes.
-- | Settings (msgs #456 / #458): the header gear and its page's Devices section, with no full-width phone bar; msg #495 /
-- | #496 (to-do #327): a full-window page, and "device", not "phone", in every word he reads.
module Test.PhoneSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (phoneForget, phonePair)
import Bridge.Types.Phone (Phone, decodeQr, phoneLine, qrRuns, usageLine)
import Bridge.Types.Shell (browserShell)
import Component.Action (Action)
import Component.Settings (Attention(..), SettingsView, attention, gearButton, sheet)
import Data.Array (elem, filter)
import Data.Foldable (for_)
import Data.String (Pattern(..), Replacement(..), contains, replaceAll)
import Halogen.HTML as HH
import Bridge.Types.Status (decodeStatus)
import Data.Argonaut.Core (stringify)
import Data.Array (replicate)
import Data.Array as A
import Data.Maybe (Maybe(..), isJust, isNothing, maybe)
import Data.String (joinWith)
import Data.String.CodeUnits (fromCharArray)
import Data.Tuple (snd)
import Data.Int (toNumber)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

foreign import settingsFacts :: forall w. HH.HTML w Action -> Array String

phoneOf :: String -> Maybe Phone
phoneOf j = parse ("{\"phone\": " <> j <> "}") >>= decodeStatus >>= _.phone

unpaired :: Maybe Phone
unpaired = phoneOf """{"relay": "https://relay.invalid", "paired": null, "pairing": null}"""

paired :: Maybe Phone
paired = phoneOf """{"relay": "https://relay.invalid", "paired": {"name": "Test iPad", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null}"""

usedAt :: Int -> String -> Maybe Phone
usedAt today level = phoneOf ("""{"relay": "https://r.invalid", "paired": {"name": "P", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null, "usage": {"today": """ <> show today <> """, "limit": 100000, "pct": """ <> show (toNumber today / 1000.0) <> """, "level": """" <> level <> """"}}""")

waiting :: Maybe Phone
waiting = phoneOf """{"relay": "https://relay.invalid", "paired": null, "pairing": {"state": "waiting", "expiresAt": 5}}"""

view :: Maybe Phone -> SettingsView
view phone = { phone, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: Nothing, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native: false, now: 3600000.0, shell: browserShell, profileForm: Nothing, removing: Nothing }

-- | Two paired devices (to-do #341): the bridge's list, each with its id and when it was last heard from.
two :: Maybe Phone
two = phoneOf """{"relay": "https://relay.invalid", "paired": {"name": "iPad", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null, "devices": [{"id": "pid-ipad-0000000000000", "name": "iPad", "code": "AB12-CD34", "pairedAt": 1, "lastSeenAt": 3540000}, {"id": "pid-iphone-00000000000", "name": "iPhone", "code": "EF56-7890", "pairedAt": 2, "lastSeenAt": 3599000}]}"""

qr21 :: { rows :: Array String, expiresAt :: Number }
qr21 = { rows: replicate 21 (fromCharArray (replicate 21 '1')), expiresAt: 9.0 }

has :: String -> Array String -> Boolean
has = elem

spec :: Spec Unit
spec = describe "Phone approvals (relay)" do
  describe "Settings: the header gear and its Phone section (msgs #456 / #458)" do
    it "the gear is always drawn; no dot with nothing to see to, the setting off or a phone paired" do
      for_ [ view Nothing, view unpaired, view paired ] \v -> do
        let f = settingsFacts (gearButton v)
        has "testid=board.settingsBtn" f `shouldEqual` true
        A.length (filter (contains (Pattern "testid=board.settingsDot")) f) `shouldEqual` 0
        attention v `shouldEqual` Nothing
    it "an amber dot while a pairing waits (the bridge's word or a code on screen), a red one on a refusal" do
      attention (view waiting) `shouldEqual` Just Waiting
      attention ((view unpaired) { phoneQr = Just qr21 }) `shouldEqual` Just Waiting
      has "testid=board.settingsDot.waiting" (settingsFacts (gearButton (view waiting))) `shouldEqual` true
      let refused = (view paired) { phoneError = Just "the relay did not answer" }
      attention refused `shouldEqual` Just Problem
      has "testid=board.settingsDot.problem" (settingsFacts (gearButton refused)) `shouldEqual` true
      has "aria=Settings (a device request was refused)" (settingsFacts (gearButton refused)) `shouldEqual` true
    it "a full-window page (msg #495): no backdrop or side panel, the sections in one grid, Close" do
      let f = settingsFacts (sheet (view paired))
      has "class=settings-sections" f `shouldEqual` true
      has "class=settings-backdrop" f `shouldEqual` false
      has "aria=Settings" f `shouldEqual` true
      has "testid=board.settingsClose" f `shouldEqual` true
    it "says device, not phone (msg #496: he pairs iPads)" do
      for_ [ view Nothing, view unpaired, view paired, view waiting ] \v -> do
        let words = filter (contains (Pattern "text=")) (settingsFacts (sheet v))
        has "text=Devices" words `shouldEqual` true
        let bare w = replaceAll (Pattern "iPhone") (Replacement "") w -- "iPhone or iPad" is fine; "phone" alone is not
        filter (\w -> contains (Pattern "phone") (bare w) || contains (Pattern "Phone") (bare w)) words `shouldEqual` []
    it "the setting off: the Devices section says so and offers no Pair" do
      let f = settingsFacts (sheet (view Nothing))
      has "testid=board.settings.phone" f `shouldEqual` true
      has "testid=board.phoneOff" f `shouldEqual` true
      has "testid=board.phonePair" f `shouldEqual` false
    it "unpaired: the line and Pair a device; no Forget, no code" do
      let f = settingsFacts (sheet (view unpaired))
      has "text=No device is paired yet. Pair one to answer Claude's requests from it." f `shouldEqual` true
      has "testid=board.phonePair" f `shouldEqual` true
      has "text=Pair a device" f `shouldEqual` true
      has "testid=board.phoneForget" f `shouldEqual` false
      has "testid=board.phoneQr" f `shouldEqual` false
    it "paired: Pair another device and the device's own row with Forget (an older bridge: its one device, no id)" do
      let f = settingsFacts (sheet (view paired))
      has "text=Pair another device" f `shouldEqual` true
      has "text=Forget" f `shouldEqual` true
      has "testid=board.phoneForget" f `shouldEqual` true
      has "text=Test iPad (code AB12-CD34)" f `shouldEqual` true
      map _.id (maybe [] _.devices paired) `shouldEqual` [ "" ]
    it "two devices (to-do #341): one row each with its name, last seen and its own Forget; the line says both get requests" do
      let f = settingsFacts (sheet (view two))
      A.length (filter (_ == "testid=board.device") f) `shouldEqual` 2
      A.length (filter (_ == "testid=board.phoneForget") f) `shouldEqual` 2
      has "text=iPad (code AB12-CD34)" f `shouldEqual` true
      has "text=iPhone (code EF56-7890)" f `shouldEqual` true
      has "aria=Forget iPhone" f `shouldEqual` true
      has "text=last seen 1m ago" f `shouldEqual` true
      has "text=last seen just now" f `shouldEqual` true
      has "text=2 devices are paired. Claude's requests go to each; the first answer counts." f `shouldEqual` true
      has "text=Pair another device" f `shouldEqual` true
    it "pairing: the QR code and Hide code instead of Pair" do
      let f = settingsFacts (sheet ((view waiting) { phoneQr = Just qr21 }))
      has "testid=board.phoneQr" f `shouldEqual` true
      has "testid=board.phoneHide" f `shouldEqual` true
      has "testid=board.phonePair" f `shouldEqual` false
    it "the relay's count for today: its line always, a warning at 80%, an alarm at 95%, and the gear's dot" do
      case usedAt 12345 "ok" >>= _.usage of
        Just u -> usageLine u `shouldEqual` "Relay today: 12,345 requests (12.3% of the free daily limit)"
        Nothing -> fail "usage does not decode"
      let ok = settingsFacts (sheet (view (usedAt 12345 "ok")))
      has "testid=board.phoneUsage" ok `shouldEqual` true
      has "testid=board.phoneUsage.warn" ok `shouldEqual` false
      attention (view (usedAt 12345 "ok")) `shouldEqual` Nothing
      has "testid=board.phoneUsage.warn" (settingsFacts (sheet (view (usedAt 81000 "warn")))) `shouldEqual` true
      attention (view (usedAt 81000 "warn")) `shouldEqual` Just BudgetLow
      has "testid=board.settingsDot.budget-low" (settingsFacts (gearButton (view (usedAt 81000 "warn")))) `shouldEqual` true
      has "testid=board.phoneUsage.error" (settingsFacts (sheet (view (usedAt 96000 "error")))) `shouldEqual` true
      attention (view (usedAt 96000 "error")) `shouldEqual` Just BudgetOut
      has "aria=Settings (the relay has used 95% of today's free requests)" (settingsFacts (gearButton (view (usedAt 96000 "error")))) `shouldEqual` true
      isNothing (paired >>= _.usage) `shouldEqual` true
    it "a refusal's words show in the section" do
      let f = settingsFacts (sheet ((view unpaired) { phoneError = Just "the relay did not answer" }))
      has "testid=board.phoneError" f `shouldEqual` true
      has "text=the relay did not answer" f `shouldEqual` true
  it "no `phone` in the status (the setting off): nothing to show" do
    case parse """{"aiState": "live", "approvals": "off"}""" >>= decodeStatus of
      Just st -> isNothing st.phone `shouldEqual` true
      Nothing -> fail "status does not decode"
  it "a paired phone and a pairing in progress decode into their lines" do
    case parse """{"phone": {"relay": "https://ntfy.sh", "paired": {"name": "iPhone", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null}}""" >>= decodeStatus of
      Just { phone: Just p } -> phoneLine p `shouldEqual` "Paired with iPhone (code AB12-CD34). Claude's requests go to it."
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
    let w2 = snd (runMock (world []) (phoneForget ""))
    w2.calls `shouldEqual` [ "POST ../v1/phone/forget" ]
    map stringify w2.posted `shouldEqual` [ "{}" ]
    let w3 = snd (runMock (world []) (phoneForget "pid-iphone-00000000000"))
    map stringify w3.posted `shouldEqual` [ "{\"id\":\"pid-iphone-00000000000\"}" ]
  where
  joinRows rs = joinWith ", " (map (\r -> "\"" <> r <> "\"") rs)
