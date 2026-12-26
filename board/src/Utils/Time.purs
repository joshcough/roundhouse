-- | Times as the apps say them. span / ago / secondsAgo are the shared views/words.mjs (FFI). Pure: the clock and the
-- | local offset (minutes west of UTC, as JS getTimezoneOffset) come in as arguments.
module Utils.Time
  ( local
  , span
  , ago
  , secondsAgo
  , clock
  , dayText
  , monthDay
  , fullText
  , stamp
  , sameDay
  ) where

import Prelude

import Data.Array (index)
import Data.Int (floor, toNumber)
import Data.Maybe (fromMaybe)

pad2 :: Int -> String
pad2 n = if n < 10 then "0" <> show n else show n

-- | "under 1m", "42m", "1h 05m", "3d" (views/words.mjs spanText).
foreign import span :: Number -> String

-- | "just now", "42m ago" (views/words.mjs agoText).
foreign import ago :: Number -> String

-- | "3 s ago", "2m ago": the header's "checked" time (views/words.mjs secondsAgoText).
foreign import secondsAgo :: Number -> String

type Local = { day :: Int, hours :: Int, minutes :: Int, year :: Int, month :: Int, date :: Int }

-- | Civil date from epoch ms and the offset (days since 1970 -> y/m/d, Howard Hinnant's algorithm).
local :: Number -> Number -> Local
local tz ms =
  let
    t = ms - tz * 60000.0
    days = floor (t / 86400000.0)
    inDay = floor (t - toNumber days * 86400000.0) / 60000
    z = days + 719468
    era = (if z >= 0 then z else z - 146096) / 146097
    doe = z - era * 146097
    yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365
    doy = doe - (365 * yoe + yoe / 4 - yoe / 100)
    mp = (5 * doy + 2) / 153
    d = doy - (153 * mp + 2) / 5 + 1
    m = if mp < 10 then mp + 3 else mp - 9
    y = yoe + era * 400 + (if m <= 2 then 1 else 0)
  in
    { day: days, hours: inDay / 60, minutes: inDay `mod` 60, year: y, month: m, date: d }

months :: Array String
months = [ "Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec" ]

-- | "3:04 PM".
clock :: Number -> Number -> String
clock tz ms =
  let
    l = local tz ms
    h = l.hours `mod` 12
  in
    show (if h == 0 then 12 else h) <> ":" <> pad2 l.minutes <> (if l.hours < 12 then " AM" else " PM")

-- | "Today", "Yesterday", "Dec 3" or "Dec 3 2025": the chat's day separator.
dayText :: Number -> Number -> Number -> String
dayText tz now ms =
  let
    a = local tz ms
    n = local tz now
  in
    if a.day == n.day then "Today"
    else if a.day == n.day - 1 then "Yesterday"
    else fromMaybe "" (index months (a.month - 1)) <> " " <> show a.date <> (if a.year == n.year then "" else " " <> show a.year)

-- | "Jan 1": a day with no year, for a date known to be near.
monthDay :: Number -> Number -> String
monthDay tz ms = let a = local tz ms in fromMaybe "" (index months (a.month - 1)) <> " " <> show a.date

weekdays :: Array String
weekdays = [ "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat" ]

-- | "Fri Dec 11 2026, 2:05 PM": a card's full time (its hover).
fullText :: Number -> Number -> String
fullText tz ms =
  let
    a = local tz ms
  in
    fromMaybe "" (index weekdays (((a.day + 4) `mod` 7 + 7) `mod` 7)) <> " " <> fromMaybe "" (index months (a.month - 1)) <> " " <> show a.date <> " " <> show a.year <> ", " <> clock tz ms

-- | A chat bubble's own time, small under its words: "9:42 AM" today, "Yesterday 9:10 PM", "Dec 3, 9:10 PM", "Dec 3 2025, 9:10 PM".
stamp :: Number -> Number -> Number -> String
stamp tz now ms =
  let
    hm = clock tz ms
    day = dayText tz now ms
  in
    if day == "Today" then hm else if day == "Yesterday" then day <> " " <> hm else day <> ", " <> hm

-- | Two times on the same local day (the chat starts a new separator at midnight).
sameDay :: Number -> Number -> Number -> Boolean
sameDay tz a b = (local tz a).day == (local tz b).day
