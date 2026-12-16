-- | The code host (story #175, bridge/codehost.mjs), the `codeHost` part of GET /v1/watchers?settings=1 (and GET
-- | /v1/code-host's answer, as POST /v1/code-host's): the bridge's code host, GitHub or GitLab, and the choices.
-- | from: file (chosen here), guess (the Changes watcher was already on GitLab), default (nothing chosen yet).
-- | editable: the Mac's keyed board (the app's board shows it read-only). After a change the answer also names the
-- | watchers the change turned on (turnedOn). stopped: what was set up and does not run on this host, in words.
module Bridge.Types.CodeHost
  ( CodeHost
  , HostChoice
  , decodeCodeHost
  , turnedOnOf
  , restoredOf
  , Preview
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe, maybe)
import Foreign.Object as FO
import Data.Argonaut.Core (toBoolean)
import Data.Tuple (Tuple(..))
import Utils.Json (arr, boolOr, field, obj, str, strOr, strs)

type HostChoice = { id :: String, label :: String }

-- | preview: for each other host, what a change to it would hide (watcher names) and turn on (watcher ids).
-- | shows: watcher names it brings back; restores: watcher ids put back as they were, each with its on.
type Preview = { id :: String, hides :: Array String, turnsOn :: Array String, shows :: Array String, restores :: Array { id :: String, on :: Boolean } }

type CodeHost = { preview :: Array Preview,  host :: String, label :: String, from :: String, hosts :: Array HostChoice, editable :: Boolean, bad :: Maybe String, stopped :: Array String, watchersBad :: Maybe String }

decodeCodeHost :: Json -> Maybe CodeHost
decodeCodeHost j = do
  o <- obj j
  host <- str o "host"
  let
    choice c = do
      x <- obj c
      id <- str x "id"
      pure { id, label: strOr id x "label" }
    preview = maybe [] (\p -> mapMaybe (\h -> FO.lookup h.id p >>= obj <#> \x -> { id: h.id, hides: strs x "hides", turnsOn: strs x "turnsOn", shows: strs x "shows", restores: maybe [] (\r -> mapMaybe (\(Tuple k v) -> toBoolean v <#> \b -> { id: k, on: b }) (FO.toUnfoldable r)) (field x "restores" >>= obj) }) (mapMaybe choice (arr o "hosts"))) (field o "preview" >>= obj)
  pure { preview, host, label: strOr host o "label", from: strOr "" o "from", hosts: mapMaybe choice (arr o "hosts"), editable: boolOr false o "editable", bad: str o "bad", stopped: strs o "stopped", watchersBad: str o "watchersBad" }

-- | The watcher ids a change turned on (POST /v1/code-host's answer).
turnedOnOf :: Json -> Array String
turnedOnOf j = maybe [] (\o -> strs o "turnedOn") (obj j)

-- | The watcher ids a change put back as they were (back to a host this bridge left).
restoredOf :: Json -> Array String
restoredOf j = maybe [] (\o -> strs o "restored") (obj j)
