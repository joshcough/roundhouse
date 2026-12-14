-- | GET /v1/watchers (bridge/watchers.mjs, docs/plans/2026-12-15-watchers.md; to-do #480): the jobs that run on a
-- | schedule outside the bridge and how their last pass went. The bridge decides `state` (ok, late: missed two runs,
-- | error: the newest pass failed); the board draws it. A state this board does not know is drawn as unknown.
module Bridge.Types.Watcher
  ( Watcher
  , decodeWatcher
  , decodeWatchers
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe, maybe)
import Utils.Json (arr, num, obj, str, strOr)

type Watcher =
  { id :: String
  , label :: String
  , at :: Number -- its last pass ended (the bridge's clock)
  , nextAt :: Number -- when the next one is due
  , state :: String -- ok | late | error (served)
  , error :: Maybe String
  }

decodeWatcher :: Json -> Maybe Watcher
decodeWatcher j = do
  o <- obj j
  id <- str o "id"
  at <- num o "at"
  nextAt <- num o "nextAt"
  pure { id, label: strOr id o "label", at, nextAt, state: strOr "" o "state", error: str o "error" }

-- | The page's watchers, newest first as served; an entry that does not decode is left out.
decodeWatchers :: Json -> Array Watcher
decodeWatchers j = maybe [] (\o -> mapMaybe decodeWatcher (arr o "watchers")) (obj j)
