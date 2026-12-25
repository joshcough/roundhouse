-- | GET /v1/tokens (story #194, bridge/tokens.mjs, bridge/token-switches.mjs): where this bridge's profile's tokens went
-- | over the last 7 days, by part and item, what Roundhouse adds (overhead) apart from the work done anyway
-- | (baseline), the method, and the token switches. `report` is Nothing until the first count has run (or when no
-- | transcripts are known for this profile: `profile.from` "none").
module Bridge.Types.Tokens
  ( Cost
  , TokenItem
  , TokenPart
  , TokenRange
  , TokenReport
  , TokenSource
  , TokenSources
  , TokenSwitch
  , TokensPage
  , Pace
  , decodePace
  , decodeTokensPage
  , moneyFine
  , moneyText
  , tokensText
  , pctText
  ) where

import Prelude

import Data.Array (mapMaybe, null)
import Data.Argonaut.Core (Json)
import Data.Int (round)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Number (abs)
import Data.Number.Format (fixed, toStringWith)
import Bridge.Types.PlanUsage (paceTone, PlanUsage, decodePlanUsage)
import Utils.Json (Obj, arr, bool, boolOr, field, num, obj, str, strOr, strs)

type Cost = { tokens :: Number, usd :: Number }

type TokenItem =
  { id :: String
  , label :: String
  , overhead :: Boolean
  , switch :: Maybe String
  , week :: Cost
  , perDay :: Cost
  , costShare :: Number
  , wakes :: Maybe Number
  , perWake :: Maybe Cost
  }

type TokenPart =
  { id :: String
  , label :: String
  , help :: String
  , week :: Cost
  , perDay :: Cost
  , costShare :: Number
  , overhead :: Cost
  , items :: Array TokenItem
  , fable :: Maybe Number
  }

-- | a row of the audit: what one source of added cost is worth a day (and the week, and its share of all cost)
type TokenSource = { week :: Cost, perDay :: Cost, costShare :: Number }

-- | the four rows of overhead: the coordinator (answering you, relaying), bridge-only calls (with their count), cache
-- | rebuilds (after going idle, after a slow command or wait; with their count) and helpers a worker started
type TokenSources =
  { coordinator :: TokenSource
  , answering :: TokenSource
  , relay :: TokenSource
  , bridgeOnly :: TokenSource
  , bridgeOnlyCalls :: Int
  , rebuilds :: TokenSource
  , rebuildCalls :: Int
  , rebuildIdle :: TokenSource
  , rebuildWait :: TokenSource
  , extraHelpers :: TokenSource
  }

-- | the overhead under the low, the best and the high estimate (what counts as overhead is a judgement)
type TokenRange = { low :: Cost, best :: Cost, high :: Cost }

type TokenReport =
  { days :: Int
  , daysUsed :: Int
  , at :: Number
  , total :: { week :: Cost, perDay :: Cost }
  , overhead :: { week :: Cost, perDay :: Cost, costShare :: Number, range :: TokenRange }
  , sources :: TokenSources
  , baseline :: { week :: Cost, perDay :: Cost, costShare :: Number }
  , parts :: Array TokenPart
  , measured :: Array String
  , estimated :: Array String
  }

type TokenSwitch =
  { key :: String
  , part :: String
  , kind :: String -- bool | choice
  , label :: String
  , loses :: String
  , on :: Boolean
  , value :: Number
  , choices :: Array { value :: Number, text :: String }
  , watcher :: Maybe String
  }

-- | plan pacing (story #191, bridge/pace.mjs): off by default; on, a reading he typed (percent used, reset time), the pace
-- | line (ahead, on track, behind) with its suggested worker limit, and the facts under it. resetField: the saved reset as
-- | the date-and-time field's text ("2026-12-20T14:00", the Mac's time zone); "" when none.
type Pace =
  { on :: Boolean
  , status :: String -- off | none | stale | ahead | on track | behind | spent
  , tone :: String -- to-do #3110: the colour of the week's use ("" | warn | bad), by the same rule as the bars
  , line :: String
  , facts :: Array String
  , limit :: Maybe Int
  , base :: Int
  , used :: Maybe Number
  , resetField :: String
  , source :: String -- story #364: typed (his reading) | auto (Claude Code's own figure)
  , set :: String -- board (the switch decides) | coordinator (a `- pace by plan:` line in coordinator.md does)
  }

type TokensPage = { report :: Maybe TokenReport, scanning :: Boolean, from :: String, dir :: String, switches :: Array TokenSwitch, pace :: Maybe Pace, plan :: Maybe PlanUsage, planCommand :: String, planSettings :: String, coordFile :: String }

-- | The words (line, facts) are made here from the served numbers (views/plan-usage.mjs paceWords, thin bridge M10); an
-- | older bridge's pace (no `at`): its served line and facts.
foreign import paceWordsOf :: Json -> { ok :: Boolean, line :: String, facts :: Array String }

decodePace :: Json -> Maybe Pace
decodePace j = do
  o <- obj j
  let words = paceWordsOf j
  pure
    { on: boolOr false o "on"
    , status: strOr "off" o "status"
    , tone: fromMaybe "" (_.tone <$> (paceTone <$> num o "usedNow" <*> num o "evenNow"))
    , line: if words.ok then words.line else strOr "" o "line"
    , facts: if words.ok then words.facts else strs o "facts"
    , limit: round <$> num o "limit"
    , base: round (fromMaybe 3.0 (num o "base"))
    , used: field o "reading" >>= obj >>= \r -> num r "used"
    , resetField: strOr "" o "resetField"
    , source: strOr "typed" o "source"
    , set: strOr "board" o "set"
    }

cost :: Obj -> String -> Cost
cost o k = case field o k >>= obj of
  Just c -> { tokens: fromMaybe 0.0 (num c "tokens"), usd: fromMaybe 0.0 (num c "usd") }
  Nothing -> { tokens: 0.0, usd: 0.0 }

source :: Maybe Obj -> String -> TokenSource
source mo k =
  let
    so = mo >>= \o -> field o k >>= obj
  in
    case so of
      Just r -> { week: cost r "week", perDay: cost r "perDay", costShare: fromMaybe 0.0 (num r "costShare") }
      Nothing -> { week: { tokens: 0.0, usd: 0.0 }, perDay: { tokens: 0.0, usd: 0.0 }, costShare: 0.0 }

decodeSources :: Maybe Obj -> TokenSources
decodeSources mo =
  let
    inner k = mo >>= \o -> field o k >>= obj
    sub k k2 = source (inner k) k2
    count k = round (fromMaybe 0.0 (inner k >>= \o -> num o "calls"))
  in
    { coordinator: source mo "coordinator"
    , answering: sub "coordinator" "answering"
    , relay: sub "coordinator" "relay"
    , bridgeOnly: source mo "bridgeOnly"
    , bridgeOnlyCalls: count "bridgeOnly"
    , rebuilds: source mo "rebuilds"
    , rebuildCalls: count "rebuilds"
    , rebuildIdle: sub "rebuilds" "idle"
    , rebuildWait: sub "rebuilds" "wait"
    , extraHelpers: source mo "extraHelpers"
    }

decodeRange :: Obj -> TokenRange
decodeRange ov =
  let
    r = field ov "range" >>= obj
    at k = case r >>= \x -> field x k >>= obj >>= \e -> field e "perDay" >>= obj of
      Just c -> { tokens: fromMaybe 0.0 (num c "tokens"), usd: fromMaybe 0.0 (num c "usd") }
      Nothing -> cost ov "perDay"
  in
    { low: at "low", best: at "best", high: at "high" }

-- | The words of a part, an item and the method, from the shared views/tokens.mjs (Tokens.js; thin bridge M11): the
-- | bridge serves ids. A label, help or method an older bridge still serves wins.
foreign import itemLabel :: String -> String

foreign import partLabel :: String -> String

foreign import partHelp :: String -> String

foreign import methodMeasured :: Array String

foreign import methodEstimated :: Array String

decodeItem :: Json -> Maybe TokenItem
decodeItem j = do
  o <- obj j
  id <- str o "id"
  pure { id, label: strOr (itemLabel id) o "label", overhead: boolOr false o "overhead", switch: str o "switch", week: cost o "week", perDay: cost o "perDay", costShare: fromMaybe 0.0 (num o "costShare"), wakes: num o "wakes", perWake: field o "perWake" >>= obj <#> \c -> { tokens: fromMaybe 0.0 (num c "tokens"), usd: fromMaybe 0.0 (num c "usd") } }

decodePart :: Json -> Maybe TokenPart
decodePart j = do
  o <- obj j
  id <- str o "id"
  pure { id, label: strOr (partLabel id) o "label", help: strOr (partHelp id) o "help", week: cost o "week", perDay: cost o "perDay", costShare: fromMaybe 0.0 (num o "costShare"), overhead: cost o "overhead", items: mapMaybe decodeItem (arr o "items"), fable: field o "fable" >>= obj >>= \f -> field f "week" >>= obj >>= \w -> num w "usd" }

decodeReport :: Json -> Maybe TokenReport
decodeReport j = do
  o <- obj j
  t <- field o "total" >>= obj
  ov <- field o "overhead" >>= obj
  bl <- field o "baseline" >>= obj
  let m = field o "method" >>= obj
  pure
    { days: round (fromMaybe 7.0 (num o "days"))
    , daysUsed: round (fromMaybe 0.0 (num o "daysUsed"))
    , at: fromMaybe 0.0 (num o "at")
    , total: { week: cost t "week", perDay: cost t "perDay" }
    , overhead: { week: cost ov "week", perDay: cost ov "perDay", costShare: fromMaybe 0.0 (num ov "costShare"), range: decodeRange ov }
    , sources: decodeSources (field o "sources" >>= obj)
    , baseline: { week: cost bl "week", perDay: cost bl "perDay", costShare: fromMaybe 0.0 (num bl "costShare") }
    , parts: mapMaybe decodePart (arr o "parts")
    , measured: served methodMeasured (m <#> \x -> strs x "measured")
    , estimated: served methodEstimated (m <#> \x -> strs x "estimated")
    }
  where
  served own = case _ of
    Just xs | not (null xs) -> xs
    _ -> own

decodeSwitch :: Json -> Maybe TokenSwitch
decodeSwitch j = do
  o <- obj j
  key <- str o "key"
  pure
    { key
    , part: strOr "" o "part"
    , kind: strOr "bool" o "type"
    , label: strOr key o "label"
    , loses: strOr "" o "loses"
    , on: boolOr true o "on"
    , value: fromMaybe (if boolOr true o "on" then 1.0 else 0.0) (num o "value")
    , choices: mapMaybe (\c -> obj c >>= \co -> num co "value" <#> \v -> { value: v, text: strOr (show v) co "text" }) (arr o "choices")
    , watcher: str o "watcher"
    }

decodeTokensPage :: Json -> Maybe TokensPage
decodeTokensPage j = do
  o <- obj j
  let p = field o "profile" >>= obj
  pure
    { report: field o "report" >>= decodeReport
    , scanning: fromMaybe false (bool o "scanning")
    , from: fromMaybe "none" (p >>= \x -> str x "from")
    , dir: fromMaybe "" (p >>= \x -> str x "dir")
    , switches: mapMaybe decodeSwitch (arr o "switches")
    , pace: field o "pace" >>= decodePace
    , plan: field o "plan" >>= decodePlanUsage
    , planCommand: strOr "node <roundhouse>/tools/statusline-usage.mjs" o "planCommand"
    , planSettings: strOr "settings.json in this profile's Claude folder" o "planSettings"
    , coordFile: strOr "coordinator.md" o "coordFile"
    }

-- | $3.65; under a cent but not nothing: <$0.01
moneyText :: Number -> String
moneyText n
  | n <= 0.0 = "$0"
  | n < 0.01 = "<$0.01"
  | otherwise = "$" <> toStringWith (fixed 2) n

-- | a cost per wake, a tenth of a cent shown: $0.012
moneyFine :: Number -> String
moneyFine n
  | n <= 0.0 = "$0"
  | n < 0.001 = "<$0.001"
  | n < 0.1 = "$" <> toStringWith (fixed 3) n
  | otherwise = moneyText n

-- | 1.2M, 340k, 900
tokensText :: Number -> String
tokensText n
  | abs n >= 1.0e6 = toStringWith (fixed 1) (n / 1.0e6) <> "M"
  | abs n >= 1.0e3 = show (round (n / 1.0e3)) <> "k"
  | otherwise = show (round n)

-- | a share 0..1 as a whole percent; under 1% says "<1%"
pctText :: Number -> String
pctText x = let p = x * 100.0 in if p > 0.0 && p < 1.0 then "<1%" else show (round p) <> "%"
