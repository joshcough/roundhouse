-- | Story #363 (docs/plans/2026-12-21-jira-graph.md): the Jira tab's what-blocks-what graph. The fixture is GET /v1/jira
-- | as the bridge serves the poll's rows for tests/fixtures/jira-graph/search.json (tests/jira.test.mjs keeps the two in
-- | step). Each `it` names the criterion it checks.
module Test.JiraGraphSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Graph (Graph)
import Bridge.Types.Jira (JiraPage, decodeJiraPage)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Action (Action)
import Halogen.HTML as HH
import Component.GraphPanel as GraphPanel
import Component.JiraGraph (TicketGraph, directLinks, graphNote, jiraKey, jiraNone, jiraWork, readyLead, namesKey, openRanks, ticketGraph, ticketUrl)
import Component.JiraHelpers (applyPage, filterRows, issues, noJira, pickedLists)
import Component.JiraPanel as JiraPanel
import Component.Lanes (Lane(..), decode, defaultLayout, encode, graphOn, setGraph)
import Control.Monad.Error.Class (throwError)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (all, any, concatMap, elem, filter, find, length, mapMaybe, nub, sort)
import Data.Array as A
import Data.Number as N
import Data.Map as M
import Data.String as S
import Data.Tuple (Tuple(..), fst)
import Data.Either (hush)
import Data.Maybe (Maybe(..), fromMaybe)
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Effect.Exception (error)
import Graph.Layout as L
import Graph.Metrics (measure)
import Graph.Layered as Layered
import Graph.Zoom (clampZoom, fitZoom, percent, stepZoom, zoomStep)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.PlanSpec (has, hasText, now)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

foreign import sizeFacts :: forall w. HH.HTML w Action -> Array String
foreign import classFacts :: forall w. HH.HTML w Action -> Array String

loadPage :: Aff JiraPage
loadPage = loadFile "test/fixtures/jira-graph.json"

-- | To-do #1907: shaped like his SDPC board (two epics, 22 stories, four linked tickets outside the list, a done root
-- | many stories wait on directly and through others; 10 links a row at most, as the poll sends them).
loadBig :: Aff JiraPage
loadBig = loadFile "test/fixtures/jira-graph-big.json"

-- | To-do #1940: shaped like his SDPC graph of 2026-12-21: 60 open stories, 25 free to start (15 with no link at all),
-- | chains 5 deep, several stories waiting on three or more (generated, keys shuffled).
loadWide :: Aff JiraPage
loadWide = loadFile "test/fixtures/jira-graph-wide.json"

