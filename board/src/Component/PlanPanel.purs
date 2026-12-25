-- | The Plan lane (docs/plans/2026-12-16-stories.md section 9, story #149): the stories in the planned order, read-only.
-- | The list: Ready only (the project is the lane bar's Project menu, story #248), then Planned (rank, title, repo, state, criteria "2 of 5" with a thin bar, what
-- | blocks it, who is on it), Not ranked yet, Closed with open criteria (only when there are any) and Done lately
-- | (folded). A tap on a story opens its page inside the lane: the why, the criteria with their ids, Blocked by and
-- | Blocks (each opens that story), who is on it, the pull requests, Open on GitHub; Back returns to the list. With no
-- | watcher on, no stories, or a repo that could not be read, the lane says what to do in words. Every word is a text
-- | node.
module Component.PlanPanel
  ( Props
  , Order
  , noOrder
  , Ask
  , noAsk
  , render
  , storyChip
  ) where

import Prelude

import Bridge.Types.Story (OnIt, StoriesPage, Story, StoryLink)
import Bridge.Types.Watcher (Watcher)
import Bridge.Types.WorkOrder (WorkOrder, WorkRow, workOrderOf)
import Data.Argonaut.Core (jsonNull)
import Data.Int as Int
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.GraphPanel as GraphPanel
import Component.PlanHelpers (PlanFilter, PlanState, StoryTag, aheadLine, aheadOfBlocker, blockedLine, closedWithOpen, findStory, flagWords, gripId, groups, moveBtnId, inProgress, liveWork, numberOf, onLink, orderOf, planCount, progress, progressText, repoOf, shortRef, stateWord, storyRepos, whoLine, workReply, workStories, workTodos)
import Component.PlanList as PL
import Component.View (button, empty, testId)
import Data.Array (elem, concatMap, filter, find, findIndex, length, mapMaybe, mapWithIndex, null, zip)
import Data.Map as M
import Data.Tuple (Tuple(..), fst, snd)
import Data.String (toLower)
import Web.Event.Event (EventType(..))
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), contains, joinWith)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.CardDrag as CardDrag
import Utils.Time (ago)

