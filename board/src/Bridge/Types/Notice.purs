-- | Notices (to-do #309): GET /v1/status's `notices` (bridge/served.mjs noticesOf), plus the board's own (a newer board to
-- | reload, a refused Settings request) in the same shape. The header draws them as one line that opens to the list
-- | (Component.Notices), instead of a bar each.
module Bridge.Types.Notice
  ( Notice
  , NoticeAction
  , decodeNotice
  , decodeNotices
  , levelOf
  , sortNotices
  , noticeLine
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (elem, length, mapMaybe, sortBy, uncons)
import Data.Maybe (Maybe(..))
import Utils.Json (Obj, arr, field, num, obj, str, strOr)

-- | kind "settings" opens Settings; "approve" asks for this device's approval (to-do #3653); the board's own: "reload" (Reload, keeping what he typed) and "hide".
type NoticeAction = { kind :: String, label :: String }

-- | level: "info", "warning" or "error" (levelOf: one the board does not know is info). since: epoch ms, 0 when unknown.
type Notice = { id :: String, level :: String, text :: String, since :: Number, action :: Maybe NoticeAction }

-- | A notice needs an id and words; an action with a kind the board does not know is dropped (no button), never the notice.
decodeNotice :: Json -> Maybe Notice
decodeNotice j = do
  o <- obj j
  id <- str o "id"
  text <- str o "text"
  if id == "" || text == "" then Nothing
  else pure { id, level: levelOf (strOr "info" o "level"), text, since: maybe0 (num o "since"), action: field o "action" >>= obj >>= action }
  where
  maybe0 = case _ of
    Just n -> n
    Nothing -> 0.0
  action :: Obj -> Maybe NoticeAction
  action a = do
    kind <- str a "kind"
    label <- str a "label"
    if elem kind [ "settings", "approve" ] && label /= "" then pure { kind, label } else Nothing

decodeNotices :: Obj -> Array Notice
decodeNotices o = mapMaybe decodeNotice (arr o "notices")

levelOf :: String -> String
levelOf = case _ of
  "error" -> "error"
  "warning" -> "warning"
  _ -> "info"

rank :: String -> Int
rank = case _ of
  "error" -> 0
  "warning" -> 1
  _ -> 2

-- | Errors first, then warnings, then info; the same level keeps its order.
sortNotices :: Array Notice -> Array Notice
sortNotices = sortBy (\a b -> compare (rank a.level) (rank b.level))

-- | The header's one line: the first notice and how many more; Nothing when there are none.
noticeLine :: Array Notice -> Maybe { first :: Notice, more :: Int }
noticeLine ns = case uncons (sortNotices ns) of
  Just { head } -> Just { first: head, more: length ns - 1 }
  Nothing -> Nothing
