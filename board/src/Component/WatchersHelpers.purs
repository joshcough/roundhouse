-- | The Work view's Watchers line (to-do #480, docs/plans/2026-12-15-watchers.md): one compact line naming each job that
-- | runs on a schedule (the bridge's own watchers and the jobs outside it), when its last pass ended, when the next is
-- | due, and whether it is ok, late (missed two runs), failing, waiting for GitHub's rate limit (limited), running, new
-- | (on, not run yet) or off. The state is the
-- | bridge's (GET /v1/watchers); only the time words are made here.
module Component.WatchersHelpers
  ( WatcherBit
  , watcherBit
  , watcherStatus
  , watchersShown
  , watchersFoldTone
  , WatcherGroup
  , watcherGroups
  , groupLine
  , groupAlert
  , parseGroupFolds
  , showGroupFolds
  , groupFolded
  , toggleGroupFold
  , watchersDue
  , watchersEveryMs
  , everyChoices
  , everyText
  , passRunning
  , pageBehind
  ) where

import Prelude

import Bridge.Types.Watcher (Watcher)
import Data.Int (round, toNumber)
import Data.Array (any, elem, filter, find, length, nub, takeEnd)
import Data.Foldable (minimum)
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), joinWith, split, stripPrefix, take, trim)
import Utils.Time (ago, span)

-- | One watcher as drawn: tone is ok, late, error, running, new, off or unknown (a state this board does not know).
type WatcherBit = { tone :: String, text :: String, title :: String }

watcherBit :: Number -> Watcher -> WatcherBit
watcherBit now w = case w.state of
  "ok" -> { tone: "ok", text: w.label <> " · ran " <> ran <> " · next " <> next, title: w.label <> ": ok. Last run " <> ran <> "; next " <> next <> "." <> maybe "" (\n -> " " <> n <> ".") w.note }
  "late" -> { tone: "late", text: w.label <> " · late: ran " <> ran, title: w.label <> ": late (missed two runs). Last run " <> ran <> "; it was due " <> due <> "." }
  "error" -> { tone: "error", text: w.label <> " · failing: " <> take 80 err, title: w.label <> ": the last run failed (" <> ran <> "): " <> err }
  "limited" -> { tone: "late", text: w.label <> " · paused: " <> waitText, title: w.label <> ": paused. " <> waitText <> ". Last run " <> ran <> "; runs again when the limit ends." }
  "running" -> { tone: "running", text: w.label <> " · running now", title: w.label <> ": a pass is running now. Last run " <> ran <> "." }
  "new" -> { tone: "new", text: w.label <> " · first run " <> next, title: w.label <> ": on; its first run is " <> next <> "." }
  "off" -> { tone: "off", text: w.label <> " · off", title: w.label <> ": off (Settings > Watchers)." }
  _ -> { tone: "unknown", text: w.label <> " · ran " <> ran, title: w.label <> ": last run " <> ran <> "." }
  where
  ran = maybe "never" (\at -> ago (now - at)) w.at
  next = if w.nextAt > now then "in " <> span (w.nextAt - now) else "due now"
  due = if w.nextAt > now then "in " <> span (w.nextAt - now) else ago (now - w.nextAt)
  err = maybe "no detail" identity w.error
  waitText = maybe "GitHub is limiting us" identity w.wait

-- | A watcher's words without its label (its Work row puts the label in the title): "ran 3m ago · next in 2m".
watcherStatus :: Number -> Watcher -> String
watcherStatus now w = let t = (watcherBit now w).text in maybe t identity (stripPrefix (Pattern (w.label <> " · ")) t)

-- | The watchers the Work view's line names: every one but those turned off (Settings > Watchers lists them).
watchersShown :: Array Watcher -> Array Watcher
watchersShown = filter (\w -> w.state /= "off")

-- | The folded line's dot (to-do #510): "error" when any watcher it names is failing, else "late" when any is late, else
-- | none (the chip alone).
watchersFoldTone :: Array Watcher -> Maybe String
watchersFoldTone ws0 =
  let
    ws = watchersShown ws0
  in
    if any (\w -> w.state == "error") ws then Just "error"
    else if any (\w -> w.state == "late") ws then Just "late"
    else Nothing

