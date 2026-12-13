-- | Settings, Bridge (to-do #290, bridge/settings.mjs): the real bridge's answer decodes (board/test/fixtures, written by
-- | board/tools/fixtures.mjs), the section draws each setting with where it comes from and when it applies, a pinned
-- | one and the app's bundled board are read-only, Restart is offered only when something starts the bridge again, and
-- | the one POST each control makes.
module Test.BridgeSettingsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (bridgeRestart, bridgeSettingsSave)
import Bridge.Types.BridgeSettings (BridgeSettings, decodeBridgeSettings, restartLine, settingNote)
import Component.Settings (Attention(..), SettingsView, attention, sheet)
import Data.Argonaut.Core (fromBoolean, jsonNull, stringify)
import Data.Array (elem, find, length)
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
view bridge = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native: false }

sample :: Maybe BridgeSettings
sample =
  parse
    """{"settings": [
       {"key": "phoneRelay", "label": "Phone relay (phone approvals)", "type": "bool", "value": true, "source": "file", "pinned": false, "live": false, "running": false, "pending": true},
       {"key": "phoneRelayBoard", "label": "The app's board over the relay", "type": "bool", "value": false, "source": "env", "pinned": false, "live": false, "running": false, "pending": false},
       {"key": "phoneRelayUrl", "label": "Relay address", "type": "url", "value": "", "source": "default", "pinned": false, "live": false, "running": "", "pending": false, "shown": "https://ntfy.sh"},
       {"key": "macConfirm", "label": "Allow on the board, confirmed in a Mac dialog", "type": "bool", "value": true, "source": "flag", "pinned": true, "live": true, "running": true, "pending": false}],
     "readOnly": [{"label": "Token", "value": "none"}], "restartNeeded": true, "restart": {"supervised": true, "by": "launchd"},
     "precedence": "a command-line flag, then the settings file, then the launch agent's environment, then the default"}"""
    >>= decodeBridgeSettings

has :: String -> Array String -> Boolean
has = elem

spec :: Spec Unit
spec = describe "Settings, Bridge (to-do #290)" do
  it "the real bridge's answer decodes: four settings, the read-only rest, not supervised" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/bridgeSettings.json")
    case parse t >>= decodeBridgeSettings of
      Just b -> do
        map _.key b.settings `shouldEqual` [ "phoneRelay", "phoneRelayBoard", "phoneRelayUrl", "macConfirm" ]
        (find (\s -> s.key == "phoneRelayUrl") b.settings <#> _.text) `shouldEqual` Just "https://ntfy.sh"
        (length b.readOnly > 5) `shouldEqual` true
        b.supervised `shouldEqual` false
        b.restartNeeded `shouldEqual` false
      Nothing -> fail "bridgeSettings.json does not decode"
  it "each setting: its switch or address, and where it comes from and when it applies" do
    let f = settingsFacts (sheet (view sample))
    has "testid=board.settings.bridge" f `shouldEqual` true
    for_ [ "phoneRelay", "phoneRelayBoard", "macConfirm" ] \k -> has ("testid=board.bridgeToggle." <> k) f `shouldEqual` true
    has "testid=board.bridgeUrl" f `shouldEqual` true
    has "text=saved here; waits for a restart" f `shouldEqual` true
    has "text=set by a flag on the bridge's command line; change it on the command line; a change applies at once" f `shouldEqual` true
    has "text=from the launch agent; a change applies at the next restart" f `shouldEqual` true
    has "testid=board.bridgeMore" f `shouldEqual` true
    has "text=none" f `shouldEqual` true
  it "Restart bridge: offered, and the line says saved changes wait for it; while restarting it says the board reconnects" do
    case sample of
      Just b -> do
        restartLine b false `shouldEqual` "Saved changes wait for a restart."
        restartLine b true `shouldEqual` "Restarting… the board reconnects by itself."
        restartLine (b { supervised = false }) false `shouldEqual` "Not run by its launch agent: restart it on the Mac."
        (find (\s -> s.key == "macConfirm") b.settings <#> settingNote) `shouldEqual` Just "set by a flag on the bridge's command line; change it on the command line; a change applies at once"
      Nothing -> fail "sample does not decode"
    has "testid=board.bridgeRestart" (settingsFacts (sheet (view sample))) `shouldEqual` true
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
  it "a switch posts {key: value}; Restart posts {}" do
    let w1 = snd (runMock (world []) (bridgeSettingsSave "phoneRelay" (fromBoolean false)))
    w1.calls `shouldEqual` [ "POST ../v1/bridge/settings" ]
    map stringify w1.posted `shouldEqual` [ "{\"phoneRelay\":false}" ]
    let w2 = snd (runMock (world []) (bridgeSettingsSave "phoneRelayUrl" jsonNull))
    map stringify w2.posted `shouldEqual` [ "{\"phoneRelayUrl\":null}" ]
    let w3 = snd (runMock (world []) bridgeRestart)
    w3.calls `shouldEqual` [ "POST ../v1/bridge/restart" ]
