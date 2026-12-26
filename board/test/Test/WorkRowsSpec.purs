-- | To-do #3293: Work's Now list as slim lines (Component.WorkRows): what a line says, what stays open across refreshes and
-- | in the expanded view (msg #3089), and how many lines fit.
module Test.WorkRowsSpec where

import Prelude

import Bridge.Types.Agent (Agent)
import Component.AgentsHelpers (ticketCards, ticketOf, tree)
import Component.AgentsPanel as AgentsPanel
import Component.WorkRows (Line, cardLines, expandKeys, isExpanded, isOpenKey, lineAlert, lineIds, nested, openIds, openRow, parentIds, plainName, progress, rowOpen, runFor, spoken, stateWord, toggleKey, toggleRow)
import Data.Array (concatMap, elem, filter, find, head, length)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), stripPrefix)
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

-- the lines the panel draws while nothing is open: the number that has to fit
drawn :: AgentsPanel.Props -> Int
drawn p = length (filter (\x -> stripPrefix (Pattern "testid=ai.agents.row.") x /= Nothing) (htmlFacts (AgentsPanel.render [] p)))

spec :: Spec Unit
spec = describe "Work's running jobs as slim lines (to-do #3293)" do
  it "one name: the worker's own, unless it is a code or the title says the same shorter" do
    plainName (Just "Weather page: show how likely rain is for every hour of the day") "Weather page: rain chance for every hour" `shouldEqual` "Weather page: rain chance for every hour"
    plainName (Just "Fix the tick") "Fix the tick in the metronome of every app" `shouldEqual` "Fix the tick"
    plainName (Just "Fix the tick") "work-rows" `shouldEqual` "Fix the tick"
    plainName (Just "Icons") "Four livelier pictures for the recipe book" `shouldEqual` "Four livelier pictures for the recipe book"
    plainName Nothing "work-rows" `shouldEqual` "work-rows"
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
    lineIds now (const false) (ticketOf rows todos) rows `shouldEqual` [ "c", "b", "a" ]
    map (length <<< nested) (lines rows) `shouldEqual` [ 0, 0, 2 ]
    drawn (props rows) `shouldEqual` 3
    for_ [ "text=2 helpers", "text=Quiet 10m", "testid=ai.agents.alert.c" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    -- none of what an opened row holds
    for_ [ "text=Reply", "text=Stop", "testid=ai.agents.opened.a", "testid=ai.agents.row.p1" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
  it "a screen reader hears the name, what is wrong, how far, its helpers and for how long" do
    let rows = [ row "a" "agent" "\"steps\": [{\"text\": \"One\", \"done\": true}, {\"text\": \"Two\"}]," green { kind = "stalled", tone = "grey" }, row "h" "agent" (of' "a") green ]
    map (spoken now rows "Icons") (head (lines rows)) `shouldEqual` Just "Icons. Stuck, no sign of life for 10m. 1 of 2 done. 1 helper. Running for 12m"
  it "nine jobs are nine lines (44 px each and 6 px between: 444 px), whatever they hold; two on one to-do add one heading" do
    let nine = map (\n -> row ("n" <> show n) "agent" "" green) [ 1, 2, 3, 4, 5, 6, 7, 8, 9 ] <> [ row "h" "agent" (of' "n1") green ]
    drawn (props nine) `shouldEqual` 9
  it "opened rows stay open while the list refreshes, in either view; expanded, a new job comes in opened and its helpers stay lines" do
    let
      a = row "a" "agent" "" green
      h = row "h" "agent" (of' "a") green
      b = row "b" "agent" "" green
      done = b { show = b.show { group = "finished", kind = "done" } }
      ks = toggleRow [ a, h ] "a" []
    openIds ks [ a, h ] `shouldEqual` [ "a" ]
    openIds ks [ b, a { rev = 9 }, h ] `shouldEqual` [ "a" ] -- a refresh with a new job: the same row is open
    toggleRow [ a, h ] "a" ks `shouldEqual` []
    isExpanded expandKeys `shouldEqual` true
    openIds expandKeys [ a, h ] `shouldEqual` [ "a" ]
    openIds expandKeys [ b, a, h ] `shouldEqual` [ "b", "a" ] -- b is new
    let shut = toggleRow [ b, a, h ] "a" expandKeys
    openIds shut [ b, a, h ] `shouldEqual` [ "b" ] -- closed by hand in the expanded view
    openIds (toggleRow [ b, a, h ] "h" shut) [ b, a, h ] `shouldEqual` [ "b", "h" ]
    openIds (toggleRow [ b, a, h ] "a" shut) [ b, a, h ] `shouldEqual` [ "b", "a" ]
    rowOpen expandKeys [ done ] done `shouldEqual` false -- a finished row only by a tap
    isOpenKey (toggleKey "ticket:todo:41" []) "ticket:todo:41" `shouldEqual` true
    -- a jump to a helper opens the job above it, once
    parentIds [ a, h ] h `shouldEqual` [ "a" ]
    openRow [ a, h ] "a" ks `shouldEqual` ks
  it "the button beside Filter says what a tap will do; the opened row has its buttons, steps, model and helpers" do
    let
      a = row "a" "agent" "\"model\": \"opus-5-6\", \"actions\": [\"stop\"], \"steps\": [{\"text\": \"Draw it\", \"done\": true}, {\"text\": \"Test it\"}], \"brief\": \"The brief\", \"commit\": {\"at\": 1796985480000, \"sha\": \"abc1234\", \"subject\": \"First part\"}," green
      p = props [ a, row "h" "agent" (of' "a") green ]
      slim = htmlFacts (AgentsPanel.render [] p)
      wide = htmlFacts (AgentsPanel.render [] (p { open = expandKeys }))
    for_ [ { f: slim, x: "text=Expand all", has: true }, { f: slim, x: "text=Collapse all", has: false }, { f: wide, x: "text=Collapse all", has: true } ] \c -> elem c.x c.f `shouldEqual` c.has
    for_ [ "testid=ai.agents.stop.a", "testid=ai.agents.sideReply.a", "testid=ai.agents.sideReply.a.voice", "testid=ai.agents.steps.a", "text=opus-5-6", "text=Last commit 4m ago: First part", "testid=ai.agents.row.h", "testid=ai.agents.moreOf.a" ] \x -> { x, has: elem x wide } `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.brief.a", "testid=ai.agents.opened.h" ] \x -> { x, has: elem x wide } `shouldEqual` { x, has: false }
    elem "testid=ai.agents.brief.a" (htmlFacts (AgentsPanel.render [] (p { open = [ "a", "more:a" ] }))) `shouldEqual` true
    -- Finished has no running rows to open
    elem "testid=ai.agents.expand" (htmlFacts (AgentsPanel.render [] (p { tab = "finished" }))) `shouldEqual` false
  it "one that just failed is a line above the running ones, red and in words, opened with the rest" do
    let
      bad = ag """{"id": "x", "label": "Nightly backup", "worker": "agent", "state": "failed", "startedAt": 1796985000000, "finishedAt": 1796985480000, "show": {"group": "finished", "kind": "failed", "tone": "red", "line": "Failed", "step": false}}"""
      p = props [ bad, row "a" "agent" "" green ]
      f = htmlFacts (AgentsPanel.render [] (p { open = expandKeys }))
    AgentsPanel.rowIds p `shouldEqual` [ "agent:x", "agent:a" ]
    for_ [ { x: "testid=ai.agents.alert.x", has: true }, { x: "text=Failed", has: true }, { x: "text=4m ago", has: true }, { x: "testid=ai.agents.justFinished.x", has: false }, { x: "testid=ai.agents.opened.x", has: true } ] \c -> { x: c.x, has: elem c.x f } `shouldEqual` c
    let o = htmlFacts (AgentsPanel.render [] (p { open = [ "x" ] }))
    find (_ == "testid=ai.agents.justFinished.dismiss.x") o `shouldEqual` Just "testid=ai.agents.justFinished.dismiss.x"
