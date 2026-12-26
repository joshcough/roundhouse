-- | The Agents panel (the web twin of AgentsPanel.swift / web/agents.js): Now (Needs a look, Working, Queued;
-- | empty groups hidden) and Finished with "Show older". Group, icon, colour and sentence come from the row's `show`;
-- | only the time tokens are filled here. Batch 2: a click (or Enter on the cursor's row) opens a row to its brief, the
-- | thread between the main session and the agent, its report (Markdown) and the pictures it made, as AgentsPanel.swift.
module Component.AgentsPanel
  ( Props
  , render
  , renderWith
  , renderWithFilters
  , Phone
  , renderPhone
  , headControls
  , filterMenu
  , nowLines
  , rowIds
  , finishedShown
  , watcherRows
  , kindChip
  , nowWatchers
  , replyToCard
  ) where

import Prelude

import Bridge.Types.Agent (Agent, AgentCounts, NowCounts, isFinished)
import Bridge.Types.AgentOutput (OutputItem, OutputView(..), outputFail)
import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo)
import Bridge.Types.Story (Story)
import Bridge.Types.Jira (JiraRow)
import Bridge.Types.Process (Processes)
import Bridge.Types.Watcher (Watcher)
import Component.ProcessesList as ProcessesList
import Bridge.Types.Installs (Installs)
import Component.Installs as InstallsView
import Component.SettingsTab as SettingsTab
import Component.WatchersHelpers (groupAlert, groupFolded, groupLine, watcherBit, watcherGroups, watcherStatus, watchersShown)
import Component.AgentsHelpers (Pill, kinds, pillKinds, sideKinds)
import Component.SideLine as SideLine
import Component.DiffHelpers (agentDiffTarget, chipAria, chipLabel)
import Component.Markdown as Markdown
import Component.Refs (RefCtx, refChips, refsHtml)
import Data.Map (Map)
import Data.Map as M
import Halogen.HTML.Events as HE
import CSS.Class (cls, clsIf)
import Component.PlanHelpers (StoryTag)
import Component.PlanPanel (storyChip)
import Component.Action (Action(..))
import Component.RowActions (agentBar)
import Component.ChatHelpers (Reply, cardReply, ticketReply)
import Component.RowActions as RowActions
import Component.VoiceReply (voiceRow)
import Component.WorkRows (Line(..), NowWork, Work, agentCount, agentOpen, doing, helperCount, isExpanded, isOpenKey, lineAlert, nowWork, rowsIn, progress, runFor, leadIds, spoken, spokenWork, stateWord, workAge, workAlert, workIds, workKey, workLead, workProgress, workWho)
import Component.JobPartsView (jobPartsLine, jobPartsList)
import Component.AgentsHelpers (Card, Cause, Entry, Ticket, isHelper, partCards, cardCount, cardEntries, cardExtra, cardCause, commitLine, chevText, kindOf, ticketCards, finishedCards, finishedFolds, finishedIds, ticketFolded, ticketName, ticketIn, jiraKnown, ticketLink, ticketTitle, olderShown, StartedBy(..), WorkView, endedText, justFinished, sentenceParts, searchHint, stepParts, finishedMatch, finishedRows, foldTitle, groups, hiddenRows, hideable, isHidden, isJob, jobAbout, jobFailLine, jobStatus, jobsFold, jobsFolded, kept, stepMarkNow, currentStep, sentBackLine, times, finishedLine, kindName, kindPill, filtersSummary, line, links, nowRows, startedBy, tree, visibleRows, workerTag, resumable, stoppable, wrongable)
import Component.Icons (foldChev, kindIcon)
import Component.View (button, domId, empty, pictures, testId)
import Control.Alt ((<|>))
import Data.Foldable (sum)
import Data.Array (catMaybes, concatMap, elem, filter, length, mapWithIndex, null)
import Data.Int (floor, round, toNumber)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String as S
import Data.String (Pattern(..), contains, drop, joinWith, lastIndexOf, split, take, toLower, trim)
import Data.Array as A
import Data.Tuple (Tuple(..))
import Utils.Time (clock)
import Halogen.HTML as HH
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

-- | What a Work card's own Reply is about: its to-do, its story or its Jira ticket (to-do #2148), with the row its header
-- | names (Stuck, Waiting, ...) as extra context. Never one of its agents: each has its own Reply.
replyToCard :: Ticket -> Maybe String -> Maybe Cause -> Reply
replyToCard t title cause = case t.kind of
  "story" -> ticketReply "story" t.ref (fromMaybe "" title) row why detail
  "jira" -> ticketReply "ticket" t.ref (fromMaybe "" title) row why detail
  _ -> cardReply t.num row why detail
  where
  row = maybe "" _.row.id cause
  why = maybe "" _.why cause
  detail = maybe "" _.detail cause

