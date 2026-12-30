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
  , MinutesSettings
  , RelaySettings
  , DiskSettings
  , WorkSettings
  , PlanSettings
  , WorktreesSettings
  , ProcessesSettings
  , ChangesSettings
  , StoriesSettings
  , OwnSettings
  , OwnLast
  , GhLine
  , decodeWatcher
  , decodeWatchers
  , decodeWatchersPage
  , decodeGhLine
  , BridgeHost
  , decodeBridgeHost
  , WatcherCard
  , WatcherPass
  , LiveRun
  , WatcherAction
  , CardTodo
  , CardWork
  , decodeWatcherCard
  ) where

import Prelude

import Bridge.Types.Origins (Origins, decodeOrigins)
import Bridge.Types.CodeHost (CodeHost, decodeCodeHost)
import Data.Argonaut.Core (Json, jsonNull)
import Data.Array (mapMaybe, sortBy)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Foreign.Object as FO
import Utils.Json (arr, boolOr, field, int, ints, num, obj, str, strOr, strs)

-- | Thin bridge M8 (views/watchers.mjs, by FFI): the list in its groups' order (each group once, the served order within
-- | one), a group's heading, and a card's words (what it watches, what its next pass looks at) from its served settings.
foreign import sortWatchers :: Array Watcher -> Array Watcher
foreign import watcherGroupLabel :: String -> String
foreign import watcherAboutOf :: String -> Json -> { about :: String, next :: String }

