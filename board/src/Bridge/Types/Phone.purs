-- | Phone approvals through a relay (bridge/phonerelay.mjs, docs/phone-approvals.md): GET /v1/status's `phone`, sent only
-- | to the Mac's keyed board and only while the bridge's setting is on. No `phone` field: the board shows nothing about it.
module Bridge.Types.Phone
  ( Phone
  , Device
  , decodeDevices
  , Pairing
  , Usage
  , decodePhone
  , usageLine
  , usageWarning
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
import Utils.Json (Obj, arr, field, num, obj, str, strOr, strs)

type Pairing = { state :: String, expiresAt :: Number, why :: String }

-- | The relay's count for today (bridge/phonerelay.mjs usageSummary): only on the Roundhouse relay. level: "ok", "warn"
-- | (80% of the free daily limit) or "error" (95%).
type Usage = { today :: Number, limit :: Number, pct :: Number, level :: String }

-- | One paired iPhone or iPad (to-do #341): its id (the bridge's pairing id; Forget sends it), name, code and when the
-- | bridge last heard from it (ms).
type Device = { id :: String, name :: String, code :: String, lastSeenAt :: Number }

-- | paired: the first device (an older bridge sends only that); devices: every paired one.
type Phone = { relay :: String, paired :: Maybe { name :: String, code :: String }, devices :: Array Device, pairing :: Maybe Pairing, usage :: Maybe Usage }

-- | The `devices` list of /v1/status's phone, or of GET /v1/bridge/settings (the app's board reads it there).
decodeDevices :: Obj -> Array Device
decodeDevices o = mapMaybe one (arr o "devices")
  where
  one dj = do
    d <- obj dj
    { id: _, name: _, code: strOr "" d "code", lastSeenAt: fromMaybe 0.0 (num d "lastSeenAt") } <$> str d "id" <*> str d "name"

decodePhone :: Json -> Maybe Phone
decodePhone j = do
  o <- obj j
  let
    paired = field o "paired" >>= obj >>= \p -> { name: _, code: _ } <$> str p "name" <*> str p "code"
    pairing = field o "pairing" >>= obj >>= \p -> { state: _, expiresAt: _, why: strOr "" p "why" } <$> str p "state" <*> num p "expiresAt"
    usage = field o "usage" >>= obj >>= \u -> { today: _, limit: _, pct: _, level: strOr "ok" u "level" } <$> num u "today" <*> num u "limit" <*> num u "pct"
    listed = decodeDevices o
    -- an older bridge: no list, only its one paired device (no id: Forget sends none, which that bridge takes)
    devices = if length listed > 0 then listed else maybe [] (\p -> [ { id: "", name: p.name, code: p.code, lastSeenAt: 0.0 } ]) paired
  pure { relay: strOr "" o "relay", paired, devices, pairing, usage }

-- | POST /v1/phone/pair's answer: the QR code's rows ("0"/"1", all the same length), and when the code ends.
decodeQr :: Json -> Maybe { rows :: Array String, expiresAt :: Number }
decodeQr j = do
  o <- obj j
  let rows = strs o "rows"
  expiresAt <- num o "expiresAt"
  let n = length rows
  if n < 21 || not (all (\r -> S.length r == n && all (\c -> c == '0' || c == '1') (toCharArray r)) rows) then Nothing
  else pure { rows, expiresAt }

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

-- | "Relay today: 12,345 requests (12.3% of the free daily limit)".
usageLine :: Usage -> String
usageLine u = "Relay today: " <> grouped u.today <> " requests (" <> pctText u.pct <> "% of the free daily limit)"

-- | The words under it at 80% and 95% (Cloudflare resets the count at 00:00 UTC); Nothing below 80%.
usageWarning :: Usage -> Maybe String
usageWarning u = case u.level of
  "error" -> Just ("The relay has used " <> pctText u.pct <> "% of Cloudflare's free " <> grouped u.limit <> " requests for today. When they run out, the app's board and device approvals stop until 00:00 UTC; prompts stay on the Mac.")
  "warn" -> Just ("The relay has used " <> pctText u.pct <> "% of Cloudflare's free " <> grouped u.limit <> " requests for today. The count resets at 00:00 UTC.")
  _ -> Nothing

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
