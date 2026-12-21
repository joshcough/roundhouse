-- | How much of the Claude plan is used (story #364, bridge/plan-usage.mjs usageView): `plan` on GET /v1/status (with
-- | the paced worker limit when pacing is on) and on GET /v1/tokens. Each window: its key (seven_day, five_hour,
-- | spend_limit, seven_day_<model>), the bridge's label, percent used and left, reset and read times (ms), and for a
-- | gateway's spend limit the dollars and the period when the gateway sends them. Nothing from an older bridge.
module Bridge.Types.PlanUsage
  ( PlanUsage
  , PlanWindow
  , decodePlanUsage
  , planLine
  , planParts
  , leftPct
  , usedPct
  , dollarsText
  , nbLabel
  , planTone
  , PlanChip
  , planChip
  , resetText
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (concatMap, filter, find, mapMaybe, null)
import Data.Foldable (maximum, minimum)
import Data.Int (round)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, toLower)
import Utils.Json (arr, boolOr, num, obj, str, strOr)
import Utils.Time (clock, dayText, span)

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
  }

type PlanUsage = { windows :: Array PlanWindow, at :: Maybe Number, old :: Boolean, limit :: Maybe Int, base :: Maybe Int }

decodePlanUsage :: Json -> Maybe PlanUsage
decodePlanUsage j = do
  o <- obj j
  let windows = mapMaybe window (arr o "windows")
  if null windows then Nothing
  else pure { windows, at: num o "at", old: boolOr false o "old", limit: round <$> num o "limit", base: round <$> num o "base" }
  where
  window x = do
    w <- obj x
    key <- str w "key"
    used <- num w "used"
    resetsAt <- num w "resetsAt"
    pure { key, label: strOr key w "label", used, left: fromMaybe (max 0.0 (100.0 - used)) (num w "left"), resetsAt, at: fromMaybe 0.0 (num w "at"), usedUsd: num w "usedUsd", limitUsd: num w "limitUsd", period: str w "period" }


-- | "today 9:20 PM", "tomorrow 2:00 PM", "Sun Dec 27, 9:20 AM" style: when a window resets, in the Mac's time zone.
resetText :: Number -> Number -> Number -> String
resetText tz now ms =
  let
    d = dayText tz now ms
    tomorrow = dayText tz (now - 86400000.0) ms == "Today" -- now - 1 day lands on the reset's day: it is tomorrow
  in
    (if d == "Today" then "today" else if tomorrow then "tomorrow" else d) <> " " <> clock tz ms

-- | The Agents panel's line: "Plan: 59% left this week, resets Dec 27 9:20 AM · 5-hour: 88% left · pacing: up to 2
-- | workers (normally 3)". The week (else the first window) leads; the 5-hour window and a spend limit follow.
planLine :: Number -> Number -> PlanUsage -> String
planLine tz now p = joinWith " · " (planParts tz now p)

-- | The line's parts (drawn each unbroken, so "5-hour" or "(normally 3)" never wraps alone).
planParts :: Number -> Number -> PlanUsage -> Array String
planParts tz now p =
  let
    lead = case find (\w -> w.key == "seven_day") p.windows of
      Just w -> Just w
      Nothing -> find (const true) p.windows
    rest = filter (\w -> Just w.key /= map _.key lead && (w.key == "five_hour" || w.key == "spend_limit")) p.windows
    word w = if w.used >= 100.0 then "Plan used up: " else if w.used > 80.0 then "Plan low: " else "Plan: "
    head = case lead of
      Just w -> [ word w <> leftPct w <> " left " <> (if w.key == "seven_day" then "this week" else "of the " <> toLower (nbLabel w.label) <> (if w.key == "five_hour" then " window" else "")), "resets " <> resetText tz now w.resetsAt ] <> dollarsPart w
      Nothing -> [ "Plan" ]
    tail = concatMap (\w -> [ nbLabel w.label <> ": " <> leftPct w <> " left, resets in " <> span (w.resetsAt - now) ] <> dollarsPart w) rest
    pace = case p.limit, p.base of
      Just 0, _ -> [ "pacing: no new workers until the reset" ]
      Just l, Just b -> [ "pacing: up to " <> show l <> " worker" <> (if l == 1 then "" else "s") <> (if l == b then "" else " (normally " <> show b <> ")") ]
      _, _ -> []
    old = if p.old then [ "read over 6 h ago" ] else []
  in
    head <> tail <> pace <> old
  where
  dollarsPart w = let d = dollarsText w in if d == "" then [] else [ d ]

-- | "$314 of $500 a month used" ("" when the gateway sent no dollars).
dollarsText :: PlanWindow -> String
dollarsText w = case w.usedUsd, w.limitUsd of
  Just u, Just l -> "$" <> show (round u) <> " of $" <> show (round l) <> maybe "" periodWord w.period <> " used"
  _, _ -> ""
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

-- | "bad" when a paced window is used up (or pacing allows no new worker), "warn" under 20% left, else "".
planTone :: PlanUsage -> String
planTone p =
  let
    least = fromMaybe 100.0 (minimum (map _.left (filter (\w -> w.key == "seven_day" || w.key == "five_hour" || w.key == "spend_limit") p.windows)))
  in
    if p.limit == Just 0 || least <= 0.0 then "bad" else if least < 20.0 then "warn" else ""

-- | The header's chip (always visible): the week's percent USED ("Week 19%"), then the 5-hour window's when there is
-- | one ("5h 12%"); `short` is the lead window's percent alone, for a phone. `tone` is "bad" from 90% used, "warn" when
-- | a window is used faster than its time has gone (pace), else "". `tip` spells it out for the title and aria-label.
type PlanChip = { word :: String, long :: String, short :: String, tone :: String, tip :: String }

planChip :: Number -> Number -> PlanUsage -> Maybe PlanChip
planChip tz now p = do
  lead <- case find (\w -> w.key == "seven_day") p.windows of
    Just w -> Just w
    Nothing -> find (const true) p.windows
  let
    five = if lead.key == "five_hour" then Nothing else find (\w -> w.key == "five_hour") p.windows
    shown = [ lead ] <> maybe [] pure five
    toneOf w = if w.used >= 90.0 then 2 else if paced w then 1 else 0
    worst = fromMaybe 0 (maximum (map toneOf shown))
    word = if lead.key == "seven_day" then "Week" else nbLabel lead.label
    what = if lead.key == "seven_day" then "this week's plan" else "the " <> toLower lead.label <> (if lead.key == "five_hour" then " window" else "")
    tip = usedPct lead <> " of " <> what <> " used, resets " <> resetText tz now lead.resetsAt
      <> maybe "" (\w -> ". 5-hour window: " <> usedPct w <> " used, resets in " <> span (w.resetsAt - now)) five
      <> (if worst == 2 then ". Almost used up." else if worst == 1 then ". Used faster than the time has gone." else "")
  pure
    { word
    , long: word <> " " <> usedPct lead <> maybe "" (\w -> " · 5h " <> usedPct w) five
    , short: usedPct lead
    , tone: if worst == 2 then "bad" else if worst == 1 then "warn" else ""
    , tip
    }
  where
  -- used ahead of the time elapsed in the window (the week is 7 days, the 5-hour window 5 hours)
  paced w = case windowMs w.key of
    Just len -> let elapsed = max 0.0 (min 1.0 (1.0 - (w.resetsAt - now) / len)) in w.used > elapsed * 100.0
    Nothing -> false
  windowMs = case _ of
    "seven_day" -> Just (7.0 * 86400000.0)
    "five_hour" -> Just (5.0 * 3600000.0)
    _ -> Nothing
