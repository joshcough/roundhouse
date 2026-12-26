-- | To-do #3293: Work's Now list as slim lines (Component.WorkRows): what a line says, what stays open across refreshes and
-- | in the expanded view (msg #3089), and how many lines fit.
module Test.WorkRowsSpec where

import Prelude

import Bridge.Types.Agent (Agent)
import Component.AgentsHelpers (ticketCards, ticketOf, tree)
import Component.AgentsPanel as AgentsPanel
import Component.WorkRows (Line, NowWork, agentCount, cardLines, doing, expandKeys, isExpanded, isOpenKey, lineAlert, nested, nowWork, openIds, progress, revealAgent, runFor, spoken, spokenWork, stateWord, toggleAgent, toggleExpand, toggleKey, toggleWork, workAlert, workIds, workKey, workProgress, workWho)
import Data.Array (concatMap, elem, filter, head, length, range)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), joinWith, stripPrefix, stripSuffix)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Test.WorkTicketSpec (ag, props, todos)

now :: Number
now = 1796985720000.0

min' :: Number
min' = 60000.0

-- a row: its id, worker kind, extra fields (each ending in a comma), and the bridge's group, kind and tone
row :: String -> String -> String -> { group :: String, kind :: String, tone :: String } -> Agent
row id worker extra s = ag ("""{"id": """ <> show id <> """, "label": "Job number """ <> id <> """", "worker": """ <> show worker <> """, """ <> extra <> """ "state": "running", "startedAt": 1796985000000, "lastAt": 1796985120000, "show": {"group": """ <> show s.group <> """, "kind": """ <> show s.kind <> """, "tone": """ <> show s.tone <> """, "line": "Working", "step": false}}""")

green :: { group :: String, kind :: String, tone :: String }
green = { group: "working", kind: "working", tone: "green" }

of' :: String -> String
of' p = "\"parent\": \"" <> p <> "\","

lines :: Array Agent -> Array Line
lines rows = concatMap cardLines (ticketCards (ticketOf rows todos) (tree rows "working"))

alertOf :: Array Agent -> Maybe String
alertOf rows = _.text <$> (head (lines rows) >>= lineAlert now)

now' :: Array Agent -> NowWork
now' rows = nowWork now (ticketOf rows todos) (filter (\a -> a.show.group /= "finished") rows) (filter (\a -> a.show.group == "finished") rows) (const [])

-- the lines the panel draws while nothing is open: the number that has to fit
drawn :: AgentsPanel.Props -> Int
drawn p = length (filter (\x -> stripPrefix (Pattern "testid=ai.agents.row.") x /= Nothing || (stripPrefix (Pattern "testid=ai.agents.ticket.") x /= Nothing && stripSuffix (Pattern ".toggle") x /= Nothing)) (htmlFacts (AgentsPanel.render [] p)))

