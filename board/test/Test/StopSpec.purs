-- | Story #151: Stop on a running or paused agent row. The bridge says which rows take it (`actions` has "stop") and what
-- | an open or lapsed request says (`request`); the board draws Stop on its own line under the row (a touch screen has no
-- | hover bar), asks once in the row, and posts {stop: true} to the row's /wrong route once.
module Test.StopSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (stopOrphan)
import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (WorkView, stopAsked, stoppable)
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
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [] }

agent :: String -> String -> String -> Maybe Agent
agent id state extra = parse ("""{"id": """ <> show id <> """, "label": "Scroll fix", "state": """ <> show state <> """, "worker": "agent", "startedAt": 0, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": false}""" <> extra <> "}") >>= decodeAgent

props :: Array Agent -> Maybe String -> AgentsPanel.Props
props agents stopAsk =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, counts: Nothing, olderMore: false, now: 0.0, tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open: [], images: M.empty, zoomed: [], changes: [], todos: [], wrongAsk: Nothing, stopAsk, wrongSending: [], wrongNote: Nothing, stories: M.empty }

spec :: Spec Unit
spec = describe "Stop on an agent row (story #151)" do
  it "offered only where the bridge serves it, and not while a stop request is open; a lapsed one may be asked again" do
    let
      pending = """, "actions": ["pause", "stop"], "request": {"action": "stop", "lapsed": false, "line": "Stop requested · waiting for Claude"}"""
      lapsed = """, "actions": ["pause", "stop"], "request": {"action": "stop", "lapsed": true, "line": "Stop request not answered in 10 min · tap Stop to ask again"}"""
    map (map stoppable) [ agent "w1" "running" """, "actions": ["pause", "stop"]""", agent "w1" "paused" """, "actions": ["resume", "stop"]""", agent "w1" "queued" """, "actions": []""", agent "w1" "running" "", agent "a/b" "running" """, "actions": ["stop"]""" ]
      `shouldEqual` [ Just true, Just true, Just false, Just false, Just false ]
    map (map stoppable) [ agent "w1" "running" pending, agent "w1" "running" lapsed ] `shouldEqual` [ Just false, Just true ]
    map (map stopAsked) [ agent "w1" "running" pending, agent "w1" "running" lapsed ] `shouldEqual` [ Just true, Just false ]
  it "the closed row shows Stop and the bridge's request line; Stop asks in the row before anything is sent" do
    let
      rows = catMaybes [ agent "w1" "running" """, "actions": ["pause", "stop"]""", agent "w2" "running" """, "actions": ["stop"], "request": {"action": "stop", "lapsed": false, "line": "Stop requested · waiting for Claude"}""" ]
      f = htmlFacts (AgentsPanel.render [] (props rows Nothing))
    map (\x -> { x, has: elem x f }) [ "testid=ai.agents.stop.w1", "text=Stop", "testid=ai.agents.request.w2", "text=Stop requested · waiting for Claude", "testid=ai.agents.stop.w2", "testid=ai.agents.stop.ask.w1" ]
      `shouldEqual` [ { x: "testid=ai.agents.stop.w1", has: true }, { x: "text=Stop", has: true }, { x: "testid=ai.agents.request.w2", has: true }, { x: "text=Stop requested · waiting for Claude", has: true }, { x: "testid=ai.agents.stop.w2", has: false }, { x: "testid=ai.agents.stop.ask.w1", has: false } ]
    let g = htmlFacts (AgentsPanel.render [] (props rows (Just "w1")))
    map (\x -> { x, has: elem x g }) [ "testid=ai.agents.stop.ask.w1", "text=Stop this agent? Claude is asked to stop it, and the row says when it has.", "testid=ai.agents.stop.confirm.w1", "testid=ai.agents.stop.cancel.w1" ]
      `shouldEqual` [ { x: "testid=ai.agents.stop.ask.w1", has: true }, { x: "text=Stop this agent? Claude is asked to stop it, and the row says when it has.", has: true }, { x: "testid=ai.agents.stop.confirm.w1", has: true }, { x: "testid=ai.agents.stop.cancel.w1", has: true } ]
  it "Stop it posts {stop: true} once to the row's /wrong route" do
    let w = snd (runMock (world []) (stopOrphan "w1"))
    w.calls `shouldEqual` [ "POST ../v1/agents/w1/wrong" ]
    map stringify w.posted `shouldEqual` [ "{\"stop\":true}" ]
