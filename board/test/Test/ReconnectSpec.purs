-- | #141: after a bridge restart the board reconnects by itself (Component.Reconnect): backoff, the dim chip, a full
-- | refetch on the first good round, and the Reload bar only when the key really changed.
module Test.ReconnectSpec where

import Prelude

import Component.BoardHelpers (Poll(..), nextPolls)
import Component.BuildHelpers (barText)
import Component.ConnHelpers (ConnIn, connState)
import Component.Reconnect (RetryIn, reconnectWindow, reconnecting, refetchAfter, retryDelay)
import Data.Array (length)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

gap :: RetryIn
gap = { failures: 2, lastOk: 100000.0, now: 104000.0, keyStale: false, native: false }

conn :: ConnIn
conn = { failures: 2, lastOk: 100000.0, now: 104000.0, aiState: Just "live", aiText: Nothing, problem: Nothing, keyStale: false, native: false, down: true, kept: false }

spec :: Spec Unit
spec = describe "reconnect after a bridge restart (#141)" do
  it "retries with backoff: 3 s when all is well, then 1, 2, 4, 8 and at most 10 s" do
    map retryDelay [ 0, 1, 2, 3, 4, 5, 9, 100 ] `shouldEqual` [ 3000.0, 1000.0, 2000.0, 4000.0, 8000.0, 10000.0, 10000.0, 10000.0 ]
  it "the poll loop follows the backoff: a quick first retry, never faster" do
    let p = { visible: true, failures: 1, lastRound: 199000.0, agentsAllAt: 195000.0, todosLast: 5, changesHint: Just 1, changesSeen: Just 1, changesAt: 195000.0, graphOn: false, graphLast: Nothing }
    nextPolls p 199900.0 `shouldEqual` []
    nextPolls p 200000.0 `shouldEqual` [ PollAgents, PollTodos, PollStatus, PollThread ]
    length (nextPolls p { failures = 4 } 206000.0) `shouldEqual` 0
    length (nextPolls p { failures = 4 } 207000.0) `shouldEqual` 4
  it "is reconnecting while rounds fail within a minute of the last good one" do
    reconnecting gap `shouldEqual` true
    reconnecting gap { failures = 0 } `shouldEqual` false
    reconnecting gap { lastOk = 0.0 } `shouldEqual` false -- never connected: "Connecting…", not this
    reconnecting gap { now = gap.lastOk + reconnectWindow } `shouldEqual` false -- a minute: really down
  it "a changed key is never 'reconnecting': it is the bar's case (the app's board has no key)" do
    reconnecting gap { keyStale = true } `shouldEqual` false
    reconnecting gap { keyStale = true, native = true } `shouldEqual` true
  it "refetches everything on the first good round after failed ones, and only then" do
    refetchAfter { failuresBefore: 3, ok: true } `shouldEqual` true
    refetchAfter { failuresBefore: 0, ok: true } `shouldEqual` false
    refetchAfter { failuresBefore: 3, ok: false } `shouldEqual` false
  it "shows only a small dim 'Reconnecting…' chip while retrying, never red and never the bar" do
    let c = connState conn
    c.cls `shouldEqual` "reconnecting"
    c.label `shouldEqual` "Reconnecting…"
    (connState conn { failures = 5 }).label `shouldEqual` "Reconnecting…"
    barText { keyStale: false, newBuild: false, native: false } `shouldEqual` Nothing
  it "says 'not answering' in red once the bridge has been away a minute" do
    let c = connState conn { failures = 8, now = 170000.0 }
    c.cls `shouldEqual` "bad"
    c.label `shouldEqual` "Bridge not answering (data from 1m ago)"
  it "the bar shows only when the key really changed (a 403 board-key: --rotate-board-key)" do
    (connState conn { keyStale = true, down = false }).label `shouldEqual` "Bridge restarted: tap Reload above"
    barText { keyStale: true, newBuild: false, native: false } `shouldEqual` Just "The bridge restarted. Reload to reconnect (your text is kept)"
