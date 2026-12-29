-- | The To do panel: the four tabs with ready counts, rows in the served order, the greyed Blocked group at the bottom
-- | (a tap folds it) and Scheduled under it (rows that wait on a date only; to-do #2195), each waiting row's why line in
-- | full colour (to-do #2195), "unblocks" chips that jump to that row, "ready since" on a row that just unblocked.
-- | Batch 2: the box ticks and un-ticks a row (also `x` on the cursor's row); never a delete.
-- | #1999: a click on the title (or Enter on the cursor's row) opens the row to its detail: the text with links, its kind
-- | and when it was made, where it came from (message, agent, app), the repo, branch, worktree, change, link, commits and
-- | files it names, and its note; a bare row says "No details were saved for this one."
-- | #2013: Reply on the row (shown on hover or under the cursor; `q` on the cursor's row): the chat's box with
-- | "Re: to-do #n title" over it, the send carrying replyTo {kind: "todo", id}. To-do #2474: an opened row keeps it in
-- | its head, where a closed one has it (its detail can run past the screen's end, and its Reply went with it).
-- | To-do #212: a row's pictures (a question's note's, or --todo-image) in its detail, as chat draws them (a click
-- | enlarges one), with a "N pictures" chip on the row that opens it. To-do #3877: opened, Show in chat beside Reply goes
-- | to its note, else to his message; "From message #n" is a link to that message.
-- | Catch up (docs/plans/2026-12-11-todo-catch-up.md): done rows he did not finish himself, newest first, each with how it
-- | ended and a box that marks it seen (`x` too); "Mark all seen" over the list marks the rows shown. Seen rows are Done's.
-- | Story #358: on For you, For Claude and Later, the rows of one hand-made group (or of one story, 2+ rows) sit together
-- | under a header at the top: a tap folds it to that one line with its count (kept per bridge, board.todoGroupFolds), and
-- | its button moves every row it can to Later ("Move 3 to Later") or brings them back. The opened row's Group field
-- | puts a row in a group by name or takes it out.
module Component.TodosPanel
  ( Props
  , render
  , renderWithFilters
  , strip
  , rowIds
  , tabCount
  ) where

import Prelude

import Bridge.Types.Change (Change)
import Bridge.Types.Todo (BlockedWhy, Todo, blockedWhyOf, canTick, handActions, endedFlag, isCardQuestion, isExternal, shortSha, stepAt, stepsProgress, workChip)
import Component.Notices (askApproval)
import Component.ChatFind (chatHome, keyName)
import Component.Markdown as Markdown
import Component.Menu as Menu
import Component.Refs (RefCtx, refChips, refsHtml)
import Component.AgentsHelpers (atText)
import CSS.Class (cls, clsIf)
import Component.PlanHelpers (StoryTag, shortRef)
import Component.PlanPanel (storyChip)
import Component.Action (Action(..))
import Component.JobPartsView (jobPartsList)
import Component.RowActions (todoBar)
import Component.RowActions as RowActions
import Component.TodosHelpers (Grouping, groupKeyOf, groupsBy, SrcFilter, noFilter, Tab(..), changeLink, chipsOf, runOfText, isIdle, tabOf, detailLines, withoutTitle, fileName, kindName, passes, rowCount, rowsOf, srcId, srcName, srcSummary, srcs, tabId, tabName, tabs, tagClass, tagOf, isJira, statusChip, toneClass, questionTimes, optionsClickable, unseenIds, catchUpWhy, optionLabel, isRecommended, recommendedChip, tabCaption, ownerOf, moveText, followUpLine, TodoGroup, groupNames)
import Component.View (button, domId, empty, pictures, testId)
import Data.Array (all, any, range, catMaybes, concatMap, elem, filter, find, findMap, length, mapWithIndex, null, sortWith)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (joinWith, trim, toLower)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Details (foldTodo)
import Utils.Time (ago, stamp)

type Props = { refs :: RefCtx, todos :: Array Todo, tab :: Tab, folded :: Boolean, filter :: String, now :: Number, cursor :: Maybe String, flash :: Maybe String, loaded :: Boolean, ticking :: Array Int, stepDrafts :: Map String String, open :: Array Int, changes :: Array Change, changesLoaded :: Boolean, tz :: Number, src :: SrcFilter, oneTap :: Array String, pick :: Maybe { id :: Int, option :: String }, picking :: Array Int, pickError :: Maybe { id :: Int, text :: String }, scope :: Maybe String, images :: Map String String, stories :: Map String StoryTag, groupFolds :: Array String, grouping :: Grouping, dropAsk :: Maybe Int, changeOne :: String, held :: Array { id :: Int, text :: String, touch :: String } } -- held (to-do #2475): rows his tick moved, kept where they were, each with its line

-- | The rows the From chips let through (the project picker already narrowed `todos`, story #248) (docs/plans/2026-12-10-todo-sources.md): the tabs' counts, the
-- | list and the cursor all use these.
shown :: Props -> Array Todo
shown p = filter (passes p.src) p.todos

rowIds :: Props -> Array String
rowIds p = map (\t -> "todo:" <> show t.id) (drawnRows p)

-- | The rows in the order the panel draws them (the cursor walks these): each open group's rows, then the rest's ready rows,
-- | (while one project is picked) the ready rows of no project,
-- | then the rest's repeating ones, its blocked ones unless that group is folded, its scheduled ones unless folded.
drawnRows :: Props -> Array Todo
drawnRows p =
  let
    l = layout p
    w = waitGroups p l.blocked
  in
    concatMap (\g -> if elem g.key p.groupFolds then [] else g.rows) l.groups <> l.ready <> l.loose <> w.repeating <> (if p.folded then [] else w.blocked) <> (if elem scheduledKey p.groupFolds then [] else w.scheduled)

-- | To-do #2195: why a row waits (views/todos.mjs blockedWhy): its date in the device's zone, a change by its title.
whyOf :: Props -> Todo -> BlockedWhy
whyOf p t = blockedWhyOf t.waitsJson p.now (map (\c -> { id: c.id, ref: c.ref, title: c.title }) p.changes) p.changeOne

-- | The fold key of the Scheduled header (kept with the groups' folds; never a group's own key, which has no "~").
scheduledKey :: String
scheduledKey = "~scheduled"

-- | The waiting rows in their three headers: repeating (story #324: waiting for their time, or paused), blocked (on a
-- | row, an agent or a change), scheduled (to-do #2195: on a date only; nothing blocks them, they start then).
waitGroups :: Props -> Array Todo -> { repeating :: Array Todo, blocked :: Array Todo, scheduled :: Array Todo }
waitGroups p ts =
  let
    rest = filter (\t -> isNothing t.repeat) ts
    dated t = (whyOf p t).dated
  in
    { repeating: filter (\t -> isJust t.repeat) ts, blocked: filter (not <<< dated) rest, scheduled: sortWith (\t -> (whyOf p t).until) (filter dated rest) }

-- | The tab's rows split into its groups (story #358) and the ungrouped ready and blocked rows. To-do #2622: a row in no
-- | group is drawn under the product its links name; while one project is picked, the ready rows of no project (every
-- | project shows them) stand apart, also those in another group.
layout :: Props -> { groups :: Array TodoGroup, ready :: Array Todo, blocked :: Array Todo, loose :: Array Todo }
layout p =
  let
    r = rowsOf p.tab p.filter (shown p)
    -- while he searches, the matches are a plain list: a group of only the matches would move or count too few
    plain = trim p.filter /= "" || p.tab == CatchUp || p.tab == Done
    isLoose t = not plain && elem t.id p.grouping.loose
    g = if plain then { groups: [], rest: r.ready <> r.blocked } else groupsBy (groupKeyOf <<< placed) p.tab (filter (not <<< isLoose) (r.ready <> r.blocked))
    placed t = case t.group, find (\x -> x.id == t.id) p.grouping.byLinks of
      Nothing, Just x | elem x.name p.grouping.projects -> t { group = Just x.name }
      _, _ -> t
    left t = elem t.id (map _.id g.rest)
  in
    { groups: g.groups, ready: filter left r.ready, blocked: filter (\t -> left t || isLoose t) r.blocked, loose: filter isLoose r.ready }

-- | The five tabs (also over the lane's graph, #2032); each tinted by its kind (green For you, blue For Claude, grey Open).
-- | Catch up's number is its unseen rows.
strip :: forall w. Props -> HH.HTML w Action
strip = stripWith []

stripWith :: forall w. Array (HH.HTML w Action) -> Props -> HH.HTML w Action
stripWith more p = HH.div [ cls [ "subtabs" ] ] (map tabButton tabs <> more)
  where
  tabButton t =
    let
      n = tabCount p t
    in
      toggle [ "subtab", clsIf (t == p.tab) "on", tabKind t ] (t == p.tab) ("ai.todos.tab." <> tabId t) (TodoTab t) (tabName t <> (if t == Done then "" else " " <> show n) <> (if idleCount p t > 0 then " · " <> show (idleCount p t) <> " idle" else ""))
  tabKind = case _ of
    ForYou -> "kind-you"
    ForClaude -> "kind-claude"
    Open -> "kind-open"
    CatchUp -> ""
    Done -> ""

-- | A tab's number: the rows it lists (to-do #2149), narrowed as they are by a From chip, a project or typed words. Never
-- | the bridge's `counts`: those are the app icon's badge and leave out questions, issues, plans, CI and blocked rows.
tabCount :: Props -> Tab -> Int
tabCount p t = rowCount t p.filter (filter (\x -> not (any (\h -> h.id == x.id) p.held)) (shown p)) -- to-do #2475: a held row has left this tab; only its card is still here

-- | A button that is on or off, saying so to a screen reader too.
toggle :: forall w. Array String -> Boolean -> String -> Action -> String -> HH.HTML w Action
toggle classes on id act label = HH.button [ cls classes, HP.type_ HP.ButtonButton, testId id, HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false"), HE.onClick \_ -> act ] [ HH.text label ]

-- | How many of a tab's rows the bridge calls idle (Claude's work; Later too, for a row whose date has passed).
idleCount :: Props -> Tab -> Int
idleCount p t = if t == ForClaude || t == Open then length (filter (\x -> isIdle x && tabOf x == t) (shown p)) else 0

render :: forall w. Props -> HH.HTML w Action
render = renderWithFilters false

-- | To-dos #2138, #2143: the same, with the Filters button (the From chips behind it) open or shut. A narrow lane or a
-- | touch screen folds them (CSS, by the lane's own width); a wide lane with a mouse draws the chips and never the button.
renderWithFilters :: forall w. Boolean -> Props -> HH.HTML w Action
renderWithFilters filtersOpen p =
  HH.div [ cls [ "panel-body" ], testId "ai.todos.panel" ]
    [ stripWith [ filtersToggle ] p
    , sources filtersOpen p
    , case tabCaption p.tab of
        Just c | trim c /= "" -> HH.div [ cls [ "tab-caption", "dim" ], testId "ai.todos.caption" ] [ HH.text c ]
        _ -> HH.text ""
    , catchUpBar
    , HH.div [ cls [ "rows" ] ] body
    ]
  where
  -- at the end of the tabs, in the room their last line leaves: it adds no height of its own
  filtersToggle =
    HH.button
      [ cls [ "subtab", "todo-filters", clsIf (p.src /= noFilter) "on", clsIf filtersOpen "open" ]
      , HP.type_ HP.ButtonButton
      , HE.onClick \_ -> TodoFilters
      , HP.attr (HH.AttrName "aria-expanded") (if filtersOpen then "true" else "false")
      , HP.attr (HH.AttrName "aria-controls") "todo-filters-body"
      , testId "ai.todos.filters.toggle"
      ]
      [ HH.text "Filters"
      , HH.span [ cls [ "filters-is" ] ] [ HH.text ": " ]
      , HH.span [ cls [ "filters-is", "filters-summary" ], testId "ai.todos.filters.summary" ] [ HH.text (srcSummary p.src) ]
      , HH.span [ cls [ "filters-chev" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if filtersOpen then "▴" else "▾") ]
      ]
  r0 = rowsOf p.tab p.filter (shown p)
  l = layout p
  r = { ready: l.ready, blocked: l.blocked, loose: l.loose }
  catchUp = p.tab == CatchUp
  wg = waitGroups p r.blocked
  waiting = wg.repeating -- story #324: waiting for its time (or paused), not blocked
  blocked = wg.blocked
  scheduled = wg.scheduled -- to-do #2195: waiting on a date only
  scheduledFolded = elem scheduledKey p.groupFolds
  catchUpBar =
    if not catchUp || null r0.ready then HH.text ""
    else
      HH.div [ cls [ "catchup-bar" ], testId "ai.todos.catchup" ]
        [ HH.span [ cls [ "dim" ] ] [ HH.text "Only what needs your eyes: money, your data, sent to others, can't be undone, against your preference, failures. Routine work goes straight to Done." ]
        , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SeenAll (unseenIds r0.ready), HP.title "Mark every row shown here seen: they move to Done", testId "ai.todos.seenall" ] [ HH.text ("Mark all " <> show (length r0.ready) <> " seen") ]
        ]
  body =
    if null r.ready && null r.blocked && null l.groups && null r.loose then [ empty "ai.todos.empty" (if not p.loaded then "Loading…" else if p.filter /= "" || p.src.change /= Nothing || srcId p.src.from /= "all" then "Nothing matches." else if isJust p.scope then "No to-dos here " <> fromMaybe "" p.scope <> "." else if p.tab == Done then "Nothing done in the list." else if catchUp then "All caught up." else "Nothing here.") ]
    else
      groupNamesList <> noneHere <> mapWithIndex groupHtml l.groups
        <>
          ( let
              idle = filter isIdle r.ready
              rest = filter (not <<< isIdle) r.ready
            in
              if null idle then (if null l.groups || null rest then [] else [ HH.div [ cls [ "group" ], testId "ai.todos.ungrouped" ] [ HH.text ((if not (null p.grouping.projects) && all noLinks rest then "No project " else "Not in a group ") <> show (length rest)) ] ]) <> map (row false) r.ready
              else
                [ HH.div [ cls [ "group", "idle-head" ], HP.title "Claude's move, and nobody is on it: no worker, no wait, no date", testId "ai.todos.idle" ] [ HH.text ("Idle " <> show (length idle)) ] ]
                  <> map (row false) idle
                  <> (if null rest then [] else [ HH.div [ cls [ "group" ], testId "ai.todos.ready" ] [ HH.text ("Ready " <> show (length rest)) ] ])
                  <> map (row false) rest
          )
        <> looseHtml
        <>
          ( if null waiting then []
            else [ HH.div [ cls [ "group" ], HP.title "Repeating to-dos: each comes back by itself at its next time", testId "ai.todos.waiting" ] [ HH.text ("Comes back later " <> show (length waiting)) ] ] <> map (row false) waiting
          )
        <>
          ( if null blocked then []
            else
              [ HH.button [ cls [ "group", "blocked-head" ], HP.type_ HP.ButtonButton, testId "ai.todos.blocked", HE.onClick \_ -> FoldBlocked, HP.attr (HH.AttrName "aria-expanded") (if p.folded then "false" else "true") ]
                  [ HH.text ((if p.folded then "▸ " else "▾ ") <> "Blocked " <> show (length blocked)), HH.span [ cls [ "group-note" ] ] [ HH.text "\x00a0· each waits on other work" ] ]
              -- to-do #2204: a no-break space before the dot (under a finger the header is a flex box, which drops a leading space)
              ] <> (if p.folded then [] else map (row true) blocked)
          )
        <>
          ( if null scheduled then []
            else
              [ HH.button [ cls [ "group", "blocked-head", "scheduled-head" ], HP.type_ HP.ButtonButton, testId "ai.todos.scheduled", HE.onClick \_ -> FoldTodoGroup scheduledKey, HP.title "Nothing blocks these: each starts on its date", HP.attr (HH.AttrName "aria-expanded") (if scheduledFolded then "false" else "true") ]
                  [ HH.text ((if scheduledFolded then "▸ " else "▾ ") <> "Scheduled " <> show (length scheduled)), HH.span [ cls [ "group-note" ] ] [ HH.text "\x00a0· each starts on its date" ] ]
              ] <> (if scheduledFolded then [] else map (row true) scheduled)
          )
  -- to-do #2622: while one project is picked, the rows of no project stand apart and say why they are here; when the
  -- project has nothing on this tab, that is said first
  looseHtml =
    if null r.loose then []
    else [ HH.div [ cls [ "group" ], testId "ai.todos.loose" ] [ HH.text ("No project " <> show (length r.loose)), HH.span [ cls [ "group-note" ] ] [ HH.text "\x00a0· shown under every project" ] ] ] <> map (row false) r.loose
  noneHere =
    if null r.loose || not (null l.groups && null r.ready && all (\t -> elem t.id p.grouping.loose) r.blocked) then []
    else [ empty "ai.todos.noneHere" ("No to-dos here " <> fromMaybe "" p.scope <> ".") ]
  noLinks t = not (any (\x -> x.id == t.id) p.grouping.byLinks)
  isProject n = any (\x -> toLower x == toLower n) p.grouping.projects
  -- story #358: the names in use and the products (to-do #2622), offered by every opened row's Group field
  groupNamesList = [ HH.element (HH.ElemName "datalist") [ HP.id "todo-group-names" ] (map (\n -> HH.option [ HP.value n ] []) (p.grouping.projects <> p.grouping.groups)) ]
  -- story #358: a group: its header (fold, name, count, the move button) and, unless folded, its rows
  groupHtml i g =
    let
      folded = elem g.key p.groupFolds
      n = length g.rows
      tid = "ai.todos.group." <> show i
      name = case g.story of
        Just ref -> shortRef ref <> maybe "" (\s -> " · " <> s) (storyTitle ref)
        Nothing -> g.name
      back = p.tab == Open
      movable = map _.id (filter (\t -> elem (if back then "back" else "later") (handActions t)) g.rows)
      busy = any (\x -> elem x p.ticking) movable
      m = length movable
      what = if n == 1 then "1 to-do" else show n <> " to-dos"
      moveWords = if back then (if m == 1 then "Bring it back" else "Bring " <> (if m == n then "all " else "") <> show m <> " back") else if m == 1 then "Move it to Later" else "Move " <> (if m == n then "all " else "") <> show m <> " to Later"
    in
      HH.div [ cls [ "todo-group", clsIf folded "folded" ], testId tid ]
        ( [ HH.div [ cls [ "todo-group-head" ] ]
              [ HH.button
                  [ cls [ "group", "todo-group-fold" ]
                  , HP.type_ HP.ButtonButton
                  , HE.onClick \_ -> FoldTodoGroup g.key
                  , HP.attr (HH.AttrName "aria-expanded") (if folded then "false" else "true")
                  , HP.title ((if folded then "Show the " else "Fold the ") <> what <> " in this group")
                  , testId (tid <> ".fold")
                  ]
                  [ HH.span [ cls [ "caret" ] ] [ HH.text (if folded then "▸ " else "▾ ") ]
                  , HH.span [ cls [ "todo-group-kind" ] ] [ HH.text (if isJust g.story then "Story" else if isProject g.name then "Project" else "Group") ]
                  , HH.span [ cls [ "todo-group-name" ], testId (tid <> ".name") ] [ HH.text name ]
                  , HH.span [ cls [ "todo-group-count" ], testId (tid <> ".count") ] [ HH.text (show n) ]
                  ]
              , if m == 0 then HH.text ""
                else HH.button
                  [ cls [ "chip", "todo-group-move" ]
                  , HP.type_ HP.ButtonButton
                  , HP.disabled busy
                  , HE.onClick \_ -> LaterGroup movable (not back)
                  , HP.attr (HH.AttrName "aria-label") moveWords
                  , HP.title (if back then "Every to-do of this group in Later goes back to its own column: Needs you or Claude's work" else if m == 1 then "Out of this list until you bring it back; it stays whose it is. The group waits on the Later tab" else "Out of this list until you bring them back; each stays whose it is. The group waits on the Later tab")
                  , testId (tid <> ".move")
                  ]
                  -- to-do #2663: on a narrow heading fewer words, so the button never takes a line of its own
                  [ HH.span [ cls [ "move-long" ] ] [ HH.text moveWords ], HH.span [ cls [ "move-short" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if back then "Bring back" else "Later") ] ]
              ]
          ]
            <> (if folded then [] else map (\t -> row (isBlockedRow t) t) g.rows)
        )
  -- a held row keeps its steps chip and its priority, so its head stays as tall as it was (the boxes under it do not move)
  isHeld t = any (\h -> h.id == t.id) p.held
  stepsAllDone t = not (null t.steps) && all (\i -> (stepAt t i).done) (range 0 (length t.steps - 1))
  heldUnderSteps t = t.stepTicks && not (null t.steps)
  heldLine t = find (\h -> h.id == t.id) p.held <#> \h ->
    HH.div [ cls [ "held-line" ], HP.attr (HH.AttrName "role") "status", testId ("ai.todos.finished." <> show t.id) ]
      [ HH.span [ cls [ "held-text", "held-hover" ] ] [ HH.text h.text ]
      , HH.span [ cls [ "held-text", "held-touch" ] ] [ HH.text h.touch ]
      , HH.button [ cls [ "chip", "held-undo" ], HP.type_ HP.ButtonButton, HP.disabled (elem t.id p.ticking), HE.onClick \_ -> UndoHeld t.id, HP.title "Put it back as it was before your tick", HP.attr (HH.AttrName "aria-label") ("Undo: put #" <> show t.id <> " back as it was"), testId ("ai.todos.finished.undo." <> show t.id) ] [ HH.text "Undo" ]
      ]
  isBlockedRow t = elem t.id (map _.id r0.blocked)
  -- the story's title, from the Plan's stories (the tag on any of its rows); Nothing before they load
  storyTitle ref = map _.title (findMap (\t -> if t.story == Just ref then M.lookup ("todo:" <> show t.id) p.stories else Nothing) p.todos)
  row blocked t =
    let
      id = "todo:" <> show t.id
      opened = elem t.id p.open
    in
      HH.div [ cls [ "row", "todo", clsIf (isHeld t) "held", clsIf opened "open", clsIf blocked "blocked", clsIf t.done "done", clsIf catchUp "catchup", clsIf (p.cursor == Just id) "cur", clsIf (p.flash == Just id) "flash" ], HP.id (domId id), testId ("ai.todos.row." <> show t.id) ]
        [ HH.div [ cls [ "row-head" ] ]
            [ HH.span [ cls [ "lead" ] ]
                [ if catchUp then seenBox t
                  else if isJust t.runOf then HH.span [ cls [ "tick", "run-mark", "dim" ], HP.title ("A finished run of #" <> maybe "" (show <<< _.todo) t.runOf <> ": a record of when it ran"), testId ("ai.todos.runmark." <> show t.id) ] [ HH.text "☑" ] -- story #324
                  else if isJust t.repeat && not (canTick t) then HH.button [ cls [ "tick" ], HP.type_ HP.ButtonButton, HP.disabled true, HP.attr (HH.AttrName "aria-label") ("#" <> show t.id <> " is not due yet"), HP.title (if maybe false _.paused t.repeat then "Paused: Resume it and it comes back at its next time" else "Not due yet: it comes back by itself at its next time"), testId ("ai.todos.done." <> show t.id) ] [ HH.text "☐" ] -- story #324: armed or paused
                  else if not (canTick t) && (isExternal t || t.source == "unknown") then srcLink t
                  else if not (canTick t) then HH.span [ cls [ "src-link", "dim" ], HP.title (if isCardQuestion t then "A question card: it leaves the list when you answer it in Chat" else "No checkbox: the bridge does not let you mark this row done"), testId ("ai.todos.link." <> show t.id) ] [ HH.text "?" ]
                  else HH.button
                    [ cls [ "tick", clsIf (elem t.id p.ticking) "busy" ]
                    , HP.type_ HP.ButtonButton
                    , HP.attr (HH.AttrName "role") "checkbox"
                    , HP.attr (HH.AttrName "aria-checked") (if t.done then "true" else "false")
                    , HP.attr (HH.AttrName "aria-label") (if t.done then "Done: mark #" <> show t.id <> " not done" else "Mark #" <> show t.id <> " done")
                    , HP.title (if t.done then "Mark not done (x)" else "Mark done (x)")
                    , HP.disabled (elem t.id p.ticking)
                    , HE.onClick \_ -> TickTodo t.id (not t.done)
                    , testId ("ai.todos.done." <> show t.id)
                    ]
                    [ HH.text (if t.done then "☑" else "☐") ]
                , HH.button
                    [ cls [ "title", "opener" ]
                    , HP.type_ HP.ButtonButton
                    , HE.onClick \_ -> ToggleTodo t.id
                    , HP.attr (HH.AttrName "aria-expanded") (if opened then "true" else "false")
                    , HP.title (if opened then "Close it (Enter)" else "Show what this is and where it came from (Enter)")
                    , testId ("ai.todos.open." <> show t.id)
                    ]
                    -- a no-break space joins the caret to the last word: it never wraps onto a line by itself
                    [ HH.span [ cls [ "title-text" ] ] [ HH.text t.title ], HH.span [ cls [ "dim", "caret" ] ] [ HH.text (if opened then "\x00a0▾" else "\x00a0▸") ] ]
                ]
            -- to-do #2195 (UI review): opened, why it waits comes straight under the title, before the badges
            , if opened then whyLine true t else HH.text ""
            -- the badges, kind, status, priority and number: beside a short title, under a long one (one line with the badges)
            , HH.span [ cls [ "row-meta" ] ]
                -- to-do #1272: a closed row keeps its meta on one line; what does not fit is hidden from the end (never the
                -- number) and counted in "+N" (Utils/RowFit.js), so whose move it is and the status come first
                ( (if opened then runOfChip t else []) <> [ case t.yourStep of
                        Just y | not t.done -> HH.span [ cls [ "q-status", "your-step-tag" ], HP.title "The next move is yours: Claude waits for it", testId ("ai.todos.yourstep.tag." <> show t.id) ] [ HH.text ("Your step " <> show y.n <> " of " <> show y.of) ]
                        _ -> HH.text ""
                    , case t.idle of
                        Just words | not t.done -> HH.span [ cls [ "q-status", "idle-chip" ], HP.title "Claude's move, and nobody is on it. Claude is told once a day; after a week you are asked whether you still want it.", testId ("ai.todos.idle." <> show t.id) ] [ HH.text words ]
                        _ -> HH.text ""
                    , case ownerOf t of
                        Just o -> HH.span [ cls [ "owner", "owner-" <> o.key, clsIf (isJust t.later) "pin" ], HP.title (if o.key == "claude" then "Claude's row: Claude owns the outcome" else "Your row: you own the outcome"), testId ("ai.todos.owner." <> show t.id) ] [ HH.text o.text ]
                        Nothing -> HH.text ""
                    , case statusChip catchUp t of
                        Just s -> HH.span [ cls [ "q-status", toneClass s.tone ], HP.title (fromMaybe s.text t.doneNote), testId ("ai.todos.status." <> show t.id) ] [ HH.text s.text ]
                        Nothing -> HH.text ""
                    , case recommendedChip t of
                        Just r -> HH.span [ cls [ "q-status", if r.rec then "q-rec" else "q-norec" ], HP.title (if r.rec then "Claude's recommended answer" else "Claude has no pick: why"), testId ("ai.todos.rec." <> show t.id) ] [ HH.text r.text ]
                        Nothing -> HH.text ""
                    , case catchUpWhy t of
                        Just w | catchUp -> HH.span [ cls [ "q-status", "q-claude" ], HP.title "Why this is in Catch up", testId ("ai.todos.why." <> show t.id) ] [ HH.text w ]
                        _ -> HH.text ""
                    -- review: a closed row draws its priority only when it is not the default (High, Low); opened, always
                    , if (t.done && not (isHeld t)) || catchUp || (not opened && t.priority == "normal") then HH.text "" else RowActions.priorityChip (elem t.id p.ticking) t
                    ]
                    <> endedChipHtml t <> workChipHtml t <> mapWithIndex (chip t) (metaChips t) <> refChips p.refs t.title <> picsChip t <> stepsChip t <> storyChip ("ai.todos.story." <> show t.id) (M.lookup ("todo:" <> show t.id) p.stories)
                    <>
                      [ reviewLink t
                      , srcTag t
                      , if opened then HH.text "" else HH.button [ cls [ "meta-more" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleTodo t.id, HP.title "Show the rest: opens the row", HP.tabIndex (-1), HP.attr (HH.AttrName "aria-hidden") "true", testId ("ai.todos.more." <> show t.id) ] [] -- review: for a finger or a mouse; the title before it does the same for the keyboard and a screen reader (aria-expanded), so focus is never lost when it goes
                      , HH.span [ cls [ "mono", "dim", "id" ] ] [ HH.text ("#" <> show t.id) ]
                      ]
                )
            , if opened then HH.text "" else backButton t
            , RowActions.render "todos" (show t.id) (if opened then openBar t else rowBar t)
            ]
        -- to-do #2475: his tick moved this row to another tab; it stays here, saying so, until he has moved on. Under the
        -- head when the tick was the row's own box; an opened row with step boxes draws it under them (heldLine in
        -- `parts`), so the box he has just pressed stays under the pointer
        -- a closed row keeps its height (nothing under it moves): it is struck through, and its Undo is the toast's
        , if not opened || heldUnderSteps t then HH.text "" else fromMaybe (HH.text "") (heldLine t)
        , if opened then HH.text "" else partsLine t -- story #460 (UI review): how far the job is, its own line, never folded into +N
        , if opened then HH.text "" else repeatLine t -- story #324 (UI review): its own line, the title keeps its width
        , if opened then HH.text "" else whyLine false t -- to-do #2195: why it waits, in full colour on a greyed row
        -- to-do #1272: a closed row is its head only (title at most 2 lines, meta 1); answers, steps, waits, times and
        -- the detail show when it is opened
        , if not opened then HH.text ""
          else if optionsClickable p.oneTap t then
            let
              sel = case p.pick of
                Just pk | pk.id == t.id -> Just pk.option
                _ -> Nothing
              busy = elem t.id p.picking
            in
              HH.div [ cls [ "q-options", "q-pickable" ], HP.attr (HH.AttrName "role") "radiogroup", HP.attr (HH.AttrName "aria-label") ("Answer #" <> show t.id), testId ("ai.todos.options." <> show t.id) ]
                ( mapWithIndex
                    ( \i o -> HH.button
                        [ cls [ "chip", "q-option", "q-radio", clsIf (sel == Just o) "on" ]
                        , HP.type_ HP.ButtonButton
                        , HP.attr (HH.AttrName "role") "radio"
                        , HP.attr (HH.AttrName "aria-checked") (if sel == Just o then "true" else "false")
                        , HP.disabled busy
                        , HE.onClick \_ -> PickOption t.id o
                        , HP.title "Select this answer; Send answer sends it"
                        , testId ("ai.todos.option." <> show t.id <> "." <> show i)
                        ]
                        ([ HH.text ((if sel == Just o then "◉ " else "○ ") <> optionLabel o) ] <> recBadge t o)
                    )
                    t.options
                    <>
                      [ HH.button [ cls [ "q-submit" ], HP.type_ HP.ButtonButton, HP.disabled (sel == Nothing || busy), HE.onClick \_ -> SendPick, HP.title (maybe "Select an answer first" (\o -> "Send \"" <> o <> "\" as your answer") sel), testId ("ai.todos.submit." <> show t.id) ] [ HH.text (if busy then "Sending…" else "Send answer") ]
                      , if isCardQuestion t then HH.button [ cls [ "linkish", "q-answer" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> RowActions.showCard t, HP.title "Its card is in Chat: answer it there", testId ("ai.todos.answer." <> show t.id) ] [ HH.text "Other…" ]
                        else HH.button [ cls [ "linkish", "q-answer" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AskTodo t.id, HP.title "Type your own answer: the reply box", testId ("ai.todos.other." <> show t.id) ] [ HH.text "Other…" ]
                      ]
                    <> case p.pickError of
                      Just e | e.id == t.id -> [ HH.span [ cls [ "q-error" ], testId ("ai.todos.pickerror." <> show t.id) ] ([ HH.text e.text ] <> askApproval ("ai.todos.pickerror.approve." <> show t.id) e.text) ]
                      _ -> []
                )
          else if isCardQuestion t && not t.done then
            HH.div [ cls [ "q-options" ], testId ("ai.todos.options." <> show t.id) ]
              (map (\o -> HH.span [ cls [ "chip", "q-option" ] ] ([ HH.text (optionLabel o) ] <> recBadge t o)) t.options) -- "Answer in Chat" is in the row's bar
          else HH.text ""
        , case followUpLine t of
            Just l | opened ->
              HH.div [ cls [ "q-followup", clsIf l.done "done" ], testId ("ai.todos.followup." <> show t.id) ]
                [ HH.span [ cls [ "dim" ] ] [ HH.text (l.lead <> " ") ]
                , HH.button [ cls [ "linkish", "q-followup-link" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("todo:" <> show l.target), HP.title ("Show #" <> show l.target), testId ("ai.todos.followup.link." <> show t.id) ] [ HH.text l.link ]
                , if l.hint == "" then HH.text "" else HH.span [ cls [ "dim", "q-followup-hint" ], testId ("ai.todos.followup.hint." <> show t.id) ] [ HH.text l.hint ]
                ]
            _ -> HH.text ""
        , case t.yourStep of
            _ | not opened -> HH.text ""
            Just y | not t.done -> yourStep t y
            _ | not t.done && not (null t.stale) -> staleList t
            _ -> HH.text ""
        , case questionTimes p.tz p.now t of
            Just q | opened -> HH.div [ cls [ "q-times", "dim" ], HP.title q.tip, testId ("ai.todos.qtimes." <> show t.id) ] [ HH.text q.text ]
            _ -> HH.text ""
        , case t.doneAt of
            Just at | catchUp && opened -> HH.div [ cls [ "q-times", "dim" ], testId ("ai.todos.doneat." <> show t.id) ] [ HH.text ("done " <> ago (p.now - at)) ]
            _ -> HH.text ""
        , case t.readyAt of
            Just at | opened && p.now - at < 3600000.0 -> HH.div [ cls [ "ready-since" ], testId ("ai.todos.ready." <> show t.id) ] [ HH.text ("ready since " <> atText p.tz p.now at) ]
            _ -> HH.text ""
        , if not opened && not (t.done && t.source == "question") then HH.text "" -- story #361: a closed question shows the answer it got without opening it
          else if not t.done && not (null t.closesOn) then HH.div [ cls [ "closes-on", "dim" ], testId ("ai.todos.closes." <> show t.id) ] [ HH.text ("closes when " <> joinWith " or " t.closesOn) ]
          else case t.doneNote of
            Just n | t.done -> HH.div [ cls [ "closes-on", "dim" ], testId ("ai.todos.closes." <> show t.id) ] (refsHtml p.refs n)
            _ -> HH.text ""
        -- story #247 (an opened row only, like the done-at line and the note; after the done note: what Claude did, then where it was logged): where its decisions-file entry went, in the bridge's words; the PR is a link once there is one
        , case t.recorded of
            Just r | catchUp && opened -> HH.div [ cls [ "q-times", "dim", "recorded" ], testId ("ai.todos.recorded." <> show t.id) ]
              [ case r.url of
                  Just u -> HH.a [ HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", HP.title "Open the pull request on GitHub", testId ("ai.todos.recorded.link." <> show t.id) ] [ HH.text r.text ]
                  Nothing -> HH.text r.text
              ]
            _ -> HH.text ""
        , if opened then detail t else HH.text ""
        ]
  -- lanes: his step on the closed row. The step is the headline; one tap on a choice (or a value and Send) ticks it and
  -- the row goes back to Claude; "Then Claude:" says what happens next; "Not yours?" sends it back with a reason.
  staleList t =
    let
      busy = elem t.id p.ticking
      one s =
        HH.div [ cls [ "stale-row" ], testId ("ai.todos.stale." <> show t.id <> "." <> show s.id) ]
          [ HH.div [ cls [ "stale-what" ] ]
              [ HH.span [ cls [ "mono", "dim" ] ] [ HH.text ("#" <> show s.id <> " ") ]
              , HH.span [ cls [ "stale-title" ] ] [ HH.text s.title ]
              , if s.text == "" then HH.text "" else HH.span [ cls [ "dim", "stale-age" ] ] [ HH.text (" · " <> s.text) ]
              ]
          , HH.div [ cls [ "stale-acts" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("What to do with #" <> show s.id) ]
              [ HH.button [ cls [ "chip", "stale-act" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> StaleDo t.id s.id "now" "", HP.title "High priority, and Claude is told to start it", testId ("ai.todos.stale.now." <> show s.id) ] [ HH.text "Do it now" ]
              , Menu.pick (Menu.saying ("When to do #" <> show s.id) "" ("ai.todos.stale.when." <> show s.id)) { face = "Not before…", acts = true, off = busy, look = [ "stale-when" ] } (\v -> StaleDo t.id s.id "notbefore" v)
                  [ Menu.row "1d" "Tomorrow", Menu.row "3d" "In 3 days", Menu.row "1w" "In a week", Menu.row "4w" "In 4 weeks" ]
              , HH.button [ cls [ "chip", "stale-act", "stale-drop" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> StaleDo t.id s.id "drop" "", HP.title "Delete this row", testId ("ai.todos.stale.drop." <> show s.id) ] [ HH.text "Drop" ]
              ]
          ]
    in
      HH.div [ cls [ "your-step", "stale-list" ], testId ("ai.todos.stale." <> show t.id) ] (map one t.stale)
  yourStep t y =
    let
      sid = show t.id <> "." <> show y.n
      busy = elem t.id p.ticking
      draft = fromMaybe "" (M.lookup (show t.id <> ":" <> show y.n) p.stepDrafts)
      why = fromMaybe "" (M.lookup (show t.id <> ":0") p.stepDrafts)
    in
      HH.div [ cls [ "your-step" ], testId ("ai.todos.yourstep." <> show t.id) ]
        ( [ HH.div [ cls [ "your-step-text" ], testId ("ai.todos.yourstep.text." <> show t.id) ] [ Markdown.renderRefs p.refs y.text ] ]
            <>
              ( if not (null y.options) then
                  [ HH.div [ cls [ "q-options", "your-step-options" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("Answer step " <> show y.n <> " of #" <> show t.id) ]
                      (mapWithIndex (\i o -> HH.button [ cls [ "chip", "q-option", "your-step-option" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> PickStep t.id y.n o, HP.title ("Answer \"" <> o <> "\": Claude carries on"), testId ("ai.todos.yourstep.option." <> sid <> "." <> show i) ] [ HH.text o ]) y.options)
                  ]
                else case y.input of
                  Just label ->
                    [ HH.div [ cls [ "your-step-input" ] ]
                        [ HH.input [ cls [ "step-input" ], HP.type_ HP.InputText, HP.value draft, HP.placeholder (label <> " (not for passwords or keys)"), HP.attr (HH.AttrName "aria-label") (label <> " for step " <> show y.n <> " of #" <> show t.id), HP.attr (HH.AttrName "autocomplete") "off", HP.disabled busy, HE.onValueInput (StepDraft t.id y.n), testId ("ai.todos.yourstep.input." <> sid) ]
                        , HH.button [ cls [ "q-submit" ], HP.type_ HP.ButtonButton, HP.disabled (busy || trim draft == ""), HE.onClick \_ -> TickStep t.id y.n true, testId ("ai.todos.yourstep.send." <> sid) ] [ HH.text "Send to Claude" ]
                        ]
                    ]
                  Nothing ->
                    [ HH.button [ cls [ "q-submit", "your-step-done" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> TickStep t.id y.n true, HP.title "Mark your step done: Claude carries on", testId ("ai.todos.yourstep.done." <> sid) ] [ HH.text "Done, back to Claude" ] ]
              )
            <> (if null y.next then [] else [ HH.div [ cls [ "your-step-then", "dim" ], testId ("ai.todos.yourstep.then." <> show t.id) ] [ HH.text ("Then Claude: " <> joinWith ", " y.next) ] ])
            <>
              ( if not y.back then []
                else
                  [ HH.element (HH.ElemName "details") [ cls [ "your-step-back" ], testId ("ai.todos.yourstep.back." <> show t.id) ]
                      [ HH.element (HH.ElemName "summary") [ cls [ "linkish" ] ] [ HH.text "Not yours?" ]
                      , HH.div [ cls [ "your-step-input" ] ]
                          [ HH.input [ cls [ "step-input" ], HP.type_ HP.InputText, HP.value why, HP.placeholder "Why (optional, one line)", HP.attr (HH.AttrName "aria-label") ("Why #" <> show t.id <> " goes back to Claude"), HP.attr (HH.AttrName "autocomplete") "off", HP.disabled busy, HE.onValueInput (StepDraft t.id 0), testId ("ai.todos.yourstep.why." <> show t.id) ]
                          , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> PassBack t.id, HP.title "Send this row back to Claude with your reason", testId ("ai.todos.yourstep.passback." <> show t.id) ] [ HH.text "Back to Claude" ]
                          ]
                      ]
                  ]
              )
        )
  -- to-do #2133: a closed row in Later has its Bring back inside the row, not in the floating bar (opened, its detail has it)
  rowBar t = let b = todoBar t in b { extras = filter (\e -> e.key /= "back") b.extras }
  -- to-do #3877: opened, a row that came from the chat has Show in chat beside its Reply. A question whose card waits in
  -- Chat has Answer in Chat there already.
  cardWaits t = isCardQuestion t && not t.done
  openBar t = let b = rowBar t in case chatHome t of
    Just k | not (cardWaits t) -> b { extras = b.extras <> [ { key: "chat", label: "Show in chat", title: "Show " <> keyName k <> " in the chat, where this came from", action: ShowInChat t.id k, disabled: false } ] }
    _ -> b
  backButton t = case find (\e -> e.key == "back") (todoBar t).extras of
    Just e -> HH.button [ cls [ "row-back" ], HP.type_ HP.ButtonButton, HP.disabled (elem t.id p.ticking), HE.onClick \_ -> e.action, HP.title e.title, HP.attr (HH.AttrName "aria-label") (e.label <> " #" <> show t.id), testId ("ai.todos.back." <> show t.id) ] [ HH.text e.label ]
    Nothing -> HH.text ""
  -- story #253: in the open row, "Move to Later" (it keeps whose it is) or "Bring back" to its owner's column
  laterButton t =
    let
      busy = elem t.id p.ticking
      back = elem "back" (handActions t)
      home = if map _.for t.later == Just "claude" then "Claude's work" else "Needs you"
    in
      if back then HH.button [ cls [ "ask", "later-btn" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> LaterTodo t.id false, HP.title ("Back to " <> home), testId ("ai.todos.info.back." <> show t.id) ] [ HH.text ("Bring back to " <> home) ]
      else if elem "later" (handActions t) then HH.button [ cls [ "ask", "later-btn" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> LaterTodo t.id true, HP.title "Out of this list until you bring it back; it stays whose it is", testId ("ai.todos.info.later." <> show t.id) ] [ HH.text "Move to Later" ]
      else HH.text ""
  -- story #358: the opened row's Group field: a name (the names in use offered) and Put in group; Take out when it has one
  groupField t =
    let
      key = "group:" <> show t.id
      cur = fromMaybe "" t.group
      draft = fromMaybe cur (M.lookup key p.stepDrafts)
      busy = elem t.id p.ticking
      same = trim draft == cur
      box =
        HH.input
          [ cls [ "step-input", "group-input" ]
          , HP.id ("todo-group-" <> show t.id)
          , HP.type_ HP.InputText
          , HP.value draft
          , HP.placeholder "e.g. Release prep"
          , HP.attr (HH.AttrName "list") "todo-group-names"
          , HP.attr (HH.AttrName "aria-label") "The group's name"
          , HP.attr (HH.AttrName "maxlength") "40"
          , HP.attr (HH.AttrName "autocomplete") "off"
          , HP.disabled busy
          , HE.onValueInput (GroupDraft t.id)
          , HE.onKeyDown (GroupKey t.id)
          , testId ("ai.todos.group.input." <> show t.id)
          ]
      typing = isJust (M.lookup key p.stepDrafts)
      -- to-do #2622: with products on the bridge, a menu of them and of the other groups; a tap moves the row at once.
      -- "New group…" opens the box to type a name in
      -- in no group: the project its repo, change or words name, if any; not offered when that is where the row is put
      byItself = case _.name <$> find (\x -> x.id == t.id) p.grouping.byLinks of
        Just n | toLower n == toLower cur -> []
        found -> [ Menu.row "" (maybe "No project" (_ <> " (from its links)") found) ]
      part label = Menu.grouped label <<< map (\n -> Menu.row n n)
      rows = byItself <> part "Projects" p.grouping.projects <> part "Other groups" p.grouping.groups <> [ Menu.row "@new" "New group…" ]
      menu =
        Menu.pick (Menu.saying "Project or group" (if typing then "@new" else maybe cur _.v (find (\r -> toLower r.v == toLower cur) rows)) ("ai.todos.group.pick." <> show t.id)) { face = cur, off = busy, look = [ "group-pick" ], id = "todo-project-" <> show t.id }
          (\v -> if v == "@new" then GroupDraft t.id "" else GroupTodo t.id v)
          rows
    in
      if t.done then HH.text ""
      else if not (null p.grouping.projects) then
        HH.div [ cls [ "fact", "group-field" ], testId ("ai.todos.info.group." <> show t.id) ]
          [ HH.label [ cls [ "fact-k", "dim" ], HP.for ("todo-project-" <> show t.id) ] [ HH.text "Project or group" ]
          , HH.span [ cls [ "fact-v", "group-edit" ] ] ([ menu ] <> (if typing then [ box, HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (busy || trim draft == "" || same), HE.onClick \_ -> GroupTodo t.id (trim draft), testId ("ai.todos.group.set." <> show t.id) ] [ HH.text "Move to group" ] ] else []))
          ]
      else
        HH.div [ cls [ "fact", "group-field" ], testId ("ai.todos.info.group." <> show t.id) ]
          [ HH.label [ cls [ "fact-k", "dim" ], HP.for ("todo-group-" <> show t.id) ] [ HH.text "Group" ]
          , HH.span [ cls [ "fact-v", "group-edit" ] ]
              [ box
              , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (busy || trim draft == "" || same), HE.onClick \_ -> GroupTodo t.id (trim draft), HP.title "Put this to-do in the group with this name (Enter does it too; a new name makes a new group)", testId ("ai.todos.group.set." <> show t.id) ] [ HH.text (if cur == "" then "Put in group" else "Move to group") ]
              , if cur == "" then HH.text ""
                else HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> GroupTodo t.id "", HP.title ("Take it out of " <> cur), testId ("ai.todos.group.clear." <> show t.id) ] [ HH.text "Take out" ]
              ]
          ]
  -- to-do #242: the badge on the option Claude recommends
  recBadge t o = if isRecommended t o then [ HH.span [ cls [ "q-rec-badge" ], testId ("ai.todos.recbadge." <> show t.id) ] [ HH.text "Recommended" ] ] else []
  detail t =
    HH.div [ cls [ "todo-detail" ], testId ("ai.todos.info." <> show t.id) ]
      ( [ if hasParts then parts t else case t.detail of
            Just _ | told.shown == "" -> HH.text ""
            Just _ -> HH.div [ cls [ "detail-text" ], testId ("ai.todos.detail." <> show t.id) ] (map line (detailLines told.shown))
            Nothing -> HH.div [ cls [ "detail-none" ] ]
              [ HH.p [ testId ("ai.todos.info.none." <> show t.id) ] [ HH.text "No details were saved for this one." ] ]
        , pictures ("ai.todos.images." <> show t.id) p.images ("Picture for to-do #" <> show t.id) t.images -- before the row's own controls: seen as it opens
        , jobPartsList ("ai.todos.info." <> show t.id) t -- story #460: every part, its worker and its PR
        , HH.div [ cls [ "detail-none" ] ] $ [ laterButton t ] <> repeatButtons t -- to-do #2474: its Reply is in the head
        , groupField t
        ]
          <> catMaybes
            [ t.repeat <#> \rp -> fact "Repeats" "repeat" [ HH.text (rp.text <> (if rp.paused then " · paused" else maybe "" (\n -> " · next " <> stamp p.tz p.now n) rp.next <> (if isNothing rp.next then maybe " · due now" (\d -> " · due since " <> stamp p.tz p.now d) rp.due else "")) <> " · " <> show rp.runs <> (if rp.runs == 1 then " run done" else " runs done")) ] -- story #324
            , Just (fact (if t.source == "review" then "Posted" else "Made") "kind" [ HH.text ((if t.source == "review" then "" else kindName t <> " · ") <> (if t.created > 0.0 then stamp p.tz p.now t.created <> " (" <> ago (p.now - t.created) <> ")" else "at an unknown time")) ]) -- to-do #1037: no "Kind" label or 24 h clock; a comment says only when it was posted
            , if isNothing t.from && noted t then Just (fact "From" "from" (noteName t <> maybe [] (\a -> [ HH.span [ cls [ "dim" ] ] [ HH.text (" in\x00a0" <> a) ] ]) t.app)) else Nothing
            , t.from >>= \f ->
                if isJust f.msg || isJust f.agent || isJust f.app || noted t then Just
                  ( fact "From" "from" $ noteName t <> catMaybes
                      [ (\m -> chatLink t "msglink" ("msg:" <> show m)) <$> f.msg
                      , (\a -> HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("agent:" <> a), testId ("ai.todos.info.agent." <> show t.id) ] [ HH.text ("agent " <> fromMaybe' a f.label) ]) <$> f.agent
                      , (\a -> HH.span [ cls [ "dim" ] ] [ HH.text (" in\x00a0" <> a) ]) <$> f.app
                      ]
                  )
                else Nothing
            , (\c -> fact "Change" "change" [ if c.gone then HH.span [ cls [ "dim" ], testId ("ai.todos.info.change." <> show t.id) ] [ HH.text (c.label <> " · gone") ] else HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("change:" <> c.id), testId ("ai.todos.info.change." <> show t.id) ] [ HH.text c.label ] ]) <$> changeLink p.changesLoaded p.changes t
            , t.from >>= _.url <#> \u -> fact "Link" "link" [ HH.a [ HP.href u, HP.target "_blank", HP.rel "noopener noreferrer" ] [ HH.text u ] ]
            , if null t.moves then Nothing else Just (fact "Moves" "moves" (map (\m -> HH.div_ [ HH.text (moveText m <> ", " <> stamp p.tz p.now m.at) ]) t.moves))
            -- its note: Show in chat in the head goes there; a waiting card's row has no such button
            , if cardWaits t then (\n -> fact "Note" "note" [ chatLink t "notelink" ("note:" <> show n) ]) <$> t.note else Nothing
            ]
          <> (if null proof then [] else [ Markdown.detailsFold ("ai.todos.proof." <> show t.id) proof ])
      )
    where
    -- to-do #2666: how the work was checked, its commits and paths: noise until he asks, so folded under Details
    hasParts = isJust t.why || not (null t.steps) || isJust t.doneWhen
    told = foldTodo (if hasParts then fromMaybe "" t.why else withoutTitle t.title (fromMaybe "" t.detail))
    proof = (if told.details == "" then [] else [ HH.div [ cls [ "detail-text" ] ] (map line (detailLines told.details)) ])
      <> catMaybes
            [ t.from >>= \f -> if isJust f.repo || isJust f.branch then Just (fact "Branch" "branch" [ HH.code_ [ HH.text (joinWith " · " (catMaybes [ f.repo, f.branch ])) ] ]) else Nothing
            , t.from >>= _.worktree <#> \w -> fact "Worktree" "worktree" [ HH.code_ [ HH.text w ] ]
            , t.from >>= \f -> if null f.commits then Nothing else Just (fact (if length f.commits == 1 then "Commit" else "Commits") "commits" (map (\c -> HH.code [ HP.title c ] [ HH.text (shortSha c <> " ") ]) f.commits))
            , t.from >>= \f -> if null f.files then Nothing else Just (fact "Files" "files" [ HH.div_ (map (\x -> HH.div_ [ HH.code_ [ HH.text x ] ]) f.files) ])
            ]
    -- where Show in chat goes when it came from a note: named here, not a second link (his message is the other one)
    noted r = isJust r.note && not (cardWaits r)
    noteName r = if noted r then [ HH.span [ testId ("ai.todos.info.notename." <> show r.id) ] [ HH.text (maybe "" keyName (chatHome r) <> (if isJust (r.from >>= _.msg) then " and " else "")) ] ] else []
    chatLink r tid k = HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ShowInChat r.id k, HP.title "Show it in the chat", testId ("ai.todos.info." <> tid <> "." <> show r.id) ] [ HH.text (keyName k) ]
    fact label key value = HH.div [ cls [ "fact" ], testId ("ai.todos.info." <> key <> "." <> show t.id) ] [ HH.span [ cls [ "fact-k", "dim" ] ] [ HH.text label ], HH.span [ cls [ "fact-v" ] ] value ]
    -- to-do #283: a short Why line, the steps as a numbered list, a Done-when line; each part's `code` and links as in chat
    parts r = HH.div [ cls [ "detail-text", "detail-parts" ], testId ("ai.todos.detail." <> show r.id) ] $ catMaybes
      [ (if told.shown == "" then Nothing else Just told.shown) <#> \w -> HH.div [ cls [ "part", "part-why" ], testId ("ai.todos.why." <> show r.id) ] [ HH.span [ cls [ "part-k" ] ] [ HH.text "Why" ], Markdown.renderRefs p.refs w ]
      , if null r.steps then Nothing
        else if r.stepTicks then Just (HH.ol [ cls [ "part-steps", "step-checks" ], testId ("ai.todos.steps." <> show r.id) ] (mapWithIndex (stepRow r) r.steps))
        else Just (HH.ol [ cls [ "part-steps" ], testId ("ai.todos.steps." <> show r.id) ] (map (\x -> HH.li_ [ Markdown.renderRefs p.refs x ]) r.steps))
      , if heldUnderSteps r then heldLine r else Nothing
      , r.doneWhen <#> \d -> HH.div [ cls [ "part", "part-done" ], testId ("ai.todos.donewhen." <> show r.id) ] [ HH.span [ cls [ "part-k" ] ] [ HH.text "Done when" ], Markdown.renderRefs p.refs d ]
      ]
    -- to-do #295: a step's checkbox, its text, a "tells Claude" mark, and an input step's field (ticked by entering a value)
    stepRow r i x =
      let
        st = stepAt r i
        n = i + 1
        sid = show r.id <> "." <> show n
        busy = elem r.id p.ticking
        draft = fromMaybe "" (M.lookup (show r.id <> ":" <> show n) p.stepDrafts)
        blocked = not st.done && (isJust st.input && trim draft == "" || not (null st.options))
      in
        HH.li [ cls [ "step", clsIf st.done "step-done" ], testId ("ai.todos.step." <> sid) ]
          [ HH.button
              [ cls [ "tick", "step-tick", clsIf busy "busy" ]
              , HP.type_ HP.ButtonButton
              , HP.attr (HH.AttrName "role") "checkbox"
              , HP.attr (HH.AttrName "aria-checked") (if st.done then "true" else "false")
              , HP.attr (HH.AttrName "aria-label") ((if st.done then "Mark not done: step " else "Mark done: step ") <> show n <> " of #" <> show r.id)
              , HP.title (if st.done then "Mark this step not done" else if not (null st.options) then "Pick one of its answers on the row" else if blocked then "Enter the value first" else if n == length r.steps || length (filter _.done r.stepState) == length r.steps - 1 then "Mark it done: the last step closes the to-do" else if st.tell then "Mark it done: Claude gets a message" else "Mark this step done")
              , HP.disabled (busy || blocked)
              , HE.onClick \_ -> TickStep r.id n (not st.done)
              , testId ("ai.todos.steptick." <> sid)
              ]
              [ HH.text (if st.done then "☑" else "☐") ]
          , HH.div [ cls [ "step-body" ] ]
              ( [ HH.span [ cls [ "step-n", "dim" ] ] [ HH.text (show n <> ".") ], Markdown.renderRefs p.refs x ]
                  <> (case st.who of
                    Just "user" -> [ HH.span [ cls [ "owner", "owner-you" ], testId ("ai.todos.stepwho." <> sid) ] [ HH.text "You" ] ]
                    Just "claude" -> [ HH.span [ cls [ "owner", "owner-claude" ], HP.title (if st.back then "You sent this step back to Claude" else "Claude's step"), testId ("ai.todos.stepwho." <> sid) ] [ HH.text (if st.back then "Claude (sent back)" else "Claude") ] ]
                    _ -> [])
                  <> (if isJust st.value && isNothing st.input && st.done then [ HH.span [ cls [ "step-value" ], testId ("ai.todos.stepvalue." <> sid) ] [ HH.code_ [ HH.text (fromMaybe "" st.value) ] ] ] else [])
                  <> (if st.tell then [ HH.span [ cls [ "step-tell", "dim" ], HP.title "Ticking this step sends Claude a message", testId ("ai.todos.steptell." <> sid) ] [ HH.text "tells Claude" ] ] else [])
                  <> case st.input of
                    Just label | st.done -> [ HH.div [ cls [ "step-value" ], testId ("ai.todos.stepvalue." <> sid) ] [ HH.span [ cls [ "dim" ] ] [ HH.text (label <> ": ") ], HH.code_ [ HH.text (fromMaybe "" st.value) ] ] ]
                    Just label ->
                      [ HH.input
                          [ cls [ "step-input" ]
                          , HP.type_ HP.InputText
                          , HP.value draft
                          , HP.placeholder (label <> " (not for passwords or keys)")
                          , HP.attr (HH.AttrName "aria-label") (label <> " for step " <> show n <> " of #" <> show r.id)
                          , HP.attr (HH.AttrName "autocomplete") "off"
                          , HP.disabled busy
                          , HE.onValueInput (StepDraft r.id n)
                          , HE.onValueChange (StepCommit r.id n)
                          , testId ("ai.todos.stepinput." <> sid)
                          ]
                      ]
                    Nothing -> []
              )
          ]
    line l = if l.command then HH.pre [ cls [ "cmd" ] ] [ HH.code_ [ HH.text l.words ] ] else Markdown.renderRefs p.refs l.words
  -- Catch up's box: marks the row seen (it moves to Done); every row has one here, an issue or a question card's too
  seenBox t =
    HH.button
      [ cls [ "tick", clsIf (elem t.id p.ticking) "busy" ]
      , HP.type_ HP.ButtonButton
      , HP.attr (HH.AttrName "role") "checkbox"
      , HP.attr (HH.AttrName "aria-checked") "false"
      , HP.attr (HH.AttrName "aria-label") ("Mark #" <> show t.id <> " seen")
      , HP.title "Seen: move it to Done (x)"
      , HP.disabled (elem t.id p.ticking)
      , HE.onClick \_ -> SeenTodo t.id
      , testId ("ai.todos.seen." <> show t.id)
      ]
      [ HH.text "☐" ]
  -- an issue row's link (the forge's page) or a plan row's file mark, where a quick row has its box: never ticked by hand
  srcLink t = case t.url of
    Just u -> HH.a [ cls [ "src-link" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", HP.title (if isJira t then "Open the ticket in Jira; it is done when Jira says so" else "Open " <> fromMaybe "the issue" t.repo <> " on GitHub or GitLab; it is done when the issue closes"), testId ("ai.todos.link." <> show t.id) ] [ HH.text "↗" ]
    Nothing -> HH.span [ cls [ "src-link", "dim" ], HP.title (fromMaybe "the plan" t.path <> ": done when the line is checked off on main"), testId ("ai.todos.link." <> show t.id) ] [ HH.text "¶" ]
  -- story #178: a review row's link straight to the comment on its forge (the tick box sits where an issue row's ↗ is)
  reviewLink t = case t.url of
    Just u | t.source == "review" -> HH.a [ cls [ "chip", "review-link" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", HP.title "Open the comment on GitHub or GitLab; answer it there and this closes by itself", testId ("ai.todos.comment." <> show t.id) ] [ HH.text "Open comment ↗" ]
    _ -> HH.text ""
  srcTag t =
    HH.span [ cls [ "src-tag", tagClass t, clsIf (tagOf t == "Quick") "src-quick" ], testId ("ai.todos.src." <> show t.id) ]
      ( [ HH.span [ cls [ "src-kind" ] ] [ HH.text (tagOf t) ] ]
          <>
            ( case t.repo of
                Just rp | t.source /= "review" -> [ HH.span [ cls [ "dim" ] ] [ HH.text (" " <> rp) ] ] -- a review row's title names its change
                _ -> []
            )
          <>
            ( case fileName t of
                Just f -> [ HH.span [ cls [ "dim", "mono" ], HP.title (fromMaybe f t.path) ] [ HH.text (" · " <> f) ] ]
                Nothing -> []
            )
      )
  fromMaybe' d = case _ of
    Just x -> x
    Nothing -> d
  -- story #324 (UI review): the closed row says it repeats and when it comes back, first in its meta; Paused in warn
  -- a closed row: a line under the head, so it is never folded into +N and never squeezes the title; opened, the
  -- repeats chip and the Repeats line say it
  repeatLine t = case t.repeat, t.runOf of
    Just rp, _ | not t.done -> HH.div [ cls [ "row-sub", clsIf rp.paused "paused" ], HP.title (rp.text <> (if rp.paused then ": paused, no runs until you resume it" else ": it comes back by itself")), testId ("ai.todos.repeats." <> show t.id) ]
        [ HH.text (if rp.paused then "Paused" else "Repeats · " <> maybe "due now" (\n -> "next " <> stamp p.tz p.now n) rp.next) ]
    _, Just _ | t.done -> HH.div [ cls [ "row-sub" ], testId ("ai.todos.runline." <> show t.id) ] [ HH.text (runOfText p.now t) ]
    _, _ -> HH.text ""
  -- to-do #2195: why an open row waits, never greyed (board.css): closed, one short line ("Waits on #12, #14",
  -- "Waits until Jan 10"); opened, first, a line per wait in full ("Waits on #12 Title", a change by its title, the date
  -- and time in this device's zone), each row, agent or change a tap that jumps to it. A repeating row has its own line.
  whyOf' t = if t.done || isJust t.repeat then Nothing else let w = whyOf p t in if w.has then Just w else Nothing
  whyLine opened t = case whyOf' t of
    Nothing -> HH.text ""
    Just w | not opened -> HH.div [ cls [ "row-sub", "wait-why", clsIf (any _.warn w.lines) "warn" ], HP.title (joinWith "\n" (map _.text w.lines)), HE.onClick \_ -> ToggleTodo t.id, testId ("ai.todos.waitwhy." <> show t.id) ]
        -- to-do #2204: each wait in its own span, so Utils/RowFit.js can say how many a cut line hides ("+2 more")
        [ HH.span [ cls [ "why-text" ] ] (map (\pt -> HH.span [ cls [ "why-item" ] ] [ HH.text (pt.sep <> pt.text) ]) w.parts)
        , HH.span [ cls [ "why-more" ], testId ("ai.todos.waitwhy.more." <> show t.id) ] []
        ]
    Just w ->
      HH.div [ cls [ "wait-why", "why-full" ], testId ("ai.todos.waitwhy." <> show t.id) ]
        ( mapWithIndex
            ( \i wl ->
                let
                  tid = "ai.todos.waitwhy." <> show t.id <> "." <> show i
                in
                  if wl.target == "" then HH.div [ cls [ "why-line", clsIf wl.warn "warn" ], testId tid ] [ HH.text wl.text ]
                  else HH.div [ cls [ "why-line", clsIf wl.warn "warn" ] ] [ HH.button [ cls [ "linkish", "why-link" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump wl.target, HP.title "Show it", testId tid ] [ HH.text wl.text ] ]
            )
            w.lines
        )
  -- the meta's chips; on a waiting row without its wait and date chips (its why line says them and jumps to the same rows)
  metaChips t = if isJust (whyOf' t) then filter (\c -> c.role /= "waits on" && c.role /= "") (chipsOf p.now t) else chipsOf p.now t
  -- story #324: a finished run says which and when, on the closed row; a tap shows the recurring row
  runOfChip t = case t.runOf of
    Just r -> [ HH.button [ cls [ "chip", "run-of" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("todo:" <> show r.todo), HP.title ("A finished run of #" <> show r.todo <> ": show the recurring row"), testId ("ai.todos.runof." <> show t.id) ] [ HH.text (runOfText p.now t) ] ]
    Nothing -> []
  -- story #324: in the open recurring row, Pause or Resume and Delete (it stops repeating; its finished runs stay in Done)
  repeatButtons t =
    let
      busy = elem t.id p.ticking
      acts = handActions t
      btn key label title klass = HH.button [ cls klass, HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> RepeatTodo t.id key, HP.title title, testId ("ai.todos.info." <> key <> "." <> show t.id) ] [ HH.text label ]
    in
      (if elem "pause" acts then [ btn "pause" "Pause" "No more runs until you resume it" [ "ask" ] ] else [])
        <> (if elem "resume" acts then [ btn "resume" "Resume" "It comes back at its next time from now; runs missed while paused are skipped" [ "ask" ] ] else [])
        <> (if elem "drop" acts && p.dropAsk /= Just t.id then [ btn "drop-ask" "Delete…" "Stop repeating and delete this row (asks first)" [ "ask" ] ] else [])
        <>
          ( if elem "drop" acts && p.dropAsk == Just t.id then
              [ HH.div [ cls [ "fix-ask", "drop-ask" ], testId ("ai.todos.drop.ask." <> show t.id) ]
                  [ HH.div [] [ HH.text "Delete this repeating to-do? It stops coming back. Its finished runs stay in Done." ]
                  , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> RepeatTodo t.id "drop-cancel", testId ("ai.todos.drop.cancel." <> show t.id) ] [ HH.text "Cancel" ]
                  , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> RepeatTodo t.id "drop", testId ("ai.todos.drop.confirm." <> show t.id) ] [ HH.text "Delete" ] -- the style guide's Destructive button, only as the confirming answer
                  ]
              ]
            else []
          )
  endedChipHtml t = case endedFlag t of
    Just e | not catchUp -> [ HH.button [ cls [ "chip", "problem", "ended" ], HP.type_ HP.ButtonButton, HP.disabled (elem t.id p.ticking), HE.onClick \_ -> TickTodo t.id true, HP.title e.tip, testId ("ai.todos.ended." <> show t.id) ] [ HH.text e.text ] ]
    _ -> []
  -- story #460: how far its parts are, a line under a closed row's head; a tap opens its detail, where every part is listed
  partsLine t = if t.jobParts.summary == "" || t.done then HH.text "" else HH.div [ cls [ "row-sub", "parts-line" ], HE.onClick \_ -> ToggleTodo t.id, HP.title "Parts of this job: open it to see each part, its worker and its PR", testId ("ai.todos.parts." <> show t.id) ] [ HH.text ("Parts: " <> t.jobParts.summary) ]
  -- to-do #295: how many of its steps are ticked; a tap opens its detail, where the checkboxes are
  -- a closed held row keeps the chip whatever it says: its height must not change under the pointer
  stepsChip t = case stepsProgress t of
    Just n | not t.done || (isHeld t && (stepsAllDone t || not (elem t.id p.open))) -> [ HH.button [ cls [ "chip", "steps-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleTodo t.id, HP.title "Steps done: open it to check off the next", testId ("ai.todos.stepsdone." <> show t.id) ] [ HH.text (n <> " steps") ] ]
    _ -> []
  -- to-do #212: the row has pictures; a tap opens its detail, where they are
  picsChip t =
    if null t.images then []
    else
      let
        n = length t.images
        picsWords = show n <> (if n == 1 then " picture" else " pictures")
      in
        [ if elem t.id p.open then HH.span [ cls [ "chip", "pics-chip" ], testId ("ai.todos.pics." <> show t.id) ] [ HH.text picsWords ] else HH.button [ cls [ "chip", "pics-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleTodo t.id, HP.title "Show the pictures (opens the detail)", testId ("ai.todos.pics." <> show t.id) ] [ HH.text picsWords ] ] -- to-do #3877 (UI review): opened, the pictures are right under the words, and a tap closed the row
  workChipHtml t = case workChip p.now t of
    Just w -> [ HH.button [ cls [ "chip", "work", clsIf w.problem "problem" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("agent:" <> w.agent), HP.title "The agent on this row: it closes by itself when that work lands", testId ("ai.todos.work." <> show t.id) ] [ HH.text w.text ] ]
    Nothing -> []
  chip t i c =
    let
      label = if c.role == "" then HH.text "" else HH.span [ cls [ "dim" ] ] [ HH.text (c.role <> " ") ]
      words = HH.text c.label
      klass = [ "chip", clsIf c.problem "problem", clsIf (c.role == "unblocks") "unblocks" ]
      tid = "ai.todos.chip." <> show t.id <> "." <> show i
    in
      case c.target of
        Just target -> HH.button [ cls klass, HP.type_ HP.ButtonButton, testId tid, HE.onClick \_ -> Jump target ] [ label, words ]
        Nothing -> HH.span [ cls klass, testId tid ] [ label, words ]

-- | The From chips (All / Quick / Issues / Plans), under the tabs (story #248: the repo is the lane bar's Project menu).
sources :: forall w. Boolean -> Props -> HH.HTML w Action
sources filtersOpen p =
  HH.div [ cls [ "src-bar", "filters-body", clsIf filtersOpen "open" ], HP.id "todo-filters-body", testId "ai.todos.sources" ]
    ( [ HH.span [ cls [ "dim" ] ] [ HH.text "From" ] ]
        <> map chip srcs
        -- to-do #989: opened from one change's "comments to answer" chip: say so, and one tap shows every review again
        <> case p.src.change of
          Just ch ->
            [ HH.button [ cls [ "chip", "only-change" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReviewsAll, HP.title "Show the comments on every change again", testId "ai.todos.reviews.all" ] [ HH.text ("Only " <> ch <> " · Show all") ] ]
          Nothing -> []
    )
  where
  chip x = toggle [ "subtab", "src-chip", clsIf (srcId x == srcId p.src.from) "on" ] (srcId x == srcId p.src.from) ("ai.todos.from." <> srcId x) (TodoFrom x) (srcName x)
