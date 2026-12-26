-- | The Work view's Watchers line (to-do #480, docs/plans/2026-12-15-watchers.md): GET /v1/watchers decodes; each job
-- | shows its label, last run and next due; a late one (missed two runs) and a failing one say so in their own tone; a
-- | state from a newer bridge is drawn as unknown; no watchers, no line.
module Test.WatchersSpec where

import Prelude

import Bridge.Types.Watcher (Watcher, WatchersPage, decodeWatchers, decodeWatchersPage)
import Component.AgentsHelpers (WorkView, pillKinds)
import Component.AgentsPanel (kindChip, nowWatchers, watcherRows)
import Component.WatchersHelpers (everyText, groupAlert, groupFolded, groupLine, parseGroupFolds, showGroupFolds, toggleGroupFold, watcherBit, watcherGroups, watcherStatus, watchersDue, watchersFoldTone)
import Component.WatchersSettings (countLine, entries, ownerChoices, rowLine, rowState, watcherName, watchersBody)
import Data.Array (any, elem, filter, find, length)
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
    let f = htmlFacts (HH.div_ (watcherRows now [ "watchers-open" ] false page))
    elem "testid=ai.agents.group.watchers" f `shouldEqual` true
    elem "text=Watchers" f `shouldEqual` true
    elem "testid=ai.agents.watcher.todo-sources" f `shouldEqual` true
    elem "text=To-do sources" f `shouldEqual` true
    elem "text=late: ran 40m ago" f `shouldEqual` true
    elem "text=failing: roundhouse: gh pr view: HTTP 502" f `shouldEqual` true
    elem "text=Watcher" f `shouldEqual` true
    htmlFacts (HH.div_ (watcherRows now [ "watchers-open" ] false [])) `shouldEqual` []
    -- to-do #3380: shut until he opens it, the line saying how many and what is wrong
    let shut = htmlFacts (HH.div_ (watcherRows now [] false page))
    map (\x -> elem x shut) [ "text=Watchers", "text=4", "text=1 failing", "aria-expanded=false", "testid=ai.agents.watcher.todo-sources" ] `shouldEqual` [ true, true, true, true, false ]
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
  it "the Work bar (msg #681): a Watchers pill after Services; no count, \"1 failing\" and a red dot when one fails" do
    pillKinds `shouldEqual` [ "agent", "job", "service", "watcher" ]
    let f = htmlFacts (HH.div_ (map (kindChip Nothing page work []) pillKinds))
    for' [ "testid=ai.agents.kind.agent", "testid=ai.agents.kind.job", "testid=ai.agents.kind.service", "testid=ai.agents.kind.watcher", "text=Watchers", "text=1 failing", "testid=ai.agents.watchers.dot.error" ] \x -> elem x f `shouldEqual` true
    elem "text=4" f `shouldEqual` false -- how many watchers there are is not news
    elem "testid=ai.agents.watchers.hide" f `shouldEqual` false
    let o = htmlFacts (kindChip Nothing own work [] "watcher")
    elem "testid=ai.agents.kind.watcher.n" o `shouldEqual` false -- all fine: the green dot alone
    elem "testid=ai.agents.watchers.dot.ok" o `shouldEqual` true
    elem "testid=ai.agents.watchers.dot.error" o `shouldEqual` false
  it "the Watchers pill off: no watchers listed, the pill (and its dot) still there" do
    let off = work { kindsOff = [ "watcher" ] }
    map _.id (nowWatchers off "" page) `shouldEqual` []
    elem "testid=ai.agents.watchers.dot.error" (htmlFacts (kindChip Nothing page off [] "watcher")) `shouldEqual` true
    map _.id (nowWatchers work "" page) `shouldEqual` [ "live-merge", "ci-watch", "todo-sources", "next" ]
  it "the search box filters watchers by label too" do
    map _.id (nowWatchers work "ci fail" page) `shouldEqual` [ "ci-watch" ]
  it "asked at once, then once a minute" do
    watchersDue Nothing now `shouldEqual` true
    watchersDue (Just (now - 30000.0)) now `shouldEqual` false
    watchersDue (Just (now - minute)) now `shouldEqual` true
  it "the bridge's own watchers: running, new (on, never ran), off; an off one is left out of the line" do
    map (\w -> (watcherBit now w).text) own `shouldEqual` [ "CI failures · running now", "Issues and plans · first run in under 1m", "Old one · off" ]
    let f = htmlFacts (HH.div_ (watcherRows now [ "watchers-open" ] false own))
    elem "testid=ai.agents.watcher.ci" f `shouldEqual` true
    elem "testid=ai.agents.watcher.old" f `shouldEqual` false
    map _.at own `shouldEqual` [ Just 1799999000000.0, Nothing, Nothing ]
    map _.byBridge own `shouldEqual` [ true, true, false ]
  it "thin bridge M8: the list as served now (table order, group ids only) is drawn in the groups' order, each heading named here (views/watchers.mjs)" do
    let
      tableOrder = fromMaybe [] $ decodeWatchers <$> parse
        """{"watchers": [
          {"id": "ci", "label": "CI failures", "group": "source", "everySec": 300, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true},
          {"id": "relay", "label": "Relay usage", "group": "roundhouse", "everySec": 900, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true},
          {"id": "disk", "label": "Disk space", "group": "computer", "everySec": 900, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true},
          {"id": "work", "label": "Work check", "group": "roundhouse", "everySec": 600, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true},
          {"id": "merge", "label": "Merge queue", "group": "source", "everySec": 120, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true},
          {"id": "nightly", "label": "Nightly", "group": "outside", "everySec": 3600, "nextAt": 1800000300000, "state": "ok", "on": true}
        ]}"""
    map (\g -> { id: g.id, label: g.label, ids: map _.id g.watchers }) (watcherGroups tableOrder) `shouldEqual`
      [ { id: "source", label: "Source control", ids: [ "ci", "merge" ] }
      , { id: "roundhouse", label: "Roundhouse", ids: [ "relay", "work" ] }
      , { id: "computer", label: "This computer", ids: [ "disk" ] }
      , { id: "outside", label: "Outside jobs", ids: [ "nightly" ] }
      ]
    map _.id tableOrder `shouldEqual` [ "ci", "merge", "relay", "work", "disk", "nightly" ]
  it "story #298: watchers sit under the groups the bridge names, in its order, each heading with its count and soonest next due" do
    map (\g -> { id: g.id, label: g.label, ids: map _.id g.watchers }) (watcherGroups (filter (\w -> w.state /= "off") grouped)) `shouldEqual`
      [ { id: "source", label: "Source control", ids: [ "ci", "stories", "merge" ] }
      , { id: "roundhouse", label: "Roundhouse", ids: [ "relay" ] }
      ]
    let f = htmlFacts (HH.div_ (watcherRows now [ "watchers-open" ] false grouped))
    for' [ "testid=ai.agents.group.watchers", "testid=ai.agents.watchergroup.source", "text=Source control", "testid=ai.agents.watchergroup.roundhouse", "text=Roundhouse", "testid=ai.agents.watcher.ci", "testid=ai.agents.watcher.relay" ] \x -> elem x f `shouldEqual` true
    elem "testid=ai.agents.watcher.off1" f `shouldEqual` false -- an off one is left out, and not counted
    -- running has no next due of its own; the soonest of the rest (stories, in 1m) is the group's
    groupLine now (filter (\w -> w.group == "source" && w.state /= "off") grouped) `shouldEqual` "3 watchers · next in 1m"
    elem "text=3 watchers · next in 1m" f `shouldEqual` true
    elem "text=1 watcher · next due now" f `shouldEqual` true -- relay is late: already due
    elem "aria-expanded=true" f `shouldEqual` true
  it "story #298: an older bridge names no groups: the watchers sit under Watchers with no group heading" do
    map _.id (watcherGroups page) `shouldEqual` [ "" ]
    let f = htmlFacts (HH.div_ (watcherRows now [ "watchers-open", "" ] false page))
    elem "testid=ai.agents.watcher.ci-watch" f `shouldEqual` true
    any (\x -> x == "text=1 watcher" || x == "text=4 watchers") f `shouldEqual` false
  it "story #298: a folded group hides its rows and keeps a dot with words when one inside fails (amber when late); open, no dot" do
    let shut = htmlFacts (HH.div_ (watcherRows now [ "watchers-open", "source" ] false grouped))
    elem "testid=ai.agents.watcher.ci" shut `shouldEqual` false
    elem "testid=ai.agents.watcher.relay" shut `shouldEqual` true -- the other group stays open
    elem "aria-expanded=false" shut `shouldEqual` true
    elem "testid=ai.agents.watchergroup.source.alert.error" shut `shouldEqual` true
    elem "text=1 failing" shut `shouldEqual` true
    let open = htmlFacts (HH.div_ (watcherRows now [ "watchers-open" ] false grouped))
    elem "testid=ai.agents.watchergroup.source.alert.error" open `shouldEqual` false
    let late = htmlFacts (HH.div_ (watcherRows now [ "watchers-open", "roundhouse" ] false grouped))
    elem "testid=ai.agents.watchergroup.roundhouse.alert.late" late `shouldEqual` true
    elem "text=1 late" late `shouldEqual` true
    let fine = map (\w -> if w.id == "merge" then w { state = "ok" } else w) grouped
    elem "testid=ai.agents.watchergroup.source.alert.error" (htmlFacts (HH.div_ (watcherRows now [ "watchers-open", "source" ] false fine))) `shouldEqual` false
    groupAlert (filter (\w -> w.group == "source") fine) `shouldEqual` Nothing
  it "story #298: while the search box has words every group is open (a match is never folded away)" do
    let f = htmlFacts (HH.div_ (watcherRows now [ "source" ] true grouped))
    elem "testid=ai.agents.watcher.ci" f `shouldEqual` true
    elem "testid=ai.agents.watchergroup.source.alert.error" f `shouldEqual` false
    elem "text=3 watchers · next in 1m · open while searching" f `shouldEqual` true -- says why the tap does nothing
  it "story #298: the fold is kept on this device as the folded groups' ids, one a line; a tap toggles one" do
    toggleGroupFold "source" [] `shouldEqual` [ "source" ]
    toggleGroupFold "source" [ "roundhouse", "source" ] `shouldEqual` [ "roundhouse" ]
    parseGroupFolds (showGroupFolds [ "source", "roundhouse" ]) `shouldEqual` [ "source", "roundhouse" ]
    parseGroupFolds " source \n\nsource\n" `shouldEqual` [ "source" ]
    groupFolded [ "source" ] "source" `shouldEqual` true
    groupFolded [ "source" ] "roundhouse" `shouldEqual` false
  it "intervals read as minutes or hours" do
    map everyText [ 120.0, 300.0, 3600.0, 7200.0, 5400.0 ] `shouldEqual` [ "2 min", "5 min", "1 hour", "2 hours", "90 min" ]
  where
  find' id = find (\w -> w.id == id) page
  for' xs f = void (traverse f xs)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

