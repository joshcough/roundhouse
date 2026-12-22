-- | Story #282 (#1473: "an outer thing, which is the ticket being worked on, and then the agents would live under that,
-- | and then jobs would live under the agents still"; plan docs/plans/2026-12-18-work-by-ticket.md): the Work column's
-- | ticket cards. Which ticket a row is on (ticketOf, each rule), the cards of a group and their order, the count and
-- | state, the fold (a row that needs him stays), the cursor's order, Other, and the Just finished tag.
module Test.WorkTicketSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Story (Story, decodeStory)
import Bridge.Types.Todo (Todo, decodeTodo)
import Bridge.Types.Jira (JiraRow)
import Component.AgentsHelpers (WorkView, jiraKnown, cardCount, cardExtra, cardState, ticketCards, finishedCards, finishedFolds, finishedIds, ticketFolded, toggleFinishedOpen, ticketIn, ticketLink, ticketName, ticketOf, ticketTitle, toggleTicketFold, tree, workIds, treeIds, visibleRows)
import Component.AgentsPanel as AgentsPanel
import Component.JiraGraph (briefTicket, dropLeadingKey, jiraWork, leadingKey, todoJiraKey)
import Component.Refs (refCtx)
import Data.Array (elem, filter, length, mapMaybe)
import Data.Foldable (for_)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), indexOf, joinWith)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

