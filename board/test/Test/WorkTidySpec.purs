-- | To-do #932: the Work panel's older rough edges, found by a first-time reviewer. A paused agent has its own "Paused"
-- | group (it sat under "Not started" saying "started 9:49 AM"); an agent that just left Now says where it went ("Just
-- | finished" with Show in Finished); the model and its ▾ never break apart, nor does a time; the Finished search box's
-- | words fit a phone; Finished's line says what it counts; every time in the shared fixture reads the board's one way.
module Test.WorkTidySpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent, decodeAgentsPage)
import Component.Action (Action)
import Bridge.Types.Watcher (decodeBridgeHost)
import Component.AgentsHelpers (WorkView, chevText, endedText, finishedRows, sentenceParts, finishedLine, groupOf, groups, jobStatus, justFinished, line, searchHint, stepParts)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Data.Array (elem, filter, length, mapMaybe, zip)
import Data.Argonaut.Core (Json, toArray, toObject, toNumber, toString, stringify)
import Data.Foldable (for_)
import Data.Int as Int
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains)
import Data.String as S
import Data.Tuple (Tuple(..), fst)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Halogen.HTML as HH
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

foreign import textsUnderImpl :: forall w. String -> HH.HTML w Action -> Array String

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

minute :: Number
minute = 60000.0

-- 2026-12-11 10:42 UTC; tz 0
now :: Number
now = 1796985720000.0

agent :: String -> Maybe Agent
agent s = parse s >>= decodeAgent

pausedRow :: Maybe Agent
pausedRow = agent """{"id": "p1", "label": "Metronome sound pass", "model": "sonnet", "state": "paused", "worker": "agent", "startedAt": 1796985000000, "actions": ["resume", "stop"], "show": {"group": "idle", "kind": "paused", "tone": "grey", "line": "Paused until you resume it.", "step": false}}"""

queuedRow :: Maybe Agent
queuedRow = agent """{"id": "q1", "label": "Tuner icons", "model": "sonnet", "state": "queued", "worker": "agent", "startedAt": 1796985000000, "show": {"group": "idle", "kind": "queued", "tone": "grey", "line": "Waiting its turn"}}"""

stoppedRow :: String -> Number -> String -> Maybe Agent
stoppedRow id at worker = agent ("""{"id": """ <> show id <> """, "label": "Retro save import", "model": "opus", "state": "stopped", "worker": """ <> show worker <> """, "startedAt": 1796984000000, "finishedAt": """ <> show at <> """, "show": {"group": "finished", "kind": "stopped", "tone": "grey", "line": "Stopped · {when}", "step": false}}""")

workingRow :: Maybe Agent
workingRow = agent """{"id": "w1", "label": "Piano store build", "model": "claude-opus-5-5", "state": "running", "worker": "agent", "startedAt": 1796985000000, "status": "uploading build 41", "stepAt": 1796985700000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": true}}"""

props :: String -> Array Agent -> AgentsPanel.Props
props tab agents =
  { refs: refCtx false [] false [], agents, work, tab, finished: Just (length agents), scope: Nothing, counts: Just { finished: 3, finishedAll: 3, finishedToday: Just 3, now: Just { agents: 1, queued: 0, needsYou: 0, jobsOwn: 0, jobsUnder: 0, services: 0, servicesDown: 0 } }, olderMore: false, now, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open: [], images: M.empty, zoomed: [], changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, stories: M.empty, changeOne: "MR" }

rows :: Array (Maybe Agent) -> Array Agent
rows = mapMaybe identity

