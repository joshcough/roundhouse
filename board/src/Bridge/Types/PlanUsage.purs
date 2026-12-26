-- | How much of the Claude plan is used (story #364, bridge/plan-usage.mjs usageView): `plan` on GET /v1/status (with
-- | the paced worker limit when pacing is on) and on GET /v1/tokens. Each window: its key (seven_day, five_hour,
-- | spend_limit, seven_day_<model>), percent used and left, reset and read times (ms), and for a
-- | gateway's spend limit the dollars and the period when the gateway sends them. The label and the order of the windows
-- | are made here (views/plan-usage.mjs), not served. Nothing from an older bridge.
module Bridge.Types.PlanUsage
  ( PlanUsage
  , PlanWindow
  , Pacing
  , decodePacing
  , decodePlanUsage
  , leftPct
  , usedPct
  , dollarsOf
  , dollarsText
  , nbLabel
  , PlanChip
  , PaceSays
  , paceTone
  , windowPace
  , planChip
  , resetText
  , windowReset
  , windowLenMs
  , countsTo
  , dayClock
  , restartWords
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (concatMap, filter, find, mapMaybe, null, sortBy)
import Data.Foldable (any)
import Data.Int (floor, round, toNumber)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, take, toLower)
import Utils.Json (arr, boolOr, field, num, obj, str)
import Utils.Time (monthDay, span)

type PlanWindow =
  { key :: String
  , label :: String
  , used :: Number
  , left :: Number
  , resetsAt :: Number
  , at :: Number
  , usedUsd :: Maybe Number
  , limitUsd :: Maybe Number
  , period :: Maybe String
  , restartedAt :: Maybe Number -- the use was reset partway through the window, then
  }

type PlanUsage = { windows :: Array PlanWindow, at :: Maybe Number, old :: Boolean, limit :: Maybe Int, base :: Maybe Int, pacing :: Maybe Pacing }

-- | To-do #1952: the pacing rules (bridge/pacing.mjs, plan.pacing and POST /v1/pacing's answer): workers when on pace and
-- | when ahead of pace, the weekly use that pauses new work (100 = never), whether they were saved, and what they allow
-- | now (limit, rule "on pace" | "ahead" | "paused", the week's use when there is a reading). Nothing from an older bridge.
-- | restarted: the week's use was reset partway (when, the week's end, marked by hand and not yet confirmed): usedNow and
-- | evenNow then count from that reset to the end.
-- | weekEnd: the week's own end (Nothing: no reading, or an older bridge). finishBy (to-do #3388): the time he must be done
-- | by, set and still ahead: evenNow, the limit and restarted's endsAt then count to it instead.
-- | Story #505: the mode in force (off | auto | manual | pin), Auto's most workers, the week's time gone, and the pin.
type Pacing = { mode :: String, max :: Int, onPace :: Int, ahead :: Int, pauseAt :: Int, saved :: Boolean, limit :: Int, rule :: String, usedNow :: Maybe Number, evenNow :: Maybe Number, pin :: Maybe { count :: Int, until :: Number }, restarted :: Maybe { at :: Number, endsAt :: Number, byHand :: Boolean }, weekEnd :: Maybe Number, finishBy :: Maybe Number }

decodePacing :: Json -> Maybe Pacing
decodePacing j = do
  o <- obj j
  onPace <- round <$> num o "onPace"
  ahead <- round <$> num o "ahead"
  pauseAt <- round <$> num o "pauseAt"
  let
    pin = do
      p <- field o "pin" >>= obj
      count <- round <$> num p "count"
      until <- num p "until"
      pure { count, until }
    restarted = do
      at <- num o "restartedAt"
      endsAt <- num o "endsAt"
      pure { at, endsAt, byHand: boolOr false o "byHand" }
  pure { mode: fromMaybe "manual" (str o "mode"), max: maybe onPace round (num o "max"), onPace, ahead, pauseAt, saved: boolOr false o "saved", limit: maybe onPace round (num o "limit"), rule: fromMaybe "on pace" (str o "rule"), usedNow: num o "usedNow", evenNow: num o "evenNow", pin, restarted, weekEnd: num o "weekEnd", finishBy: num o "finishBy" }

