-- | The header's one status light (Component.ConnHelpers): one dot for the bridge and Claude together, and the Chat
-- | lane's warning line with no dot of its own.
module Test.ConnSpec where

import Prelude

import Component.BoardHelpers (Problem(..))
import Component.ConnHelpers (ConnIn, chatWarning, connState, hostOf, liveRoad, offline, relayLine, relayTried, roadFix, roadWord, vpnHost)
import Data.Maybe (Maybe(..), isJust)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

up :: ConnIn
up = { failures: 0, lastOk: 1000.0, now: 4000.0, aiState: Just "live", problem: Nothing, keyStale: false, native: false, down: false, kept: false }

-- | #141: the same, a minute and a half after the last good round (before that it is only "Reconnecting…": ReconnectSpec)
away :: ConnIn
away = up { now = 91000.0 }

spec :: Spec Unit
spec = describe "the header's one status light" do
  it "is green with no words when the bridge answers and Claude listens" do
    let c = connState up
    c.cls `shouldEqual` "ok"
    c.label `shouldEqual` ""
    c.tip `shouldEqual` "Connected · Claude is listening · checked 3 s ago"
  it "is gold or amber with a short label when Claude is busy, deaf or not running" do
    (connState up { aiState = Just "busy" }).cls `shouldEqual` "ai-busy"
    (connState up { aiState = Just "deaf" }).label `shouldEqual` "Claude not listening"
    (connState up { aiState = Just "offline" }).cls `shouldEqual` "ai-deaf"
    (connState up { aiState = Nothing }).label `shouldEqual` "Claude not running"
  it "is red when the bridge stops answering, whatever Claude was doing" do
    let c = connState away { failures = 3 }
    c.cls `shouldEqual` "bad"
    c.label `shouldEqual` "Your Mac is not answering (data from 1m ago)"
    (connState away { failures = 3, lastOk = 0.0 }).label `shouldEqual` "Your Mac is not answering"
  it "says Updating… while the rows shown are the ones kept from last time and the first round is not back (to-do #766)" do
    (connState up { lastOk = 0.0 }).label `shouldEqual` "Connecting…"
    (connState up { lastOk = 0.0, kept = true }).label `shouldEqual` "Updating…"
    (connState up { kept = true }).label `shouldEqual` ""
  it "says what is wrong when the bridge answers but refuses the board, never 'not answering' (iPad, 2026-12-11)" do
    let
      red c = do
        c.cls `shouldEqual` "bad"
        (c.label /= "" && c.label /= "Your Mac is not answering") `shouldEqual` true
      gone = up { failures = 5, lastOk = 0.0 } -- polls failing all along: the refusal still wins
    red (connState gone { problem = Just AppToken, native = true })
    (connState gone { problem = Just AppToken, native = true }).label `shouldEqual` "Wrong token: check Settings"
    (connState up { problem = Just NeedToken }).label `shouldEqual` "Wrong or missing token: enter it below"
    (connState gone { problem = Just NoKey }).label `shouldEqual` "No key: open the board from the Mac's link"
    red (connState gone { keyStale = true })
    (connState gone { keyStale = true }).label `shouldEqual` "Bridge restarted: tap Reload above"
    (connState gone { problem = Just Refusing }).label `shouldEqual` "Bridge refuses this browser"
    (connState gone { problem = Just Refusing, native = true }).label `shouldEqual` "Bridge refuses the app"
  it "says 'not answering' once the bridge stops answering after a refusal (the refusal no longer explains it)" do
    (connState away { failures = 3, problem = Just AppToken, native = true, down = true }).label `shouldEqual` "Your Mac is not answering (data from 1m ago)"
    (connState away { failures = 3, keyStale = true, down = true }).label `shouldEqual` "Your Mac is not answering (data from 1m ago)"
  it "is still 'not answering' when the bridge is down and nothing was refused" do
    (connState away { failures = 3, native = true }).label `shouldEqual` "Your Mac is not answering (data from 1m ago)"
    (connState away { failures = 3, keyStale = true, native = true }).label `shouldEqual` "Your Mac is not answering (data from 1m ago)" -- the app has no key
  it "is grey while the first poll is out" do
    (connState up { lastOk = 0.0 }).cls `shouldEqual` ""
    (connState up { lastOk = 0.0 }).label `shouldEqual` "Connecting…"
  it "the Chat lane warns only when Claude is not listening" do
    chatWarning (Just "live") `shouldEqual` Nothing
    chatWarning Nothing `shouldEqual` Nothing
    isJust (chatWarning (Just "deaf")) `shouldEqual` true
    chatWarning (Just "offline") `shouldEqual` Just "Claude is not running on the Mac; your message waits for it"
  -- msg #750: the header's label says how this device reaches the bridge, beside the gear
  it "says Direct, Direct · VPN, Relay or Offline" do
    roadWord { offline: false, road: "direct", host: "192.168.254.183" } `shouldEqual` "Direct"
    roadWord { offline: false, road: "direct", host: "100.101.2.3" } `shouldEqual` "Direct · VPN"
    roadWord { offline: false, road: "direct", host: "mac.tail1234.ts.net" } `shouldEqual` "Direct · VPN"
    roadWord { offline: false, road: "relay", host: "100.101.2.3" } `shouldEqual` "Relay"
    roadWord { offline: true, road: "relay", host: "" } `shouldEqual` "Offline"
    roadWord { offline: false, road: "demo", host: "127.0.0.1" } `shouldEqual` "Demo"
    roadWord { offline: true, road: "demo", host: "" } `shouldEqual` "Demo"
  -- to-do #2328: on the relay, why in plain words, and when the app last tried the Mac's address
  it "says why it is on the relay and when it last tried Direct" do
    relayLine { road: "relay", why: "noAnswer", net: "wifi" } `shouldEqual` "On the relay: the Mac's own address doesn't answer on this Wi-Fi"
    relayLine { road: "relay", why: "noAnswer", net: "cellular" } `shouldEqual` "On the relay: the Mac's own address doesn't answer on mobile data"
    relayLine { road: "relay", why: "noAnswer", net: "" } `shouldEqual` "On the relay: the Mac's own address doesn't answer on this network"
    relayLine { road: "relay", why: "chosen", net: "wifi" } `shouldEqual` "Relay: you picked Relay only in Settings"
    relayLine { road: "relay", why: "noAddress", net: "wifi" } `shouldEqual` "Relay: no address for this Mac yet"
    relayLine { road: "relay", why: "", net: "" } `shouldEqual` "" -- a browser or an older app: the bare word
    relayLine { road: "direct", why: "noAnswer", net: "wifi" } `shouldEqual` ""
    relayTried { road: "relay", why: "noAnswer", tried: 1000.0, now: 13000.0 } `shouldEqual` "Last tried Direct 12 s ago. Trying again by itself."
    relayTried { road: "relay", why: "noAnswer", tried: 0.0, now: 13000.0 } `shouldEqual` ""
    relayTried { road: "relay", why: "chosen", tried: 1000.0, now: 13000.0 } `shouldEqual` "" -- Relay only: never tried
    relayTried { road: "direct", why: "", tried: 1000.0, now: 13000.0 } `shouldEqual` ""
  it "to-do #4034: the relay cannot be used: why and one button; Address only is his choice, said only while nothing answers" do
    let button offline fix = map _.button (roadFix { offline, fix })
    button false "locked" `shouldEqual` Just "Try again"
    button false "unpaired" `shouldEqual` Just "Scan the code"
    button true "addressOnly" `shouldEqual` Just "Use Automatic"
    button false "addressOnly" `shouldEqual` Nothing
    button true "" `shouldEqual` Nothing
  it "knows a Tailscale or VPN address" do
    map vpnHost [ "100.64.0.1", "100.127.255.255", "MAC.tail1.TS.NET.", "[fd7a:115c:a1e0::1]" ] `shouldEqual` [ true, true, true, true ]
    map vpnHost [ "100.63.0.1", "100.128.0.1", "192.168.1.2", "localhost", "", "ts.net.example.com" ] `shouldEqual` [ false, false, false, false, false, false ]
  it "takes the app's road when it sent one, else the live profile's" do
    liveRoad (Just { road: "relay", host: "h" }) Nothing "page" `shouldEqual` { road: "relay", host: "h" }
    liveRoad Nothing (Just { kind: "relay", url: "" }) "page" `shouldEqual` { road: "relay", host: "" }
    liveRoad Nothing (Just { kind: "direct", url: "http://100.100.1.2:8788/" }) "page" `shouldEqual` { road: "direct", host: "100.100.1.2" }
    liveRoad Nothing (Just { kind: "this", url: "" }) "mac.tail1.ts.net" `shouldEqual` { road: "direct", host: "mac.tail1.ts.net" }
    hostOf "https://[fd7a:115c:a1e0::1]:8788" `shouldEqual` "[fd7a:115c:a1e0::1]"
  it "is offline only when the bridge does not answer at all" do
    offline up `shouldEqual` false
    offline away { failures = 3 } `shouldEqual` true
    offline (up { failures = 1, now = 2000.0 }) `shouldEqual` false
    offline away { failures = 3, problem = Just AppToken } `shouldEqual` false