-- | Story #298: the watchers under one heading, as the bridge groups them (each watcher names its group), in the order
-- | served. An older bridge names none: one group with id "" (drawn with no heading of its own).
type WatcherGroup = { id :: String, label :: String, watchers :: Array Watcher }

watcherGroups :: Array Watcher -> Array WatcherGroup
watcherGroups ws = map (\g -> { id: g, label: maybe g _.groupLabel (find (\w -> w.group == g) ws), watchers: filter (\w -> w.group == g) ws }) (nub (map _.group ws))

-- | A group's heading words: how many it lists and the soonest next due among them ("4 watchers · next in 2m"; "due
-- | now" when one is already due). A running or off one has no next due of its own.
groupLine :: Number -> Array Watcher -> String
groupLine now ws =
  (if n == 1 then "1 watcher" else show n <> " watchers")
    <> maybe "" (\t -> " · next " <> (if t > now then "in " <> span (t - now) else "due now")) (minimum (map _.nextAt (filter (\w -> w.state /= "running" && w.state /= "off") ws)))
  where
  n = length ws

-- | A folded group's attention mark: its dot's tone and the words beside it (a colour never alone): "1 failing" (red)
-- | when any in it fails, else "1 late" (amber); none when all are fine.
groupAlert :: Array Watcher -> Maybe { tone :: String, text :: String }
groupAlert ws = case watchersFoldTone ws of
  Just "error" -> Just { tone: "error", text: show (count "error") <> " failing" }
  Just t -> Just { tone: t, text: show (count "late") <> " late" }
  Nothing -> Nothing
  where
  count st = length (filter (\w -> w.state == st) ws)

-- | board.watcherGroupFolds (a device's, Utils.Prefs): the folded groups' ids, one a line. A group is open unless folded.
parseGroupFolds :: String -> Array String
parseGroupFolds t = takeEnd 50 (nub (filter (_ /= "") (map trim (split (Pattern "\n") t))))

showGroupFolds :: Array String -> String
showGroupFolds = joinWith "\n"

groupFolded :: Array String -> String -> Boolean
groupFolded folds g = elem g folds

toggleGroupFold :: String -> Array String -> Array String
toggleGroupFold g folds = if elem g folds then filter (_ /= g) folds else takeEnd 50 (folds <> [ g ])

-- | How often the board asks (the jobs run every few minutes at most).
watchersEveryMs :: Number
watchersEveryMs = 60000.0

-- | Ask again: never asked, or a minute since the last answer (an older bridge's 404 included: asked again a minute on).
watchersDue :: Maybe Number -> Number -> Boolean
watchersDue at now = maybe true (\t -> now - t >= watchersEveryMs) at

-- | The intervals Settings offers, in seconds (the bridge takes 120 s to a day).
everyChoices :: Array Number
everyChoices = [ 120.0, 300.0, 900.0, 1800.0, 3600.0 ]

everyText :: Number -> String
everyText s
  | s >= 3600.0 && toNumber (round (s / 3600.0)) * 3600.0 == s = show (round (s / 3600.0)) <> (if s == 3600.0 then " hour" else " hours")
  | otherwise = show (round (s / 60.0)) <> " min"

-- | To-do #1011: a pass of this watcher is still running, as the latest answer says (Check now reads again until not).
passRunning :: String -> Array Watcher -> Boolean
passRunning id ws = maybe false (\w -> w.state == "running") (find (\w -> w.id == id) ws)

-- | To-do #1011: Settings > Watchers was read before a pass ended: a watcher's state or last pass differs in the newer
-- | list (`latest`, the minute's GET /v1/watchers), so the open page reads again and shows the result.
pageBehind :: Array Watcher -> Array Watcher -> Boolean
pageBehind page latest = any (\l -> maybe false (\p -> p.state /= l.state || p.at /= l.at) (find (\p -> p.id == l.id) page)) latest
