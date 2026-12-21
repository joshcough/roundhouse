-- | Phone approvals through a relay (bridge/phonerelay.mjs, docs/phone-approvals.md): GET /v1/status's `phone`, sent only
-- | to the Mac's keyed board and only while the bridge's setting is on. No `phone` field: the board shows nothing about it.
module Bridge.Types.Phone
  ( Phone
  , Device
  , decodeDevices
  , Pairing
  , Usage
  , decodePhone
  , decodeUsage
  , meterText
  , meterPct
  , usagePeak
  , gaugeShown
  , usageSource
  , usageWarning
  , pctText
  , decodeQr
  , phoneLine
  , qrRuns
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (all, length, mapWithIndex, concat, mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String.CodeUnits (toCharArray)
import Data.String as S
import Data.Foldable (foldl)
import Data.Int (round)
import Utils.Json (Obj, arr, field, num, obj, str, strOr)

type Pairing = { state :: String, expiresAt :: Number, why :: String }

-- | Today's count against Cloudflare's free daily limit (to-do #359): only on the Roundhouse relay. source "cloudflare":
-- | Cloudflare's own number for the account (bridge/cfusage.mjs, a read-only Analytics token), today = Worker requests and
-- | durableObjects = Durable Object requests (a limit of its own); source "relay": the relay's own count of this Mac's
-- | devices' topics (bridge/phonerelay.mjs usageSummary), lower than Cloudflare's; cloudflareError: why Cloudflare's
-- | was not read. level: "ok", "warn" (80% of either limit) or "error" (95%).
type Usage =
  { today :: Number
  , limit :: Number
  , pct :: Number
  , level :: String
  , source :: String
  , durableObjects :: Maybe Number
  , cloudflareError :: String
  }

-- | One paired iPhone or iPad (to-do #341): its id (the bridge's pairing id; Forget sends it), name, code and when the
-- | bridge last heard from it (ms).
-- | kind "browser": a browser board (to-do #351), which never approves; via "local": paired by direct address.
type Device = { id :: String, name :: String, code :: String, lastSeenAt :: Number, kind :: String, via :: String }

-- | paired: the first device (an older bridge sends only that); devices: every paired one.
type Phone = { relay :: String, paired :: Maybe { name :: String, code :: String }, devices :: Array Device, pairing :: Maybe Pairing, usage :: Maybe Usage }

-- | The `devices` list of /v1/status's phone, or of GET /v1/bridge/settings (the app's board reads it there).
decodeDevices :: Obj -> Array Device
decodeDevices o = mapMaybe one (arr o "devices")
  where
  one dj = do
    d <- obj dj
    { id: _, name: _, code: strOr "" d "code", lastSeenAt: fromMaybe 0.0 (num d "lastSeenAt"), kind: strOr "" d "kind", via: strOr "" d "via" } <$> str d "id" <*> str d "name"

decodePhone :: Json -> Maybe Phone
decodePhone j = do
  o <- obj j
  let
    paired = field o "paired" >>= obj >>= \p -> { name: _, code: _ } <$> str p "name" <*> str p "code"
    pairing = field o "pairing" >>= obj >>= \p -> { state: _, expiresAt: _, why: strOr "" p "why" } <$> str p "state" <*> num p "expiresAt"
    usage = field o "usage" >>= decodeUsage
    listed = decodeDevices o
    -- an older bridge: no list, only its one paired device (no id: Forget sends none, which that bridge takes)
    devices = if length listed > 0 then listed else maybe [] (\p -> [ { id: "", name: p.name, code: p.code, lastSeenAt: 0.0, kind: "", via: "" } ]) paired
  pure { relay: strOr "" o "relay", paired, devices, pairing, usage }

-- | The `usage` of /v1/status's phone, or of GET /v1/bridge/settings (the app's board reads it there).
decodeUsage :: Json -> Maybe Usage
decodeUsage j = do
  u <- obj j
  today <- num u "today"
  limit <- num u "limit"
  pct <- num u "pct"
  pure { today, limit, pct, level: strOr "ok" u "level", source: strOr "relay" u "source", durableObjects: num u "durableObjects", cloudflareError: strOr "" u "cloudflareError" }

-- | POST /v1/phone/pair's answer: the pairing code as text and when it ends. The QR code's rows ("0"/"1", all the same
-- | length) are drawn here from the text (views/qr.mjs); a text too long for a code, or missing, is no answer.
decodeQr :: Json -> Maybe { rows :: Array String, expiresAt :: Number, text :: String }
decodeQr j = do
  o <- obj j
  let text = strOr "" o "text"
  expiresAt <- num o "expiresAt"
  let rows = qrRows text
  let n = length rows
  if text == "" || n < 21 || not (all (\r -> S.length r == n && all (\c -> c == '0' || c == '1') (toCharArray r)) rows) then Nothing
  else pure { rows, expiresAt, text }

foreign import qrRows :: String -> Array String

-- | The dark runs of each row, {x, y, w}, for drawing (one rectangle per run).
qrRuns :: Array String -> Array { x :: Int, y :: Int, w :: Int }
qrRuns rows = concat (mapWithIndex row rows)
  where
  row y r =
    let
      step acc c = case c of
        '1' -> acc { run = acc.run + 1, x = acc.x + 1 }
        _ -> acc { out = flush acc, run = 0, x = acc.x + 1 }
      flush acc = if acc.run > 0 then acc.out <> [ { x: acc.x - acc.run, y, w: acc.run } ] else acc.out
      end = foldl step { out: [], run: 0, x: 0 } (toCharArray r)
    in
      flush end

-- | The one line the board shows for it.
phoneLine :: Phone -> String
phoneLine p = case (if length p.devices > 1 then Nothing else p.paired), p.pairing of
  _, Just { state: "confirm" } -> "A device answered the pairing code: type the code its screen shows into the Mac's dialog."
  _, Just { state: "failed", why } -> "Pairing failed: " <> why <> "."
  _, Just { state: "cancelled", why } -> "Pairing cancelled: " <> why <> "."
  _, Just { state: "expired" } -> "The pairing code expired. Pair again if you want to."
  Just ph, _ -> "Paired with " <> ph.name <> " (code " <> ph.code <> "). Claude's requests go to it."
  Nothing, Just { state: "waiting" } | length p.devices == 0 -> "Scan this code with the Roundhouse app on your iPhone or iPad (it works for 5 minutes)."
  Nothing, Just { state: "waiting" } -> "Scan this code with the Roundhouse app on the new iPhone or iPad (it works for 5 minutes)."
  Nothing, _ | length p.devices > 1 -> show (length p.devices) <> " devices are paired. Claude's requests go to each; the first answer counts."
  Nothing, _ -> "No device is paired yet. Pair one to answer Claude's requests from it."

-- | The meter's words: "24,680 of 100,000 today".
meterText :: Number -> Number -> String
meterText n limit = grouped n <> " of " <> grouped limit <> " today"

-- | How full a bar is, 0 to 100.
meterPct :: Number -> Number -> Number
meterPct n limit = if limit <= 0.0 then 0.0 else max 0.0 (min 100.0 (n / limit * 100.0))

-- | The fuller of the two limits (Worker requests, Durable Object requests), in percent: what the warnings and the
-- | header's gauge go by.
usagePeak :: Usage -> Number
usagePeak u = max (meterPct u.today u.limit) (maybe 0.0 (\d -> meterPct d u.limit) u.durableObjects)

-- | The header's small gauge shows from half the free day on.
gaugeShown :: Usage -> Boolean
gaugeShown u = usagePeak u >= 50.0

-- | The grey line under the meter: whose count it is.
usageSource :: Usage -> String
usageSource u = case u.source of
  "cloudflare" -> "Cloudflare's own count for your account: every Worker request, from 00:00 UTC."
  _ -> "Counted by the relay: this Mac's devices only, so Cloudflare's own count is higher. A read-only Cloudflare Analytics token gives the exact number (docs/phone-approvals.md, \"The relay meter\")."
    <> (if u.cloudflareError == "" then "" else " Cloudflare's count could not be read: " <> u.cloudflareError <> ".")

-- | The words under it at 80% and 95% (Cloudflare resets the count at 00:00 UTC); Nothing below 80%.
usageWarning :: Usage -> Maybe String
usageWarning u = case u.level of
  "error" -> Just ("The relay has used " <> pctText (usagePeak u) <> "% of Cloudflare's free " <> grouped u.limit <> " requests for today. When they run out, the app's board and device approvals stop until 00:00 UTC; prompts stay on the Mac.")
  "warn" -> Just ("The relay has used " <> pctText (usagePeak u) <> "% of Cloudflare's free " <> grouped u.limit <> " requests for today. The count resets at 00:00 UTC.")
  _ -> Nothing

-- | 12.3, 40 (one decimal at most).
pctText :: Number -> String
pctText p =
  let
    tenths = round (p * 10.0)
  in
    show (tenths / 10) <> (if tenths `mod` 10 == 0 then "" else "." <> show (tenths `mod` 10))

grouped :: Number -> String
grouped n = go (show (round n))
  where
  go s
    | S.length s <= 3 = s
    | otherwise = go (S.take (S.length s - 3) s) <> "," <> S.drop (S.length s - 3) s
