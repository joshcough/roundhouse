-- | Story #428 (docs/plans/2026-12-21-jira-epics.md): the Jira graph in a frame per epic. The fixture is GET /v1/jira
-- | shaped like his SDPC board: 5 epics (Person, Cases, Organizations, Notifications, Reporting), 33 stories, blocks
-- | links across epics, 4 tickets with no epic and one linked ticket outside the lists (SDPC-60). Each `it` names the
-- | criterion it checks.
module Test.JiraEpicsSpec where

import Prelude

import Component.GraphPanel as GraphPanel
import Component.JiraGraph (TicketGraph, epicLead, epicReady, waitsFit, epicName, focusEpic, jiraKey, linkedGroup, noEpic, ticketGraph)
import Component.JiraHelpers (issues)
import Data.Array (all, any, concatMap, filter, find, length, mapWithIndex, nub, sort, zip)
import Data.Array as A
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.Tuple (Tuple(..))
import Data.Foldable (maximum)
import Graph.Framed (Framed, headH, makeFramed)
import Bridge.Types.Jira (JiraPage)
import Effect.Aff (Aff)
import Data.String as S
import Graph.Layout (Rect)
import Test.JiraGraphSpec (classFacts, loadFile)
import Test.PlanSpec (has, hasText)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

load :: Aff JiraPage
load = loadFile "test/fixtures/jira-graph-epics.json"

-- | To-do #2046: made up (ACME keys, invented titles), shaped like his busy board: 12 epics of 1 to 10 stories, 4 with
-- | no epic, ~25 links inside epics, 30 across them, 18 linked tickets not in the lists.
loadBig :: Aff JiraPage
loadBig = loadFile "test/fixtures/jira-graph-epics-big.json"

framedProps :: Number -> Maybe String -> TicketGraph -> TicketGraph -> GraphPanel.Props
framedProps room pick whole tg = { readyList: pick >>= \k -> epicReady k tg, epics: tg.epics, chips: whole.epics, epicPick: pick, graph: Just tg.graph, missing: false, room, flash: Nothing, ids: "ai.jira.graph", badge: const Nothing, ordered: false, lone: "No links", none: "No tickets to draw.", wide: Nothing, dim: tg.dim, group: false, mr: false, dashed: [], bar: const Nothing, note: Nothing, jira: tg.jira, zoom: Just 1.0, key: Just jiraKey, ranks: Just tg.ranks, showDone: Just false, lead: Nothing }

epicOf :: TicketGraph -> String -> String
epicOf tg id = fromMaybe "?" (_.epic <$> find (\b -> b.id == id) tg.jira)

layoutOf :: Number -> TicketGraph -> Framed
layoutOf room tg = makeFramed room tg.graph tg.ranks (epicOf tg) (map _.key tg.epics)

inside :: Rect -> Rect -> Boolean
inside inner outer = inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h

overlaps :: Rect -> Rect -> Boolean
overlaps a b = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h

-- | A square segment through a box's inside (its edge shrunk by 1 px, so an arrow may start or end on the edge).
through :: { x :: Number, y :: Number } -> { x :: Number, y :: Number } -> Rect -> Boolean
through p q r =
  let
    x0 = r.x + 1.0
    x1 = r.x + r.w - 1.0
    y0 = r.y + 1.0
    y1 = r.y + r.h - 1.0
  in
    if p.x == q.x then p.x > x0 && p.x < x1 && max p.y q.y > y0 && min p.y q.y < y1
    else p.y > y0 && p.y < y1 && max p.x q.x > x0 && min p.x q.x < x1

