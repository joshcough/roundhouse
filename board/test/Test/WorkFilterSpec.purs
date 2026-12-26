-- | The Work lane's filters (2026-12-11, "I should be able to hide services"): the Agents / Jobs / Services chips,
-- | "Hide rows like this" (by label) with its "N hidden · Show", what they never take away, the kept prefs, and who
-- | started a job.
module Test.WorkFilterSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (StartedBy(..), WorkView, addHidden, foldTitle, icon, hiddenRows, jobAbout, line, nowRows, hideKey, isHidden, kindCount, migrateWatchersFold, parseHidden, parseKinds, removeHidden, showHidden, showKinds, startedBy, toggleKind, toggleJobsFold, jobsFold, jobsFolded, parseJobFolds, showJobFolds, tree, treeIds, visibleRows, workRows)
import Data.Array (concatMap, length, mapMaybe, range)
import Data.Maybe (Maybe(..))
import Data.Monoid (power)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

row :: String -> Maybe Agent
row j = parse j >>= decodeAgent

rows :: Array Agent
rows = mapMaybe row
  [ """{"id": "a1", "label": "Fable review", "worker": "agent"}"""
  , """{"id": "j1", "label": "Running tests", "worker": "job", "parent": "a1", "cmd": "npm test"}"""
  , """{"id": "w1", "label": "Nightly", "worker": "workflow"}"""
  , """{"id": "s1", "label": "Waiting for GitHub CI", "worker": "service", "by": "main"}"""
  , """{"id": "s2", "label": "Waiting for GitHub CI", "worker": "service", "parent": "gone"}"""
  , """{"id": "s3", "label": "Dev server on port 24555", "worker": "service", "by": "session"}"""
  , """{"id": "sx", "label": "Changes poll", "worker": "service", "system": true}"""
  , """{"id": "sf", "label": "Waiting for GitHub CI", "worker": "service", "exit": 1, "show": {"group": "finished", "kind": "failed", "tone": "red", "line": "Failed", "step": true}}"""
  , """{"id": "sl", "label": "Waiting for GitHub CI", "worker": "service", "show": {"group": "look", "kind": "quiet", "tone": "orange", "line": "Quiet", "step": true}}"""
  ]

watchers :: Array Agent -> Int
watchers = kindCount view "watcher"

view :: WorkView
view = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

word :: StartedBy -> String
word = case _ of
  ByAgent a -> "agent " <> a.id
  ByGoneAgent -> "gone"
  ByMain -> "main"
  BySession -> "session"
  ByNobody -> "none"

ids :: Array Agent -> Array String
ids = map _.id

-- to-do #405: three workers, ten waits on one GitHub run; one stuck job
waits :: Array Agent
waits = mapMaybe row
  [ """{"state": "running", "id": "w1", "label": "Fix the relay", "worker": "agent"}"""
  , """{"state": "running", "id": "w2", "label": "Retro listen", "worker": "agent"}"""
  , """{"state": "running", "id": "b1", "label": "Wait for main CI run", "worker": "job", "parent": "w1", "lastAt": 100, "tail": ["ios-app queued"], "wait": {"key": "run:o/r:4924", "on": "GitHub run 4924 (o/r)"}}"""
  , """{"state": "running", "id": "b2", "label": "Block until main CI done", "worker": "job", "parent": "w1", "lastAt": 50, "tail": ["in_progress"], "wait": {"key": "run:o/r:4924", "on": "GitHub run 4924 (o/r)"}}"""
  , """{"state": "running", "id": "b3", "label": "Wait for main rerun", "worker": "job", "parent": "w2", "wait": {"key": "run:o/r:4924", "on": "GitHub run 4924 (o/r)"}}"""
  , """{"state": "running", "id": "t1", "label": "Run the tests", "worker": "job", "parent": "w2"}"""
  , """{"state": "running", "id": "s9", "label": "Wait for PR checks", "worker": "job", "parent": "w2", "show": {"group": "look", "kind": "card", "tone": "orange", "line": "Waiting for your OK: Bash: gh pr merge", "step": false}}"""
  , """{"state": "running", "id": "m1", "label": "Main's own build", "worker": "job", "by": "main"}"""
  ]

