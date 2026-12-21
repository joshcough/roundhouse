-- | A graph drawn as SVG with the app's own layout (Graph.Layout): ready bright, blocked greyed, done faded, a problem
-- | orange, lone rows in a grid under the drawing ("No waits"; the MR graph's "Other MRs"). Click or Enter on a box
-- | jumps to its row in To do / Agents / MRs. #2026: drawn inside its lane (the to-do graph from GET /v1/todos/graph,
-- | the MR graph from Component.MrGraph); wider than its lane, a Wide button opens it over the board. An older bridge
-- | (404) says so. `mr` (the MR graph): MR and to-do boxes drawn apart (an MR: its ref big and an "MR" tag; a to-do:
-- | smaller, dotted, a checkbox and a "To do" tag), the `dashed` edges (a to-do naming an MR) dashed, and a legend.
module Component.GraphPanel
  ( Props
  , Badge
  , badgeWidth
  , mrBox
  , render
  , targetOf
  , wrap
  , wideHelps
  ) where

import Prelude

import Bridge.Types.Graph (Graph, Node, isBlocked, isDone, isTodo)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.RowActions as RowActions
import Component.JiraGraph (EpicGroup, EpicReady, JiraBox, linkedGroup, noEpic, waitsFit)
import Component.TodoGraph (groupName, groupOf, kindClass)
import Component.View (empty, testId)
import Data.Array (elem, foldl, index, last, mapWithIndex, null, snoc, take, uncons)
import Data.Array as A
import Data.Int (floor, toNumber)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), length, split)
import Data.String as S
import Data.Tuple (Tuple(..))
import Graph.Layout (Point)
import Graph.Zoom (ZoomOp(..), maxZoom, minZoom, percent)
import Web.Event.Event (EventType(..))
import Graph.Layout as L
import Graph.Layered as Layered
import Graph.Framed as Framed
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Attributes.Path (CommandPositionReference(..), c, l, m)
import Halogen.Svg.Elements as SE
import Web.UIEvent.KeyboardEvent as KE

