-- | The bridge's own settings (bridge/settings.mjs, to-do #290): GET /v1/bridge/settings, read by the Settings sheet's
-- | Bridge section. Each setting says its value, where the value came from (flag, file, env, default), whether a flag
-- | pins it, whether it applies at once (live) and whether a saved value still waits for a restart (pending).
module Bridge.Types.BridgeSettings
  ( BridgeSettings
  , Setting
  , decodeBridgeSettings
  , sourceText
  , settingNote
  , restartLine
  ) where

import Prelude

import Data.Argonaut.Core (Json, toBoolean)
import Data.Array (any, mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (arr, bool, boolOr, field, obj, str, strOr)

-- | kind "bool" (on) or "url" (text: the address in effect, ntfy.sh when none is set; raw: what is saved, "" for none).
type Setting =
  { key :: String
  , label :: String
  , kind :: String
  , on :: Boolean
  , text :: String
  , raw :: String
  , source :: String
  , pinned :: Boolean
  , live :: Boolean
  , pending :: Boolean
  }

type BridgeSettings =
  { settings :: Array Setting
  , readOnly :: Array { label :: String, value :: String }
  , restartNeeded :: Boolean
  , supervised :: Boolean
  , precedence :: String
  }

decodeBridgeSettings :: Json -> Maybe BridgeSettings
decodeBridgeSettings j = do
  o <- obj j
  let
    setting sj = do
      s <- obj sj
      key <- str s "key"
      label <- str s "label"
      kind <- str s "type"
      let v = field s "value"
      pure
        { key
        , label
        , kind
        , on: fromMaybe false (v >>= toBoolean)
        , text: strOr (strOr "" s "value") s "shown"
        , raw: strOr "" s "value"
        , source: strOr "" s "source"
        , pinned: boolOr false s "pinned"
        , live: boolOr false s "live"
        , pending: boolOr false s "pending"
        }
    row rj = do
      r <- obj rj
      { label: _, value: _ } <$> str r "label" <*> str r "value"
    settings = mapMaybe setting (arr o "settings")
  pure
    { settings
    , readOnly: mapMaybe row (arr o "readOnly")
    , restartNeeded: boolOr (any _.pending settings) o "restartNeeded"
    , supervised: fromMaybe false (field o "restart" >>= obj >>= \r -> bool r "supervised")
    , precedence: strOr "" o "precedence"
    }

-- | Where a value came from, in his words.
sourceText :: String -> String
sourceText = case _ of
  "flag" -> "set by a flag on the bridge's command line"
  "file" -> "saved here"
  "env" -> "from the launch agent"
  _ -> "default"

-- | The small line under a setting: where it came from, and when it applies.
settingNote :: Setting -> String
settingNote s = sourceText s.source
  <> (if s.pinned then "; change it on the command line" else "")
  <> (if s.pending then "; waits for a restart" else if s.live then "; a change applies at once" else "; a change applies at the next restart")

-- | The line beside Restart bridge.
restartLine :: BridgeSettings -> Boolean -> String
restartLine b restarting
  | restarting = "Restarting… the board reconnects by itself."
  | not b.supervised = "Not run by its launch agent: restart it on the Mac."
  | b.restartNeeded = "Saved changes wait for a restart."
  | otherwise = "Restarting takes a few seconds."
