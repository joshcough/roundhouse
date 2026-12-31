-- | Settings' Profiles and This device (to-do #352, Bridge.Types.Shell): the app's `shell` event decodes, Profiles comes
-- | first, a browser shows This Mac with no Add, the app shows every profile with Use / Edit / Delete and Add profile's
-- | two kinds, the header chip only with more than one profile, the app's Bridge section is changeable only when the app
-- | can sign (admin), and the messages the page sends are the agreed shapes.
module Test.ShellSpec where

import Prelude

import Bridge.Types.BridgeSettings (BridgeSettings, decodeBridgeSettings)
import Bridge.Types.Shell (Profile, Shell, adminMessage, browserShell, chipName, closedMessage, decodeAdminEvent, decodeShellEvent, helloMessage, prefMessage, profileMessage, profilePushMessage, profileRoadMessage, validPairing, validUrl)
import Component.SettingsTab (Tab(..))
import Component.ConnectionSettings (addForm, editForm, formProblem, formRoad, relaySet, relayText, roadAfterEdit, saveMessages, stopAsk, usesText)
import Component.WatchersSettings (gitlabHostIdle)
import Component.Settings (SettingsView, profileChip, sections, sheet)
import Data.Argonaut.Core (fromBoolean, stringify)
import Data.Array (elem, filter, length)
import Data.Maybe (Maybe(..), fromMaybe, isJust)
import Test.PhoneSpec (settingsFacts)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

appEvent :: String
appEvent =
  """{"kind": "shell", "active": "A", "admin": true, "note": "",
     "profiles": [
       {"id": "A", "name": "Work", "kind": "relay", "summary": "Relay · relay.example", "url": "", "hasToken": false, "paired": true, "push": true, "road": "relay", "relay": "relay.example"},
       {"id": "B", "name": "Home", "kind": "direct", "summary": "Direct · home.tail.ts.net", "url": "https://home.tail.ts.net:8787", "hasToken": true, "paired": false, "push": false, "road": "direct"}],
     "prefs": [{"key": "notifications", "label": "Notifications", "help": "Claude's notes.", "on": true, "status": "On"},
               {"key": "dictationWhere", "kind": "note", "label": "Where your voice goes when you tap Speak"},
               {"key": "dictationWhere.device", "kind": "choice", "label": "This iPhone only", "help": "Your voice is sent nowhere.", "on": false},
               {"key": "dictationWhere.mac", "kind": "choice", "label": "This iPhone, then your Mac", "help": "Mac step not working yet: your Mac needs the Dictation add-on.", "on": true, "warn": true}]}"""

appShell :: Shell
appShell = fromMaybe browserShell (parse appEvent >>= decodeShellEvent)

bridgeSample :: Maybe BridgeSettings
bridgeSample = parse """{"settings": [{"key": "phoneRelay", "label": "Approve", "help": "", "type": "bool", "value": true, "source": "file", "pinned": false, "live": true, "running": true, "pending": false}], "readOnly": [], "restartNeeded": false, "restart": {"supervised": true}}""" >>= decodeBridgeSettings

view :: Shell -> Boolean -> SettingsView
view shell native = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: bridgeSample, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native, now: 0.0, shell, profileForm: Nothing, removing: Nothing, watchers: Nothing, watchersError: Nothing, codeHost: Nothing, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, gitlabHost: gitlabHostIdle, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, ownUi: { form: Nothing, deleting: Nothing }, tokens: Nothing, tokensError: Nothing, paceDraft: { used: Nothing, reset: Nothing, error: Nothing }, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab: Connection, liveRoad: "", origins: { devices: [], apps: [], edit: Nothing, error: Nothing }, hiddenTabs: [], tabsError: Nothing, shownTabs: [], history: "", transcript: { busy: false, line: "", saved: false, note: Nothing }, messageBox: { on: true, works: true }, installs: Nothing }

has :: String -> Array String -> Boolean
has = elem

