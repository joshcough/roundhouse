-- | An agent row's links (#2001): the bridge's fields decode, the MR and the waiting to-dos are joined from the other
-- | lists (never stored on the row), and only an http(s) link is offered for "Open MR".
module Test.AgentLinksSpec where

import Prelude

import Bridge.Types.Agent (decodeAgent)
import Bridge.Types.Change (decodeChange)
import Bridge.Types.Todo (decodeTodo)
import Component.AgentsHelpers (isJob, jobFailLine, jobStatus, links, nowRows, webUrl, workerTag, workRows)
import Data.Array (length, mapMaybe)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

spec :: Spec Unit
spec = describe "agent links (#2001)" do
  it "decodes the fields and joins the change and the waiting to-dos" do
    let
      one f t = case parse t >>= f of
        Just x -> [ x ]
        Nothing -> []
      changes = one decodeChange """{"id": "Org/cb!41", "ref": "!41", "title": "Agent links", "state": "merged", "url": "https://forge.example/41"}"""
        <> one decodeChange """{"id": "Org/cb!42", "ref": "!42", "title": "Bad", "state": "open", "url": "javascript:alert(1)"}"""
      todos = mapMaybe (\t -> parse t >>= decodeTodo)
        [ """{"id": 52, "title": "Test it", "waits": [{"agent": "w1", "label": "Links"}]}"""
        , """{"id": 53, "title": "By Claude id", "waits": [{"agent": "a0b1", "label": "Links"}]}"""
        , """{"id": 54, "title": "Done", "done": true, "waits": [{"agent": "w1", "label": "Links"}]}"""
        , """{"id": 55, "title": "Other", "waits": [{"agent": "w9", "label": "x"}]}"""
        ]
    case parse """{"id": "w1", "label": "Links", "branch": "agent-links", "repo": "roundhouse", "worktree": "/Users/x/wt/cb", "change": "Org/cb!41", "commits": ["abc1234"], "fromMsg": 2001, "aka": "a0b1"}""" >>= decodeAgent of
      Nothing -> fail "the row does not decode"
      Just a -> do
        [ a.branch, a.repo, a.worktree, a.change, a.aka ] `shouldEqual` [ Just "agent-links", Just "roundhouse", Just "/Users/x/wt/cb", Just "Org/cb!41", Just "a0b1" ]
        a.commits `shouldEqual` [ "abc1234" ]
        a.fromMsg `shouldEqual` Just 2001
        let l = links changes todos a
        (_.ref <$> l.change) `shouldEqual` Just "!41"
        l.mrUrl `shouldEqual` Just "https://forge.example/41"
        map _.id l.todos `shouldEqual` [ 52, 53 ]
        let bad = links changes todos (a { change = Just "Org/cb!42" })
        bad.mrUrl `shouldEqual` Nothing
        let gone = links changes todos (a { change = Just "Org/cb!99" })
        [ gone.changeId, _.id <$> gone.change ] `shouldEqual` [ Just "Org/cb!99", Nothing ]
  it "an older row without the fields still decodes, with no links" do
    case parse """{"id": "w2", "label": "Old"}""" >>= decodeAgent of
      Nothing -> fail "the old row does not decode"
      Just a -> do
        [ a.branch, a.change ] `shouldEqual` [ Nothing, Nothing ]
        a.commits `shouldEqual` []
        a.worker `shouldEqual` "agent"
        a.tail `shouldEqual` []
  it "the Work panel: a job's worker tag, last output lines and exit code decode; an unknown worker reads as an agent" do
    case parse """{"id": "bdry0001", "label": "Dry run: Cases", "worker": "job", "tail": ["1", "2", "3", "4", "5", "6"], "exit": 3}""" >>= decodeAgent of
      Nothing -> fail "the job row does not decode"
      Just a -> do
        [ a.worker, workerTag a ] `shouldEqual` [ "job", "Job" ]
        a.tail `shouldEqual` [ "1", "2", "3", "4", "5" ]
        a.exit `shouldEqual` Just 3
    map (\t -> workerTag <$> (parse t >>= decodeAgent)) [ """{"id": "w", "worker": "workflow"}""", """{"id": "x", "worker": "robot"}""", """{"id": "y", "worker": "agent", "parent": "x"}""", """{"id": "z", "worker": "job", "parent": "x"}""" ]
      `shouldEqual` [ Just "Workflow", Just "Agent", Just "Helper", Just "Job" ]
  it "a Job or Workflow row is one line: a short status (running and its elapsed time, or how it ended with its exit code); a failed one keeps its last output line" do
    let
      row t = parse t >>= decodeAgent
      now = 1000.0 + 4.0 * 60000.0
      status t = (\a -> [ show (isJob a), jobStatus now a, show (jobFailLine a) ]) <$> row t
    status """{"id": "j1", "label": "Serve the prototype on port 8765", "worker": "job", "state": "running", "startedAt": 1000, "tail": ["GET / 200", "GET /app.js 200"], "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running in the background · last output {last-ago}"}}"""
      `shouldEqual` Just [ "true", "running · 4m", "Nothing" ]
    status """{"id": "j2", "label": "Cases", "worker": "job", "state": "failed", "startedAt": 1000, "exit": 3, "tail": ["ok", "Error: no such file", ""], "show": {"group": "finished", "kind": "failed", "tone": "red", "line": "Failed: exit code 3 · {when}"}}"""
      `shouldEqual` Just [ "true", "failed · exit 3", "(Just \"Error: no such file\")" ]
    status """{"id": "j3", "label": "Build", "worker": "workflow", "state": "done", "startedAt": 1000, "exit": 0, "show": {"group": "finished", "kind": "done", "tone": "grey", "line": "Done · {when}"}}"""
      `shouldEqual` Just [ "true", "done · exit 0", "Nothing" ]
    status """{"id": "j4", "label": "Watch", "worker": "job", "state": "stopped", "startedAt": 1000, "show": {"group": "finished", "kind": "stopped", "tone": "grey", "line": "Stopped · {when}"}}"""
      `shouldEqual` Just [ "true", "stopped", "Nothing" ]
    (isJob <$> row """{"id": "w1", "label": "Piano store build", "worker": "agent"}""") `shouldEqual` Just false
  it "a Service row (runs until stopped) has its own tag and reads \"up 1h 10m\" (to-do #958)" do
    let
      row t = parse t >>= decodeAgent
      now = 1000.0 + 70.0 * 60000.0
    ((\a -> [ workerTag a, show (isJob a), jobStatus now a ]) <$> row """{"id": "s1", "label": "Run python3", "worker": "service", "state": "running", "startedAt": 1000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running"}}""")
      `shouldEqual` Just [ "Service", "true", "up 1h 10m" ]
  it "the Work lane hides system jobs unless \"Show system jobs\" is on, and Now's count leaves them out" do
    let
      rows = mapMaybe (\t -> parse t >>= decodeAgent)
        [ """{"id": "bp1", "label": "Start the MR changes poll", "worker": "service", "system": true, "state": "running", "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running"}}"""
        , """{"id": "bp2", "label": "Run python3", "worker": "service", "state": "running", "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running"}}"""
        , """{"id": "w1", "label": "Hide system jobs", "worker": "agent", "state": "running", "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working"}}"""
        ]
    map _.system rows `shouldEqual` [ true, false, false ]
    map _.id (workRows false rows) `shouldEqual` [ "bp2", "w1" ]
    map _.id (workRows true rows) `shouldEqual` [ "bp1", "bp2", "w1" ]
    [ length (nowRows (workRows false rows)), length (nowRows (workRows true rows)) ] `shouldEqual` [ 2, 3 ]
  it "only http(s) links with a host open" do
    map webUrl [ "https://forge.example/41", "http://gitlab.local/x", "javascript:alert(1)", "file:///etc/passwd", "https://", "https:///x", "demoapp://x", "https://a b/c" ]
      `shouldEqual` [ Just "https://forge.example/41", Just "http://gitlab.local/x", Nothing, Nothing, Nothing, Nothing, Nothing, Nothing ]
