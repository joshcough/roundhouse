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
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open, images: M.empty, changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now, asking }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

-- the rows are jobs: they are in the Background jobs line, which is shut until he opens it (to-do #3380)
drawnWith :: Boolean -> AgentsPanel.Props -> Array String
drawnWith bgOpen p = htmlFacts (AgentsPanel.renderPhone { on: false, filtersOpen: false, bgOpen, menu: Nothing, procs: Nothing, installs: Nothing } [] [] p)

drawn :: AgentsPanel.Props -> Array String
drawn = drawnWith true

has :: Array String -> String -> Boolean
has f x = elem x f

spec :: Spec Unit
spec = describe "❓ Ask Claude on a Work row (story #170)" do
  it "a row shows it once opened, a stuck one too" do
    let
      rows = catMaybes [ row "j1" "look" "", row "j2" "working" "" ]
      f = drawn (props rows [ "j1" ] [] 0.0)
      g = drawn (props rows [ "j2" ] [] 0.0)
    map (has f) [ "testid=ai.agents.ask.j1", "text=Ask Claude", "testid=ai.agents.ask.j2" ] `shouldEqual` [ true, true, false ]
    has g "testid=ai.agents.ask.j2" `shouldEqual` true
    -- shut, the line itself says that one needs him
    map (has (drawnWith false (props rows [ "j1" ] [] 0.0))) [ "testid=ai.agents.ask.j1", "text=1 needs you", "text=1 stuck" ] `shouldEqual` [ false, true, true ]
  it "sent: the row says so in plain text (on its way, or asked under 15 minutes ago), and Ask stays as a disabled Asked (to-do #2017); later Ask is back" do
    let
      asked = catMaybes [ row "j1" "look" """, "asked": {"at": 1000000}""" ]
      at m = drawn (props asked [ "j1" ] [] (1000000.0 + m * 60000.0))
      sending = drawn (props (catMaybes [ row "j1" "look" "" ]) [ "j1" ] [ "j1" ] 0.0)
    map (has (at 1.0)) [ "testid=ai.agents.asked.j1", "text=Asked Claude about this job · the answer comes in Chat", "testid=ai.agents.ask.j1", "testid=ai.agents.askSent.j1" ] `shouldEqual` [ true, true, false, true ]
    has sending "testid=ai.agents.asked.j1" `shouldEqual` true
    map (has (at 16.0)) [ "testid=ai.agents.asked.j1", "testid=ai.agents.ask.j1" ] `shouldEqual` [ false, true ]
  it "one tap posts {emoji: ❓} to the row's /react route" do
    let w = snd (runMock (world []) (askRow "j1"))
    w.calls `shouldEqual` [ "POST ../v1/agents/j1/react" ]
    map stringify w.posted `shouldEqual` [ "{\"emoji\":\"❓\"}" ]
