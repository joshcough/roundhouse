-- | The Work tab's counts (docs/plans/2026-12-15-lanes-and-counts.md, part 2; to-do #3324): "Now 5" counts the agents one
-- | sees and nothing else, the kinds are filters in the Filter menu with a number only when it says something, and Done
-- | carries no number.
module Test.WorkCountsSpec where

import Prelude

import Bridge.Types.Agent (AgentCounts, NowCounts, decodeAgentsPage)
import Bridge.Types.Watcher (Watcher, decodeWatchers)
import Component.AgentsHelpers (WorkView, filtersSummary, finishedLine, kindPill, thousands)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Halogen.HTML as HH
import Data.Array (elem)
import Data.Traversable (traverse)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Test.WorkTicketSpec (reviewer, storyWorker, worker)
import Utils.Json (parse)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

c0 :: NowCounts
c0 = { agents: 4, queued: 0, needsYou: 0, jobsOwn: 2, jobsUnder: 11, services: 3, servicesDown: 0 }

counts :: NowCounts -> Maybe AgentCounts
counts n = Just { finished: 1627, finishedAll: 1700, finishedToday: Just 12, now: Just n }

watchers :: String -> Array Watcher
watchers st = fromMaybe [] $ decodeWatchers <$> parse ("""{"watchers": [{"id": "a", "label": "A", "at": 1, "everySec": 120, "nextAt": 2, "state": "ok"}, {"id": "b", "label": "B", "at": 1, "everySec": 120, "nextAt": 2, "state": """" <> st <> """"}]}""")