decodePlanUsage :: Json -> Maybe PlanUsage
decodePlanUsage j = do
  o <- obj j
  let windows = sortBy (\a b -> compare (windowRank a.key) (windowRank b.key) <> compare a.key b.key) (mapMaybe window (arr o "windows"))
  if null windows then Nothing
  else pure { windows, at: num o "at", old: boolOr false o "old", limit: round <$> num o "limit", base: round <$> num o "base", pacing: field o "pacing" >>= decodePacing }
  where
  window x = do
    w <- obj x
    key <- str w "key"
    used <- num w "used"
    resetsAt <- num w "resetsAt"
    pure { key, label: windowLabel key (fromMaybe "" (str w "period")), used, left: fromMaybe (max 0.0 (100.0 - used)) (num w "left"), resetsAt, at: fromMaybe 0.0 (num w "at"), usedUsd: num w "usedUsd", limitUsd: num w "limitUsd", period: str w "period", restartedAt: num w "restartedAt" }

-- | The window's words (its key, then its period or "") and its place in the list, from the shared views/plan-usage.mjs (PlanUsage.js).
foreign import windowLabel :: String -> String -> String

foreign import windowRank :: String -> Int

-- | To-do #3110: the one rule for a usage colour ("" | "warn" | "bad") and its word (on, over or under pace, used up,
-- | paused): the percent used, the percent of the time gone (views/plan-usage.mjs; the bridge's Manual pacing asks it too).
foreign import paceTone :: Number -> Number -> { tone :: String, word :: String }

foreign import paceSays :: { used :: Number, leftMs :: Number, resetMs :: Number, lenMs :: Number, stopAt :: Int, spend :: Boolean } -> PaceSays

-- | A window's colour, its word, and the line under its bar ("" when there is nothing to say).
type PaceSays = { tone :: String, word :: String, line :: String }

-- | The rule for one window as shown now. The week alone has a pause percent (Pacing). No known length: no colour.
windowPace :: Number -> Maybe Pacing -> PlanWindow -> PaceSays
windowPace now pacing w = case windowLenMs w of
  Just lenMs -> paceSays { used: w.used, leftMs: countsTo now pacing w - now, resetMs: w.resetsAt - now, lenMs: lenMs - (w.resetsAt - countsTo now pacing w), stopAt: if w.key == "seven_day" then maybe 100 _.pauseAt pacing else 100, spend: w.key == "spend_limit" }
  Nothing -> { tone: "", word: "on pace", line: "" }

-- | When a window's pace ends: its reset, or for a week the finish time he set (to-do #3388) while that is still ahead.
countsTo :: Number -> Maybe Pacing -> PlanWindow -> Number
countsTo now pacing w = case pacing >>= _.finishBy of
  Just at | take 9 w.key == "seven_day" && at > now && at < w.resetsAt -> at
  _ -> w.resetsAt

-- | "Sunday 9:00 AM", "today 9:00 AM": the zone, now, the time (views/plan-usage.mjs).
foreign import dayClock :: Number -> Number -> Number -> String

-- | "Reset Friday. 100% to use by Sunday 2 PM.": the zone, now, the percent used, the reset (views/plan-usage.mjs).
foreign import restartWords :: Number -> Number -> Number -> { at :: Number, endsAt :: Number, byHand :: Boolean } -> String

-- | When a window resets or a pin ends: "today 9:20 PM", "Sunday 2:00 PM", the same words as the finish time.
resetText :: Number -> Number -> Number -> String
resetText = dayClock

-- | When a window resets, as its own row says it. A month is a date alone ("Jan 1"), as Claude's own usage page says it:
-- | it turns at midnight UTC, so that day is read in UTC (in the US the local time is still the evening before).
windowReset :: Number -> Number -> PlanWindow -> String
windowReset tz now w =
  if w.period == Just "monthly" then monthDay (if atUtcMidnight then 0.0 else tz) w.resetsAt
  else resetText tz now w.resetsAt
  where
  atUtcMidnight = toNumber (floor (w.resetsAt / 86400000.0)) * 86400000.0 == w.resetsAt

-- | How long a window runs (after a reset partway: from that reset to its end); Nothing: unknown (a spend limit with no period), so no pace.
windowLenMs :: PlanWindow -> Maybe Number
windowLenMs w = case w.restartedAt of
  Just at -> Just (max 60000.0 (w.resetsAt - at))
  Nothing -> fullLenMs w

fullLenMs :: PlanWindow -> Maybe Number
fullLenMs w = case w.key of
  "five_hour" -> Just (5.0 * 3600000.0)
  "spend_limit" -> case w.period of
    Just "daily" -> Just 86400000.0
    Just "weekly" -> Just (7.0 * 86400000.0)
    Just "monthly" -> Just (30.0 * 86400000.0)
    _ -> Nothing
  _ -> if take 9 w.key == "seven_day" then Just (7.0 * 86400000.0) else Nothing

-- | "$1,349 of $1,500" ("" when no dollars were sent).
dollarsOf :: PlanWindow -> String
dollarsOf w = case w.usedUsd, w.limitUsd of
  Just u, Just l -> "$" <> thousands (round u) <> " of $" <> thousands (round l)
  _, _ -> ""
  where
  thousands n = if n < 1000 then show n else thousands (n / 1000) <> "," <> pad (n `mod` 1000)
  pad n = (if n < 10 then "00" else if n < 100 then "0" else "") <> show n

-- | "$314 of $500 a month used" ("" when no dollars were sent).
dollarsText :: PlanWindow -> String
dollarsText w = case dollarsOf w of
  "" -> ""
  d -> d <> maybe "" periodWord w.period <> " used"
  where
  periodWord = case _ of
    "daily" -> " a day"
    "weekly" -> " a week"
    "monthly" -> " a month"
    _ -> ""

-- | Used and left as whole percents that add up to 100 (left = 100 - used, never below 0).
usedPct :: PlanWindow -> String
usedPct w = show (round w.used) <> "%"

leftPct :: PlanWindow -> String
leftPct w = show (max 0 (100 - round w.used)) <> "%"

-- | "5-hour" with a non-breaking hyphen.
nbLabel :: String -> String
nbLabel = replaceAll (Pattern "-") (Replacement "\x2011")

-- | The header's chip (always visible): the lead window's percent USED and nothing else ("19%"; #2057: no "Week" or
-- | "Month", no reset date: the popover says those). The lead is the week, else the first window (a monthly allotment).
-- | `tone` is the worse of the lead's and the 5-hour window's (windowPace). `tip` spells it out for the title and aria-label, the 5-hour window too.
type PlanChip = { text :: String, tone :: String, tip :: String }

planChip :: Number -> Number -> PlanUsage -> Maybe PlanChip
planChip tz now p = do
  lead <- case find (\w -> w.key == "seven_day") p.windows of
    Just w -> Just w
    Nothing -> find (const true) p.windows
  let
    five = if lead.key == "five_hour" then Nothing else find (\w -> w.key == "five_hour") p.windows
    shown = [ lead ] <> maybe [] pure five
    paces = map (windowPace now p.pacing) shown
    says f = any f paces
    month = lead.key == "spend_limit" && lead.period == Just "monthly"
    what = if lead.key == "seven_day" then "this week's plan" else if month then "this month's plan" else "the " <> toLower lead.label <> (if lead.key == "five_hour" then " window" else "")
    tip = usedPct lead <> " of " <> what <> " used, resets " <> windowReset tz now lead
      <> (let to = countsTo now p.pacing lead in if to < lead.resetsAt then ". Finish by " <> dayClock tz now to else "")
      <> maybe "" (\w -> ". 5-hour window: " <> usedPct w <> " used, resets in " <> span (w.resetsAt - now)) five
      <> (if any (\w -> w.used >= 100.0) shown then ". Used up." else if says (\x -> x.word == "over pace") then ". Over pace." else if says (\x -> x.word == "paused") then ". New work paused." else "")
  pure
    { text: usedPct lead
    , tone: if says (\x -> x.tone == "bad") then "bad" else if says (\x -> x.tone == "warn") then "warn" else ""
    , tip
    }
