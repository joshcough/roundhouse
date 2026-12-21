-- | Issue #434 (#1980, #1984): a worker the coordinator sent back shows which step it is on. ✓ only on a ticked step, a
-- | turning "in progress" ring on the first unticked step of a running row, ○ on the ones waiting, and the line
-- | "Sent back <time>: <why>" under its status; its opened card lists the earlier run's steps apart.
module Test.SendBackSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (WorkView, currentStep, sentBackLine, stepMarkNow)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Data.Array (catMaybes, elem, filter, mapWithIndex)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), stripPrefix)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

steps :: String
steps = """, "steps": [{"text": "Fix the lint error.", "done": true}, {"text": "Push it.", "done": false}, {"text": "Record it in live.", "done": false}]"""

sentBack :: String
sentBack = """, "sentBack": {"at": 0, "why": "CI failed on the lint step: fix it."}, "report": "Done. PR open.", "pastRuns": [{"endedAt": 0, "steps": [{"text": "Build it.", "done": true}, {"text": "GitHub's tests and merge.", "done": false}]}]"""

row :: String -> String -> String -> Maybe Agent
row id state extra = parse ("""{"id": """ <> show id <> """, "label": "Scroll fix", "state": """ <> show state <> """, "worker": "agent", "startedAt": 0, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Step 2 of 3", "step": false}""" <> extra <> "}") >>= decodeAgent

props :: Array Agent -> Array String -> AgentsPanel.Props
props agents open =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now: 0.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open, images: M.empty, zoomed: [], changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

marks :: Agent -> Array String
marks a = mapWithIndex (\i st -> (stepMarkNow (currentStep a == Just i) st).label) a.steps

spec :: Spec Unit
spec = describe "A sent-back worker's card says which step it is on (issue #434)" do
  it "running: ✓ done, in progress on the first unticked step, waiting after it; never in progress on a finished or paused row" do
    map marks (catMaybes [ row "w1" "running" steps ]) `shouldEqual` [ [ "done", "in progress", "waiting" ] ]
    map marks (catMaybes [ row "w1" "waiting" steps ]) `shouldEqual` [ [ "done", "in progress", "waiting" ] ]
    map marks (catMaybes [ row "w1" "paused" steps, row "w2" "queued" steps ]) `shouldEqual` [ [ "done", "waiting", "waiting" ], [ "done", "waiting", "waiting" ] ]
  it "the sent-back line names when and why; none when it was never sent back" do
    map (sentBackLine 0.0 0.0) (catMaybes [ row "w1" "running" (steps <> sentBack), row "w2" "running" steps ])
      `shouldEqual` [ Just "Sent back by Claude 12:00 AM: CI failed on the lint step: fix it.", Nothing ]
  it "the card draws the line closed, and opened the ring on the step it is on and the earlier run's steps apart" do
    let
      rows = catMaybes [ row "w1" "running" (steps <> sentBack) ]
      closed = htmlFacts (AgentsPanel.render [] (props rows []))
      opened = htmlFacts (AgentsPanel.render [] (props rows [ "w1" ]))
      texts f = catMaybes (map (stripPrefix (Pattern "text=")) f)
    elem "testid=ai.agents.sentBack.w1" closed `shouldEqual` true
    elem "Sent back by Claude 12:00 AM: CI failed on the lint step: fix it." (texts closed) `shouldEqual` true
    map (\x -> elem x opened) [ "testid=ai.agents.stepNow.w1", "testid=ai.agents.pastSteps.w1", "text=Before it was sent back", "text= · in progress", "text= · not finished", "text=Report before it was sent back" ]
      `shouldEqual` [ true, true, true, true, true, true ]
    filter (_ == "testid=ai.agents.stepNow.w1") opened `shouldEqual` [ "testid=ai.agents.stepNow.w1" ]
