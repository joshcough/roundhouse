-- | The Work view's Watchers line (to-do #480, docs/plans/2026-12-15-watchers.md): one compact line naming each job that
-- | runs on a schedule outside the bridge, when its last pass ended, when the next is due, and whether it is ok, late
-- | (missed two runs) or failing. The state is the bridge's (GET /v1/watchers); only the time words are made here.
module Component.WatchersHelpers
  ( WatcherBit
  , watcherBit
  , watchersDue
  , watchersEveryMs
  ) where

import Prelude

import Bridge.Types.Watcher (Watcher)
import Data.Maybe (Maybe, maybe)
import Data.String (take)
import Utils.Time (ago, span)

-- | One watcher as drawn: tone is ok, late, error or unknown (a state this board does not know).
type WatcherBit = { tone :: String, text :: String, title :: String }

watcherBit :: Number -> Watcher -> WatcherBit
watcherBit now w = case w.state of
  "ok" -> { tone: "ok", text: w.label <> " · ran " <> ran <> " · next " <> next, title: w.label <> ": ok. Last run " <> ran <> "; next " <> next <> "." }
  "late" -> { tone: "late", text: w.label <> " · late: ran " <> ran, title: w.label <> ": late (missed two runs). Last run " <> ran <> "; it was due " <> due <> "." }
  "error" -> { tone: "error", text: w.label <> " · failing: " <> take 80 err, title: w.label <> ": the last run failed (" <> ran <> "): " <> err }
  _ -> { tone: "unknown", text: w.label <> " · ran " <> ran, title: w.label <> ": last run " <> ran <> "." }
  where
  ran = ago (now - w.at)
  next = if w.nextAt > now then "in " <> span (w.nextAt - now) else "due now"
  due = if w.nextAt > now then "in " <> span (w.nextAt - now) else ago (now - w.nextAt)
  err = maybe "no detail" identity w.error

-- | How often the board asks (the jobs run every few minutes at most).
watchersEveryMs :: Number
watchersEveryMs = 60000.0

-- | Ask again: never asked, or a minute since the last answer (an older bridge's 404 included: asked again a minute on).
watchersDue :: Maybe Number -> Number -> Boolean
watchersDue at now = maybe true (\t -> now - t >= watchersEveryMs) at
