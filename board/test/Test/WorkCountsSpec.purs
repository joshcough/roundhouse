-- | The Work tab's counts (docs/plans/2026-12-15-lanes-and-counts.md, part 2): the headline counts agents only
-- | ("Now · 4 agents · 1 needs you"), the kinds are filters in the Filter menu with a number only when it says something, and
-- | Finished carries no number. Every number is the bridge's (GET /v1/agents `counts.now`); an older bridge keeps the
-- | old text.
module Test.WorkCountsSpec where

import Prelude

import Bridge.Types.Agent (AgentCounts, NowCounts, decodeAgentsPage)
import Bridge.Types.Watcher (Watcher, decodeWatchers)
import Component.AgentsHelpers (WorkView, filtersSummary, finishedLine, kindPill, nowParts, thousands)
import Component.AgentsPanel as AgentsPanel
import Component.Refs (refCtx)
import Data.Array (elem)
import Data.Traversable (traverse)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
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

spec :: Spec Unit
spec = describe "the Work tab's counts" do
  it "the headline: agents only; needs you and queued only above 0; idle when nothing is live" do
    map _.text (nowParts c0) `shouldEqual` [ "4 agents" ]
    map _.text (nowParts c0 { agents = 1, needsYou = 1, queued = 2 }) `shouldEqual` [ "1 agent", "1 needs you", "2 queued" ]
    map (\x -> x.key <> ":" <> x.tone) (nowParts c0 { needsYou = 2 }) `shouldEqual` [ "agents:", "needsYou:orange" ]
    map _.text (nowParts c0 { needsYou = 2 }) `shouldEqual` [ "4 agents", "2 need you" ]
    map _.text (nowParts c0 { agents = 0 }) `shouldEqual` [ "idle" ] -- jobs and services alone are not "now"
    map _.text (nowParts c0 { agents = 0, needsYou = 1 }) `shouldEqual` [ "1 needs you" ]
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
  it "the panel: \"Now · 4 agents · 1 needs you\", \"Finished\" with no number, the kinds in the Filter menu" do
    let f = htmlFacts (AgentsPanel.renderWithFilters true [] (watchers "ok") (props "now" (counts c0 { needsYou = 1 })))
    for' [ "text=Now", "testid=ai.agents.now.agents", "text=4 agents", "testid=ai.agents.now.needsYou", "text=1 needs you", "text=Finished", "text=Filter", "text=Jobs", "text=2", "testid=ai.agents.services.dot.ok", "testid=ai.agents.watchers.dot.ok" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    for' [ "text=Finished 1627", "text=Now 0", "text=Show:", "testid=ai.agents.kind.agent.n", "testid=ai.agents.finished.line" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
    let g = htmlFacts (AgentsPanel.render [] (props "finished" (counts c0)))
    elem "text=Today: 12 agents finished · All time: 1,627 agents and jobs" g `shouldEqual` true
  it "to-do #2463: one Filter button at every width: the menu shut until pressed, a red dot with words while a watcher fails" do
    filtersSummary false [] `shouldEqual` "Now · everything shown"
    filtersSummary true [] `shouldEqual` "Finished · everything shown"
    filtersSummary false [ "job", "service" ] `shouldEqual` "Now · only agents, watchers"
    let shut = htmlFacts (AgentsPanel.renderWithFilters false [] (watchers "error") (props "now" (counts c0)))
    for' [ "testid=ai.agents.bar", "testid=ai.agents.tab.running", "testid=ai.agents.tab.finished", "testid=ai.agents.filters.toggle", "text=Filter", "testid=ai.agents.filters.alarm", "text=1 watcher failing", "testid=ai.agents.filters.dot.error" ] \x -> { x, has: elem x shut } `shouldEqual` { x, has: true }
    for' [ "testid=ai.agents.filters.body", "testid=ai.agents.filters.backdrop", "testid=ai.agents.kind.watcher", "testid=ai.agents.filters.hidden", "text=Show:" ] \x -> { x, has: elem x shut } `shouldEqual` { x, has: false }
    let fine = htmlFacts (AgentsPanel.renderWithFilters false [] (watchers "ok") (props "now" (counts c0)))
    for' [ "testid=ai.agents.filters.alarm", "testid=ai.agents.filters.dot.error", "testid=ai.agents.filters.dot.ok" ] \x -> { x, has: elem x fine } `shouldEqual` { x, has: false }
    let down = htmlFacts (AgentsPanel.renderWithFilters false [] (watchers "ok") (props "now" (counts c0 { servicesDown = 1 })))
    for' [ "text=1 service down", "testid=ai.agents.filters.dot.error" ] \x -> { x, has: elem x down } `shouldEqual` { x, has: true }
  it "to-do #2463: the Filter menu open: the four kinds as checkboxes, on ones ticked; the button counts the hidden kinds" do
    let p = props "now" (counts c0)
    let open = htmlFacts (AgentsPanel.renderWithFilters true [] (watchers "ok") (p { work = work { kindsOff = [ "job", "service" ] } }))
    for' [ "testid=ai.agents.filters.body", "testid=ai.agents.filters.backdrop", "testid=ai.agents.kind.agent", "testid=ai.agents.kind.job", "testid=ai.agents.kind.service", "testid=ai.agents.kind.watcher", "testid=ai.agents.kind.agent.mark", "testid=ai.agents.kind.watcher.mark", "testid=ai.agents.filters.hidden", "text=2" ] \x -> { x, has: elem x open } `shouldEqual` { x, has: true }
    for' [ "testid=ai.agents.kind.job.mark", "testid=ai.agents.kind.service.mark" ] \x -> { x, has: elem x open } `shouldEqual` { x, has: false }
    let last = htmlFacts (AgentsPanel.renderWithFilters true [] (watchers "ok") (p { work = work { kindsOff = [ "job", "service", "watcher" ] } }))
    for' [ "testid=ai.agents.filters.last", "text=One kind always stays shown." ] \x -> { x, has: elem x last } `shouldEqual` { x, has: true }
    let empty = htmlFacts (AgentsPanel.renderWithFilters false [] [] (p { work = work { kindsOff = [ "agent" ] } }))
    elem "text=Nothing working. Filter hides agents." empty `shouldEqual` true
    let none = htmlFacts (AgentsPanel.renderWithFilters false [] (watchers "ok") p)
    elem "testid=ai.agents.filters.hidden" none `shouldEqual` false
  it "an older bridge: the old headline and numbers" do
    let f = htmlFacts (AgentsPanel.render [] (props "now" Nothing))
    for' [ "text=Now 0", "text=Finished 1627" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    elem "testid=ai.agents.now.agents" f `shouldEqual` false
  it "decodes counts.now; a page without it is an older bridge" do
    let page s = parse s >>= decodeAgentsPage >>= _.counts
    (page """{"last": 1, "agents": [], "counts": {"finished": 2, "finishedAll": 3, "finishedToday": 1, "now": {"agents": 4, "queued": 1, "needsYou": 2, "jobsOwn": 3, "jobsUnder": 5, "services": 6, "servicesDown": 1}}}""")
      `shouldEqual` Just { finished: 2, finishedAll: 3, finishedToday: Just 1, now: Just { agents: 4, queued: 1, needsYou: 2, jobsOwn: 3, jobsUnder: 5, services: 6, servicesDown: 1 } }
    (page """{"last": 1, "agents": [], "counts": {"finished": 2, "finishedAll": 3}}""") `shouldEqual` Just { finished: 2, finishedAll: 3, finishedToday: Nothing, now: Nothing }
  where
  for' xs f = void (traverse f xs)
