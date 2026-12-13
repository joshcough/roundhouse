-- | Phone approvals through a relay (bridge/phonerelay.mjs, docs/phone-approvals.md): GET /v1/status's `phone`, sent only
-- | to the Mac's keyed board and only while the bridge's setting is on. No `phone` field: the board shows nothing about it.
module Bridge.Types.Phone
  ( Phone
  , Pairing
  , decodePhone
  , decodeQr
  , phoneLine
  , qrRuns
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (all, length, mapWithIndex, concat)
import Data.Maybe (Maybe(..))
import Data.String.CodeUnits (toCharArray)
import Data.String as S
import Data.Foldable (foldl)
import Utils.Json (field, num, obj, str, strOr, strs)

type Pairing = { state :: String, expiresAt :: Number, why :: String }

type Phone = { relay :: String, paired :: Maybe { name :: String, code :: String }, pairing :: Maybe Pairing }

decodePhone :: Json -> Maybe Phone
decodePhone j = do
  o <- obj j
  let
    paired = field o "paired" >>= obj >>= \p -> { name: _, code: _ } <$> str p "name" <*> str p "code"
    pairing = field o "pairing" >>= obj >>= \p -> { state: _, expiresAt: _, why: strOr "" p "why" } <$> str p "state" <*> num p "expiresAt"
  pure { relay: strOr "" o "relay", paired, pairing }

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
phoneLine p = case p.paired, p.pairing of
  _, Just { state: "confirm" } -> "A phone answered the pairing code: type the code its screen shows into the Mac's dialog."
  _, Just { state: "failed", why } -> "Pairing failed: " <> why <> "."
  _, Just { state: "cancelled", why } -> "Pairing cancelled: " <> why <> "."
  _, Just { state: "expired" } -> "The pairing code expired. Pair again if you want to."
  Just ph, _ -> "Paired with " <> ph.name <> " (code " <> ph.code <> "). Claude's requests go to it."
  Nothing, Just { state: "waiting" } -> "Scan this code with the Roundhouse app on your phone (it works for 5 minutes)."
  Nothing, _ -> "No phone is paired yet. Pair one to answer Claude's requests from it."
