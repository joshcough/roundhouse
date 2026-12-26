-- | Story #306: Show output on an agent's Work row. An opened agent row the bridge can read (`output: true`) has a
-- | Show output button and nothing else until it is tapped (AC1); the tap reads GET /v1/agents/<id>/output; the answer
-- | shows its messages and tools as text with Refresh and Hide (AC2); a failed read is one plain line (AC4). A job row,
-- | and an agent row the bridge cannot read, have no button.
module Test.AgentOutputSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (agentOutput)
import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.AgentOutput (OutputView(..), decodeAgentOutput, outputFail)
import Component.AgentsHelpers (WorkView)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Data.Array (catMaybes, elem)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), isNothing)
import Data.Tuple (Tuple(..), snd)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

row :: String -> String -> String -> Maybe Agent
row id worker extra = parse ("""{"id": """ <> show id <> """, "label": "Fix the form", "state": "running", "worker": """ <> show worker <> """, "startedAt": 0, "show": {"group": "working", "kind": "working", "tone": "blue", "line": "Working", "step": false}""" <> extra <> "}") >>= decodeAgent

props :: Array Agent -> Array String -> Map String OutputView -> AgentsPanel.Props
props agents open outputs =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now: 0.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open, images: M.empty, changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs, diffDrafts: M.empty, changeOne: "MR" }

facts :: Array Agent -> Array String -> Map String OutputView -> Array String
facts agents open outputs = htmlFacts (AgentsPanel.render [] (props agents (open <> map ("more:" <> _) open) outputs))

has :: Array String -> String -> Boolean
has f x = elem x f

answer :: Maybe OutputView
answer = OutputShown <$> (parse """{"id": "a1", "readAt": 0, "items": [{"kind": "text", "text": "Starting on the form.", "at": 0}, {"kind": "tool", "tool": "Edit", "text": "src/Form.purs", "at": 0}, {"kind": "tool", "tool": "Bash", "text": "npm test", "at": 0}, {"kind": "weird", "text": "dropped"}]}""" >>= decodeAgentOutput)

spec :: Spec Unit
spec = describe "Show output on an agent row (story #306)" do
  it "AC1: an opened agent row the bridge can read has Show output and nothing read; closed, a job, or unreadable: no button" do
    let
      rows = catMaybes [ row "a1" "agent" """, "output": true""", row "a2" "agent" "", row "j1" "job" """, "output": true""" ]
      f = facts rows [ "a1", "a2", "j1" ] M.empty
      closed = facts rows [] M.empty
    map (has f) [ "testid=ai.agents.output.show.a1", "text=Show output", "testid=ai.agents.output.list.a1", "testid=ai.agents.output.show.a2", "testid=ai.agents.output.show.j1" ] `shouldEqual` [ true, true, false, false, false ]
    has closed "testid=ai.agents.output.show.a1" `shouldEqual` false
  it "the tap reads GET ../v1/agents/<id>/output, once" do
    let w = snd (runMock (world []) (agentOutput "a1"))
    w.calls `shouldEqual` [ "GET ../v1/agents/a1/output" ]
  it "AC2: the answer shows its messages and tools as text, with Refresh and Hide; an unknown item kind is dropped" do
    let
      rows = catMaybes [ row "a1" "agent" """, "output": true""" ]
      f = facts rows [ "a1" ] (maybe' answer)
    map (has f) [ "testid=ai.agents.output.list.a1", "text=Starting on the form.", "text=Edit", "text=src/Form.purs", "text=npm test", "text=dropped", "testid=ai.agents.output.refresh.a1", "testid=ai.agents.output.hide.a1", "testid=ai.agents.output.show.a1" ] `shouldEqual` [ true, true, true, true, true, false, true, true, false ]
  it "a Refresh keeps the last answer on screen and says so; a first read says Loading" do
    let
      rows = catMaybes [ row "a1" "agent" """, "output": true""" ]
      again = case answer of
        Just (OutputShown o) -> M.singleton "a1" (OutputLoading (Just o))
        _ -> M.empty
      first = facts rows [ "a1" ] (M.singleton "a1" (OutputLoading Nothing))
    map (has (facts rows [ "a1" ] again)) [ "text=Starting on the form.", "text=Refreshing..." ] `shouldEqual` [ true, true ]
    has first "text=Loading..." `shouldEqual` true
  it "AC4: a failed read is one plain line with Try again, never garbage" do
    let
      rows = catMaybes [ row "a1" "agent" """, "output": true""" ]
      f = facts rows [ "a1" ] (M.singleton "a1" (OutputFailed outputFail Nothing))
    map (has f) [ "testid=ai.agents.output.fail.a1", "text=Can't read this agent's output.", "testid=ai.agents.output.retry.a1", "testid=ai.agents.output.list.a1" ] `shouldEqual` [ true, true, true, false ]
    isNothing (parse "[1, 2]" >>= decodeAgentOutput) `shouldEqual` true
  it "a failed Refresh keeps the last answer on screen, with the plain line beside it" do
    let
      rows = catMaybes [ row "a1" "agent" """, "output": true""" ]
      kept = case answer of
        Just (OutputShown o) -> M.singleton "a1" (OutputFailed outputFail (Just o))
        _ -> M.empty
    map (has (facts rows [ "a1" ] kept)) [ "text=Starting on the form.", "testid=ai.agents.output.fail.a1", "text=Showing the last read.", "testid=ai.agents.output.refresh.a1" ] `shouldEqual` [ true, true, true, true ]
  where
  maybe' = case _ of
    Just v -> M.fromFoldable [ Tuple "a1" v ]
    Nothing -> M.empty