type Props =
  { refs :: RefCtx -- #58 / !69 in its text as links (Component.Refs)
  , agents :: Array Agent -- the Work lane's rows (system rows already gone); `work` says which of them are drawn
  , work :: WorkView
  , tab :: String
  , finished :: Maybe Int
  , scope :: Maybe String -- story #248: the chosen project in words ("in app"), for an empty list; Nothing under All
  , counts :: Maybe AgentCounts -- the bridge's counts (agentsCounts): the headline and the pills; Nothing from an older bridge
  , olderMore :: Boolean
  , now :: Number
  , dismissed :: Array String -- to-do #1039: Just finished rows he dismissed (the bridge keeps them a day)
  , tz :: Number
  , filter :: String
  , search :: String -- to-do #343: Finished's search box
  , cursor :: Maybe String
  , flash :: Maybe String
  , loaded :: Boolean
  , open :: Array String -- WorkRows.isOpenKey: opened rows and groups, and "*" for the expanded view (to-do #3293, msg #3089)
  , images :: Map String String
  , changes :: Array Change
  , todos :: Array Todo
  , wrongAsk :: Maybe String
  , stopAsk :: Maybe String
  , wrongSending :: Array String
  , resumeSending :: Array String -- to-do #925: paused rows whose Resume is on its way
  , wrongNote :: Maybe { id :: String, text :: String }
  , stories :: Map String StoryTag -- story #149: "agent:<id>" → the story it is on (its tag opens it on the Plan)
  , storyList :: Array Story -- story #282: the stories' titles, for the Work column's ticket cards
  , jira :: { host :: Maybe String, rows :: Array JiraRow } -- story #359: the Jira poll's host and tickets, for Jira cards' links and titles
  , ask :: RowActions.AskState -- story #170: ❓ on a Work row (sent rows read "❓ Sent")
  , askNote :: Maybe { id :: String, text :: String } -- a ❓ that did not go, on its row
  , outputs :: Map String OutputView -- story #306: rows whose Show output was tapped; no key: nothing read
  , diffDrafts :: Map String Int -- story #322: per agent id, its Changes comments not sent yet (the chip says how many)
  , changeOne :: String -- to-do #2017: the word for a change, as the tab says it (PR on GitHub, MR on GitLab)
  }

-- | The Watchers group (to-do #480; msg #681: a pill like Agents / Jobs / Services, board.workKindsOff "watcher"): one
-- | row a job that runs on a schedule, in the Work rows' style: its dot in its tone (ok, late, failing, running, new), a
-- | Watcher tag, its label, its last run and next due. A watcher that is off is left out (Settings > Watchers lists it).
-- | A tap opens its card (to-do #710, Component.WatcherCard): what it watches, what it did, what it will do.
-- | Story #298: under the Watchers heading, one heading per group the bridge names (its count and soonest next due), a
-- | tap folds it (`folds`: the device's folded group ids); a folded group with a failing or late watcher keeps a dot and
-- | the words ("1 failing"). While the search box has words (`searching`) every group is open, so a match is never
-- | folded away. An older bridge names no groups: its watchers are listed under Watchers alone, as before.
-- | To-do #3380: the whole group is one side line ("Watchers 9"), shut until he opens it (watchersKey, beside the folds).
watcherRows :: forall w. Number -> Array String -> Boolean -> Array Watcher -> Array (HH.HTML w Action)
watcherRows now folds searching ws0 =
  if null ws then []
  else
    [ HH.div [ cls [ "bg-jobs", clsIf open "open" ], testId "ai.agents.group.watchers", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Watchers" ]
        ( [ SideLine.line { id: "ai.agents.watchers", name: "Watchers", n: Just (length ws), parts: maybe [] (\a -> [ { text: a.text, tone: if a.tone == "error" then "red" else "orange" } ]) (groupAlert ws), hint: "checks that run by themselves", open, searching, act: FoldWatcherGroup watchersKey } ]
            <> (if open then concatMap groupRows (watcherGroups ws) else [])
        )
    ]
  where
  open = searching || elem watchersKey folds
  ws = watchersShown ws0
  groupRows g
    | g.id == "" = map row g.watchers
    | otherwise =
        let
          shut = not searching && groupFolded folds g.id
        in
          [ groupHead g shut ] <> (if shut then [] else map row g.watchers)
  groupHead g shut =
    let
      gid = "ai.agents.watchergroup." <> g.id
      alert = if shut then groupAlert g.watchers else Nothing
    in
      HH.div [ cls [ "watcher-group", clsIf shut "shut" ], testId gid ]
        [ HH.button
            [ cls [ "watcher-group-toggle" ]
            , HP.type_ HP.ButtonButton
            , HE.onClick \_ -> FoldWatcherGroup g.id
            , HP.attr (HH.AttrName "aria-expanded") (if shut then "false" else "true")
            , HP.disabled searching
            , HP.title (if searching then "Every group is open while you search" else if shut then "Show these watchers" else "Hide these watchers")
            , testId (gid <> ".toggle")
            ]
            ( (if searching then [] else [ chevron shut ])
                <>
                  [ HH.span [ cls [ "watcher-group-name" ] ] [ HH.text g.label ]
                  , HH.span [ cls [ "watcher-group-line" ], testId (gid <> ".line") ] [ HH.text (groupLine now g.watchers <> (if searching then " · open while searching" else "")) ]
                  ]
                <> maybe []
                  ( \a ->
                      [ HH.span [ cls [ "watcher-group-alert", "tone-" <> a.tone ], testId (gid <> ".alert." <> a.tone) ]
                          [ HH.span [ cls [ "watcher-dot", "watchers-fold-" <> a.tone ], HP.attr (HH.AttrName "aria-hidden") "true" ] []
                          , HH.text a.text
                          ]
                      ]
                  )
                  alert
            )
        ]
  -- a stroke chevron (the style guide: inline stroke icons on the web): right when folded, down when open
  chevron shut =
    SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, SA.classes [ HH.ClassName "watcher-group-chev" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
      [ SE.path [ HP.attr (HH.AttrName "d") (if shut then "M6 3.5 L10.5 8 L6 12.5" else "M3.5 6 L8 10.5 L12.5 6"), SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.8, HP.attr (HH.AttrName "stroke-linejoin") "round", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]
  row w =
    let
      b = watcherBit now w
    in
      HH.div [ cls [ "row", "agent", "job", "watcher-row", "watcher-" <> b.tone ], HP.title b.title, testId ("ai.agents.watcher." <> w.id) ]
        [ HH.div [ cls [ "row-head" ] ]
            [ HH.button [ cls [ "row-btn" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherOpen w.id, HP.attr (HH.AttrName "aria-haspopup") "dialog", testId ("ai.agents.watcher.open." <> w.id) ]
                [ HH.span [ cls [ "icon" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.span [ cls [ "watcher-dot" ] ] [] ]
                , HH.span [ cls [ "src-tag", "worker-watcher" ] ] [ HH.span [ cls [ "src-kind" ] ] [ HH.text "Watcher" ] ]
                , HH.span [ cls [ "title" ] ] [ HH.text w.label ]
                , HH.span [ cls [ "jobstatus" ], testId ("ai.agents.watcherstatus." <> w.id) ] [ HH.text (watcherStatus now w) ]
                ]
            ]
        ]

watchersKey :: String
watchersKey = "watchers-open"

-- | The watchers the Now tab lists: none while the Watchers pill is off; the search box filters them by label too.
nowWatchers :: WorkView -> String -> Array Watcher -> Array Watcher
nowWatchers work q ws = if elem "watcher" work.kindsOff then [] else filter (\w -> q == "" || contains (Pattern (toLower q)) (toLower w.label)) ws

-- | To-do #2463: one row of the Work bar's Filter menu: Agents / Jobs / Services / Watchers, a checkbox each (never all
-- | off), a filter and not a stat. What it prints is AgentsHelpers.kindPill: a number only where it says something, a
-- | health dot on Services and Watchers (with words when one is wrong).
kindChip :: forall w. Maybe NowCounts -> Array Watcher -> WorkView -> Array Agent -> String -> HH.HTML w Action
kindChip counts ws work tabRows k = kindRow (kindPill counts ws work tabRows k) work k

-- | What the menu says beside Processes and New versions: what is left over (red, also while they are hidden), else how
-- | many there are.
sidePill :: Phone -> Number -> String -> Pill
sidePill ph now k
  | k == "process" =
      let
        n = maybe 0 (ProcessesList.leftOver now) ph.procs
        m = maybe 0 (\ps -> (ProcessesList.summary now [] ps).n) ph.procs
      in
        if n > 0 then { name: kindName k, n: Just (show n <> " left over"), dot: Just "error", fact: show n <> " left over from finished work" }
        else { name: kindName k, n: if m == 0 then Nothing else Just (show m), dot: Nothing, fact: "Tests, builds and scripts on the Mac" }
  | otherwise =
      let
        n = maybe 0 (\i -> length i.list.ready) ph.installs
      in
        { name: kindName k, n: if n == 0 then Nothing else Just (show n <> " ready"), dot: Nothing, fact: "New versions of your apps" }

kindRow :: forall w. Pill -> WorkView -> String -> HH.HTML w Action
kindRow pill work k =
  let
    on = not (elem k work.kindsOff)
    -- UI review: the last kind shown cannot be turned off (it used to tick all four back on with no word why)
    last = on && elem k pillKinds && length (filter (\x -> not (elem x work.kindsOff)) pillKinds) == 1
    -- UI review: the green dot says its fact in words too (a colour never carries meaning alone)
    okWords = if pill.n == Nothing && pill.dot == Just "ok" then [ HH.span [ cls [ "kind-ok" ] ] [ HH.text (if k == "service" then "all up" else "on time") ] ] else []
    dotId = if k == "watcher" then "watchers" else k <> "s"
    dot = maybe [] (\t -> [ HH.span [ cls [ "watcher-dot", "watchers-fold-" <> t ], testId ("ai.agents." <> dotId <> ".dot." <> t), HP.title pill.fact ] [] ]) pill.dot
  in
    HH.button
      ( [ cls [ "kind-row", clsIf on "on", clsIf last "last" ]
        , HP.type_ HP.ButtonButton
        , testId ("ai.agents.kind." <> k)
        , HP.attr (HH.AttrName "role") "checkbox"
        , HP.attr (HH.AttrName "aria-checked") (if on then "true" else "false")
        , HP.title (if last then "One kind always stays shown" else (if on then "Hide " else "Show ") <> toLower (kindName k) <> (if pill.fact == "" then "" else " · " <> pill.fact))
        ]
          <> (if last then [ HP.attr (HH.AttrName "aria-disabled") "true" ] else [ HE.onClick \_ -> WorkKind k ])
      )
      -- on or off is said by a tick in a box, not by a colour alone (style guide: a state colour never carries meaning alone)
      ( [ HH.span [ cls [ "kind-box" ], HP.attr (HH.AttrName "aria-hidden") "true" ] (if on then [ HH.span [ cls [ "kind-mark" ], testId ("ai.agents.kind." <> k <> ".mark") ] [ HH.text "✓" ] ] else [])
        , HH.span [ cls [ "kind-name" ] ] [ HH.text pill.name ]
        , HH.span [ cls [ "kind-fact" ] ] (maybe [] (\n -> [ HH.span [ cls [ "n", maybe "" (\t -> "n-" <> t) pill.dot ], testId ("ai.agents.kind." <> k <> ".n") ] [ HH.text n ] ]) pill.n <> okWords <> dot)
        ]
      )

shown :: Props -> Array Agent -> Array Agent
shown p = filter (\a -> p.filter == "" || contains (Pattern (toLower p.filter)) (toLower (a.label <> " " <> a.id)))

-- | Finished's rows: the kind chips, hide rules and panel filter, then the search box (to-do #343).
finishedShown :: Props -> Array Agent
finishedShown p = filter (\a -> finishedMatch p.changes p.search a || onCard a) (shown p (finishedRows (vis p)))
  where
  -- msg #1824 (UI review): the card a row sits in is searched too: "To-do #41" and the to-do's or story's title
  q = toLower (trim p.search)
  onCard a = q /= "" && maybe false (\t -> contains (Pattern q) (toLower (ticketName t <> "\n" <> fromMaybe "" (ticketTitle p.todos p.storyList p.jira.rows t)))) (ticketsOf p a)

-- | The rows the kind chips and hide rules leave.
vis :: Props -> Array Agent
vis p = visibleRows p.work p.agents

-- | Story #359: the ticket of each row, a title's leading Jira key read only when this bridge knows a Jira host.
ticketsOf :: Props -> Agent -> Maybe Ticket
ticketsOf p = ticketIn (jiraKnown p.jira.host p.todos) p.agents p.todos

-- | The rows in screen order (the cursor walks them).
rowIds :: Props -> Array String
rowIds p = map (\id -> "agent:" <> id) (if p.tab == "finished" then finishedIds (searchOpen p).work (ticketsOf p) (finishedShown p) else []) <> (if p.tab == "finished" then [] else workIds p.open (nowLines p))

-- | Now's lines and its background jobs (WorkRows.nowWork), as drawn: the rows the filter and the hide rules leave.
nowLines :: Props -> NowWork
nowLines p = nowWork p.now (ticketsOf p) (shown p (nowRows (vis p))) (failedNow p) (partCards p.todos)

-- | The agents that finished in the last 10 minutes and were not dismissed; `failedNow`: the ones that failed.
endedNow :: Props -> Array Agent
endedNow p = justFinished p.now p.dismissed (shown p (finishedRows (vis p)))

failedNow :: Props -> Array Agent
failedNow p = filter (\a -> a.show.kind == "failed") (endedNow p)

-- | The panel; the watchers (to-do #480: the jobs that run on a schedule, GET /v1/watchers) come apart from Props.
render :: forall w. Array Watcher -> Props -> HH.HTML w Action
render = renderWith []

-- | The panel with the device's folded watcher groups (story #298, board.watcherGroupFolds).
renderWith :: forall w. Array String -> Array Watcher -> Props -> HH.HTML w Action
renderWith = renderWithFilters false

-- | Msg #1893: the same, with the phone's Filters row open or folded (board.workFiltersOpen, the device's). Only a narrow
-- | screen folds it (CSS, under 600 px); a wide one always draws the pills.
renderWithFilters :: forall w. Boolean -> Array String -> Array Watcher -> Props -> HH.HTML w Action
renderWithFilters fo = renderPhone { on: false, filtersOpen: fo, bgOpen: false, menu: Nothing, procs: Nothing, installs: Nothing }

-- | To-do #2269 ("buttons taking up so much space ... layout of the imessage app is what im hoping for"): how the Work
-- | tab draws on a phone (`on`: the window 600 px or narrower; an iPad and a desktop keep the wide layout). On a phone
-- | the cards on to-dos and stories come first and the rows on none fold into one "Background jobs" line (`bgOpen`,
-- | board.workBgOpen, the device's); a card's and a row's buttons sit behind one ⋯ each (`menu`: the open one, "ticket:<key>"
-- | or "agent:<id>"), so the title gets the width. A row that needs him, or one he opened, keeps its buttons in view.
-- | `procs`: the Processes list (story #569, GET /v1/processes; Nothing: an older bridge), apart from Props as the watchers are.
type Phone = { on :: Boolean, filtersOpen :: Boolean, bgOpen :: Boolean, menu :: Maybe String, procs :: Maybe Processes, installs :: Maybe { list :: Installs, error :: Maybe String } }

renderPhone :: forall w. Phone -> Array String -> Array Watcher -> Props -> HH.HTML w Action
renderPhone ph folds ws p0 = renderOpen ph folds ws (searchOpen p0)

-- | msg #1824 (UI review): while Finished's search box has words every card is open, so a match is never folded away
-- | (as the watcher groups do). Msg #1840: otherwise every Finished card is folded but the ones he opened this session.
searchOpen :: Props -> Props
searchOpen p
  | p.tab /= "finished" = p
  | trim p.search /= "" = p { work = p.work { ticketFolds = [] } }
  | otherwise = p { work = finishedFolds p.work }

-- | To-do #3324 ("we have a whole row underneath that has Now and Finished and Expand all and Filter. Maybe we can put
-- | those in the row above as well"): the Work lane's own controls, drawn in its title row beside ⋯ and × as Chat's
-- | All | Starred are: "Now 5" | "Done" as one segmented control, then two signs, expand or collapse and the filter, each
-- | with its words for a screen reader and on hover.
headControls :: forall w. Phone -> Array Watcher -> Props -> Array (HH.HTML w Action)
headControls ph ws p0 =
  [ HH.span [ cls [ "work-seg" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Running now or done", testId "ai.agents.bar" ]
      [ nowTab
      , HH.button [ cls [ "subtab", "seg-finished", clsIf (p.tab == "finished") "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AgentsTab "finished", testId "ai.agents.tab.finished", HP.title "The agents and jobs that finished", HP.attr (HH.AttrName "aria-pressed") (if p.tab == "finished" then "true" else "false") ] [ HH.text "Done" ]
      ]
  ]
    <> [ expandButton ]
    <> [ filterButton ]
  where
  p = searchOpen p0
  nowCounts = p.counts >>= _.now
  -- "Now 5": the agents one sees, and nothing else (their helpers and the background jobs have words of their own).
  -- That something waits for him is a dot here, in words for a screen reader and on hover; the lines say which.
  nowTab =
    let
      n = agentCount (nowLines p).work
      need = maybe 0 _.needsYou nowCounts
      needs = if need == 0 then "" else show need <> (if need == 1 then " needs you" else " need you")
      says = joinWith ", " (filter (_ /= "") [ "Now", if n == 0 then "no agent running" else show n <> (if n == 1 then " agent" else " agents"), needs ])
    in
      HH.button [ cls [ "subtab", "now-tab", clsIf (p.tab /= "finished") "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AgentsTab "now", testId "ai.agents.tab.running", HP.title says, HP.attr (HH.AttrName "aria-label") says, HP.attr (HH.AttrName "aria-pressed") (if p.tab /= "finished" then "true" else "false") ]
        ([ HH.text (if n == 0 then "Now" else "Now " <> show n) ] <> (if need == 0 then [] else [ HH.span [ cls [ "needs-dot" ], testId "ai.agents.now.needsYou" ] [] ]))
  -- Msg #3089: every running row opened, or all of them slim lines again; its sign (cards, or lines) and its name say what a tap will do
  expandButton =
    let
      off = p.tab == "finished" -- Done has nothing to expand; the button stays, so the row does not move under him
      all = isExpanded p.open && not off
      name = if all then "Collapse all" else "Expand all"
    in
      HH.button
        [ cls [ "chip", "work-expand" ]
        , HP.type_ HP.ButtonButton
        , HE.onClick \_ -> ExpandWork
        , HP.disabled off
        , HP.attr (HH.AttrName "aria-label") name
        , HP.title (if all then "Collapse all: show every story as one line" else "Expand all: open every story")
        , testId "ai.agents.expand"
        ]
        [ SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, SA.classes [ HH.ClassName "expand-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
            [ SE.path [ HP.attr (HH.AttrName "d") (if all then "M2.5 4 H13.5 M2.5 8 H13.5 M2.5 12 H13.5" else "M2.5 2 H13.5 V7 H2.5 Z M2.5 9.5 H13.5 V14.5 H2.5 Z"), SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6, HP.attr (HH.AttrName "stroke-linejoin") "round", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]
        ]
  hiddenKinds = length p.work.kindsOff
  filtersOpen = ph.filtersOpen
  tabRows = tabRowsOf p
  filterButton =
    let
      -- what is left over is said in the Processes line; while he hides that, here
      hiddenProcs = if elem "process" p.work.kindsOff then [ (sidePill ph p.now "process") { name = "process" } ] else []
      alarm = case filter (\x -> maybe false (_ /= "ok") x.dot) (map (\k -> (kindPill nowCounts ws p.work tabRows k) { name = k }) [ "service", "watcher" ] <> hiddenProcs) of
        [] -> Nothing
        xs -> (\x -> { tone: fromMaybe "" x.dot, text: kindWords x.name (fromMaybe "" x.n) }) <$> A.head xs
    in
      HH.button
        [ cls [ "chip", "work-filter", clsIf filtersOpen "open", clsIf (hiddenKinds > 0) "narrowed" ]
        , HP.type_ HP.ButtonButton
        , HE.onClick \_ -> WorkFilters
        , testId "ai.agents.filters.toggle"
        , HP.id "work-filter-btn"
        , HP.attr (HH.AttrName "aria-haspopup") "true"
        , HP.attr (HH.AttrName "aria-label") ("Filter" <> (if hiddenKinds > 0 then ", " <> show hiddenKinds <> " hidden" else "") <> maybe "" (\x -> ", " <> x.text) alarm)
        , HP.attr (HH.AttrName "aria-expanded") (if filtersOpen then "true" else "false")
        , HP.title ("Filter: " <> filtersSummary (p.tab == "finished") p.work.kindsOff <> maybe "" (\x -> " · " <> x.text) alarm)
        ]
        ( [ funnel ]
            <> (if hiddenKinds > 0 then [ HH.span [ cls [ "filters-hidden" ], testId "ai.agents.filters.hidden", HP.title (show hiddenKinds <> (if hiddenKinds == 1 then " kind hidden" else " kinds hidden")) ] [ HH.text (show hiddenKinds) ] ] else [])
            <> maybe []
              ( \a ->
                  [ HH.span [ cls [ "watcher-dot", "watchers-fold-" <> a.tone ], testId ("ai.agents.filters.dot." <> a.tone) ] []
                  ]
              )
              alarm
        )
  -- a stroke funnel (the style guide: inline stroke icons on the web)
  funnel =
    SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, SA.classes [ HH.ClassName "filters-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
      [ SE.path [ HP.attr (HH.AttrName "d") "M2.5 3.5 H13.5 L9.2 8.6 V12.4 L6.8 13.5 V8.6 Z", SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6, HP.attr (HH.AttrName "stroke-linejoin") "round" ] ]
  -- "1 failing" → "1 watcher failing", "2 down" → "2 services down": the button says what it counts
  kindWords k n = case split (Pattern " ") n of
    [ c, w, o ] | k == "process" -> c <> (if c == "1" then " process " else " processes ") <> w <> " " <> o
    [ c, w ] -> c <> " " <> (if k == "service" then "service" else "watcher") <> (if c == "1" then " " else "s ") <> w
    _ -> n

-- | The filter's menu, under that row while it is open, over a sheet that takes the press outside it.
filterMenu :: forall w. Phone -> Array Watcher -> Props -> Array (HH.HTML w Action)
filterMenu ph ws p
  | not ph.filtersOpen = []
  | otherwise =
      [ HH.div [ cls [ "work-filter-backdrop" ], HE.onClick \_ -> WorkFilters, testId "ai.agents.filters.backdrop" ] []
      , HH.div [ cls [ "work-filter-menu" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "What Work shows", testId "ai.agents.filters.body" ]
          ( [ HH.div [ cls [ "work-filter-head", "dim" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "Show in Now and Done" ] ]
              <> map chip kinds
              <> [ HH.div [ cls [ "work-filter-head", "dim" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "Lines at the end of Now" ] ]
              <> map (\k -> kindRow (sidePill ph p.now k) p.work k) sideKinds
              <> [ chip "watcher" ]
              <> (if length (filter (\k -> elem k pillKinds) p.work.kindsOff) == 3 then [ HH.div [ cls [ "work-filter-foot", "dim" ], testId "ai.agents.filters.last" ] [ HH.text "One kind always stays shown." ] ] else [])
          )
      ]
      where
      chip = kindChip (p.counts >>= _.now) ws p.work (tabRowsOf p)

tabRowsOf :: Props -> Array Agent
tabRowsOf p = if p.tab == "finished" then finishedRows p.agents else nowRows p.agents

renderOpen :: forall w. Phone -> Array String -> Array Watcher -> Props -> HH.HTML w Action
renderOpen ph folds ws p =
  HH.div [ cls [ "panel-body" ], testId "ai.agents.panel" ]
    [ if p.tab == "finished" then finished else now
    , hiddenLine
    ]
  where
  -- UI review: an empty list with kinds hidden says the filter may be why (Done lists no processes, versions or watchers)
  whyKinds = if p.tab == "finished" then filter (\k -> elem k kinds) p.work.kindsOff else p.work.kindsOff
  filterWhy = if null whyKinds then "" else " Filter hides " <> joinWith ", " (map (toLower <<< kindName) whyKinds) <> "."
  -- the server's Finished count (agentsCounts: the rows it lists as finished, older ones too, system jobs only when shown):
  -- less the loaded rows a chip or a rule takes away
  finishedCount = case p.finished of
    Just n -> max 0 (n - (length (finishedRows p.agents) - length (finishedRows (vis p))))
    Nothing -> length (finishedRows (vis p))
  tabRows = tabRowsOf p
  -- "3 hidden · Show": the rows "Hide rows like this" took away; Show draws them dimmed with Unhide, for now
  hiddenLine =
    let
      n = length (hiddenRows p.work tabRows)
    in
      if n == 0 then HH.text ""
      else
        HH.div [ cls [ "hidden-line", "dim" ], testId "ai.agents.hidden" ]
          [ HH.text (show n <> " hidden · ")
          , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> RevealHidden (not p.work.reveal), testId "ai.agents.hidden.toggle" ] [ HH.text (if p.work.reveal then "Hide again" else "Show") ]
          ]
  -- the watchers come after the Work rows, in the Now tab only (they never finish)
  wRows = watcherRows p.now folds (p.filter /= "") (nowWatchers p.work p.filter ws)
  now =
    let
      rows = shown p (nowRows (vis p))
    in
      if null rows && null wRows && null (endedNow p) && null works && null procRows && null installRows then empty "ai.agents.empty" (if p.loaded then "Nothing working" <> maybe "" (" " <> _) p.scope <> "." <> filterWhy else "Loading…")
      -- story #248: a project with no work says so above the watchers (they are every project's)
      else HH.div [ cls [ "rows" ] ] ((if null rows && null (endedNow p) && p.loaded then maybe [] (\w -> [ empty "ai.agents.empty" ("Nothing working " <> w <> ".") ]) p.scope else []) <> group (Tuple "failed" "") <> concatMap group groups <> endedGroup <> [ HH.div [ cls [ "side-lines" ] ] (procRows <> installRows <> backgroundJobs <> wRows) ])
  -- To-do #3380: the column is about the work; what is not a piece of work is one shut line a topic, always under it
  -- (Component.SideLine). Story #569: the processes on the Mac for these jobs.
  procRows = if elem "process" p.work.kindsOff then [] else maybe [] (ProcessesList.section procView) ph.procs
  procView = { now: p.now, told: concatMap (\w -> map (\(Line l) -> l.entry.fold.lead.id) w.agents) works, folds, open: p.open, filter: p.filter, stopAsk: p.stopAsk, sending: p.wrongSending, note: p.wrongNote, stories: p.storyList, todos: p.todos }
  -- what this work runs, in its opened line, whatever the filter says: he opened it to see
  procsIn place t todos ls = maybe [] (\ps -> ProcessesList.within procView ps { place, named: length ls > 1 } (ProcessesList.ofWork { ids: concatMap (\l -> concatMap (\a -> [ a.id ] <> maybe [] pure a.aka) (rowsIn l)) ls, story: t >>= \x -> if x.kind == "story" then Just x.ref else Nothing, todos })) ph.procs
  -- to-do #3300: the new versions that wait; not while the filter has words
  installRows = if p.filter /= "" || elem "install" p.work.kindsOff then [] else maybe [] (\i -> InstallsView.section { now: p.now, tz: p.tz, folds, error: i.error } i.list) ph.installs
  -- to-do #932: an agent that just left Now (stopped, done, failed) says where it went, with a way there
  ended = filter (\a -> a.show.kind /= "failed") (endedNow p)
  -- to-do #3293: one that just failed is news: its line is above the running ones, until he dismisses it (WorkRows.nowWork)
  endedGroup =
    if null ended then []
    else
      [ HH.h3 [ cls [ "group" ], testId "ai.agents.group.justFinished" ] [ HH.text "Just finished" ] ]
        <> map
          ( \a -> HH.div [ cls [ "row", "just-finished" ], testId ("ai.agents.justFinished." <> a.id) ]
              [ HH.span [ cls [ "jf-btns" ] ] -- to-do #1003: first and floated right, so the words run beside it (never a line of its own); to-do #1039: View and Dismiss, words, 44px tap areas
                  [ HH.button [ cls [ "jf-act" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> OpenInFinished a.id, testId ("ai.agents.justFinished.open." <> a.id), HP.title ("Open " <> a.label <> " under Done"), HP.attr (HH.AttrName "aria-label") ("View " <> a.label <> " under Done") ] [ HH.text "View" ]
                  , HH.button [ cls [ "jf-act" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DismissFinished a.id, testId ("ai.agents.justFinished.dismiss." <> a.id), HP.title ("Take " <> a.label <> " off Just finished on every device (it stays under Done)"), HP.attr (HH.AttrName "aria-label") ("Dismiss " <> a.label <> " from Just finished") ] [ HH.text "Dismiss" ]
                  ]
              , HH.span [ cls [ "jf-text" ] ]
                  [ kindIcon a.show.tone a.show.kind
                  , HH.text " "
                  , HH.span [ cls [ "title" ] ] [ HH.text a.label ]
                  , HH.text " "
                  , HH.span [ cls [ "dim", "nb" ] ] [ HH.text (endedText p.tz p.now a) ]
                  , maybe (HH.text "") (\t -> HH.span [ cls [ "ticket-tag", "nb" ], testId ("ai.agents.justFinished.ticket." <> a.id) ] [ HH.text (ticketName t) ]) (tk a) -- story #282: the ticket it was on
                  -- to-do #3380: what it left running, then left over, as the Processes line says too; a tap opens it there
                  , let
                      x = ProcessesList.stillOf p.now ph.procs a.id
                      n = x.still + x.left
                    in
                      if n == 0 then HH.text ""
                      else HH.button [ cls [ "jf-still", clsIf (x.left > 0) "left" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("process:job:" <> a.id), HP.title "Show it under Processes", testId ("ai.agents.justFinished.still." <> a.id) ]
                        [ HH.text ((if x.left > 0 then show x.left <> (if x.left == 1 then " process" else " processes") <> " left over" else show n <> (if n == 1 then " process" else " processes") <> " still running")), foldChev true ]
                  ]
              ]
          )
          (A.take 3 ended)
        <> (if length ended > 3 then [ HH.div [ cls [ "row", "just-finished", "jf-more" ], testId "ai.agents.justFinished.more" ] [ button [ "chip" ] "ai.agents.justFinished.all" (AgentsTab "finished") "Show Done", HH.span [ cls [ "jf-text", "dim" ] ] [ HH.text (show (length ended - 3) <> " more just finished") ] ] ] else [])
  nowL = nowLines p
  works = nowL.work
  soles = leadIds works
  group (Tuple g title) = case filter (\w -> w.group == g) works of
    [] -> []
    ws' -> (if title == "" then [] else [ HH.h3 [ cls [ "group" ], testId ("ai.agents.group." <> g) ] [ HH.text title ] ]) <> concatMap workEl ws'
  -- story #460: the card's to-dos in parts, each as its checklist (folded: its summary line)
  partsOn tid c shut = map (\td -> if shut then jobPartsLine tid td else jobPartsList tid td) (inParts c)
  inParts c = A.filter (\td -> not (null td.jobParts.parts)) (A.mapMaybe (\n -> A.find (\x -> x.id == n) p.todos) c.todos)
  tk = ticketsOf p

  -- To-do #3324: a line under Now is a story (or the to-do, or the Jira ticket): its title, how far all its agents are and
  -- for how long. A tap opens it: the agents on it, then what the whole story still needs, then its links. An agent on no
  -- story or to-do is a line of its own, and says so by its tag.
  workEl :: Work -> Array (HH.HTML w Action)
  workEl w = case w.ticket of
    Nothing -> concatMap (lineEl true) (w.agents <> w.ended)
    Just t ->
      let
        key = workKey w
        tid = "ai.agents.ticket." <> w.group <> "." <> t.key
        id = "ticket:" <> t.key
        isOpen = isOpenKey p.open key
        name = workName w t
        kind = case t.kind of
          "story" -> "Story"
          "jira" -> "Jira ticket"
          _ -> "To-do"
        waiting = sum (map (\(Line l) -> fromMaybe 0 (M.lookup l.entry.fold.lead.id p.diffDrafts)) w.agents)
        alert = workAlert p.now w <|> A.head (A.mapMaybe (\(Line l) -> ProcessesList.lineFor p.now ph.procs l.entry.fold.lead.id) w.agents) <|> unsent waiting
        lead = workLead p.now w
        far = case workProgress w of
          Just b -> stepsBar (tid <> ".steps-of") b
          Nothing -> [ HH.span [ cls [ "slim-steps", "word" ], testId (tid <> ".steps-of") ] [ HH.text (maybe "No agent now" stateWord lead) ] ]
      in
        [ HH.div [ cls [ "row", "slim", "work", clsIf isOpen "open", clsIf (p.cursor == Just id) "cur", clsIf (p.flash == Just id) "flash", maybe "" (\x -> "alert-" <> x.tone) alert ], HP.id (domId id), testId tid ]
            ( [ HH.button
                  [ cls [ "slim-btn" ]
                  , HP.type_ HP.ButtonButton
                  , HE.onClick \_ -> ToggleWork key
                  , HP.attr (HH.AttrName "aria-expanded") (if isOpen then "true" else "false")
                  , HP.attr (HH.AttrName "aria-label") (spokenWork p.now kind name w)
                  , HP.title (ticketName t <> ": " <> name)
                  , testId (tid <> ".toggle")
                  ]
                  [ kindIcon (maybe (maybe "grey" _.show.tone lead) _.tone alert) (maybe "waiting" _.show.kind lead)
                  , HH.span [ cls [ "slim-name" ], testId (tid <> ".title") ] [ HH.text name ]
                  , HH.span [ cls [ "slim-facts" ] ]
                      ( maybe [] (\x -> [ HH.span [ cls [ "slim-alert", "tone-" <> x.tone ], testId (tid <> ".alert") ] [ HH.text x.text ] ]) alert
                          <> (if workWho w == "" then [] else [ HH.span [ cls [ "slim-helpers" ], testId (tid <> ".who") ] [ HH.text (workWho w) ] ])
                          <> far
                          <> [ HH.span [ cls [ "slim-age" ], testId (tid <> ".age") ] [ HH.text (workAge p.now w) ] ]
                      )
                  , foldChev (not isOpen)
                  ]
              ] <> (if isOpen then [ openedWork tid kind w t ] else [])
            )
        ]
  -- a story the Plan does not hold is named by its to-do, else by the agent on it
  workName w t = fromMaybe (ticketName t) (titleOf w.card t <|> A.head (A.mapMaybe (\n -> _.title <$> A.find (\x -> x.id == n) p.todos) w.card.todos) <|> ((\(Line l) -> foldTitle l.entry.fold) <$> A.head (w.agents <> w.ended)))
  titleOf c t = ticketTitle p.todos p.storyList p.jira.rows (t { todos = c.todos })
  unsent n = if n == 0 then Nothing else (\t -> Just { text: t, spoken: t, tone: "grey" }) (show n <> (if n == 1 then " unsent comment" else " unsent comments"))
  stepsBar tid b =
    [ HH.span [ cls [ "slim-steps" ], testId tid ] [ HH.text (show b.done <> " of " <> show b.total) ]
    , HH.progress [ cls [ "pbar" ], HP.max (toNumber b.total), HP.value (toNumber b.done), HP.attr (HH.AttrName "aria-hidden") "true" ] []
    ]
  heading t = HH.h4 [ cls [ "slim-head" ] ] [ HH.text t ]
  openedWork tid kind w t =
    let
      n = length w.agents
      who = case n, length w.ended of
        0, 0 -> "no agent is on it now"
        0, 1 -> "its agent just failed"
        0, _ -> "its agents just failed"
        1, _ -> "1 agent is on it"
        _, _ -> show n <> " agents are on it"
      r = replyToCard t (titleOf w.card t) (cardCause p.tz p.now w.card)
      replyName = "Reply about this " <> (if t.kind == "jira" then "ticket" else toLower kind)
      criteria = if t.kind /= "story" then [] else maybe [] (filter (not <<< _.dropped) <<< _.criteria) (A.find (\x -> toLower x.ref == toLower t.ref) p.storyList)
      parts = partsOn tid w.card false
    in
      HH.div [ cls [ "slim-open" ], testId (tid <> ".opened") ]
        ( [ HH.div [ cls [ "slim-what", "dim" ], testId (tid <> ".what") ] [ HH.text ((if t.kind == "jira" then kind <> " " <> t.ref else kind <> " #" <> show t.num) <> " · " <> who <> maybe "" (\x -> " · " <> show x.done <> " of " <> show x.total <> (if n == 1 then " steps done" else " agent steps done")) (workProgress w)) ] ]
            <> kidLines (tid <> ".agents") ("Agents on this " <> toLower kind) (w.agents <> w.ended)
            <> (if null w.jobs then [] else [ heading "Background jobs" ] <> kidLines (tid <> ".jobs") "Background jobs" w.jobs)
            <> procsIn (workKey w) (Just t) (w.card.todos <> (if t.kind == "todo" then [ t.num ] else [])) (w.agents <> w.ended <> w.jobs)
            <>
              ( if null criteria then []
                else
                  [ heading ("The whole story: " <> show (length (filter _.done criteria)) <> " of " <> show (length criteria) <> " done")
                  , HH.ul [ cls [ "story-parts" ], testId (tid <> ".criteria") ]
                      (map (\c -> HH.li [ cls [ clsIf c.done "done" ] ] [ HH.span [ cls [ "mark" ], HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") (if c.done then "Done" else "Still to do") ] [ HH.text (if c.done then "✓" else "○") ], HH.span_ [ HH.text c.text ] ]) criteria)
                  ]
              )
            <> parts
            <> (\fs -> if null fs then [] else [ HH.div [ cls [ "links" ] ] fs ]) (ticketFacts tid t w.card)
            <>
              -- one agent has its own Reply right above; the story's is for several, or none
              ( if n + length w.ended == 1 then []
                else
                  [ HH.div [ cls [ "slim-acts" ] ]
                      [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyTo r, HP.title (replyName <> " as a whole"), HP.attr (HH.AttrName "aria-label") replyName, testId (tid <> ".reply") ] [ HH.text replyName ]
                      , voiceRow [ "chip" ] (tid <> ".reply") replyName r
                      ]
                  ]
              )
        )
  kidLines tid says ls = [ HH.div [ cls [ "slim-kids" ], testId tid, HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") says ] (concatMap (lineEl false) ls) ]
  fact k v = HH.div [ cls [ "fact" ] ] [ HH.span [ cls [ "k", "dim" ] ] [ HH.text k ], HH.span [ cls [ "v" ] ] v ]
  -- what the work is for: the story or ticket, and each to-do, a link to its row
  ticketFacts tid t c =
    let
      title = ticketTitle p.todos p.storyList p.jira.rows (t { todos = c.todos })
      named x = x <> maybe "" (" " <> _) title
      todoLink n = button [ "linkish", "chip" ] (tid <> ".todo." <> show n) (Jump ("todo:" <> show n)) ("#" <> show n <> maybe "" (\x -> " " <> x.title) (A.find (\x -> x.id == n) p.todos))
      own = case t.kind of
        "story" | title == Nothing -> [ fact "Story" [ HH.text t.ref ] ] -- a story the Plan has not loaded would open the bare list: no link
        "story" -> [ fact "Story" [ button [ "linkish", "chip" ] (tid <> ".open") (PlanOpen (Just t.ref)) (named ("#" <> show t.num)) ] ]
        "jira" ->
          [ fact "Jira"
              [ case ticketLink p.jira.host p.jira.rows p.todos (t { todos = c.todos }) of
                  Just u -> HH.a [ cls [ "openmr" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", testId (tid <> ".link") ] [ HH.text (named t.ref <> " ↗") ]
                  Nothing -> HH.text (named t.ref)
              ]
          ]
        _ -> []
    in
      own <> (if null c.todos then [] else [ fact (if length c.todos == 1 then "To-do" else "To-dos") (map todoLink c.todos) ])

  -- An agent, a helper or a background job as one line; a tap (or Return) opens it in place. `top`: it is a line of Now
  -- itself (an agent on no story or to-do, a background job).
  lineEl :: Boolean -> Line -> Array (HH.HTML w Action)
  lineEl top line'@(Line l) =
    let
      f = l.entry.fold
      a = f.lead
      id = "agent:" <> a.id
      isOpen = agentOpen p.open soles a.id
      hiddenNow = isHidden p.work.hidden a
      name = foldTitle f
      alert = lineAlert p.now line' <|> ProcessesList.lineFor p.now ph.procs a.id <|> unsent (fromMaybe 0 (M.lookup a.id p.diffDrafts)) -- comments he wrote and has not sent yet are said last (story #322)
      n = helperCount line'
      tag = workerTag a
      owner = if top && isJob a then jobOwner a else ""
      far = case progress a of
        Just b -> stepsBar ("ai.agents.steps-of." <> a.id) b
        Nothing | owner /= "" -> [ HH.span [ cls [ "slim-owner" ], testId ("ai.agents.owner." <> a.id) ] [ HH.text owner ] ]
        Nothing -> [ HH.span [ cls [ "slim-steps", "word" ], testId ("ai.agents.steps-of." <> a.id) ] [ HH.text (stateWord a) ] ]
    in
      [ HH.div [ cls [ "row", "agent", "slim", clsIf (isJob a) "job", clsIf hiddenNow "hidden-row", clsIf isOpen "open", clsIf (p.cursor == Just id) "cur", clsIf (p.flash == Just id) "flash", maybe "" (\x -> "alert-" <> x.tone) alert ], HP.id (domId id), testId ("ai.agents.row." <> a.id) ]
          ( [ HH.button
                [ cls [ "slim-btn" ]
                , HP.type_ HP.ButtonButton
                , HE.onClick \_ -> ToggleAgent a.id
                , HP.attr (HH.AttrName "aria-expanded") (if isOpen then "true" else "false")
                , HP.attr (HH.AttrName "aria-label") (spoken p.now p.agents (tag <> ": " <> name) line')
                , HP.title (joinWith "\n" (filter (_ /= "") [ name, (times p.tz p.now a).title ]))
                , testId ("ai.agents.open." <> a.id)
                ]
                [ kindIcon (maybe a.show.tone _.tone alert) a.show.kind
                , HH.span [ cls [ "slim-name" ], testId ("ai.agents.title." <> a.id) ] [ HH.span [ cls [ "slim-tag" ] ] [ HH.text tag ], HH.text name ]
                , HH.span [ cls [ "slim-facts" ] ]
                    ( maybe [] (\x -> [ HH.span [ cls [ "slim-alert", "tone-" <> x.tone ], testId ("ai.agents.alert." <> a.id) ] [ HH.text x.text ] ]) alert
                        <> (if n == 0 then [] else [ HH.span [ cls [ "slim-helpers" ], testId ("ai.agents.helpers." <> a.id) ] [ HH.text (show n <> (if n == 1 then " helper" else " helpers")) ] ])
                        <> far
                        <> [ HH.span [ cls [ "slim-age" ], testId ("ai.agents.age." <> a.id) ] [ HH.text (runFor p.now a) ] ]
                    )
                , foldChev (not isOpen)
                ]
            ]
              <> (if hiddenNow then [ unhide a ] else [])
              <> (if isOpen then [ opened top line' ] else stopNote a)
          )
      ]
  -- whose a background job is: the story or to-do it is for, else who started it
  jobOwner a = case tk a of
    Just t -> "for " <> fromMaybe (ticketName t) (ticketTitle p.todos p.storyList p.jira.rows t)
    Nothing -> case startedBy p.agents a of
      ByAgent x -> "started by " <> x.label
      ByGoneAgent -> "started by an agent that has ended"
      ByMain -> "started by Claude"
      BySession -> "started by another Claude"
      ByNobody -> "runs by itself"
  -- An opened agent: what it is doing in one sentence, its buttons, how it stands, its steps, its helpers and background
  -- jobs, its links and newest commit, and last the long texts behind one more tap.
  opened top (Line l) =
    let
      a = l.entry.fold.lead
      f = l.entry.fold
      moreKey = "more:" <> a.id
      more = elem moreKey p.open
      jobs = map (\k -> Line { entry: { fold: k, kids: [] }, helpers: [] }) l.entry.kids
      kids tid title ls = if null ls then [] else [ heading title ] <> kidLines (tid <> "." <> a.id) title ls
      says = if isJob a then "" else doing a
      hasMore = a.brief /= "" || not (null a.messages) || a.report /= Nothing || not (null a.images) || not (null (placeFacts a)) || a.output || wrongable a
      r = (agentBar a).reply
    in
      HH.div [ cls [ "slim-open" ], testId ("ai.agents.opened." <> a.id) ]
        ( (if says == "" then [] else [ HH.div [ cls [ "slim-doing" ], testId ("ai.agents.doing." <> a.id) ] [ HH.text says ] ])
            <> (if top && not (isJob a) then [ HH.div [ cls [ "slim-what", "dim" ] ] [ HH.text "This agent is on no story or to-do." ] ] else [])
            <> [ HH.div [ cls [ "slim-acts" ], testId ("ai.agents.buttons." <> a.id) ]
              ( stopChips a
                  <>
                    [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyTo r.reply, HP.title r.title, HP.attr (HH.AttrName "aria-label") r.aria, testId ("ai.agents.sideReply." <> a.id) ] [ HH.text "Reply" ]
                    , voiceRow [ "chip" ] ("ai.agents.sideReply." <> a.id) r.aria r.reply
                    ]
                  <> askChip a true
                  <> changesChip a false
                  <>
                    ( if not (isFinished a) then []
                      else
                        [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> OpenInFinished a.id, HP.title "Open it under Done", testId ("ai.agents.justFinished.open." <> a.id) ] [ HH.text "View in Done" ]
                        , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DismissFinished a.id, HP.title "Take it off this list on every device (it stays under Done)", testId ("ai.agents.justFinished.dismiss." <> a.id) ] [ HH.text "Dismiss" ]
                        ]
                    )
              )
          ]
            <> stopNotes a
            <> request a
            <> asks a true
            <> [ HH.div [ cls [ "status-line" ], testId ("ai.agents.status." <> a.id) ] [ HH.span [ cls [ "status-text" ] ] (withMeta a [] (\e -> [ sentence a e ] <> stepPart a) <> (if isJob a || a.model == "" then [] else [ sep, HH.span [ cls [ "mono", "dim", "nb" ], testId ("ai.agents.model." <> a.id) ] [ HH.text a.model ] ])) ] ]
            <> sentBack a
            <> (if null a.steps then [] else [ heading (if a.show.group == "finished" then "The agent's steps" else "This " <> toLower (workerTag a) <> "'s steps") ] <> stepList a)
            <> kids "ai.agents.kids" "Its helpers" l.helpers
            <> kids "ai.agents.jobs" "Its background jobs" jobs
            <> (if top && not (isJob a) then procsIn a.id Nothing [] [ Line l ] else [])
            <> commitEl a
            <> (\fs -> if null fs then [] else [ HH.div [ cls [ "links" ], testId ("ai.agents.for." <> a.id) ] fs ])
              ( (if isJob a then [] else changeFacts a)
                  <> (\cs -> if null cs then [] else [ fact "Named" cs ]) (refsParts a)
              )
            <> (if not (null f.same) then [ sameWait f ] else [])
            <>
              ( if isJob a then (if null a.tail then [] else [ outputLines a ]) <> [ details a ]
                else if not hasMore then []
                else
                  [ HH.button [ cls [ "slim-more" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleWork moreKey, HP.attr (HH.AttrName "aria-expanded") (if more then "true" else "false"), testId ("ai.agents.moreOf." <> a.id) ] [ foldChev (not more), HH.text "Brief, messages and more" ] ]
                    <> (if more then [ details a ] else [])
              )
            <> wrongNotes a
        )

  -- a Finished card (msg #1824): the to-do or story it was on, its agents under it and their jobs under them
  card :: Card -> Array (HH.HTML w Action)
  card c = case c.ticket of
    -- an agent on no ticket and the helpers it started, one group under it, where its newest row is
    Nothing ->
      if length c.entries < 2 then concatMap entry c.entries
      else [ HH.div [ cls [ "agent-group" ], testId ("ai.agents.ticket.finished." <> c.key), HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") (maybe "" (\x -> x.head.fold.lead.label <> " and its helpers") (A.uncons c.entries)) ] (helperRows c c.entries) ]
    Just t ->
      let
        tid = "ai.agents.ticket.finished." <> t.key
        shut = ticketFolded p.work t.key
      in
        [ HH.div [ cls [ "ticket", clsIf shut "shut", "ticket-finished" ], testId tid, HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") (ticketName t) ]
            ([ ticketHead tid t c shut ] <> partsOn tid c shut <> helperRows c (cardEntries p.work c))
        ]

  -- To-do #3324: what is not an agent (a build, an install, a wait) under one quiet heading at the end, with its own count,
  -- folded; what is wrong with one is said in that line (to-do #3380). While the panel's filter has words all are, so a match
  -- is never folded away (as the watcher groups).
  backgroundJobs =
    let
      ls = nowL.background
      -- "1 stuck, 2 failed": each trouble's word without its time
      troubles = map (\x -> { text: toLower (trim (S.takeWhile (\c -> not (elem c digits)) x.text)), tone: x.tone }) (filter (\x -> x.tone /= "grey") (A.mapMaybe (lineAlert p.now) ls))
      digits = map S.codePointFromChar [ '0', '1', '2', '3', '4', '5', '6', '7', '8', '9' ]
      wrong = map (\x -> let n = length (filter (_ == x) troubles) in x { text = show n <> " " <> (if n > 1 && x.text == "needs you" then "need you" else x.text) }) (A.nub troubles)
      searching = p.filter /= ""
      open = ph.bgOpen || searching
    in
      if null ls then []
      else
        [ HH.div [ cls [ "bg-jobs", clsIf open "open" ], testId "ai.agents.bg", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Background jobs" ]
            ([ SideLine.line { id: "ai.agents.bg", name: "Background jobs", n: Just (length ls), parts: wrong, hint: "not agents: builds, installs, waits", open, searching, act: WorkBgJobs } ] <> (if open then concatMap (lineEl true) ls else []))
        ]
  -- to-do #2269: a phone's ⋯ (three dots, an inline icon) that shows a card's or a row's buttons; 44 px under a finger
  moreBtn key what tid =
    let
      on = ph.menu == Just key
    in
      HH.button
        [ cls [ "more-btn", clsIf on "on" ]
        , HP.type_ HP.ButtonButton
        , HE.onClick \_ -> WorkMenu key
        , HP.attr (HH.AttrName "aria-expanded") (if on then "true" else "false")
        , HP.attr (HH.AttrName "aria-label") ((if on then "Hide the actions for " else "Actions for ") <> what)
        , HP.title (if on then "Hide these buttons" else "Reply, stop, open and more")
        , testId tid
        ]
        [ SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 18.0, SA.height 18.0, HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
            (map (\x -> SE.circle [ SA.cx x, SA.cy 8.0, SA.r 1.6, SA.fill (SA.Named "currentColor") ]) [ 3.0, 8.0, 13.0 ])
        ]
  -- a card's or a row's buttons on a phone: always on a wider screen; on a phone while its ⋯ is open
  menuShown key = not ph.on || ph.menu == Just key
  -- a card's rows, each helper indented under the agent that started it (also on no ticket: msg #1824)
  helperRows c = concatMap (\e -> if isHelper c e then [ HH.div [ cls [ "ticket-helper" ], testId ("ai.agents.helper." <> e.fold.lead.id) ] (entry e) ] else entry e)

  -- a folded Finished card whose newest agent failed says so
  lastFailed c = maybe false (\e -> e.fold.lead.show.kind == "failed") (A.head (filter (\e -> not (isHelper c e) && not (isJob e.fold.lead)) c.entries))

  ticketHead :: String -> Ticket -> Card -> Boolean -> HH.HTML w Action
  ticketHead tid t c shut =
    let
      name = ticketName t
      title = ticketTitle p.todos p.storyList p.jira.rows (t { todos = c.todos })
      -- story #359 (UI review): a Jira card's to-dos are links to them, each saying what it is
      todoLinks = if t.kind /= "jira" then [] else map (\n -> HH.button [ cls [ "ticket-todo" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("todo:" <> show n), HP.title ("Open to-do #" <> show n <> " in the To do list" <> maybe "" (\x -> ": " <> x.title) (A.find (\x -> x.id == n) p.todos)), testId (tid <> ".todo." <> show n) ] [ HH.text ("To-do #" <> show n) ]) c.todos
      meta = todoLinks <> catMaybes
        [ (\x -> HH.span [ cls [ "ticket-extra" ], testId (tid <> ".extra") ] [ HH.text x ]) <$> (if t.kind == "jira" then Nothing else cardExtra c)
        , (\x -> HH.span [ cls [ "ticket-count" ], testId (tid <> ".count") ] [ HH.text x ]) <$> cardCount c
        , if shut then Just (let bad = lastFailed c in HH.span [ cls [ "ticket-state", if bad then "tone-red" else "tone-grey" ], testId (tid <> ".state") ] [ HH.text (if bad then "Failed" else "Finished") ]) else Nothing -- folded: still says how it stands
        ]
      -- msg #1840: a Finished card opens for this session only
      foldAct = OpenFinished t.key
      foldWords = if shut then "Show the agents on " <> name else "Fold the agents on " <> name <> " into this line"
      metaHtml = if null meta then [] else [ HH.div [ cls [ "ticket-meta" ] ] [ HH.span [ cls [ "ticket-facts" ] ] meta ] ]
      chev = HH.span [ cls [ "chev" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if shut then "▸" else "▾") ]
    in
      case t.kind of
        -- story #359: a Jira card is headed by its key, a link to the ticket in Jira; a link inside the fold button
        -- would be invalid HTML, so the chevron is its own button and a tap on the title folds too (the mouse's way;
        -- the keyboard has the chevron)
        "jira" ->
          HH.div [ cls [ "ticket-head", "ticket-head-jira" ] ]
            ( [ HH.div [ cls [ "ticket-line" ] ]
                  ( [ HH.button
                        [ cls [ "ticket-chev" ]
                        , HP.type_ HP.ButtonButton
                        , HE.onClick \_ -> foldAct
                        , HP.attr (HH.AttrName "aria-expanded") (if shut then "false" else "true")
                        , HP.attr (HH.AttrName "aria-label") ("Agents on " <> name) -- aria-expanded says open or folded
                        , HP.title foldWords
                        , testId (tid <> ".toggle")
                        ]
                        [ chev ]
                    , HH.span [ cls [ "ticket-src" ], testId (tid <> ".src") ] [ HH.text "Jira" ] -- the UI review: the word says what the key is (a hover never shows on touch)
                    , case ticketLink p.jira.host p.jira.rows p.todos (t { todos = c.todos }) of
                        Just u -> HH.a [ cls [ "ticket-name", "ticket-link" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", HP.title ("Open " <> name <> " in Jira" <> maybe "" (\x -> ": " <> x) title), HP.attr (HH.AttrName "aria-label") ("Open " <> name <> " in Jira"), testId (tid <> ".link") ] [ HH.text (name <> " ↗") ]
                        Nothing -> HH.span [ cls [ "ticket-name" ], testId (tid <> ".name") ] [ HH.text name ]
                    ]
                      <> map (\x -> HH.span [ cls [ "ticket-title", "ticket-title-tap" ], HE.onClick \_ -> foldAct, HP.title (maybe "" identity title <> "\n" <> foldWords), testId (tid <> ".title") ] [ HH.text x ]) (maybe [] pure title)
                  )
              ]
                <> metaHtml
            )
        -- to-do #2307: "#41" is the link that opens the to-do (or story); no Open button. A link inside the fold button
        -- would be invalid HTML, so (as on a Jira card) the chevron is its own button and a tap on the title folds too
        _ ->
          let
            opener = if t.kind == "story" then PlanOpen (Just t.ref) else Jump ("todo:" <> show t.num)
            openWord = if t.kind == "story" then "Open story" else "Open to-do"
            short = "#" <> show t.num
            nameEl =
              if t.kind == "story" && title == Nothing then HH.span [ cls [ "ticket-name" ], testId (tid <> ".name") ] [ HH.text short ] -- a story the Plan has not loaded would open the bare list: no link
              else HH.button [ cls [ "ticket-name", "ticket-link" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> opener, HP.title (openWord <> " " <> t.ref <> (if t.kind == "story" then " on the Plan" else " in the To do list")), HP.attr (HH.AttrName "aria-label") (openWord <> " " <> short), testId (tid <> ".open") ] [ HH.text short ]
          in
            HH.div [ cls [ "ticket-head" ] ]
              ( [ HH.div [ cls [ "ticket-line" ] ]
                    ( [ HH.button
                          [ cls [ "ticket-chev" ]
                          , HP.type_ HP.ButtonButton
                          , HE.onClick \_ -> foldAct
                          , HP.attr (HH.AttrName "aria-expanded") (if shut then "false" else "true")
                          , HP.attr (HH.AttrName "aria-label") ("Agents on " <> name)
                          , HP.title foldWords
                          , testId (tid <> ".toggle")
                          ]
                          [ chev ]
                      , nameEl
                      ]
                        <> map (\x -> HH.span [ cls [ "ticket-title", "ticket-title-tap" ], HE.onClick \_ -> foldAct, HP.title (name <> ": " <> x <> "\n" <> foldWords), HP.attr (HH.AttrName "aria-label") x, testId (tid <> ".title") ] [ HH.text x ]) (maybe [] pure title)
                    )
                ]
                  <> metaHtml
              )

  -- msg #806: an agent's Job rows fold into one line under it (its chevron; from 2 jobs up unless he chose otherwise);
  -- a failed or stuck job is never folded away
  entry :: Entry -> Array (HH.HTML w Action)
  entry e
    | null e.kids = [ rowF false e.fold ]
    | otherwise =
        let
          n = length e.kids
          shut = jobsFolded p.work e.fold.lead.id n
          jf = jobsFold e.kids
          lead = rowFJ (Just { shut, n }) false e.fold
        in
          if shut then [ lead ] <> (if null jf.quiet then [] else [ foldedLine e.fold.lead.id n jf.line ]) <> map (rowF true) jf.loud
          else [ lead ] <> map (rowF true) e.kids
  foldedLine id n t =
    HH.button
      [ cls [ "row", "agent", "job", "child", "jobs-folded" ]
      , HP.type_ HP.ButtonButton
      , HE.onClick \_ -> FoldJobs id n
      , HP.attr (HH.AttrName "aria-expanded") "false"
      , HP.title "Show these jobs"
      , testId ("ai.agents.jobsFolded." <> id)
      ]
      [ HH.span [ cls [ "chev", "dim" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "▸" ]
      , HH.span [ cls [ "title" ] ] [ HH.text t ]
      ]
  finished =
    let
      rows = finishedShown p
      searching = trim p.search /= ""
    in
      HH.div [ cls [ "rows" ] ]
        ( maybe [] (\t -> [ HH.div [ cls [ "finished-line", "dim" ], testId "ai.agents.finished.line" ] [ HH.text t ] ]) (if (p.counts >>= _.now) == Nothing then Nothing else finishedLine p.counts (Just finishedCount))
            <>
              [ HH.input
                  [ cls [ "finished-search" ]
                  , HP.type_ HP.InputSearch
                  , HP.value p.search
                  , HP.placeholder searchHint.placeholder
                  , HP.title searchHint.title
                  , HP.attr (HH.AttrName "aria-label") (searchHint.placeholder <> ". " <> searchHint.title)
                  , HE.onValueInput FinishedSearch
                  , testId "ai.agents.search"
                  ]
              ]
            <> (if null rows then [ empty "ai.agents.empty" (if searching then "Nothing loaded matches \"" <> trim p.search <> "\"." else if filterWhy /= "" then trim filterWhy else maybe "Nothing finished yet." (\w -> "Nothing finished " <> w <> ".") p.scope) ] else concatMap card (finishedCards tk (tree rows "finished"))) -- msg #1824: grouped as Now is
            <> (if olderShown p.olderMore p.finished (length (finishedRows p.agents)) then [ button [ "more" ] "ai.agents.older" OlderAgents "Show older" ] else [])
        )
  rowF = rowFJ Nothing
  rowFJ jobs child f =
    let
      a = f.lead
      id = "agent:" <> a.id
      isOpen = elem a.id p.open
      hiddenNow = isHidden p.work.hidden a
      -- to-do #2269: on a phone a row's buttons wait behind its ⋯, opened or not (a row that needs him keeps them in
      -- view); a closed row is its title and one line of status
      mkey = "agent:" <> a.id
      compact = ph.on && a.show.group /= "look"
      slim = compact && not isOpen
      side0 = sideItems a isOpen
      side = if compact then [] else side0
      more = if compact && not (null side0) then [ moreBtn mkey a.label ("ai.agents.more." <> a.id) ] else []
      rowMenu = if compact && menuShown mkey && not (null side0) then [ HH.div [ cls [ "row-menu" ], HP.id (domId ("menu:" <> mkey)), testId ("ai.agents.menu." <> a.id) ] side0 ] else []
      sideEl = if null side then [] else [ HH.span [ cls [ "row-side" ], testId ("ai.agents.buttons." <> a.id) ] side ]
      b = body a isOpen sideEl
      statusEl = case b.status of
        Just parts -> [ HH.div [ cls [ "status-line" ], testId ("ai.agents.status." <> a.id) ] [ HH.span [ cls [ "status-text" ] ] parts ] ]
        Nothing -> []
      headSide = case b.status of
        Nothing -> sideEl
        Just _ -> []
    in
      HH.div [ cls [ "row", "agent", clsIf (isJob a) "job", clsIf child "child", clsIf (not (null f.same)) "folded", clsIf hiddenNow "hidden-row", clsIf isOpen "open", clsIf (p.cursor == Just id) "cur", clsIf (p.flash == Just id) "flash", clsIf compact "phone-row" ], HP.id (domId id), testId ("ai.agents.row." <> a.id) ]
        ( [ HH.div [ cls [ "row-head" ] ]
              ( [ HH.button
                    [ cls [ "row-btn" ]
                    , HP.type_ HP.ButtonButton
                    , HE.onClick \_ -> ToggleAgent a.id
                    , HP.attr (HH.AttrName "aria-expanded") (if isOpen then "true" else "false")
                    , testId ("ai.agents.open." <> a.id)
                    ]
                    [ kindIcon a.show.tone a.show.kind
                    , if compact && workerTag a == "Agent" then HH.text "" else HH.span [ cls ([ "src-tag", "worker-" <> a.worker ] <> (if workerTag a == "Helper" then [ "helper" ] else [])), testId ("ai.agents.worker." <> a.id) ] [ HH.span [ cls [ "src-kind" ] ] [ HH.text (workerTag a) ] ]
                    , HH.span [ cls [ "title" ], testId ("ai.agents.title." <> a.id) ] [ HH.text (foldTitle f) ]
                    -- to-do #932: the model and its ▾ are one piece that never breaks apart (at 390 px Huge they wrapped apart)
                    , HH.span [ cls [ "model-chev" ], testId ("ai.agents.modelChev." <> a.id) ] ((if isJob a || slim then [] else [ HH.span [ cls [ "mono", "dim" ] ] [ HH.text a.model ] ]) <> (if slim then [] else [ HH.span [ cls [ "chev", "dim" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if compact then "▴" else chevText isOpen) ] ])) -- to-do #2269: a phone keeps the mark, the title the room
                    ]
                , case jobs of
                    Just j ->
                      HH.button
                        [ cls [ "jobs-chev", "chip", clsIf j.shut "shut" ]
                        , HP.type_ HP.ButtonButton
                        , HE.onClick \_ -> FoldJobs a.id j.n
                        , HP.attr (HH.AttrName "aria-expanded") (if j.shut then "false" else "true")
                        , HP.title (if j.shut then "Show its jobs" else "Fold its jobs into one line")
                        , testId ("ai.agents.jobsChev." <> a.id)
                        ]
                        [ HH.text ((if j.shut then "▸ " else "▾ ") <> show j.n <> (if j.n == 1 then " job" else " jobs")) ]
                    Nothing -> HH.text ""
                ]
                  <> headSide
                  <> more
                  <> [ RowActions.render "agents" a.id (agentBar a) ] -- reply everywhere: Reply on every Work row, beside its opener
              )
          ] <> (if hiddenNow then [ unhide a ] else []) <> statusEl <> rowMenu <> b.rest <> request a <> notes a <> asks a isOpen <> (if isOpen && not (null f.same) then [ sameWait f ] else []) <> (if isOpen then [ details a ] else [])
        )
  -- to-do #1003 (msgs #1067, #1098: "It just takes up its own whole row now. Like that is the problem."): a row's buttons
  -- never get a line of their own. They sit at the end of its status line, in the right column under the model and
  -- Details; a row with no status line has them in its head. In order: Resume, Stop, Ask Claude. An opened row's Hide
  -- rows like this and This is wrong end its details' first heading line. A question they ask (Stop it?, File it?) is
  -- its own block under the status line: it has words.
  sideItems a isOpen = refsParts a <> stopChips a <> askChip a isOpen <> (if isOpen then [] else changesChip a true) <> sideReply a
  -- to-do #1957 (the review of PR #411): on a touch screen the floating "↩" circle sat over the card's corner with no
  -- word; there the row's Reply is a labelled button among its others (CSS shows one or the other by the pointer)
  sideReply a =
    let
      r = (agentBar a).reply
    in
      [ HH.button [ cls [ "chip", "side-reply" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyTo r.reply, HP.title r.title, HP.attr (HH.AttrName "aria-label") r.aria, testId ("ai.agents.sideReply." <> a.id) ] [ HH.text "Reply" ]
      , voiceRow [ "chip", "side-reply" ] ("ai.agents.sideReply." <> a.id) r.aria r.reply
      ]
  -- story #170: ❓ Ask Claude on any Work row, among its buttons (never only on hover): on a row that needs a look always,
  -- on any other once it is opened. Once sent, the row says so in plain text, whatever the pointer does.
  askChip a isOpen
    -- to-do #2017 (UI review): once sent it stays, disabled ("Asked"), never gone from under his finger (style guide)
    | RowActions.askSent p.ask a = [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled true, HP.title "Sent: Claude answers in Chat", testId ("ai.agents.askSent." <> a.id) ] [ HH.text "Asked" ] ]
    | a.show.group == "look" || isOpen =
        [ HH.button
            [ cls [ "chip" ]
            , HP.type_ HP.ButtonButton
            , HE.onClick \_ -> AskRow a.id
            , HP.title ("One tap sends Claude: what is going on with this " <> kindOf a <> "? Claude answers in Chat.")
            , HP.attr (HH.AttrName "aria-label") ("Ask Claude about " <> kindOf a <> " " <> a.label)
            , testId ("ai.agents.ask." <> a.id)
            ]
            [ HH.text "Ask Claude" ] -- no emoji on a control (style guide; its red ❓ sat on every row at rest)
        ]
    | otherwise = []
  asks a _ =
    (if RowActions.askSent p.ask a then [ HH.div [ cls [ "line" ], testId ("ai.agents.asked." <> a.id) ] [ HH.text ("Asked Claude about this " <> kindOf a <> " · the answer comes in Chat") ] ] else [])
      <> case p.askNote of
        Just n | n.id == a.id -> [ HH.div [ cls [ "line", "tone-orange" ], testId ("ai.agents.ask.note." <> a.id) ] [ HH.text n.text ] ]
        _ -> []
  -- The line's last part and its buttons in one group (.end): on a narrow lane nothing breaks between the last word and
  -- the buttons, so they never wrap onto a line alone (a no-break space did not hold in Chrome)
  -- The line's last word and its buttons in one nowrap group (.end): on a narrow lane they wrap together, never leaving
  -- the buttons on a line alone (Chrome breaks before a button after any text not in the same nowrap box, a no-break
  -- space included). `end` is the buttons; none, the text as it is.
  -- A short last word ("PM", "17m", "ago") takes the word before it along (.end2): a time or a length moves whole
  -- (review of to-do #1003: "started 3:31 / PM Stop" read as a line of buttons); on a lane too narrow for both words and
  -- the buttons (four lanes at Huge) only the last word does (CSS).
  endText end t
    | null end = [ HH.text t ]
    | otherwise = case lastIndexOf (Pattern " ") t of
        Nothing -> [ HH.span [ cls [ "end" ] ] ([ HH.text t ] <> end) ]
        Just i ->
          let
            lastW = drop (i + 1) t
            endEl = HH.span [ cls [ "end" ] ] ([ HH.text lastW ] <> end)
          in
            case lastIndexOf (Pattern " ") (take i t) of
              Just j | S.length lastW <= 3 -> [ HH.text (take (j + 1) t), HH.span [ cls [ "end2" ] ] [ HH.text (drop (j + 1) (take (i + 1) t)), endEl ] ]
              _ -> [ HH.text (take (i + 1) t), endEl ]
  -- A row's body: its status line's parts (Nothing: it has none, and its buttons go in its head) and the blocks under it.
  -- An agent: sentence · step · started on one line (to-do #1003: a running row is title, status, progress bar), its
  -- story and #refs at the end. A Job or Workflow row is one line (its head) until opened, with who started it (to-do
  -- #375) or a failed one's last output line, cut to one line; a stuck one says so (to-do #405).
  body a isOpen end
    | isJob a =
        if isOpen then { status: Just (withMeta a end (\e -> [ sentence a e ])), rest: about a <> (if null a.tail then [] else [ outputLines a ]) }
        else if a.show.group == "look" then { status: Just [ sentence a end ], rest: about a } -- its sentence says stuck: no second status (review of to-do #1003)
        else
          -- to-do #1003 review: "running · 2m", "up 2m" on the status line (it dropped to a line of its own in the head)
          { status: Just case jobAbout p.agents a of
              Just t -> [ jobStatusSpan a [], sep, HH.span [ cls [ "about", "dim" ], testId ("ai.agents.about." <> a.id) ] (endText end t) ]
              Nothing -> [ jobStatusSpan a end ]
          , rest: maybe [] (\l -> [ failLine a l ]) (jobFailLine a)
          }
    | otherwise = { status: Just (withMeta a end (\e -> [ sentence a e ] <> stepPart a)), rest: progressBar a <> commitEl a <> sentBack a }
  -- issue #435: its newest commit and how long ago, so a quiet-looking card still shows the agent at work
  commitEl a = case commitLine p.now a of
    Just t | a.show.group /= "finished" -> [ HH.div [ cls [ "commit-line", "dim" ], HP.title (maybe "" (\k -> "Commit " <> k.sha <> " in its worktree") a.commit), testId ("ai.agents.commit." <> a.id) ] [ HH.text t ] ]
    _ -> []
  -- issue #434: why the coordinator sent this finished worker back ("Sent back 2:14 PM: CI failed on lint")
  sentBack a = case sentBackLine p.tz p.now a of
    Just t -> [ HH.div [ cls [ "sent-back" ], testId ("ai.agents.sentBack." <> a.id) ] [ HH.text t ] ]
    Nothing -> []
  -- the line's parts with its times last; the buttons go with the times, or with the words before when it has none
  withMeta a end before = if null (metaParts a []) then before end else before [] <> metaParts a end
  jobStatusSpan a end = HH.span [ cls [ "jobstatus", "tone-" <> a.show.tone ], testId ("ai.agents.jobstatus." <> a.id), HP.title (times p.tz p.now a).title ] (endText end (jobStatus p.now a))
  -- one separator, one size and colour wherever it sits on the line
  sep = HH.span [ cls [ "sep" ] ] [ HH.text " · " ]
  -- to-do #375: who started it and what it waits on, in plain words
  about a = case jobAbout p.agents a of
    Just t -> [ HH.div [ cls [ "about", "dim" ], testId ("ai.agents.about." <> a.id) ] [ HH.text t ] ]
    Nothing -> []
  failLine a l = HH.div [ cls [ "tail", "mono", "dim", "one" ], testId ("ai.agents.failline." <> a.id) ] [ HH.text l ]
  -- #58 / !69 in its label and its story tag (story #149): chips, so with the row's buttons (first)
  refsParts a =
    let
      c = ticketTodoTag a <> refChips p.refs a.label <> storyChip ("ai.agents.story." <> a.id) (storyTag a)
    in
      if null c then [] else [ HH.span [ cls [ "row-refs" ], testId ("ai.agents.refs." <> a.id) ] c ]
  -- the UI review: in a story card each agent says which of its to-dos it is on
  ticketTodoTag a = case tk a of
    Just k | k.kind == "story", not (null k.todos) -> [ HH.span [ cls [ "ticket-tag" ], testId ("ai.agents.ticketTodo." <> a.id) ] [ HH.text (joinWith ", " (map (\n -> "#" <> show n) k.todos)) ] ]
    _ -> []
  storyTag a = case M.lookup ("agent:" <> a.id) p.stories of
    Just t | Just k <- tk a, k.kind == "story", toLower k.ref == toLower t.ref -> Nothing
    x -> x
  sentence a end = HH.span [ cls [ "line", "tone-" <> a.show.tone ], testId ((if a.show.group == "finished" then "ai.agents.finishedAt." else "ai.agents.line.") <> a.id) ] (stuckWord a <> sentenceHtml end (line p.tz p.now a))
  -- issue #435 (UI review: the header said Stuck, the row only "Quiet for"): an agent's own silent stall says the same word
  stuckWord a = if a.show.kind == "stalled" && not (isJob a) && a.show.group == "working" then [ HH.span [ cls [ "stuck-word" ], testId ("ai.agents.stuck." <> a.id) ] [ HH.text "Stuck" ], sep ] else []
  -- to-do #932: a short later part (a time) never breaks inside; the last part carries the buttons, if any
  sentenceHtml end t =
    let
      ps = sentenceParts t
      n = length ps
      inner i x = if i == n - 1 then endText end x else [ HH.text x ]
    in
      concatMap (\x -> (if x.i > 0 then [ sep ] else []) <> (if x.part.whole then [ HH.span [ cls [ "nb" ] ] (inner x.i x.part.text) ] else inner x.i x.part.text)) (mapWithIndex (\i part -> { i, part }) ps)
  -- the agent's own last words and when it set them, after the sentence
  stepPart a = case a.status of
    Just s | a.show.step && a.show.group /= "finished" ->
      let
        sp = stepParts p.tz p.now a s
      in
        [ sep, HH.span [ cls [ "step", "dim" ], testId ("ai.agents.step." <> a.id) ] (refsHtml p.refs sp.text <> concatMap (\t -> [ HH.text " · ", HH.span [ cls [ "nb" ] ] [ HH.text t ] ]) sp.times) ]
    _ -> []
  progressBar a = case a.show.bar of
    -- a <progress> element, never a style attribute (the board's CSP refuses those)
    Just b | a.show.group /= "finished" ->
      [ HH.div [ cls [ "progress", "dim" ], testId ("ai.agents.progress." <> a.id) ]
          ( [ HH.progress [ cls [ "pbar", "tone-" <> (if b.open then "grey" else a.show.tone) ], HP.max b.total, HP.value b.done, HP.attr (HH.AttrName "aria-label") (if b.open then "All steps done, waiting on its report" else show (round b.done) <> " of " <> show (round b.total)) ] [] ]
              <> (if null a.steps then [ HH.text (show (round b.done) <> " of " <> show (round b.total)) ] else []) -- a steps row's line already says "Step k of N"
          )
      ]
    _ -> []
  -- the card's times, on its status line (to-do #1003: "started 3:20 PM" no longer has a line of its own; a job's when opened, its closed line has its own)
  metaParts a end =
    let
      t = times p.tz p.now a
      started = (if a.state == "queued" then "added " else "started ") <> t.started
      last = if t.quiet /= Nothing then "quiet" else if t.ran /= Nothing then "ran" else "started"
      words k x = if k == last then endText end x else [ HH.text x ]
    in
      if t.started == "" then []
      else
        [ sep
        , HH.span [ cls [ "meta", "dim" ], HP.title t.title, testId ("ai.agents.meta." <> a.id) ]
            ( [ HH.span [ cls [ "nb" ] ] (words "started" started) ]
                <> maybe [] (\r -> [ HH.text " · ", HH.span [ cls [ "nb" ] ] (words "ran" ("ran " <> r)) ]) t.ran
                <> maybe [] (\q -> [ HH.text " · ", HH.span [ cls [ "quiet", "nb" ], testId ("ai.agents.quiet." <> a.id) ] (words "quiet" ("quiet " <> q)) ]) t.quiet
            )
        ]
  -- issue #434: ✓ done, a turning ring on the step it is on now ("in progress"), ○ waiting
  stepItem a i st =
    let
      m = stepMarkNow (currentStep a == Just i) st
    in
      HH.li ([ cls [ m.cls ] ] <> (if m.cls == "now" then [ HP.attr (HH.AttrName "aria-current") "step", testId ("ai.agents.stepNow." <> a.id) ] else []))
        ( [ HH.span [ cls [ "tick" ], HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") m.label ] [ HH.text m.glyph ], HH.text (" " <> st.text) ]
            <> (if m.cls == "missed" then [ HH.span [ cls [ "missed-tag" ] ] [ HH.text " · not reported" ] ] else [])
            <> (if m.cls == "now" then [ HH.span [ cls [ "now-tag" ] ] [ HH.text " · in progress" ] ] else [])
        )
  -- the steps of its run before the last send-back: what it had done then
  pastItem st = HH.li [ cls [ if st.done then "done" else "past" ] ] ([ HH.span [ cls [ "tick" ], HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") (if st.done then "done" else "not finished") ] [ HH.text (if st.done then "✓" else "–") ], HH.text (" " <> st.text) ] <> (if st.done then [] else [ HH.span [ cls [ "missed-tag" ] ] [ HH.text " · not finished" ] ]))
  stepList a = if null a.steps then [] else [ HH.ol [ cls [ "agent-steps" ], testId ("ai.agents.steps." <> a.id) ] (mapWithIndex (stepItem a) a.steps) ]
  details a =
    let
      acts = hideLike a <> wrongChip a
      -- the first heading line carries the details' own buttons; with no heading at all, "This row" heads them
      -- to-do #3267: a finished row's result comes first (one sent back is running again: that result is the old run's)
      result = if isFinished a then a.result else Nothing
      resultPart k v = if v == "" then [] else [ HH.div [ cls [ "result-part" ] ] [ HH.div [ cls [ "k" ] ] [ HH.text k ], Markdown.renderRefs p.refs v ] ]
      firstHead0 = if result /= Nothing then "Result" else if isFinished a && not (null a.steps) then "Steps" else if a.brief /= "" then "Brief" else if not (null a.messages) then "Messages" else if a.report /= Nothing then "Report" else if not (null a.images) then "Pictures" else ""
      firstHead = if firstHead0 == "" then "This row" else firstHead0
      section t =
        if t == firstHead && not (null acts) then HH.div [ cls [ "section-line" ] ] [ HH.div [ cls [ "section" ] ] [ HH.text t ], HH.span [ cls [ "details-actions" ], testId ("ai.agents.detailsActions." <> a.id) ] acts ]
        else HH.div [ cls [ "section" ] ] [ HH.text t ]
    in
      HH.div [ cls [ "details" ], testId ("ai.agents.details." <> a.id) ]
        ( (if hasChanges a && isFinished a then [ HH.div [ cls [ "chips", "diff-chips" ] ] (changesChip a false) ] else [])
            <> where_ a
            <> (if firstHead0 == "" && not (null acts) then [ section "This row" ] else [])
            <> maybe [] (\r -> [ section "Result", HH.div [ cls [ "result" ], testId ("ai.agents.result." <> a.id) ] (resultPart "What changed" r.summary <> resultPart "Proved by" r.proof <> resultPart "Left to do" (if r.notDone == "" then "Nothing reported." else r.notDone) <> resultPart "Question" r.question) ]) result
            <> (if null a.steps || not (isFinished a) then [] else [ section "Steps" ] <> stepList a) -- a running row's are in view above (to-do #3293)
            <>
              ( case A.last a.pastRuns of
                  Just r | a.sentBack /= Nothing, not (null r.steps) -> [ section "Before it was sent back", HH.ol [ cls [ "agent-steps", "past-steps" ], testId ("ai.agents.pastSteps." <> a.id) ] (map pastItem r.steps) ]
                  _ -> []
              )
            <> (if a.brief == "" then [] else [ section "Brief", HH.div [ cls [ "brief" ], testId ("ai.agents.brief." <> a.id) ] [ HH.text a.brief ] ])
            <>
              ( if null a.messages then []
                else
                  [ section "Messages"
                  , HH.div [ cls [ "thread" ], testId ("ai.agents.thread." <> a.id) ]
                      (map (\m -> HH.div [ cls [ "amsg", clsIf m.fromMain "main" ] ] [ HH.div [ cls [ "who", "dim" ] ] [ HH.text (if m.fromMain then "Main → agent" else "Agent → main") ], HH.div [ cls [ "brief" ] ] [ HH.text m.text ] ]) a.messages)
                  ]
              )
            <> outputSection a
            <> case a.report of
              Just r -> [ section (if a.sentBack /= Nothing && not (isFinished a) then "Report before it was sent back" else "Report"), HH.div [ cls [ "report" ], testId ("ai.agents.report." <> a.id) ] [ Markdown.renderRefs p.refs r ] ]
              Nothing -> []
            <> (if null a.images then [] else [ section "Pictures", pictures ("ai.agents.images." <> a.id) p.images ("Picture from " <> a.label) a.images ])
            <> (if a.brief == "" && null a.messages && a.report == Nothing && null a.images && null (where_ a) && not (isJob a) && not a.output then [ HH.p [ cls [ "dim" ] ] [ HH.text "No brief, messages or report yet." ] ] else [])
        )
  -- a hidden row, shown for now: its rule can go
  unhide a =
    HH.div [ cls [ "fix" ] ]
      [ HH.span [ cls [ "dim" ] ] [ HH.text "Hidden " ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> UnhideLike a.label, testId ("ai.agents.unhide." <> a.id) ] [ HH.text "Unhide" ]
      ]
  -- "Hide rows like this": this job and every later one with the same label (digits aside), on this device
  hideLike a
    | not (hideable a) || kept a || isHidden p.work.hidden a = []
    | otherwise = [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> HideLike a.label, testId ("ai.agents.hide." <> a.id), HP.title ("Hide \"" <> a.label <> "\" rows on this device (a failed one still shows)") ] [ HH.text "Hide rows like this" ] ]
  -- story #151: an open or lapsed Pause/Resume/Stop request, in the bridge's words, on the closed row too
  request a = case a.request of
    Just r | a.show.group /= "finished" -> [ HH.div [ cls [ "line", if r.lapsed then "tone-orange" else "dim" ], testId ("ai.agents.request." <> a.id) ] [ HH.text r.line ] ]
    _ -> []
  -- to-do #832: Stop on an orphaned job (a wait loop that can never end), #958: or a stuck one: the bridge ends its processes. Story #151: Stop
  -- on a running or paused agent: the bridge asks the main session to stop it. Among the row's buttons (a touch screen has
  -- no hover bar), and it asks in the row first.
  -- To-do #925: Resume on a paused agent row (it says "Paused until you resume it."), before Stop: one tap, the
  -- bridge asks the main session (nothing is lost, so it does not ask first).
  -- to-do #925: while a request is open its button stays, disabled ("Stopping...", "Resuming..."): shown, never hidden;
  -- the other one is disabled too (the bridge refuses a second, different request: one never silently replaces another)
  stopChips a =
    let
      asked act = maybe false (\r -> r.action == act && not r.lapsed) a.request
      openRequest = maybe false (not <<< _.lapsed) a.request -- an open request: the bridge's line above says it, no second note
    in
      if not (stoppable a || resumable a || openRequest && wrongable a && a.worker == "agent" && a.show.group /= "finished") then []
      else
        (if resumable a || openRequest && elem "resume" a.actions then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (elem a.id p.resumeSending || openRequest), HE.onClick \_ -> ResumeSend a.id, testId ("ai.agents.resume." <> a.id), HP.title "Ask Claude to resume this agent" ] [ HH.text (if elem a.id p.resumeSending || asked "resume" then "Resuming..." else "Resume") ] ] else [])
          <> (if (stoppable a || openRequest && elem "stop" a.actions) && not (stoppable a && p.stopAsk == Just a.id) then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (elem a.id p.wrongSending || openRequest), HE.onClick \_ -> StopAsk a.id, testId ("ai.agents.stop." <> a.id), HP.title (if isJob a then "Stop this job (asks first)" else "Ask Claude to stop this agent (asks first)") ] [ HH.text (if elem a.id p.wrongSending || asked "stop" then "Stopping..." else "Stop") ] ] else [])
  -- the questions the buttons ask, and what came back: blocks with words, under the status line
  notes a = stopNotes a <> (if elem a.id p.open then wrongNotes a else [])
  stopNotes a =
    ( if stoppable a && p.stopAsk == Just a.id then
        [ HH.div [ cls [ "fix-ask" ], HP.attr (HH.AttrName "role") "alert", testId ("ai.agents.stop.ask." <> a.id) ]
            [ HH.div [] [ HH.text (if isJob a then "Stop this job? Its processes on the Mac are ended." else "Stop " <> a.label <> "? Claude is asked to end it; its unfinished work stops where it is.") ]
            , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StopCancel, testId ("ai.agents.stop.cancel." <> a.id) ] [ HH.text "Cancel" ]
            , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StopSend a.id, testId ("ai.agents.stop.confirm." <> a.id) ] [ HH.text "Stop it" ] -- the style guide's Destructive button (to-do #925)
            ]
        ]
      else []
    )
      <> stopNote a
  -- what came of a Stop or Resume that did not go: said on a closed row too
  stopNote a = case p.wrongNote of
    Just n | n.id == a.id && not (maybe false (not <<< _.lapsed) a.request) && (stoppable a || resumable a) -> [ HH.div [ cls [ "line", "dim" ], testId ("ai.agents.stop.note." <> a.id) ] [ HH.text n.text ] ]
    _ -> []
  wrongNotes a = (if wrongable a && p.wrongAsk == Just a.id then [ wrongQuestion a ] else [])
    <> case p.wrongNote of
      Just n | n.id == a.id && null (stopNote a) -> [ HH.div [ cls [ "line", "dim" ], testId ("ai.agents.wrong.note." <> a.id) ] [ HH.text n.text ] ]
      _ -> []
  -- docs/plans/2026-12-11-work-reconcile.md: "This is wrong": asks in the row, then the bridge closes it and files a to-do
  wrongChip a
    | not (wrongable a) || p.wrongAsk == Just a.id = []
    | otherwise = [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (elem a.id p.wrongSending), HE.onClick \_ -> WrongAsk a.id, testId ("ai.agents.wrong." <> a.id) ] [ HH.text (if elem a.id p.wrongSending then "Sending..." else "This is wrong") ] ]
  wrongQuestion a =
    HH.div [ cls [ "fix-ask" ], testId ("ai.agents.wrong.ask." <> a.id) ]
      [ HH.div [] [ HH.text (if a.show.group == "finished" then "File a to-do for Claude to check this row?" else "Close this row and file a to-do for Claude to check it?") ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WrongCancel, testId ("ai.agents.wrong.cancel." <> a.id) ] [ HH.text "Cancel" ]
      , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WrongSend a.id, testId ("ai.agents.wrong.confirm." <> a.id) ] [ HH.text "File it" ]
      ]
  section0 t = HH.div [ cls [ "section" ] ] [ HH.text t ]
  -- a folded row, opened: every wait in it, with who started it
  sameWait f =
    HH.div [ cls [ "details" ], testId ("ai.agents.same." <> f.lead.id) ]
      [ section0 "The same wait"
      , HH.ul [ cls [ "same-wait" ] ]
          ( map
              ( \x -> HH.li []
                  [ HH.text (x.label <> " · " <> jobStatus p.now x <> " · ")
                  , case startedBy p.agents x of
                      ByAgent w -> button [ "linkish", "chip" ] ("ai.agents.same.by." <> x.id) (Jump ("agent:" <> w.id)) w.label
                      ByGoneAgent -> HH.text "an agent no longer listed"
                      ByMain -> HH.text "the main session"
                      BySession -> HH.text "another session"
                      ByNobody -> HH.text "unknown"
                  ]
              )
              ([ f.lead ] <> f.same)
          )
      ]
  -- story #322: Changes on a row with a worktree or a branch, among its buttons (beside Stop and Ask Claude): the files
  -- it changed, read only when tapped (a sheet). On an opened row, or on any row while comments wait to be sent.
  -- The opened row has it as the first line of its details (a line of its own: it wraps, never runs past the card); a
  -- closed row only while comments wait, short ("Changes · 2"), among its buttons.
  hasChanges a = not (isJob a) && (isJust a.worktree || isJust a.branch)
  changesChip a short =
    let
      waiting = fromMaybe 0 (M.lookup a.id p.diffDrafts)
    in
      if not (hasChanges a) || short && waiting == 0 then []
      else [ HH.button [ cls [ "chip", "diff-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffOpen (agentDiffTarget a), testId ("ai.agents.changes." <> a.id), HP.title "The files this agent changed, against its base branch; comment on a line", HP.attr (HH.AttrName "aria-label") (chipAria waiting) ] [ HH.text (if short then "Changes · " <> show waiting else chipLabel waiting) ] ]
  -- story #306: Show output on an agent row the bridge can read (a.output). Nothing is fetched until the tap; then its
  -- last few messages and tools, as text (never markup), with when they were read, Refresh and Hide. A failed read is
  -- one plain line and Try again.
  outputSection a
    | not a.output || isJob a = []
    | otherwise =
        let
          chip tid act label dis title = HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled dis, HE.onClick \_ -> act, testId (tid <> "." <> a.id), HP.title title ] [ HH.text label ]
          showB = chip "ai.agents.output.show" (OutputShow a.id) "Show output" false "Read this agent's latest messages and the tools it used"
          refreshB loading = chip "ai.agents.output.refresh" (OutputShow a.id) (if loading then "Refreshing..." else "Refresh") loading "Read them again now"
          hideB = chip "ai.agents.output.hide" (OutputHide a.id) "Hide" false "Hide its output"
          -- "As of 3:04:27 PM": the seconds show a Refresh did read again, even when nothing changed
          asOf t = case lastIndexOf (Pattern " ") (clock p.tz t) of
            Just i -> take i (clock p.tz t) <> ":" <> pad (floor (t / 1000.0) `mod` 60) <> drop i (clock p.tz t)
            Nothing -> clock p.tz t
          pad n = if n < 10 then "0" <> show n else show n
          failLine' = HH.span [ cls [ "tone-orange" ], testId ("ai.agents.output.fail." <> a.id) ] [ HH.text outputFail ]
          list o loading failed =
            [ if null o.items then HH.p [ cls [ "dim" ], testId ("ai.agents.output.none." <> a.id) ] [ HH.text "No messages or tools yet." ]
              else HH.ol [ cls [ "agent-output" ], testId ("ai.agents.output.list." <> a.id), HP.attr (HH.AttrName "aria-label") ("Latest output of " <> a.label) ] (map outputItem o.items)
            ]
              -- a failed Refresh: said above its buttons, so a phone scrolled to Refresh sees it (UI review round 2)
              <> (if failed then [ HH.div [ cls [ "output-bar" ], HP.attr (HH.AttrName "role") "status" ] [ failLine', HH.span [ cls [ "dim" ] ] [ HH.text "Showing the last read." ] ] ] else [])
              <>
                [ HH.div [ cls [ "output-bar" ] ]
                    [ HH.span [ cls [ "dim" ], testId ("ai.agents.output.at." <> a.id) ] [ HH.text ("Newest last · as of " <> asOf o.readAt) ]
                    , refreshB loading
                    , hideB
                    ]
                ]
          shownNow = case M.lookup a.id p.outputs of
            Nothing -> [ HH.div [ cls [ "output-bar" ] ] [ showB, HH.span [ cls [ "dim" ] ] [ HH.text "Shows its latest messages and tools when you tap" ] ] ]
            Just (OutputLoading Nothing) -> [ HH.div [ cls [ "output-bar" ] ] [ chip "ai.agents.output.show" (OutputShow a.id) "Loading..." true "Reading its output" ] ]
            Just (OutputLoading (Just o)) -> list o true false
            Just (OutputShown o) -> list o false false
            Just (OutputFailed _ (Just o)) -> list o false true
            Just (OutputFailed _ Nothing) ->
              [ HH.div [ cls [ "output-bar" ] ]
                  [ failLine'
                  , chip "ai.agents.output.retry" (OutputShow a.id) "Try again" false "Read it again"
                  , hideB
                  ]
              ]
        in
          [ HH.div [ cls [ "section" ] ] [ HH.text "Output" ], HH.div [ cls [ "output" ], testId ("ai.agents.output." <> a.id) ] shownNow ]

  outputItem :: OutputItem -> HH.HTML w Action
  outputItem it =
    if it.kind == "tool" then HH.li [ cls [ "out-tool" ] ] ([ HH.span [ cls [ "out-name" ] ] [ HH.text it.tool ] ] <> (if it.text == "" then [] else [ HH.span [ cls [ "mono", "dim", "out-what" ] ] [ HH.text it.text ] ]))
    else HH.li [ cls [ "out-text" ] ] [ HH.text it.text ]
  -- a job's last output lines, as text (never markup)
  outputLines a = HH.div [ cls [ "tail", "mono", "dim" ], testId ("ai.agents.tail." <> a.id) ] (map (\l -> HH.div_ [ HH.text l ]) a.tail)
  -- #2001: where its work is. The MR opens its Changes row (Jump); "Open MR" opens the forge page in a new tab (an
  -- http(s) link only, noopener); branch, worktree and commits are selectable text; a waiting to-do opens its row.
  where_ a = let all = placeFacts a in if null all then [] else [ HH.div [ cls [ "links" ], testId ("ai.agents.links." <> a.id) ] all ]
  changeFacts a =
    let
      l = links p.changes p.todos a
    in
      case l.changeId of
        Nothing -> []
        Just cid ->
          [ fact p.changeOne
              ( [ case l.change of
                    Just c -> button [ "linkish", "chip" ] ("ai.agents.links.change." <> a.id) (Jump ("change:" <> cid)) (c.ref <> " " <> c.title <> (if c.state == "merged" || c.state == "closed" || c.state == "draft" then " · " <> c.state else ""))
                    Nothing -> HH.span [ cls [ "mono", "dim" ], testId ("ai.agents.links.change." <> a.id) ] [ HH.text cid ]
                ]
                  <> case l.mrUrl of
                    Just u -> [ HH.a [ cls [ "openmr" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", testId ("ai.agents.links.openmr." <> a.id) ] [ HH.text ("Open " <> p.changeOne <> " ↗") ] ]
                    Nothing -> []
              )
          ]
  placeFacts a =
    let
      waitingOn = (links p.changes p.todos a).todos
      place = case a.repo, a.branch of
        Nothing, Nothing -> []
        r, b -> [ fact "Branch" [ HH.span [ cls [ "mono" ], testId ("ai.agents.links.branch." <> a.id) ] [ HH.text (joinWith " · " (catMaybes [ r, b ])) ] ] ]
      wt = case a.worktree of
        Just w -> [ fact "Worktree" [ HH.span [ cls [ "mono" ], testId ("ai.agents.links.worktree." <> a.id) ] [ HH.text w ] ] ]
        Nothing -> []
      commits = if null a.commits then [] else [ fact (if length a.commits == 1 then "Commit" else "Commits") [ HH.span [ cls [ "mono" ], testId ("ai.agents.links.commits." <> a.id) ] [ HH.text (joinWith " " (map (take 9) a.commits)) ] ] ]
      waiting = if null waitingOn then [] else [ fact "Waiting" (map (\t -> button [ "linkish", "chip" ] ("ai.agents.links.todo." <> a.id <> "." <> show t.id) (Jump ("todo:" <> show t.id)) ("#" <> show t.id <> " " <> t.title)) waitingOn) ]
      from = case a.fromMsg of
        Just m -> [ fact "From" [ HH.text ("Message #" <> show m) ] ]
        Nothing -> []
      cmd = case a.cmd of
        Just c -> [ fact "Command" [ HH.span [ cls [ "mono", "cmd" ], testId ("ai.agents.cmd." <> a.id) ] [ HH.text c ] ] ]
        Nothing -> []
      by = case startedBy p.agents a of
        ByAgent x -> [ fact "Started by" [ button [ "linkish", "chip" ] ("ai.agents.startedBy." <> a.id) (Jump ("agent:" <> x.id)) x.label ] ]
        ByGoneAgent -> [ fact "Started by" [ HH.span [ testId ("ai.agents.startedBy." <> a.id) ] [ HH.text "An agent no longer listed" ] ] ]
        ByMain -> [ fact "Started by" [ HH.span [ testId ("ai.agents.startedBy." <> a.id) ] [ HH.text "The main session" ] ] ]
        BySession -> [ fact "Started by" [ HH.span [ testId ("ai.agents.startedBy." <> a.id) ] [ HH.text "Another session" ] ] ]
        ByNobody -> []
      all = (if isJob a then cmd <> by else []) <> (if isFinished a || isJob a then changeFacts a else []) <> place <> wt <> commits <> waiting <> from
    in
      all
