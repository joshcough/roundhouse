-- | The bridge's own settings (bridge/settings.mjs, to-do #290): GET /v1/bridge/settings, read by the Settings sheet's
-- | Bridge section. Each setting says its value, its words (label, help: the bridge's, so the board and the app say the
-- | same), where the value came from (source; the board words it, sourceText), whether a flag pins it, whether it applies at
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
  , SettingGroup
  , settingGroups
  ) where

import Prelude

import Bridge.Types.Phone (Device, Usage, decodeDevices, decodeUsage)
import Data.Argonaut.Core (Json, toBoolean)
import Data.Array (any, elem, filter, length, mapMaybe, null, sort, snoc)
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

-- | Where a value came from, in his words, from the shared views/settings.mjs (BridgeSettings.js; thin bridge M13): the
-- | bridge serves `source` only. A `from` an older bridge serves still wins. Shown only in the read-only part.
foreign import sourceText :: String -> String

-- | The small line under a setting, only when there is something to do or know: locked by a flag, a saved change
-- | waiting for a restart, or (before any change, to-do #838) that a change to it will need one. Where it comes from is
-- | in the fold.
settingNote :: Setting -> String
settingNote s
  | s.pinned = "Locked: set by a flag when the bridge starts."
  | s.pending = "Saved. Restart needed."
  | not s.live = "A change here starts working after a restart."
  | otherwise = ""

-- | The line of the Restart card: always a fact (to-do #838), never empty.
restartLine :: BridgeSettings -> Boolean -> String
restartLine b restarting
  | restarting = "Restarting… the board reconnects by itself."
  | b.restartNeeded = let n = length (filter _.pending b.settings) in "Restart needed: " <> (if n > 1 then show n <> " saved changes start" else "a saved change starts") <> " working after a restart."
  | otherwise = "No restart needed."

-- | Advanced's cards (to-do #838): the settings by what they are about, each group in a fixed order; a setting this
-- | board does not know lands in "Other", so a new one is never lost. A group with nothing in it is not drawn.
type SettingGroup = { id :: String, title :: String, settings :: Array Setting }

settingGroups :: Array Setting -> Array SettingGroup
settingGroups all = filter (not <<< null <<< _.settings) (map (boardOnly <<< known) groups <> [ { id: "other", title: "Other", settings: filter (\s -> not (elem s.key (groups >>= _.keys))) all } ])
  where
  groups =
    [ { id: "push", title: "Notifications", keys: [ "pushWorkDone", "finishedInChat" ] }
    , { id: "approve", title: "Approving Claude's requests", keys: [ "phoneRelay", "macConfirm" ] }
    , { id: "away", title: "Away from home", keys: [ "phoneRelayBoard", "phoneRelayUrl" ] }
    , { id: "board", title: "Board and Claude", keys: [ "agentShowAfter", "compactWhenDone" ] }
    ]
  known g = { id: g.id, title: g.title, settings: g.keys >>= \k -> filter (\s -> s.key == k) all }
  -- with only "show an agent after" in it, the group is about the board alone
  boardOnly g = if g.id == "board" && map _.key g.settings == [ "agentShowAfter" ] then g { title = "Board" } else g

-- | A seconds setting's choices (to-do #517): the bridge's, with the value in effect added when it is not one of them
-- | (set by a flag or the launch agent), in order.
secondsChoices :: Setting -> Array Int
secondsChoices s = if elem s.seconds s.choices then s.choices else sort (snoc s.choices s.seconds)

-- | How a choice reads: 0 is "At once", the rest "10 seconds".
secondsText :: Int -> String
secondsText 0 = "At once"
secondsText n = show n <> " seconds"