spec :: Spec Unit
spec = describe "the Jira graph's epic frames (story #428)" do
  it "AC1, AC5: each story's group is its epic (parent); no parent: No epic; a ticket only a link names: Linked; epics in the order met" do
    p <- load
    let tg = ticketGraph true p.host (issues p.lists) (const [])
    map _.key tg.epics `shouldEqual` [ "SDPC-70", "SDPC-80", "SDPC-41", "SDPC-90", "SDPC-95", noEpic, linkedGroup ]
    map _.title tg.epics `shouldEqual` [ "Person — PPP-70", "Cases — PPP-72", "Organizations — PPP-66", "Notifications and reminders — PPP-75", "Reporting — PPP-78", "No epic", "Linked, not in these lists" ]
    map _.name tg.epics `shouldEqual` [ "Person", "Cases", "Organizations", "Notifications and reminders", "Reporting", "No epic", "Linked, not in these lists" ]
    -- every story the lists hold sits in its parent's group (the epics themselves are no box)
    let rows = filter (\i -> i.row.kind /= Just "Epic") (issues p.lists)
    all (\i -> epicOf tg i.row.key == fromMaybe noEpic (_.key <$> find (\l -> l.rel == "parent") i.row.links)) rows `shouldEqual` true
    sort (map _.id (filter (\b -> b.epic == noEpic) tg.jira)) `shouldEqual` [ "SDPC-101", "SDPC-102", "SDPC-103", "SDPC-104" ]
    map _.id (filter (\b -> b.epic == linkedGroup) tg.jira) `shouldEqual` [ "SDPC-60" ]
    (find (\e -> e.key == "SDPC-70") tg.epics >>= _.url) `shouldEqual` Just "https://acme.atlassian.net/browse/SDPC-70"
    epicName "Plain title" `shouldEqual` "Plain title"

  it "AC1: a sub-task goes in its story's epic; the epic's title from the link when no list holds the epic" do
    let
      row key kind links = { row: { key, summary: key <> " words", status: "", cat: "new", assignee: Nothing, kind: Just kind, url: Nothing, links }, lists: [ "x" ] }
      par k = { key: k, rel: "parent", summary: "Billing — PPP-9", status: "", cat: "new" }
      tg = ticketGraph true Nothing [ row "B-2" "Story" [ par "B-1" ], row "B-3" "Sub-task" [ (par "B-2") { summary = "B-2 words" } ] ] (const [])
    map _.key tg.epics `shouldEqual` [ "B-1" ]
    map _.title tg.epics `shouldEqual` [ "Billing — PPP-9" ]
    map _.epic tg.jira `shouldEqual` [ "B-1", "B-1" ]

  it "AC3, AC5: each frame's counts: ready to start (green, not started) and open (not done); Person: 2 of 8" do
    p <- load
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    map (\e -> Tuple e.key (Tuple e.ready e.open)) tg.epics `shouldEqual`
      [ Tuple "SDPC-70" (Tuple 2 8), Tuple "SDPC-80" (Tuple 1 7), Tuple "SDPC-41" (Tuple 2 5), Tuple "SDPC-90" (Tuple 1 4), Tuple "SDPC-95" (Tuple 0 2), Tuple noEpic (Tuple 3 4), Tuple linkedGroup (Tuple 0 0) ]
    all (\e -> e.ready == length (filter (\b -> b.epic == e.key && b.ready && b.cat == "new") tg.jira)) tg.epics `shouldEqual` true
    -- review: a box names its open blockers in other epics (SDPC-76 waits on Organizations' SDPC-43; SDPC-82 on Person's SDPC-73)
    (_.waits <$> find (\b -> b.id == "SDPC-76") tg.jira) `shouldEqual` Just [ "Also waits on Organizations" ]
    (_.waits <$> find (\b -> b.id == "SDPC-82") tg.jira) `shouldEqual` Just [ "Waits on Person" ]
    (_.waits <$> find (\b -> b.id == "SDPC-74") tg.jira) `shouldEqual` Just []
    (_.waits <$> find (\b -> b.id == "SDPC-93") tg.jira) `shouldEqual` Just [ "Also waits on Person, Cases" ]
    (_.waits <$> find (\b -> b.id == "SDPC-72") tg.jira) `shouldEqual` Just [ "Waits on SDPC-101 (no epic)" ]
    (_.waits <$> find (\b -> b.id == "SDPC-79") tg.jira) `shouldEqual` Just [ "Waits on SDPC-60 (not listed)" ] -- "Also" does not fit
    sort (map _.id (filter (\b -> b.epic == "SDPC-70" && b.ready) tg.jira)) `shouldEqual` [ "SDPC-73", "SDPC-77", "SDPC-78" ]

  it "AC1, AC5, #2046: the box layout: every box inside its epic's frame; frames side by side when wide, one column on a phone, never overlapping" do
    p <- load
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    let check room = do
          let fr = layoutOf room tg
          let frameOf k = _.rect <$> find (\f -> f.key == k) fr.frames
          map _.key fr.frames `shouldEqual` map _.key tg.epics
          all (\(Tuple id r) -> maybe' false (inside r) (frameOf (epicOf tg id))) (M.toUnfoldable fr.layout.boxes :: Array (Tuple String Rect)) `shouldEqual` true
          M.size fr.layout.boxes `shouldEqual` length tg.graph.nodes
          -- frames (with their headers) never overlap, and none is wider than the room unless one frame alone is
          let withHead r = r { y = r.y - headH, h = r.h + headH }
          any (\(Tuple i x) -> any (\(Tuple j y) -> i < j && overlaps (withHead x.rect) (withHead y.rect)) (mapWithIndex Tuple fr.frames)) (mapWithIndex Tuple fr.frames) `shouldEqual` false
          pure fr
    wide <- check 1180.0
    phone <- check 358.0
    -- wide: the first row holds more than one frame; phone: every frame at the left edge, one under another
    (length (filter (\f -> f.rect.y == (fromMaybe 0.0 (_.rect.y <$> A.head wide.frames))) wide.frames) > 1) `shouldEqual` true
    all (\f -> f.rect.x == 0.0) phone.frames `shouldEqual` true
    (wide.layout.size.h < phone.layout.size.h) `shouldEqual` true

  it "#2046: no drawn arrow leaves its frame: only links inside one epic are lines, every point inside the frame (his busy board's shape)" do
    p <- loadBig
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    length tg.epics `shouldEqual` 14 -- 12 epics, No epic, Linked
    let fr = layoutOf 1180.0 tg
    let frameOf k = _.rect <$> find (\f -> f.key == k) fr.frames
    let inFrame l = case frameOf (epicOf tg l.from) of
          Just r -> epicOf tg l.from == epicOf tg l.to && all (\pt -> pt.x >= r.x && pt.x <= r.x + r.w && pt.y >= r.y && pt.y <= r.y + r.h) l.points
          Nothing -> false
    all inFrame fr.layout.lines `shouldEqual` true
    sort (map (\l -> l.from <> ">" <> l.to) fr.layout.lines) `shouldEqual` sort (map (\e -> e.from <> ">" <> e.to) (filter (\e -> epicOf tg e.from == epicOf tg e.to) tg.graph.edges))
    (length (filter (\e -> epicOf tg e.from /= epicOf tg e.to) tg.graph.edges) > 20) `shouldEqual` true

  it "#2053: wide, the frames fill the panel in columns (no column holds everything) and Fit stays readable; a phone stacks them" do
    p <- loadBig
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    let fr = layoutOf 1180.0 tg
    let cols = nub (map _.rect.x fr.frames)
    (length cols >= 3) `shouldEqual` true
    let most = fromMaybe 0 (maximum (map (\x -> length (filter (\f -> f.rect.x == x) fr.frames)) cols))
    (most * 2 < length fr.frames) `shouldEqual` true
    -- Fit in a 1180 x 590 panel: at least 35% here (the frames kept in reading order cost a little), and the drawing
    -- uses most of the panel's width at that size
    let fit = min (1180.0 / fr.layout.size.w) (590.0 / fr.layout.size.h)
    (fit >= 0.35) `shouldEqual` true
    (fr.layout.size.w * min 1.0 fit >= 0.6 * 1180.0) `shouldEqual` true
    all (\f -> f.rect.x == 0.0) (layoutOf 358.0 tg).frames `shouldEqual` true

  it "#2046: every open blocker in another frame is named on the box (its epic, or its key when it has no epic or is not listed), in words that fit" do
    p <- loadBig
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    let rows = issues p.lists
    let isOpen k = maybe true (\i -> i.row.cat /= "done") (find (\i -> i.row.key == k) rows)
    let wordFor k = case find (\b -> b.id == k) tg.jira of
          Just b | b.epic == noEpic -> k -- the first line may drop "(no epic)" to fit; the rest keep it
          Just b | b.epic == linkedGroup -> k
          Just b -> fromMaybe "?" (_.name <$> find (\e -> e.key == b.epic) tg.epics)
          Nothing -> k
    let blockersOf b = map _.key (filter (\l -> l.rel == "blockedBy" && isOpen l.key && A.elem l.key (map _.id tg.jira)) (maybe [] (_.row.links) (find (\i -> i.row.key == b.id) rows)))
    let named b = all (\k -> epicOf tg k == b.epic || any (S.contains (S.Pattern (wordFor k))) b.waits) (blockersOf b)
    map _.id (filter (\b -> not (named b)) (filter (\b -> not b.outside) tg.jira)) `shouldEqual` []
    (length (filter (\b -> not (A.null b.waits)) tg.jira) > 15) `shouldEqual` true
    -- the first line fits the box (the rest are in its label): none is cut
    map _.id (filter (\b -> maybe false (\w -> S.length w > (if length b.waits > 1 then waitsFit - 3 else waitsFit)) (A.head b.waits)) tg.jira) `shouldEqual` []

  it "AC4, AC5: the grid of boxes with no arrow in their frame: one column on a phone; when wide, 2 to 4 columns, the count nearest square (No epic here: 4 boxes, 2 by 2)" do
    p <- load
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    let ys room = nub (map _.y (A.catMaybes (map (\b -> M.lookup b.id (layoutOf room tg).layout.boxes) (filter (\b -> b.epic == noEpic) tg.jira))))
    length (ys 358.0) `shouldEqual` 4
    length (ys 1180.0) `shouldEqual` 2

  it "AC3: an epic picked: its frame first, the other frames only what links to it, the lead names its stories free to start" do
    p <- load
    let all' = ticketGraph false p.host (issues p.lists) (const [])
    let tg = focusEpic "SDPC-70" all'
    map _.key tg.epics `shouldEqual` [ "SDPC-70", "SDPC-80", "SDPC-41", "SDPC-90", "SDPC-95", noEpic, linkedGroup ]
    map _.note tg.epics `shouldEqual` [ Nothing, Just "only what links to Person", Just "only what links to Person", Just "only what links to Person", Just "only what links to Person", Just "only what links to Person", Just "only what links to Person" ]
    let mine = map _.id (filter (\b -> b.epic == "SDPC-70") tg.jira)
    length mine `shouldEqual` 8
    all (\b -> b.epic == "SDPC-70" || any (\e -> (e.from == b.id && A.elem e.to mine) || (e.to == b.id && A.elem e.from mine)) tg.graph.edges) tg.jira `shouldEqual` true
    all (\e -> A.elem e.from mine || A.elem e.to mine) tg.graph.edges `shouldEqual` true
    epicLead "SDPC-70" tg `shouldEqual` Just "Ready to start in Person: SDPC-73, SDPC-77. In progress, nothing blocks it: SDPC-78."
    epicLead "SDPC-95" (focusEpic "SDPC-95" all') `shouldEqual` Just "Nothing in Reporting is ready to start: each open story waits on another."
    (map (\x -> x.key <> " " <> x.title) <<< _.start <$> epicReady "SDPC-70" tg) `shouldEqual` Just [ "SDPC-73 Create a Person", "SDPC-77 A Person's contact channels: email, phone and mail" ]
    -- a key the graph has no frame for: the whole graph
    map _.key (focusEpic "NOPE-1" all').epics `shouldEqual` map _.key all'.epics

  it "AC1, AC3: drawn: a frame per epic with its key (a link to it), title and counts; a chip per epic with its ready count; no arrow across frames" do
    p <- load
    let tg = ticketGraph false p.host (issues p.lists) (const [])
    let f = htmlFacts (GraphPanel.render (framedProps 1180.0 Nothing tg tg))
    all (\k -> has ("testid=ai.jira.graph.frame." <> k) f) [ "SDPC-70", "SDPC-80", "SDPC-41", "SDPC-90", "SDPC-95", "none", "~linked" ] `shouldEqual` true
    has "testid=ai.jira.graph.epicLink.SDPC-70" f `shouldEqual` true
    has "text=Person — PPP-70" f `shouldEqual` true
    has "text=2 ready to start · 8 open" f `shouldEqual` true
    has "text=No epic" f `shouldEqual` true
    has "testid=ai.jira.graph.epic.all" f `shouldEqual` true
    has "testid=ai.jira.graph.epic.0" f `shouldEqual` true
    has "text=Person · " f `shouldEqual` true
    has "text=2 ready" f `shouldEqual` true
    has "testid=ai.jira.graph.epic.6" f `shouldEqual` false -- no chip for the linked tickets
    hasText "epics not drawn" f `shouldEqual` false
    has "testid=ai.jira.graph.keyBox" f `shouldEqual` true
    any (\c -> S.contains (S.Pattern " cross") c && S.contains (S.Pattern "edge") c) (classFacts (GraphPanel.render (framedProps 1180.0 Nothing tg tg))) `shouldEqual` false
    -- picked: its lead, the other frames say what they leave out
    let g = htmlFacts (GraphPanel.render (framedProps 1180.0 (Just "SDPC-70") tg (focusEpic "SDPC-70" tg)))
    has "text=Ready to start in Person (2):" g `shouldEqual` true
    has "testid=ai.jira.graph.ready.SDPC-73" g `shouldEqual` true
    has "text= Create a Person" g `shouldEqual` true
    has "href=https://acme.atlassian.net/browse/SDPC-73" g `shouldEqual` true
    has "testid=ai.jira.graph.ready.SDPC-78" g `shouldEqual` true
    has "text=only what links to Person" g `shouldEqual` true
    has "testid=ai.jira.graph.readyList" f `shouldEqual` false -- All epics: no list
    -- no epics given (the other graphs): no frame, no chip
    let h = htmlFacts (GraphPanel.render ((framedProps 1180.0 Nothing tg tg) { epics = [], chips = [] }))
    any (\x -> x == "testid=ai.jira.graph.epics" || x == "testid=ai.jira.graph.frame.SDPC-70") h `shouldEqual` false
  where
  maybe' d fn m = case m of
    Just x -> fn x
    Nothing -> d