-- | `ids`: the test-id prefix ("ai.todos.graph", "ai.changes.graph"); `wide`: the Wide button's action (none: in the
-- | overlay itself). `jira` (story #363): the Jira graph's boxes (a link to the ticket, its category, its live work).
-- | `zoom` (to-do #1907): the drawing's scale, with the zoom bar over it and the drawing in a frame of its own that
-- | scrolls both ways and zooms on a pinch or ctrl/cmd + wheel (Nothing: no zoom, as before). `key`: a line saying
-- | what the boxes and arrows mean, over the drawing (in the lane and in the Wide sheet alike). `ranks` (to-do #1928):
-- | each box's row, given (Graph.Layered makeRanked: a layered drawing, arrows straight down where they can be, boxes with no link in a grid under it; Nothing: the longest path, as before). `showDone`: the Show done
-- | checkbox in the bar, and whether it is on (Nothing: no checkbox). `lead`: a line in plain text over the key (the
-- | Jira graph: the stories free to start).
-- | `badge` (story #399): a box's work-order badge by its id; `ordered`: inside a row the boxes keep their order
-- | (Graph.Layout makeOrdered).
-- | Story #428: `epics` (the Jira graph): a frame per group, in this order, each box in its JiraBox's epic's frame
-- | (Graph.Framed; [] draws no frames); `chips`: the epics' chips over the graph (All first), `epicPick` the one on.
type Props = { readyList :: Maybe EpicReady, epics :: Array EpicGroup, chips :: Array EpicGroup, epicPick :: Maybe String,  badge :: String -> Maybe Badge, ordered :: Boolean, graph :: Maybe Graph, missing :: Boolean, room :: Number, flash :: Maybe String, ids :: String, lone :: String, none :: String, wide :: Maybe Action, dim :: Array String, group :: Boolean, mr :: Boolean, dashed :: Array String, bar :: Node -> Maybe RowActions.Bar, note :: Maybe String, jira :: Array JiraBox, zoom :: Maybe Number, key :: Maybe String, ranks :: Maybe (Map String Int), showDone :: Maybe Boolean, lead :: Maybe String }

-- | Story #399: a box's badge on its top-left corner. tone: "num" (its number in the work order, gold), "warn" (planned
-- | before its own blocker: a warning mark and the number), "now" (being worked on). next: the next one up (the ok
-- | border and "Next up"). sub: words that replace the state on the box's last line; label: read out with the box.
type Badge = { text :: String, tone :: String, next :: Boolean, sub :: Maybe String, label :: String }

-- | The badge's width: its words in mono 11 (about 6.6 px a character), the warning mark, at least round.
badgeWidth :: Badge -> Number
badgeWidth b = max 20.0 (12.0 + 6.6 * toNumber (length b.text) + (if b.tone == "warn" then 12.0 else 0.0))

targetOf :: Node -> Maybe String
targetOf n
  | isTodo n = (\t -> "todo:" <> show t) <$> n.todo
  | n.type == "agent" = (\a -> "agent:" <> a) <$> n.agent
  | n.type == "change" = (\x -> "change:" <> x) <$> n.change
  | n.type == "story" = Just ("story:" <> n.id) -- story #177: opens the story's page
  | otherwise = Nothing

-- | In the MR graph (`mr`), how a box is drawn: "mr-change" (its ref big, an MR tag) or "mr-todo" (smaller, dotted, a
-- | checkbox and a To do tag); "" elsewhere (the to-do graph draws every box alike).
mrBox :: Boolean -> Node -> String
mrBox mr n
  | not mr = ""
  | isTodo n = "mr-todo"
  | n.type == "change" = "mr-change"
  | otherwise = ""

-- | A title in at most `lines` lines of at most `width` characters, cut by words, "…" when it does not fit.
wrap :: Int -> Int -> String -> Array String
wrap width lines s =
  let
    ws = split (Pattern " ") s
    go acc w = case last acc of
      Just cur | length cur + 1 + length w <= width -> snoc (take (A.length acc - 1) acc) (cur <> " " <> w)
      _ -> snoc acc (if length w > width then S.take (width - 1) w <> "…" else w)
    all = foldl go [] ws
  in
    if A.length all <= lines then all
    else snoc (take (lines - 1) all) (let x = fromMaybe "" (index all (lines - 1)) in (if length x >= width then S.take (width - 1) x else x) <> "…")

-- | To-do #960: the Wide sheet draws a graph at the window's width less its padding (96 px); it helps only where that
-- | is wider than the lane's room. On a phone the lane is the window: Wide gave the same width and still scrolled sideways.
wideHelps :: Number -> Number -> Boolean
wideHelps window room = window - 96.0 > room + 1.0

render :: forall w. Props -> HH.HTML w Action
render p = case p.graph of
  _ | p.missing -> empty (p.ids <> ".empty") "This bridge has no graph yet."
  Nothing -> empty (p.ids <> ".empty") "Loading…"
  Just g | null g.nodes -> case p.showDone of
    Just on -> HH.div [ cls [ "graph-wrap" ] ] [ empty (p.ids <> ".empty") p.none, HH.div [ cls [ "graph-zoom" ] ] [ doneBox on ] ]
    Nothing -> empty (p.ids <> ".empty") p.none
  Just g ->
    let
      framed = if null p.epics then Nothing else Just (Framed.makeFramed (max 0.0 p.room) g (fromMaybe M.empty p.ranks) epicOfBox (map _.key p.epics))
      lay = case framed of
        Just fr -> fr.layout
        Nothing -> if p.ordered then L.makeOrdered g 3 (max 0.0 p.room) else if isJust p.ranks then Layered.makeRanked g (fromMaybe M.empty p.ranks) else if p.group then L.makeGrouped g 3 (max 0.0 p.room) groupOf else L.make g 3 (max 0.0 p.room)
      byId = M.fromFoldable (map (\n -> Tuple n.id n) g.nodes)
    in
      HH.div [ cls [ "graph-wrap", clsIf (isJust p.zoom) "zoomable" ], testId (p.ids <> ".view") ]
        [ case p.wide of
            Just a | lay.size.w * z > p.room + 1.0 -> HH.button [ cls [ "chip", "graph-wide" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> a, testId (p.ids <> ".wide"), HP.title "Wider than the lane: open it over the board (Esc closes)" ] [ HH.text "Wide ⤢" ]
            _ -> HH.text ""
        , chipRow
        , if p.mr then legend else HH.text ""
        , readyBox
        , case p.lead of
            Just t -> HH.p [ cls [ "graph-lead" ], testId (p.ids <> ".lead") ] [ HH.text t ]
            Nothing -> HH.text ""
        , case p.key of
            Just t | not (null p.epics) -> HH.details [ cls [ "graph-key" ], testId (p.ids <> ".keyBox") ] [ HH.summary [ testId (p.ids <> ".keyOpen") ] [ HH.text "What the colours and arrows mean" ], HH.p [ cls [ "dim", "plan-legend" ], testId (p.ids <> ".legend") ] [ HH.text t ] ]
            Just t -> HH.p [ cls [ "dim", "plan-legend" ], testId (p.ids <> ".legend") ] [ HH.text t ]
            Nothing -> HH.text ""
        , case p.note of
            Just t -> HH.div [ cls [ "dim", "hidden-count" ], testId (p.ids <> ".hidden") ] [ HH.text t ]
            Nothing -> HH.text ""
        , case p.zoom of
            Just _ -> zoomBar lay.size
            Nothing -> HH.text ""
        , pan lay $ SE.svg [ SA.viewBox 0.0 0.0 lay.size.w lay.size.h, SA.width (lay.size.w * z), SA.height (lay.size.h * z), SA.classes [ HH.ClassName "graph" ], testId (p.ids <> ".drawing") ]
            ( maybe [] (map frameSvg <<< _.frames) framed
                <> map (line []) lay.lines
                <>
                  ( case lay.loneHeaderY of
                      Just y -> [ SE.text [ SA.x L.margin, SA.y (y + 24.0), SA.classes [ HH.ClassName "lone-head" ], testId (p.ids <> ".lone") ] [ HH.text p.lone ] ]
                      Nothing -> []
                  )
                <> map (\gr -> SE.text [ SA.x L.margin, SA.y (gr.y + 14.0), SA.classes [ HH.ClassName "lone-sub", HH.ClassName (groupClass gr.key) ], testId (p.ids <> ".lone." <> show gr.key) ] [ HH.text (groupName gr.key) ]) lay.loneGroups
                <> map (box byId) (M.toUnfoldable lay.boxes)
            )
        ]
  where
  z = fromMaybe 1.0 p.zoom
  -- #428: a box's frame (a box the Jira boxes do not name: none, so not drawn)
  epicOfBox id = maybe "\x00" _.epic (A.find (\j -> j.id == id) p.jira)
  -- #428 (review): the picked epic's stories free to start, by title, each a link to it in Jira
  readyBox = case p.readyList of
    Nothing -> HH.text ""
    Just r ->
      let
        item x = HH.li_ [ case x.url of
          Just u -> HH.a [ HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", testId (p.ids <> ".ready." <> x.key) ] [ HH.span [ cls [ "mono" ] ] [ HH.text x.key ], HH.text (" " <> x.title) ]
          Nothing -> HH.span [ testId (p.ids <> ".ready." <> x.key) ] [ HH.span [ cls [ "mono" ] ] [ HH.text x.key ], HH.text (" " <> x.title) ]
          ]
        part k words xs = if null xs then [] else [ HH.p [ cls [ "epic-ready-head" ], testId (p.ids <> ".ready" <> (if k == "start" then "Start" else "Going")) ] [ HH.text words ], HH.ul [ cls [ "epic-ready-list", "ready-" <> k ] ] (map item xs) ]
      in
        HH.div [ cls [ "epic-ready" ], testId (p.ids <> ".readyList") ]
          ( if null r.start && null r.going then [ HH.p [ cls [ "epic-ready-head" ], testId (p.ids <> ".readyNone") ] [ HH.text ("Nothing in " <> r.name <> " is ready to start: each open story waits on another.") ] ]
            else part "start" ("Ready to start in " <> r.name <> " (" <> show (A.length r.start) <> "):") r.start <> part "going" ("Already in progress, not blocked (" <> show (A.length r.going) <> "):") r.going
          )
  -- #428: All, then a chip per epic with its ready count (the linked tickets get none)
  chipRow = if null p.chips then HH.text "" else
    HH.div [ cls [ "subtabs", "epic-chips" ], testId (p.ids <> ".epics"), HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Epics" ]
      ( [ HH.button [ cls [ "subtab", clsIf (p.epicPick == Nothing) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> JiraEpic Nothing, testId (p.ids <> ".epic.all"), HP.attr (HH.AttrName "aria-pressed") (if p.epicPick == Nothing then "true" else "false") ] [ HH.text "All epics" ] ]
          <> mapWithIndex
            ( \i e -> HH.button
                [ cls [ "subtab", clsIf (p.epicPick == Just e.key) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> JiraEpic (Just e.key), testId (p.ids <> ".epic." <> show i)
                , HP.attr (HH.AttrName "aria-pressed") (if p.epicPick == Just e.key then "true" else "false")
                , HP.title ((if e.key == noEpic then "" else e.key <> " ") <> e.title)
                , HP.attr (HH.AttrName "aria-label") ((if e.key == noEpic then "No epic" else e.name <> " epic, " <> e.key) <> ": " <> show e.ready <> " ready to start")
                ]
                [ HH.text (e.name <> " · "), HH.span [ cls [ "epic-count", clsIf (e.ready > 0) "go" ] ] [ HH.text (show e.ready <> " ready") ] ]
            )
            (A.filter (\e -> e.key /= linkedGroup) p.chips)
      )
  -- #428: a frame and the header over it, left-aligned (a lane or a phone shows its left edge): the epic's title,
  -- then its key and counts; the header is a link to the epic in Jira
  frameSvg fr = case A.find (\e -> e.key == fr.key) p.epics of
    Nothing -> HH.text ""
    Just e ->
      let
        r = fr.rect
        tid = if e.key == noEpic then "none" else e.key
        counts = case e.note of
          Just t -> t
          Nothing | e.key == linkedGroup -> "only a link from a story names these"
          Nothing -> show e.ready <> " ready to start · " <> show e.open <> " open"
        hasKey = e.key /= noEpic && e.key /= linkedGroup
        seen = min r.w (if p.room > 0.0 then p.room - 24.0 else r.w)
        room = max 8 (fromCharCount ((seen - 8.0) / 8.2))
        keyW = if hasKey then 7.4 * toNumber (length e.key) else 0.0
        head =
          [ SE.rect [ SA.x r.x, SA.y (r.y - 44.0), SA.width (min r.w seen), SA.height 42.0, SA.classes [ HH.ClassName "epic-hit" ] ]
          , SE.text [ SA.x (r.x + 2.0), SA.y (r.y - 26.0), SA.classes [ HH.ClassName "epic-title" ], testId (p.ids <> ".frameTitle." <> tid) ] [ HH.elementNS svgNS (HH.ElemName "title") [] [ HH.text e.title ], HH.text (fit room e.title) ]
          ]
            <> (if hasKey then [ SE.text [ SA.x (r.x + 2.0), SA.y (r.y - 8.0), SA.classes [ HH.ClassName "epic-key" ] ] [ HH.text e.key ] ] else [])
            <> [ SE.text [ SA.x (r.x + 2.0 + (if hasKey then keyW + 10.0 else 0.0)), SA.y (r.y - 8.0), SA.classes [ HH.ClassName "epic-counts", HH.ClassName (if e.ready > 0 && e.note == Nothing then "go" else "") ], testId (p.ids <> ".frameCounts." <> tid) ] [ HH.elementNS svgNS (HH.ElemName "title") [] [ HH.text counts ], HH.text (fit (max 8 (fromCharCount ((min r.w seen - 4.0 - (if hasKey then keyW + 10.0 else 0.0)) / 7.0))) counts) ] ]
        headLink = case e.url of
          Just u | hasKey -> [ HH.elementNS svgNS (HH.ElemName "a") [ HP.attr (HH.AttrName "href") u, HP.attr (HH.AttrName "target") "_blank", HP.attr (HH.AttrName "rel") "noopener noreferrer", HP.attr (HH.AttrName "aria-label") ("Epic " <> e.key <> ": " <> e.title <> ", " <> counts <> ". Opens in Jira"), SA.classes [ HH.ClassName "epic-link" ], testId (p.ids <> ".epicLink." <> e.key) ] head ]
          _ -> head
      in
        SE.g [ SA.classes (map HH.ClassName [ "epic", clsIf (e.key == linkedGroup) "linked", clsIf (e.key == noEpic) "no-epic" ]), testId (p.ids <> ".frame." <> tid) ]
          ( [ SE.rect [ SA.x r.x, SA.y r.y, SA.width r.w, SA.height r.h, SA.rx 12.0, SA.classes [ HH.ClassName "epic-frame" ] ] ] <> headLink )
  fromCharCount n = if n < 0.0 then 0 else floor n
  -- #1907: the drawing in its own frame (it scrolls both ways); a pinch or ctrl/cmd + wheel on it zooms
  pan lay svg = case p.zoom of
    Nothing -> svg
    Just _ ->
      HH.div
        [ cls [ "graph-pan", clsIf (lay.size.h > 320.0) "tall" ]
        , testId (p.ids <> ".pan")
        , HE.handler (EventType "wheel") (JiraZoom ZoomWheel)
        , HE.handler (EventType "graphpinchstart") (JiraZoom PinchStart)
        , HE.handler (EventType "graphpinch") (JiraZoom PinchMove)
        ]
        [ svg ]
  zoomBar size =
    let
      btn op label aria extra off = HH.button
        ( [ cls [ "zoom-btn" ], HP.type_ HP.ButtonButton, HE.handler (EventType "click") (JiraZoom op), HP.attr (HH.AttrName "aria-label") aria, HP.title aria, testId (p.ids <> ".zoom." <> extra), HP.disabled off ] )
        [ HH.text label ]
    in
      HH.div [ cls [ "graph-zoom" ], testId (p.ids <> ".zoom") ]
        $ (maybe [] (\on -> [ doneBox on ]) p.showDone)
        <> [ HH.div [ cls [ "graph-zoom-btns" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Zoom" ]
        [ btn ZoomOut "−" "Zoom out" "out" (z <= minZoom)
        , btn ZoomReset (percent z) (if z == 1.0 then "Now 100%" else "Now " <> percent z <> ". Press for 100%") "reset" false
        , btn ZoomIn "+" "Zoom in" "in" (z >= maxZoom)
        , btn (ZoomFit size.w size.h) "Fit" "Fit the whole graph in view" "fit" false
        ]
        , HH.span [ cls [ "dim", "zoom-hint", "hint-mouse" ] ] [ HH.text "ctrl/⌘ + scroll or a trackpad pinch zooms too" ]
        , HH.span [ cls [ "dim", "zoom-hint", "hint-touch" ] ] [ HH.text "Pinch the graph to zoom too" ]
        ]
  -- to-do #1928: done tickets are hidden unless this is ticked (remembered per bridge)
  doneBox on = HH.label [ cls [ "graph-toggle" ], testId (p.ids <> ".showDone") ]
    [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HE.onChecked JiraShowDone, testId (p.ids <> ".showDone.box") ]
    , HH.text "Show done"
    ]
  groupClass = case _ of
    0 -> "kind-you"
    1 -> "kind-claude"
    2 -> "kind-open"
    _ -> ""
  line cross ln =
    let
      klass = SA.classes (map HH.ClassName [ "edge", clsIf (elem (ln.from <> " " <> ln.to) cross) "cross", clsIf ln.done "done", clsIf ln.problem "problem", clsIf ln.back "back", clsIf (elem (ln.from <> " " <> ln.to) p.dashed) "mention", clsIf (elem (ln.from <> " " <> ln.to) p.dashed && isJira ln.from) "parent" ])
    in
      SE.g [] case uncons ln.points of
        Nothing -> []
        Just { head, tail } ->
          let
            end = fromMaybe head (last tail)
          in
            if ln.back then [ SE.path [ klass, SA.d [ m Abs head.x head.y, c Abs (head.x + 90.0) (head.y + 40.0) (end.x + 90.0) (end.y - 40.0) end.x end.y ] ] ]
            else [ SE.path [ klass, SA.d (cons' (m Abs head.x head.y) (map (\pt -> l Abs pt.x pt.y) tail)) ], arrow klass end ]
  legend = HH.div [ cls [ "graph-legend" ], testId (p.ids <> ".legend") ]
    [ HH.span [ cls [ "lg-mr" ] ] [ HH.text "MR" ]
    , HH.text " merge request · "
    , HH.span [ cls [ "lg-todo" ] ] [ HH.text "☐ To do" ]
    , HH.text " a to-do row · solid arrow: waits on / stacked on the box above · dashed: the to-do names that MR · "
    , HH.text (p.lone <> ": MRs in no stack, with no to-do on them")
    ]
  svgNS = HH.Namespace "http://www.w3.org/2000/svg"
  isJira id = A.any (\j -> j.id == id) p.jira
  arrow klass (pt :: Point) = SE.path [ klass, SA.d [ m Abs (pt.x - 5.0) (pt.y - 8.0), l Abs pt.x pt.y, l Abs (pt.x + 5.0) (pt.y - 8.0) ] ]
  cons' x xs = [ x ] <> xs
  box byId (Tuple id r) =
    let
      n = M.lookup id byId
      target = n >>= targetOf
      kind = case n of
        Just x | isDone x -> "done"
        Just x | isBlocked x -> "blocked"
        Just x | isTodo x -> "ready"
        Just x | x.type == "agent" -> "agent"
        Just x | x.type == "change" -> "change"
        Just x | x.type == "story" -> "story st-" <> fromMaybe "" x.status
        Just x | x.type == "jira" -> "jira cat-" <> maybe "" _.cat jb
        _ -> "other"
      -- story #363: a Jira box: its link, category and live work
      jb = A.find (\j -> j.id == id) p.jira
      bd = p.badge id
      isNext = maybe false _.next bd
      ahead = maybe false (\b -> b.tone == "warn") bd
      jWork = maybe [] _.work jb <> maybe [] _.waits jb -- #428 (review): its blockers in other epics too
      -- #2046: a "Waits on" line alone is drawn a little smaller, so an epic's name or a key and "(no epic)" fit
      onlyWaits = null (maybe [] _.work jb) && not (null jWork)
      jUrl = jb >>= _.url
      -- to-do #1928: nothing open blocks it; while Jira calls it new (Backlog, To Do) its status reads "Ready"
      jReady = maybe false _.ready jb
      -- the status word alone in green (Fable's pick, to-do #1928): the key and its dot stay dim
      subParts t = case S.lastIndexOf (Pattern " · ") t of
        Just i | jReady && maybe "" _.cat jb == "new" -> [ HH.text (S.take (i + 3) t), HH.elementNS svgNS (HH.ElemName "tspan") [ SA.classes [ HH.ClassName "go" ] ] [ HH.text (S.drop (i + 3) t) ] ]
        _ -> [ HH.text t ]
      jStatus x = if jReady && maybe "" _.cat jb == "new" then "Ready" else fromMaybe "" x.status
      problem = (n >>= _.problem) /= Nothing
      maybeProblem = case n >>= _.problem of
        Just pr -> " (" <> pr <> ")"
        Nothing -> ""
      title = fromMaybe id
        ( n >>= \x -> case x.title of
            Just t -> Just t
            Nothing -> x.label
        )
      sub = case n of
        Just x | isTodo x -> "#" <> maybe'' x.todo <> " · " <> kindName x.kind <> (if isBlocked x then " · waits" else if isDone x then " · done" else "")
        Just x | x.type == "agent" -> "agent · " <> fromMaybe "" x.status
        Just x | x.type == "change" -> fit 26 (fromMaybe "merge request" x.status)
        Just x | x.type == "story" -> fromMaybe "" x.label <> " · " <> fromMaybe (storyWord (fromMaybe "" x.status)) (bd >>= _.sub)
        Just x | x.type == "issue" -> fromMaybe "" x.label <> " · not a story"
        Just x | x.type == "jira" -> fit 26 (fromMaybe "" x.label <> " · " <> jStatus x)
        Just x -> x.type
        Nothing -> ""
      lines = wrap 27 2 title
      isChange = (_.type <$> n) == Just "change"
      mrTodo = maybe "" (mrBox p.mr) n == "mr-todo"
      mrChange = maybe "" (mrBox p.mr) n == "mr-change"
      ref = fromMaybe "" (n >>= _.label)
      rest = case n >>= _.status of
        Just st | S.take (length ref) st == ref -> S.drop (length ref) st
        Just st -> " · " <> st
        Nothing -> ""
      -- a to-do in the MR graph: drawn smaller inside its slot
      ri = if mrTodo then { x: r.x + 8.0, y: r.y + 6.0, w: r.w - 16.0, h: r.h - 12.0 } else r
      tag label x y = SE.g [ SA.classes [ HH.ClassName "tag" ] ]
        [ SE.rect [ SA.x (x - 6.0 - 7.0 * toNumber (length label)), SA.y (y - 11.0), SA.width (6.0 + 7.0 * toNumber (length label)), SA.height 15.0, SA.rx 4.0 ]
        , SE.text [ SA.x (x - 3.0), SA.y y, SA.classes [ HH.ClassName "tag-t" ], HP.attr (HH.AttrName "text-anchor") "end" ] [ HH.text label ]
        ]
      body
        | mrChange =
            [ SE.text [ SA.x (r.x + 10.0), SA.y (r.y + 21.0), SA.classes [ HH.ClassName "ref" ] ] [ HH.text ref ]
            , SE.text [ SA.x (r.x + 14.0 + 9.5 * toNumber (length ref)), SA.y (r.y + 20.0), SA.classes [ HH.ClassName "s" ] ] [ HH.text (fit (19 - length ref) rest) ]
            , tag "MR" (r.x + r.w - 6.0) (r.y + 18.0)
            ]
              <> mapWithIndex (\i t -> SE.text [ SA.x (r.x + 10.0), SA.y (r.y + 41.0 + 16.0 * toNumber i), SA.classes [ HH.ClassName "t" ] ] [ HH.text t ]) lines
        | mrTodo =
            mapWithIndex (\i t -> SE.text [ SA.x (ri.x + 9.0), SA.y (ri.y + 18.0 + 15.0 * toNumber i), SA.classes [ HH.ClassName "t" ] ] [ HH.text t ]) (wrap 25 2 ("☐ " <> title))
              <> [ SE.text [ SA.x (ri.x + 9.0), SA.y (ri.y + ri.h - 7.0), SA.classes [ HH.ClassName "s" ] ] [ HH.text ("#" <> maybe'' (n >>= _.todo) <> (if maybe false isBlocked n then " · waits" else "")) ]
                 , tag "To do" (ri.x + ri.w - 5.0) (ri.y + ri.h - 6.0)
                 ]
        | not (null jWork) =
            -- story #363 AC3: one title line, then who works on it ("+2" for more)
            mapWithIndex (\i t -> SE.text [ SA.x (r.x + 10.0), SA.y (r.y + 22.0 + 17.0 * toNumber i), SA.classes [ HH.ClassName "t" ] ] [ HH.text t ]) (wrap 27 1 title)
              <> [ SE.text [ SA.x (r.x + 10.0), SA.y (r.y + 39.0), SA.classes (map HH.ClassName [ "w", clsIf onlyWaits "waits" ]), testId (p.ids <> ".work." <> id) ] [ HH.elementNS svgNS (HH.ElemName "title") [] [ HH.text (A.intercalate "; " jWork) ], HH.text (fit (if onlyWaits then (if A.length jWork > 1 then waitsFit - 3 else waitsFit) else if A.length jWork > 1 then 23 else 27) (fromMaybe "" (A.head jWork)) <> (if A.length jWork > 1 then " +" <> show (A.length jWork - 1) else "")) ]
                 , SE.text [ SA.x (r.x + 10.0), SA.y (r.y + r.h - 10.0), SA.classes [ HH.ClassName "s" ] ] (subParts (fit 28 sub))
                 ]
        | otherwise =
            mapWithIndex (\i t -> SE.text [ SA.x (r.x + 10.0), SA.y (r.y + 22.0 + 17.0 * toNumber i), SA.classes [ HH.ClassName "t" ] ] [ HH.text t ]) lines
              <> [ SE.text [ SA.x (r.x + 10.0), SA.y (r.y + r.h - 10.0), SA.classes (map HH.ClassName [ "s", clsIf (ahead && isJust (bd >>= _.sub)) "s-warn", clsIf (isNext && not ahead) "s-next" ]) ] (subParts sub) ]
      -- story #399: the work-order badge, astride the box's top-left corner (clear of the arrows, which land top-centre)
      badgeSvg = case bd of
        Nothing -> []
        Just b ->
          let
            w = badgeWidth b
            x0 = r.x + 2.0
            warnMark = if b.tone == "warn" then [ SE.path [ SA.classes [ HH.ClassName "badge-mark" ], SA.d [ m Abs (x0 + 5.0) (r.y + 5.0), l Abs (x0 + 10.0) (r.y - 5.0), l Abs (x0 + 15.0) (r.y + 5.0), l Abs (x0 + 5.0) (r.y + 5.0) ] ] ] else []
          in
            [ SE.g [ SA.classes (map HH.ClassName [ "ord-badge", "ob-" <> b.tone ]), testId (p.ids <> ".badge." <> id), HP.attr (HH.AttrName "aria-hidden") "true" ]
                ( [ SE.rect [ SA.x x0, SA.y (r.y - 10.0), SA.width w, SA.height 20.0, SA.rx 10.0, SA.classes [ HH.ClassName "badge-box" ] ] ]
                    <> warnMark
                    <> [ SE.text [ SA.x (x0 + w / 2.0 + (if b.tone == "warn" then 6.0 else 0.0)), SA.y (r.y + 4.0), SA.classes [ HH.ClassName "badge-t" ], HP.attr (HH.AttrName "text-anchor") "middle" ] [ HH.text b.text ] ]
                )
            ]
      strip = { x: r.x, y: r.y, w: r.w }
      isJiraBox = (_.type <$> n) == Just "jira"
      jiraLabel = "Jira " <> id <> ": " <> title <> ", " <> fromMaybe "" (n >>= _.status) <> (if jReady then ", ready: nothing open blocks it" else "") <> (if maybe false _.outside jb then ", linked from a ticket in the query" else "") <> (if null jWork then "" else ". " <> S.joinWith ". " jWork) <> (if isJust jUrl then ". Opens in Jira" else "")
      -- story #363 AC1: a Jira box is a link to the ticket (a new tab), focusable like any link
      linkTo inner = case jUrl of
        Just u | isJiraBox ->
          HH.elementNS svgNS (HH.ElemName "a")
            [ HP.attr (HH.AttrName "href") u, HP.attr (HH.AttrName "target") "_blank", HP.attr (HH.AttrName "rel") "noopener noreferrer", HP.attr (HH.AttrName "aria-label") jiraLabel, SA.classes [ HH.ClassName "jira-link" ], testId (p.ids <> ".link." <> id) ]
            [ inner ]
        _ -> inner
    in
      SE.g [ SA.classes [ HH.ClassName "gwrap" ] ]
        ( [ linkTo $ SE.g
        ( [ SA.classes (map HH.ClassName [ "node", kind, clsIf isNext "next-up", clsIf ahead "ahead", clsIf mrTodo "mr-todo", clsIf mrChange "mr-change", clsIf problem "problem", clsIf (isJust target && p.flash == target) "flash", clsIf (elem id p.dim) "dim", clsIf jReady "ready-go", maybe "" kindClass n ])
          , testId (p.ids <> ".node." <> id)
          ]
            <> (if target == Nothing then [] else [ HP.tabIndex 0, HP.attr (HH.AttrName "role") "button" ]) -- story #177: an outside issue opens nothing
            <> (if isJiraBox && isJust jUrl then [] else [ HP.attr (HH.AttrName "aria-label") (if isJiraBox then jiraLabel else (if mrChange then "MR " else if mrTodo then "To do: " else "") <> title <> ", " <> (if isChange then fromMaybe sub (n >>= _.status) else sub) <> maybeProblem <> maybe "" (\b -> ". " <> b.label) bd) ]) -- a Jira box's link carries it
            <> case target of
              Just t -> [ HE.onClick \_ -> Jump t, HE.onKeyDown \e -> if KE.key e == "Enter" || KE.key e == " " then Jump t else Tick ]
              Nothing -> []
        )
        ( [ SE.rect [ SA.x ri.x, SA.y ri.y, SA.width ri.w, SA.height ri.h, SA.rx (if mrTodo then 14.0 else 8.0), SA.classes [ HH.ClassName "box" ] ] ] <> body <> badgeSvg )
        ]
          <> case n >>= p.bar of
            Just b -> [ RowActions.renderSvg (panelOf p.ids) id b strip ]
            Nothing -> []
        )
  panelOf ids = fromMaybe ids (S.stripPrefix (Pattern "ai.") ids)
  fit w t = if length t > w then S.take (w - 1) t <> "…" else t
  maybe'' = case _ of
    Just t -> show t
    Nothing -> "?"
  storyWord = case _ of
    "ready" -> "Ready"
    "doing" -> "Doing"
    "blocked" -> "Blocked"
    "done" -> "Done"
    "dropped" -> "Dropped"
    "not-trusted" -> "Not trusted"
    x -> x
  kindName = case _ of
    Just "for-claude" -> "For Claude"
    Just "open" -> "Open"
    Just "result" -> "result"
    _ -> "For you"
