-- | GET /v1/watchers (bridge/watchers.mjs, docs/plans/2026-12-15-watchers.md; to-dos #480, #483): the watchers the
-- | bridge runs itself (by "bridge": CI failures, issues and plans; on or off) and the jobs outside it that report each
-- | pass, with how their last pass went. The bridge decides `state` (ok, late: missed two runs, error: the newest pass
-- | failed, running, new: on and not run yet, off); the board draws it. A state this board does not know is drawn as
-- | unknown. With ?settings=1 (Settings > Watchers) the page also carries each watcher's settings and the `gh` line.
module Bridge.Types.Watcher
  ( Watcher
  , WatchersPage
  , CiSettings
  , IssuesSettings
  , GhLine
  , decodeWatcher
  , decodeWatchers
  , decodeWatchersPage
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe(..), maybe)
import Utils.Json (arr, boolOr, field, int, num, obj, str, strOr, strs)

type Watcher =
  { id :: String
  , label :: String
  , at :: Maybe Number -- its last pass ended (the bridge's clock); Nothing: never ran
  , nextAt :: Number -- when the next one is due
  , state :: String -- ok | late | error | running | new | off (served)
  , error :: Maybe String
  , byBridge :: Boolean -- one of the bridge's own watchers (Settings > Watchers turns it on)
  , on :: Boolean
  , everySec :: Number
  }

decodeWatcher :: Json -> Maybe Watcher
decodeWatcher j = do
  o <- obj j
  id <- str o "id"
  nextAt <- num o "nextAt"
  let by = str o "by" == Just "bridge"
  pure
    { id
    , label: strOr id o "label"
    , at: num o "at"
    , nextAt
    , state: strOr "" o "state"
    , error: str o "error"
    , byBridge: by
    , on: boolOr true o "on"
    , everySec: maybe 300.0 identity (num o "everySec")
    }

-- | The page's watchers, as served; an entry that does not decode is left out.
decodeWatchers :: Json -> Array Watcher
decodeWatchers j = maybe [] (\o -> mapMaybe decodeWatcher (arr o "watchers")) (obj j)

type CiSettings =
  { on :: Boolean
  , everySec :: Number
  , owners :: Array String
  , repos :: Array String
  , exclude :: Array String
  , branches :: String -- all | default
  , errorLines :: Boolean
  }

type IssuesSettings =
  { on :: Boolean
  , everySec :: Number
  , github :: Int
  , gitlab :: Int
  , plans :: Int
  , jira :: Boolean
  }

-- | Who `gh` is signed in as and the owners that login can see; or why it cannot be asked.
type GhLine = { login :: Maybe String, owners :: Array String, error :: Maybe String }

-- | GET /v1/watchers?settings=1. editable: the Mac's keyed board (the app's board shows it read-only).
type WatchersPage =
  { watchers :: Array Watcher
  , ci :: Maybe CiSettings
  , issues :: Maybe IssuesSettings
  , gh :: Maybe GhLine
  , editable :: Boolean
  , bad :: Maybe String
  }

decodeWatchersPage :: Json -> Maybe WatchersPage
decodeWatchersPage j = do
  o <- obj j
  let
    settings = field o "settings" >>= obj
    every s = maybe 300.0 identity (num s "everySec")
    ci = settings >>= \s -> field s "ci" >>= obj <#> \c ->
      { on: boolOr false c "on", everySec: every c, owners: strs c "owners", repos: strs c "repos", exclude: strs c "exclude", branches: strOr "all" c "branches", errorLines: boolOr true c "errorLines" }
    issues = settings >>= \s -> field s "issues" >>= obj <#> \c ->
      let
        src = field c "sources" >>= obj
        n k = maybe 0 identity (src >>= \x -> int x k)
      in
        { on: boolOr false c "on", everySec: every c, github: n "github", gitlab: n "gitlab", plans: n "plans", jira: maybe false (\x -> boolOr false x "jira") src }
    gh = field o "gh" >>= obj <#> \g -> { login: str g "login", owners: strs g "owners", error: str g "error" }
  pure { watchers: mapMaybe decodeWatcher (arr o "watchers"), ci, issues, gh, editable: boolOr false o "editable", bad: str o "bad" }
