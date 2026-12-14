-- | The Work view's Watchers line (to-do #480, docs/plans/2026-12-15-watchers.md): GET /v1/watchers decodes; each job
-- | shows its label, last run and next due; a late one (missed two runs) and a failing one say so in their own tone; a
-- | state from a newer bridge is drawn as unknown; no watchers, no line.
module Test.WatchersSpec where

import Prelude

import Bridge.Types.Watcher (Watcher, WatchersPage, decodeWatchers, decodeWatchersPage)
import Component.AgentsPanel (Props, watcherRows)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (noRefs)
import Data.Map as Map
import Component.WatchersHelpers (everyText, watcherBit, watcherStatus, watchersDue, watchersFoldTone)
import Component.WatchersSettings (ownerChoices, watchersBody)
import Data.Array (elem, find, length)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)
import Data.Traversable (traverse)

now :: Number
now = 1800000000000.0

minute :: Number
minute = 60000.0

-- | As bridge/watchers.mjs watchersView serves it (newest beat first).
page :: Array Watcher
page = fromMaybe [] $ decodeWatchers <$> parse
  """{"watchers": [
    {"id": "live-merge", "label": "Live merger", "at": 1799999880000, "everySec": 120, "nextAt": 1800000000000, "state": "error", "error": "roundhouse: gh pr view: HTTP 502", "okAt": 1799999640000},
    {"id": "ci-watch", "label": "CI failures", "at": 1799999820000, "everySec": 300, "nextAt": 1800000120000, "state": "ok"},
    {"id": "todo-sources", "label": "To-do sources", "at": 1799997600000, "everySec": 300, "nextAt": 1799997900000, "state": "late"},
    {"id": "next", "label": "From a newer bridge", "at": 1799999940000, "everySec": 60, "nextAt": 1800000000000, "state": "paused"},
    {"label": "no id: left out", "at": 1, "nextAt": 2}
  ]}"""