loadFile :: String -> Aff JiraPage
loadFile f = do
  text <- liftEffect (readTextFile UTF8 f)
  case hush (jsonParser text) >>= decodeJiraPage of
    Just p -> pure p
    Nothing -> throwError (error (f <> " did not decode"))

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
props tg = { readyList: Nothing, epics: [], chips: [], epicPick: Nothing, graph: Just tg.graph, missing: false, room: 900.0, flash: Nothing, ids: "ai.jira.graph", badge: const Nothing, ordered: false, lone: "No links", none: "No tickets to draw.", wide: Nothing, dim: tg.dim, group: false, mr: false, dashed: [], bar: const Nothing, note: graphNote tg, jira: tg.jira, zoom: Just 1.0, key: Just jiraKey, ranks: Just tg.ranks, showDone: Just true, lead: readyLead tg }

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

  it "AC1, AC2 (#1907): every shown story a box, no epic; linked tickets not shown dimmed; blocks edges from the blocker (done when it is), no parent edge, each pair once" do
    p <- loadPage
    let tg = ticketGraph true p.host (issues p.lists) (const [])
    ids tg.graph `shouldEqual` [ "ABC-12", "ABC-13", "ABC-14", "ABC-15", "OPS-7" ]
    tg.dim `shouldEqual` [ "OPS-7" ]
    sort (map (\e -> e.from <> ">" <> e.to) tg.graph.edges) `shouldEqual` [ "ABC-12>ABC-14", "ABC-13>ABC-12", "OPS-7>ABC-13" ]
    tg.parents `shouldEqual` [ "ABC-10" ]
    graphNote tg `shouldEqual` Nothing -- #428: the epics are frames now, not a note
    map _.done (filter (\e -> e.from == "OPS-7") tg.graph.edges) `shouldEqual` [ true ]
    (find (\n -> n.id == "ABC-13") tg.graph.nodes >>= _.status) `shouldEqual` Just "In Review"
    (_.url <$> find (\b -> b.id == "OPS-7") tg.jira) `shouldEqual` Just (Just "https://acme.atlassian.net/browse/OPS-7")
    ticketUrl (Just "127.0.0.1:9000") "A-1" `shouldEqual` Just "http://127.0.0.1:9000/browse/A-1"

  it "AC1: the graph follows the tab: one list picked, or the filter box, draws only those (the other end of a link faded)" do
    p <- loadPage
    let one = ticketGraph true p.host (issues (pickedLists (Just "Epics and bugs") p.lists)) (const [])
    ids one.graph `shouldEqual` [ "ABC-15" ] -- the epic ABC-10 is no box
    length one.graph.edges `shouldEqual` 0
    let f = ticketGraph true p.host (issues (map (\l -> l { rows = filterRows "per-tenant" l.rows }) p.lists)) (const [])
    ids f.graph `shouldEqual` [ "ABC-12", "ABC-14", "ABC-13" ]
    f.dim `shouldEqual` [ "ABC-13" ]

  it "#1907: stories only on his board's shape: no epic or parent box (by type, or named as a story's parent), no arrow to one" do
    p <- loadBig
    let tg = ticketGraph true p.host (issues p.lists) (const [])
    tg.parents `shouldEqual` [ "SDPC-41", "SDPC-45" ]
    filter (\k -> k == "SDPC-41" || k == "SDPC-45") (ids tg.graph) `shouldEqual` []
    filter (\e -> e.from == "SDPC-41" || e.to == "SDPC-41" || e.from == "SDPC-45" || e.to == "SDPC-45") tg.graph.edges `shouldEqual` []
    length tg.graph.nodes `shouldEqual` 26 -- 22 stories and the 4 linked from outside the list
    sort tg.dim `shouldEqual` [ "SDPC-42", "SDPC-55", "SDPC-56", "SDPC-58" ]
    -- a sub-task's parent is a story: it stays
    let sub = [ { row: { key: "S-2", summary: "a sub-task", status: "", cat: "new", assignee: Nothing, kind: Just "Sub-task", url: Nothing, links: [ { key: "S-1", rel: "parent", summary: "a story", status: "", cat: "new" } ] }, lists: [ "x" ] }, { row: { key: "S-1", summary: "a story", status: "", cat: "new", assignee: Nothing, kind: Just "Story", url: Nothing, links: [] }, lists: [ "x" ] } ]
    ids (ticketGraph true p.host sub (const [])).graph `shouldEqual` [ "S-2", "S-1" ]

  it "#1907: direct links only on his board's shape: 47 blocks links, 29 drawn (a longer chain implies the other 18)" do
    p <- loadBig
    let tg = ticketGraph true p.host (issues p.lists) (const [])
    sort (map (\e -> e.from <> ">" <> e.to) tg.graph.edges) `shouldEqual`
      [ "SDPC-43>SDPC-55", "SDPC-43>SDPC-57", "SDPC-49>SDPC-51", "SDPC-49>SDPC-52", "SDPC-49>SDPC-64", "SDPC-50>SDPC-43", "SDPC-50>SDPC-51", "SDPC-50>SDPC-58", "SDPC-50>SDPC-64", "SDPC-51>SDPC-42", "SDPC-51>SDPC-68", "SDPC-51>SDPC-70", "SDPC-52>SDPC-43", "SDPC-52>SDPC-56", "SDPC-52>SDPC-67", "SDPC-55>SDPC-59", "SDPC-55>SDPC-60", "SDPC-55>SDPC-62", "SDPC-57>SDPC-61", "SDPC-59>SDPC-78", "SDPC-63>SDPC-65", "SDPC-63>SDPC-66", "SDPC-64>SDPC-55", "SDPC-64>SDPC-65", "SDPC-64>SDPC-72", "SDPC-64>SDPC-73", "SDPC-66>SDPC-43", "SDPC-68>SDPC-69", "SDPC-70>SDPC-71" ]
    tg.implied `shouldEqual` 18
    graphNote tg `shouldEqual` Just "18 links not drawn: a longer chain of arrows already shows them."

  it "#1907: the transitive reduction: a chain, a diamond, a cycle (never two links dropping each other), order kept" do
    let
      e a b = { from: a, to: b }
      show' = map (\x -> x.from <> ">" <> x.to)
    show' (directLinks [ e "a" "b", e "a" "c", e "b" "c" ]) `shouldEqual` [ "a>b", "b>c" ]
    show' (directLinks [ e "a" "d", e "a" "b", e "a" "c", e "b" "d", e "c" "d" ]) `shouldEqual` [ "a>b", "a>c", "b>d", "c>d" ]
    show' (directLinks [ e "a" "b", e "b" "a" ]) `shouldEqual` [ "a>b", "b>a" ]
    show' (directLinks [ e "a" "b", e "b" "a", e "a" "c", e "b" "c" ]) `shouldEqual` [ "a>b", "b>a", "b>c" ]
    show' (directLinks [ e "a" "b", e "b" "c", e "c" "a" ]) `shouldEqual` [ "a>b", "b>c", "c>a" ]
    show' (directLinks [ e "x" "y" ]) `shouldEqual` [ "x>y" ]

  it "#1907: zoom: the bar (out, 100%, in, Fit) over a frame; the drawing scaled; the ends of the range disabled; none without zoom" do
    p <- loadBig
    let
      tg = ticketGraph true p.host (issues p.lists) (const [])
      at z = let h = GraphPanel.render ((props tg) { zoom = Just z }) in htmlFacts h <> sizeFacts h
      lay = Layered.makeRanked tg.graph tg.ranks
    has "testid=ai.jira.graph.zoom" (at 1.0) `shouldEqual` true
    has "testid=ai.jira.graph.pan" (at 1.0) `shouldEqual` true
    hasText "100%" (at 1.0) `shouldEqual` true
    hasText "50%" (at 0.5) `shouldEqual` true
    hasText "Fit" (at 1.0) `shouldEqual` true
    has ("width=" <> show (lay.size.w * 0.5)) (at 0.5) `shouldEqual` true
    has ("viewBox=0.0 0.0 " <> show lay.size.w <> " " <> show lay.size.h) (at 0.5) `shouldEqual` true
    has "disabled" (at 1.0) `shouldEqual` false
    has "disabled" (at 0.1) `shouldEqual` true
    has "disabled" (at 2.0) `shouldEqual` true
    has "testid=ai.jira.graph.zoom" (htmlFacts (GraphPanel.render ((props tg) { zoom = Nothing }))) `shouldEqual` false
    clampZoom 0.05 `shouldEqual` 0.1
    clampZoom 9.0 `shouldEqual` 2.0
    clampZoom (1.0 * zoomStep / zoomStep) `shouldEqual` 1.0
    fitZoom { w: 900.0, h: 600.0 } { w: 1800.0, h: 600.0 } `shouldEqual` 0.5
    fitZoom { w: 900.0, h: 600.0 } { w: 900.0, h: 1200.0 } `shouldEqual` 0.5
    fitZoom { w: 900.0, h: 600.0 } { w: 300.0, h: 200.0 } `shouldEqual` 1.0 -- never blown up
    fitZoom { w: 358.0, h: 600.0 } { w: 876.0, h: 6694.0 } `shouldEqual` 0.4 -- #2053: stacked frames fit the width, not a sliver
    percent 0.64 `shouldEqual` "64%"
    stepZoom true 0.64 `shouldEqual` 0.75 -- after Fit, the ladder
    stepZoom true 0.9 `shouldEqual` 1.0 -- stops at 100% on the way
    stepZoom false 1.0 `shouldEqual` 0.9
    stepZoom true 0.97 `shouldEqual` 1.25 -- never a 3% nudge
    stepZoom false 0.1 `shouldEqual` 0.1
    stepZoom false 1.2 `shouldEqual` 1.0
    stepZoom true 2.0 `shouldEqual` 2.0

  it "#1928: done hidden by default: no done box, no link to one, the reduction on what is left, a note counting them" do
    p <- loadBig
    let
      tg = ticketGraph false p.host (issues p.lists) (const [])
      done = [ "SDPC-49", "SDPC-50", "SDPC-66" ]
      drawn = ids tg.graph
    filter (\k -> any (_ == k) done) drawn `shouldEqual` []
    all (\b -> b.cat /= "done") tg.jira `shouldEqual` true
    filter (\e -> any (_ == e.from) done || any (_ == e.to) done) tg.graph.edges `shouldEqual` []
    -- SDPC-58 is linked only from a done story: it drops with that link
    sort tg.dim `shouldEqual` [ "SDPC-42", "SDPC-55", "SDPC-56" ]
    length tg.graph.nodes `shouldEqual` 22 -- 19 open stories and 3 linked ones
    tg.hiddenDone `shouldEqual` 3
    graphNote tg `shouldEqual` Just "3 done tickets hidden. 8 links not drawn: a longer chain of arrows already shows them."
    sort (map (\e -> e.from <> ">" <> e.to) tg.graph.edges) `shouldEqual` sort (map (\e -> e.from <> ">" <> e.to) (directLinks tg.graph.edges))

  it "#1928: Show done brings them back (the checkbox in the bar, ticked or not), and every story done says so" do
    p <- loadBig
    let
      off = ticketGraph false p.host (issues p.lists) (const [])
      on = ticketGraph true p.host (issues p.lists) (const [])
      bar tg v = htmlFacts (GraphPanel.render ((props tg) { showDone = Just v }))
    filter (\k -> k == "SDPC-49" || k == "SDPC-50" || k == "SDPC-66") (ids on.graph) `shouldEqual` [ "SDPC-49", "SDPC-50", "SDPC-66" ]
    on.hiddenDone `shouldEqual` 0
    has "testid=ai.jira.graph.showDone.box" (bar off false) `shouldEqual` true
    hasText "Show done" (bar off false) `shouldEqual` true
    has "testid=ai.jira.graph.showDone.box" (htmlFacts (GraphPanel.render ((props off) { showDone = Nothing }))) `shouldEqual` false
    has "testid=ai.jira.graph.link.SDPC-49" (bar on true) `shouldEqual` true
    has "testid=ai.jira.graph.link.SDPC-49" (bar off false) `shouldEqual` false
    -- all done: one line, and the checkbox stays to bring them back
    let
      allDone = map (\i -> i { row = i.row { cat = "done" } }) (issues p.lists)
      none = ticketGraph false p.host allDone (const [])
      f = htmlFacts (GraphPanel.render ((props none) { none = jiraNone none, showDone = Just false }))
    length none.graph.nodes `shouldEqual` 0
    jiraNone none `shouldEqual` "Nothing open. Show done to see finished work."
    hasText "Nothing open. Show done to see finished work." f `shouldEqual` true
    has "testid=ai.jira.graph.showDone.box" f `shouldEqual` true
    jiraNone (ticketGraph false p.host [] (const [])) `shouldEqual` "No stories to draw."

  it "#1928: rows: the top row is exactly the open stories with no open blocker; the rest by their longest open chain" do
    p <- loadBig
    let
      tg = ticketGraph false p.host (issues p.lists) (const [])
      rankOf k = M.lookup k tg.ranks
      rowOf n = sort (map (\(Tuple k _) -> k) (filter (\(Tuple _ r) -> r == n) (M.toUnfoldable tg.ranks)))
    rowOf 0 `shouldEqual` [ "SDPC-51", "SDPC-52", "SDPC-63", "SDPC-64" ]
    rowOf 1 `shouldEqual` [ "SDPC-42", "SDPC-43", "SDPC-56", "SDPC-65", "SDPC-67", "SDPC-68", "SDPC-70", "SDPC-72", "SDPC-73" ]
    map rankOf [ "SDPC-57", "SDPC-55", "SDPC-59", "SDPC-61", "SDPC-78" ] `shouldEqual` map Just [ 2, 2, 3, 3, 4 ]
    -- the drawing follows: every top-row box at the top, a blocked one lower
    let lay = Layered.makeRanked tg.graph tg.ranks
    (map _.y <$> traverseKeys lay [ "SDPC-51", "SDPC-52", "SDPC-63", "SDPC-64" ]) `shouldEqual` Just [ L.margin, L.margin, L.margin, L.margin ]
    (map (\r -> r.y > L.margin) (M.lookup "SDPC-43" lay.boxes)) `shouldEqual` Just true
    lay.lone `shouldEqual` []
    -- a done blocker blocks nothing; a chain counts its open links only; done ones (Show done) go under the open
    let
      e a b = { from: a, to: b }
      isD k = k == "d" || k == "d2"
      r = openRanks isD [ "a", "b", "c", "d", "e", "d2", "f" ] [ e "a" "b", e "b" "c", e "d" "c", e "d" "e", e "d" "d2", e "f" "f" ]
    M.toUnfoldable r `shouldEqual` [ Tuple "a" 0, Tuple "b" 1, Tuple "c" 2, Tuple "d" 3, Tuple "d2" 4, Tuple "e" 0, Tuple "f" 1 ]
    -- Show done on: the open rows do not move
    let on = ticketGraph true p.host (issues p.lists) (const [])
    filter (\(Tuple k _) -> k /= "SDPC-49" && k /= "SDPC-50" && k /= "SDPC-66" && k /= "SDPC-58") (M.toUnfoldable on.ranks) `shouldEqual` (M.toUnfoldable tg.ranks :: Array (Tuple String Int))
    map (\k -> M.lookup k on.ranks) [ "SDPC-49", "SDPC-50", "SDPC-66" ] `shouldEqual` map Just [ 5, 5, 5 ]

  it "#1940: a story with no arrow at all goes in the No links grid under the drawing, not the top row; a lone arrow runs straight down" do
    let
      g = { last: 0, days: 0, nodes: map nd [ "A", "B", "C", "D" ], edges: [ { from: "C", to: "D", done: false, problem: false } ] }
      lay = Layered.makeRanked g (M.fromFoldable [ Tuple "A" 0, Tuple "B" 0, Tuple "C" 0, Tuple "D" 1 ])
      headY = L.margin + 2.0 * L.boxH + L.gapY + L.gapY / 2.0
    lay.lone `shouldEqual` [ "A", "B" ]
    lay.loneHeaderY `shouldEqual` Just headY
    (map (\r -> Tuple r.x r.y) <$> traverseKeys lay [ "C", "D" ]) `shouldEqual` Just [ Tuple L.margin L.margin, Tuple L.margin (L.margin + L.boxH + L.gapY) ]
    (map (\r -> Tuple r.x r.y) <$> traverseKeys lay [ "A", "B" ]) `shouldEqual` Just [ Tuple L.margin (headY + L.loneHeader), Tuple (L.margin + L.boxW + L.gapX) (headY + L.loneHeader) ]
    map _.points lay.lines `shouldEqual` [ [ { x: L.margin + L.boxW / 2.0, y: L.margin + L.boxH }, { x: L.margin + L.boxW / 2.0, y: L.margin + L.boxH + L.gapY } ] ]
    -- nothing linked: the grid alone, its heading at the top
    (Layered.makeRanked (g { edges = [] }) M.empty).loneHeaderY `shouldEqual` Just L.margin

  it "#1940: crossing arrows are untangled (rows sorted by their neighbours' median) and each runs straight down" do
    let
      g = { last: 0, days: 0, nodes: map nd [ "A", "B", "C", "D" ], edges: [ { from: "A", to: "D", done: false, problem: false }, { from: "B", to: "C", done: false, problem: false }, { from: "A", to: "C", done: false, problem: false } ] }
      lay = Layered.makeRanked g (M.fromFoldable [ Tuple "A" 0, Tuple "B" 0, Tuple "C" 1, Tuple "D" 1 ])
      xOf k = _.x <$> M.lookup k lay.boxes
    lay.crossings `shouldEqual` 0
    (measure lay).crossings `shouldEqual` 0
    -- the given order (C before D under A, B) crossed A > D with B > C
    -- D under A and C under B: two of the three arrows straight down
    xOf "D" `shouldEqual` xOf "A"
    xOf "C" `shouldEqual` xOf "B"
    (measure lay).vertical `shouldEqual` 2

  it "#1940: the grid's columns: about the drawing's width (4 to 6), evened out so the last row is no stub" do
    Layered.gridCols 3000.0 15 `shouldEqual` 5 -- 6 fit: 3 rows, so 5 a row
    Layered.gridCols 0.0 15 `shouldEqual` 4
    Layered.gridCols 5000.0 14 `shouldEqual` 5 -- 3 rows: 5, 5, 4
    Layered.gridCols 1000.0 7 `shouldEqual` 4 -- 4 fit: 2 rows of 4 and 3
    Layered.gridCols 900.0 3 `shouldEqual` 3
    Layered.gridCols 900.0 0 `shouldEqual` 1

  it "#1940: his SDPC shape (60 open, 25 free to start, 15 with no link): fewer crossings, shorter and straighter arrows, narrower" do
    p <- loadWide
    let
      tg = ticketGraph false p.host (issues p.lists) (const [])
      lay = Layered.makeRanked tg.graph tg.ranks
      m = measure lay
      top0 = map fst (filter (\(Tuple _ r) -> r == 0) (M.toUnfoldable tg.ranks :: Array (Tuple String Int)))
      linkedKeys = nub (concatMap (\e -> [ e.from, e.to ]) tg.graph.edges)
      headY = fromMaybe 0.0 lay.loneHeaderY
      boxes = M.toUnfoldable lay.boxes :: Array (Tuple String L.Rect)
    length tg.graph.nodes `shouldEqual` 60
    length top0 `shouldEqual` 25
    sort lay.lone `shouldEqual` sort (filter (\k -> not (elem k linkedKeys)) top0)
    length lay.lone `shouldEqual` 15
    -- the unlinked under the drawing, every linked story free to start in the top row
    all (\(Tuple k r) -> if elem k lay.lone then r.y > headY else r.y < headY) boxes `shouldEqual` true
    all (\k -> elem k lay.lone || map _.y (M.lookup k lay.boxes) == Just L.margin) top0 `shouldEqual` true
    -- no two boxes overlap; every arrow from its blocker's bottom centre down to the top centre of the story that waits
    all (\(Tuple a r) -> all (\(Tuple b q) -> a == b || r.y /= q.y || N.abs (r.x - q.x) >= L.boxW + L.gapX) boxes) boxes `shouldEqual` true
    all
      ( \l -> not l.back && case M.lookup l.from lay.boxes, M.lookup l.to lay.boxes, A.head l.points, A.last l.points of
          Just f, Just t, Just a, Just b -> a == { x: f.x + L.boxW / 2.0, y: f.y + L.boxH } && b == { x: t.x + L.boxW / 2.0, y: t.y }
          _, _, _, _ -> false
      )
      lay.lines `shouldEqual` true
    -- before (the top row packed from the left, to-do #1928): 31 crossings, 32723 px of arrows, 6 of 55 within 15
    -- degrees of straight down, 5828 px wide
    m.edges `shouldEqual` 55
    (m.crossings <= 18) `shouldEqual` true
    (m.length <= 12000) `shouldEqual` true
    (m.vertical >= 24) `shouldEqual` true
    (m.width <= 4100) `shouldEqual` true
    lay.crossings `shouldEqual` m.crossings

  it "#1928: ready: a green cue and \"Ready\" for its status on exactly the open stories nothing open blocks" do
    p <- loadBig
    let
      tg = ticketGraph false p.host (issues p.lists) (const [])
      on = ticketGraph true p.host (issues p.lists) (const [])
      ready g = sort (map _.id (filter _.ready g.jira))
      h = GraphPanel.render ((props tg) { showDone = Just false })
      f = htmlFacts h
      cues = filter (\c -> S.contains (S.Pattern "ready-go") c) (classFacts h)
    ready tg `shouldEqual` [ "SDPC-51", "SDPC-52", "SDPC-63", "SDPC-64" ]
    ready on `shouldEqual` [ "SDPC-51", "SDPC-52", "SDPC-63", "SDPC-64" ] -- never a done one, nor one a done ticket blocked
    -- the status word alone in green (the key and its dot stay dim): "Ready" for Backlog, In Progress keeps its words
    has "text=SDPC-52 · " f `shouldEqual` true
    has "text=SDPC-64 · In Progress" f `shouldEqual` true
    length (filter (_ == "text=Ready") f) `shouldEqual` 2 -- SDPC-51 and SDPC-52 (63 and 64 are in progress)
    length (filter (_ == "class=go") (classFacts h)) `shouldEqual` 2 -- only "Ready" is green: an in-progress status stays plain
    readyLead tg `shouldEqual` Just "Free to start: SDPC-51, SDPC-52. Unblocked, in progress: SDPC-63, SDPC-64."
    has "text=Free to start: SDPC-51, SDPC-52. Unblocked, in progress: SDPC-63, SDPC-64." f `shouldEqual` true
    hasText "SDPC-43 · Backlog" f `shouldEqual` true -- blocked: Jira's words
    length cues `shouldEqual` 4

  it "AC2: a cycle (A blocks B blocks A, a parent that also blocks) still lays out" do
    p <- loadPage
    let
      extra = [ { key: "ABC-12", rel: "blocks", summary: "x", status: "", cat: "" }, { key: "ABC-10", rel: "blocks", summary: "x", status: "", cat: "" } ]
      cyc = map (\i -> if i.row.key == "ABC-14" then i { row = i.row { links = i.row.links <> extra } } else i) (issues p.lists)
      lay = L.make (ticketGraph true p.host cyc (const [])).graph 3 900.0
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
    let f = htmlFacts (GraphPanel.render (props (ticketGraph true p.host (issues p.lists) (jiraWork todos agents))))
    has "testid=ai.jira.graph.link.ABC-12" f `shouldEqual` true
    has "testid=ai.jira.graph.link.OPS-7" f `shouldEqual` true
    has "text=ABC-14 · To Do" f `shouldEqual` true
    has "testid=ai.jira.graph.work.ABC-12" f `shouldEqual` true
    has "text=Agent: fix ABC-12 limi… +1" f `shouldEqual` true -- cut to fit the box; "+1": a to-do too
    has "testid=ai.jira.graph.work.ABC-14" f `shouldEqual` true -- #428: no work on it, but it waits on a story in another epic
    hasText "Rate limiting" f `shouldEqual` true
    has "testid=ai.jira.graph.work.ABC-15" f `shouldEqual` false

  it "the tab in Graph mode keeps its chips and lines and draws the graph; a ticket's page still wins; the sample never draws one" do
    p <- loadPage
    let st = applyPage now p noJira
    let tg = ticketGraph true p.host (issues p.lists) (const [])
    let draw open graph j = htmlFacts (JiraPanel.render { jira: j, pick: Nothing, filter: "", now, open, doneOpen: false, graph })
    let g = draw Nothing (Just (props tg)) st
    has "testid=ai.jira.lists" g `shouldEqual` true
    has "testid=ai.jira.graph.legend" g `shouldEqual` true
    has "testid=ai.jira.graph.link.ABC-13" g `shouldEqual` true
    has "testid=ai.jira.group.upNext" g `shouldEqual` false
    hasText "Tap a box to open it in Jira" g `shouldEqual` true
    hasText "Each frame is an epic" g `shouldEqual` true
    hasText "Dashed arrow" g `shouldEqual` false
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
  nd k = { id: k, type: "jira", todo: Nothing, kind: Nothing, title: Just k, status: Just "", order: Just 0, agent: Nothing, change: Nothing, label: Just k, problem: Nothing, unseen: false }
  traverseKeys lay ks = let rs = mapMaybe (\k -> M.lookup k lay.boxes) ks in if length rs == length ks then Just rs else Nothing
  linksOf k is = case find (\i -> i.row.key == k) is of
    Just i -> i.row.links
    Nothing -> []
