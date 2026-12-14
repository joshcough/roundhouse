-- | Notices (to-do #309): the bridge's and the board's own in one list, errors first; the header's one line; an older
-- | bridge with no `notices` still shows the two it had words for.
module Test.NoticeSpec where

import Prelude

import Bridge.Types.Notice (Notice, noticeLine)
import Bridge.Types.Status (approvalsOffText, decodeStatus)
import Component.Notices (NoticesIn, allNotices)
import Data.Argonaut.Core (Json, jsonNull)
import Data.Maybe (Maybe(..), fromMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

json :: String -> Json
json s = fromMaybe jsonNull (parse s)

none :: NoticesIn
none = { served: [], keyStale: false, newBuild: false, native: false, appBehind: false, phoneError: Nothing, bridgeError: Nothing }

ids :: Array Notice -> Array String
ids = map _.id

servedOf :: String -> Array Notice
servedOf s = fromMaybe [] (_.notices <$> decodeStatus (json s))

spec :: Spec Unit
spec = describe "notices (to-do #309)" do
  it "the status's notices decode with their since and action; none sent and an empty list are no notices" do
    let ns = servedOf """{"aiState":"offline","notices":[{"id":"ai-offline","level":"warning","text":"Claude is not running on the Mac; your message waits for it","since":1800000000000},{"id":"relay-budget","level":"error","text":"The relay has used 96%","since":5,"action":{"kind":"settings","label":"Settings"}}]}"""
    map (\n -> { id: n.id, level: n.level, since: n.since, action: _.kind <$> n.action }) ns `shouldEqual`
      [ { id: "ai-offline", level: "warning", since: 1800000000000.0, action: Nothing }, { id: "relay-budget", level: "error", since: 5.0, action: Just "settings" } ]
    servedOf """{"aiState":"live","notices":[]}""" `shouldEqual` []
  it "an older bridge (no notices field): approvals off and Claude isn't listening come from its own fields" do
    let old = servedOf """{"aiState":"deaf","approvals":"off","approvalsOffRefusal":true,"watcher":{"notListening":true,"notice":"Claude isn't listening: no watcher has run since 9:41 PM."}}"""
    map (\n -> [ n.id, n.level, n.text ]) old `shouldEqual` [ [ "approvals-off", "error", approvalsOffText ], [ "not-listening", "warning", "Claude isn't listening: no watcher has run since 9:41 PM." ] ]
    servedOf """{"aiState":"live","watcher":{"notListening":false,"notice":"stale"}}""" `shouldEqual` []
    servedOf """{"aiState":"live","approvals":"on","approvalsOffRefusal":true}""" `shouldEqual` []
  it "the board's own: a refused device or Settings request (error, Settings), a restarted bridge (error) or a new build (info) with Reload, the app's board behind (Hide)" do
    let
      own = allNotices none { phoneError = Just "the relay refused it", bridgeError = Just "bad value", newBuild = true, appBehind = true }
    map (\n -> { id: n.id, level: n.level, action: _.kind <$> n.action }) own `shouldEqual`
      [ { id: "device-refused", level: "error", action: Just "settings" }, { id: "bridge-settings", level: "error", action: Just "settings" }, { id: "new-build", level: "info", action: Just "reload" }, { id: "app-behind", level: "info", action: Just "hide" } ]
    ids (allNotices none { keyStale = true, newBuild = true }) `shouldEqual` [ "bridge-restarted" ]
    ids (allNotices none { keyStale = true, native = true }) `shouldEqual` [] -- the app's board has no key to reload
    ids (allNotices none) `shouldEqual` []
  it "errors first, then warnings, then info; the header's line is the first and how many more" do
    let
      served = servedOf """{"notices":[{"id":"ai-offline","level":"warning","text":"w"},{"id":"approvals-off","level":"error","text":"e"},{"id":"odd","level":"critical","text":"newer"}]}"""
      all = allNotices none { served = served, newBuild = true }
    ids all `shouldEqual` [ "approvals-off", "ai-offline", "odd", "new-build" ]
    map (\l -> { first: l.first.id, more: l.more }) (noticeLine all) `shouldEqual` Just { first: "approvals-off", more: 3 }
    map (\l -> l.more) (noticeLine (allNotices none { newBuild = true })) `shouldEqual` Just 0
    map (\l -> l.more) (noticeLine []) `shouldEqual` Nothing
