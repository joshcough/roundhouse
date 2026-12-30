-- | Settings, Bridge (to-do #290, bridge/settings.mjs): the real bridge's answer decodes (board/test/fixtures, written by
-- | board/tools/fixtures.mjs), the section draws each setting with its help line and "Restart needed" only while a saved
-- | change waits (#312), where each value comes from only in the read-only rest, a pinned
-- | one and the app's bundled board are read-only, Restart is offered only when something starts the bridge again, and
-- | the one POST each control makes.
module Test.BridgeSettingsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (bridgeRestart, bridgeSettingsSave)
import Bridge.Types.BridgeSettings (BridgeSettings, decodeBridgeSettings, restartLine, secondsChoices, secondsText, settingNote)
import Bridge.Types.Shell (browserShell)
import Component.SettingsTab (Tab(..))
import Component.WatchersSettings (gitlabHostIdle)
import Component.Settings (Attention(..), SettingsView, attention, sheet)
import Data.Argonaut.Core (fromBoolean, fromNumber, jsonNull, stringify)
import Data.Array (elem, filter, find, length)
import Data.Array as A
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), isJust)
import Data.Tuple (snd)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.PhoneSpec (settingsFacts)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

view :: Maybe BridgeSettings -> SettingsView
view bridge = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native: false, now: 0.0, shell: browserShell, profileForm: Nothing, removing: Nothing, watchers: Nothing, watchersError: Nothing, codeHost: Nothing, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, gitlabHost: gitlabHostIdle, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, ownUi: { form: Nothing, deleting: Nothing }, tokens: Nothing, tokensError: Nothing, paceDraft: { used: Nothing, reset: Nothing, error: Nothing }, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab: Advanced, liveRoad: "", origins: { devices: [], apps: [], edit: Nothing, error: Nothing }, hiddenTabs: [], tabsError: Nothing, shownTabs: [], history: "", transcript: { busy: false, line: "", saved: false, note: Nothing }, messageBox: { on: true, works: true }, installs: Nothing }

sample :: Maybe BridgeSettings
sample =
  parse
    """{"settings": [
       {"key": "phoneRelay", "label": "Approve Claude's requests from your iPhone or iPad", "help": "Your phone answers.", "from": "saved from the board or the app", "type": "bool", "value": true, "source": "file", "pinned": false, "live": false, "running": false, "pending": true},
       {"key": "phoneRelayBoard", "label": "Use chat, to-dos and notes away from home", "help": "The whole app.", "type": "bool", "value": false, "source": "env", "pinned": false, "live": false, "running": false, "pending": false},
       {"key": "phoneRelayUrl", "label": "Relay address", "help": "You won't need to change this.", "type": "url", "value": "", "source": "default", "pinned": false, "live": false, "running": "", "pending": false, "shown": "https://ntfy.sh"},
       {"key": "macConfirm", "label": "Approve requests on the board", "help": "A pop-up confirms.", "type": "bool", "value": true, "source": "flag", "pinned": true, "live": true, "running": true, "pending": false}],
     "readOnly": [{"label": "Token", "value": "none"}], "restartNeeded": true, "restart": {"supervised": true, "by": "launchd"},
     "precedence": "a command-line flag, then the settings file, then the launch agent's environment, then the default"}"""
    >>= decodeBridgeSettings

has :: String -> Array String -> Boolean
has = elem

