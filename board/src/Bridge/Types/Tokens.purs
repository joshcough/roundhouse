-- | GET /v1/tokens (story #194, bridge/tokens.mjs, bridge/token-switches.mjs): where this bridge's profile's tokens went
-- | over the last 7 days, by part and item, what Roundhouse adds (overhead) apart from the work done anyway
-- | (baseline), the method, and the token switches. `report` is Nothing until the first count has run (or when no
-- | transcripts are known for this profile: `profile.from` "none").
module Bridge.Types.Tokens
  ( Cost
  , TokenItem
  , TokenPart
  , TokenReport
  , TokenSwitch
  , TokensPage
  , decodeTokensPage
  , moneyFine
  , moneyText
  , tokensText
  , pctText
  ) where

import Prelude

import Data.Array (mapMaybe)
import Data.Argonaut.Core (Json)
import Data.Int (round)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Number (abs)
import Data.Number.Format (fixed, toStringWith)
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

type TokenReport =
  { days :: Int
  , daysUsed :: Int
  , at :: Number
  , total :: { week :: Cost, perDay :: Cost }
  , overhead :: { week :: Cost, perDay :: Cost, costShare :: Number }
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

type TokensPage = { report :: Maybe TokenReport, scanning :: Boolean, from :: String, dir :: String, switches :: Array TokenSwitch }

cost :: Obj -> String -> Cost
cost o k = case field o k >>= obj of
  Just c -> { tokens: fromMaybe 0.0 (num c "tokens"), usd: fromMaybe 0.0 (num c "usd") }
  Nothing -> { tokens: 0.0, usd: 0.0 }

decodeItem :: Json -> Maybe TokenItem
decodeItem j = do
  o <- obj j
  id <- str o "id"
  pure { id, label: strOr id o "label", overhead: boolOr false o "overhead", switch: str o "switch", week: cost o "week", perDay: cost o "perDay", costShare: fromMaybe 0.0 (num o "costShare"), wakes: num o "wakes", perWake: field o "perWake" >>= obj <#> \c -> { tokens: fromMaybe 0.0 (num c "tokens"), usd: fromMaybe 0.0 (num c "usd") } }

decodePart :: Json -> Maybe TokenPart
decodePart j = do
  o <- obj j
  id <- str o "id"
  pure { id, label: strOr id o "label", help: strOr "" o "help", week: cost o "week", perDay: cost o "perDay", costShare: fromMaybe 0.0 (num o "costShare"), overhead: cost o "overhead", items: mapMaybe decodeItem (arr o "items"), fable: field o "fable" >>= obj >>= \f -> field f "week" >>= obj >>= \w -> num w "usd" }

decodeReport :: Json -> Maybe TokenReport
decodeReport j = do
  o <- obj j
  t <- field o "total" >>= obj
  ov <- field o "overhead" >>= obj
  bl <- field o "baseline" >>= obj
  m <- field o "method" >>= obj
  pure
    { days: round (fromMaybe 7.0 (num o "days"))
    , daysUsed: round (fromMaybe 0.0 (num o "daysUsed"))
    , at: fromMaybe 0.0 (num o "at")
    , total: { week: cost t "week", perDay: cost t "perDay" }
    , overhead: { week: cost ov "week", perDay: cost ov "perDay", costShare: fromMaybe 0.0 (num ov "costShare") }
    , baseline: { week: cost bl "week", perDay: cost bl "perDay", costShare: fromMaybe 0.0 (num bl "costShare") }
    , parts: mapMaybe decodePart (arr o "parts")
    , measured: strs m "measured"
    , estimated: strs m "estimated"
    }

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