spec :: Spec Unit
spec = describe "Work panel tidy-ups (to-do #932)" do
  it "a paused agent is under its own Paused group; a queued one under Queued (to-do #942: as the Now tab says)" do
    map fst groups `shouldEqual` [ "working", "paused", "idle" ]
    map groupOf (rows [ pausedRow, queuedRow ]) `shouldEqual` [ "paused", "idle" ]
    let f = htmlFacts (AgentsPanel.render [] (props "now" (rows [ pausedRow ])))
    for_ [ "testid=ai.agents.group.paused", "text=Paused" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.group.idle", "text=Queued", "text=Not started" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
    let g = htmlFacts (AgentsPanel.render [] (props "now" (rows [ pausedRow, queuedRow ])))
    for_ [ "testid=ai.agents.group.paused", "testid=ai.agents.group.idle", "text=Queued" ] \x -> { x, has: elem x g } `shouldEqual` { x, has: true }
    elem "text=Not started" g `shouldEqual` false
  it "to-do #1054: no Needs a look section; a row that needs him is drawn first under Working, a wait reads plainly" do
    let
      lookRow = agent """{"id": "k1", "label": "Board row actions", "model": "opus", "state": "running", "worker": "agent", "startedAt": 1796985000000, "show": {"group": "look", "kind": "card", "tone": "orange", "line": "Waiting for your OK: Bash: git push", "step": false}}"""
      waitRow = agent """{"id": "b1", "label": "Wait for CI", "state": "running", "worker": "job", "startedAt": 1796983000000, "stateAt": 1796983000000, "show": {"group": "working", "kind": "waiting", "tone": "grey", "line": "Waiting on GitHub run 4924 · {state}", "step": false}}"""
      html = AgentsPanel.render [] (props "now" (rows [ workingRow, waitRow, lookRow ]))
      f = htmlFacts html
    map groupOf (rows [ lookRow ]) `shouldEqual` [ "working" ]
    for_ [ "text=Needs a look", "testid=ai.agents.group.look" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
    for_ [ "testid=ai.agents.group.working", "text=Working" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    map line' (rows [ waitRow ]) `shouldEqual` [ "Waiting on GitHub run 4924 · 45m" ]
    -- a job row's own status line says the same, never "stuck"
    map (jobStatus now) (rows [ waitRow ]) `shouldEqual` [ "Waiting on GitHub run 4924 · 45m" ]
    let told = agent """{"id": "b2", "label": "Wait for the log", "state": "running", "worker": "job", "startedAt": 1796983000000, "lastAt": 1796985000000, "show": {"group": "working", "kind": "stalled", "tone": "grey", "line": "Claude was told: waits on a job that already ended · {last}", "step": false}}"""
    map (jobStatus now) (rows [ told ]) `shouldEqual` [ "Claude was told: waits on a job that already ended · 12m" ]
    -- his own move first: the card row is the first row under Working
    textsUnderImpl "ai.agents.group.working" html `shouldEqual` [ "Working" ]
    (S.indexOf (Pattern "Board row actions") (S.joinWith "|" f) < S.indexOf (Pattern "Piano store build") (S.joinWith "|" f)) `shouldEqual` true
  it "to-do #942: Show older only while the bridge has finished rows this page has not loaded" do
    let
      base = props "finished" (rows [ stoppedRow "s1" (now - 20.0 * minute) "agent", workingRow ])
      has p = elem "testid=ai.agents.older" (htmlFacts (AgentsPanel.render [] p))
    has base { olderMore = true, finished = Just 1 } `shouldEqual` false
    has base { olderMore = true, finished = Just 5 } `shouldEqual` true
    has base { olderMore = true, finished = Nothing } `shouldEqual` true
    has base { olderMore = false, finished = Just 5 } `shouldEqual` false
  it "an agent that just left Now says where it went, with View and Dismiss; an older one or a job does not" do
    let all = rows [ stoppedRow "s1" (now - 2.0 * minute) "agent", stoppedRow "s2" (now - 20.0 * minute) "agent", stoppedRow "j1" (now - minute) "job", workingRow ]
    map _.id (justFinished now [] all) `shouldEqual` [ "s1" ]
    map (endedText 0.0 now) (justFinished now [] all) `shouldEqual` [ "stopped 10:40 AM" ]
    let f = htmlFacts (AgentsPanel.render [] (props "now" all))
    for_ [ "testid=ai.agents.group.justFinished", "text=Just finished", "testid=ai.agents.justFinished.s1", "testid=ai.agents.justFinished.open.s1", "text=View", "testid=ai.agents.justFinished.dismiss.s1", "text=Dismiss", "text=stopped 10:40 AM" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.justFinished.s2", "testid=ai.agents.justFinished.j1" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
    -- nothing live left: the note still shows, not "Nothing working."
    let g = htmlFacts (AgentsPanel.render [] (props "now" (rows [ stoppedRow "s1" (now - 2.0 * minute) "agent" ])))
    { note: elem "testid=ai.agents.justFinished.s1" g, empty: elem "text=Nothing working." g } `shouldEqual` { note: true, empty: false }
  it "a dismissed row (kept on the bridge) leaves Just finished at once; the others stay; it is still a Finished row" do
    let all = rows [ stoppedRow "s1" (now - 2.0 * minute) "agent", stoppedRow "s2" (now - 3.0 * minute) "agent" ]
    map _.id (justFinished now [ "s1" ] all) `shouldEqual` [ "s2" ]
    map _.id (justFinished now [ "s1", "s2" ] all) `shouldEqual` []
    let f = htmlFacts (AgentsPanel.render [] ((props "now" all) { dismissed = [ "s1" ] }))
    for_ [ "testid=ai.agents.justFinished.s2", "testid=ai.agents.justFinished.dismiss.s2" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.justFinished.s1", "testid=ai.agents.justFinished.dismiss.s1", "testid=ai.agents.justFinished.open.s1" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
    length (finishedRows all) `shouldEqual` 2
  it "the bridge serves the dismissed rows with its host; an older bridge: none" do
    map _.dismissedFinished (parse """{"host": {"id": "github", "label": "GitHub", "dismissedFinished": ["a", "b"]}}""" >>= decodeBridgeHost) `shouldEqual` Just [ "a", "b" ]
    map _.dismissedFinished (parse """{"host": {"id": "github", "label": "GitHub"}}""" >>= decodeBridgeHost) `shouldEqual` Just []
  it "more than 3 just finished: the newest 3, then how many more with Show Finished (never silently dropped)" do
    let many = rows (map (\i -> stoppedRow ("s" <> show i) (now - Int.toNumber i * minute) "agent") [ 1, 2, 3, 4, 5 ])
    length (justFinished now [] many) `shouldEqual` 5
    let f = htmlFacts (AgentsPanel.render [] (props "now" many))
    for_ [ "testid=ai.agents.justFinished.s3", "testid=ai.agents.justFinished.more", "text=2 more just finished", "text=Show Finished" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    elem "testid=ai.agents.justFinished.s4" f `shouldEqual` false
  it "a sentence's short later part (a time) is kept whole" do
    sentenceParts "Done · Yesterday 10:22 AM" `shouldEqual` [ { text: "Done", whole: false }, { text: "Yesterday 10:22 AM", whole: true } ]
    map _.whole (sentenceParts "stalled: x since 2:45 PM · Bash: git commit (its card went unanswered)") `shouldEqual` [ false, false ]
    case stoppedRow "s1" (now - 2.0 * minute) "agent" of
      Just a -> textsUnderImpl "ai.agents.finishedAt.s1" (AgentsPanel.render [] (props "finished" [ a ])) `shouldEqual` [ "Stopped", " · ", "10:40 AM" ]
      Nothing -> fail "the row does not decode"
  it "the model and its ▾ are one piece; a step's times are their own unbreakable parts" do
    textsUnderImpl "ai.agents.modelChev.w1" (AgentsPanel.render [] (props "now" (rows [ workingRow ]))) `shouldEqual` [ "claude-opus-5-5", "Details ▾" ]
  it "to-do #980: a Work row's opener ends in a word, not a bare ▾ (Details ▾ closed, Details ▴ open)" do
    chevText false `shouldEqual` "Details ▾"
    chevText true `shouldEqual` "Details ▴"
    case workingRow of
      Just a -> stepParts 0.0 now a "uploading build 41" `shouldEqual` { text: "uploading build 41", times: [ "set 10:41 AM", "just now" ] }
      Nothing -> fail "the row does not decode"
    textsUnderImpl "ai.agents.step.w1" (AgentsPanel.render [] (props "now" (rows [ workingRow ]))) `shouldEqual` [ "uploading build 41", " · ", "set 10:41 AM", " · ", "just now" ]
  it "to-do #1003: a Work row's buttons end its status line (the right column), never a line of their own; started is on that line" do
    let
      stopRow = agent """{"id": "w1", "label": "Piano store build", "model": "claude-opus-5-5", "state": "running", "worker": "agent", "startedAt": 1796985000000, "status": "uploading build 41", "stepAt": 1796985700000, "actions": ["pause", "stop"], "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": true}}"""
      stepsRow = agent """{"id": "s1", "label": "Code host", "model": "opus", "state": "running", "worker": "agent", "startedAt": 1796985000000, "actions": ["pause", "stop"], "steps": [{"text": "a", "done": true}, {"text": "b", "done": false}, {"text": "c", "done": false}], "show": {"group": "working", "kind": "working", "tone": "green", "line": "Step 2 of 3", "step": false, "bar": {"done": 1, "total": 3, "open": false}}}"""
      lookRow = agent """{"id": "k1", "label": "Board row actions", "model": "opus", "state": "running", "worker": "agent", "startedAt": 1796985000000, "actions": ["pause", "stop"], "show": {"group": "look", "kind": "refused", "tone": "orange", "line": "Refused: Bash: git push", "step": false}}"""
      html = AgentsPanel.render [] (props "now" (rows [ stopRow, stepsRow, lookRow, pausedRow, queuedRow ]))
      under id = textsUnderImpl id html
      f = htmlFacts html
    -- one status line: the sentence, the step, when it started, its buttons with its last word (the walk lists a shared
    -- separator node once)
    under "ai.agents.status.w1" `shouldEqual` [ "Working", " · ", "uploading build 41", " · ", "set 10:41 AM", " · ", "just now", "started ", "10:30 ", "AM", "Stop", "Reply" ]
    -- to-do #1957: each row ends with its Reply (drawn on a touch screen only, where the floating "↩" is not)
    under "ai.agents.buttons.w1" `shouldEqual` [ "Stop", "Reply" ]
    under "ai.agents.buttons.p1" `shouldEqual` [ "Resume", "Stop", "Reply" ]
    under "ai.agents.buttons.k1" `shouldEqual` [ "Stop", "Ask Claude", "Reply" ]
    under "ai.agents.status.q1" `shouldEqual` [ "Waiting its turn", " · ", "added ", "10:30 ", "AM", "Reply" ]
    -- a running row is three lines: its head, the status line, the progress bar
    for_ [ "testid=ai.agents.status.s1", "testid=ai.agents.progress.s1", "testid=ai.agents.buttons.s1" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    -- each button once, inside its status line (no second, separate line of them)
    length (filter (_ == "testid=ai.agents.stop.w1") f) `shouldEqual` 1
  it "to-do #1003: an opened row's Hide rows like this and This is wrong end its details' first heading line" do
    case workingRow of
      Just a -> do
        let
          html = AgentsPanel.render [] ((props "now" [ a { brief = "Do it." } ]) { open = [ "w1" ] })
        textsUnderImpl "ai.agents.detailsActions.w1" html `shouldEqual` [ "This is wrong" ]
        textsUnderImpl "ai.agents.buttons.w1" html `shouldEqual` [ "Ask Claude", "Reply" ]
      Nothing -> fail "the row does not decode"
  it "the Finished search box's words fit a phone; what it searches is in its hover" do
    (S.length searchHint.placeholder <= 22) `shouldEqual` true
    contains (Pattern "PR") searchHint.title `shouldEqual` true
    let f = htmlFacts (AgentsPanel.render [] (props "finished" (rows [ stoppedRow "s1" (now - 2.0 * minute) "agent" ])))
    elem "testid=ai.agents.search" f `shouldEqual` true
  it "Finished's line says what it counts" do
    let c n = Just { finished: n, finishedAll: n, finishedToday: Just n, now: Nothing }
    finishedLine (c 3) (Just 3) `shouldEqual` Just "Today: 3 agents finished · All time: 3 agents and jobs"
    finishedLine (c 1) (Just 1627) `shouldEqual` Just "Today: 1 agent finished · All time: 1,627 agents and jobs"
    finishedLine (c 1) (Just 1) `shouldEqual` Just "Today: 1 agent finished · All time: 1 agent or job"
  it "every finished and stalled time in the shared fixture (tests/fixtures/parity/agents.json) reads the board's one way" do
    t <- liftEffect (readTextFile UTF8 "../tests/fixtures/parity/agents.json")
    case parse t >>= toObject of
      Nothing -> fail "the fixture is not JSON"
      Just o -> do
        let
          at = fromMaybe 0.0 (O.lookup "now" o >>= toNumber)
          cases = fromMaybe [] (O.lookup "rows" o >>= toArray) <> fromMaybe [] (O.lookup "bare" o >>= toArray)
          timed = filter (\c -> any' [ "{when}", "{ship}", "{stall}" ] (lineOf c)) cases
        (length timed >= 10) `shouldEqual` true
        for_ timed \c -> do
          let what = field "what" c
          case rowOf c of
            Nothing -> fail (what <> ": the row does not decode")
            Just a -> { what, text: line 0.0 at a } `shouldEqual` { what, text: field "text" c }
  where
  field k c = fromMaybe "" (toObject c >>= O.lookup k >>= toString)
  lineOf c = fromMaybe "" (toObject c >>= O.lookup "row" >>= toObject >>= O.lookup "show" >>= toObject >>= O.lookup "line" >>= toString)

  rowOf :: Json -> Maybe Agent
  rowOf c = toObject c >>= O.lookup "row" >>= \r -> parse (stringify r) >>= decodeAgent
  any' ps s = length (filter (\p -> contains (Pattern p) s) ps) > 0

line' :: Agent -> String
line' = line 0.0 now