props :: String -> Maybe AgentCounts -> AgentsPanel.Props
props tab cs =
  { refs: refCtx false [] false [], agents: [], work, tab, finished: Just 1627, scope: Nothing, counts: cs, olderMore: false, now: 0.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open: [], images: M.empty, changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

-- the lane's title row: its controls and the filter's menu (to-do #3324)
headFacts :: Boolean -> Array Watcher -> AgentsPanel.Props -> Array String
headFacts open ws p = htmlFacts (HH.div_ (AgentsPanel.headControls ph ws p <> AgentsPanel.filterMenu ph ws p))
  where
  ph = { on: false, filtersOpen: open, bgOpen: false, menu: Nothing, procs: Nothing, installs: Nothing }

spec :: Spec Unit
spec = describe "the Work tab's counts" do
  it "the pills: Agents no number; Jobs only its own jobs, nothing at 0; Services and Watchers a dot, words when wrong" do
    let pill ws c k = (\x -> { n: x.n, dot: x.dot }) (kindPill (Just c) ws work [] k)
    pill [] c0 "agent" `shouldEqual` { n: Nothing, dot: Nothing }
    pill [] c0 "job" `shouldEqual` { n: Just "2", dot: Nothing } -- not 13: the 11 under their agents are not counted
    pill [] c0 { jobsOwn = 0 } "job" `shouldEqual` { n: Nothing, dot: Nothing }
    pill [] c0 "service" `shouldEqual` { n: Nothing, dot: Just "ok" }
    pill [] c0 { servicesDown = 1 } "service" `shouldEqual` { n: Just "1 down", dot: Just "error" }
    pill [] c0 { services = 0 } "service" `shouldEqual` { n: Nothing, dot: Nothing }
    pill (watchers "ok") c0 "watcher" `shouldEqual` { n: Nothing, dot: Just "ok" }
    pill (watchers "error") c0 "watcher" `shouldEqual` { n: Just "1 failing", dot: Just "error" }
    pill (watchers "late") c0 "watcher" `shouldEqual` { n: Just "1 late", dot: Just "late" }
    pill (watchers "off") c0 "watcher" `shouldEqual` { n: Nothing, dot: Just "ok" }
    pill [] c0 "watcher" `shouldEqual` { n: Nothing, dot: Nothing }
  it "an older bridge (no counts): the row kinds keep their count of this tab's rows" do
    (kindPill Nothing [] work [] "job").n `shouldEqual` Just "0"
  it "Finished's line; thousands are grouped" do
    finishedLine (counts c0) (Just 1627) `shouldEqual` Just "Today: 12 agents finished · All time: 1,627 agents and jobs"
    finishedLine (Just { finished: 1, finishedAll: 1, finishedToday: Just 1, now: Nothing }) (Just 1) `shouldEqual` Just "Today: 1 agent finished · All time: 1 agent or job"
    finishedLine Nothing Nothing `shouldEqual` Nothing
    map thousands [ 0, 999, 1000, 1005, 1234567 ] `shouldEqual` [ "0", "999", "1,000", "1,005", "1,234,567" ]
  it "the title row (to-do #3324): \"Now 2\" the agents one sees, \"Done\", two signs whose words are spoken; a dot when one waits for him" do
    let p = (props "now" (counts c0 { needsYou = 1 })) { agents = [ worker, storyWorker, reviewer ] }
    let f = headFacts false (watchers "ok") p
    for' [ "text=Now 2", "aria-label=Now, 2 agents, 1 needs you", "testid=ai.agents.now.needsYou", "text=Done", "testid=ai.agents.expand", "aria-label=Expand all", "aria-label=Filter" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    for' [ "text=Finished", "text=Filter", "text=Expand all", "text=2 agents", "text=1 needs you" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
    for' [ "text=Now", "aria-label=Now, no agent running" ] \x -> { x, has: elem x (headFacts false [] (props "now" (counts c0))) } `shouldEqual` { x, has: true }
    elem "aria-label=Collapse all" (headFacts false [] (p { open = [ "*" ] })) `shouldEqual` true
    elem "testid=ai.agents.expand" (headFacts false [] (props "finished" (counts c0))) `shouldEqual` true -- kept (disabled), so the row never moves
    let g = htmlFacts (AgentsPanel.render [] (props "finished" (counts c0)))
    elem "text=Today: 12 agents finished · All time: 1,627 agents and jobs" g `shouldEqual` true
  it "to-do #2463: one Filter button at every width: the menu shut until pressed, a red dot with words while a watcher fails" do
    filtersSummary false [] `shouldEqual` "Now · everything shown"
    filtersSummary true [] `shouldEqual` "Done · everything shown"
    filtersSummary false [ "job", "service" ] `shouldEqual` "Now · only agents, watchers"
    let shut = headFacts false (watchers "error") (props "now" (counts c0))
    for' [ "testid=ai.agents.bar", "testid=ai.agents.tab.running", "testid=ai.agents.tab.finished", "testid=ai.agents.filters.toggle", "aria-label=Filter, 1 watcher failing", "testid=ai.agents.filters.dot.error" ] \x -> { x, has: elem x shut } `shouldEqual` { x, has: true }
    for' [ "testid=ai.agents.filters.body", "testid=ai.agents.filters.backdrop", "testid=ai.agents.kind.watcher", "testid=ai.agents.filters.hidden", "text=Show:" ] \x -> { x, has: elem x shut } `shouldEqual` { x, has: false }
    let fine = headFacts false (watchers "ok") (props "now" (counts c0))
    for' [ "testid=ai.agents.filters.dot.error", "testid=ai.agents.filters.dot.ok" ] \x -> { x, has: elem x fine } `shouldEqual` { x, has: false }
    let down = headFacts false (watchers "ok") (props "now" (counts c0 { servicesDown = 1 }))
    for' [ "aria-label=Filter, 1 service down", "testid=ai.agents.filters.dot.error" ] \x -> { x, has: elem x down } `shouldEqual` { x, has: true }
  it "to-do #2463: the Filter menu open: the four kinds as checkboxes, on ones ticked; the button counts the hidden kinds" do
    let p = props "now" (counts c0)
    let open = headFacts true (watchers "ok") (p { work = work { kindsOff = [ "job", "service" ] } })
    for' [ "testid=ai.agents.filters.body", "testid=ai.agents.filters.backdrop", "testid=ai.agents.kind.agent", "testid=ai.agents.kind.job", "testid=ai.agents.kind.service", "testid=ai.agents.kind.watcher", "testid=ai.agents.kind.agent.mark", "testid=ai.agents.kind.watcher.mark", "testid=ai.agents.filters.hidden", "text=2" ] \x -> { x, has: elem x open } `shouldEqual` { x, has: true }
    for' [ "testid=ai.agents.kind.job.mark", "testid=ai.agents.kind.service.mark" ] \x -> { x, has: elem x open } `shouldEqual` { x, has: false }
    let last = headFacts true (watchers "ok") (p { work = work { kindsOff = [ "job", "service", "watcher" ] } })
    for' [ "testid=ai.agents.filters.last", "text=One kind always stays shown." ] \x -> { x, has: elem x last } `shouldEqual` { x, has: true }
    let empty = htmlFacts (AgentsPanel.renderWithFilters false [] [] (p { work = work { kindsOff = [ "agent" ] } }))
    elem "text=Nothing working. Filter hides agents." empty `shouldEqual` true
    let none = headFacts false (watchers "ok") p
    elem "testid=ai.agents.filters.hidden" none `shouldEqual` false
  it "decodes counts.now; a page without it is an older bridge" do
    let page s = parse s >>= decodeAgentsPage >>= _.counts
    (page """{"last": 1, "agents": [], "counts": {"finished": 2, "finishedAll": 3, "finishedToday": 1, "now": {"agents": 4, "queued": 1, "needsYou": 2, "jobsOwn": 3, "jobsUnder": 5, "services": 6, "servicesDown": 1}}}""")
      `shouldEqual` Just { finished: 2, finishedAll: 3, finishedToday: Just 1, now: Just { agents: 4, queued: 1, needsYou: 2, jobsOwn: 3, jobsUnder: 5, services: 6, servicesDown: 1 } }
    (page """{"last": 1, "agents": [], "counts": {"finished": 2, "finishedAll": 3}}""") `shouldEqual` Just { finished: 2, finishedAll: 3, finishedToday: Nothing, now: Nothing }
  where
  for' xs f = void (traverse f xs)