spec :: Spec Unit
spec = describe "Settings, Bridge (to-do #290)" do
  it "the real bridge's answer decodes: five settings, the read-only rest, not supervised" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/bridgeSettings.json")
    case parse t >>= decodeBridgeSettings of
      Just b -> do
        map _.key b.settings `shouldEqual` [ "phoneRelay", "phoneRelayBoard", "phoneRelayUrl", "agentShowAfter", "macConfirm" ]
        (find (\s -> s.key == "agentShowAfter") b.settings <#> \s -> { kind: s.kind, seconds: s.seconds, choices: s.choices }) `shouldEqual` Just { kind: "seconds", seconds: 10, choices: [ 0, 5, 10, 30, 60 ] }
        (find (\s -> s.key == "phoneRelayUrl") b.settings <#> _.text) `shouldEqual` Just "https://ntfy.sh"
        (length b.readOnly > 5) `shouldEqual` true
        b.supervised `shouldEqual` false
        b.restartNeeded `shouldEqual` false
      Nothing -> fail "bridgeSettings.json does not decode"
  it "each setting: its switch or address and one help line of what it does; a note only when locked or waiting for a restart; where it comes from only in the rest" do
    let f = settingsFacts (sheet (view sample))
    has "testid=board.settings.bridge" f `shouldEqual` true
    for_ [ "phoneRelay", "phoneRelayBoard", "macConfirm" ] \k -> has ("testid=board.bridgeToggle." <> k) f `shouldEqual` true
    has "testid=board.bridgeUrl" f `shouldEqual` true
    for_ [ "phoneRelay", "phoneRelayBoard", "phoneRelayUrl", "macConfirm" ] \k -> has ("testid=board.bridgeHelp." <> k) f `shouldEqual` true
    has "text=You won't need to change this." f `shouldEqual` true
    has "text=Saved. Restart needed." f `shouldEqual` true
    has "testid=board.bridgeNote.phoneRelay" f `shouldEqual` true
    has "text=Locked: set by a flag when the bridge starts." f `shouldEqual` true
    -- before any change: a setting that is not live says a change will need a restart (to-do #838)
    has "text=A change here starts working after a restart." f `shouldEqual` true
    for_ [ "approve", "away", "bridge" ] \g -> has ("testid=board.bridgeGroup." <> g) f `shouldEqual` true
    has "testid=board.bridgeMore" f `shouldEqual` true
    has "text=none" f `shouldEqual` true
    has "text=saved from the board or the app" f `shouldEqual` true
    has "text=from the launch agent's setup" f `shouldEqual` true
    has "text=set by a flag when the bridge starts (change it there)" f `shouldEqual` true
  it "a switch's label sits beside its box (one grid row); the relay address is a textarea that shows all of it (msg #495)" do
    let f = settingsFacts (sheet ((view sample) { bridgeUrl = Just "https://roundhouse-relay.rh-relay-7f3a9c.workers.dev" }))
    A.length (filter (_ == "class=bridge-row bridge-bool") f) `shouldEqual` 3
    has "class=bridge-row bridge-url" f `shouldEqual` true
    has "text=Relay address" f `shouldEqual` true
  it "nothing saved and waiting: no restart words anywhere" do
    let
      calm = sample <#> \b -> b { restartNeeded = false, settings = map (_ { pending = false }) b.settings }
      f = settingsFacts (sheet (view calm))
    has "text=Saved. Restart needed." f `shouldEqual` false
    (calm <#> \b -> restartLine b false) `shouldEqual` Just "No restart needed."
    has "text=No restart needed." f `shouldEqual` true
  it "Restart bridge: offered, and the line says saved changes wait for it; while restarting it says the board reconnects" do
    case sample of
      Just b -> do
        restartLine b false `shouldEqual` "Restart needed: a saved change starts working after a restart."
        restartLine b true `shouldEqual` "Restarting… the board reconnects by itself."
        (find (\s -> s.key == "macConfirm") b.settings <#> settingNote) `shouldEqual` Just "Locked: set by a flag when the bridge starts."
        (find (\s -> s.key == "phoneRelay") b.settings <#> settingNote) `shouldEqual` Just "Saved. Restart needed."
        (find (\s -> s.key == "phoneRelayBoard") b.settings <#> settingNote) `shouldEqual` Just "A change here starts working after a restart."
      Nothing -> fail "sample does not decode"
    has "testid=board.bridgeRestart" (settingsFacts (sheet (view sample))) `shouldEqual` true
    -- a bridge started by hand cannot restart itself: no dead button, the words of what to do instead (to-do #838)
    let byHand = settingsFacts (sheet (view (sample <#> _ { supervised = false })))
    has "testid=board.bridgeRestart" byHand `shouldEqual` false
    has "testid=board.bridgeByHand" byHand `shouldEqual` true
  it "the app's bundled board: the same settings, no Restart, and where to change them" do
    let f = settingsFacts (sheet ((view sample) { native = true }))
    has "testid=board.bridgeRestart" f `shouldEqual` false
    has "testid=board.bridgeNative" f `shouldEqual` true
  it "not read yet: says so; a refusal shows its words and turns the gear's dot red" do
    has "testid=board.bridgeNone" (settingsFacts (sheet (view Nothing))) `shouldEqual` true
    let refused = (view sample) { bridgeError = Just "Relay address: the relay URL must be https://" }
    has "testid=board.bridgeError" (settingsFacts (sheet refused)) `shouldEqual` true
    attention refused `shouldEqual` Just Problem
    isJust (attention (view sample)) `shouldEqual` false
  it "Show new agents and jobs after (to-do #517): a choice of seconds, 0 reads At once; a value set elsewhere is among them; it posts a number" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/bridgeSettings.json")
    case parse t >>= decodeBridgeSettings of
      Just b -> do
        let f = settingsFacts (sheet (view (Just b)))
        has "testid=board.bridgeSeconds.agentShowAfter" f `shouldEqual` true
        has "text=At once" f `shouldEqual` true
        has "text=10 seconds" f `shouldEqual` true
        has "testid=board.bridgeHelp.agentShowAfter" f `shouldEqual` true
        for_ (find (\s -> s.key == "agentShowAfter") b.settings) \s -> do
          secondsChoices s `shouldEqual` [ 0, 5, 10, 30, 60 ]
          secondsChoices (s { seconds = 20 }) `shouldEqual` [ 0, 5, 10, 20, 30, 60 ]
          secondsText 0 `shouldEqual` "At once"
        -- a value set elsewhere: a row of its own in the menu as drawn, and the chosen one (to-do #3383)
        let other = settingsFacts (sheet (view (Just (b { settings = map (\s -> if s.key == "agentShowAfter" then s { seconds = 20 } else s) b.settings }))))
        map (\x -> elem x other) [ "text=20 seconds", "value=20" ] `shouldEqual` [ true, true ]
        map (\x -> elem x f) [ "text=20 seconds", "value=20" ] `shouldEqual` [ false, false ]
      Nothing -> fail "bridgeSettings.json does not decode"
    let w = snd (runMock (world []) (bridgeSettingsSave "agentShowAfter" (fromNumber 0.0)))
    map stringify w.posted `shouldEqual` [ "{\"agentShowAfter\":0}" ]
  it "a switch posts {key: value}; Restart posts {}" do
    let w1 = snd (runMock (world []) (bridgeSettingsSave "phoneRelay" (fromBoolean false)))
    w1.calls `shouldEqual` [ "POST ../v1/bridge/settings" ]
    map stringify w1.posted `shouldEqual` [ "{\"phoneRelay\":false}" ]
    let w2 = snd (runMock (world []) (bridgeSettingsSave "phoneRelayUrl" jsonNull))
    map stringify w2.posted `shouldEqual` [ "{\"phoneRelayUrl\":null}" ]
    let w3 = snd (runMock (world []) bridgeRestart)
    w3.calls `shouldEqual` [ "POST ../v1/bridge/restart" ]
