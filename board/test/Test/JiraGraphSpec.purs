-- | Story #363 (docs/plans/2026-12-21-jira-graph.md): the Jira tab's what-blocks-what graph. The fixture is GET /v1/jira
-- | as the bridge serves the poll's rows for tests/fixtures/jira-graph/search.json (tests/jira.test.mjs keeps the two in
-- | step). Each `it` names the criterion it checks.
module Test.JiraGraphSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Graph (Graph)
import Bridge.Types.Jira (JiraPage, decodeJiraPage)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.GraphPanel as GraphPanel
import Component.JiraGraph (TicketGraph, jiraWork, namesKey, ticketGraph, ticketUrl)
import Component.JiraHelpers (applyPage, filterRows, issues, noJira, pickedLists)
import Component.JiraPanel as JiraPanel
import Component.Lanes (Lane(..), decode, defaultLayout, encode, graphOn, setGraph)
import Control.Monad.Error.Class (throwError)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (filter, find, length, mapMaybe, sort)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Effect.Exception (error)
import Graph.Layout as L
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.PlanSpec (has, hasText, now)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

loadPage :: Aff JiraPage
loadPage = do
  text <- liftEffect (readTextFile UTF8 "test/fixtures/jira-graph.json")
  case hush (jsonParser text) >>= decodeJiraPage of
    Just p -> pure p
    Nothing -> throwError (error "jira-graph.json did not decode")

todos :: Array Todo
todos = mapMaybe (\s -> hush (jsonParser s) >>= decodeTodo)
  [ """{"id": 21, "title": "Review the bucket store", "kind": "for-you", "created": 1, "done": false, "source": "issue", "ext": "issue:jira:acme.atlassian.net/ABC-13"}"""
  , """{"id": 22, "title": "Write the ABC-12 rollout note", "kind": "for-claude", "created": 1, "done": false}"""
  , """{"id": 23, "title": "Old ABC-12 spike", "kind": "for-claude", "created": 1, "done": true}"""
  , """{"id": 24, "title": "Look at ABC-123 and XABC-12", "kind": "for-claude", "created": 1, "done": false}"""
  ]

agents :: Array Agent
agents = mapMaybe (\s -> hush (jsonParser s) >>= decodeAgent)
  [ """{"id": "a1", "label": "fix ABC-12 limits", "state": "running", "startedAt": 1, "brief": "x"}"""
  , """{"id": "a2", "label": "redis-store", "state": "waiting", "startedAt": 1, "brief": "Work on the store", "todos": [21]}"""
  , """{"id": "a3", "label": "ABC-14 admin page", "state": "done", "startedAt": 1, "brief": "x"}"""
  , """{"id": "a4", "label": "tail logs ABC-14", "state": "running", "startedAt": 1, "brief": "x", "worker": "job"}"""
  ]

props :: TicketGraph -> GraphPanel.Props
props tg = { graph: Just tg.graph, missing: false, room: 900.0, flash: Nothing, ids: "ai.jira.graph", lone: "No links", none: "No tickets to draw.", wide: Nothing, dim: tg.dim, group: false, mr: false, dashed: tg.dashed, bar: const Nothing, note: Nothing, jira: tg.jira }

ids :: Graph -> Array String
ids g = map _.id g.nodes

