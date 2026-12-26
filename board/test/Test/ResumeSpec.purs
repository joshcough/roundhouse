-- | To-do #925: a paused agent row says "Paused until you resume it.", so it offers Resume (the bridge serves "resume" in
-- | `actions`); one tap posts {resume: true} to the row's /wrong route, the same guarded path as Stop. "Stop it" is the
-- | style guide's red Destructive button. The Work panel says every time one way ("9:22 AM", "Yesterday 9:22 PM").
module Test.ResumeSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (resumeAgent)
import Bridge.Types.Agent (Agent, decodeAgent)
import Component.Action (Action)
import Component.AgentsHelpers (WorkView, line, resumable, times)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Data.Argonaut.Core (stringify)
import Data.Array (catMaybes, elem)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains, split)
import Data.Tuple (snd)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

foreign import classOfImpl :: forall w. String -> HH.HTML w Action -> String
foreign import disabledOfImpl :: forall w. String -> HH.HTML w Action -> Boolean

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

paused :: String -> String -> Maybe Agent
paused id extra = parse ("""{"id": """ <> show id <> """, "label": "Scroll fix", "state": "paused", "worker": "agent", "startedAt": 0, "show": {"group": "idle", "kind": "paused", "tone": "grey", "line": "Paused until you resume it.", "step": false}""" <> extra <> "}") >>= decodeAgent

props :: Array Agent -> Maybe String -> Array String -> AgentsPanel.Props
props agents stopAsk resumeSending =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now: 0.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open: [ "w1", "w2", "w3" ], images: M.empty, changes: [], todos: [], wrongAsk: Nothing, stopAsk, wrongSending: [], resumeSending, wrongNote: Nothing, stories: M.empty, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

classes :: String -> HH.HTML Unit Action -> Array String
classes id h = split (Pattern " ") (classOfImpl id h)

spec :: Spec Unit
spec = describe "Resume on a paused agent row, a red Stop it, one time format (to-do #925)" do
  it "Resume is offered where the bridge serves it, and not while a resume request is open; a lapsed one may be asked again" do
    let
      open = """, "actions": ["resume", "stop"], "request": {"action": "resume", "lapsed": false, "line": "Resume requested · waiting for Claude"}"""
      lapsed = """, "actions": ["resume", "stop"], "request": {"action": "resume", "lapsed": true, "line": "Resume request not answered in 10 min · tap Resume to ask again"}"""
    map (map resumable) [ paused "w1" """, "actions": ["resume", "stop"]""", paused "w1" """, "actions": ["stop"]""", paused "w1" "", paused "a/b" """, "actions": ["resume"]""", paused "w1" open, paused "w1" lapsed ]
      `shouldEqual` [ Just true, Just false, Just false, Just false, Just false, Just true ]
  it "the opened paused row shows Resume beside Stop; while it sends or waits it reads Resuming... and cannot be tapped again" do
    let
      rows = catMaybes [ paused "w1" """, "actions": ["resume", "stop"]""", paused "w2" """, "actions": ["resume", "stop"], "request": {"action": "resume", "lapsed": false, "line": "Resume requested · waiting for Claude"}""" ]
      f = htmlFacts (AgentsPanel.render [] (props rows Nothing []))
    map (\x -> { x, has: elem x f }) [ "testid=ai.agents.resume.w1", "text=Resume", "testid=ai.agents.stop.w1", "testid=ai.agents.resume.w2", "text=Resume requested · waiting for Claude" ]
      `shouldEqual` map (\x -> { x, has: true }) [ "testid=ai.agents.resume.w1", "text=Resume", "testid=ai.agents.stop.w1", "testid=ai.agents.resume.w2", "text=Resume requested · waiting for Claude" ]
    elem "text=Resuming..." f `shouldEqual` true -- an open request keeps its button, disabled (style guide: shown, never hidden)
    let g = htmlFacts (AgentsPanel.render [] (props rows Nothing [ "w1" ]))
    [ elem "text=Resuming..." g, elem "text=Stop" g ] `shouldEqual` [ true, true ]
  it "while one request is open the other button is shown but disabled: a second tap never replaces the first" do
    let
      rows = catMaybes [ paused "w3" """, "actions": ["resume", "stop"], "request": {"action": "stop", "lapsed": false, "line": "Stop requested · waiting for Claude"}""" ]
      f = htmlFacts (AgentsPanel.render [] (props rows Nothing []))
      h = AgentsPanel.render [] (props rows Nothing [])
    [ elem "testid=ai.agents.resume.w3" f, elem "text=Resume" f, elem "text=Stopping..." f ] `shouldEqual` [ true, true, true ]
    [ disabledOfImpl "ai.agents.resume.w3" h, disabledOfImpl "ai.agents.stop.w3" h ] `shouldEqual` [ true, true ]
  it "Resume posts {resume: true} once to the row's /wrong route (the guarded path Stop uses)" do
    let w = snd (runMock (world []) (resumeAgent "w1"))
    w.calls `shouldEqual` [ "POST ../v1/agents/w1/wrong" ]
    map stringify w.posted `shouldEqual` [ "{\"resume\":true}" ]
  it "Stop it is the style guide's Destructive button; Cancel stays Secondary" do
    let
      rows = catMaybes [ paused "w1" """, "actions": ["resume", "stop"]""" ]
      h = AgentsPanel.render [] (props rows (Just "w1") [])
    [ elem "destructive" (classes "ai.agents.stop.confirm.w1" h), elem "send" (classes "ai.agents.stop.confirm.w1" h), elem "chip" (classes "ai.agents.stop.cancel.w1" h) ]
      `shouldEqual` [ true, false, true ]
  it "a finished row's end time reads like its start time: 12-hour clock, no \"Today\"" do
    -- 2026-12-11 09:19 UTC start, 09:22 end; tz 0
    let
      start = 1796980740000.0
      j = """{"id": "f1", "state": "done", "startedAt": 1796980740000, "endedAt": 1796980920000, "finishedAt": 1796980920000, "show": {"group": "finished", "kind": "done", "tone": "grey", "line": "Done · {when}"}}"""
    case parse j >>= decodeAgent of
      Nothing -> [ "decodes" ] `shouldEqual` [ "does not" ]
      Just a -> do
        [ line 0.0 (start + 600000.0) a, (times 0.0 (start + 600000.0) a).started ] `shouldEqual` [ "Done · 9:22 AM", "9:19 AM" ]
        line 0.0 (start + 86400000.0) a `shouldEqual` "Done · Yesterday 9:22 AM"
        line 0.0 (start + 8.0 * 86400000.0) a `shouldEqual` "Done · Dec 11 9:22 AM"
        contains (Pattern "Today") (line 0.0 (start + 600000.0) a) `shouldEqual` false