own :: Array Watcher
own = fromMaybe [] $ decodeWatchers <$> parse
  """{"watchers": [
    {"id": "ci", "label": "CI failures", "at": 1799999000000, "everySec": 300, "nextAt": 1800000300000, "state": "running", "by": "bridge", "on": true},
    {"id": "issues", "label": "Issues and plans", "everySec": 300, "nextAt": 1800000030000, "state": "new", "by": "bridge", "on": true},
    {"id": "old", "label": "Old one", "everySec": 300, "nextAt": 1800000030000, "state": "off", "on": false}
  ]}"""

-- | Story #298: as bridge/watchers.mjs watchersViewAll serves them, each naming its group (in the groups' order).
grouped :: Array Watcher
grouped = fromMaybe [] $ decodeWatchers <$> parse
  """{"watchers": [
    {"id": "ci", "label": "CI failures", "group": "source", "groupLabel": "Source control", "at": 1799999000000, "everySec": 300, "nextAt": 1799999000000, "state": "running", "by": "bridge", "on": true},
    {"id": "stories", "label": "Stories", "group": "source", "groupLabel": "Source control", "at": 1799999800000, "everySec": 300, "nextAt": 1800000060000, "state": "ok", "by": "bridge", "on": true},
    {"id": "merge", "label": "Merge queue", "group": "source", "groupLabel": "Source control", "at": 1799999800000, "everySec": 120, "nextAt": 1800000300000, "state": "error", "error": "gh: HTTP 502", "by": "bridge", "on": true},
    {"id": "off1", "label": "Decisions files", "group": "source", "groupLabel": "Source control", "everySec": 300, "nextAt": 1799990000000, "state": "off", "by": "bridge", "on": false},
    {"id": "relay", "label": "Relay usage", "group": "roundhouse", "groupLabel": "Roundhouse", "at": 1799990000000, "everySec": 900, "nextAt": 1799990900000, "state": "late", "by": "bridge", "on": true}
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
    "settings": {"minutes": {"on": true, "everySec": 3600, "threshold": 90, "owners": [], "watched": ["me"], "pause": true},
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
  it "the list (to-do #838, msg #950): one row per watcher with its name, its state as a word and one line; no settings in it" do
    let f = facts (settingsPage true)
    for' [ "testid=board.watchersList", "testid=board.watcherRow.ci", "testid=board.watcherRow.issues", "text=CI failures", "text=Issues and plans", "text=Failing", "text=Off", "text=The last check failed: gh: HTTP 401", "text=To-dos from your issues and plan files", "text=2 watchers · 1 on · 1 needs a look" ] \x -> elem x f `shouldEqual` true
    for' [ "testid=board.watcherToggle.ci", "testid=board.watcherRun.ci", "testid=board.watcherOwner.me", "testid=board.watcherBack", "testid=board.watcher.ci" ] \x -> elem x f `shouldEqual` false
    let r = facts rowPage
    for' [ "testid=board.watcherRow.minutes", "testid=board.watcherRow.relay", "testid=board.watcherRow.disk", "testid=board.watcherRow.worktrees", "text=40 GB free (20%)", "text=Warns when the relay nears its free daily limit", "text=4 watchers · 3 on · 1 needs a look" ] \x -> elem x r `shouldEqual` true
  it "a row's state is one word with its tone: Off, Needs setup (on, nothing to watch yet), Failing, Late, Checking, On" do
    let
      es = maybe [] entries (settingsPage true)
      st id = map rowState (find (\e -> e.id == id) es)
    map _.id es `shouldEqual` [ "ci", "issues" ]
    st "ci" `shouldEqual` Just { word: "Failing", tone: "bad" }
    st "issues" `shouldEqual` Just { word: "Off", tone: "off" }
    let bare = maybe [] entries (settingsPage true <#> \p -> p { ci = map (_ { owners = [], repos = [] }) p.ci })
    map (\e -> { st: rowState e, line: rowLine now e }) (find (\e -> e.id == "ci") bare) `shouldEqual` Just { st: { word: "Needs setup", tone: "warn" }, line: "No accounts picked yet" }
    let signedOut = maybe [] entries (settingsPage true <#> \p -> p { gh = Just { login: Nothing, owners: [], error: Just "no token", host: Nothing, from: Nothing, why: Nothing, hosts: [], hints: [], fix: [], said: Nothing, detail: Nothing, signedIn: [] } })
    map rowState (find (\e -> e.id == "ci") signedOut) `shouldEqual` Just { word: "Needs setup", tone: "warn" }
    let with state = maybe [] entries (rowPage <#> \p -> p { watchers = map (\w -> if w.id == "disk" then w { state = state } else w) p.watchers })
    map rowState (find (\e -> e.id == "disk") (with "late")) `shouldEqual` Just { word: "Late", tone: "warn" }
    map rowState (find (\e -> e.id == "disk") (with "running")) `shouldEqual` Just { word: "Checking", tone: "running" }
    map rowState (find (\e -> e.id == "disk") (with "ok")) `shouldEqual` Just { word: "On", tone: "ok" }
    -- a failed check's words are plain and say what to do (the list's row: the reason alone)
    -- on, but its last check had nothing it could watch: a neutral word, never a green On
    map rowState (find (\e -> e.id == "disk") (maybe [] entries (rowPage <#> \p -> p { watchers = map (\w -> if w.id == "disk" then w { note = Just "the phone relay is off on this bridge: nothing to watch" } else w) p.watchers }))) `shouldEqual` Just { word: "Nothing to watch", tone: "off" }
    -- on, but GitHub would not give an account's numbers (the fixture's minutes note): a warning word, never a green On
    map rowState (find (\e -> e.id == "minutes") (maybe [] entries rowPage)) `shouldEqual` Just { word: "Can't read", tone: "warn" }
    map (rowLine now) (find (\e -> e.id == "disk") (maybe [] entries (rowPage <#> \p -> p { watchers = map (\w -> if w.id == "disk" then w { state = "error", error = Just "gh is not signed in (not JSON)" } else w) p.watchers }))) `shouldEqual` Just "The Mac's GitHub sign-in did not work"
    -- on, but GitHub would not give an account's numbers (the fixture's minutes note): a warning word, never a green On
    map rowState (find (\e -> e.id == "minutes") (maybe [] entries rowPage)) `shouldEqual` Just { word: "Can't read", tone: "warn" }
    map (rowLine now) (find (\e -> e.id == "minutes") (with "ok")) `shouldEqual` Just "Not available for me: gh needs the user scope (gh auth refresh -s user)"
    countLine (with "ok") `shouldEqual` "4 watchers · 3 on · 1 needs a look"
    countLine bare `shouldEqual` "2 watchers · 1 on · 1 needs a look"
    map watcherName [ "ci", "changes", "minutes", "new-one" ] `shouldEqual` [ "CI failures", "Pull and merge requests", "Actions minutes", "new-one" ]
  it "a watcher's own page: Back, its switch, its status, Check now, its accounts as switches; nothing of another watcher" do
    let f = page' "ci" (settingsPage true)
    for' [ "testid=board.watcher.ci", "testid=board.watcherBack", "testid=board.watcherToggle.ci", "testid=board.watcherStatus.ci", "testid=board.watcherEvery.ci", "testid=board.watcherRun.ci", "testid=board.watcherOwner.me", "testid=board.watcherOwner.team", "testid=board.watcherOwner.old-org", "testid=board.watcherBranches", "testid=board.watcherErrorLines", "text=‹ Watchers", "text=Check now", "text=Signed in to GitHub as me.", "text=The last check failed: gh: HTTP 401. It tries again at the next check; \"Check now\" tries at once.", "text=Failing", "text=Left out: me/skip." ] \x -> elem x f `shouldEqual` true
    for' [ "testid=board.watchersReadOnly", "testid=board.watchersList", "testid=board.watcherToggle.issues", "testid=board.watcherRow.issues", "text=Issues and plans" ] \x -> elem x f `shouldEqual` false
    -- on with nothing to watch: one line of what is missing and where on this page to set it, not the failed check's words
    let bare = page' "ci" (settingsPage true <#> \p -> p { ci = map (_ { owners = [], repos = [] }) p.ci })
    elem "text=No accounts picked yet. Pick accounts under \"What to watch\" below." bare `shouldEqual` true
    elem "text=The last check failed: gh: HTTP 401. It tries again at the next check; \"Check now\" tries at once." bare `shouldEqual` false
    -- an id the page does not have: the list
    elem "testid=board.watchersList" (page' "gone" (settingsPage true)) `shouldEqual` true
  it "on the app's board: read-only (no Check now), and says where to change it" do
    elem "testid=board.watchersReadOnly" (facts (settingsPage false)) `shouldEqual` true
    let f = page' "ci" (settingsPage false)
    elem "testid=board.watchersReadOnly" f `shouldEqual` true
    elem "testid=board.watcherRun.ci" f `shouldEqual` false
  it "Plan usage: its row, its page (switch, check now, no tokens), and Can't read when Claude Code gives no figures" do
    let
      p note = parse ("""{"watchers": [{"id": "plan", "label": "Plan usage", "at": 1799999000000, "everySec": 600, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true, "note": """ <> show note <> """}], "settings": {"plan": {"on": true, "everySec": 600}}, "editable": true}""") >>= decodeWatchersPage
      state note = map rowState (find (\e -> e.id == "plan") (maybe [] entries (p note)))
      none = "Plan usage not available for now: Claude Code did not answer in 45 s"
    for' [ "testid=board.watcherRow.plan", "text=Plan usage", "text=This month 90%", "text=Keeps the plan usage at the top fresh" ] \x -> elem x (facts (p "This month 90%")) `shouldEqual` true
    for' [ "testid=board.watcher.plan", "testid=board.watcherToggle.plan", "testid=board.watcherEvery.plan", "testid=board.watcherRun.plan" ] \x -> elem x (page' "plan" (p none)) `shouldEqual` true
    state "This month 90%" `shouldEqual` Just { word: "On", tone: "ok" }
    state none `shouldEqual` Just { word: "Can't read", tone: "warn" }
  it "Plan usage on a bridge without Claude: off, its row and page say it asks for the usage figures only and never runs a model" do
    let
      p on = parse ("""{"watchers": [{"id": "plan", "label": "Plan usage", "everySec": 600, "nextAt": 1800000300000, "state": """ <> show (if on then "new" else "off") <> """, "by": "bridge", "on": """ <> show on <> """}], "settings": {"plan": {"on": """ <> show on <> """, "everySec": 600, "claudeOff": true}}, "editable": true}""") >>= decodeWatchersPage
      says = "text=Asks Claude Code only for its usage figures. Never runs a model."
      fact = "testid=board.watcherPlanClaudeOff"
    map rowState (find (\e -> e.id == "plan") (maybe [] entries (p false))) `shouldEqual` Just { word: "Off", tone: "off" }
    map (\on -> elem says (facts (p on))) [ false, true ] `shouldEqual` [ true, true ]
    map (\on -> elem fact (page' "plan" (p on))) [ false, true ] `shouldEqual` [ true, true ]
    elem fact (page' "plan" (parse """{"watchers": [], "settings": {"plan": {"on": true, "everySec": 600}}, "editable": true}""" >>= decodeWatchersPage)) `shouldEqual` false
  it "the row watchers (to-do #485): minutes, relay and disk, each with its threshold and its last note" do
    let p = rowPage
    map (\x -> map _.threshold x.minutes) p `shouldEqual` Just (Just 90.0)
    map (\x -> map _.watched x.minutes) p `shouldEqual` Just (Just [ "me" ])
    map (\x -> map _.pause x.minutes) p `shouldEqual` Just (Just true)
    map (\x -> map _.minFreeGB x.disk) p `shouldEqual` Just (Just 30.0)
    map (\x -> map _.on x.relay) p `shouldEqual` Just (Just false)
    for' [ "testid=board.watcher.minutes", "testid=board.watcherSet.minutes.threshold", "testid=board.watcherPause.minutes", "testid=board.watcherMinutesOwner.team", "text=Watching: me (the accounts CI failures watches).", "text=Last check: not available for me: gh needs the user scope (gh auth refresh -s user)" ] \x -> elem x (page' "minutes" p) `shouldEqual` true
    for' [ "testid=board.watcher.relay", "testid=board.watcherSet.relay.threshold", "text=It checks nothing while it is off." ] \x -> elem x (page' "relay" p) `shouldEqual` true
    elem "testid=board.watcherNote.relay" (page' "relay" p) `shouldEqual` false
    for' [ "testid=board.watcher.disk", "testid=board.watcherToggle.disk", "testid=board.watcherSet.disk.minFreePct", "testid=board.watcherSet.disk.minFreeGB", "text=Last check: 40 GB free (20%)" ] \x -> elem x (page' "disk" p) `shouldEqual` true
  it "worktree cleanup (to-do #501): marked as the one that removes folders; report only first; the button says what a real run does" do
    let p = rowPage
    map (\x -> map _.dryRun x.worktrees) p `shouldEqual` Just (Just true)
    map (\x -> map _.stuckDays x.worktrees) p `shouldEqual` Just (Just 14.0)
    map (\x -> map _.roots x.worktrees) p `shouldEqual` Just (Just [ "~/dev" ])
    let f = page' "worktrees" p
    for' [ "testid=board.watcher.worktrees", "testid=board.watcherToggle.worktrees", "testid=board.watcherRemoves", "testid=board.watcherDryRun.worktrees", "testid=board.watcherSet.worktrees.stuckDays", "testid=board.watcherWorktreesRepos", "text=Only report, don't remove", "text=Check now", "text=Last check: dry run: would remove 2 (a, b); skipped 3; 2 repos" ] \x -> elem x f `shouldEqual` true
    elem "text=Remove merged worktrees now" f `shouldEqual` false
    let real = page' "worktrees" (p <#> \x -> x { worktrees = map (_ { dryRun = false }) x.worktrees })
    elem "text=Remove merged worktrees now" real `shouldEqual` true
    elem "text=Check now" real `shouldEqual` false
  it "Changes (to-do #510): the service, the login line, review, recent days, the watched repos" do
    let p = changesPage "gitlab"
    map (\x -> map _.forge x.changes) p `shouldEqual` Just (Just "gitlab")
    map (\x -> map _.watch x.changes) p `shouldEqual` Just (Just [ "group/sub/api" ])
    map (\x -> map _.recentDays x.changes) p `shouldEqual` Just (Just 7.0)
    map (\x -> map _.review x.changes) p `shouldEqual` Just (Just false)
    let f = page' "changes" p
    for' [ "testid=board.watcher.changes", "testid=board.watcherToggle.changes", "testid=board.watcherRun.changes", "testid=board.watcherSet.changes.forge", "testid=board.watcherSet.changes.review", "testid=board.watcherSet.changes.recentDays", "testid=board.watcherChangesWatch", "text=Uses the Mac's GitLab sign-in on git.example.com (in a terminal there: glab auth login).", "text=Checked 16m ago · next in 5m." ] \x -> elem x f `shouldEqual` true
    elem "text=Signed in to GitHub as me." (page' "changes" (changesPage "github")) `shouldEqual` true
    map (\x -> map _.recentDays x.changes) (settingsPage true) `shouldEqual` Just Nothing
  it "a row watcher's note is on its line's title when it is ok" do
    map (\w -> (watcherBit now w).title) (find (\w -> w.id == "disk") (maybe [] _.watchers rowPage)) `shouldEqual` Just "Disk space: ok. Last run 16m ago; next in 5m. 40 GB free (20%)."
  it "to-do #958: a watcher's list row says what it does while it is on too (off: that is its line)" do
    let f = facts (changesPage "github")
    for' [ "testid=board.watcherAbout.changes", "text=Fills the PRs lane" ] \x -> elem x f `shouldEqual` true
  it "not read yet: says so; a refused change shows its words" do
    let f = htmlFacts (HH.div_ (watchersBody Nothing (Just "every is whole seconds") Nothing { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
    elem "testid=board.watchersNone" f `shouldEqual` true
    elem "text=every is whole seconds" f `shouldEqual` true
  where
  facts p = htmlFacts (HH.div_ (watchersBody p Nothing Nothing { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
  page' id p = htmlFacts (HH.div_ (watchersBody p Nothing (Just id) { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
  for' xs f = void (traverse f xs)

changesPage :: String -> Maybe WatchersPage
changesPage forge = parse body >>= decodeWatchersPage
  where
  body =
    """{"watchers": [
      {"id": "changes", "label": "Changes", "at": 1799999000000, "everySec": 300, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true}],
    "settings": {"changes": {"on": true, "everySec": 300, "forge": """" <> forge <>
      """", "review": false, "recentDays": 7, "watch": ["group/sub/api"], "gitlabHost": "git.example.com"}},
    "gh": {"login": "me", "owners": ["me"]}, "editable": true}"""