spec :: Spec Unit
spec = describe "the Watchers line (to-do #480)" do
  it "decodes the served page; an entry without an id is left out" do
    map _.id page `shouldEqual` [ "live-merge", "ci-watch", "todo-sources", "next" ]
    map _.state page `shouldEqual` [ "error", "ok", "late", "paused" ]
  it "an ok watcher: label, last run, next due" do
    map (watcherBit now) (find' "ci-watch") `shouldEqual` Just { tone: "ok", text: "CI failures · ran 3m ago · next in 2m", title: "CI failures: ok. Last run 3m ago; next in 2m." }
  it "a late watcher (missed two runs) says late and when it was due" do
    map (watcherBit now) (find' "todo-sources") `shouldEqual` Just { tone: "late", text: "To-do sources · late: ran 40m ago", title: "To-do sources: late (missed two runs). Last run 40m ago; it was due 35m ago." }
  it "a failing watcher shows its error" do
    map (watcherBit now) (find' "live-merge") `shouldEqual` Just { tone: "error", text: "Live merger · failing: roundhouse: gh pr view: HTTP 502", title: "Live merger: the last run failed (2m ago): roundhouse: gh pr view: HTTP 502" }
  it "a state this board does not know is unknown, never ok" do
    map (\w -> (watcherBit now w).tone) (find' "next") `shouldEqual` Just "unknown"
  it "the Watchers group: one row each, in the Work rows' style, label as title, its status beside; none: no group" do
    let f = htmlFacts (HH.div_ (watcherRows now page))
    elem "testid=ai.agents.group.watchers" f `shouldEqual` true
    elem "text=Watchers" f `shouldEqual` true
    elem "testid=ai.agents.watcher.todo-sources" f `shouldEqual` true
    elem "text=To-do sources" f `shouldEqual` true
    elem "text=late: ran 40m ago" f `shouldEqual` true
    elem "text=failing: roundhouse: gh pr view: HTTP 502" f `shouldEqual` true
    elem "text=Watcher" f `shouldEqual` true
    htmlFacts (HH.div_ (watcherRows now [])) `shouldEqual` []
    elem "testid=ai.agents.watchers.hide" f `shouldEqual` false
  it "a watcher's status is its words without its label" do
    map (watcherStatus now) (find' "ci-watch") `shouldEqual` Just "ran 3m ago · next in 2m"
  it "the pill's dot: red when one is failing, amber when one is late and none fails; none when all are fine; an off one never counts" do
    watchersFoldTone page `shouldEqual` Just "error"
    let late = map (\w -> if w.id == "live-merge" then w { state = "ok" } else w) page
    watchersFoldTone late `shouldEqual` Just "late"
    let fine = map (\w -> w { state = if w.id == "todo-sources" then "off" else if w.id == "live-merge" then "error" else "ok" }) page
    watchersFoldTone (map (\w -> if w.state == "error" then w { state = "running" } else w) fine) `shouldEqual` Nothing
    watchersFoldTone (map (\w -> if w.id == "live-merge" then w { state = "off" } else w { state = "ok" }) page) `shouldEqual` Nothing
  it "the Work bar (msg #681): a Watchers pill after Services, its count the watchers that are on, a red dot when one fails" do
    let f = htmlFacts (AgentsPanel.render page (props []))
    for' [ "testid=ai.agents.kind.agent", "testid=ai.agents.kind.job", "testid=ai.agents.kind.service", "testid=ai.agents.kind.watcher", "text=Watchers ", "text=4", "testid=ai.agents.watchers.dot.error", "testid=ai.agents.group.watchers", "testid=ai.agents.watcher.live-merge" ] \x -> elem x f `shouldEqual` true
    elem "testid=ai.agents.watchers.hide" f `shouldEqual` false
    elem "testid=ai.agents.empty" f `shouldEqual` false
    let o = htmlFacts (AgentsPanel.render own (props []))
    elem "text=2" o `shouldEqual` true -- the off one is not counted
    elem "testid=ai.agents.watchers.dot.error" o `shouldEqual` false
  it "the Watchers pill off: no Watchers rows, the pill (and its dot) still there; Finished never lists them" do
    let f = htmlFacts (AgentsPanel.render page (props [ "watcher" ]))
    for' [ "testid=ai.agents.kind.watcher", "testid=ai.agents.watchers.dot.error", "testid=ai.agents.empty" ] \x -> elem x f `shouldEqual` true
    elem "testid=ai.agents.group.watchers" f `shouldEqual` false
    elem "testid=ai.agents.watcher.live-merge" f `shouldEqual` false
    let g = htmlFacts (AgentsPanel.render page ((props []) { tab = "finished" }))
    elem "testid=ai.agents.group.watchers" g `shouldEqual` false
  it "the search box filters watchers by label too" do
    let f = htmlFacts (AgentsPanel.render page ((props []) { filter = "ci fail" }))
    elem "testid=ai.agents.watcher.ci-watch" f `shouldEqual` true
    elem "testid=ai.agents.watcher.live-merge" f `shouldEqual` false
  it "asked at once, then once a minute" do
    watchersDue Nothing now `shouldEqual` true
    watchersDue (Just (now - 30000.0)) now `shouldEqual` false
    watchersDue (Just (now - minute)) now `shouldEqual` true
  it "the bridge's own watchers: running, new (on, never ran), off; an off one is left out of the line" do
    map (\w -> (watcherBit now w).text) own `shouldEqual` [ "CI failures · running now", "Issues and plans · first run in under 1m", "Old one · off" ]
    let f = htmlFacts (HH.div_ (watcherRows now own))
    elem "testid=ai.agents.watcher.ci" f `shouldEqual` true
    elem "testid=ai.agents.watcher.old" f `shouldEqual` false
    map _.at own `shouldEqual` [ Just 1799999000000.0, Nothing, Nothing ]
    map _.byBridge own `shouldEqual` [ true, true, false ]
  it "intervals read as minutes or hours" do
    map everyText [ 120.0, 300.0, 3600.0, 7200.0, 5400.0 ] `shouldEqual` [ "2 min", "5 min", "1 hour", "2 hours", "90 min" ]
  where
  find' id = find (\w -> w.id == id) page
  for' xs f = void (traverse f xs)

props :: Array String -> Props
props off =
  { refs: noRefs, agents: [], work: { kindsOff: off, hidden: [], reveal: false }, tab: "now", finished: Nothing, olderMore: false, now, tz: 0.0, filter: ""
  , cursor: Nothing, flash: Nothing, loaded: true, open: [], images: Map.empty, zoomed: [], changes: [], todos: [], wrongAsk: Nothing, wrongSending: [], wrongNote: Nothing
  }

own :: Array Watcher
own = fromMaybe [] $ decodeWatchers <$> parse
  """{"watchers": [
    {"id": "ci", "label": "CI failures", "at": 1799999000000, "everySec": 300, "nextAt": 1800000300000, "state": "running", "by": "bridge", "on": true},
    {"id": "issues", "label": "Issues and plans", "everySec": 300, "nextAt": 1800000030000, "state": "new", "by": "bridge", "on": true},
    {"id": "old", "label": "Old one", "everySec": 300, "nextAt": 1800000030000, "state": "off", "on": false}
  ]}"""

-- | GET /v1/watchers?settings=1 as the bridge serves it to the Mac's board.
settingsPage :: Boolean -> Maybe WatchersPage
settingsPage editable = parse body >>= decodeWatchersPage
  where
  body =
    """{"watchers": [
      {"id": "ci", "label": "CI failures", "at": 1799999000000, "everySec": 300, "nextAt": 1800000300000, "state": "error", "error": "gh: HTTP 401", "by": "bridge", "on": true},
      {"id": "issues", "label": "Issues and plans", "everySec": 300, "nextAt": 1800000030000, "state": "off", "by": "bridge", "on": false}],
    "settings": {"ci": {"on": true, "everySec": 300, "owners": ["me", "old-org"], "repos": [], "exclude": ["me/skip"], "branches": "default", "errorLines": false},
                 "issues": {"on": false, "everySec": 900, "sources": {"github": 2, "gitlab": 0, "plans": 1, "jira": true}}},
    "gh": {"login": "me", "owners": ["me", "team"]}, "editable": """ <> (if editable then "true" else "false") <> "}"

rowPage :: Maybe WatchersPage
rowPage = parse body >>= decodeWatchersPage
  where
  body =
    """{"watchers": [
      {"id": "minutes", "label": "Actions minutes", "at": 1799999000000, "everySec": 3600, "nextAt": 1800002600000, "state": "ok", "by": "bridge", "on": true, "note": "not available for me: gh needs the user scope (gh auth refresh -s user)"},
      {"id": "relay", "label": "Relay usage", "everySec": 900, "nextAt": 1800000030000, "state": "off", "by": "bridge", "on": false, "note": "stale"},
      {"id": "disk", "label": "Disk space", "at": 1799999000000, "everySec": 900, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true, "note": "40 GB free (20%)", "open": 0},
      {"id": "worktrees", "label": "Worktree cleanup", "at": 1799999000000, "everySec": 3600, "nextAt": 1800002600000, "state": "ok", "by": "bridge", "on": true, "note": "dry run: would remove 2 (a, b); skipped 3; 2 repos", "open": 0}],
    "settings": {"minutes": {"on": true, "everySec": 3600, "threshold": 90, "owners": [], "watched": ["me"]},
                 "relay": {"on": false, "everySec": 900, "threshold": 80},
                 "disk": {"on": true, "everySec": 900, "minFreePct": 10, "minFreeGB": 30},
                 "worktrees": {"on": true, "everySec": 3600, "dryRun": true, "stuckDays": 14, "minIdleHours": 2, "repos": [], "roots": ["~/dev"]}},
    "gh": {"login": "me", "owners": ["me", "team"]}, "editable": true}"""

settingsSpec :: Spec Unit
settingsSpec = describe "Settings > Watchers (to-do #483)" do
  it "decodes the settings page: each watcher's settings and the gh line" do
    let p = settingsPage true
    map (\x -> map _.owners x.ci) p `shouldEqual` Just (Just [ "me", "old-org" ])
    map (\x -> map _.branches x.ci) p `shouldEqual` Just (Just "default")
    map (\x -> map _.everySec x.issues) p `shouldEqual` Just (Just 900.0)
    map (\x -> map _.github x.issues) p `shouldEqual` Just (Just 2)
    map (\x -> x.gh >>= _.login) p `shouldEqual` Just (Just "me")
    map (\x -> length x.watchers) p `shouldEqual` Just 2
  it "owners: the ones gh sees first, then a saved one it no longer lists" do
    ownerChoices (settingsPage true >>= _.ci) [ "me", "team" ] `shouldEqual` [ "me", "team", "old-org" ]
  it "on the Mac's board: switches, the gh line, owners as tick boxes, Run now, the failing pass's error" do
    let f = facts (settingsPage true)
    for' [ "testid=board.watcherToggle.ci", "testid=board.watcherToggle.issues", "testid=board.watcherRun.ci", "testid=board.watcherOwner.me", "testid=board.watcherOwner.team", "testid=board.watcherOwner.old-org", "testid=board.watcherBranches", "testid=board.watcherErrorLines", "text=Signed in to GitHub as me (gh).", "text=CI failures · failing: gh: HTTP 401", "text=Left out: me/skip" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.watchersReadOnly" f `shouldEqual` false
  it "on the app's board: read-only (no Run now), and says where to change it" do
    let f = facts (settingsPage false)
    elem "testid=board.watchersReadOnly" f `shouldEqual` true
    elem "testid=board.watcherRun.ci" f `shouldEqual` false
  it "the row watchers (to-do #485): minutes, relay and disk, each with its threshold and its last note" do
    let p = rowPage
    map (\x -> map _.threshold x.minutes) p `shouldEqual` Just (Just 90.0)
    map (\x -> map _.watched x.minutes) p `shouldEqual` Just (Just [ "me" ])
    map (\x -> map _.minFreeGB x.disk) p `shouldEqual` Just (Just 30.0)
    map (\x -> map _.on x.relay) p `shouldEqual` Just (Just false)
    let f = facts p
    for' [ "testid=board.watcher.minutes", "testid=board.watcher.relay", "testid=board.watcher.disk", "testid=board.watcherToggle.disk", "testid=board.watcherSet.minutes.threshold", "testid=board.watcherSet.relay.threshold", "testid=board.watcherSet.disk.minFreePct", "testid=board.watcherSet.disk.minFreeGB", "testid=board.watcherMinutesOwner.team", "text=Watching: me (the CI watcher's owners)", "text=not available for me: gh needs the user scope (gh auth refresh -s user)", "text=40 GB free (20%)" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.watcherNote.relay" f `shouldEqual` false
  it "worktree cleanup (to-do #501): the dry run switch, stuck days, where it looks, its last note" do
    let p = rowPage
    map (\x -> map _.dryRun x.worktrees) p `shouldEqual` Just (Just true)
    map (\x -> map _.stuckDays x.worktrees) p `shouldEqual` Just (Just 14.0)
    map (\x -> map _.roots x.worktrees) p `shouldEqual` Just (Just [ "~/dev" ])
    let f = facts p
    for' [ "testid=board.watcher.worktrees", "testid=board.watcherToggle.worktrees", "testid=board.watcherDryRun.worktrees", "testid=board.watcherSet.worktrees.stuckDays", "testid=board.watcherWorktreesRepos", "text=dry run: would remove 2 (a, b); skipped 3; 2 repos" ] \x -> elem x f `shouldEqual` true
  it "Changes (to-do #510): forge, the login line, review, recent days, the watched repos" do
    let p = changesPage "gitlab"
    map (\x -> map _.forge x.changes) p `shouldEqual` Just (Just "gitlab")
    map (\x -> map _.watch x.changes) p `shouldEqual` Just (Just [ "group/sub/api" ])
    map (\x -> map _.recentDays x.changes) p `shouldEqual` Just (Just 7.0)
    map (\x -> map _.review x.changes) p `shouldEqual` Just (Just false)
    let f = facts p
    for' [ "testid=board.watcher.changes", "testid=board.watcherToggle.changes", "testid=board.watcherRun.changes", "testid=board.watcherSet.changes.forge", "testid=board.watcherSet.changes.review", "testid=board.watcherSet.changes.recentDays", "testid=board.watcherChangesWatch", "text=Uses glab's own login (`glab auth login`) on git.example.com.", "text=Changes · ran 16m ago · next in 5m" ] \x -> elem x f `shouldEqual` true
    let g = facts (changesPage "github")
    elem "text=Signed in to GitHub as me (gh)." g `shouldEqual` true
    map (\x -> map _.recentDays x.changes) (settingsPage true) `shouldEqual` Just Nothing
  it "a row watcher's note is on its line's title when it is ok" do
    map (\w -> (watcherBit now w).title) (find (\w -> w.id == "disk") (maybe [] _.watchers rowPage)) `shouldEqual` Just "Disk space: ok. Last run 16m ago; next in 5m. 40 GB free (20%)."
  it "not read yet: says so; a refused change shows its words" do
    let f = htmlFacts (HH.div_ (watchersBody Nothing (Just "every is whole seconds") now))
    elem "testid=board.watchersNone" f `shouldEqual` true
    elem "text=every is whole seconds" f `shouldEqual` true
  where
  facts p = htmlFacts (HH.div_ (watchersBody p Nothing now))
  for' xs f = void (traverse f xs)

changesPage :: String -> Maybe WatchersPage
changesPage forge = parse body >>= decodeWatchersPage
  where
  body =
    """{"watchers": [
      {"id": "changes", "label": "Changes", "at": 1799999000000, "everySec": 300, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true}],
    "settings": {"changes": {"on": true, "everySec": 300, "forge": """" <> forge <> """", "review": false, "recentDays": 7, "watch": ["group/sub/api"], "gitlabHost": "git.example.com"}},
    "gh": {"login": "me", "owners": ["me"]}, "editable": true}"""