type Watcher =
  { id :: String
  , label :: String
  , group :: String -- story #298: the Work tab's heading it sits under (the bridge names it); "": an older bridge
  , groupLabel :: String -- its words: views/watchers.mjs (an older bridge served them)
  , at :: Maybe Number -- its last pass ended (the bridge's clock); Nothing: never ran
  , nextAt :: Number -- when the next one is due
  , state :: String -- ok | late | error | limited | running | new | off (served)
  , error :: Maybe String
  , byBridge :: Boolean -- one of the bridge's own watchers (Settings > Watchers turns it on)
  , on :: Boolean
  , everySec :: Number
  , note :: Maybe String -- a row watcher's last word ("not available for <owner>: ...", "40 GB free (20%)")
  , open :: Int -- the rows it has open now (a row watcher)
  , fails :: Int -- failed passes in a row
  , wait :: Maybe String -- limited: "GitHub is limiting us until 11:48" (docs/github-budget.md)
  }

decodeWatcher :: Json -> Maybe Watcher
decodeWatcher j = do
  o <- obj j
  id <- str o "id"
  nextAt <- num o "nextAt"
  let
    by = str o "by" == Just "bridge"
    group = strOr "" o "group"
  pure
    { id
    , label: strOr id o "label"
    , group
    , groupLabel: strOr (watcherGroupLabel group) o "groupLabel"
    , at: num o "at"
    , nextAt
    , state: strOr "" o "state"
    , error: str o "error"
    , byBridge: by
    , on: boolOr true o "on"
    , everySec: maybe 300.0 identity (num o "everySec")
    , note: str o "note"
    , open: maybe 0 identity (int o "open")
    , fails: maybe 0 identity (int o "fails")
    , wait: str o "wait"
    }

-- | The page's watchers in their groups' order; an entry that does not decode is left out.
decodeWatchers :: Json -> Array Watcher
decodeWatchers j = maybe [] (\o -> sortWatchers (mapMaybe decodeWatcher (arr o "watchers"))) (obj j)

-- | To-do #974: the bridge's code host, on GET /v1/watchers (plain and ?settings=1): its id and label, and whether the
-- | Plan lane has anything to show there (the Stories watcher works with it). Nothing: an older bridge.
-- | dismissedFinished (to-do #1039): the ids of Just finished rows he sent away with Dismiss (kept a day); an older bridge: none.
-- | hiddenTabs (to-do #1007): the lanes' slugs he hid on this bridge ("Hide this tab"); an older bridge: none.
type BridgeHost = { id :: String, label :: String, plan :: Boolean, hiddenTabs :: Array String, origins :: Origins, dismissedFinished :: Array String }

decodeBridgeHost :: Json -> Maybe BridgeHost
decodeBridgeHost j = do
  o <- obj j
  h <- field o "host" >>= obj
  id <- str h "id"
  pure { id, label: strOr id h "label", plan: boolOr true h "plan", hiddenTabs: strs h "hiddenTabs", origins: decodeOrigins h, dismissedFinished: strs h "dismissedFinished" }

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

-- | The row watchers (to-do #485). threshold: a percent; watched: the owners the minutes watcher asks about (its own,
-- | else the CI watcher's).
type MinutesSettings = { on :: Boolean, everySec :: Number, threshold :: Number, owners :: Array String, watched :: Array String, pause :: Boolean }

type RelaySettings = { on :: Boolean, everySec :: Number, threshold :: Number }

type DiskSettings = { on :: Boolean, everySec :: Number, minFreePct :: Number, minFreeGB :: Number }

-- | The Work check (story #170): on and how often only.
type ProcessesSettings = { on :: Boolean, everySec :: Number, dryRun :: Boolean } -- story #569

type WorkSettings = { on :: Boolean, everySec :: Number }

-- | Plan usage: claudeOff on a bridge started without Claude, where it is off until the owner switches it on.
type PlanSettings = { on :: Boolean, everySec :: Number, claudeOff :: Boolean }

-- | Worktree cleanup (to-do #501): dryRun decides and reports only; stuckDays before a kept merged worktree is a row;
-- | repos and roots: the folders it looks in beyond the live merger's registry.
type WorktreesSettings = { on :: Boolean, everySec :: Number, dryRun :: Boolean, stuckDays :: Number, minIdleHours :: Number, repos :: Array String, roots :: Array String }

-- | The Changes watcher (to-do #510): the Changes panel's poll, run by the bridge. forge: github | gitlab; review: the
-- | review-requested list on; recentDays: yours merged or closed lately (0 = off); watch: repos whose open changes are all
-- | listed; gitlabHost: a self-managed GitLab ("" = glab's default).
type ChangesSettings = { on :: Boolean, everySec :: Number, forge :: String, review :: Boolean, recentDays :: Number, watch :: Array String, gitlabHost :: String }

-- | The Stories watcher (docs/stories.md): the repos that hold stories, the repo of the order issue ("" = none yet),
-- | and how many days a closed story stays on the Plan lane.
type StoriesSettings = { on :: Boolean, everySec :: Number, repos :: Array String, order :: String, doneDays :: Number }

-- | Story #432: a watcher of your own (Settings > Watchers > Add a watcher): its name, the command it runs (secrets
-- | taken out on the app's board), how often, its time limit in seconds, and its last run (the bridge's words and output).
type OwnSettings = { id :: String, name :: String, command :: String, everySec :: Number, timeoutSec :: Number, on :: Boolean, last :: Maybe OwnLast }

-- | Its last run: when it ended, ok, stopped at its time limit, its error, and the end of what it printed.
type OwnLast = { at :: Number, ok :: Boolean, timedOut :: Boolean, error :: Maybe String, output :: String }

-- | Who `gh` is signed in as and the owners that login can see; or why it cannot be asked.
-- | GitLab (to-do #1069) also says the host it asked (Nothing: glab's own default), how that host was found (from:
-- | setting | default | only), why it failed (why: missing | pick | signin | failed), the hosts to pick from, and
-- | plain hints for a launch agent that lacks what the shell profile gives glab; fix: the commands that fix it (each
-- | one command), said: glab's own first line, detail: where it looked, signedIn: where glab is signed in instead.
type GhLine = { login :: Maybe String, owners :: Array String, error :: Maybe String, host :: Maybe String, from :: Maybe String, why :: Maybe String, hosts :: Array String, hints :: Array String, fix :: Array String, said :: Maybe String, detail :: Maybe String, signedIn :: Array String }

-- | GET /v1/watchers?settings=1. editable: the Mac's keyed board (the app's board shows it read-only).
type WatchersPage =
  { watchers :: Array Watcher
  , ci :: Maybe CiSettings
  , issues :: Maybe IssuesSettings
  , minutes :: Maybe MinutesSettings
  , relay :: Maybe RelaySettings
  , disk :: Maybe DiskSettings
  , worktrees :: Maybe WorktreesSettings
  , changes :: Maybe ChangesSettings
  , stories :: Maybe StoriesSettings
  , processes :: Maybe ProcessesSettings
  , work :: Maybe WorkSettings
  , plan :: Maybe PlanSettings -- Plan usage (Nothing: an older bridge)
  , own :: Array OwnSettings -- story #432: your own watchers, in the order you added them (none: an older bridge)
  , ownSwitch :: Boolean -- story #432: this board may switch your own watchers on and off (the app's board too)
  , gh :: Maybe GhLine -- a GitHub bridge's sign-in line
  , glab :: Maybe GhLine -- a GitLab bridge's (story #175; owners always empty)
  , host :: Maybe { id :: String, label :: String } -- the bridge's code host (Nothing: an older bridge, GitHub)
  , codeHost :: Maybe CodeHost -- story #175: the code host setting (Settings > General)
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
    part k = settings >>= \s -> field s k >>= obj
    numOr d c k = maybe d identity (num c k)
    minutes = part "minutes" <#> \c -> { on: boolOr false c "on", everySec: every c, threshold: numOr 80.0 c "threshold", owners: strs c "owners", watched: strs c "watched", pause: boolOr false c "pause" }
    relay = part "relay" <#> \c -> { on: boolOr false c "on", everySec: every c, threshold: numOr 80.0 c "threshold" }
    disk = part "disk" <#> \c -> { on: boolOr false c "on", everySec: every c, minFreePct: numOr 10.0 c "minFreePct", minFreeGB: numOr 20.0 c "minFreeGB" }
    worktrees = part "worktrees" <#> \c -> { on: boolOr false c "on", everySec: every c, dryRun: boolOr false c "dryRun", stuckDays: numOr 7.0 c "stuckDays", minIdleHours: numOr 2.0 c "minIdleHours", repos: strs c "repos", roots: strs c "roots" }
    changes = part "changes" <#> \c -> { on: boolOr false c "on", everySec: every c, forge: strOr "github" c "forge", review: boolOr true c "review", recentDays: numOr 14.0 c "recentDays", watch: strs c "watch", gitlabHost: strOr "" c "gitlabHost" }
    stories = part "stories" <#> \c -> { on: boolOr false c "on", everySec: every c, repos: strs c "repos", order: strOr "" c "order", doneDays: numOr 14.0 c "doneDays" }
    processes = part "processes" <#> \c -> { on: boolOr false c "on", everySec: every c, dryRun: boolOr false c "dryRun" }
    work = part "work" <#> \c -> { on: boolOr false c "on", everySec: every c }
    plan = part "plan" <#> \c -> { on: boolOr false c "on", everySec: every c, claudeOff: boolOr false c "claudeOff" }
    line k = field o k >>= decodeGhLine
    host = field o "host" >>= obj >>= \h -> str h "id" <#> \id -> { id, label: strOr id h "label" }
    ws = mapMaybe decodeWatcher (arr o "watchers")
    lastOf c = field c "last" >>= obj >>= \l -> num l "at" <#> \at -> { at, ok: boolOr false l "ok", timedOut: boolOr false l "timedOut", error: str l "error", output: strOr "" l "output" }
    ownOf w = part w.id >>= \c -> if boolOr false c "own" then Just { id: w.id, name: strOr w.label c "name", command: strOr "" c "command", everySec: every c, timeoutSec: numOr 60.0 c "timeoutSec", on: boolOr false c "on", last: lastOf c } else Nothing
  pure { watchers: sortWatchers ws, ci, issues, minutes, relay, disk, worktrees, processes, changes, stories, work, plan, own: mapMaybe ownOf ws, ownSwitch: boolOr false o "ownSwitch" || boolOr false o "editable", gh: line "gh", glab: line "glab", host, codeHost: field o "codeHost" >>= decodeCodeHost, editable: boolOr false o "editable", bad: str o "bad" }

-- | A sign-in line (`gh` or `glab`): on the Watchers page, and in Save and check's answer (to-do #1000).
decodeGhLine :: Json -> Maybe GhLine
decodeGhLine j = obj j <#> \g -> { login: str g "login", owners: strs g "owners", error: str g "error", host: str g "host", from: str g "from", why: str g "why", hosts: strs g "hosts", hints: strs g "hints", fix: strs g "fix", said: str g "said", detail: str g "detail", signedIn: strs g "signedIn" }

-- | GET /v1/watchers/<id> (to-do #710): one watcher's card. about: what it watches (one line); next: what its next pass
-- | looks at (both made here from the served settings, views/watchers.mjs; an older bridge served them); passes: its last ones, newest first; open: the to-dos it holds open now (the CI watcher's red runs, a row
-- | watcher's rows, its failing row); todos: every to-do those name, as it is now; editable: Run now (the Mac's board).
type WatcherCard =
  { watcher :: Watcher
  , about :: String
  , next :: String
  , passes :: Array WatcherPass
  , open :: Array Int
  , todos :: Array CardTodo
  , editable :: Boolean
  , limitSec :: Maybe Number -- story #197: a pass is stopped past this many seconds (Nothing: an older bridge)
  , live :: Maybe LiveRun -- story #197: the pass running now (Nothing: none, or an older bridge)
  }

-- | Story #197: the pass running now, as the bridge served it: how long it had run when read, its time limit, and its
-- | output so far (stdout and stderr as they came, secrets removed by the bridge); cut: earlier lines were left out.
type LiveRun = { startedAt :: Number, elapsedMs :: Number, limitSec :: Number, output :: String, cut :: Boolean }

-- | One pass: when it ended (and started), ok, its own words (checked, found), what came of it, its error.
type WatcherPass =
  { at :: Number
  , startedAt :: Maybe Number
  , ok :: Boolean
  , checked :: Maybe String
  , found :: Maybe String
  , actions :: Array WatcherAction
  , more :: Int -- actions left out (past the bridge's cap)
  , error :: Maybe String
  , interrupted :: Boolean -- lost to a bridge restart
  , output :: Maybe String -- story #197: what it printed (the newest few passes keep it; secrets removed by the bridge)
  , cut :: Boolean -- its output's earlier lines were left out
  , timedOut :: Boolean -- stopped at its time limit
  }

-- | What a pass did: did (filed, updated, ticked, reopened, merged, removed, ...), its words, its to-do and its link.
type WatcherAction = { did :: String, text :: String, todo :: Maybe Int, url :: Maybe String }

-- | A worker on a to-do: its label and its state (running, done, failed, ...); st: why its link stopped.
type CardWork = { agent :: String, label :: String, state :: Maybe String, st :: Maybe String }

type CardTodo = { id :: Int, title :: String, done :: Boolean, kind :: String, url :: Maybe String, work :: Maybe CardWork }

decodeWatcherCard :: Json -> Maybe WatcherCard
decodeWatcherCard j = do
  o <- obj j
  watcher <- field o "watcher" >>= decodeWatcher
  let
    action a = do
      x <- obj a
      did <- str x "did"
      text <- str x "text"
      pure { did, text, todo: int x "todo", url: str x "url" }
    pass p = do
      x <- obj p
      at <- num x "at"
      pure
        { at
        , startedAt: num x "startedAt"
        , ok: boolOr false x "ok"
        , checked: str x "checked"
        , found: str x "found"
        , actions: mapMaybe action (arr x "actions")
        , more: maybe 0 identity (int x "more")
        , error: str x "error"
        , interrupted: boolOr false x "interrupted"
        , output: str x "output"
        , cut: boolOr false x "cut"
        , timedOut: boolOr false x "timedOut"
        }
    work w = do
      x <- obj w
      agent <- str x "agent"
      pure { agent, label: strOr agent x "label", state: str x "state", st: str x "st" }
    todo t = do
      x <- obj t
      id <- int x "id"
      pure { id, title: strOr ("#" <> show id) x "title", done: boolOr false x "done", kind: strOr "" x "kind", url: str x "url", work: field x "work" >>= work }
    todos = sortBy (\a b -> compare a.id b.id) (mapMaybe todo (maybe [] FO.values (field o "todos" >>= obj)))
    live = field o "live" >>= obj >>= \x -> do
      startedAt <- num x "startedAt"
      pure { startedAt, elapsedMs: maybe 0.0 identity (num x "elapsedMs"), limitSec: maybe 600.0 identity (num x "limitSec"), output: strOr "" x "output", cut: boolOr false x "cut" }
  let words = watcherAboutOf watcher.id (fromMaybe jsonNull (field o "settings"))
  pure { watcher, about: strOr words.about o "about", next: strOr words.next o "next", passes: mapMaybe pass (arr o "passes"), open: ints o "open", todos, editable: boolOr false o "editable", limitSec: num o "limitSec", live }
