-- | Settings' Profiles and This device (to-do #352, Bridge.Types.Shell): the app's `shell` event decodes, Profiles comes
-- | first, a browser shows This Mac with no Add, the app shows every profile with Use / Edit / Delete and Add profile's
-- | two kinds, the header chip only with more than one profile, the app's Bridge section is changeable only when the app
-- | can sign (admin), and the messages the page sends are the agreed shapes.
module Test.ShellSpec where

import Prelude

import Bridge.Types.BridgeSettings (BridgeSettings, decodeBridgeSettings)
import Bridge.Types.Shell (Shell, adminMessage, browserShell, chipName, closedMessage, decodeAdminEvent, decodeShellEvent, helloMessage, prefMessage, profileMessage, profilePushMessage, profileRoadMessage, validPairing, validUrl)
import Component.SettingsTab (Tab(..))
import Component.Settings (SettingsView, profileChip, sections, sheet)
import Data.Argonaut.Core (fromBoolean, stringify)
import Data.Array (elem, length)
import Data.Maybe (Maybe(..), fromMaybe, isJust)
import Test.PhoneSpec (settingsFacts)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

appEvent :: String
appEvent =
  """{"kind": "shell", "active": "A", "admin": true, "note": "",
     "profiles": [
       {"id": "A", "name": "Work", "kind": "relay", "summary": "Relay · relay.example", "url": "", "hasToken": false, "paired": true, "push": true, "road": "relay"},
       {"id": "B", "name": "Home", "kind": "direct", "summary": "Direct · home.tail.ts.net", "url": "https://home.tail.ts.net:8787", "hasToken": true, "paired": false, "push": false}],
     "prefs": [{"key": "notifications", "label": "Notifications", "help": "Claude's notes.", "on": true, "status": "On"},
               {"key": "dictationWhere", "kind": "note", "label": "Where your voice goes when you tap Speak"},
               {"key": "dictationWhere.device", "kind": "choice", "label": "This iPhone only", "help": "Your voice is sent nowhere.", "on": false},
               {"key": "dictationWhere.mac", "kind": "choice", "label": "This iPhone, then your Mac", "help": "Mac step not working yet: your Mac needs the Dictation add-on.", "on": true, "warn": true}]}"""

appShell :: Shell
appShell = fromMaybe browserShell (parse appEvent >>= decodeShellEvent)

bridgeSample :: Maybe BridgeSettings
bridgeSample = parse """{"settings": [{"key": "phoneRelay", "label": "Approve", "help": "", "type": "bool", "value": true, "source": "file", "pinned": false, "live": true, "running": true, "pending": false}], "readOnly": [], "restartNeeded": false, "restart": {"supervised": true}}""" >>= decodeBridgeSettings

view :: Shell -> Boolean -> SettingsView
view shell native = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: bridgeSample, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native, now: 0.0, shell, profileForm: Nothing, removing: Nothing, watchers: Nothing, watchersError: Nothing, watcher: Nothing, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab: Connection }

has :: String -> Array String -> Boolean
has = elem