-- | watcher: the Stories watcher as GET /v1/watchers serves it (Nothing: this bridge lists none).
-- | back: the story a jump came from (its Back returns there; Nothing: to the list).
-- | changes: the board's Changes rows (an agent's change id → its ref, title and url). graph: the lane in Graph mode
-- | (story #177 AC3): the groups give way to the story graph, the chips and notes stay.
type Props = { ask :: Ask, order :: Order, plan :: PlanState, open :: Maybe String, back :: Maybe String, filter :: PlanFilter, doneOpen :: Boolean, watcher :: Maybe Watcher, now :: Number, changes :: Array { id :: String, ref :: String, title :: String, url :: Maybe String }, graph :: Maybe GraphPanel.Props, scope :: Maybe String }

-- | Story #399: changing the order. canDrag: this board may move cards (the Mac's, and since PR #524 the app's); drag: the
-- | card held and the list it is in ("work", "later" or "stories", to-do #2480; the page moves the cards,
-- | Utils.CardDrag); busy: a move is being saved; note: what the last move did, in words, and in which list; stay: the card just pulled that
-- | cannot move (to-do #2494: it says why).
type Order = { canDrag :: Boolean, drag :: Maybe { list :: String, ref :: String }, busy :: Boolean, note :: Maybe { list :: String, ref :: String, text :: String, bad :: Boolean }, stay :: Maybe String }

-- | To-do #2496: a row in a drag list, a story or a to-do (its ref: the story's, or the row's key "todo:12").
type MoveItem = { ref :: String, title :: String }

-- | Story #414: Ask Claude. at: the story (and page section) whose box is open; text: the question typed; busy: it is
-- | sending; note: what the last Ask did, under the story and section it was for.
type Ask = { at :: Maybe { ref :: String, section :: Maybe String }, text :: String, busy :: Boolean, note :: Maybe { ref :: String, section :: Maybe String, text :: String, bad :: Boolean } }

noAsk :: Ask
noAsk = { at: Nothing, text: "", busy: false, note: Nothing }

noOrder :: Order
noOrder = { canDrag: false, drag: Nothing, busy: false, note: Nothing, stay: Nothing }

render :: forall w. Props -> HH.HTML w Action
render p =
  HH.div [ cls [ "panel-body", "plan" ], testId "ai.plan.panel" ] case p.plan.page of
    _ | p.plan.missing -> [ say "ai.plan.old" "This bridge is older and has no stories list. Update Roundhouse on the Mac to use the Plan." ]
    Nothing | not p.plan.loaded -> [ empty "ai.plan.loading" "Loading…" ]
    Nothing -> notSetUp
    Just pg -> case p.open >>= \r -> findStory r pg.stories of
      Just s -> storyPage pg s
      Nothing -> list pg
  where
  say tid t = HH.p [ cls [ "plan-say" ], testId tid ] [ HH.text t ]
  settingsBtn label = HH.button [ cls [ "chip", "plan-settings" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanSettings, testId "ai.plan.settings" ] [ HH.text label ]
  watcherOn = maybe false _.on p.watcher
  watcherFailing = case p.watcher of
    Just w | w.on && w.state == "error" -> Just (fromMaybe "" w.error)
    _ -> Nothing
  -- before the watcher's first list
  notSetUp =
    [ HH.div [ cls [ "plan-setup" ], testId "ai.plan.setup" ]
        ( if watcherOn then
            [ say "ai.plan.waiting" "The Stories watcher is on and has not sent its first list yet. It checks every few minutes."
            ]
              <> failing
              <> [ settingsBtn "Stories settings" ]
          else
            [ HH.h3 [ cls [ "plan-setup-title" ] ] [ HH.text "No stories yet" ]
            , say "ai.plan.off" "The Plan shows your stories: GitHub issues labelled story, in the order you planned them. The Stories watcher reads them, and it is off."
            , say "ai.plan.how" "Turn it on in Settings › Watchers › Stories and add the repos that hold your stories."
            , settingsBtn "Open Stories settings"
            ]
              <> maybe [] (\e -> [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.bad" ] [ HH.text e ] ]) p.plan.error
        )
    ]
  failing = case watcherFailing of
    Just e -> [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.failing" ] [ HH.text ("Its last check failed" <> (if e == "" then "." else ": " <> e)) ] ]
    Nothing -> []

  -- what is wrong with the list, above it (its stories stay)
  problems :: StoriesPage -> Array (HH.HTML w Action)
  problems pg =
    (if watcherOn then [] else [ HH.div [ cls [ "plan-note" ], testId "ai.plan.watcherOff" ] [ HH.span_ [ HH.text "The Stories watcher is off, so this list is not updated." ], settingsBtn "Turn it on" ] ])
      <> failing
      <> map (\r -> HH.div [ cls [ "plan-note" ], testId ("ai.plan.repoError." <> r.repo) ] [ HH.span_ [ HH.text (repoProblem r.repo (fromMaybe "" r.error)) ], settingsBtn "Stories settings" ]) (filter (isJust <<< _.error) pg.repos)
      <> maybe [] (\e -> [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.orderError" ] [ HH.text ("The order issue was not read: " <> e <> ". The ranks are the ones read before.") ] ]) pg.orderError
      <> map (\e -> HH.p [ cls [ "plan-warn" ], testId "ai.plan.error" ] [ HH.text e ]) pg.errors
      <> (if pg.more then [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.more" ] [ HH.text "There are more stories than the bridge keeps (300): the last ones are left out." ] ] else [])

  -- ---- the list
  list :: StoriesPage -> Array (HH.HTML w Action)
  list pg =
    let
      g = groups p.filter pg.stories
      all = groups (p.filter { repos = Nothing, ready = false, text = "" }) pg.stories
      nothing = null g.upNext && null g.inProgress && null g.done
      noRanks = null (filter (\s -> s.open && isJust s.rank) pg.stories)
      wo = workOrderOf (fromMaybe jsonNull pg.work) p.now
      workOn = wo.has && isNothing p.graph
    in
      problems pg
        <> (if workOn then workGroups pg.stories wo <> [ HH.h3 [ cls [ "plan-section" ], testId "ai.plan.storiesHead" ] [ HH.text "All stories" ] ] else [])
        <> [ HH.p [ cls [ "plan-count", "dim" ], testId "ai.plan.count", HP.attr (HH.AttrName "role") "status" ] [ HH.text (planCount all <> maybe "" (\t -> " · checked " <> ago (p.now - t)) pg.checkedAt) ] ]
        <> (if workOn then [] else nextLine pg)
        <> [ HH.div [ cls [ "subtabs", "plan-chips" ], testId "ai.plan.filters", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Show" ]
               [ chip p.filter.ready "ai.plan.ready" (PlanReady (not p.filter.ready)) "Ready only" ]
           ]
        <>
          if null pg.stories then case p.scope of
            -- story #248: the lane bar's Project menu hides the other stories
            Just w -> [ HH.div [ cls [ "plan-setup" ], testId "ai.plan.none" ] [ HH.h3 [ cls [ "plan-setup-title" ] ] [ HH.text ("No stories " <> w) ], say "ai.plan.noneHow" "Pick All projects on the lane bar to see every story." ] ]
            Nothing -> [ HH.div [ cls [ "plan-setup" ], testId "ai.plan.none" ] [ HH.h3 [ cls [ "plan-setup-title" ] ] [ HH.text "No stories yet" ], say "ai.plan.noneHow" "Ask Claude in chat to write the first story. It shows here after the watcher's next check." ] ]
          else case p.graph of
            Just gp -> map (\s -> HH.p [ cls [ "plan-now" ], testId ("ai.plan.graph.now." <> s.ref) ] [ HH.span [ cls [ "dim" ] ] [ HH.text "Being worked on now: " ], HH.text s.title ]) g.inProgress <> [ graphAsk (g.inProgress <> g.upNext), HH.p [ cls [ "dim", "plan-legend" ], testId "ai.plan.graph.legend" ] [ HH.text "The number on a box is its place in the work order, as in the list: Claude starts 1 first; to change the order, switch to List and drag a story. A story sits below the stories that block it, and each row reads left to right in work order. An arrow goes from the story that blocks to the story that waits; done ones show only when an arrow joins them. Tap a box to open it." ], GraphPanel.render gp ]
            Nothing | nothing -> [ empty "ai.plan.empty" (emptyWords pg) ]
            Nothing ->
              [ upNextGroup g.upNext (if null g.upNext then Just (if p.filter.ready then "No story is ready." else "Nothing waiting: every open story has someone on it.") else if noRanks then Just (if pg.order == Nothing then "Nothing is ranked yet: there is no order issue. Pick its repo in Stories settings, then ask Claude in chat to rank the stories." else "Nothing is in the order yet. Ask Claude in chat to rank the stories.") else Nothing)
                  (if noRanks && pg.order == Nothing then [ settingsBtn "Stories settings" ] else [])
              ]
                <> (if p.filter.ready then [] else [ PL.group "ai.plan" { key: "inProgress", title: "In progress", rows: map item g.inProgress, note: if null g.inProgress then Just "Nobody is on a story right now." else Nothing } [] ])
                <> (if null g.done then [] else [ PL.fold "ai.plan" { title: "Done", open: p.doneOpen, toggle: PlanDone, rows: map item g.done } ])
  -- story #399: the work order (GET /v1/stories `work`, the one the queue and the Stop hook read): Up next, numbered
  -- from what runs now, then Later (what waits, on what and until when)
  -- to-do #2480: the stories in Up next and in Later move (a grip, the arrow keys, a touch screen's arrows), each
  -- among its own: a move writes the story order (POST /v1/stories/order, as All stories' Story order does).
  -- to-do #2496: so do the to-dos, among the section's to-dos (they always come before its stories): a move writes
  -- their order (POST /v1/todos/order), and a row dropped past another priority takes it. A story or to-do moves from
  -- Later to Up next when what it waits on is done, not by a drag; what runs now has no grip and says so when pulled.
  workGroups :: Array Story -> WorkOrder -> Array (HH.HTML w Action)
  workGroups ss wo =
    let
      up = wo.running <> wo.next
      sub tid t = HH.h4 [ cls [ "plan-work-sub" ], testId tid ] [ HH.text t ]
      runningStays = "Running now, so it keeps its place." <> (if nextDr.can || nextTdDr.can then " You can move the cards under it." else "")
      nextSt = workStories wo.next ss
      laterSt = workStories wo.later ss
      nextTd = workTodos wo.next
      laterTd = workTodos wo.later
      nextDr = dragOf "work" nextSt
      laterDr = dragOf "later" laterSt
      nextTdDr = dragOf "todo" (map todoItem nextTd)
      laterTdDr = dragOf "latertodo" (map todoItem laterTd)
      -- one drag list: its own box (a drag measures only its rows), each row with a grip when the list can move
      dragList list dr items rows =
        if null rows then []
        else [ HH.div [ cls [ "rows", "plan-drag-" <> list, clsIf (isJust dr.dragged) "dragging-on" ] ] (mapWithIndex (\i (Tuple it r) -> dragWrap list dr (length items) i it (workRow r)) (zip items rows)) ]
      storyRows list dr st rows = let both = mapMaybe (\r -> findStory r.ref st <#> \s -> Tuple s r) (filter (\r -> r.kind == "story") rows) in dragList list dr (map (moveItem <<< fst) both) (map snd both)
      -- a section's rows: its to-dos, then its stories (the work order's own order), each moving among its kind
      moveRows tdList tdDr td stList stDr st rows =
        HH.div [ cls [ "rows" ] ]
          ( dragList tdList tdDr (map todoItem td) td
              <> storyRows stList stDr st rows
              <> map workRow (filter (\r -> not (r.kind == "todo" && r.todo > 0) && not (r.kind == "story" && isJust (findStory r.ref st))) rows) -- none today: a row of another kind, or a story the page does not hold
          )
      hint tid t can = HH.p ([ cls [ "dim", "plan-work-hint" ] ] <> (if tid == "" then [] else [ testId tid ])) ([ HH.text t ] <> (if can then moveHowHtml "to-do or story" else []))
    in
      [ HH.section [ cls [ "plan-group", "plan-workorder" ], testId "ai.plan.work" ]
          ( [ HH.h3 [ cls [ "group" ] ] [ HH.text ("Up next " <> show (length up)) ]
            , hint "ai.plan.work.hint" "The order Claude works in: what is running now, then ready to-dos, then stories in story order." (nextDr.can || nextTdDr.can)
            ]
              <> (if null up then [ empty "ai.plan.work.empty" "Nothing is running and nothing is ready to start." ] else [])
              <> (if null wo.running then [] else [ sub "ai.plan.work.now" ("Running now " <> show (length wo.running)), HH.div [ cls [ "rows" ] ] (map (\r -> stayRow r.key runningStays (workRow r)) wo.running) ])
              <> (if null wo.next then [] else [ sub "ai.plan.work.then" ((if null wo.running then "Ready to start " else "Then, in order ") <> show (length wo.next)), moveRows "todo" nextTdDr nextTd "work" nextDr nextSt wo.next ])
          )
      , HH.section [ cls [ "plan-group", "plan-workorder", "plan-later" ], testId "ai.plan.later" ]
          ( [ HH.h3 [ cls [ "group" ] ] [ HH.text ("Later " <> show (length wo.later)) ]
            , hint "" "Claude's to-dos and stories that wait on something first, or have a start time." (laterDr.can || laterTdDr.can)
            ]
              <> (if null wo.later then [ empty "ai.plan.later.empty" "Nothing is waiting." ] else [ moveRows "latertodo" laterTdDr laterTd "later" laterDr laterSt wo.later ])
          )
      ]
  workRow :: WorkRow -> HH.HTML w Action
  workRow r =
    let
      st = if r.kind == "agent" then { word: r.state, tone: if r.state == "Paused" then "warn" else "ok" } else if r.n == "" then { word: r.state, tone: "warn" } else { word: "Ready", tone: "ok" }
      waitLines = r.waits
      prio = if r.kind == "story" then maybe "Not in the story order yet" (\k -> "Number " <> show k <> " in the story order") (M.lookup (toLower r.ref) nums) else r.prio
    in
      PL.row "ai.plan.work"
        { key: r.key
        , tid: "ai.plan.work.row." <> r.key
        , rank: Int.fromString r.n
        , rankWarn: false
        , rankWord: Nothing
        , title: r.title
        , tag: r.tag
        , tagTitle: r.tag
        , tagMono: false
        , state: st
        , stateCls: "state-" <> (if r.kind == "agent" then "doing" else if r.n == "" then "blocked" else "ready")
        , progress: Nothing
        , noProgress: Nothing
        , lines:
            (if prio == "" then [] else [ { cls: [ "dim" ], tid: "ai.plan.work.prio." <> r.key, text: prio } ])
              <> (if r.about == "" then [] else [ { cls: [ "dim" ], tid: "ai.plan.work.about." <> r.key, text: r.about } ])
              <> map (\t -> { cls: [ "plan-wait" ], tid: "ai.plan.work.waits." <> r.key, text: t }) waitLines
        , work: []
        , open: if r.kind == "story" then PlanOpen (Just r.ref) else Jump r.key
        , label: joinWith ". " ([ (if r.n == "" then "" else "Number " <> r.n <> ": ") <> r.title, r.tag, st.word ] <> filter (_ /= "") [ prio, r.about ] <> waitLines)
        , ask: Nothing
        , reply: workReply r
        }
  -- story #414: the graph's boxes open a story, so Ask Claude from the graph is a chooser of the stories drawn
  graphAsk :: Array Story -> HH.HTML w Action
  graphAsk shown =
    let
      at = p.ask.at >>= \a -> if a.section == Nothing then Just a.ref else Nothing
      v = fromMaybe (askFor "" "" Nothing) (at >>= \r -> find (\s -> s.ref == r) shown <#> \s -> askFor s.ref s.title Nothing)
    in
      HH.div [ cls [ "plan-graph-ask" ], testId "ai.plan.graph.ask" ]
        ( [ HH.label [ cls [ "plan-graph-ask-pick" ] ]
              [ HH.span [ cls [ "dim" ] ] [ HH.text "Ask Claude about " ]
              , HH.select [ cls [ "plan-ask-pick" ], HP.id "plan-ask-pick", HE.onValueChange (\r -> PlanAskOpen r Nothing), testId "ai.plan.graph.ask.pick" ]
                  ([ HH.option [ HP.value "", HP.selected (isNothing at) ] [ HH.text "Choose a story" ] ] <> map (\s -> HH.option [ HP.value s.ref, HP.selected (at == Just s.ref) ] [ HH.text (shortRef s.ref <> " " <> s.title) ]) shown)
              ]
          ]
            <> PL.askBox "ai.plan.graph.askbox" v
            <> maybe [] (\n -> if n.section == Nothing && p.ask.at == Nothing then [ HH.p [ cls [ "plan-ask-note", clsIf n.bad "plan-warn" ], testId "ai.plan.graph.asknote", HP.attr (HH.AttrName "role") "status" ] [ HH.text n.text ] ] else []) p.ask.note
        )
  failedRepo pg = p.filter.repos >>= \rs -> find (\x -> elem x.repo rs && isJust x.error) pg.repos
  emptyWords pg = case failedRepo pg of
    Just r -> r.repo <> " could not be read, so none of its stories are here."
    Nothing | p.filter.ready -> "No story is ready: each open one waits for another story, or someone is on it."
    Nothing -> "No story matches."
  chip on tid act label = HH.button [ cls [ "subtab", clsIf on "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId tid, HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false") ] [ HH.text label ]
  nextLine pg = case pg.next >>= \r -> findStory r pg.stories of
    Just s -> [ HH.p [ cls [ "plan-next" ], testId "ai.plan.next" ] [ HH.span [ cls [ "dim" ] ] [ HH.text "Next up: " ], HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just s.ref) ] [ HH.text s.title ] ] ]
    Nothing -> []
  -- story #399: the work order's numbers (the graph's badges), whatever the filters
  nums = maybe M.empty (orderOf <<< _.stories) p.plan.page
  numOf s = if s.open && not (inProgress s) then M.lookup (toLower s.ref) nums else Nothing
  -- Up next: Claude starts them from the top; each card drags, and has a grip (arrow keys work on it)
  upNextGroup :: Array Story -> Maybe String -> Array (HH.HTML w Action) -> HH.HTML w Action
  upNextGroup up note after =
    let
      wo = maybe { has: false } (\pg -> { has: (workOrderOf (fromMaybe jsonNull pg.work) p.now).has }) p.plan.page
      dr = dragOf "stories" up
    in
      HH.section [ cls [ "plan-group", "plan-upnext", "plan-drag-stories", clsIf (isJust dr.dragged) "dragging-on" ], testId "ai.plan.group.upNext" ]
        ( [ HH.h3 [ cls [ "group" ] ] [ HH.text ((if wo.has then "Story order " else "Up next ") <> show (length up)) ] ]
            <> (if null up then [] else [ HH.p [ cls [ "dim", "plan-drag-hint" ], testId "ai.plan.dragHint" ] ([ HH.text (if wo.has then "Ready stories join Up next in this order." else "Claude starts these from the top.") ] <> (if dr.can then moveHowHtml "story" else [])) ])
            <> maybe [] (\n -> [ empty "ai.plan.group.upNext.empty" n ]) note
            <> after
            <> [ HH.div [ cls [ "rows" ] ] (mapWithIndex (\i s -> dragWrap "stories" dr (length up) i (moveItem s) (PL.row "ai.plan" (item s))) up) ]
        )
  -- to-do #2480: how to move a story, said once above each list that can move
  -- (UI review: only the words for the controls on this screen: CSS shows one of the two by the pointer)
  moveHowHtml what = [ HH.span [ cls [ "move-how-mouse" ] ] [ HH.text (" To move a " <> what <> ", drag its card, or focus the card's grip and press the up or down arrow key.") ], HH.span [ cls [ "move-how-touch" ] ] [ HH.text (" To move a " <> what <> ", hold its card and drag, or tap its arrows.") ] ]
  -- to-do #2496: a to-do row as a drag list's item (its key, "todo:12", is its ref there)
  todoItem :: WorkRow -> MoveItem
  todoItem r = { ref: r.key, title: r.title }
  moveItem :: Story -> MoveItem
  moveItem s = { ref: s.ref, title: s.title }
  -- to-do #2480: one list a drag or an arrow moves in ("work": Up next's stories, "later": Later's, "stories": All
  -- stories' Story order): the row being dragged there, and whether it can move (the Mac's own board, two or more)
  dragOf :: forall r. String -> Array { ref :: String | r } -> { list :: String, dragged :: Maybe Int, can :: Boolean }
  dragOf list ss =
    { list
    , dragged: p.order.drag >>= \d -> if d.list == list then findIndex (\s -> s.ref == d.ref) ss else Nothing
    , can: p.order.canDrag && length ss > 1
    }
  -- the test ids of a list's grips and arrows (All stories keeps the ones it had)
  dragPre list = if list == "stories" then "ai.plan" else "ai.plan." <> list
  -- a row that can move: the grip (dragged at once, or the arrow keys), the row, the note of the last move, the touch arrows
  -- to-do #2494: the whole of it is the handle (data-drag-list, Utils.CardDrag); alone in its list, it says so when pulled
  dragWrap list dr n i s body =
    HH.div
      ( [ cls [ "plan-drag-row", clsIf (dr.dragged == Just i) "dragging" ], testId (dragPre list <> ".drag." <> s.ref) ]
          <> (if dr.can then [ HP.attr (HH.AttrName "data-drag-list") list, HP.attr (HH.AttrName "data-drag-ref") s.ref, HE.handler' (EventType "touchmove") (CardDrag.keepPage Nothing) ] else if p.order.canDrag then [ stayAttr s.ref ] else [])
      )
      ((if dr.can then [ grip list n i s ] else []) <> [ HH.div [ cls [ "plan-drag-body" ] ] ([ body ] <> noteFor list s <> (if dr.can then [] else stayNote s.ref "The only one here, so there is nowhere to move it.")) ] <> (if dr.can then [ arrows list n i s ] else []))
  -- to-do #2494: a card that cannot move: pulled, it says why, over its own foot (nothing on the page moves)
  stayAttr key = HP.attr (HH.AttrName "data-stay") key
  stayRow key words body = if p.order.canDrag then HH.div [ cls [ "plan-stay-row" ], stayAttr key ] ([ body ] <> stayNote key words) else body
  stayNote key words = if p.order.stay == Just key then [ HH.p [ cls [ "plan-stay" ], testId ("ai.plan.stay." <> key), HP.attr (HH.AttrName "role") "status" ] [ HH.text words ] ] else []
  -- what the last move did, under the story moved (where the eye is after a drop), in the list it was moved in
  noteFor list s = case p.order.note of
    Just n | n.ref == s.ref && n.list == list -> [ HH.p [ cls [ "plan-order-note", clsIf n.bad "plan-warn" ], testId (dragPre list <> ".orderNote"), HP.attr (HH.AttrName "role") "status" ] [ HH.text n.text ] ]
    _ -> []
  grip list n i s =
    HH.button
      [ cls [ "plan-grip" ]
      , HP.type_ HP.ButtonButton
      , HP.id (gripId list s.ref)
      , testId (dragPre list <> ".grip." <> s.ref)
      , HP.title "Drag the card to change the order (or press the up and down arrow keys here). Escape cancels a drag."
      , HP.attr (HH.AttrName "aria-label") ("Move " <> s.title <> ", " <> show (i + 1) <> " of " <> show n <> ". Up and down arrow keys move it one place.")
      , HP.attr (HH.AttrName "aria-disabled") (if p.order.busy then "true" else "false")
      , HE.onKeyDown (PlanMoveKey list s.ref)
      ]
      [ HH.span [ cls [ "grip-dots" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [] ]
  -- to-do #2480: on a touch screen (CSS shows them for a coarse pointer, beside the grip since to-do #2523) an up and a down arrow
  arrows list n i s =
    let
      btn dir step off =
        HH.button
          [ cls [ "plan-move-btn" ]
          , HP.type_ HP.ButtonButton
          , HP.disabled (off || p.order.busy)
          , HP.id (moveBtnId (toLower dir) list s.ref)
          , testId (dragPre list <> ".move" <> dir <> "." <> s.ref)
          , HP.attr (HH.AttrName "aria-label") ("Move " <> s.title <> " " <> toLower dir)
          , HE.onClick \_ -> PlanMoveStep list s.ref step
          ]
          [ HH.span [ cls [ "move-arrow", "move-" <> toLower dir ], HP.attr (HH.AttrName "aria-hidden") "true" ] [] ]
    in
      HH.div [ cls [ "plan-move" ] ] [ btn "Up" (-1) (i == 0), btn "Down" 1 (i == n - 1) ]
  -- a story as the shared row (Component.PlanList)
  item :: Story -> PL.Item
  item s =
    let
      work = if s.open then liveWork p.changes s else []
      ahead = if isJust (numOf s) then aheadOfBlocker nums s else Nothing
    in
      { key: s.ref
      , tid: "ai.plan.row." <> s.ref
      , rank: numOf s
      , rankWarn: isJust ahead
      , rankWord: if s.open && s.rank == Nothing && s.trusted then Just "Not ranked yet" else Nothing
      , title: s.title
      , tag: shortRef s.ref
      , tagTitle: s.ref
      , tagMono: false
      , state: stateWord s
      , stateCls: "state-" <> s.state
      , progress: progress s
      , noProgress: if s.trusted then Just "No criteria" else Nothing
      , lines:
          maybe [] (\a -> [ { cls: [ "plan-blocked", "plan-ahead" ], tid: "ai.plan.ahead." <> s.ref, text: aheadLine a } ]) ahead
            <> maybe [] (\t -> [ { cls: [ "plan-blocked" ], tid: "ai.plan.blocked." <> s.ref, text: t } ]) (if s.open then blockedLine s else Nothing)
            -- with an agent on it the work strip says who; else the to-do or the pull request
            <> maybe [] (\t -> [ { cls: [ "dim" ], tid: "ai.plan.who." <> s.ref, text: t } ]) (if s.open && null work then whoLine s else Nothing)
            <> (if closedWithOpen s then [ { cls: [ "plan-blocked" ], tid: "ai.plan.closedOpen." <> s.ref, text: "Closed with criteria still open" } ] else [])
            <> (if not s.trusted then [ { cls: [ "dim" ], tid: "ai.plan.untrusted." <> s.ref, text: "Written by someone outside the repo: title only." } ] else [])
      , work
      , open: PlanOpen (Just s.ref)
      , label: rowLabel s work
      , ask: Just (askFor s.ref s.title Nothing)
      , reply: Nothing -- a story's own row has Ask Claude (story #414)
      }
  -- story #414: the Ask box's view for a story (and the page section it is asked from)
  askFor :: String -> String -> Maybe String -> PL.AskView
  askFor ref title section =
    let
      open = p.ask.at == Just { ref, section }
    in
      { ref, title, section, open, text: if open then p.ask.text else "", busy: open && p.ask.busy
      , note: p.ask.note >>= \n -> if n.ref == ref && n.section == section then Just { text: n.text, bad: n.bad } else Nothing
      }
  rowLabel s work =
    joinWith ". "
      ( [ maybe (if s.open && inProgress s then "Being worked on" else "Not ranked") (\n -> "Number " <> show n) (numOf s) <> ": " <> s.title, shortRef s.ref, (stateWord s).word ]
          <> maybe [] (pure <<< aheadLine) (if isJust (numOf s) then aheadOfBlocker nums s else Nothing)
          <> (if progressText s == "" then [] else [ "criteria " <> progressText s ])
          <> maybe [] pure (if s.open then blockedLine s else Nothing)
          <> map (\w -> "Agent: " <> w.agent.label) work
          <> maybe [] pure (if s.open && null work then whoLine s else Nothing)
      )
  stateChip = PL.stateChip
  progressBits s = PL.progressBits ("ai.plan.progress." <> s.ref) (progress s) (if s.trusted then Just "No criteria" else Nothing)

  -- ---- one story's page
  storyPage :: StoriesPage -> Story -> Array (HH.HTML w Action)
  storyPage pg s =
    let
      st = stateWord s
    in
      [ HH.div [ cls [ "plan-story" ], HP.id "plan-story", testId "ai.plan.story" ]
          ( [ HH.button [ cls [ "chip", "plan-back" ], HP.id "plan-back", HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanBack, testId "ai.plan.back", HP.attr (HH.AttrName "aria-label") (if isJust p.back then "Back to the story before" else "Back to the plan") ] [ HH.text (if isJust p.back then "‹ Back" else "‹ Plan") ]
            , HH.h3 [ cls [ "plan-story-title" ], testId "ai.plan.story.title" ] [ HH.text s.title ]
            , HH.div [ cls [ "plan-state" ] ] [ HH.div [ cls [ "facts", "plan-facts" ] ]
                ( [ HH.span [ cls [ "plan-rank-word" ] ] [ HH.text (if not s.open then (if s.reason == "completed" then "Closed" else "Closed, not planned") else if inProgress s then "Being worked on" else maybe "Not ranked yet" (\n -> "Number " <> show n <> " in the work order") (numOf s)) ]
                  , HH.span [ cls [ "src-tag", "plan-repo" ] ] [ HH.text s.ref ]
                  , stateChip st
                  ]
                    <> progressBits s
                )
                , PL.rowAskButton "ai.plan.page.ask" (askFor s.ref s.title Nothing) ]
            ]
              <> PL.askBox "ai.plan.page.askbox" (askFor s.ref s.title Nothing)
              <> PL.askNote "ai.plan.page.asknote" (askFor s.ref s.title Nothing)
              <> (if s.trusted then body pg s else [ say "ai.plan.untrusted" "This story was written by someone who is not an owner, member or collaborator of the repo, so only its title is shown. Read it on GitHub." ])
              <> [ HH.div [ cls [ "plan-actions" ] ]
                     ( (if s.url == "" then [] else [ HH.a [ cls [ "chip", "plan-gh" ], HP.href s.url, HP.target "_blank", HP.rel "noopener noreferrer", testId "ai.plan.github" ] [ HH.text "Open on GitHub ↗" ] ])
                     )
                 ]
              <> [ HH.p [ cls [ "dim", "plan-ask" ] ] [ HH.text "Ask in chat to change this story." ]
                 ]
          )
      ]
  body pg s =
    (if null (flagWords s) then [] else [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.format" ] [ HH.text ("Not quite in the story format: " <> joinWith "; " (flagWords s) <> ".") ] ])
      <> (if s.cut then [ HH.p [ cls [ "dim", "plan-cut" ], testId "ai.plan.cut" ] [ HH.text "Some of its text was cut to fit here; GitHub has all of it." ] ] else [])
      <> (if not s.open && s.reason == "completed" && closedOpen s then [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.closedOpen" ] [ HH.text "Closed, with criteria still open: check them, or drop the ones that no longer apply." ] ] else [])
      <> partS s "Why" (if s.why == "" then [ HH.p [ cls [ "dim" ] ] [ HH.text "No why written." ] ] else [ HH.p [ cls [ "plan-text" ] ] [ HH.text s.why ] ])
      <> partS s "Acceptance criteria" (if null s.criteria then [ HH.p [ cls [ "dim" ] ] [ HH.text "No criteria written." ] ] else [ HH.ul [ cls [ "plan-ac" ], testId "ai.plan.criteria" ] (map criterion s.criteria) ])
      <> partS s "Blocked by" (links pg "blockedBy" "Nothing blocks it." s.blockedBy)
      <> partS s "Blocks" (links pg "blocks" "It blocks nothing." s.blocks)
      <> partS s "Who is on it"
        ( if null s.on then [ HH.p [ cls [ "dim" ] ] [ HH.text "Nobody yet." ] ]
          else
            (if null (liveWork p.changes s) then [] else [ PL.workStrip "ai.plan.page.work" (liveWork p.changes s) ])
              <> (let todos = filter (\o -> o.kind /= "agent") s.on in if null todos then [] else [ HH.ul [ cls [ "plan-links" ], testId "ai.plan.on" ] (map onRow todos) ])
        )
      <> (if null s.prs then [] else partS s "Pull requests linked to the story" [ HH.ul [ cls [ "plan-links" ], testId "ai.plan.prs" ] (map prRow s.prs) ])
      <> (if s.notes == "" then [] else partS s "Notes" [ HH.p [ cls [ "plan-text" ] ] [ HH.text s.notes ] ])
      <> concatMap (\o -> partS s (if o.heading == "" then "More" else o.heading) [ HH.p [ cls [ "plan-text" ] ] [ HH.text o.text ] ]) s.other
  closedOpen s = not (null (filter (\c -> not c.dropped && not c.done) s.criteria))
  part title kids = [ HH.h4 [ cls [ "plan-part" ] ] [ HH.text title ] ] <> kids
  -- story #414: a section of the story's page: its heading with Ask Claude beside it (the question names the section)
  partS s title kids =
    let
      a = askFor s.ref s.title (Just title)
    in
      [ HH.div [ cls [ "plan-part-head" ] ] [ HH.h4 [ cls [ "plan-part" ] ] [ HH.text title ], PL.askButton ("ai.plan.part.ask." <> title) a ] ]
        <> PL.askBox ("ai.plan.part.askbox." <> title) a
        <> PL.askNote ("ai.plan.part.asknote." <> title) a
        <> kids
  criterion c =
    HH.li [ cls [ "plan-criterion", clsIf c.done "done", clsIf c.dropped "dropped" ] ]
      ( [ HH.span [ cls [ "plan-box" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if c.done then "☑" else "☐") ]
        , HH.span [ cls [ "plan-ac-text" ] ]
            ( (case c.id of
                Just id -> [ HH.span [ cls [ "mono", "plan-ac-id" ] ] [ HH.text id ], HH.text " " ]
                Nothing -> [])
                <> [ HH.text c.text ]
                <> [ HH.span [ cls [ "sr-only" ] ] [ HH.text (if c.dropped then " (dropped)" else if c.done then " (met)" else " (open)") ] ]
            )
        ]
          <> (if c.dropped then [ HH.span [ cls [ "dim" ] ] [ HH.text " dropped" ] ] else [])
      )
  links :: StoriesPage -> String -> String -> Array StoryLink -> Array (HH.HTML w Action)
  links pg key none ls =
    if null ls then [ HH.p [ cls [ "dim" ] ] [ HH.text none ] ]
    else [ HH.ul [ cls [ "plan-links" ], testId ("ai.plan." <> key) ] (map (linkRow pg) ls) ]
  linkRow pg l =
    let
      words = fromMaybe l.ref l.title
      state = if l.open then "open" else "closed"
    in
      HH.li_
        [ case findStory l.ref pg.stories of
            Just t ->
              HH.button [ cls [ "plan-link" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just t.ref), testId ("ai.plan.jump." <> l.ref) ]
                [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text t.title ], HH.span [ cls [ "dim" ] ] [ HH.text (" · " <> shortRef l.ref <> " · " <> (stateWord t).word) ] ]
            Nothing ->
              HH.a [ cls [ "plan-link" ], HP.href ("https://github.com/" <> repoOf l.ref <> "/issues/" <> numberOf l.ref), HP.target "_blank", HP.rel "noopener noreferrer", testId ("ai.plan.out." <> l.ref) ]
                [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text words ], HH.span [ cls [ "dim" ] ] [ HH.text (" · " <> (if isJust l.title then shortRef l.ref <> " · " else "") <> state <> " · not a story on this list ↗") ] ]
        ]
  onRow :: OnIt -> HH.HTML w Action
  onRow o =
    HH.li_
      [ HH.a [ cls [ "plan-link" ], HP.href (onLink o), testId ("ai.plan.onRow." <> o.kind <> "." <> o.id) ]
          [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text ((if o.kind == "agent" then "Agent: " else "To-do #" <> o.id <> ": ") <> o.label) ]
          , HH.span [ cls [ "dim" ] ] [ HH.text (if o.state == "" then "" else " · " <> o.state) ]
          ]
      ]
  prRow pr =
    HH.li_
      [ HH.a [ cls [ "plan-link" ], HP.href pr.url, HP.target "_blank", HP.rel "noopener noreferrer" ]
          [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text ("Pull request #" <> show pr.number) ]
          , HH.span [ cls [ "dim" ] ] [ HH.text (" · " <> pr.state <> (if pr.part then " · part of it" else "") <> (if pr.branch == "" then "" else " · " <> pr.branch) <> " ↗") ]
          ]
      ]

-- | A repo the watcher could not read, in words with what to do (its stories, if any, stay).
repoProblem :: String -> String -> String
repoProblem repo e
  | contains (Pattern "Could not resolve to a Repository") e = repo <> " was not found on GitHub. Check its name in Stories settings, or remove it there."
  | contains (Pattern "not signed in") e || contains (Pattern "auth login") e = repo <> " was not read: GitHub is not signed in on the Mac. In a terminal there, run: gh auth login"
  | otherwise = repo <> " was not read (" <> e <> "). Its stories are the ones read before; the watcher tries again at its next check."

-- | The tag on a Work or To do row that works on a story (AC5): a tap opens the story on the Plan lane.
storyChip :: forall w. String -> Maybe StoryTag -> Array (HH.HTML w Action)
storyChip tid = case _ of
  Just t ->
    [ HH.button
        [ cls [ "chip", "story-tag" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just t.ref), testId tid
        , HP.title ("Story " <> t.ref <> ": " <> t.title <> ". Open it on the Plan")
        , HP.attr (HH.AttrName "aria-label") ("Story: " <> t.title <> ". Open it on the Plan")
        ]
        [ HH.span [ cls [ "story-tag-kind" ] ] [ HH.text "Story" ], HH.text (" " <> shortRef t.ref) ]
    ]
  Nothing -> []
