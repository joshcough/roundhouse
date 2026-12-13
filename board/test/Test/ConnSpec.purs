-- | The header's one status light (Component.ConnHelpers): one dot for the bridge and Claude together, and the Chat
-- | lane's warning line with no dot of its own.
module Test.ConnSpec where

import Prelude

import Component.BoardHelpers (Problem(..))
import Component.ConnHelpers (ConnIn, chatWarning, connState)
import Data.Maybe (Maybe(..), isJust)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

up :: ConnIn
up = { failures: 0, lastOk: 1000.0, now: 4000.0, aiState: Just "live", aiText: Nothing, problem: Nothing, keyStale: false, native: false, down: false }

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
    c.label `shouldEqual` "Bridge not answering (data from 1m ago)"
    (connState away { failures = 3, lastOk = 0.0 }).label `shouldEqual` "Bridge not answering"
  it "says what is wrong when the bridge answers but refuses the board, never 'not answering' (iPad, 2026-12-11)" do
    let
      red c = do
        c.cls `shouldEqual` "bad"
        (c.label /= "" && c.label /= "Bridge not answering") `shouldEqual` true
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
    (connState away { failures = 3, problem = Just AppToken, native = true, down = true }).label `shouldEqual` "Bridge not answering (data from 1m ago)"
    (connState away { failures = 3, keyStale = true, down = true }).label `shouldEqual` "Bridge not answering (data from 1m ago)"
  it "is still 'not answering' when the bridge is down and nothing was refused" do
    (connState away { failures = 3, native = true }).label `shouldEqual` "Bridge not answering (data from 1m ago)"
    (connState away { failures = 3, keyStale = true, native = true }).label `shouldEqual` "Bridge not answering (data from 1m ago)" -- the app has no key
  it "is grey while the first poll is out" do
    (connState up { lastOk = 0.0 }).cls `shouldEqual` ""
    (connState up { lastOk = 0.0 }).label `shouldEqual` "Connecting…"
  it "the Chat lane warns only when Claude is not listening" do
    chatWarning (Just "live") `shouldEqual` Nothing
    chatWarning Nothing `shouldEqual` Nothing
    isJust (chatWarning (Just "deaf")) `shouldEqual` true
    chatWarning (Just "offline") `shouldEqual` Just "Claude is not running on the Mac; your message waits for it"