spec :: Spec Unit
spec = describe "the Jira tab's graph (story #363)" do
  it "AC2: rows decode with their links (blocks, blockedBy, parent; the other ticket's words)" do
    p <- loadPage
    let abc13 = linksOf "ABC-13" (issues p.lists)
    map _.row.key (issues p.lists) `shouldEqual` [ "ABC-12", "ABC-13", "ABC-14", "ABC-10", "ABC-15" ]
    map (\l -> l.rel <> " " <> l.key) abc13 `shouldEqual` [ "parent ABC-10", "blocks ABC-12", "blockedBy OPS-7" ]
    map _.cat (filter (\l -> l.key == "OPS-7") abc13) `shouldEqual` [ "done" ]

  it "AC1, AC2: every shown ticket a box; linked tickets not shown dimmed; blocks edges from the blocker (done when it is), parent edges dashed, each pair once" do
    p <- loadPage
    let tg = ticketGraph p.host (issues p.lists) (const [])
    ids tg.graph `shouldEqual` [ "ABC-12", "ABC-13", "ABC-14", "ABC-10", "ABC-15", "OPS-7" ]
    tg.dim `shouldEqual` [ "OPS-7" ]
    sort (map (\e -> e.from <> ">" <> e.to) tg.graph.edges) `shouldEqual` [ "ABC-12>ABC-10", "ABC-12>ABC-14", "ABC-13>ABC-10", "ABC-13>ABC-12", "OPS-7>ABC-13" ]
    sort tg.dashed `shouldEqual` [ "ABC-12 ABC-10", "ABC-13 ABC-10" ]
    map _.done (filter (\e -> e.from == "OPS-7") tg.graph.edges) `shouldEqual` [ true ]
    (find (\n -> n.id == "ABC-13") tg.graph.nodes >>= _.status) `shouldEqual` Just "In Review"
    (_.url <$> find (\b -> b.id == "OPS-7") tg.jira) `shouldEqual` Just (Just "https://acme.atlassian.net/browse/OPS-7")
    ticketUrl (Just "127.0.0.1:9000") "A-1" `shouldEqual` Just "http://127.0.0.1:9000/browse/A-1"

  it "AC1: the graph follows the tab: one list picked, or the filter box, draws only those (the other end of a link faded)" do
    p <- loadPage
    let one = ticketGraph p.host (issues (pickedLists (Just "Epics and bugs") p.lists)) (const [])
    ids one.graph `shouldEqual` [ "ABC-10", "ABC-15" ]
    length one.graph.edges `shouldEqual` 0
    let f = ticketGraph p.host (issues (map (\l -> l { rows = filterRows "per-tenant" l.rows }) p.lists)) (const [])
    ids f.graph `shouldEqual` [ "ABC-12", "ABC-14", "ABC-10", "ABC-13" ]
    f.dim `shouldEqual` [ "ABC-10", "ABC-13" ]

  it "AC2: a cycle (A blocks B blocks A, a parent that also blocks) still lays out" do
    p <- loadPage
    let
      extra = [ { key: "ABC-12", rel: "blocks", summary: "x", status: "", cat: "" }, { key: "ABC-10", rel: "blocks", summary: "x", status: "", cat: "" } ]
      cyc = map (\i -> if i.row.key == "ABC-14" then i { row = i.row { links = i.row.links <> extra } } else i) (issues p.lists)
      lay = L.make (ticketGraph p.host cyc (const [])).graph 3 900.0
    (lay.size.w > 0.0) `shouldEqual` true

  it "AC3: live agents and open to-dos carrying a key, by ext, title, label, brief or the agent's to-dos; never a done row, a job or a longer key" do
    jiraWork todos agents "ABC-12" `shouldEqual` [ "Agent: fix ABC-12 limits", "To-do #22: Write the ABC-12 rollout note" ]
    jiraWork todos agents "ABC-13" `shouldEqual` [ "Agent: redis-store" ] -- to-do 21 is shown through its agent
    jiraWork todos agents "ABC-14" `shouldEqual` []
    namesKey "ABC-12" "fix ABC-12." `shouldEqual` true
    namesKey "ABC-12" "ABC-123" `shouldEqual` false
    namesKey "ABC-12" "XABC-12 and (ABC-12)" `shouldEqual` true
    namesKey "ABC-12" "sdpc fix abc-12-limits" `shouldEqual` true -- any case
    jiraWork (todos <> mapMaybe (\s -> hush (jsonParser s) >>= decodeTodo) [ """{"id": 30, "title": "Webhook retries back off", "kind": "for-you", "created": 1, "done": false, "source": "issue", "ext": "issue:jira:acme.atlassian.net/ABC-15"}""" ]) agents "ABC-15" `shouldEqual` [ "To-do #30" ] -- its own to-do: the number, not the summary again

  it "AC1, AC3: a box is a link to the ticket with its key and status, and the work on it" do
    p <- loadPage
    let f = htmlFacts (GraphPanel.render (props (ticketGraph p.host (issues p.lists) (jiraWork todos agents))))
    has "testid=ai.jira.graph.link.ABC-12" f `shouldEqual` true
    has "testid=ai.jira.graph.link.OPS-7" f `shouldEqual` true
    has "text=ABC-14 · To Do" f `shouldEqual` true
    has "testid=ai.jira.graph.work.ABC-12" f `shouldEqual` true
    has "text=Agent: fix ABC-12 limi… +1" f `shouldEqual` true -- cut to fit the box; "+1": a to-do too
    has "testid=ai.jira.graph.work.ABC-14" f `shouldEqual` false

  it "the tab in Graph mode keeps its chips and lines and draws the graph; a ticket's page still wins; the sample never draws one" do
    p <- loadPage
    let st = applyPage now p noJira
    let tg = ticketGraph p.host (issues p.lists) (const [])
    let draw open graph j = htmlFacts (JiraPanel.render { jira: j, pick: Nothing, filter: "", now, open, doneOpen: false, graph })
    let g = draw Nothing (Just (props tg)) st
    has "testid=ai.jira.lists" g `shouldEqual` true
    has "testid=ai.jira.graph.legend" g `shouldEqual` true
    has "testid=ai.jira.graph.link.ABC-13" g `shouldEqual` true
    has "testid=ai.jira.group.upNext" g `shouldEqual` false
    hasText "Tap a box to open the ticket in Jira" g `shouldEqual` true
    has "testid=ai.jira.issue" (draw (Just "ABC-13") (Just (props tg)) st) `shouldEqual` true
    has "testid=ai.jira.group.upNext" (draw Nothing Nothing st) `shouldEqual` true
    let sample = draw Nothing (Just (props tg)) (noJira { loaded = true })
    has "testid=ai.jira.sample" sample `shouldEqual` true
    has "testid=ai.jira.graph.legend" sample `shouldEqual` false

  it "AC4: the layout keeps the Jira tab's Graph mode, and a layout without it reads as before" do
    let l = setGraph LJira true defaultLayout
    graphOn LJira l `shouldEqual` true
    graphOn LJira (decode (Just (encode l))) `shouldEqual` true
    graphOn LJira (decode (Just (encode defaultLayout))) `shouldEqual` false
  where
  linksOf k is = case find (\i -> i.row.key == k) is of
    Just i -> i.row.links
    Nothing -> []