-- | The two profiles of appEvent, and one with both an address and a relay pairing, on the given road.
work :: Profile
work = { id: "A", name: "Work", kind: "relay", summary: "Relay · relay.example", url: "", hasToken: false, paired: true, push: Just true, road: "relay", relay: "relay.example", demo: false }

home :: Profile
home = { id: "B", name: "Home", kind: "direct", summary: "Direct · home.tail.ts.net", url: "https://home.tail.ts.net:8787", hasToken: true, paired: false, push: Just false, road: "direct", relay: "", demo: false }

both :: String -> Profile
both road = { id: "C", name: "Both", kind: "relay", summary: "", url: "http://192.168.1.20:8788", hasToken: false, paired: true, push: Just true, road, relay: "relay.example", demo: false }

spec :: Spec Unit
spec = describe "Settings: Profiles and This device (to-do #352)" do
  it "a pairing that waits is on the shell with its code; a failed one says so (to-do #1379)" do
    let waiting = parse """{"kind": "shell", "active": "this", "alone": true, "pairing": true, "code": "AB12-CD34", "failed": false, "profiles": []}""" >>= decodeShellEvent
    (waiting <#> _.pairing) `shouldEqual` Just true
    (waiting <#> _.code) `shouldEqual` Just "AB12-CD34"
    (waiting <#> _.failed) `shouldEqual` Just false
    appShell.pairing `shouldEqual` false
    appShell.code `shouldEqual` ""
    appShell.failed `shouldEqual` false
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
    has "class=dim settings-note" f `shouldEqual` true
    has "class=bridge-setting bridge-choice" f `shouldEqual` true -- This iPhone only: not picked
    has "class=bridge-setting bridge-choice bridge-picked bridge-warn" f `shouldEqual` true -- then your Mac: picked, and not working yet
    map _.warn appShell.prefs `shouldEqual` [ false, false, false, true ]
    has "testid=board.prefToggle.dictationWhere.mac" f `shouldEqual` true
    has "testid=board.prefHelp.dictationWhere.device" f `shouldEqual` true
    has "text=Mac step not working yet: your Mac needs the Dictation add-on." f `shouldEqual` true
    has "testid=board.prefToggle.dictationWhere" f `shouldEqual` false -- the line that asks is not a control
    stringify (prefMessage "dictationWhere.device" true) `shouldEqual` "{\"v\":1,\"op\":\"pref\",\"key\":\"dictationWhere.device\",\"on\":true}"
  it "story #240: one dictation outcome left (no Mac option) is the card's main line, not a dim caption" do
    let one = appShell { prefs = filter (\p -> p.key /= "dictationWhere.device" && p.key /= "dictationWhere.mac") appShell.prefs <#> \p -> if p.key == "dictationWhere" then p { label = "When you tap Speak, this iPhone writes the words, and nothing leaves it." } else p }
        f = settingsFacts (sheet ((view one true) { tab = General }))
    has "text=When you tap Speak, this iPhone writes the words, and nothing leaves it." f `shouldEqual` true
    has "class=settings-fact" f `shouldEqual` true
  it "to-do #544: Connection first, Advanced (the bridge) last; Notifications and Dictation only in the app" do
    map _.id (sections (view browserShell false)) `shouldEqual` [ "display", "browser-notify", "messagebox", "origins", "tabs", "history", "transcript", "connection", "phone", "watchers", "tokens", "addons", "bridge" ]
    map _.id (sections (view appShell true)) `shouldEqual` [ "display", "messagebox", "origins", "tabs", "history", "transcript", "connection", "notifications", "phone", "dictation", "watchers", "tokens", "addons", "bridge" ]
    map _.title (sections (view appShell true)) `shouldEqual` [ "", "", "", "", "", "", "Profiles", "", "Devices paired with Work", "", "", "", "", "" ]
  it "story #250: the Android app paired with no Mac shows only Connection, cannot close Settings, and can delete the profile in use" do
    let
      alone ps active = fromMaybe browserShell (parse ("{\"kind\":\"shell\",\"paste\":true,\"admin\":false,\"prefs\":[],\"note\":\"\",\"alone\":true,\"scan\":true,\"active\":\"" <> active <> "\",\"profiles\":" <> ps <> "}") >>= decodeShellEvent)
      none = alone "[]" ""
      one = alone "[{\"id\":\"A\",\"name\":\"Home\",\"kind\":\"relay\",\"summary\":\"\",\"url\":\"\",\"hasToken\":false,\"paired\":true,\"relay\":\"relay.example\"}]" "A"
      fNone = settingsFacts (sheet (view none true))
      fOne = settingsFacts (sheet (view one true))
    none.alone `shouldEqual` true
    map _.id (sections (view none true)) `shouldEqual` [ "connection" ]
    has "testid=board.settingsClose" fNone `shouldEqual` false
    has "testid=board.profileNone" fNone `shouldEqual` true
    has "testid=board.profileRemove" fNone `shouldEqual` false
    has "testid=board.settingsClose" fOne `shouldEqual` true
    has "testid=board.profileRemove" fOne `shouldEqual` true -- the profile in use: the only way to unpair
    (length (sections (view one true)) > 1) `shouldEqual` true
    let fAsk = settingsFacts (sheet ((view one true) { removing = Just "A" }))
    has "testid=board.profileRemoveAsk" fAsk `shouldEqual` true
    has "class=destructive" fAsk `shouldEqual` true
  it "to-do #837: each profile's card says its address and its relay, set or not, and which one it uses" do
    let f = settingsFacts (sheet (view appShell true))
    -- Work: paired through the relay, no address. Home: an address with a token, no relay.
    has "testid=board.profileAddress" f `shouldEqual` true
    has "testid=board.profileRelay" f `shouldEqual` true
    has "testid=board.profileUses" f `shouldEqual` true
    has "text=Paired · relay.example" f `shouldEqual` true
    has "text=https://home.tail.ts.net:8787 · token saved" f `shouldEqual` true
    has "text=Not set" f `shouldEqual` true
    has "text=Not paired" f `shouldEqual` true
    has "text=Route" f `shouldEqual` true
    has "text=The relay" f `shouldEqual` true
    has "text=The address" f `shouldEqual` true
    has "text=In use" f `shouldEqual` true
    -- no road picker and no second way to the same form on the page itself
    has "testid=board.profileRoad" f `shouldEqual` false
    has "testid=board.profileForm" f `shouldEqual` false
    map (relayText false) appShell.profiles `shouldEqual` [ "Paired · relay.example", "Not paired" ]
    map (usesText false) appShell.profiles `shouldEqual` [ "The relay", "The address" ]
    map (usesText false <<< both) [ "auto", "direct", "relay", "" ] `shouldEqual`
      [ "Automatic: the address when it answers, the relay otherwise", "Address only. The relay is not used.", "Relay only. The address is not used.", "Automatic: the address when it answers, the relay otherwise" ]
    -- an app that does not name the relay still says Paired; a browser's profile by address has no relay between
    relayText false ((both "auto") { relay = "" }) `shouldEqual` "Paired"
    relaySet true ((both "auto") { relay = "", kind = "direct" }) `shouldEqual` false
    relaySet true ((both "auto") { relay = "", kind = "relay" }) `shouldEqual` true
  it "to-do #837: with both set and Automatic, the live card says which one is in use right now" do
    let sh = appShell { profiles = [ both "auto" ], active = "C" }
    has "text=Automatic: the address when it answers, the relay otherwise. Right now: the relay." (settingsFacts (sheet ((view sh true) { liveRoad = "relay" }))) `shouldEqual` true
    has "text=Automatic: the address when it answers, the relay otherwise. Right now: the address." (settingsFacts (sheet ((view sh true) { liveRoad = "direct" }))) `shouldEqual` true
    has "text=Automatic: the address when it answers, the relay otherwise" (settingsFacts (sheet (view sh true))) `shouldEqual` true
    let chosen = appShell { profiles = [ both "relay" ], active = "C" }
    has "text=Relay only. The address is not used." (settingsFacts (sheet ((view chosen true) { liveRoad = "relay" }))) `shouldEqual` true
  it "to-do #837: one sheet edits a profile, with its address, its token and its relay in it" do
    let r = settingsFacts (sheet ((view appShell true) { profileForm = Just (editForm work) }))
    has "testid=board.profileForm" r `shouldEqual` true
    has "text=Edit Work" r `shouldEqual` true
    has "testid=board.profileName" r `shouldEqual` true
    has "testid=board.profileUrl" r `shouldEqual` true
    has "testid=board.profileToken" r `shouldEqual` true
    has "text=Paired through relay.example." r `shouldEqual` true
    has "text=Save and pair again" r `shouldEqual` true
    -- no address typed yet: nothing to choose between
    has "testid=board.profileRoad" r `shouldEqual` false
    has "testid=board.profileProblem" r `shouldEqual` false
    let e = settingsFacts (sheet ((view appShell true) { profileForm = Just (editForm home) }))
    has "text=Not paired." e `shouldEqual` true
    has "text=Save and scan the code" e `shouldEqual` true
    has "testid=board.profileRoad" e `shouldEqual` false
    -- an address profile with no relay cannot lose its address
    formProblem appShell ((editForm home) { url = "" }) `shouldEqual` Just "Give it an address, or pair it through the relay."
    formProblem appShell ((editForm home) { url = "nonsense" }) `shouldEqual` Just "An address starts with http:// or https://, like http://192.168.1.20:8788."
    formProblem appShell (editForm work) `shouldEqual` Nothing
    let b = settingsFacts (sheet (view browserShell false))
    has "testid=board.profileEdit" b `shouldEqual` false
  it "to-do #837: with both set the sheet says Automatic, and choosing one by hand is folded inside it" do
    let sh = appShell { profiles = [ both "auto" ], active = "C" }
    let f = settingsFacts (sheet ((view sh true) { profileForm = Just (editForm (both "auto")) }))
    has "testid=board.profileRoad" f `shouldEqual` true
    has "text=Route: Automatic" f `shouldEqual` true
    has "testid=board.profileRoad.relay" f `shouldEqual` true
    -- to-do #4034: a first address changes nothing he chose; one nobody chose is Automatic
    let typed = (editForm work) { url = "http://192.168.1.20:8788" }
    roadAfterEdit work { road = "relay" } typed `shouldEqual` "relay"
    formRoad work { road = "auto" } typed `shouldEqual` "auto"
    has "text=Route: Relay only" (settingsFacts (sheet ((view appShell true) { profileForm = Just typed }))) `shouldEqual` true
    -- a road he chose earlier is kept and shown
    let kept = appShell { profiles = [ both "relay" ], active = "C" }
    has "text=Route: Relay only" (settingsFacts (sheet ((view kept true) { profileForm = Just (editForm (both "relay")) }))) `shouldEqual` true
  it "to-do #837: Save sends the edit, and the road only when he pressed one the edit would not leave" do
    let sh = appShell { profiles = [ both "auto" ], active = "C" }
    map stringify (saveMessages sh (editForm (both "auto"))) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"edit\",\"id\":\"C\",\"name\":\"Both\",\"url\":\"http://192.168.1.20:8788\"}" ]
    map stringify (saveMessages sh ((editForm (both "auto")) { road = "auto" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"edit\",\"id\":\"C\",\"name\":\"Both\",\"url\":\"http://192.168.1.20:8788\"}" ]
    map stringify (saveMessages sh ((editForm (both "auto")) { road = "relay", token = Just "t" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"edit\",\"id\":\"C\",\"name\":\"Both\",\"url\":\"http://192.168.1.20:8788\",\"token\":\"t\"}"
      , "{\"v\":1,\"op\":\"profile\",\"action\":\"road\",\"id\":\"C\",\"road\":\"relay\"}"
      ]
    -- to-do #4034: a relay-only profile's first address leaves Relay only: the edit alone, unless he presses another
    length (saveMessages appShell ((editForm work) { url = "http://192.168.1.20:8788", road = "relay" })) `shouldEqual` 1
    length (saveMessages appShell ((editForm work) { url = "http://192.168.1.20:8788", road = "auto" })) `shouldEqual` 2
    -- the address taken away: an empty address goes to the app, and no road with it
    map stringify (saveMessages sh ((editForm (both "auto")) { url = "", road = "direct" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"edit\",\"id\":\"C\",\"name\":\"Both\",\"url\":\"\"}" ]
    stringify (profileRoadMessage "A" "auto") `shouldEqual` "{\"v\":1,\"op\":\"profile\",\"action\":\"road\",\"id\":\"A\",\"road\":\"auto\"}"
  it "to-do #1389: Close while a pairing waits asks Stop pairing? first; Keep waiting and the Destructive Stop pairing follow" do
    let
      waiting = fromMaybe browserShell (parse """{"kind": "shell", "paste": true, "pairing": true, "code": "AB12-CD34", "note": "", "active": "this", "profiles": [{"id": "this", "name": "This Mac", "kind": "this"}]}""" >>= decodeShellEvent)
      asked = (view waiting false) { profileForm = Just addForm, removing = Just stopAsk }
      plain = (view waiting false) { profileForm = Just addForm }
    has "testid=board.profileCancel" (settingsFacts (sheet plain)) `shouldEqual` true
    has "text=Close" (settingsFacts (sheet plain)) `shouldEqual` true
    has "testid=board.profileStopAsk" (settingsFacts (sheet plain)) `shouldEqual` false
    has "testid=board.profileStopAsk" (settingsFacts (sheet asked)) `shouldEqual` true
    has "testid=board.profileStopKeep" (settingsFacts (sheet asked)) `shouldEqual` true
    has "testid=board.profileStopConfirm" (settingsFacts (sheet asked)) `shouldEqual` true
    has "testid=board.profileCancel" (settingsFacts (sheet asked)) `shouldEqual` false
  it "to-do #837: one sheet adds a profile: a name, an address and the relay together; Add says what happens next" do
    let c = settingsFacts (sheet ((view appShell true) { profileForm = Just addForm }))
    has "text=Add a profile" c `shouldEqual` true
    has "testid=board.profileUrl" c `shouldEqual` true
    has "testid=board.profileToken" c `shouldEqual` true
    has "testid=board.profileRelayToggle" c `shouldEqual` true
    has "text=Add and scan the code" c `shouldEqual` true
    has "testid=board.profileChoose" c `shouldEqual` false
    formProblem appShell addForm `shouldEqual` Nothing
    let direct = addForm { relay = false }
    has "text=Add" (settingsFacts (sheet ((view appShell true) { profileForm = Just (direct { url = "http://192.168.1.20:8788" }) }))) `shouldEqual` true
    formProblem appShell direct `shouldEqual` Just "Give it an address, or pair it through the relay."
    has "testid=board.profileProblem" (settingsFacts (sheet ((view appShell true) { profileForm = Just direct }))) `shouldEqual` true
    map stringify (saveMessages appShell (addForm { name = "Home", url = "http://192.168.1.20:8788", token = Just "t" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"addRelay\",\"id\":\"\",\"name\":\"Home\",\"url\":\"http://192.168.1.20:8788\",\"token\":\"t\"}" ]
    map stringify (saveMessages appShell (addForm { name = "Away" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"addRelay\",\"id\":\"\",\"name\":\"Away\",\"url\":\"\"}" ]
    map stringify (saveMessages appShell (direct { name = "Home", url = "http://192.168.1.20:8788" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"addDirect\",\"id\":\"\",\"name\":\"Home\",\"url\":\"http://192.168.1.20:8788\"}" ]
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
  it "the app: Use on the other profile, Test on the live one, Edit on both, Add profile" do
    let f = settingsFacts (sheet (view appShell true))
    has "testid=board.profile.Work" f `shouldEqual` true
    has "aria=Use Home" f `shouldEqual` true
    has "aria=Use Work" f `shouldEqual` false
    has "aria=Delete Home" f `shouldEqual` true
    has "aria=Delete Work" f `shouldEqual` false
    has "testid=board.profileTest" f `shouldEqual` true
    has "aria=Edit Work" f `shouldEqual` true
    has "aria=Edit Home" f `shouldEqual` true
    has "testid=board.profileAdd" f `shouldEqual` true
  it "a browser's own shell (to-do #351): This Mac and its paired bridges; Add pastes the pairing text; no Edit or Delete on This Mac" do
    let
      ev =
        """{"kind": "shell", "paste": true, "admin": false, "prefs": [], "note": "", "active": "this",
        "profiles": [{"id": "this", "name": "This Mac", "kind": "this", "summary": "The bridge that served this page", "url": "", "hasToken": false, "paired": false},
                     {"id": "p1", "name": "Bridge B", "kind": "direct", "summary": "Direct · 127.0.0.1:24632", "url": "http://127.0.0.1:24632", "hasToken": false, "paired": true, "relay": ""},
                     {"id": "p2", "name": "Bridge C", "kind": "relay", "summary": "Relay · relay.example", "url": "", "hasToken": false, "paired": true, "relay": "relay.example"}]}"""
      sh = fromMaybe browserShell (parse ev >>= decodeShellEvent)
      f = settingsFacts (sheet (view sh false))
    sh.paste `shouldEqual` true
    map _.kind sh.profiles `shouldEqual` [ "this", "direct", "relay" ]
    has "aria=Use Bridge B" f `shouldEqual` true
    has "aria=Edit This Mac" f `shouldEqual` false
    has "aria=Delete This Mac" f `shouldEqual` false
    has "testid=board.profileAdd" f `shouldEqual` true
    -- This Mac has no address or relay rows; a bridge by address has no relay between; one through a relay names it
    has "testid=board.profileAddress" f `shouldEqual` true
    has "text=http://127.0.0.1:24632" f `shouldEqual` true
    has "text=Paired · relay.example" f `shouldEqual` true
    has "text=Not set" f `shouldEqual` true
    has "text=Not paired" f `shouldEqual` true
    -- one sheet: the pairing text, and an address only for a bridge reached directly; no token, no camera
    let d = settingsFacts (sheet ((view sh false) { profileForm = Just addForm }))
    has "testid=board.profilePairing" d `shouldEqual` true
    has "testid=board.profileUrl" d `shouldEqual` true
    has "testid=board.profileToken" d `shouldEqual` false
    has "testid=board.profileRelayToggle" d `shouldEqual` false
    has "text=Pair" d `shouldEqual` true
    formProblem sh addForm `shouldEqual` Just "Paste the pairing text from that Mac's board."
    formProblem sh (addForm { pairing = "rhpair1:x" }) `shouldEqual` Nothing
    map stringify (saveMessages sh (addForm { name = "Work", pairing = " rhpair1:x " })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"addRelay\",\"id\":\"\",\"name\":\"Work\",\"url\":\"\",\"pairing\":\"rhpair1:x\"}" ]
    map stringify (saveMessages sh (addForm { name = "B", url = "http://127.0.0.1:24632", pairing = "rhpair1:x", token = Just "never" })) `shouldEqual`
      [ "{\"v\":1,\"op\":\"profile\",\"action\":\"addDirect\",\"id\":\"\",\"name\":\"B\",\"url\":\"http://127.0.0.1:24632\",\"pairing\":\"rhpair1:x\"}" ]
    -- an edit there is the name; how it is reached is shown, not changed
    let e = settingsFacts (sheet ((view sh false) { profileForm = Just { mode: "edit", id: "p1", name: "Bridge B", url: "http://127.0.0.1:24632", token: Nothing, pairing: "", relay: false, road: "" } }))
    has "testid=board.profileName" e `shouldEqual` true
    has "testid=board.profileUrl" e `shouldEqual` false
    has "testid=board.profilePair" e `shouldEqual` false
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