spec :: Spec Unit
spec = describe "Work's running jobs as slim lines (to-do #3293)" do
  it "how far: the bridge's bar, else its own steps (a waiting row is served no bar); a word where nothing is counted" do
    let steps = "\"steps\": [{\"text\": \"One\", \"done\": true}, {\"text\": \"Two\"}, {\"text\": \"Three\"}],"
    progress (row "a" "agent" steps green) `shouldEqual` Just { done: 1, total: 3 }
    progress (row "a" "agent" "" green) `shouldEqual` Nothing
    map (stateWord <<< row "a" "agent" "") [ green, green { kind = "waiting" }, green { kind = "paused", group = "idle" }, green { kind = "stalled" } ] `shouldEqual` [ "Working", "Waiting", "Paused", "Running" ]
    runFor now (row "a" "agent" "" green) `shouldEqual` "12m"
  it "what is wrong, in words: only while something is; the worst first; a helper's trouble is said on its job's line" do
    alertOf [ row "a" "agent" "" green ] `shouldEqual` Nothing
    alertOf [ row "a" "agent" "" green { kind = "stalled", tone = "grey" } ] `shouldEqual` Just "Stuck 10m"
    alertOf [ row "a" "agent" "" green { kind = "quiet", tone = "grey" } ] `shouldEqual` Just "Quiet 10m"
    alertOf [ row "a" "agent" "" { group: "look", kind: "prompt", tone: "orange" } ] `shouldEqual` Just "Needs you"
    alertOf [ row "a" "agent" "\"request\": {\"action\": \"stop\", \"lapsed\": false, \"line\": \"Stop requested\"}," green ] `shouldEqual` Just "Stopping"
    alertOf [ row "a" "agent" "" green, row "h" "agent" (of' "a") green { kind = "stalled", tone = "grey" } ] `shouldEqual` Just "Helper: stuck 10m"
    alertOf [ row "a" "agent" "" green { kind = "stalled", tone = "grey" }, row "h" "agent" (of' "a") { group: "look", kind: "card", tone: "orange" } ] `shouldEqual` Just "Helper: needs you"
    -- a quiet background job is no news while its agent works; a failed one is
    alertOf [ row "a" "agent" "" green, row "j" "job" (of' "a") green { kind = "stalled", tone = "grey" } ] `shouldEqual` Nothing
    alertOf [ row "a" "agent" "" green, row "j" "job" (of' "a" <> "\"exit\": 1,") green ] `shouldEqual` Just "Job: failed"
  it "a job with trouble comes before the rest; helpers are a count on the line and no line of their own" do
    let
      rows = [ row "a" "agent" "" green, row "p1" "agent" (of' "a") green, row "p2" "agent" (of' "p1") green, row "b" "agent" "\"todos\": [41]," green, row "c" "agent" "\"todos\": [50]," green { kind = "quiet", tone = "grey" } ]
      f = htmlFacts (AgentsPanel.render [] (props rows))
    workIds [] (now' rows) `shouldEqual` [ "ticket:todo:50", "ticket:todo:41", "agent:a" ]
    map (length <<< nested) (lines rows) `shouldEqual` [ 0, 0, 2 ]
    drawn (props rows) `shouldEqual` 3
    for_ [ "text=Quiet 10m", "testid=ai.agents.ticket.working.todo:50.alert" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    -- none of what an opened row holds
    for_ [ "text=Reply", "text=Stop", "testid=ai.agents.opened.a", "testid=ai.agents.row.p1" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
  it "a screen reader hears the name, what is wrong, how far, its helpers and for how long" do
    let rows = [ row "a" "agent" "\"steps\": [{\"text\": \"One\", \"done\": true}, {\"text\": \"Two\"}]," green { kind = "stalled", tone = "grey" }, row "h" "agent" (of' "a") green ]
    map (spoken now rows "Icons") (head (lines rows)) `shouldEqual` Just "Icons. Stuck, no sign of life for 10m. 1 of 2 done. 1 helper. Running for 12m"
  it "nine jobs are nine lines (44 px each and 6 px between: 444 px), whatever they hold; two on one to-do are one line" do
    let nine = map (\n -> row ("n" <> show n) "agent" "" green) [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] <> [ row "h" "agent" (of' "n1") green ]
    drawn (props nine) `shouldEqual` 9
  it "a story's line: the steps of all its agents, how many they are, the loudest trouble of any; one wherever they stand" do
    let
      st n m = "\"todos\": [41], \"steps\": [" <> joinWith "," (map (\i -> "{\"text\": \"S\", \"done\": " <> (if i <= n then "true}" else "false}")) (range 1 m)) <> "],"
      rows = [ row "a" "agent" (st 1 3) green, row "b" "agent" (st 2 5) green { group = "idle", kind = "paused", tone = "grey" }, row "c" "agent" (st 0 2) green { kind = "stalled", tone = "grey" } ]
      n = now' rows
    map (\w -> { k: workKey w, who: workWho w, p: workProgress w, x: _.text <$> workAlert now w }) n.work `shouldEqual` [ { k: "ticket:todo:41", who: "3 agents", p: Just { done: 3, total: 10 }, x: Just "Stuck 10m" } ]
    agentCount n.work `shouldEqual` 3
    map (spokenWork now "To-do" "Fix the tick") n.work `shouldEqual` [ "To-do: Fix the tick. Stuck, no sign of life for 10m. 3 agents. 3 of 10 steps done, all agents together. Running for 12m" ]
  it "what it is doing, in one sentence" do
    let steps = "\"steps\": [{\"text\": \"One\", \"done\": true}, {\"text\": \"Two\"}],"
    doing (row "a" "agent" steps green) `shouldEqual` "Working on step 2 of 2: Two"
    doing (row "a" "agent" steps green { kind = "stalled" }) `shouldEqual` "Silent at step 2 of 2: Two"
    doing (row "a" "agent" "" green) `shouldEqual` "Working; it gave no list of steps"
  it "opened lines stay open while the list refreshes, in either view; an agent alone on its line opens with it; Expand all opens every one" do
    let
      a = row "a" "agent" "\"todos\": [41]," green
      h = row "h" "agent" (of' "a") green
      b = row "b" "agent" "\"todos\": [41]," green
      c = row "c" "agent" "" green
      wk rs = (now' rs).work
      open ks rs = openIds ks (wk rs) rs
      ks = toggleWork (wk [ a, h ]) "ticket:todo:41" []
    open ks [ a, h ] `shouldEqual` [ "a" ]
    open ks [ c, a { rev = 9 }, h ] `shouldEqual` [ "a" ] -- a refresh with a new agent elsewhere
    open ks [ b, a, h ] `shouldEqual` [ "a" ] -- a second agent joins: the open one stays open
    isOpenKey (toggleWork (wk [ a, h ]) "ticket:todo:41" ks) "ticket:todo:41" `shouldEqual` false
    isExpanded expandKeys `shouldEqual` true
    open expandKeys [ c, a, h ] `shouldEqual` [ "c", "a" ]
    open expandKeys [ c, a, b ] `shouldEqual` [ "c", "a", "b" ]
    open (toggleExpand [ "h" ]) [ c, a, h ] `shouldEqual` [ "c", "a", "h" ] -- it shuts nothing he had opened
    toggleExpand expandKeys `shouldEqual` []
    let shut = toggleAgent [ "a", "c" ] "c" expandKeys
    open shut [ c, a ] `shouldEqual` [ "a" ] -- closed by hand in the expanded view
    open (toggleAgent [ "a", "c" ] "c" shut) [ c, a ] `shouldEqual` [ "c", "a" ]
    isOpenKey (toggleKey "ticket:todo:41" []) "ticket:todo:41" `shouldEqual` true
    -- a jump to a helper opens its line and the agent above it
    let to = revealAgent (wk [ a, b, h ]) [ a, b, h ] h []
    { line: isOpenKey to "ticket:todo:41", rows: open to [ a, b, h ] } `shouldEqual` { line: true, rows: [ "a" ] }
  it "the opened agent: what it does, its buttons, its steps under a heading that says so, model, helpers" do
    let
      a = row "a" "agent" "\"model\": \"opus-5-6\", \"actions\": [\"stop\"], \"steps\": [{\"text\": \"Draw it\", \"done\": true}, {\"text\": \"Test it\"}], \"brief\": \"The brief\", \"commit\": {\"at\": 1796985480000, \"sha\": \"abc1234\", \"subject\": \"First part\"}," green
      p = props [ a, row "h" "agent" (of' "a") green ]
      wide = htmlFacts (AgentsPanel.render [] (p { open = expandKeys }))
    for_ [ "text=Agent", "text=Working on step 2 of 2: Test it", "text=This agent is on no story or to-do.", "text=This agent's steps", "text=Its helpers", "testid=ai.agents.stop.a", "testid=ai.agents.sideReply.a", "testid=ai.agents.sideReply.a.voice", "testid=ai.agents.steps.a", "text=opus-5-6", "text=Last commit 4m ago: First part", "testid=ai.agents.row.h", "testid=ai.agents.moreOf.a" ] \x -> { x, has: elem x wide } `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.brief.a", "testid=ai.agents.opened.h" ] \x -> { x, has: elem x wide } `shouldEqual` { x, has: false }
    elem "testid=ai.agents.brief.a" (htmlFacts (AgentsPanel.render [] (p { open = [ "a", "more:a" ] }))) `shouldEqual` true
  it "one that just failed is in its story's line; on none, a line above the running ones, red and in words" do
    let
      bad t = ag ("""{"id": "x", "label": "Nightly backup", "worker": "agent", """ <> t <> """ "state": "failed", "startedAt": 1796985000000, "finishedAt": 1796985480000, "show": {"group": "finished", "kind": "failed", "tone": "red", "line": "Failed", "step": false}}""")
      a = row "a" "agent" "\"todos\": [41]," green
      p = props [ bad "", a ]
      f = htmlFacts (AgentsPanel.render [] (p { open = [ "x" ] }))
    AgentsPanel.rowIds p `shouldEqual` [ "agent:x", "ticket:todo:41" ]
    for_ [ "testid=ai.agents.alert.x", "text=Failed", "text=4m ago", "testid=ai.agents.justFinished.dismiss.x" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    elem "testid=ai.agents.justFinished.x" f `shouldEqual` false
    map (\w -> { a: length w.agents, e: length w.ended, x: _.text <$> workAlert now w }) (now' [ bad "\"todos\": [41],", a ]).work `shouldEqual` [ { a: 1, e: 1, x: Just "Failed" } ]