work :: WorkView
work = { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

ag :: String -> Agent
ag s = case parse s >>= decodeAgent of
  Just a -> a
  Nothing -> ag """{"id": "broken"}"""

running :: String
running = """"state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": true}"""

-- a worker on to-do #41, its reviewer (parent link only), the reviewer's job, a story worker, a row with no ticket
worker :: Agent
worker = ag ("""{"id": "w1", "label": "Build it", "worker": "agent", "todos": [41], """ <> running <> "}")

reviewer :: Agent
reviewer = ag ("""{"id": "r1", "label": "Review it", "worker": "agent", "parent": "w1", """ <> running <> "}")

reviewJob :: Agent
reviewJob = ag ("""{"id": "j1", "label": "Running tests", "worker": "job", "parent": "r1", """ <> running <> "}")

storyWorker :: Agent
storyWorker = ag ("""{"id": "s1", "label": "Story work", "worker": "agent", "story": "Acme/App#282", """ <> running <> "}")

loose :: Agent
loose = ag ("""{"id": "o1", "label": "Loose agent", "worker": "agent", """ <> running <> "}")

todo :: String -> Todo
todo s = case parse s >>= decodeTodo of
  Just t -> t
  Nothing -> todo """{"id": 999, "title": "broken"}"""

todos :: Array Todo
todos =
  [ todo """{"id": 41, "title": "Fix the tick", "kind": "for-claude"}"""
  , todo """{"id": 50, "title": "Worked by hand", "kind": "for-claude", "work": {"agent": "h1", "label": "Hand"}}"""
  , todo """{"id": 51, "title": "Part of the story", "kind": "for-claude", "story": "acme/app#282"}"""
  , todo """{"id": 52, "title": "Done one", "kind": "for-claude", "done": true, "work": {"agent": "d1", "label": "Old"}}"""
  ]

stories :: Array Story
stories = mapMaybe (\s -> parse s >>= decodeStory) [ """{"ref": "acme/app#282", "title": "Work column groups agents under their ticket"}""" ]

key :: Array Agent -> Agent -> Maybe String
key rows a = _.key <$> ticketOf rows todos a

props :: Array Agent -> AgentsPanel.Props
props agents =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now: 1796985720000.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open: [], images: M.empty, zoomed: [], changes: [], todos, wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, storyList: stories, jira: { host: Nothing, rows: [] }, ask: { now: 0.0, asking: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

has :: Array String -> String -> { x :: String, has :: Boolean }
has f x = { x, has: elem x f }

spec :: Spec Unit
spec = do
  jiraSpec
  oldSpec
  finishedSpec
  foldedSpec

-- a finished row: its id, worker kind, extra JSON fields (each ending in a comma) and finish time
fin :: String -> String -> String -> String -> Agent
fin id worker extra t = ag ("{\"id\": \"" <> id <> "\", \"label\": \"Row " <> id <> "\", \"worker\": \"" <> worker <> "\", " <> extra <> " \"state\": \"done\", \"startedAt\": 1796980000000, \"finishedAt\": " <> t <> ", \"show\": {\"group\": \"finished\", \"kind\": \"done\", \"tone\": \"grey\", \"line\": \"Done · {when}\", \"step\": false}}")

par :: String -> String
par p = "\"parent\": \"" <> p <> "\","

-- msg #1824 (newest first): a worker on to-do #41 and its helpers, finished between other agents; an agent on to-do
-- 77; an agent on no ticket with its helper and its job; a lone agent
finishedRows' :: Array Agent
finishedRows' =
  [ fin "a1" "agent" "\"todos\": [77]," "1796985700000"
  , fin "w1" "agent" "\"todos\": [41]," "1796985600000"
  , fin "h4" "agent" (par "w1") "1796985500000"
  , fin "n1" "agent" "" "1796985400000"
  , fin "h3" "agent" (par "w1") "1796985300000"
  , fin "nj" "job" (par "n1") "1796985250000"
  , fin "h5" "agent" (par "n1") "1796985200000"
  , fin "h2" "agent" (par "w1") "1796985100000"
  , fin "z1" "agent" "" "1796985000000"
  ]

finishedSpec :: Spec Unit
finishedSpec = describe "Work › Finished grouped as Now (msg #1824)" do
  it "Now's cards, newest first; a worker's helpers under it; no-ticket rows grouped by the agent that started them" do
    let
      rows = finishedRows'
      tk = ticketOf rows todos
      cards = finishedCards tk (tree rows "finished")
    map _.key cards `shouldEqual` [ "todo:77", "todo:41", "agent:n1", "agent:z1" ]
    map (map (_.fold.lead.id) <<< _.entries) cards `shouldEqual` [ [ "a1" ], [ "w1", "h4", "h3", "h2" ], [ "n1", "h5" ], [ "z1" ] ]
    map (map (\e -> map (_.lead.id) e.kids) <<< _.entries) cards `shouldEqual` [ [ [] ], [ [], [], [], [] ], [ [ "nj" ], [] ], [ [] ] ] -- the job under its agent
    map cardCount cards `shouldEqual` [ Nothing, Just "1 agent · 3 helpers", Just "1 agent · 1 helper · 1 job", Nothing ]
    finishedIds work tk rows `shouldEqual` [ "a1", "w1", "h4", "h3", "h2", "n1", "nj", "h5", "z1" ]
    -- Now keeps its one Other card at the end
    map _.key (ticketCards tk (tree (map (_ { show { group = "working" } }) rows) "working")) `shouldEqual` [ "todo:77", "todo:41", "" ]
  it "the panel: ticket cards and agent groups in Finished, helpers indented, no Other line; search still narrows" do
    let
      p = (props finishedRows') { tab = "finished", work = work { finishedOpen = [ "todo:77", "todo:41" ] } } -- both cards opened (msg #1840: they start folded)
      f = htmlFacts (AgentsPanel.render [] p)
      flat = joinWith "|" f
    for_ [ "testid=ai.agents.ticket.finished.todo:41", "testid=ai.agents.ticket.finished.todo:77", "text=#41", "text=Fix the tick", "text=1 agent · 3 helpers", "testid=ai.agents.helper.h4", "testid=ai.agents.helper.h2", "testid=ai.agents.ticket.finished.agent:n1", "testid=ai.agents.helper.h5", "testid=ai.agents.row.nj", "testid=ai.agents.row.z1", "testid=ai.agents.search" ] \x -> has f x `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.ticket.finished.other", "text=No to-do or story", "testid=ai.agents.ticket.finished.agent:z1" ] \x -> has f x `shouldEqual` { x, has: false }
    (indexOf (Pattern "ticket.finished.todo:77") flat < indexOf (Pattern "ticket.finished.todo:41") flat && indexOf (Pattern "ticket.finished.todo:41") flat < indexOf (Pattern "ticket.finished.agent:n1") flat) `shouldEqual` true
    AgentsPanel.rowIds p `shouldEqual` map ("agent:" <> _) [ "a1", "w1", "h4", "h3", "h2", "n1", "nj", "h5", "z1" ]
    -- the search box: only the matching rows, still in their card
    let s = htmlFacts (AgentsPanel.render [] (p { search = "Row h3" }))
    for_ [ "testid=ai.agents.ticket.finished.todo:41", "testid=ai.agents.row.h3" ] \x -> has s x `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.row.w1", "testid=ai.agents.row.h4", "testid=ai.agents.row.n1" ] \x -> has s x `shouldEqual` { x, has: false }
    -- the UI review: a folded card opens while searching; the card's to-do name and title are searched; the model too
    let folded = p { work = work { ticketFolds = [ "-todo:41" ] } }
    has (htmlFacts (AgentsPanel.render [] folded)) "testid=ai.agents.row.h3" `shouldEqual` { x: "testid=ai.agents.row.h3", has: false }
    has (htmlFacts (AgentsPanel.render [] (folded { search = "Row h3" }))) "testid=ai.agents.row.h3" `shouldEqual` { x: "testid=ai.agents.row.h3", has: true }
    AgentsPanel.rowIds (folded { search = "Row h3" }) `shouldEqual` [ "agent:h3" ]
    map (\q -> map _.id (AgentsPanel.finishedShown (p { search = q }))) [ "fix the TICK", "to-do #77" ] `shouldEqual` [ [ "w1", "h4", "h3", "h2" ], [ "a1" ] ]
    map _.id (AgentsPanel.finishedShown ((props [ (fin "m1" "agent" "\"model\": \"fable-5-2\"," "1796985000000"), fin "m2" "agent" "" "1796984000000" ]) { tab = "finished", search = "fable" })) `shouldEqual` [ "m1" ]

-- msg #1840: "All the ones in finished should be collapsed by default. Just have a nice title."
foldedSpec :: Spec Unit
foldedSpec = describe "Work › Finished cards start folded (msg #1840)" do
  let
    p = (props finishedRows') { tab = "finished" }
    card = "testid=ai.agents.ticket.finished.todo:41"
  it "folded at the start: each card shows only its head (name, title, count); the cursor skips its rows" do
    let f = htmlFacts (AgentsPanel.render [] p)
    for_ [ card, card <> ".toggle", card <> ".title", "text=#41", "text=Fix the tick", "text=1 agent · 3 helpers", "aria-expanded=false", "testid=ai.agents.ticket.finished.todo:77" ] \x -> has f x `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.row.w1", "testid=ai.agents.row.h4", "testid=ai.agents.helper.h2", "testid=ai.agents.row.a1" ] \x -> has f x `shouldEqual` { x, has: false }
    AgentsPanel.rowIds p `shouldEqual` map ("agent:" <> _) [ "n1", "nj", "h5", "z1" ] -- rows on no ticket have no head to fold under
    -- a saved Now fold ("+key": opened) does not open a Finished card; only this session's opens do
    has (htmlFacts (AgentsPanel.render [] (p { work = work { ticketFolds = [ "+todo:41" ] } }))) "testid=ai.agents.row.w1" `shouldEqual` { x: "testid=ai.agents.row.w1", has: false }
    ticketFolded (finishedFolds work) "todo:41" `shouldEqual` true
  it "opens on click (for the session) and folds again on a second click" do
    let opened = toggleFinishedOpen "todo:41" []
    opened `shouldEqual` [ "todo:41" ]
    toggleFinishedOpen "todo:41" opened `shouldEqual` []
    ticketFolded (finishedFolds (work { finishedOpen = opened })) "todo:41" `shouldEqual` false
    let f = htmlFacts (AgentsPanel.render [] (p { work = work { finishedOpen = opened } }))
    for_ [ "testid=ai.agents.row.w1", "testid=ai.agents.helper.h4", "testid=ai.agents.helper.h2", "aria-expanded=true" ] \x -> has f x `shouldEqual` { x, has: true }
    has f "testid=ai.agents.row.a1" `shouldEqual` { x: "testid=ai.agents.row.a1", has: false } -- the other card stays folded
    AgentsPanel.rowIds (p { work = work { finishedOpen = opened } }) `shouldEqual` map ("agent:" <> _) [ "w1", "h4", "h3", "h2", "n1", "nj", "h5", "z1" ]
  it "search opens a card whose agent, helper or to-do matches" do
    for_ [ { q: "Row h3", row: "h3" }, { q: "Row w1", row: "w1" }, { q: "fix the tick", row: "h2" } ] \c -> do
      let x = "testid=ai.agents.row." <> c.row
      has (htmlFacts (AgentsPanel.render [] (p { search = c.q }))) x `shouldEqual` { x, has: true }
    AgentsPanel.rowIds (p { search = "Row h3" }) `shouldEqual` [ "agent:h3" ]
  it "Now is unchanged: its cards start open and nothing opened in Finished folds them" do
    let
      now = props [ worker, reviewer ]
      f = htmlFacts (AgentsPanel.render [] now)
    for_ [ "testid=ai.agents.ticket.working.todo:41", "testid=ai.agents.row.w1", "testid=ai.agents.row.r1" ] \x -> has f x `shouldEqual` { x, has: true }
    AgentsPanel.rowIds (now { work = work { finishedOpen = [ "todo:41" ] } }) `shouldEqual` map ("agent:" <> _) [ "w1", "r1" ]

oldSpec :: Spec Unit
oldSpec = describe "Work by ticket (story #282)" do
  it "ticketOf: own story, own to-dos, work.agent (id or aka), then the parent (a helper's and a job's), else none" do
    let rows = [ worker, reviewer, reviewJob, storyWorker, loose ]
    map (key rows) rows `shouldEqual` [ Just "todo:41", Just "todo:41", Just "todo:41", Just "story:acme/app#282", Nothing ]
    let hand = ag ("""{"id": "q9", "aka": "h1", "label": "Hand row", "worker": "agent", """ <> running <> "}")
    key [ hand ] hand `shouldEqual` Just "todo:50"
    let old = ag ("""{"id": "d1", "label": "Old", "worker": "agent", """ <> running <> "}")
    key [ old ] old `shouldEqual` Nothing -- a done to-do's worker is on nothing
    -- its own brief wins over its parent's; its own story wins over its to-dos
    let own = ag ("""{"id": "r2", "label": "Own brief", "worker": "agent", "parent": "w1", "todos": [77], """ <> running <> "}")
    key [ worker, own ] own `shouldEqual` Just "todo:77"
    let both = ag ("""{"id": "b2", "label": "Both", "worker": "agent", "story": "o/r#9", "todos": [41], """ <> running <> "}")
    key [ both ] both `shouldEqual` Just "story:o/r#9"
  it "the story lift: a to-do that names a story is that story's card, refs compared lowercased; its numbers listed" do
    let w = ag ("""{"id": "w5", "label": "Lifted", "worker": "agent", "todos": [51, 60], """ <> running <> "}")
    (ticketOf [ w ] todos w <#> \t -> { key: t.key, todos: t.todos }) `shouldEqual` Just { key: "story:acme/app#282", todos: [ 51, 60 ] }
    let cards = ticketCards (ticketOf [ w, storyWorker ] todos) (tree [ w, storyWorker ] "working")
    length cards `shouldEqual` 1
    map cardExtra cards `shouldEqual` [ Just "To-dos #51, #60" ]
    let
      w6 = ag ("""{"id": "w6", "label": "A", "worker": "agent", "todos": [51, 70], """ <> running <> "}")
      w7 = ag ("""{"id": "w7", "label": "B", "worker": "agent", "todos": [51, 60], """ <> running <> "}")
    map cardExtra (ticketCards (ticketOf [ w6, w7 ] todos) (tree [ w6, w7 ] "working")) `shouldEqual` [ Just "To-dos #51, #60, #70" ] -- in number order
  it "parents: by aka, at most 4 hops, and a cycle ends with no ticket" do
    let
      chain = [ ag ("""{"id": "c0", "label": "c0", "worker": "agent", "todos": [41], """ <> running <> "}") ]
        <> map (\(n :: Int) -> ag ("""{"id": "c""" <> show n <> """", "label": "c", "worker": "agent", "parent": "c""" <> show (n - 1) <> """", """ <> running <> "}")) [ 1, 2, 3, 4, 5 ]
    map (key chain) chain `shouldEqual` [ Just "todo:41", Just "todo:41", Just "todo:41", Just "todo:41", Just "todo:41", Nothing ]
    let
      x = ag ("""{"id": "x1", "label": "x", "worker": "agent", "parent": "y-aka", """ <> running <> "}")
      y = ag ("""{"id": "y1", "aka": "y-aka", "label": "y", "worker": "agent", "parent": "x1", """ <> running <> "}")
    key [ x, y ] x `shouldEqual` Nothing
    let byAka = ag ("""{"id": "z1", "label": "z", "worker": "agent", "parent": "w-aka", """ <> running <> "}")
    let akaWorker = ag ("""{"id": "w9", "aka": "w-aka", "label": "w", "worker": "agent", "todos": [41], """ <> running <> "}")
    key [ akaWorker, byAka ] byAka `shouldEqual` Just "todo:41"
  it "a group's cards: in the order of their first row, the reviewer under the worker's ticket, jobs under their agent" do
    let
      rows = [ loose, worker, storyWorker, reviewer, reviewJob ]
      cards = ticketCards (ticketOf rows todos) (tree rows "working")
    map (map _.key <<< _.ticket) cards `shouldEqual` [ Just "todo:41", Just "story:acme/app#282", Nothing ]
    map (map (_.fold.lead.id) <<< _.entries) cards `shouldEqual` [ [ "w1", "r1" ], [ "s1" ], [ "o1" ] ]
    map cardCount cards `shouldEqual` [ Just "1 agent · 1 helper · 1 job", Nothing, Nothing ]
    map cardState cards `shouldEqual` [ Nothing, Nothing, Nothing ]
    map (\c -> c.ticket <#> ticketName) cards `shouldEqual` [ Just "To-do #41", Just "Story #282", Nothing ]
    map (\c -> c.ticket >>= ticketTitle todos stories []) cards `shouldEqual` [ Just "Fix the tick", Just "Work column groups agents under their ticket", Nothing ]
  it "in a card a worker reads above the helpers it started, whatever their start order; a cycle loses no row" do
    let cards = ticketCards (ticketOf [ reviewer, worker ] todos) (tree [ reviewer, worker ] "working")
    map (map (_.fold.lead.id) <<< _.entries) cards `shouldEqual` [ [ "w1", "r1" ] ]
    let
      x = ag ("""{"id": "x1", "label": "x", "worker": "agent", "todos": [41], "parent": "y1", """ <> running <> "}")
      y = ag ("""{"id": "y1", "label": "y", "worker": "agent", "todos": [41], "parent": "x1", """ <> running <> "}")
    map (map (_.fold.lead.id) <<< _.entries) (ticketCards (ticketOf [ x, y ] todos) (tree [ x, y ] "working")) `shouldEqual` [ [ "x1", "y1" ] ]
  it "a needs-you job sits in its agent's card and makes the card's state; the card counts follow the filters" do
    let
      look = ag """{"id": "k1", "label": "Push", "worker": "job", "parent": "w1", "state": "running", "startedAt": 1796985000000, "show": {"group": "look", "kind": "prompt", "tone": "orange", "line": "Waiting at a prompt", "step": false}}"""
      rows = [ worker, reviewer, reviewJob, look ]
      cards = ticketCards (ticketOf rows todos) (tree rows "working")
    map (map (_.fold.lead.id) <<< _.entries) cards `shouldEqual` [ [ "k1", "w1", "r1" ] ]
    map cardState cards `shouldEqual` [ Just { text: "Needs you", tone: "orange" } ]
    let vis = visibleRows (work { kindsOff = [ "job" ] }) rows
    map cardCount (ticketCards (ticketOf rows todos) (tree vis "working")) `shouldEqual` [ Just "1 agent · 1 helper · 1 job" ] -- the needs-you job is never filtered away; the quiet one is
  it "a ticket with agents in two groups gets a card in each, one fold key" do
    let
      queuedHelper = ag """{"id": "r3", "label": "Queued helper", "worker": "agent", "parent": "w1", "state": "queued", "startedAt": 1796985000000, "show": {"group": "idle", "kind": "queued", "tone": "grey", "line": "Waiting its turn", "step": false}}"""
      rows = [ worker, queuedHelper ]
      tk = ticketOf rows todos
    map (map _.key <<< _.ticket) (ticketCards tk (tree rows "working")) `shouldEqual` [ Just "todo:41" ]
    map (map _.key <<< _.ticket) (ticketCards tk (tree rows "idle")) `shouldEqual` [ Just "todo:41" ]
  it "fold: off by default; folded hides its agents (the cursor skips them) but keeps a row that needs him" do
    let
      look = ag """{"id": "k1", "label": "Push", "worker": "job", "parent": "w1", "state": "running", "startedAt": 1796985000000, "show": {"group": "look", "kind": "prompt", "tone": "orange", "line": "Waiting at a prompt", "step": false}}"""
      rows = [ loose, worker, reviewer, reviewJob, look ]
      tk = ticketOf rows todos
    ticketFolded work "todo:41" `shouldEqual` false
    workIds work tk rows `shouldEqual` [ "k1", "w1", "r1", "j1", "o1" ]
    let shut = work { ticketFolds = toggleTicketFold "todo:41" work }
    shut.ticketFolds `shouldEqual` [ "-todo:41" ]
    ticketFolded shut "todo:41" `shouldEqual` true
    workIds shut tk rows `shouldEqual` [ "k1", "o1" ]
    toggleTicketFold "todo:41" shut `shouldEqual` []
    -- review: a fold never hides a failed job either, nor the agent it sits under; the header says Failed
    let
      bad = ag """{"id": "j2", "label": "Build", "worker": "job", "parent": "w1", "exit": 1, "state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Running", "step": false}}"""
      rows2 = [ worker, reviewer, bad ]
      tk2 = ticketOf rows2 todos
    workIds shut tk2 rows2 `shouldEqual` [ "w1", "j2" ]
    map cardState (ticketCards tk2 (tree rows2 "working")) `shouldEqual` [ Just { text: "Failed", tone: "red" } ]
    -- no ticket anywhere: the same order as before
    workIds work (const Nothing) rows `shouldEqual` treeIds work rows
  it "the panel: a card per ticket with its header, Other only once some row has a ticket, the open link, the fold" do
    let
      f = htmlFacts (AgentsPanel.render [] (props [ loose, worker, reviewer, storyWorker ]))
      card = "testid=ai.agents.ticket.working.todo:41"
    for_ [ card, card <> ".toggle", card <> ".open", card <> ".count", "text=#41", "text=Fix the tick", "text=1 agent · 1 helper", card <> ".reply", "text=Reply", "testid=ai.agents.ticket.working.other", "text=No to-do or story", "testid=ai.agents.ticket.working.story:acme/app#282", "text=#282", "testid=ai.agents.ticket.working.story:acme/app#282.open", "testid=ai.agents.row.r1", "testid=ai.agents.helper.r1" ] \x -> has f x `shouldEqual` { x, has: true }
    -- to-do #2307: "#41" is the link that opens it (no Open button, no "To-do" prefix)
    for_ [ "text=Open to-do", "text=Open story", "text=To-do #41" ] \x -> has f x `shouldEqual` { x, has: false }
    has f "testid=ai.agents.ticket.working.story:acme/app#282.count" `shouldEqual` { x: "testid=ai.agents.ticket.working.story:acme/app#282.count", has: false } -- one agent: no count
    let g = htmlFacts (AgentsPanel.render [] (props [ loose ]))
    for_ [ "testid=ai.agents.ticket.working.other", "text=No to-do or story" ] \x -> has g x `shouldEqual` { x, has: false }
    has g "testid=ai.agents.row.o1" `shouldEqual` { x: "testid=ai.agents.row.o1", has: true }
    let s = htmlFacts (AgentsPanel.render [] ((props [ worker, reviewer ]) { work = work { ticketFolds = [ "-todo:41" ] } }))
    for_ [ card, "text=#41" ] \x -> has s x `shouldEqual` { x, has: true }
    for_ [ "testid=ai.agents.row.w1", "testid=ai.agents.row.r1" ] \x -> has s x `shouldEqual` { x, has: false }
    -- the worker's card comes before Other when its first row is first
    let order = htmlFacts (AgentsPanel.render [] (props [ worker, loose ]))
    (indexOf (Pattern "#41") (joinWith "|" order) < indexOf (Pattern "text=No to-do or story") (joinWith "|" order)) `shouldEqual` true
  it "Just finished: a row says the ticket it was on" do
    let
      done = ag """{"id": "f1", "label": "Finished worker", "worker": "agent", "todos": [41], "state": "done", "startedAt": 1796984000000, "finishedAt": 1796985600000, "show": {"group": "finished", "kind": "done", "tone": "grey", "line": "Done · {when}", "step": false}}"""
      f = htmlFacts (AgentsPanel.render [] (props [ done, loose ]))
    for_ [ "testid=ai.agents.justFinished.ticket.f1", "text=To-do #41" ] \x -> has f x `shouldEqual` { x, has: true }
    length (filter (_ == "text=To-do #41") f) `shouldEqual` 1

-- story #359: agents on Jira tickets
jTodos :: Array Todo
jTodos =
  todos <>
    [ todo """{"id": 433, "title": "PROJ-126 Fix the cache", "kind": "for-claude"}"""
    , todo """{"id": 434, "title": "Assigned ticket", "kind": "for-claude", "ext": "issue:jira:acme.atlassian.net/PROJ-300", "work": {"agent": "wx", "label": "X"}}"""
    ]

jOnTodo :: Agent
jOnTodo = ag ("""{"id": "wj", "label": "Fix the cache", "worker": "agent", "todos": [433], """ <> running <> "}")

jByBrief :: Agent
jByBrief = ag ("""{"id": "wb", "label": "Cache tests", "worker": "agent", "brief": "Goal: more tests.\nTicket: PROJ-126\nSteps: 1. write them", """ <> running <> "}")

jReviewer :: Agent
jReviewer = ag ("""{"id": "rv", "label": "Review the cache", "worker": "agent", "parent": "wb", """ <> running <> "}")

jByLabel :: Agent
jByLabel = ag ("""{"id": "wl", "label": "PROJ-200 bucket store", "worker": "agent", """ <> running <> "}")

jByExt :: Agent
jByExt = ag ("""{"id": "wx", "label": "Assigned work", "worker": "agent", """ <> running <> "}")

jRow :: JiraRow
jRow = { key: "PROJ-126", summary: "Cache misses on the trader page", status: "In Progress", cat: "indeterminate", assignee: Nothing, kind: Nothing, url: Just "https://acme.atlassian.net/browse/PROJ-126", links: [] }

jProps :: Array Agent -> AgentsPanel.Props
jProps agents = (props agents) { todos = jTodos, jira = { host: Just "acme.atlassian.net", rows: [] } }

jiraSpec :: Spec Unit
jiraSpec = describe "Work cards by Jira key (story #359)" do
  it "AC1: a title's leading key; a brief's Ticket line" do
    map leadingKey [ "PROJ-126 fix", "[PROJ-126] fix", "PROJ-126: fix", "  PROJ-126", "Fix PROJ-126", "a-1 thing", "S-1 thing", "CVE-2026-1234 patch", "PROJ-126x", "proj-126 fix" ]
      `shouldEqual` [ Just "PROJ-126", Just "PROJ-126", Just "PROJ-126", Just "PROJ-126", Nothing, Nothing, Nothing, Nothing, Nothing, Nothing ]
    map briefTicket [ "Goal: x\nTicket: PROJ-126\nmore", "- ticket: proj-126", "Ticket: none\nTicket: AB-2", "Ticket: https://acme.atlassian.net/browse/PROJ-9", "Ticketing: AB-1", "See Ticket: AB-1", "Ticket: [AB-3]" ]
      `shouldEqual` [ Just "PROJ-126", Just "PROJ-126", Just "AB-2", Just "PROJ-9", Nothing, Nothing, Just "AB-3" ]
    map briefTicket [ "**Ticket:** AB-4", "Ticket: https://x\n/browse/AB-5" ] `shouldEqual` [ Just "AB-4", Nothing ]
    -- a Jira ext whose key is not a key's shape is none (it would go into a URL)
    todoJiraKey false (todo """{"id": 9, "title": "x", "ext": "issue:jira:h.example/not a key"}""") `shouldEqual` Nothing
    map (\x -> jiraKnown x.h x.t) [ { h: Nothing, t: todos }, { h: Just "acme.atlassian.net", t: [] }, { h: Nothing, t: jTodos } ] `shouldEqual` [ false, true, true ]
    map dropLeadingKey [ "[PROJ-126] — Fix the cache", "PROJ-126: Fix", "PROJ-126" ] `shouldEqual` [ "Fix the cache", "Fix", "" ]
  it "AC1: which ticket: brief line, a to-do's leading key or Jira ext, a label's key (only with a Jira host), a story still first" do
    let
      rows = [ jOnTodo, jByBrief, jReviewer, jByLabel, jByExt ]
      k on a = _.key <$> ticketIn on rows jTodos a
    map (k true) rows `shouldEqual` [ Just "jira:PROJ-126", Just "jira:PROJ-126", Just "jira:PROJ-126", Just "jira:PROJ-200", Just "jira:PROJ-300" ]
    -- no Jira host known: a title's key is not read; the brief line and a Jira ticket's own to-do still are
    map (k false) rows `shouldEqual` [ Just "todo:433", Just "jira:PROJ-126", Just "jira:PROJ-126", Nothing, Just "jira:PROJ-300" ]
    -- a story (its own, or its to-do's) beats a Jira key, so one to-do never splits across a story card and a Jira card
    let both = ag ("""{"id": "bs", "label": "AB-1 story work", "worker": "agent", "brief": "Ticket: AB-1", "todos": [51], """ <> running <> "}")
    k true both `shouldEqual` Just "story:acme/app#282"
    -- the brief's to-dos ride along on its Jira ticket
    let withTodo = ag ("""{"id": "bt", "label": "x", "worker": "agent", "brief": "Ticket: AB-1", "todos": [41], """ <> running <> "}")
    (ticketIn true [ withTodo ] jTodos withTodo <#> _.todos) `shouldEqual` Just [ 41 ]
    -- that unrelated to-do never titles the card
    (ticketIn true [ withTodo ] jTodos withTodo >>= ticketTitle jTodos stories []) `shouldEqual` Nothing
    -- a helper's own label key never splits it from its worker's card
    let helper = ag ("""{"id": "hl", "label": "PROJ-999 review", "worker": "agent", "parent": "wj", """ <> running <> "}")
    (_.key <$> ticketIn true [ jOnTodo, helper ] jTodos helper) `shouldEqual` Just "jira:PROJ-126"
  it "AC3: agents and to-dos with one key share one card; the graph names the same work under that key" do
    let
      rows = [ jOnTodo, jByBrief, jReviewer ]
      cards = ticketCards (ticketIn true rows jTodos) (tree rows "working")
    map (map _.key <<< _.ticket) cards `shouldEqual` [ Just "jira:PROJ-126" ]
    map (map (_.fold.lead.id) <<< _.entries) cards `shouldEqual` [ [ "wj", "wb", "rv" ] ]
    map cardExtra cards `shouldEqual` [ Just "To-do #433" ]
    -- the Jira tab's graph lists the agents whose own key or to-do put them here (a helper is drawn under its worker)
    jiraWork jTodos rows "PROJ-126" `shouldEqual` [ "Agent: Fix the cache", "Agent: Cache tests" ]
  it "AC2: the heading is the key, its title the ticket's, linked to Jira" do
    let t = ticketIn true [ jOnTodo ] jTodos jOnTodo
    (ticketName <$> t) `shouldEqual` Just "PROJ-126"
    (t >>= ticketTitle jTodos stories []) `shouldEqual` Just "Fix the cache"
    (t >>= ticketTitle jTodos stories [ jRow ]) `shouldEqual` Just "Cache misses on the trader page"
    (t >>= ticketLink (Just "acme.atlassian.net") [] jTodos) `shouldEqual` Just "https://acme.atlassian.net/browse/PROJ-126"
    (t >>= ticketLink Nothing [ jRow { url = Just "https://other.example/browse/PROJ-126" } ] jTodos) `shouldEqual` Just "https://other.example/browse/PROJ-126"
    (t >>= ticketLink Nothing [] jTodos) `shouldEqual` Just "https://acme.atlassian.net/browse/PROJ-126" -- the host a Jira to-do names
    (t >>= ticketLink Nothing [] todos) `shouldEqual` Nothing
    (t >>= ticketLink (Just "acme.atlassian.net") [ jRow { url = Just "javascript:alert(1)" } ] todos) `shouldEqual` Just "https://acme.atlassian.net/browse/PROJ-126" -- never a non-http link
    (ticketOf [ worker ] todos worker >>= ticketLink (Just "acme.atlassian.net") [] todos) `shouldEqual` Nothing
  it "AC2: the panel draws the Jira card headed by the linked key, no to-do heading, Other says No ticket" do
    let
      f = htmlFacts (AgentsPanel.render [] (jProps [ jOnTodo, jByBrief, jReviewer, loose ]))
      card = "testid=ai.agents.ticket.working.jira:PROJ-126"
    for_ [ card, card <> ".toggle", card <> ".link", "href=https://acme.atlassian.net/browse/PROJ-126", "text=PROJ-126 ↗", "text=Fix the cache", "text=To-do #433", card <> ".todo.433", card <> ".src", "text=Jira", "text=No ticket", "aria-expanded=true" ] \x -> has f x `shouldEqual` { x, has: true }
    for_ [ card <> ".open", card <> ".extra", "text=Open to-do", "text=To-do #0", "testid=ai.agents.ticket.working.todo:433" ] \x -> has f x `shouldEqual` { x, has: false }
    -- no host anywhere: the key is plain text
    let g = htmlFacts (AgentsPanel.render [] ((props [ jByBrief ]) { todos = todos }))
    for_ [ "testid=ai.agents.ticket.working.jira:PROJ-126.name", "text=PROJ-126" ] \x -> has g x `shouldEqual` { x, has: true }
    has g "testid=ai.agents.ticket.working.jira:PROJ-126.link" `shouldEqual` { x: "testid=ai.agents.ticket.working.jira:PROJ-126.link", has: false }
