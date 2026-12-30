-- | Phone approvals through a relay (Bridge.Types.Phone): the status field decodes only when the bridge sends it (its
-- | setting on), the QR answer is checked before it is drawn, the dark runs are right, and the one POST each button makes.
-- | Settings (msgs #456 / #458): the header gear and its page's Devices section, with no full-width phone bar; msg #495 /
-- | #496 (to-do #327): a full-window page, and "device", not "phone", in every word he reads.
module Test.PhoneSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (phoneForget, phonePair)
import Bridge.Types.Phone (Phone, decodeQr, gaugeShown, meterPct, meterText, phoneLine, qrRuns, usagePeak)
import Bridge.Types.BridgeSettings (decodeBridgeSettings)
import Bridge.Types.Shell (browserShell)
import Component.Action (Action)
import Component.SettingsTab (Tab(..))
import Component.WatchersSettings (gitlabHostIdle)
import Component.Settings (Attention(..), SettingsView, attention, gearButton, sheet, usageGauge)
import Data.Array (elem, filter)
import Data.Foldable (for_)
import Data.String (Pattern(..), Replacement(..), contains, replaceAll)
import Halogen.HTML as HH
import Bridge.Types.Status (decodeStatus)
import Data.Argonaut.Core (stringify)
import Data.Array (length, replicate)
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

cloudflareAt :: Maybe Phone
cloudflareAt = phoneOf """{"relay": "https://r.invalid", "paired": {"name": "P", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null, "usage": {"today": 24680, "limit": 100000, "pct": 24.7, "level": "ok", "day": "2026-12-14", "source": "cloudflare", "durableObjects": 3100}}"""

waiting :: Maybe Phone
waiting = phoneOf """{"relay": "https://relay.invalid", "paired": null, "pairing": {"state": "waiting", "expiresAt": 5}}"""

view :: Maybe Phone -> SettingsView
view phone = { phone, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: Nothing, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native: false, now: 3600000.0, shell: browserShell, profileForm: Nothing, removing: Nothing, watchers: Nothing, watchersError: Nothing, codeHost: Nothing, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, gitlabHost: gitlabHostIdle, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, ownUi: { form: Nothing, deleting: Nothing }, tokens: Nothing, tokensError: Nothing, paceDraft: { used: Nothing, reset: Nothing, error: Nothing }, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab: Connection, liveRoad: "", origins: { devices: [], apps: [], edit: Nothing, error: Nothing }, hiddenTabs: [], tabsError: Nothing, shownTabs: [], history: "", transcript: { busy: false, line: "", saved: false, note: Nothing }, messageBox: { on: true, works: true }, installs: Nothing }

-- | Two paired devices (to-do #341): the bridge's list, each with its id and when it was last heard from.
two :: Maybe Phone
two = phoneOf """{"relay": "https://relay.invalid", "paired": {"name": "iPad", "code": "AB12-CD34", "pairedAt": 1}, "pairing": null, "devices": [{"id": "pid-ipad-0000000000000", "name": "iPad", "code": "AB12-CD34", "pairedAt": 1, "lastSeenAt": 3540000}, {"id": "pid-iphone-00000000000", "name": "iPhone", "code": "EF56-7890", "pairedAt": 2, "lastSeenAt": 3599000}]}"""

qr21 :: { rows :: Array String, expiresAt :: Number, text :: String }
qr21 = { rows: replicate 21 (fromCharArray (replicate 21 '1')), expiresAt: 9.0, text: "rhpair1:AAAA:BBBB:https://relay.example" }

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
        has "text=This Mac's devices" words `shouldEqual` true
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
        Just u -> do
          meterText u.today u.limit `shouldEqual` "12,345 of 100,000 today"
          u.source `shouldEqual` "relay"
        Nothing -> fail "usage does not decode"
      has "text=12,345 of 100,000 today" (settingsFacts (sheet (view (usedAt 12345 "ok")))) `shouldEqual` true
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
    it "the meter (to-do #359): the bar's math, Cloudflare's count with its Durable Objects row, the relay's own says whose it is" do
      meterPct 24680.0 100000.0 `shouldEqual` 24.68
      meterPct 120000.0 100000.0 `shouldEqual` 100.0
      meterPct 5.0 0.0 `shouldEqual` 0.0
      let cf = settingsFacts (sheet (view cloudflareAt))
      has "testid=board.usage.workers" cf `shouldEqual` true
      has "text=24,680 of 100,000 today" cf `shouldEqual` true
      has "testid=board.usage.durableObjects" cf `shouldEqual` true
      has "text=3,100 of 100,000 today" cf `shouldEqual` true
      has "testid=board.usage.source.cloudflare" cf `shouldEqual` true
      has "text=Cloudflare's own count for your account: every Worker request, from 00:00 UTC." cf `shouldEqual` true
      let own = settingsFacts (sheet (view (usedAt 504 "ok")))
      has "testid=board.usage.source.relay" own `shouldEqual` true
      has "testid=board.usage.durableObjects" own `shouldEqual` false
      A.length (filter (contains (Pattern "Counted by the relay: this Mac's devices only")) own) `shouldEqual` 1
    it "the header's gauge: only from 50% of either limit, with its percent and the level's colour; it opens Settings" do
      let gauge p = settingsFacts (usageGauge (view p))
      has "testid=board.relayGauge" (gauge (usedAt 49000 "ok")) `shouldEqual` false
      has "testid=board.relayGauge" (gauge (usedAt 62000 "ok")) `shouldEqual` true
      has "text=62%" (gauge (usedAt 62000 "ok")) `shouldEqual` true
      has "class=relay-gauge warn" (gauge (usedAt 81000 "warn")) `shouldEqual` true
      has "class=relay-gauge error" (gauge (usedAt 96000 "error")) `shouldEqual` true
      case cloudflareAt >>= _.usage of
        Just u -> do
          usagePeak u `shouldEqual` 24.68
          gaugeShown (u { durableObjects = Just 51000.0 }) `shouldEqual` true
        Nothing -> fail "Cloudflare's usage does not decode"
    it "the app's bundled board: the meter from the bridge settings (no phone in its status), and the gauge too" do
      let
        b = parse """{"settings": [], "devices": [{"id": "pid-ipad-0000000000000", "name": "iPad", "code": "AB12-CD34"}], "usage": {"today": 70000, "limit": 100000, "pct": 70, "level": "ok", "source": "cloudflare"}}""" >>= decodeBridgeSettings
        v = (view Nothing) { native = true, bridge = b }
      has "text=70,000 of 100,000 today" (settingsFacts (sheet v)) `shouldEqual` true
      has "text=70%" (settingsFacts (usageGauge v)) `shouldEqual` true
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
  it "a QR answer is drawn from the pairing text, and a text too long for a code is no answer" do
    let
      ok = """{"text": "rhpair1:abc:https://ntfy.sh", "expiresAt": 9}"""
      long = "{\"text\": \"" <> fromCharArray (replicate 300 'y') <> "\", \"expiresAt\": 9}"
      none = """{"expiresAt": 9}"""
    map (_.rows >>> length) (parse ok >>= decodeQr) `shouldEqual` Just 29
    isNothing (parse long >>= decodeQr) `shouldEqual` true
    isNothing (parse none >>= decodeQr) `shouldEqual` true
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
