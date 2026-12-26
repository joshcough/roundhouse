-- | The Work tab on a phone and what is not an agent (to-dos #2269, #3324): the stories and to-dos first; the background
-- | jobs on none of them fold into one quiet "Background jobs" line under them, at every width, each with whose it is;
-- | one with trouble is said in that line, and a page's listener is never drawn.
module Test.WorkPhoneSpec where

import Prelude

import Bridge.Types.Agent (Agent)
import Component.AgentsHelpers (workRows)
import Component.AgentsPanel as AgentsPanel
import Component.WorkRows (agentCount)
import Data.Array (elem, elemIndex, length, filter)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), fromMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Halogen.HTML as HH
import Test.ProcessesSpec (some)
import Test.ProcessesSpec as Procs
import Test.WorkTicketSpec (ag, loose, props, storyWorker, worker)

job :: String -> String -> Agent
job id kind = ag ("""{"id": """" <> id <> """", "label": "Wait """ <> id <> """", "worker": "job", "state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": """" <> kind <> """", "tone": "grey", "line": "Waiting", "step": false}}""")

-- the coordinator's three jobs (one stuck), then a worker on to-do #41 and one on story #282
rows :: Array Agent
rows = [ job "b1" "stalled", job "b2" "waiting", job "b3" "working", worker, storyWorker ]

phone :: AgentsPanel.Phone
phone = { on: true, filtersOpen: false, bgOpen: false, menu: Nothing, procs: Nothing, installs: Nothing }

at :: Array String -> String -> Int
at f x = fromMaybe (-1) (elemIndex x f)

spec :: Spec Unit
spec = describe "Work on a phone, and the background jobs (to-dos #2269, #3324)" do
  it "at every width: the to-dos and stories on top, the jobs one folded line under them; a stuck one is said in that line" do
    for_ [ true, false ] \on -> do
      let f = htmlFacts (AgentsPanel.renderPhone phone { on = on } [] [] (props rows))
      map (\x -> at f x < at f "testid=ai.agents.bg" && at f x >= 0) [ "testid=ai.agents.ticket.working.todo:41", "testid=ai.agents.ticket.working.story:acme/app#282" ] `shouldEqual` [ true, true ]
      map (\x -> elem x f) [ "text=Background jobs", "text=3", "aria-expanded=false", "text=1 stuck", "testid=ai.agents.row.b1", "testid=ai.agents.row.b2", "testid=ai.agents.row.b3" ] `shouldEqual` [ true, true, true, true, false, false, false ]
    let o = htmlFacts (AgentsPanel.renderPhone phone { bgOpen = true } [] [] (props rows))
    map (\x -> at o x > at o "testid=ai.agents.bg") [ "testid=ai.agents.row.b1", "testid=ai.agents.row.b2", "testid=ai.agents.row.b3" ] `shouldEqual` [ true, true, true ]
    -- the panel's filter has words: the line is open, so a match is never folded away
    elem "testid=ai.agents.row.b2" (htmlFacts (AgentsPanel.renderPhone phone [] [] ((props rows) { filter = "Wait" }))) `shouldEqual` true
  it "the filter has Processes and New versions; off hides the line, not what an opened story runs (#3380)" do
    let
      ph = phone { procs = Just some, filtersOpen = true }
      p = (props rows) { open = [ "ticket:todo:41" ], now = Procs.now }
      off = p { work = p.work { kindsOff = [ "process" ] } }
      own x = length (filter (_ == "testid=ai.agents.processes.of.ticket:todo:41") (htmlFacts (AgentsPanel.renderPhone ph [] [] x)))
      menu = htmlFacts (HH.div_ (AgentsPanel.filterMenu ph [] off))
      head = htmlFacts (HH.div_ (AgentsPanel.headControls ph [] off))
    map (elem "testid=ai.agents.processes") [ htmlFacts (AgentsPanel.renderPhone ph [] [] p), htmlFacts (AgentsPanel.renderPhone ph [] [] off) ] `shouldEqual` [ true, false ]
    [ own p, own off ] `shouldEqual` [ 1, 1 ]
    map (\x -> elem x menu) [ "testid=ai.agents.kind.process", "testid=ai.agents.kind.install", "testid=ai.agents.kind.process.mark", "text=1 left over" ] `shouldEqual` [ true, true, false, true ]
    -- the button says that one is hidden, and what is left over while its line is
    elem "aria-label=Filter, 1 hidden, 1 process left over" head `shouldEqual` true
  it "they are not counted as agents; an agent on no to-do is a line above them; with no job there is no such line" do
    let f = htmlFacts (AgentsPanel.renderPhone phone [] [] (props (rows <> [ loose ])))
    (at f "testid=ai.agents.row.o1" >= 0 && at f "testid=ai.agents.row.o1" < at f "testid=ai.agents.bg") `shouldEqual` true
    agentCount (AgentsPanel.nowLines (props (rows <> [ loose ]))).work `shouldEqual` 3
    elem "testid=ai.agents.bg" (htmlFacts (AgentsPanel.render [] (props [ worker ]))) `shouldEqual` false
  it "whose job it is: the main Claude's, or its agent's, which has it inside" do
    let
      mine = ag """{"id": "m1", "label": "Installing on the iPad", "worker": "job", "by": "main", "state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": false}}"""
      its = ag """{"id": "i1", "label": "Building", "worker": "job", "parent": "w1", "state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": false}}"""
      o = htmlFacts (AgentsPanel.renderPhone phone { bgOpen = true } [] [] ((props [ mine, its, worker ]) { open = [ "ticket:todo:41", "w1" ] }))
    map (\x -> elem x o) [ "text=started by Claude", "text=Its background jobs", "testid=ai.agents.jobs.w1" ] `shouldEqual` [ true, true, true ]
    (at o "text=Building" < at o "testid=ai.agents.bg") `shouldEqual` true
  it "a page's listener is never drawn, nor counted" do
    let l = ag """{"id": "l1", "label": "live updates for a page", "worker": "job", "listener": true, "state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": false}}"""
    let f = htmlFacts (AgentsPanel.renderPhone phone { bgOpen = true } [] [] (props (workRows false [ l, worker ])))
    map (\x -> elem x f) [ "testid=ai.agents.row.l1", "testid=ai.agents.bg" ] `shouldEqual` [ false, false ]
