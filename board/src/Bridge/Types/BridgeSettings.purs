-- | The bridge's own settings (bridge/settings.mjs, to-do #290): GET /v1/bridge/settings, read by the Settings sheet's
-- | Bridge section. Each setting says its value, its words (label, help: the bridge's, so the board and the app say the
-- | same), where the value came from (source, and `from` in his words), whether a flag pins it, whether it applies at
-- | once (live) and whether a saved value still waits for a restart (pending).
module Bridge.Types.BridgeSettings
  ( BridgeSettings
  , Setting
  , decodeBridgeSettings
  , sourceText
  , settingNote
  , restartLine
  , secondsChoices
  , secondsText
  ) where

import Prelude

import Bridge.Types.Phone (Device, Usage, decodeDevices, decodeUsage)
import Data.Argonaut.Core (Json, toBoolean)
import Data.Array (any, elem, mapMaybe, sort, snoc)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (arr, bool, boolOr, field, intOr, ints, obj, str, strOr)

-- | kind "bool" (on), "url" (text: the address in effect, ntfy.sh when none is set; raw: what is saved, "" for none) or
-- | "seconds" (seconds: the value; choices: what the board offers, to-do #517).
type Setting =
  { key :: String
  , label :: String
  , help :: String
  , kind :: String
  , on :: Boolean
  , text :: String
  , raw :: String
  , seconds :: Int
  , choices :: Array Int
  , source :: String
  , from :: String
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
  , devices :: Array Device
  , usage :: Maybe Usage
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
        , help: strOr "" s "help"
        , kind
        , on: fromMaybe false (v >>= toBoolean)
        , text: strOr (strOr "" s "value") s "shown"
        , raw: strOr "" s "value"
        , seconds: intOr 0 s "value"
        , choices: ints s "choices"
        , source: strOr "" s "source"
        , from: strOr (sourceText (strOr "" s "source")) s "from"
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
    , devices: decodeDevices o
    , usage: field o "usage" >>= decodeUsage
    }

-- | Where a value came from, in his words (an older bridge sends no `from`). Shown only in the read-only part.
sourceText :: String -> String
sourceText = case _ of
  "flag" -> "set by a flag when the bridge starts (change it there)"
  "file" -> "saved from the board or the app"
  "env" -> "from the launch agent's setup"
  _ -> "the default"

-- | The small line under a setting, only when there is something to do or know: locked by a flag, or a saved change
-- | waiting for a restart. Otherwise nothing (what it does is its help line; where it comes from is in "The rest").
settingNote :: Setting -> String
settingNote s
  | s.pinned = "Locked: set by a flag when the bridge starts."
  | s.pending = "Restart needed"
  | otherwise = ""

-- | The line beside Restart bridge: empty unless a saved change waits (or it is restarting).
restartLine :: BridgeSettings -> Boolean -> String
restartLine b restarting
  | restarting = "Restarting… the board reconnects by itself."
  | b.restartNeeded && not b.supervised = "Restart needed: restart the bridge on the Mac to use your saved changes."
  | b.restartNeeded = "Restart needed: your saved changes start working after a restart."
  | otherwise = ""

-- | A seconds setting's choices (to-do #517): the bridge's, with the value in effect added when it is not one of them
-- | (set by a flag or the launch agent), in order.
secondsChoices :: Setting -> Array Int
secondsChoices s = if elem s.seconds s.choices then s.choices else sort (snoc s.choices s.seconds)

-- | How a choice reads: 0 is "At once", the rest "10 s".
secondsText :: Int -> String
secondsText 0 = "At once"
secondsText n = show n <> " s"