spec :: Spec Unit
spec = describe "Settings: Profiles and This device (to-do #352)" do
  it "the app's shell event decodes; anything else is not one" do
    length appShell.profiles `shouldEqual` 2
    appShell.app `shouldEqual` true
    appShell.admin `shouldEqual` true
    map _.kind appShell.profiles `shouldEqual` [ "relay", "direct" ]
    (parse """{"kind": "dictation"}""" >>= decodeShellEvent) `shouldEqual` Nothing
    (parse """{"kind": "shell", "active": "A", "profiles": []}""" >>= decodeShellEvent) `shouldEqual` Nothing
    (parse """{"kind": "admin", "error": "Not saved.", "restarting": false}""" >>= decodeAdminEvent) `shouldEqual` Just { error: Just "Not saved.", restarting: false }
    (parse """{"kind": "admin", "error": null, "restarting": true}""" >>= decodeAdminEvent) `shouldEqual` Just { error: Nothing, restarting: true }
  it "to-do #836: Dictation is one choice: a line that asks, then the options as radio rows, the picked one marked" do
    map (\p -> { key: p.key, kind: p.kind, on: p.on }) appShell.prefs `shouldEqual`
      [ { key: "notifications", kind: "switch", on: true } -- an app that names no kind: a switch
      , { key: "dictationWhere", kind: "note", on: false }
      , { key: "dictationWhere.device", kind: "choice", on: false }
      , { key: "dictationWhere.mac", kind: "choice", on: true }
      ]
    (parse """{"kind": "shell", "active": "A", "profiles": [{"id": "A", "name": "X"}], "prefs": [{"key": "k", "label": "L", "kind": "slider"}]}""" >>= decodeShellEvent <#> \s -> map _.kind s.prefs) `shouldEqual` Just [ "switch" ]
    let f = settingsFacts (sheet ((view appShell true) { tab = General }))
    has "text=Where your voice goes when you tap Speak" f `shouldEqual` true
    has "class=bridge-setting bridge-lead" f `shouldEqual` true
    has "class=bridge-setting bridge-choice" f `shouldEqual` true -- This iPhone only: not picked
    has "class=bridge-setting bridge-choice bridge-picked bridge-warn" f `shouldEqual` true -- then your Mac: picked, and not working yet
    map _.warn appShell.prefs `shouldEqual` [ false, false, false, true ]
    has "testid=board.prefToggle.dictationWhere.mac" f `shouldEqual` true
    has "testid=board.prefHelp.dictationWhere.device" f `shouldEqual` true
    has "text=Mac step not working yet: your Mac needs the Dictation add-on." f `shouldEqual` true
    has "testid=board.prefToggle.dictationWhere" f `shouldEqual` false -- the line that asks is not a control
    stringify (prefMessage "dictationWhere.device" true) `shouldEqual` "{\"v\":1,\"op\":\"pref\",\"key\":\"dictationWhere.device\",\"on\":true}"
  it "to-do #544: Connection first, Advanced (the bridge) last; Notifications and Dictation only in the app" do
    map _.id (sections (view browserShell false)) `shouldEqual` [ "display", "connection", "phone", "watchers", "addons", "bridge" ]
    map _.id (sections (view appShell true)) `shouldEqual` [ "display", "connection", "notifications", "phone", "dictation", "watchers", "addons", "bridge" ]
    map _.title (sections (view appShell true)) `shouldEqual` [ "", "Connection", "", "Devices", "Dictation", "", "", "" ]
  it "to-do #544: a relay-paired live profile with no address shows its road and Add this Mac's address; Edit takes an address" do
    let f = settingsFacts (sheet (view appShell true))
    has "testid=board.profileRoad" f `shouldEqual` true
    has "text=Automatic" f `shouldEqual` true
    has "text=Relay only" f `shouldEqual` true
    has "testid=board.profileAddAddress" f `shouldEqual` true
    has "text=Add this Mac's address" f `shouldEqual` true
    let r = settingsFacts (sheet ((view appShell true) { profileForm = Just { mode: "edit", id: "A", name: "Work", url: "", token: Nothing, pairing: "" } }))
    has "testid=board.profileUrl" r `shouldEqual` true
    has "testid=board.profileToken" r `shouldEqual` true
    has "text=Pair again (scan QR)" r `shouldEqual` true
    has "testid=board.profileAddAddress" r `shouldEqual` false
    let b = settingsFacts (sheet (view browserShell false))
    has "testid=board.profileRoad" b `shouldEqual` false
    stringify (profileRoadMessage "A" "auto") `shouldEqual` "{\"v\":1,\"op\":\"profile\",\"action\":\"road\",\"id\":\"A\",\"road\":\"auto\"}"
  it "the app's demo: Try the demo while it is offered; when live, how to leave it; never in a browser or an old app" do
    appShell.demo `shouldEqual` ""
    has "testid=board.profileDemo" (settingsFacts (sheet (view appShell true))) `shouldEqual` false
    has "testid=board.profileDemo" (settingsFacts (sheet (view browserShell false))) `shouldEqual` false
    let offered = fromMaybe browserShell (parse """{"kind": "shell", "active": "A", "demo": "offered", "profiles": [{"id": "A", "name": "My Mac"}]}""" >>= decodeShellEvent)
    let o = settingsFacts (sheet (view offered true))
    has "testid=board.profileDemo" o `shouldEqual` true
    has "text=Try the demo" o `shouldEqual` true
    has "testid=board.profileDemoNote" o `shouldEqual` false
    let live = fromMaybe browserShell (parse """{"kind": "shell", "active": "D", "demo": "live", "profiles": [{"id": "A", "name": "My Mac"}, {"id": "D", "name": "Demo"}]}""" >>= decodeShellEvent)
    let l = settingsFacts (sheet (view live true))
    has "testid=board.profileDemo" l `shouldEqual` false
    has "testid=board.profileDemoNote" l `shouldEqual` true
    has "aria=Use My Mac" l `shouldEqual` true
    (parse """{"kind": "shell", "active": "A", "demo": "nonsense", "profiles": [{"id": "A", "name": "X"}]}""" >>= decodeShellEvent <#> _.demo) `shouldEqual` Just ""
  it "a browser: This Mac, live, and no Add (says where to add one)" do
    let f = settingsFacts (sheet (view browserShell false))
    has "testid=board.profile.This Mac" f `shouldEqual` true
    has "testid=board.profileBrowser" f `shouldEqual` true
    has "testid=board.profileAdd" f `shouldEqual` false
    has "testid=board.profileUse" f `shouldEqual` false
  it "the app: Use on the other profile, Test on the live one, Add profile, and the two kinds to add" do
    let f = settingsFacts (sheet (view appShell true))
    has "testid=board.profile.Work" f `shouldEqual` true
    has "aria=Use Home" f `shouldEqual` true
    has "aria=Use Work" f `shouldEqual` false
    has "aria=Delete Home" f `shouldEqual` true
    has "aria=Delete Work" f `shouldEqual` false
    has "testid=board.profileTest" f `shouldEqual` true
    has "testid=board.profileAdd" f `shouldEqual` true
    let c = settingsFacts (sheet ((view appShell true) { profileForm = Just { mode: "choose", id: "", name: "", url: "", token: Nothing, pairing: "" } }))
    has "text=Relay (scan QR)" c `shouldEqual` true
    has "text=Direct address" c `shouldEqual` true
    let e = settingsFacts (sheet ((view appShell true) { profileForm = Just { mode: "edit", id: "B", name: "Home", url: "https://home.tail.ts.net:8787", token: Nothing, pairing: "" } }))
    has "testid=board.profileUrl" e `shouldEqual` true
    let r = settingsFacts (sheet ((view appShell true) { profileForm = Just { mode: "edit", id: "A", name: "Work", url: "", token: Nothing, pairing: "" } }))
    has "text=Pair again (scan QR)" r `shouldEqual` true
  it "a browser's own shell (to-do #351): This Mac and its paired bridges; Add pastes the pairing text; no Edit or Delete on This Mac" do
    let
      ev =
        """{"kind": "shell", "paste": true, "admin": false, "prefs": [], "note": "", "active": "this",
        "profiles": [{"id": "this", "name": "This Mac", "kind": "this", "summary": "The bridge that served this page", "url": "", "hasToken": false, "paired": false},
                     {"id": "p1", "name": "Bridge B", "kind": "direct", "summary": "Direct · 127.0.0.1:24632", "url": "http://127.0.0.1:24632", "hasToken": false, "paired": true}]}"""
      sh = fromMaybe browserShell (parse ev >>= decodeShellEvent)
      blank = { mode: "choose", id: "", name: "", url: "", token: Nothing, pairing: "" }
      f = settingsFacts (sheet (view sh false))
    sh.paste `shouldEqual` true
    map _.kind sh.profiles `shouldEqual` [ "this", "direct" ]
    has "aria=Use Bridge B" f `shouldEqual` true
    has "aria=Edit This Mac" f `shouldEqual` false
    has "aria=Delete This Mac" f `shouldEqual` false
    has "testid=board.profileAdd" f `shouldEqual` true
    has "text=Relay (paste its code)" (settingsFacts (sheet ((view sh false) { profileForm = Just blank }))) `shouldEqual` true
    let r = settingsFacts (sheet ((view sh false) { profileForm = Just (blank { mode = "relay" }) }))
    has "testid=board.profilePairing" r `shouldEqual` true
    let d = settingsFacts (sheet ((view sh false) { profileForm = Just (blank { mode = "direct" }) }))
    has "testid=board.profilePairing" d `shouldEqual` true
    has "testid=board.profileUrl" d `shouldEqual` true
    has "testid=board.profileToken" d `shouldEqual` false
    validPairing "rhpair1:AAAA:BBBB:https://r.example" `shouldEqual` true
    validPairing "hello" `shouldEqual` false
    stringify (profileMessage "addRelay" { id: "", name: "Work", url: "", token: Nothing, pairing: " rhpair1:x " }) `shouldEqual` "{\"v\":1,\"op\":\"profile\",\"action\":\"addRelay\",\"id\":\"\",\"name\":\"Work\",\"url\":\"\",\"pairing\":\"rhpair1:x\"}"
  it "This device: each switch the app sends, with its status" do
    let f = settingsFacts (sheet ((view appShell true) { tab = Notifications }))
    has "testid=board.prefToggle.notifications" f `shouldEqual` true
    has "testid=board.prefStatus.notifications" f `shouldEqual` true
  it "each profile's own notifications switch (to-do #329): in the app, on every profile, live or not; never in a browser" do
    map _.push appShell.profiles `shouldEqual` [ Just true, Just false ]
    let f = settingsFacts (sheet ((view appShell true) { tab = Notifications }))
    has "testid=board.profilePush.Work" f `shouldEqual` true
    has "testid=board.profilePush.Home" f `shouldEqual` true
    has "aria=Notifications from Home" f `shouldEqual` true
    has "text=Off: nothing from Home." f `shouldEqual` true
    -- to-do #838: two cards; with the app's own Notifications switch off, the Macs card says nothing arrives
    has "testid=board.notifyKinds" f `shouldEqual` true
    has "testid=board.notifyMacs" f `shouldEqual` true
    has "text=Status: " f `shouldEqual` true
    has "text=Only the Macs switched on here send their notes and questions." f `shouldEqual` true
    let muted = settingsFacts (sheet ((view (appShell { prefs = map (\p -> if p.key == "notifications" then p { on = false } else p) appShell.prefs }) true) { tab = Notifications }))
    has "text=Paused: nothing sent by a Mac arrives while \"Notifications\" above is off. Your choices here are kept." muted `shouldEqual` true
    has "class=settings-card gated" muted `shouldEqual` true
    let b = settingsFacts (sheet ((view browserShell false) { tab = Notifications }))
    has "testid=board.profilePushToggle" b `shouldEqual` false
    let old = fromMaybe browserShell (parse """{"kind": "shell", "active": "A", "profiles": [{"id": "A", "name": "Work"}]}""" >>= decodeShellEvent)
    map _.push old.profiles `shouldEqual` [ Nothing ]
    has "testid=board.profilePushToggle" (settingsFacts (sheet ((view old true) { tab = Notifications }))) `shouldEqual` false
    stringify (profilePushMessage "B" true) `shouldEqual` "{\"v\":1,\"op\":\"profile\",\"action\":\"push\",\"id\":\"B\",\"on\":true}"
  it "the header chip: the live profile's name with more than one profile, nothing with one" do
    chipName appShell `shouldEqual` Just "Work"
    chipName browserShell `shouldEqual` Nothing
    has "testid=board.profileChip" (settingsFacts (profileChip (view appShell true))) `shouldEqual` true
    has "testid=board.profileChip" (settingsFacts (profileChip (view browserShell false))) `shouldEqual` false
  it "the header chip: none in the demo (the connection label says Demo once)" do
    let demo = appShell { demo = "live" }
    chipName demo `shouldEqual` Nothing
    has "testid=board.profileChip" (settingsFacts (profileChip (view demo true))) `shouldEqual` false
    chipName (appShell { demo = "offered" }) `shouldEqual` Just "Work"
  it "the app's Bridge section: changeable (with Restart) when the app can sign, read-only otherwise" do
    let signer = settingsFacts (sheet ((view appShell true) { tab = Advanced }))
    has "testid=board.bridgeRestart" signer `shouldEqual` true
    has "text=Each change asks for Face ID." signer `shouldEqual` true
    let ro = settingsFacts (sheet ((view (appShell { admin = false }) true) { tab = Advanced }))
    has "testid=board.bridgeRestart" ro `shouldEqual` false
  it "an address: http(s) and a host" do
    validUrl "https://mac.tail.ts.net:8787" `shouldEqual` true
    validUrl " http://100.64.0.1:8787 " `shouldEqual` true
    validUrl "https://" `shouldEqual` false
    validUrl "mac.local" `shouldEqual` false
    validUrl "https://a b" `shouldEqual` false
  it "the messages the page sends" do
    stringify helloMessage `shouldEqual` "{\"v\":1,\"op\":\"shell\",\"action\":\"hello\"}"
    stringify (profileMessage "switch" { id: "B", name: "", url: "", token: Nothing, pairing: "" }) `shouldEqual` "{\"v\":1,\"op\":\"profile\",\"action\":\"switch\",\"id\":\"B\",\"name\":\"\",\"url\":\"\"}"
    stringify (profileMessage "addDirect" { id: "", name: " Home ", url: "https://h:1 ", token: Just "t", pairing: "" }) `shouldEqual` "{\"v\":1,\"op\":\"profile\",\"action\":\"addDirect\",\"id\":\"\",\"name\":\"Home\",\"url\":\"https://h:1\",\"token\":\"t\"}"
    stringify (prefMessage "notifications" false) `shouldEqual` "{\"v\":1,\"op\":\"pref\",\"key\":\"notifications\",\"on\":false}"
    stringify (adminMessage "set" { key: "phoneRelay", value: Just (fromBoolean false), id: "" }) `shouldEqual` "{\"v\":1,\"op\":\"admin\",\"action\":\"set\",\"key\":\"phoneRelay\",\"value\":false}"
    stringify (adminMessage "forget" { key: "", value: Nothing, id: "p1" }) `shouldEqual` "{\"v\":1,\"op\":\"admin\",\"action\":\"forget\",\"id\":\"p1\"}"
    stringify closedMessage `shouldEqual` "{\"v\":1,\"op\":\"settingsClosed\"}"
    isJust bridgeSample `shouldEqual` true
    when (not (isJust bridgeSample)) (fail "bridge sample")
