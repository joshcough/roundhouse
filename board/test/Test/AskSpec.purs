-- | Story #170: ❓ Ask Claude on any Work row. On the row's own action line (never only on hover): a row that needs a look
-- | shows it closed, any other once opened. Sent (on its way, or the bridge's asked.at under 15 minutes old): the row says
-- | so in plain text instead. One tap posts {emoji: "❓"} to the row's /react route.
module Test.AskSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (askRow)
import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (WorkView)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Data.Argonaut.Core (stringify)
import Data.Array (catMaybes, elem)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (snd)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

row :: String -> String -> String -> Maybe Agent
row id group extra = parse ("""{"id": """ <> show id <> """, "label": "Wait for the build", "state": "running", "worker": "job", "startedAt": 0, "show": {"group": """ <> show group <> """, "kind": "stalled", "tone": "orange", "line": "Stuck: waits on a job that already ended", "step": false}""" <> extra <> "}") >>= decodeAgent

props :: Array Agent -> Array String -> Array String -> Number -> AgentsPanel.Props
props agents open asking now =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open, images: M.empty, zoomed: [], changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now, asking }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

has :: Array String -> String -> Boolean
has f x = elem x f

spec :: Spec Unit
spec = describe "❓ Ask Claude on a Work row (story #170)" do
  it "a stuck row shows it closed; another row only once opened" do
    let
      rows = catMaybes [ row "j1" "look" "", row "j2" "working" "" ]
      f = htmlFacts (AgentsPanel.render [] (props rows [] [] 0.0))
      g = htmlFacts (AgentsPanel.render [] (props rows [ "j2" ] [] 0.0))
    map (has f) [ "testid=ai.agents.ask.j1", "text=Ask Claude", "testid=ai.agents.ask.j2" ] `shouldEqual` [ true, true, false ]
    has g "testid=ai.agents.ask.j2" `shouldEqual` true
  it "sent: the row says so in plain text (on its way, or asked under 15 minutes ago), and Ask stays as a disabled Asked (to-do #2017); later Ask is back" do
    let
      asked = catMaybes [ row "j1" "look" """, "asked": {"at": 1000000}""" ]
      at m = htmlFacts (AgentsPanel.render [] (props asked [] [] (1000000.0 + m * 60000.0)))
      sending = htmlFacts (AgentsPanel.render [] (props (catMaybes [ row "j1" "look" "" ]) [] [ "j1" ] 0.0))
    map (has (at 1.0)) [ "testid=ai.agents.asked.j1", "text=Asked Claude about this job · the answer comes in Chat", "testid=ai.agents.ask.j1", "testid=ai.agents.askSent.j1" ] `shouldEqual` [ true, true, false, true ]
    has sending "testid=ai.agents.asked.j1" `shouldEqual` true
    map (has (at 16.0)) [ "testid=ai.agents.asked.j1", "testid=ai.agents.ask.j1" ] `shouldEqual` [ false, true ]
  it "one tap posts {emoji: ❓} to the row's /react route" do
    let w = snd (runMock (world []) (askRow "j1"))
    w.calls `shouldEqual` [ "POST ../v1/agents/j1/react" ]
    map stringify w.posted `shouldEqual` [ "{\"emoji\":\"❓\"}" ]
