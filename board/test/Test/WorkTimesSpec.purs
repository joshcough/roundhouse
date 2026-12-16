-- | A Work card's times (2026-12-11: "there's no initial timestamp on these agents"): when it started, how long it
-- | has been quiet, how long a finished one ran, and how old a hand-set step is.
module Test.WorkTimesSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (atText, jobStatus, line, stepLine, times)
import Data.Maybe (Maybe(..))
import Effect.Aff (Aff)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)
import Utils.Time (fullText)

-- 2026-12-11 10:42 UTC (a Friday); tz 0
start :: Number
start = 1796985720000.0

minute :: Number
minute = 60000.0

withRow :: String -> (Agent -> Aff Unit) -> Aff Unit
withRow t k = case parse t >>= decodeAgent of
  Nothing -> fail "the row does not decode"
  Just a -> k a

spec :: Spec Unit
spec = describe "Work card times" do
  it "a live agent shows its start; quiet only when the bridge says so (quietSince)" do
    let j = """{"id": "a1", "label": "Fable review", "state": "running", "startedAt": 1796985720000, "lastAt": 1796986320000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working"}}"""
    withRow j \a -> do
      let t = times 0.0 (start + 20.0 * minute) a
      [ t.started ] `shouldEqual` [ "10:42 AM" ]
      t.quiet `shouldEqual` Nothing -- last sign of life 10 min ago
      t.ran `shouldEqual` Nothing
      (times 0.0 (start + 280.0 * minute) a).quiet `shouldEqual` Nothing -- no quietSince: the bridge does not call it quiet
      t.title `shouldEqual` "Started Fri Dec 11 2026, 10:42 AM\nLast sign of life Fri Dec 11 2026, 10:52 AM"
    withRow """{"id": "a1", "label": "Fable review", "state": "running", "startedAt": 1796985720000, "lastAt": 1796986320000, "quietSince": 1796986320000, "show": {"group": "working", "kind": "quiet", "tone": "grey", "line": "Quiet for {last}"}}""" \a ->
      (times 0.0 (start + 280.0 * minute) a).quiet `shouldEqual` Just "since 10:52 AM · 4h 30m"
  it "yesterday's start says so" do
    withRow """{"id": "a2", "state": "running", "startedAt": 1796985720000, "lastAt": 1796985720000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working"}}""" \a ->
      (times 0.0 (start + 24.0 * 60.0 * minute) a).started `shouldEqual` "Yesterday 10:42 AM"
  it "a finished card shows its start and how long it ran (to its end, not to when it was listed finished)" do
    withRow """{"id": "a3", "state": "stopped", "startedAt": 1796985720000, "endedAt": 1796990040000, "finishedAt": 1797001920000, "ended": "parent finished", "show": {"group": "finished", "kind": "stopped", "tone": "grey", "line": "Stopped · ended: parent finished · {when}"}}""" \a -> do
      let t = times 0.0 (start + 600.0 * minute) a
      [ t.started ] `shouldEqual` [ "10:42 AM" ]
      t.ran `shouldEqual` Just "1h 12m"
      t.quiet `shouldEqual` Nothing
      t.title `shouldEqual` "Started Fri Dec 11 2026, 10:42 AM\nLast sign of life Fri Dec 11 2026, 10:42 AM\nEnded Fri Dec 11 2026, 11:54 AM"
  it "a finished job's one line adds its run time; a live job keeps its elapsed time and never shows quiet" do
    withRow """{"id": "j1", "label": "Build", "worker": "job", "state": "done", "startedAt": 1796985720000, "endedAt": 1796986440000, "exit": 0, "show": {"group": "finished", "kind": "done", "tone": "grey", "line": "Done · {when}"}}""" \a ->
      jobStatus (start + 60.0 * minute) a `shouldEqual` "done · exit 0 · ran 12m"
    withRow """{"id": "j2", "label": "Serve", "worker": "job", "state": "running", "startedAt": 1796985720000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running"}}""" \a ->
      (times 0.0 (start + 60.0 * minute) a).quiet `shouldEqual` Nothing
  it "a hand-set step carries its age, an automatic one does not (the sentence has \"last step\")" do
    withRow """{"id": "w1", "state": "running", "startedAt": 1796985720000, "status": "On the last thing", "stepAt": 1796985720000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working"}}""" \a ->
      stepLine 0.0 (start + 80.0 * minute) a "On the last thing" `shouldEqual` "On the last thing · set 10:42 AM · 1h 20m ago"
    withRow """{"id": "w2", "state": "running", "startedAt": 1796985720000, "status": "Read x", "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working"}}""" \a ->
      stepLine 0.0 (start + 80.0 * minute) a "Read x" `shouldEqual` "Read x"
  it "a queued or paused card never reads quiet; a still-running row listed as finished (\"Probably gone\") has no Ended time" do
    withRow """{"id": "q1", "state": "queued", "startedAt": 1796985720000, "show": {"group": "idle", "kind": "queued", "tone": "grey", "line": "Not started"}}""" \a ->
      (times 0.0 (start + 300.0 * minute) a).quiet `shouldEqual` Nothing
    withRow """{"id": "g1", "state": "running", "startedAt": 1796985720000, "show": {"group": "finished", "kind": "quiet", "tone": "grey", "line": "Went quiet"}}""" \a ->
      (times 0.0 (start + 1600.0 * minute) a).title `shouldEqual` "Started Fri Dec 11 2026, 10:42 AM\nLast sign of life Fri Dec 11 2026, 10:42 AM"
  it "2026-12-11 (\"I would rather see a timestamp … we could put both\"): last step, asked and quiet read clock first, then how long ago" do
    let row l = """{"id": "c1", "state": "running", "startedAt": 1796985720000, "lastAt": 1796986320000, "show": {"group": "working", "kind": "working", "tone": "green", "line": """" <> l <> """"}}"""
    withRow (row "Working · last step {last-ago}") \a -> line 0.0 (start + 11.0 * minute) a `shouldEqual` "Working · last step 10:52 AM · 1m ago"
    withRow (row "Working · last step {last-ago}") \a -> line 0.0 (start + 10.0 * minute + 20000.0) a `shouldEqual` "Working · last step 10:52 AM · just now"
    withRow (row "Waiting on a permission prompt at the terminal: Bash: ls · asked {last-ago}") \a -> line 0.0 (start + 15.0 * minute) a `shouldEqual` "Waiting on a permission prompt at the terminal: Bash: ls · asked 10:52 AM · 5m ago"
    withRow (row "Quiet for {last}") \a -> line 0.0 (start + 40.0 * minute) a `shouldEqual` "Quiet since 10:52 AM · 30m ago"
    withRow (row "Went quiet {last} ago. Probably gone.") \a -> line 0.0 (start + 2000.0 * minute) a `shouldEqual` "Went quiet at Yesterday 10:52 AM · 33h 10m ago. Probably gone."
    atText 0.0 (start + 24.0 * 60.0 * minute) start `shouldEqual` "Yesterday 10:42 AM · 24h 00m ago"
  it "a job past its usual time: \"may be stuck\" with its run time and its last output's clock time" do
    withRow """{"id": "j9", "label": "Running tests", "worker": "job", "state": "running", "startedAt": 1796985720000, "stateAt": 1796985720000, "lastAt": 1796986320000, "show": {"group": "look", "kind": "long", "tone": "orange", "line": "Running {state} · may be stuck · last output {last-ago}"}}""" \a ->
      line 0.0 (start + 246.0 * minute) a `shouldEqual` "Running 4h 06m · may be stuck · last output 10:52 AM · 3h 56m ago"
    withRow """{"id": "j9", "label": "Running tests", "worker": "job", "state": "running", "startedAt": 1796985720000, "show": {"group": "look", "kind": "long", "tone": "orange", "line": "Running {state} · may be stuck"}}""" \a ->
      jobStatus (start + 246.0 * minute) a `shouldEqual` "may be stuck · running 4h 06m" -- to-do #958: the state first
  it "to-do #750: a job at work that prints nothing reads \"running · quiet 28m\", and its opened row says since when" do
    withRow """{"id": "j10", "label": "Run the guitar tests", "worker": "job", "state": "running", "startedAt": 1796985720000, "stateAt": 1796985720000, "lastAt": 1796985720000, "quietSince": 1796985720000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running · quiet {last}"}}""" \a -> do
      jobStatus (start + 28.0 * minute) a `shouldEqual` "running · quiet 28m"
      line 0.0 (start + 28.0 * minute) a `shouldEqual` "Running · quiet 28m"
      (times 0.0 (start + 28.0 * minute) a).quiet `shouldEqual` Just "since 10:42 AM · 28m"
  it "to-do #994: a sleep job reads \"Timer · 12 min left\", counting down from its end, at least 1 min" do
    withRow """{"id": "t1", "label": "Timer", "worker": "job", "state": "running", "startedAt": 1796985720000, "timerEnd": 1796987220000, "show": {"group": "working", "kind": "working", "tone": "grey", "line": "Timer · {timer} left", "step": false}}""" \a -> do
      line 0.0 (start + 13.0 * minute) a `shouldEqual` "Timer · 12 min left"
      line 0.0 (start + 24.5 * minute) a `shouldEqual` "Timer · 1 min left"
      line 0.0 (start + 40.0 * minute) a `shouldEqual` "Timer · 1 min left"
      jobStatus (start + 13.0 * minute) a `shouldEqual` "12 min left"
  it "a steps row that works but does not tick: 'last step checked off 12m ago'; all ticked: an open bar (to-dos #313, #324)" do
    withRow """{"id": "s1", "state": "running", "startedAt": 1796985720000, "lastAt": 1796986920000, "tickAt": 1796985720000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working · last step checked off {tick} ago", "bar": {"done": 1, "total": 5}}}""" \a -> do
      line 0.0 (start + 12.0 * minute) a `shouldEqual` "Working · last step checked off 12m ago"
      a.show.bar `shouldEqual` Just { done: 1.0, total: 5.0, open: false }
    withRow """{"id": "s2", "state": "running", "startedAt": 1796985720000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Steps done · finishing up", "bar": {"done": 4, "total": 4, "open": true}}}""" \a ->
      a.show.bar `shouldEqual` Just { done: 4.0, total: 4.0, open: true }
  it "no start known: no times" do
    withRow """{"id": "x", "state": "running"}""" \a -> (times 0.0 start a).started `shouldEqual` ""
  it "full text is the weekday, date and 12-hour time" do
    fullText 0.0 1796893500000.0 `shouldEqual` "Thu Dec 10 2026, 9:05 AM"
