-- | #141 (msgs 260-262): after a bridge restart the board reconnects by itself, with no tap, no reload and nothing
-- | moving on screen. The bridge keeps its board key across restarts (<state-dir>/board-key), so a restart is only a
-- | gap: the polls fail (Unreachable) for a few seconds, then answer again with the same key. While they fail the board
-- | retries with backoff and shows only a small dim "Reconnecting…" in the header; once a round answers it refetches
-- | everything in place (the composer, the reply, the tab and the scroll are never touched). The Reload bar shows only
-- | when the key really changed (a 403 board-key: --rotate-board-key, or the key file deleted).
-- |
-- | Pure: the decisions only, so a spec can pin them (Test.ReconnectSpec). Board.purs does the polling.
module Component.Reconnect
  ( RetryIn
  , retryDelay
  , reconnectWindow
  , reconnecting
  , refetchAfter
  ) where

import Prelude

import Data.Int (pow, toNumber)

-- | How long after the last good round, in ms, a failing board still says "Reconnecting…" (a restart, the Mac waking,
-- | the network moving). Longer than this and it says "Your Mac is not answering" in red: something is really down.
reconnectWindow :: Number
reconnectWindow = 60000.0

-- | The wait between rounds, in ms, from the failed rounds in a row: 3 s while all is well; then 1, 2, 4, 8 s, and
-- | 10 s from then on. The first retries are quick, so a restart is seen within a second or two of the bridge being up.
retryDelay :: Int -> Number
retryDelay failures
  | failures <= 0 = 3000.0
  | failures >= 5 = 10000.0
  | otherwise = toNumber (1000 * pow 2 (failures - 1))

-- | failures: failed rounds in a row; lastOk: the last good round (0: never); keyStale: the last answer was a 403
-- | board-key (the key really changed: the bar's case, never this one); native: the app's board (it has no key).
type RetryIn = { failures :: Int, lastOk :: Number, now :: Number, keyStale :: Boolean, native :: Boolean }

-- | Is the board between a dropped connection and the next good round, recently enough to say only "Reconnecting…"?
reconnecting :: RetryIn -> Boolean
reconnecting c =
  c.failures >= 1
    && c.lastOk > 0.0
    && c.now - c.lastOk < reconnectWindow
    && not (c.keyStale && not c.native)

-- | After a round: refetch everything (the cursors dropped, every lane asked again) when this round answered and the
-- | ones before it had failed. The data the board holds may be from before a restart; a full round puts it right.
refetchAfter :: { failuresBefore :: Int, ok :: Boolean } -> Boolean
refetchAfter r = r.ok && r.failuresBefore > 0