spec :: Spec Unit
spec = describe "Work lane filters" do
  it "to-do #405: jobs sit under the worker that started them; identical waits fold into one row with the reason; to-do #1054: a row that needs him (group look) is a top row first under Working, never a section of its own" do
    let
      look = tree waits "look"
      working = tree waits "working"
    map (\e -> e.fold.lead.id) look `shouldEqual` []
    map (\e -> { id: e.fold.lead.id, kids: map (_.lead.id) e.kids }) working `shouldEqual`
      [ { id: "s9", kids: [] }, { id: "w1", kids: [ "b1" ] }, { id: "w2", kids: [ "t1" ] }, { id: "m1", kids: [] } ]
    let folded = map (\e -> e.kids) working
    map (map (\f -> map _.id f.same)) folded `shouldEqual` [ [], [ [ "b2", "b3" ] ], [ [] ], [] ]
    map (map foldTitle) folded `shouldEqual` [ [], [ "3 waits on GitHub run 4924 (o/r) — ios-app queued" ], [ "Run the tests" ], [] ]
    treeIds view waits `shouldEqual` [ "s9", "w1", "b1", "w2", "t1", "m1" ]
  it "msg #806: an agent's jobs fold into one line from 2 up, his choice kept per agent; a failed or stuck job never folds away" do
    let
      rs = mapMaybe row
        [ """{"state": "running", "id": "w1", "label": "Re-vendor BridgeChat", "worker": "agent"}"""
        , """{"state": "running", "id": "j1", "label": "Run failing test", "worker": "job", "parent": "w1", "startedAt": 100}"""
        , """{"state": "running", "id": "j2", "label": "Wait for baseline", "worker": "job", "parent": "w1", "startedAt": 200}"""
        , """{"state": "running", "id": "j3", "label": "Build the app", "worker": "job", "parent": "w1", "startedAt": 300, "show": {"group": "working", "kind": "long", "tone": "orange", "line": "Running", "step": false}}"""
        , """{"state": "running", "id": "w2", "label": "Fix the relay", "worker": "agent"}"""
        , """{"state": "running", "id": "k1", "label": "Run the tests", "worker": "job", "parent": "w2"}"""
        ]
      kids id = concatMap (\e -> if e.fold.lead.id == id then e.kids else []) (tree rs "working")
      jf = jobsFold (kids "w1")
    jobsFolded view "w1" 3 `shouldEqual` true
    jobsFolded view "w2" 1 `shouldEqual` false
    jf.line `shouldEqual` "2 jobs running · newest: Wait for baseline"
    map (_.lead.id) jf.loud `shouldEqual` [ "j3" ]
    treeIds view rs `shouldEqual` [ "w1", "j3", "w2", "k1" ]
    let
      v1 = view { jobFolds = toggleJobsFold "w1" 3 view }
      v2 = v1 { jobFolds = toggleJobsFold "w2" 1 v1 }
    jobsFolded v2 "w1" 3 `shouldEqual` false
    jobsFolded v2 "w2" 1 `shouldEqual` true
    treeIds v2 rs `shouldEqual` [ "w1", "j1", "j2", "j3", "w2" ]
    parseJobFolds (showJobFolds v2.jobFolds) `shouldEqual` [ "+w1", "-w2" ]
    (jobsFold (kids "w2")).line `shouldEqual` "1 job running · Run the tests"
    let
      ws = mapMaybe row
        [ """{"state": "running", "id": "w1", "label": "Fix", "worker": "agent"}"""
        , """{"state": "running", "id": "j1", "label": "Wait for CI", "worker": "job", "parent": "w1", "startedAt": 100, "show": {"group": "working", "kind": "waiting", "tone": "grey", "line": "Waiting on CI · {state}", "step": false}}"""
        , """{"state": "running", "id": "j2", "label": "Wait for suite", "worker": "job", "parent": "w1", "startedAt": 200, "show": {"group": "working", "kind": "waiting", "tone": "grey", "line": "Waiting on suite.log · {state}", "step": false}}"""
        ]
    (jobsFold (concatMap (\e -> e.kids) (tree ws "working"))).line `shouldEqual` "2 jobs waiting · newest: Wait for suite"
  it "to-do #375: a job row says who started it and what it waits on, in plain words; the wait only while it runs" do
    let
      pr = mapMaybe row
        [ """{"state": "running", "id": "w1", "label": "Fix the relay", "worker": "agent"}"""
        , """{"state": "running", "id": "c1", "label": "Waiting for GitHub CI", "worker": "job", "parent": "w1", "wait": {"key": "pr::45", "on": "GitHub checks for PR #45"}}"""
        , """{"state": "running", "id": "c2", "label": "Waiting for GitHub CI", "worker": "job", "by": "main", "wait": {"key": "pr::45", "on": "GitHub checks for PR #45"}}"""
        , """{"state": "running", "id": "c3", "label": "Waiting for GitHub CI", "worker": "job", "wait": {"key": "pr::45", "on": "GitHub checks for PR #45"}}"""
        , """{"state": "done", "id": "c4", "label": "Running tests", "worker": "job", "parent": "gone", "wait": {"key": "pr::45", "on": "GitHub checks for PR #45"}, "show": {"group": "finished", "kind": "done", "tone": "green", "line": "Done", "step": false}}"""
        , """{"state": "running", "id": "c5", "label": "Running tests", "worker": "job"}"""
        ]
      about id = mapMaybe (\a -> if a.id == id then jobAbout pr a else Nothing) pr
    about "c1" `shouldEqual` [ "Started by Fix the relay · waiting on GitHub checks for PR #45" ]
    about "c2" `shouldEqual` [ "Started by Claude · waiting on GitHub checks for PR #45" ]
    about "c3" `shouldEqual` [ "Waiting on GitHub checks for PR #45" ]
    about "c4" `shouldEqual` [ "Started by an agent no longer listed" ]
    about "c5" `shouldEqual` []
  it "a job whose agent is not listed stays a top row" do
    map (\e -> e.fold.lead.id) (tree (mapMaybe row [ """{"state": "running", "id": "j9", "label": "x", "worker": "job", "parent": "gone"}""" ]) "working") `shouldEqual` [ "j9" ]
  it "all on: every row (system rows were already taken by workRows)" do
    ids (visibleRows view (workRows false rows)) `shouldEqual` [ "a1", "j1", "w1", "s1", "s2", "s3", "sf", "sl" ]
  it "Services off: no service rows, but one that needs a look stays; a workflow is a Job" do
    ids (visibleRows view { kindsOff = [ "service" ] } (workRows false rows)) `shouldEqual` [ "a1", "j1", "w1", "sl" ]
    ids (visibleRows view { kindsOff = [ "job" ] } (workRows false rows)) `shouldEqual` [ "a1", "s1", "s2", "s3", "sf", "sl" ]
  it "a worker waiting on a terminal permission prompt (look, kind prompt) stays with Agents off and under a hide rule, with its own glyph" do
    let waiting = mapMaybe row [ """{"id": "p1", "label": "Fable review", "worker": "agent", "show": {"group": "look", "kind": "prompt", "tone": "orange", "line": "Waiting on a permission prompt at the terminal: Bash: touch x", "step": false}}""" ]
    ids (visibleRows view { kindsOff = [ "agent" ] } (workRows false (rows <> waiting))) `shouldEqual` [ "j1", "w1", "s1", "s2", "s3", "sf", "sl", "p1" ]
    ids (visibleRows view { hidden = addHidden "Fable review" [] } waiting) `shouldEqual` [ "p1" ]
    (icon "prompt" /= icon "other") `shouldEqual` true
  it "a stalled worker (to-do #176) stays in Work: Agents off, a hide rule and Now all keep it; its line reads since when" do
    let
      stalled = mapMaybe row
        [ """{"id": "st1", "label": "Builder round 8", "worker": "agent", "lastAt": 1800000000000, "stall": {"reason": "silent", "since": 1800000000000}, "show": {"group": "working", "kind": "stalled", "tone": "orange", "line": "stalled: silent since {stall} · last step {last-ago}", "step": false}}"""
        , """{"id": "st2", "label": "Builder round 9", "worker": "agent", "stall": {"reason": "waiting-permission", "since": 1800000000000}, "show": {"group": "look", "kind": "stalled", "tone": "orange", "line": "stalled: waiting-permission since {stall} · Bash: git commit", "step": false}}"""
        ]
    ids (visibleRows view { kindsOff = [ "agent" ] } (workRows false (rows <> stalled))) `shouldEqual` [ "j1", "w1", "s1", "s2", "s3", "sf", "sl", "st1", "st2" ]
    ids (visibleRows view { hidden = addHidden "Builder round 8" [] } stalled) `shouldEqual` [ "st1", "st2" ]
    ids (nowRows stalled) `shouldEqual` [ "st1", "st2" ]
    map (line 0.0 (1800000000000.0 + 120000.0)) stalled `shouldEqual` [ "stalled: silent since 8:00 AM · last step 8:00 AM · 2m ago", "stalled: waiting-permission since 8:00 AM · Bash: git commit" ]
    (icon "stalled" /= icon "other") `shouldEqual` true
  it "never all off: turning the last chip off turns them all back on (Watchers is one of the four, msg #681)" do
    toggleKind "service" [] `shouldEqual` [ "service" ]
    toggleKind "agent" [ "service" ] `shouldEqual` [ "agent", "service" ]
    toggleKind "job" [ "agent", "service" ] `shouldEqual` [ "agent", "job", "service" ]
    toggleKind "watcher" [ "agent", "job", "service" ] `shouldEqual` []
    toggleKind "watcher" [] `shouldEqual` [ "watcher" ]
    toggleKind "service" [ "service" ] `shouldEqual` []
  it "Processes and New versions are switched apart from the four, and kept (#3380)" do
    toggleKind "process" [] `shouldEqual` [ "process" ]
    toggleKind "watcher" [ "agent", "job", "service", "process" ] `shouldEqual` [ "process" ]
    toggleKind "install" [ "job", "process" ] `shouldEqual` [ "job", "process", "install" ]
    parseKinds (showKinds [ "job", "process", "install" ]) `shouldEqual` [ "job", "process", "install" ]
  it "the old Watchers fold becomes the Watchers pill off, once; unfolded or absent changes nothing" do
    migrateWatchersFold (Just "1") [ "job" ] `shouldEqual` [ "job", "watcher" ]
    migrateWatchersFold (Just "1") [ "watcher" ] `shouldEqual` [ "watcher" ]
    migrateWatchersFold (Just "0") [ "job" ] `shouldEqual` [ "job" ]
    migrateWatchersFold Nothing [] `shouldEqual` []
    migrateWatchersFold (Just "1") [ "agent", "job", "service" ] `shouldEqual` [] -- never all off
  it "a hide rule is by label (case and digits aside), never a failed or needs-a-look row, never an agent" do
    hideKey "  Waiting 30 s " `shouldEqual` "waiting # s"
    hideKey "Dev server on port 24555" `shouldEqual` hideKey "dev server on port 8000"
    let v = view { hidden = addHidden "Waiting for GitHub CI" [] }
    ids (visibleRows v (workRows false rows)) `shouldEqual` [ "a1", "j1", "w1", "s3", "sf", "sl" ]
    ids (hiddenRows v (workRows false rows)) `shouldEqual` [ "s1", "s2" ]
    ids (visibleRows (view { hidden = addHidden "Fable review" [] }) rows) `shouldEqual` ids rows
  it "Show draws the hidden rows (still marked hidden) and the chip counts leave hidden rows out" do
    let v = view { hidden = [ hideKey "Waiting for GitHub CI" ] }
    ids (visibleRows v { reveal = true } (workRows false rows)) `shouldEqual` [ "a1", "j1", "w1", "s1", "s2", "s3", "sf", "sl" ]
    map (isHidden v.hidden) (mapMaybe row [ """{"id": "s9", "label": "waiting for github ci", "worker": "service"}""" ]) `shouldEqual` [ true ]
    kindCount v "service" (workRows false rows) `shouldEqual` 3
    kindCount v "job" (workRows false rows) `shouldEqual` 2
    kindCount v "service" (workRows true rows) `shouldEqual` 4 -- "Show system jobs" on: the system row counts
  it "a hidden row a chip turns off is not counted as hidden" do
    length (hiddenRows (view { kindsOff = [ "service" ], hidden = [ hideKey "Waiting for GitHub CI" ] }) rows) `shouldEqual` 0
  it "prefs: kinds as a comma list, hidden labels one a line, at most 50, newest last, bad input read safely" do
    parseKinds (showKinds [ "job", "service" ]) `shouldEqual` [ "job", "service" ]
    parseKinds "service,bogus" `shouldEqual` [ "service" ]
    parseKinds "agent,job,service" `shouldEqual` [ "agent", "job", "service" ]
    parseKinds "watcher,service" `shouldEqual` [ "service", "watcher" ]
    parseKinds "agent,job,service,watcher" `shouldEqual` []
    (watchers rows) `shouldEqual` 0 -- no Work row is ever of the watcher kind
    parseKinds "" `shouldEqual` []
    parseHidden (showHidden [ "a", "b" ]) `shouldEqual` [ "a", "b" ]
    parseHidden "\n\n x \n" `shouldEqual` [ "x" ]
    let many = map (\i -> "Job " <> power "a" i) (range 1 60) -- 60 different keys (digits would collapse to one)
    let hs = addHidden "Waiting 5 s" (parseHidden (showHidden (map hideKey many)))
    length hs `shouldEqual` 50
    (hs # removeHidden "waiting 9 s" # length) `shouldEqual` 49
  it "started by: its agent's row, an agent no longer listed, the main session, another session" do
    let by id = map (startedBy rows) (mapMaybe (\a -> if a.id == id then Just a else Nothing) rows)
    case by "j1" of
      [ ByAgent a ] -> a.label `shouldEqual` "Fable review"
      _ -> fail "j1 was started by a1"
    map word (by "s2") `shouldEqual` [ "gone" ]
    map word (by "s1") `shouldEqual` [ "main" ]
    map word (by "s3") `shouldEqual` [ "session" ]
    map word (by "w1") `shouldEqual` [ "none" ]
  it "the command and who started it decode; absent is Nothing" do
    case row """{"id": "j1", "label": "x", "worker": "job", "cmd": "npm test", "parent": "a1", "by": "bogus"}""" of
      Just a -> do
        a.cmd `shouldEqual` Just "npm test"
        a.parent `shouldEqual` Just "a1"
        a.by `shouldEqual` Nothing
      Nothing -> fail "does not decode"
    map _.cmd (row """{"id": "j2", "label": "x", "cmd": ""}""") `shouldEqual` Just Nothing
