-- | The Agents panel's pure logic (the web twin of web/agents.js): merging a page, the order, the groups, the sentence
-- | with its time tokens filled.
module Component.AgentsHelpers
  ( groups
  , filtersSummary
  , chevText
  , icon
  , iconLabel
  , iconShape
  , merge
  , order
  , nowRows
  , finishedRows
  , finishedMatch
  , inGroup
  , groupOf
  , justFinished
  , endedText
  , sentenceParts
  , searchHint
  , stepParts
  , line
  , atText
  , clockFirst
  , Links
  , links
  , webUrl
  , workerTag
  , isJob
  , jobStatus
  , jobFailLine
  , workRows
  , wrongable
  , stoppable
  , stopAsked
  , resumable
  , clockAt
  , WorkView
  , kinds
  , kindOf
  , kindName
  , hideKey
  , hideable
  , kept
  , isHidden
  , visibleRows
  , hiddenRows
  , kindCount
  , NowPart
  , nowParts
  , Pill
  , kindPill
  , finishedLine
  , olderShown
  , thousands
  , toggleKind
  , pillKinds
  , migrateWatchersFold
  , parseKinds
  , showKinds
  , parseHidden
  , showHidden
  , addHidden
  , removeHidden
  , startedBy
  , StartedBy(..)
  , jobAbout
  , Times
  , times
  , stepLine
  , stepMark
  , stepMarkNow
  , currentStep
  , sentBackLine
  , Fold
  , Entry
  , folds
  , tree
  , treeIds
  , shownKids
  , foldTitle
  , JobsFold
  , jobsFold
  , jobsFolded
  , toggleJobsFold
  , parseJobFolds
  , showJobFolds
  , Ticket
  , ticketOf
  , ticketIn
  , jiraKnown
  , ticketName
  , ticketTitle
  , ticketLink
  , storyTicket
  , Card
  , ticketCards
  , backgroundCard
  , phoneCards
  , BackgroundLine
  , backgroundLine
  , partCards
  , finishedCards
  , cardRows
  , cardCount
  , cardState
  , Cause
  , cardCause
  , commitLine
  , cardExtra
  , ticketFolded
  , toggleTicketFold
  , finishedFolds
  , toggleFinishedOpen
  , cardEntries
  , isHelper
  , workIds
  , finishedIds
  ) where

import Prelude

import Bridge.Types.Agent (Agent, AgentCounts, AgentsPage, NowCounts, finishTime, isFinished)
import Bridge.Types.Watcher (Watcher)
import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo, Wait(..))
import Bridge.Types.Story (Story)
import Bridge.Types.Jira (JiraRow)
import Component.JiraGraph (agentJiraKey, dropLeadingKey, jiraExtHost, ticketUrl, todoJiraKey)
import Component.JiraHelpers (safeLink)
import Control.Alt ((<|>))
import Data.Int as Int
import Data.String as S
import Data.Array as A
import Data.Array (all, any, catMaybes, concatMap, foldl, dropWhile, elem, filter, find, findIndex, fromFoldable, last, length, mapMaybe, mapWithIndex, modifyAt, nub, nubByEq, null, snoc, sort, sortBy, takeEnd, uncons)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), Replacement(..), contains, joinWith, replaceAll, split, stripPrefix, toLower, trim)
import Data.String.CodeUnits (toCharArray)
import Data.String.CodeUnits as SCU
import Data.Tuple (Tuple(..), fst)
import Utils.Time (ago, clock, dayText, fullText, span)

-- | Now's headed groups, in order (empty ones hidden). To-do #932: a paused agent has its own "Paused" group (it sat under
-- | "Not started" while its card said "started 9:49 AM"); the bridge serves it in group "idle", so the board splits it off
-- | by its kind (groupOf). To-do #942: the queued rows' group says "Queued", as the Now tab counts them ("1 queued").
-- | To-do #1054: no "Needs a look" group ("this column has been nothing but noise to me"): a row that needs his own move
-- | (the bridge's group "look": an open card, a permission prompt, a refusal) is drawn first under Working.
groups :: Array (Tuple String String)
groups = [ Tuple "working" "Working", Tuple "paused" "Paused", Tuple "idle" "Queued" ]

-- | To-do #980 (the #187 reviewer): a Work row's opener ends in a word, not a bare ▾ nobody could read: "Details ▾"
-- | closed, "Details ▴" open (the row's aria-expanded says the same to VoiceOver).
chevText :: Boolean -> String
chevText open = "Details " <> (if open then "▴" else "▾")

-- | The Now group a row is drawn under: the bridge's group, except a paused row ("idle" + kind "paused") is "paused" and
-- | a row that needs him ("look") is "working" (to-do #1054).
groupOf :: Agent -> String
groupOf a
  | a.show.group == "idle" && a.show.kind == "paused" = "paused"
  | a.show.group == "look" = "working"
  | otherwise = a.show.group

-- | The Work lane's rows: system jobs (the Roundhouse's own plumbing) only when "Show system jobs" is on, so the
-- | counts leave them out too.
workRows :: Boolean -> Array Agent -> Array Agent
workRows showSystem = if showSystem then identity else filter (not <<< _.system)

-- | What the Work lane shows (2026-12-11, "I should be able to hide services"; designed by Fable): the kinds turned
-- | off (board.workKindsOff; none: all shown), the hidden labels (board.workHidden: "Hide rows like this", keyed by
-- | hideKey) and whether the hidden rows are shown for now (not kept).
-- | `jobFolds` (msg #806, board.workJobFolds): the agents whose Job rows he folded ("-id") or unfolded ("+id") by hand.
-- | `ticketFolds` (story #282, board.workTicketFolds): the ticket cards he folded ("-key"); a card is open by default.
-- | `finishedOpen` (msg #1840): the Finished cards he opened this session (not kept); a Finished card starts folded.
type WorkView = { kindsOff :: Array String, hidden :: Array String, reveal :: Boolean, jobFolds :: Array String, ticketFolds :: Array String, finishedOpen :: Array String }

-- | The filter's kinds, in chip order: a Workflow counts as a Job (its tag still says Workflow).
kinds :: Array String
kinds = [ "agent", "job", "service" ]

-- | The Work bar's pills, in order: the row kinds, then Watchers (msg #681: the scheduled jobs, toggled and kept in
-- | board.workKindsOff like the rest; no Work row is ever of this kind).
pillKinds :: Array String
pillKinds = kinds <> [ "watcher" ]

kindOf :: Agent -> String
kindOf a = if a.worker == "workflow" then "job" else a.worker

kindName :: String -> String
kindName = case _ of
  "job" -> "Jobs"
  "service" -> "Services"
  "watcher" -> "Watchers"
  _ -> "Agents"

-- | A hide rule's key: the label lowercased and trimmed, every run of digits one "#" ("Waiting 30 s" hides
-- | "Waiting 45 s" too). By label, not row id: the next run of the same job is a new row and should stay hidden.
hideKey :: String -> String
hideKey l = S.joinWith "" (collapse (toCharArray (S.toLower (S.trim l))))
  where
  collapse cs = case uncons cs of
    Nothing -> []
    Just { head, tail } ->
      if isDigit head then [ "#" ] <> collapse (dropWhile isDigit tail)
      else [ SCU.singleton head ] <> collapse tail
  isDigit c = c >= '0' && c <= '9'

-- | Only a job, service or workflow can be hidden (an agent is never one to forget).
hideable :: Agent -> Boolean
hideable = isJob

-- | A row no filter takes away: one that needs a look, or a stalled one (to-do #176: a stalled worker never leaves Work).
-- | A failed job is kept from a hide rule too (but turning its whole kind off does hide it: he asked for that kind gone).
kept :: Agent -> Boolean
kept a = a.show.group == "look" || a.show.kind == "stalled"

failedJob :: Agent -> Boolean
failedJob a = a.show.kind == "failed" || maybe false (_ /= 0) a.exit

-- | Hidden by a "Hide rows like this" rule (a needs-a-look or failed row never is).
isHidden :: Array String -> Agent -> Boolean
isHidden hidden a = hideable a && not (kept a) && not (failedJob a) && elem (hideKey a.label) hidden

kindOn :: WorkView -> Agent -> Boolean
kindOn v a = kept a || not (elem (kindOf a) v.kindsOff)

-- | The rows to draw, in order: (system rows already gone, workRows) then the hide rules (unless shown for now), then
-- | the kinds.
visibleRows :: WorkView -> Array Agent -> Array Agent
visibleRows v = filter (\a -> (v.reveal || not (isHidden v.hidden a)) && kindOn v a)

-- | The rows a hide rule takes away that the kinds would show (the "N hidden · Show" line counts these).
hiddenRows :: WorkView -> Array Agent -> Array Agent
hiddenRows v = filter (\a -> isHidden v.hidden a && kindOn v a)

-- | A chip's count: the rows of that kind left after the hide rules, whether the chip is on or off.
kindCount :: WorkView -> String -> Array Agent -> Int
kindCount v k rows = length (filter (\a -> kindOf a == k && (v.reveal || not (isHidden v.hidden a))) rows)

-- | The Now tab's headline after "Now" (docs/plans/2026-12-15-lanes-and-counts.md, part 2), from the bridge's counts:
-- | "4 agents", then "1 needs you" (tone "orange": the part his eye should land on) and "2 queued", each absent at 0;
-- | "idle" when nothing is live. Jobs are never counted here: they sit under their agent.
type NowPart = { key :: String, text :: String, tone :: String }

nowParts :: NowCounts -> Array NowPart
nowParts c =
  let
    ps = (if c.agents > 0 then [ { key: "agents", text: show c.agents <> (if c.agents == 1 then " agent" else " agents"), tone: "" } ] else [])
      <> (if c.needsYou > 0 then [ { key: "needsYou", text: show c.needsYou <> (if c.needsYou == 1 then " needs you" else " need you"), tone: "orange" } ] else [])
      <> (if c.queued > 0 then [ { key: "queued", text: show c.queued <> " queued", tone: "" } ] else [])
  in
    if null ps then [ { key: "idle", text: "idle", tone: "" } ] else ps

-- | Msg #1893: what the phone's folded Filters row says is on: the tab, then "all" or the kinds still shown.
filtersSummary :: Boolean -> Array String -> String
filtersSummary finished off =
  (if finished then "Finished" else "Now") <> " · "
    <> if null off then "everything shown" else "only " <> joinWith ", " (map (toLower <<< kindName) (filter (\k -> not (elem k off)) [ "agent", "job", "service", "watcher" ]))

-- | A "Show:" pill as drawn: its name, a number or a few words only when they say something (`n`), a health dot
-- | (`dot`: ok, late or error) and the tooltip's fact.
type Pill = { name :: String, n :: Maybe String, dot :: Maybe String, fact :: String }

-- | Agents: no number (it is the headline). Jobs: the jobs no listed agent started, nothing at 0. Services: a green dot
-- | when all are up, "1 down" and a red dot otherwise. Watchers: a green dot, "1 failing" (red) or "1 late" (amber).
-- | From an older bridge (no counts) the row kinds keep their count of this tab's rows.
kindPill :: Maybe NowCounts -> Array Watcher -> WorkView -> Array Agent -> String -> Pill
kindPill counts ws work tabRows k = case k, counts of
  "watcher", _ ->
    let
      on = filter (\w -> w.state /= "off") ws
      failing = length (filter (\w -> w.state == "error") on)
      late = length (filter (\w -> w.state == "late") on)
    in
      if null on then pill Nothing Nothing "No watcher is on"
      else if failing > 0 then pill (Just (show failing <> " failing")) (Just "error") (if failing == 1 then "A watcher is failing" else show failing <> " watchers are failing")
      else if late > 0 then pill (Just (show late <> " late")) (Just "late") (if late == 1 then "A watcher is late" else show late <> " watchers are late")
      else pill Nothing (Just "ok") "Every watcher ran on time"
  _, Nothing -> pill (Just (show (kindCount work k tabRows))) Nothing ""
  "job", Just c -> pill (if c.jobsOwn > 0 then Just (show c.jobsOwn) else Nothing) Nothing (show c.jobsOwn <> " running that no agent started; " <> show c.jobsUnder <> " under their agents")
  "service", Just c ->
    if c.servicesDown > 0 then pill (Just (show c.servicesDown <> " down")) (Just "error") (show c.servicesDown <> " of " <> show (max c.services c.servicesDown) <> " down")
    else if c.services > 0 then pill Nothing (Just "ok") (if c.services == 1 then "1 service, up" else "All " <> show c.services <> " services are up")
    else pill Nothing Nothing "No service is running"
  _, Just c -> pill Nothing Nothing (show c.agents <> " live")
  where
  pill n dot fact = { name: kindName k, n, dot, fact }

-- | Finished's one line (the tab itself carries no number). To-do #932: "3 agents today · 3 rows in all" was unclear (today
-- | counts agents, in all counts every finished row, jobs too), so it says which: "Today: 12 agents finished · All time:
-- | 1,627 agents and jobs".
finishedLine :: Maybe AgentCounts -> Maybe Int -> Maybe String
finishedLine counts total =
  let
    today = counts >>= _.finishedToday <#> \n -> "Today: " <> show n <> (if n == 1 then " agent finished" else " agents finished")
    all = total <#> \n -> "All time: " <> thousands n <> (if n == 1 then " agent or job" else " agents and jobs")
  in
    case catMaybes [ today, all ] of
      [] -> Nothing
      xs -> Just (joinWith " · " xs)

-- | To-do #942: Finished's "Show older" only while the bridge has more finished rows (its count) than this page loaded;
-- | `more` is the last page's word (true until a page said otherwise). No count (an older bridge): `more` alone.
olderShown :: Boolean -> Maybe Int -> Int -> Boolean
olderShown more total loaded = more && maybe true (_ > loaded) total

-- | 1627 as "1,627".
thousands :: Int -> String
thousands n
  | n < 0 = "-" <> thousands (negate n)
  | n < 1000 = show n
  | otherwise = thousands (n / 1000) <> "," <> pad (show (n `mod` 1000))
      where
      pad s = S.take (3 - S.length s) "00" <> s

-- | One chip tapped. Never all off: turning the last one off turns them all back on.
toggleKind :: String -> Array String -> Array String
toggleKind k off =
  let
    next = if elem k off then filter (_ /= k) off else nub (off <> [ k ])
  in
    if all (\x -> elem x next) pillKinds then [] else filter (\x -> elem x next) pillKinds

-- | board.workKindsOff: a comma list of the pills turned off; unknown words dropped, all four read as none.
parseKinds :: String -> Array String
parseKinds t =
  let
    off = filter (\k -> elem k (split (Pattern ",") t)) pillKinds
  in
    if length off == length pillKinds then [] else off

-- | The old Watchers fold (board.watchersFolded, to-do #510) read into the pills once: folded is the Watchers pill off.
migrateWatchersFold :: Maybe String -> Array String -> Array String
migrateWatchersFold folded off = if folded == Just "1" && not (elem "watcher" off) then toggleKind "watcher" off else off

showKinds :: Array String -> String
showKinds = joinWith ","

-- | board.workHidden: one key a line (a label is one line), at most 50, oldest first.
parseHidden :: String -> Array String
parseHidden t = takeEnd 50 (nub (filter (_ /= "") (map S.trim (split (Pattern "\n") t))))

showHidden :: Array String -> String
showHidden = joinWith "\n"

-- | A new rule (its row's label): the newest last; past 50 the oldest goes.
addHidden :: String -> Array String -> Array String
addHidden l hs = let k = hideKey l in if k == "" then hs else takeEnd 50 (filter (_ /= k) hs <> [ k ])

removeHidden :: String -> Array String -> Array String
removeHidden l = filter (_ /= hideKey l)

-- | board.workJobFolds: "+id" / "-id" a line, at most 200, oldest first.
parseJobFolds :: String -> Array String
parseJobFolds t = takeEnd 200 (filter (\x -> S.take 1 x == "+" || S.take 1 x == "-") (map S.trim (split (Pattern "\n") t)))

showJobFolds :: Array String -> String
showJobFolds = joinWith "\n"

-- | Msg #806 ("it would be nice if I could collapse these sub jobs"): are an agent's Job rows folded into one line? His
-- | own choice for that agent when he made one, else folded from 2 jobs up.
jobsFolded :: WorkView -> String -> Int -> Boolean
jobsFolded v id n
  | elem ("-" <> id) v.jobFolds = true
  | elem ("+" <> id) v.jobFolds = false
  | otherwise = n >= 2

-- | The chevron tapped: the other way from now, remembered for that agent (the newest last; past 200 the oldest goes).
toggleJobsFold :: String -> Int -> WorkView -> Array String
toggleJobsFold id n v = takeEnd 200 (filter (\x -> x /= "+" <> id && x /= "-" <> id) v.jobFolds <> [ (if jobsFolded v id n then "+" else "-") <> id ])

-- | A folded agent's Job rows: the quiet ones go into one line ("2 jobs running · newest: <label>"); a failed, stuck,
-- | may-be-stuck or needs-a-look one is never folded away (`loud`, still drawn as its own row).
type JobsFold = { quiet :: Array Fold, loud :: Array Fold, line :: String }

jobsFold :: Array Fold -> JobsFold
jobsFold kids = { quiet, loud, line: summary }
  where
  noisy a = kept a || failedJob a || a.show.kind == "long" || a.show.tone == "red" || a.show.tone == "orange"
  loud = filter (\f -> any noisy ([ f.lead ] <> f.same)) kids
  quiet = filter (\f -> not (any noisy ([ f.lead ] <> f.same))) kids
  rows = concatMap (\f -> [ f.lead ] <> f.same) quiet
  n = length rows
  newest = uncons (sortBy (\a b -> compare b.startedAt a.startedAt) rows)
  verb = if n > 0 && all (\a -> a.show.kind == "waiting") rows then " waiting" else " running" -- to-do #1054: waits say so
  summary = show n <> (if n == 1 then " job" else " jobs") <> verb <> maybe "" (\x -> (if n == 1 then " · " else " · newest: ") <> x.head.label) newest

-- | Who started a job: its agent (the row, when listed), an agent no longer listed, the main session, another session.
data StartedBy = ByAgent Agent | ByGoneAgent | ByMain | BySession | ByNobody

derive instance eqStartedBy :: Eq StartedBy

startedBy :: Array Agent -> Agent -> StartedBy
startedBy rows a = case a.parent of
  Just pid -> maybe ByGoneAgent ByAgent (find (\x -> x.id == pid || x.aka == Just pid) rows)
  Nothing -> case a.by of
    Just "main" -> ByMain
    Just "session" -> BySession
    _ -> ByNobody

-- | A job row's plain line about where it comes from and what it waits on (to-do #375): "Started by Fable review ·
-- | waiting on GitHub checks for PR #45". The wait (the bridge's `wait.on`) only while it runs; Nothing when there is
-- | neither.
jobAbout :: Array Agent -> Agent -> Maybe String
jobAbout rows a = case by <> waits of
  [] -> Nothing
  xs -> Just (capital (S.joinWith " · " xs))
  where
  by = case startedBy rows a of
    ByAgent x -> [ "Started by " <> x.label ]
    ByGoneAgent -> [ "Started by an agent no longer listed" ]
    ByMain -> [ "Started by the main session" ]
    BySession -> [ "Started by another session" ]
    ByNobody -> []
  waits = case a.wait of
    Just w | a.show.group /= "finished" -> [ "waiting on " <> w.on ]
    _ -> []
  capital s = S.toUpper (S.take 1 s) <> S.drop 1 s

-- | The row's worker tag (the Work panel): Agent, Job (a one-off background command), Service (one meant to run until
-- | stopped: a server, a watcher, a poll loop, a Monitor) or Workflow.
workerTag :: Agent -> String
workerTag a = case a.worker of
  "job" -> "Job"
  "service" -> "Service"
  "workflow" -> "Workflow"
  _ -> if isHelperRow a then "Helper" else "Agent"

-- | An agent another agent started (it has a parent): drawn as a Helper, not a worker.
isHelperRow :: Agent -> Boolean
isHelperRow a = not (isJob a) && isJust a.parent

-- | A Job or Workflow row (not an agent): one line until opened.
isJob :: Agent -> Boolean
isJob a = a.worker /= "agent"

-- | A Job or Workflow row's short status, on its one line: "running · 4m" (elapsed; a Service: "up 1h 10m"; to-do #958:
-- | to-do #1054: a wait, a quiet job and one Claude was told about say the bridge's own words, "Waiting on GitHub run
-- | 4924 · 1h 35m"),
-- | else "done", "failed" or "stopped" with its exit code when it has one ("failed · exit 3"). A job at work that
-- | prints nothing (to-do #750: the bridge serves its `quietSince`): "running · quiet 28m". A job queued on a lock
-- | (to-do #832: the bridge serves `lock`): "waiting for test slot · held by <label> · 20m"; a wait loop that can never
-- | end: "orphaned · 6h".
jobStatus :: Number -> Agent -> String
jobStatus now a
  | a.show.group == "working", Just l <- a.lock = "waiting for " <> l.name <> " · held by " <> l.by <> " · " <> span (now - l.since)
  | a.show.group == "working" && elem a.show.kind [ "waiting", "stalled", "orphaned" ] = spans now a a.show.line -- to-do #1054: the bridge's own words ("Waiting on GitHub run 4924 · 1h 35m", "Claude was told: …"), never "stuck"
  | a.show.kind == "orphaned" = "orphaned · " <> span (now - a.startedAt)
  | a.show.group == "working", Just t <- a.timerEnd = show (max 1 (Int.ceil ((t - now) / 60000.0))) <> " min left" -- to-do #994: never "running · 2m" beside "Timer · 26 min left"
  | a.show.group == "working", Just q <- a.quietSince = "running · quiet " <> span (now - q)
  | a.show.group /= "finished" =
      let
        ran = span (now - a.startedAt)
        up = if a.worker == "service" then "up " <> ran else "running " <> ran
      in
        case a.show.kind of
          "stalled" -> "stuck · " <> up
          "long" -> "may be stuck · " <> up
          _ -> if a.worker == "service" then up else "running · " <> ran
  | otherwise = word <> maybe "" (\e -> " · exit " <> show e) a.exit <> maybe "" (\w -> " · " <> w) a.ended <> maybe "" (\r -> " · ran " <> r) (times 0.0 now a).ran
      where
      word = case a.show.kind of
        "failed" -> "failed"
        "stopped" -> "stopped"
        "quiet" -> "stopped"
        _ -> "done"

-- | A bridge sentence with its length tokens filled ({state}, {last}: "42m"); a token whose time the row lacks reads
-- | from the row's start.
spans :: Number -> Agent -> String -> String
spans now a = replaceAll (Pattern "{state}") (Replacement (span (now - fromMaybe a.startedAt a.stateAt)))
  >>> replaceAll (Pattern "{last}") (Replacement (span (now - fromMaybe a.startedAt a.lastAt)))

-- | The same kind in words, for the stroke icon's name (a glyph alone says nothing to a screen reader).
iconLabel :: String -> String
iconLabel = case _ of
  "stalled" -> "Stalled"
  "orphaned" -> "Orphaned"
  "card" -> "Needs you"
  "prompt" -> "Waiting at a prompt"
  "refused" -> "Refused"
  "stopped-early" -> "Stopped early"
  "failed" -> "Failed"
  "quiet" -> "Quiet"
  "long" -> "Running long"
  "working" -> "Working"
  "waiting" -> "Waiting"
  "queued" -> "Queued"
  "paused" -> "Paused"
  "done" -> "Done"
  "to-install" -> "To install"
  "installed" -> "Installed"
  "stopped" -> "Stopped"
  _ -> "Unknown"

-- | The kind's inline stroke icon (16 x 16 box): its path, and whether it is filled. Style guide: no glyphs on the web.
iconShape :: String -> { d :: String, filled :: Boolean }
iconShape = case _ of
  "stalled" -> open "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM8 5v3.2l2 1.3"
  "orphaned" -> open warn
  "card" -> open "M2.5 3h11v7.5H7L4 13.5v-3H2.5z"
  "prompt" -> open "M1.5 4.5h13v7h-13zM4 7h.1M6.5 7h.1M9 7h.1M11.5 7h.1M5 9.5h6"
  "refused" -> open "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM3.8 12.2l8.4-8.4"
  "stopped-early" -> open warn
  "failed" -> open "M4 4l8 8M12 4l-8 8"
  "quiet" -> open warn
  "long" -> open warn
  "working" -> { d: "M8 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z", filled: true }
  "waiting" -> open "M4 2h8M4 14h8M5 2v2.5L8 8l-3 3.5V14M11 2v2.5L8 8l3 3.5V14"
  "queued" -> open "M3.5 8h.1M8 8h.1M12.5 8h.1"
  "paused" -> open "M5.5 3.5v9M10.5 3.5v9"
  "done" -> open "M3 8.5l3.5 3.5L13 4.5"
  "to-install" -> open "M8 2.5v8M4.5 7l3.5 3.5L11.5 7M3 13.5h10"
  "installed" -> open "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM5.2 8.2l2 2 3.6-4"
  "stopped" -> { d: "M4 4h8v8H4z", filled: true }
  _ -> open "M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2zM6.3 6.2a1.8 1.8 0 1 1 2.6 1.6c-.6.4-.9.7-.9 1.4M8 11.6v.1"
  where
  open d = { d, filled: false }
  warn = "M8 2L14.5 13.5h-13zM8 6.5v3M8 11.6v.1"

-- | A failed job's last output line (the one time it matters on the closed row), else nothing.
jobFailLine :: Agent -> Maybe String
jobFailLine a = if a.show.kind == "failed" then filter (_ /= "") a.tail # last else Nothing

-- | One glyph per kind (never colour alone); the tone class colours it.
icon :: String -> String
icon = case _ of
  "stalled" -> "⏳"
  "orphaned" -> "⚠"
  "card" -> "✋"
  "prompt" -> "⌨︎"
  "refused" -> "⊘"
  "stopped-early" -> "⚠"
  "failed" -> "✕"
  "quiet" -> "⚠"
  "long" -> "⚠"
  "working" -> "●"
  "waiting" -> "⧖"
  "queued" -> "◷"
  "paused" -> "‖"
  "done" -> "✓"
  "to-install" -> "↓"
  "installed" -> "✔"
  "stopped" -> "■"
  _ -> "?" -- a kind this board does not know (a newer bridge): shown as unknown, never as a known one

-- | Folds a page in: changed rows replace their old copies; a bridge whose file started over (last went back) gives the
-- | whole list again.
merge :: { last :: Int, agents :: Array Agent } -> AgentsPage -> { last :: Int, agents :: Array Agent }
merge box page =
  let
    start = if page.last < box.last then [] else box.agents
    byId = M.fromFoldable (map (\a -> Tuple a.id a) start <> map (\a -> Tuple a.id a) page.agents.items)
  in
    { last: if page.last < box.last then page.last else max box.last page.last, agents: order (fromFoldable (M.values byId)) }

-- | Now's rows first (Working's tier, then the newest start), then Finished: work not on his device yet, then the newest finish.
order :: Array Agent -> Array Agent
order = sortBy cmp
  where
  install a = if a.show.kind == "to-install" then 0 else 1
  cmp a b
    | isFinished a /= isFinished b = if isFinished a then GT else LT
    | isFinished a = compare (install a) (install b) <> compare (finishTime b) (finishTime a) <> compare a.id b.id
    | otherwise = compare a.show.rank b.show.rank <> compare b.startedAt a.startedAt <> compare a.id b.id

-- | Work › Finished's search box (to-do #343): a plain substring, any case, of the row's title, report, worktree, branch,
-- | id or its change (its id, its ref "#41" or "!69", its title from GET /v1/changes). "" matches every row.
finishedMatch :: Array Change -> String -> Agent -> Boolean
finishedMatch changes q a
  | trim q == "" = true
  | otherwise = contains (Pattern (toLower (trim q))) (toLower (joinWith "\n" hay))
      where
      c = a.change >>= \id -> find (\x -> x.id == id) changes
      hay = [ a.label, a.id, a.model ] <> catMaybes [ a.report, a.worktree, a.branch, a.change, _.ref <$> c, _.title <$> c ]

-- | Work › Finished's search box words (to-do #932: the old placeholder was cut off on a phone): a short placeholder, and
-- | what it searches for the hover and screen readers.
searchHint :: { placeholder :: String, title :: String }
searchHint = { placeholder: "Search finished work", title: "Searches the title, report, branch, worktree, model, PR number and its to-do or story" }

-- | To-do #932: an agent that leaves Now (stopped, done or failed) left no word of where it went. Now lists the agents
-- | that finished in the last 10 minutes (newest first; the panel draws 3 and says how many more) so it can point to
-- | Finished. To-do #1039: one he sent away with Dismiss (its id is in `dismissed`, kept on the bridge) is not listed.
justFinished :: Number -> Array String -> Array Agent -> Array Agent
justFinished now dismissed rows = (sortBy (\a b -> compare (finishTime b) (finishTime a)) (filter recent rows))
  where
  recent a = isFinished a && not (elem a.id dismissed) && a.worker == "agent" && finishTime a > 0.0 && now - finishTime a <= 600000.0

-- | A just-finished agent's words on Now, the Finished row's own word: "stopped 10:12 AM", "failed 10:12 AM", "done 10:12 AM".
endedText :: Number -> Number -> Agent -> String
endedText tz now a = word <> " " <> clockAt tz now (finishTime a)
  where
  word = case a.show.kind of
    "stopped" -> "stopped"
    "failed" -> "failed"
    _ -> "done"

nowRows :: Array Agent -> Array Agent
nowRows = filter (not <<< isFinished)

finishedRows :: Array Agent -> Array Agent
finishedRows = filter isFinished

inGroup :: String -> Array Agent -> Array Agent
inGroup g rs = filter (\a -> needsHim a) xs <> filter (not <<< needsHim) xs
  where
  xs = filter (\a -> groupOf a == g) rs
  needsHim a = a.show.group == "look"

-- | The row's sentence with its time tokens filled. A token whose time the row lacks takes its " · " part of the
-- | sentence with it; in the first part it reads "a while".
line :: Number -> Number -> Agent -> String
line tz now a =
  joinWith " · " (mapMaybe identity (mapWithIndex (\i p -> fill (i == 0) vals p) (split (Pattern " · ") (clockFirst a.show.line))))
  where
  vals =
    [ Tuple "last-ago" (atText tz now <$> a.lastAt)
    , Tuple "last" ((\t -> span (now - t)) <$> a.lastAt)
    , Tuple "state" ((\t -> span (now - t)) <$> a.stateAt)
    , Tuple "when" (let t = finishTime a in if t > 0.0 then Just (clockAt tz now t) else Nothing)
    , Tuple "ship" (clockAt tz now <$> a.shipAt)
    , Tuple "stall" (clock tz <$> a.stallSince)
    , Tuple "tick" ((\t -> span (now - t)) <$> a.tickAt)
    , Tuple "timer" ((\t -> show (max 1 (Int.ceil ((t - now) / 60000.0))) <> " min") <$> a.timerEnd)
    ]

fill :: Boolean -> Array (Tuple String (Maybe String)) -> String -> Maybe String
fill first vs out = case uncons vs of
  Nothing -> Just out
  Just { head: Tuple k v, tail } ->
    let
      tok = "{" <> k <> "}"
    in
      if not (contains (Pattern tok) out) then fill first tail out
      else case v of
        Nothing | not first -> Nothing
        _ -> fill first tail (replaceAll (Pattern tok) (Replacement (fromMaybe "a while" v)) out)

-- | The sentence in its parts for drawing (to-do #932: "Done · Yesterday 10:22 / AM" broke inside its time in a narrow
-- | lane): the first part may wrap; a later short part (a time, "4m") is kept whole (`whole`), a long one may wrap.
sentenceParts :: String -> Array { text :: String, whole :: Boolean }
sentenceParts t = mapWithIndex (\i p -> { text: p, whole: i > 0 && S.length p <= 24 }) (split (Pattern " · ") t)

-- | A time he can check against the clock, then how long ago (2026-12-11: "I would rather see a timestamp there
-- | … we could put both"): "4:04 PM · 1m ago", "Yesterday 9:10 PM · 7h 02m ago".
atText :: Number -> Number -> Number -> String
atText tz now t = clockAt tz now t <> " · " <> ago (now - t)

-- | The Work panel's one way to say a time (to-do #925: finished rows mixed "Today 09:22" with "9:19 AM"): "9:22 AM"
-- | today, "Yesterday 9:22 PM", "Dec 3 9:22 PM".
clockAt :: Number -> Number -> Number -> String
clockAt tz now t = (\d -> if d == "Today" then "" else d <> " ") (dayText tz now t) <> clock tz t

-- | The bridge's sentences that say a length of quiet ("Quiet for {last}") read as since when, with the clock first.
clockFirst :: String -> String
clockFirst =
  replaceAll (Pattern "Quiet for {last}") (Replacement "Quiet since {last-ago}")
    >>> replaceAll (Pattern "Went quiet {last} ago.") (Replacement "Went quiet at {last-ago}.")

-- | What an agent row links to (#2001), joined now: its change from GET /v1/changes (title, ref and url never live on the
-- | agent row; `changeId` alone while the list does not hold it), the MR's web link, and the open to-dos that wait on it
-- | (by its own id or the Claude agent id it took).
type Links = { change :: Maybe Change, changeId :: Maybe String, mrUrl :: Maybe String, todos :: Array Todo }

links :: Array Change -> Array Todo -> Agent -> Links
links changes todos a =
  { change: c, changeId: a.change, mrUrl: c >>= _.url >>= webUrl, todos: filter (\t -> not t.done && any waitsOnMe t.waits) todos }
  where
  c = a.change >>= \id -> find (\x -> x.id == id) changes
  ids = catMaybes [ Just a.id, a.aka ]
  waitsOnMe = case _ of
    WaitAgent w _ _ -> elem w ids
    _ -> false

-- | An http(s) link with a host and no spaces, or Nothing (never javascript:, file: or an app link).
webUrl :: String -> Maybe String
webUrl u = case stripPrefix (Pattern "https://") u <|> stripPrefix (Pattern "http://") u of
  Just r | S.length (S.takeWhile (\ch -> not (elem ch stops)) r) > 0 && S.indexOf (Pattern " ") u == Nothing -> Just u
  _ -> Nothing
  where
  stops = map S.codePointFromChar [ '/', '?', '#' ]

-- | "This is wrong" (docs/plans/2026-12-11-work-reconcile.md) only on a row whose id the bridge's route takes as it is:
-- | 1 to 64 of [A-Za-z0-9_.:-], never "." or ".." (a dot segment would leave the path).
-- | Stop (to-do #832): only a job the bridge flags orphaned (to-do #958: or stuck: it serves "stop") (a wait loop on the empty output of a task that ended), and
-- | only on an id the route takes. The bridge checks again (409 for any other row).
-- | Story #151: an agent row too, when the bridge serves "stop" (running, waiting or paused): the main session is asked to
-- | stop it. Not while that request is still open (the row says "Stop requested" instead); a lapsed one may be asked again.
stoppable :: Agent -> Boolean
stoppable a = wrongable a && (jobStop || (a.worker == "agent" && elem "stop" a.actions && not (stopAsked a)))
  where
  -- to-do #958: a job the bridge lets him stop (it serves "stop": orphaned or stuck); an older bridge: orphaned only
  jobStop = isJob a && (a.show.kind == "orphaned" || elem "stop" a.actions)

-- | An open (not lapsed) Stop request on this row: the bridge's `request`.
stopAsked :: Agent -> Boolean
stopAsked a = case a.request of
  Just r -> r.action == "stop" && not r.lapsed
  Nothing -> false

-- | To-do #925: Resume on a paused agent row, when the bridge serves "resume" (the row says "Paused until you resume it."); not
-- | while that request is still open (the row says "Resume requested" instead); a lapsed one may be asked again.
resumable :: Agent -> Boolean
resumable a = wrongable a && a.worker == "agent" && elem "resume" a.actions && not open
  where
  open = case a.request of
    Just r -> r.action == "resume" && not r.lapsed
    Nothing -> false

wrongable :: Agent -> Boolean
wrongable a = n >= 1 && n <= 64 && a.id /= "." && a.id /= ".." && not (any (not <<< ok) cs)
  where
  cs = toCharArray a.id
  n = S.length a.id
  ok c = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == ':' || c == '-'

-- | A card's times (2026-12-11: "there's no initial timestamp on these agents"): when it started ("10:42 AM",
-- | "Yesterday 10:42 AM", "Dec 3 10:42 AM": as the To do lane's "asked 8:20 AM"), a live agent's "quiet since 10:52 AM · 4h 30m"
-- | when the bridge calls it quiet (its served `quietSince`, the last sign of life; to-do #179: no quiet rule of the board's own), a finished card's run time ("1h 12m": to its end, which the bridge backdates to its last sign of life
-- | when it ended it by inference), and the full times for the hover. No start known: all empty.
type Times = { started :: String, quiet :: Maybe String, ran :: Maybe String, title :: String }

times :: Number -> Number -> Agent -> Times
times tz now a
  | a.startedAt <= 0.0 = { started: "", quiet: Nothing, ran: Nothing, title: "" }
  | otherwise =
      { started: clockAt tz now a.startedAt
      , quiet: if done then Nothing else (\q -> "since " <> clockAt tz now q <> " · " <> span (now - q)) <$> a.quietSince
      , ran: if done && end > a.startedAt then Just (span (end - a.startedAt)) else Nothing
      , title: joinWith "\n" ([ "Started " <> fullText tz a.startedAt, "Last sign of life " <> fullText tz life ] <> (if done && end > a.startedAt then [ "Ended " <> fullText tz end ] else []))
      }
      where
      done = isFinished a
      life = foldl max a.startedAt (catMaybes [ a.lastAt, a.stepAt, a.stateAt ])
      end = fromMaybe (finishTime a) a.endedAt

-- | The card's step line: the agent's own last words, with how long ago it said them when it set them by hand
-- | ("On the last thing · set 1h 20m ago"), so a stale claim shows. An automatic step's age is the sentence's "last step".
-- | A step's mark in the opened card's Steps list: ticked ✓ (green), never ticked on a finished row "not reported" (a warn
-- | dash with the words, msgs #761-#762), else an open circle (still to do).
stepMark :: forall r. { done :: Boolean, missed :: Boolean | r } -> { glyph :: String, label :: String, cls :: String }
stepMark = stepMarkNow false

-- | Issue #434 (#1984: "We have nothing that indicates something is currently in progress"): the step it is on now
-- | (currentStep) gets a third mark, "in progress", drawn as a turning ring by the CSS (a still one with reduced motion).
-- | So ✓ only ever means done, ○ waiting.
stepMarkNow :: forall r. Boolean -> { done :: Boolean, missed :: Boolean | r } -> { glyph :: String, label :: String, cls :: String }
stepMarkNow now st
  | st.done = { glyph: "✓", label: "done", cls: "done" }
  | st.missed = { glyph: "–", label: "not reported", cls: "missed" }
  | now = { glyph: "", label: "in progress", cls: "now" }
  | otherwise = { glyph: "○", label: "waiting", cls: "" }

-- | The step a live worker is on: its first unticked one, while it runs (or waits on its own tests or jobs). Nothing for a
-- | finished, queued or paused row, or one with every step ticked.
currentStep :: Agent -> Maybe Int
currentStep a
  | a.state == "running" || a.state == "waiting" = findIndex (not <<< _.done) a.steps
  | otherwise = Nothing

-- | Issue #434: why the coordinator sent this finished worker back, and when ("Sent back 2:14 PM: CI failed on lint").
sentBackLine :: Number -> Number -> Agent -> Maybe String
sentBackLine tz now a = a.sentBack <#> \sb -> "Sent back by Claude " <> clockAt tz now sb.at <> (if sb.why == "" then "" else ": " <> sb.why)

stepLine :: Number -> Number -> Agent -> String -> String
stepLine tz now a s = s <> maybe "" (\t -> " · set " <> atText tz now t) a.stepAt

-- | The step line in its parts (to-do #932: at 390 px Huge "just now" broke over two lines): the agent's words, then the
-- | time parts ("set 10:12 AM", "just now"), each drawn so it never breaks inside.
stepParts :: Number -> Number -> Agent -> String -> { text :: String, times :: Array String }
stepParts tz now a s = { text: s, times: maybe [] (\t -> [ "set " <> clockAt tz now t, ago (now - t) ]) a.stepAt }

-- | Identical waits folded (to-do #405: ten "Wait/Block until main CI done" rows from three workers on one GitHub run):
-- | the rows of one group whose `wait` key is the same are one Fold, led by the first in the list's order; `same` are the
-- | others. A row with no wait key is a Fold of its own.
type Fold = { lead :: Agent, same :: Array Agent }

folds :: Array Agent -> Array Fold
folds = foldl add []
  where
  add acc a = case a.wait of
    Just w | isJob a -> case findIndex (\f -> (_.key <$> f.lead.wait) == Just w.key) acc of
      Just i -> fromMaybe acc (modifyAt i (\f -> f { same = snoc f.same a }) acc)
      Nothing -> snoc acc { lead: a, same: [] }
    _ -> snoc acc { lead: a, same: [] }

-- | A Now group as drawn (to-do #405: "background jobs show under the worker that started them"): each top Fold with the
-- | job Folds its agent started right under it (`kids`). A job Fold goes under its agent when that agent is listed in Now
-- | (any group) and the job does not need him itself (one that waits on his OK stays a top row, first under Working). `rows`: the Now rows the
-- | filters leave, in order.
type Entry = { fold :: Fold, kids :: Array Fold }

-- | msg #1824: Finished is drawn the same way, as group "finished" (its jobs under their finished agent).
tree :: Array Agent -> String -> Array Entry
tree rows g = map (\f -> { fold: f, kids: if isJob f.lead then [] else filter (\k -> map _.id (owner k) == Just f.lead.id) all }) (filter (\f -> owner f == Nothing) (byGroup g))
  where
  byGroup x = folds (inGroup x rows)
  all = concatMap byGroup (nub (map fst groups <> [ g ]))
  owner f
    | not (isJob f.lead) || f.lead.show.group == "look" = Nothing
    | otherwise = f.lead.parent >>= \pid -> find (\x -> not (isJob x) && (x.id == pid || x.aka == Just pid)) rows

-- | The row ids of a Now list in screen order (the cursor walks them): each top row, then its kids.
-- | A folded agent's quiet jobs are left out (msg #806); its loud ones stay.
treeIds :: WorkView -> Array Agent -> Array String
treeIds v rows = concatMap (\(Tuple g _) -> concatMap (\e -> [ e.fold.lead.id ] <> map (_.lead.id) (shownKids v e)) (tree rows g)) groups

-- | An entry's job rows as drawn: all of them, or only the loud ones while its fold is shut.
shownKids :: WorkView -> Entry -> Array Fold
shownKids v e = if not (null e.kids) && jobsFolded v e.fold.lead.id (length e.kids) then (jobsFold e.kids).loud else e.kids

-- | A Fold's title: the row's own label, or "3 waits on GitHub run 4924… (o/r) — <its newest output line>" (none yet:
-- | "no output yet").
foldTitle :: Fold -> String
foldTitle f
  | null f.same = f.lead.label
  | otherwise = show (1 + length f.same) <> " waits on " <> maybe "the same thing" _.on f.lead.wait <> " — " <> reason
      where
      newest = sortBy (\a b -> compare (fromMaybe 0.0 b.lastAt) (fromMaybe 0.0 a.lastAt)) (filter (\a -> not (null a.tail)) ([ f.lead ] <> f.same))
      reason = fromMaybe "no output yet" (uncons newest >>= \x -> last x.head.tail)

-- | Story #282 (#1473: "an outer thing, which is the ticket being worked on, and then the agents would live under that,
-- | and then jobs would live under the agents still"): the to-do or story a row works on. `key` ("todo:41",
-- | "story:o/r#282", lowercased) is the card and its fold; `num` the to-do's or story's number; `todos` the to-do numbers
-- | the card lists (a to-do ticket: its first and the rest its brief named; a story: the to-dos lifted into it).
-- | Story #359: kind "jira" ("jira:PROJ-126", ref the key, num 0) for agents on Jira tickets.
type Ticket = { key :: String, kind :: String, ref :: String, num :: Int, todos :: Array Int }

todoTicket :: Int -> Array Int -> Ticket
todoTicket n more = { key: "todo:" <> show n, kind: "todo", ref: "#" <> show n, num: n, todos: nub ([ n ] <> more) }

-- | A Jira ticket; the key uppercased once here, so cards compare keys with ==.
jiraTicket :: String -> Array Int -> Ticket
jiraTicket k more = { key: "jira:" <> S.toUpper k, kind: "jira", ref: S.toUpper k, num: 0, todos: nub more }

-- | "owner/repo#12" as a story ticket (the shape only, as the bridge's storyRef), else Nothing.
storyTicket :: String -> Maybe Ticket
storyTicket r = case S.lastIndexOf (Pattern "#") r of
  Just i
    | i > 0
    , contains (Pattern "/") (S.take i r)
    , Just n <- Int.fromString (S.drop (i + 1) r)
    , n > 0 -> Just { key: "story:" <> toLower r, kind: "story", ref: r, num: n, todos: [] }
  _ -> Nothing

-- | The ticket a row is on (docs/plans/2026-12-18-work-by-ticket.md, section 1), first match wins: its own story; its own
-- | to-dos (the brief's), else the open to-do whose worker it is (`work.agent`, by id or aka: the Stories panel's rule),
-- | lifted to that to-do's story; its own Jira key (story #359: a brief's "Ticket: KEY" line, or a key its label starts
-- | with); that to-do lifted to its Jira key (its Jira ext, or a key its title starts with); that to-do; else the agent
-- | that started it (a job's agent, a helper's worker; by id or aka, at most 4 hops, cycle-safe). So a story and its
-- | to-dos are one card, and agents and to-dos with one Jira key are one card. `rows`: every loaded row (Finished too,
-- | so a helper whose worker just finished still finds its ticket). `jira`: a Jira host is known (jiraKnown); without
-- | one a title's leading key is not read (only a brief's Ticket line), so "UTF-8 cleanup" never becomes a card.
ticketIn :: Boolean -> Array Agent -> Array Todo -> Agent -> Maybe Ticket
ticketIn jira rows todos a0 = walk 0 [] a0
  where
  walk :: Int -> Array String -> Agent -> Maybe Ticket
  walk n seen a
    | n > 4 || elem a.id seen = Nothing
    | Just t <- a.story >>= storyTicket = Just t
    | otherwise =
        let
          td = todoT a
          lifted = td >>= \t -> (todoOf t.num >>= _.story >>= storyTicket) <#> _ { todos = t.todos }
          own = agentJiraKey (jira && a.parent == Nothing) a -- a helper's label never splits it from its worker's card (its brief line still counts)
          viaTodo = td >>= \t -> todoOf t.num >>= todoJiraKey jira <#> \k -> jiraTicket k t.todos
        in
          case lifted, own of
            Just s, _ -> Just s
            Nothing, Just k -> Just (jiraTicket k (maybe [] _.todos td))
            _, _ -> case viaTodo <|> td of
              Just t -> Just t
              Nothing -> a.parent >>= (\pid -> find (\x -> x.id == pid || x.aka == Just pid) rows) >>= walk (n + 1) (snoc seen a.id)
  todoT a
    | Just x <- uncons a.todos = Just (todoTicket x.head x.tail)
    | Just t <- find (\x -> not x.done && maybe false (\w -> w.agent == a.id || Just w.agent == a.aka) x.work) todos = Just (todoTicket t.id [])
    | otherwise = Nothing
  todoOf n = find (\x -> x.id == n) todos

-- | ticketIn with no Jira host known (a brief's Ticket line still counts).
ticketOf :: Array Agent -> Array Todo -> Agent -> Maybe Ticket
ticketOf = ticketIn false

-- | A Jira host is known: the Jira poll names one, or a to-do is a Jira ticket's row (issue:jira:<host>/KEY).
jiraKnown :: Maybe String -> Array Todo -> Boolean
jiraKnown host todos = isJust host || any (isJust <<< jiraExtHost) todos

-- | A ticket's name and its title from the to-do and story lists: "To-do #41" and "Fix the tick", "Story #282" and its
-- | title; no title when the list does not hold it.
ticketName :: Ticket -> String
ticketName t = case t.kind of
  "jira" -> t.ref
  "story" -> "Story #" <> show t.num
  _ -> "To-do #" <> show t.num

-- | A Jira card's title (story #359): the Jira poll's summary of its key, else the title (without the key) of the first
-- | of its to-dos that carries that key (pass the card's to-dos: `t { todos = card.todos }`).
ticketTitle :: Array Todo -> Array Story -> Array JiraRow -> Ticket -> Maybe String
ticketTitle todos stories rows t = case t.kind of
  "story" -> _.title <$> find (\s -> toLower s.ref == toLower t.ref) stories
  "jira" -> (_.summary <$> find (\r -> S.toUpper r.key == t.ref) rows) <|> (uncons (keyed todos t) >>= \x -> nonEmpty (dropLeadingKey x.head.title))
  _ -> _.title <$> find (\x -> x.id == t.num) todos
  where
  nonEmpty x = if trim x == "" then Nothing else Just x

-- | A Jira card's link (story #359): the poll's url for its key, else a page on the host its own Jira to-do names, else
-- | on the poll's host, else on the host any Jira ticket's to-do names; Nothing for other tickets or when no host is known (the key is then plain text).
ticketLink :: Maybe String -> Array JiraRow -> Array Todo -> Ticket -> Maybe String
ticketLink host rows todos t
  | t.kind == "jira" = (find (\r -> S.toUpper r.key == t.ref) rows >>= \r -> safeLink r.url) <|> ticketUrl (first (mapMaybe jiraExtHost (keyed todos t)) <|> host <|> first (mapMaybe jiraExtHost todos)) t.ref
  | otherwise = Nothing

first :: forall a. Array a -> Maybe a
first xs = uncons xs <#> _.head

-- | A Jira card's to-dos that carry its key (in the card's order).
keyed :: Array Todo -> Ticket -> Array Todo
keyed todos t = mapMaybe (\n -> find (\y -> y.id == n && todoJiraKey true y == Just t.ref) todos) t.todos

-- | A Now group's entries as ticket cards (`ticket` Nothing: Other), each in the order of its first entry (one holding a
-- | row that needs him comes first, as inGroup puts those first). `todos`: every to-do number its entries named.
-- | `key`: the ticket's key; for rows on no ticket "" (Now's one Other card) or Finished's "agent:<id>" (finishedCards).
type Card = { key :: String, ticket :: Maybe Ticket, entries :: Array Entry, todos :: Array Int }

ticketCards :: (Agent -> Maybe Ticket) -> Array Entry -> Array Card
ticketCards tk es = A.sortWith urgency (otherLast (cardsBy tk (const "") es))
  where
  -- issue #435 (UI review: the stuck card was last, below the fold): a card that needs him, then a stuck one, first;
  -- the rest keep their order (sortWith is stable)
  urgency c = case _.why <$> cardCause 0.0 0.0 c of
    Just "needs-you" -> 0
    Just "stuck" -> 1
    _ -> 2
  -- the UI review: the rows with no ticket come after the cards, unless one of them needs him
  otherLast cs = filter (not <<< plainOther) cs <> filter plainOther cs
  plainOther c = c.ticket == Nothing && not (any (\e -> e.fold.lead.show.group == "look") c.entries)

-- | To-do #2269 ("I have to scroll down to see any wip"): on a phone the rows on no to-do or story (the coordinator's
-- | waits and installs) are one folded "Background jobs" line. A card on no ticket holding a row that needs him is
-- | never folded away (it stays first, as ticketCards puts it).
backgroundCard :: Card -> Boolean
backgroundCard c = c.ticket == Nothing && not (any (\e -> e.fold.lead.show.group == "look") c.entries)

-- | To-do #2269: a phone's cards in a Now group: the work on to-dos, stories and tickets first, the background card
-- | last, so the running workers are on the first screen. A wider screen keeps ticketCards' order.
phoneCards :: Array Card -> Array Card
phoneCards cs = filter (not <<< backgroundCard) cs <> filter backgroundCard cs

-- | The folded background line: its name, how many rows it holds, and what is wrong in it ("1 stuck · 1 failed"), so
-- | a fold never hides trouble silently.
type BackgroundLine = { name :: String, n :: Int, alert :: Maybe String }

backgroundLine :: Card -> BackgroundLine
backgroundLine c =
  let
    rs = cardRows c
    stuck = length (filter (\a -> a.show.kind == "stalled") rs)
    bad = length (filter (\a -> a.show.kind /= "stalled" && failedJob a) rs)
    parts = (if stuck > 0 then [ show stuck <> " stuck" ] else []) <> (if bad > 0 then [ show bad <> " failed" ] else [])
  in
    { name: if all isJob rs then "Background jobs" else "No to-do or story"
    , n: length rs
    , alert: if null parts then Nothing else Just (joinWith " · " parts)
    }

-- | Story #460 (AC2): a to-do whose parts are under way (views/parts.mjs jobPartsWorking) is a card under Working even
-- | while no agent runs on it (between parts), so it never leaves and comes back. Its key is the one its agents' card
-- | would have (its story's, else its own), and one already drawn (`keys`: Now's card keys) is not drawn twice.
partCards :: Array Todo -> Array String -> Array Card
partCards todos keys = A.nubByEq (\a b -> a.key == b.key) (filter (\c -> not (elem c.key keys)) (map card (filter (_.jobParts.working) todos)))
  where
  card t =
    let
      tk = fromMaybe (todoTicket t.id []) (t.story >>= storyTicket <#> _ { todos = [ t.id ] })
    in
      { key: tk.key, ticket: Just tk, entries: [], todos: [ t.id ] }

-- | Work › Finished's cards (msg #1824: "the Work>Finished column is not organized by story the same way it is in Now.
-- | It's just a mess of agents/jobs/etc"): Now's ticket cards, in the order of their newest row (the rows come newest
-- | finish first), so the newest work is on top. Rows on no ticket are not one Other card at the end (a history would
-- | bury today's under last week's): each agent and the helpers it started (by id or aka, at most 4 deep) are one group,
-- | "agent:<the starting agent's id>", where its newest row is.
finishedCards :: (Agent -> Maybe Ticket) -> Array Entry -> Array Card
finishedCards tk es = cardsBy tk (\e -> "agent:" <> rootOf e) es
  where
  rootOf = up 0 []
  up n seen e = case e.fold.lead.parent >>= \p -> find (\x -> x.fold.lead.id /= e.fold.lead.id && (x.fold.lead.id == p || x.fold.lead.aka == Just p)) es of
    Just x | n < 4 && not (elem x.fold.lead.id seen) -> up (n + 1) (snoc seen e.fold.lead.id) x
    _ -> e.fold.lead.id

-- | The cards both lists share: entries with one key in one card, in the order of its first entry; each card's entries
-- | parent first. `other`: the key of an entry on no ticket.
cardsBy :: (Agent -> Maybe Ticket) -> (Entry -> String) -> Array Entry -> Array Card
cardsBy tk other es = map (\c -> c { entries = parentFirst c.entries, todos = sort c.todos }) (foldl add [] es)
  where
  add acc e =
    let
      t = tk e.fold.lead
      k = maybe (other e) _.key t
    in
      case findIndex (\c -> c.key == k) acc of
        Just i -> fromMaybe acc (modifyAt i (\c -> c { entries = snoc c.entries e, todos = nub (c.todos <> maybe [] _.todos t) }) acc)
        Nothing -> snoc acc { key: k, ticket: t, entries: [ e ], todos: maybe [] _.todos t }

-- | A card's entries in reading order: a row that needs him first (as inGroup puts it), then each agent followed by the
-- | helpers it started (by id or aka, at most 4 deep), so a worker reads above its reviewer. A row a cycle would lose is
-- | kept, last; none is drawn twice.
parentFirst :: Array Entry -> Array Entry
parentFirst es = nubByEq (\x y -> x.fold.lead.id == y.fold.lead.id) (looks <> concatMap (walk 0) roots <> rest)
  where
  isLook e = e.fold.lead.show.group == "look"
  looks = filter isLook es
  rest = filter (not <<< isLook) es
  names e = catMaybes [ Just e.fold.lead.id, e.fold.lead.aka ]
  startedBy' x e = x.fold.lead.id /= e.fold.lead.id && maybe false (\p -> elem p (names e)) x.fold.lead.parent
  roots = filter (\x -> not (any (startedBy' x) rest)) rest
  walk n e = [ e ] <> (if n >= 4 then [] else concatMap (walk (n + 1)) (filter (\x -> startedBy' x e) rest))

-- | An entry drawn as a helper of another agent in the same card (the UI review: "I cannot tell which agent started
-- | which agent"): its lead's parent is the lead of another entry there (by id or aka).
isHelper :: Card -> Entry -> Boolean
isHelper c e = case e.fold.lead.parent of
  Just p -> any (\x -> x.fold.lead.id /= e.fold.lead.id && (x.fold.lead.id == p || x.fold.lead.aka == Just p)) c.entries
  Nothing -> false

-- | Every row a card draws (its agents, their jobs, folded waits too).
cardRows :: Card -> Array Agent
cardRows c = concatMap (\e -> concatMap (\f -> [ f.lead ] <> f.same) ([ e.fold ] <> e.kids)) c.entries

-- | "2 agents · 3 jobs" (zero parts left out); Nothing for a card of one row (its header stays one line).
cardCount :: Card -> Maybe String
cardCount c =
  if length rs <= 1 then Nothing
  else Just (joinWith " · " (catMaybes [ part "agent" (length (filter (\a -> not (isJob a) && not (isHelperRow a)) rs)), part "helper" (length (filter isHelperRow rs)), part "job" (length (filter isJob rs)) ]))
  where
  rs = cardRows c
  part w n = if n == 0 then Nothing else Just (show n <> " " <> w <> (if n == 1 then "" else "s"))

-- | The card's loudest state, worded (never colour alone): a row that needs him, else a stuck one; else none (the group
-- | heading already says Working, Paused or Queued). The word of cardCause.
cardState :: Card -> Maybe { text :: String, tone :: String }
cardState c = (\x -> { text: x.word, tone: x.tone }) <$> cardCause 0.0 0.0 c

-- | Issue #435 (#1986: "there's no reply at the top level for the story, even though the story is the one that says
-- | stuck"): the card's state and the row that causes it, for its header ("Stuck: job Start isolated stack… · quiet
-- | 22m", a link to that row) and its own Reply (`why` is the reply's word). First match wins:
-- |   Needs you  a row that needs him (group "look")
-- |   Stuck      an agent's own stall (no tool call, step or commit for 20 m), or a quiet job whose agent is not active
-- |              (not green: it is itself waiting or quiet) or that has no agent in the card, or a job the Work check
-- |              marked (dead, past its deadline). A quiet job under a green agent only greys its own row (#1986: the
-- |              agent made 2 commits while the card said Stuck); a service never makes anything Stuck (#1988).
-- |   Failed     a failed job
-- |   Waiting    no agent in the card is active and one waits ("Waiting: agent Build it · on main CI")
cardCause :: Number -> Number -> Card -> Maybe Cause
cardCause tz now c =
  (cause "Needs you" "needs-you" "orange" plain <$> find (\a -> a.show.group == "look") rs)
    <|> (cause "Stuck" "stuck" "red" quiet <$> A.head (concatMap stuckAgents c.entries <> concatMap stuckJobs c.entries))
    <|> (cause "Failed" "failed" "red" plain <$> find failedJob rs)
    <|> (if any active agents then Nothing else cause "Waiting" "waiting" "grey" waitWhat <$> find (\a -> a.show.kind == "waiting") agents)
  where
  rs = cardRows c
  agents = filter (not <<< isJob) rs
  active a = a.show.tone == "green" && not (isFinished a)
  stalled a = a.show.kind == "stalled" && a.worker /= "service"
  own f = [ f.lead ] <> f.same
  stuckAgents e = filter (\a -> stalled a && not (isJob a)) (own e.fold)
  -- a job that leads its entry has no agent above it in this card; one under an agent counts while that agent is not active
  stuckJobs e = filter (\a -> stalled a && isJob a) (own e.fold) <> filter (\a -> stalled a && (isJust a.check || not (active e.fold.lead))) (concatMap own e.kids)
  cut t = if S.length t > 32 then trim (S.take 31 t) <> "…" else t
  name a = kindOf a <> " " <> cut a.label
  plain _ = ""
  quiet a = maybe "" (\t -> "quiet " <> span (now - t)) a.lastAt
  -- the first part of its own line ("Waiting on main CI" → "on main CI"), its tokens filled
  waitWhat a =
    let
      first = fromMaybe "" (A.head (split (Pattern " · ") (line tz now a)))
    in
      fromMaybe first (stripPrefix (Pattern "Waiting ") first)
  cause word why tone detailOf a = let d = detailOf a in { word, why, tone, row: a, detail: d, what: name a <> (if d == "" then "" else " · " <> d) }

-- | what: "job Start isolated stack… · quiet 22m"; detail: the part after the row's name ("quiet 22m", "on CI", "").
type Cause = { word :: String, why :: String, tone :: String, row :: Agent, what :: String, detail :: String }

-- | Issue #435: an agent's newest commit in its worktree, on its card ("Last commit 4m ago: Board: card cause").
commitLine :: Number -> Agent -> Maybe String
commitLine now a = a.commit <#> \k -> "Last commit " <> ago (now - k.at) <> (if k.subject == "" then "" else ": " <> k.subject)

-- | The other to-dos a card names after its own: a to-do card's "+ #42", a story card's "To-dos #41, #42".
cardExtra :: Card -> Maybe String
cardExtra c = case c.ticket of
  Nothing -> Nothing
  Just t ->
    let
      nums = if t.kind == "todo" then filter (_ /= t.num) c.todos else c.todos -- a story or Jira card lists them all
      list = joinWith ", " (map (\n -> "#" <> show n) nums)
    in
      if null nums then Nothing
      else if t.kind == "todo" then Just ("+ " <> list)
      else Just ((if length nums == 1 then "To-do " else "To-dos ") <> list)

-- | board.workTicketFolds (the same "+key" / "-key" lines as workJobFolds): a card is open unless he folded it.
ticketFolded :: WorkView -> String -> Boolean
ticketFolded v k = elem ("-" <> k) v.ticketFolds || (elem "*" v.ticketFolds && not (elem ("+" <> k) v.ticketFolds))

-- | msg #1840 ("All the ones in finished should be collapsed by default"): Finished's cards as folds, every card folded
-- | ("*", never saved) but the ones he opened this session.
finishedFolds :: WorkView -> WorkView
finishedFolds v = v { ticketFolds = [ "*" ] <> map ("+" <> _) v.finishedOpen }

toggleFinishedOpen :: String -> Array String -> Array String
toggleFinishedOpen k ks = if elem k ks then filter (_ /= k) ks else takeEnd 200 (snoc ks k)

toggleTicketFold :: String -> WorkView -> Array String
toggleTicketFold k v = takeEnd 200 (filter (\x -> x /= "+" <> k && x /= "-" <> k) v.ticketFolds <> (if ticketFolded v k then [] else [ "-" <> k ]))

-- | A card's entries as drawn: all of them, or while folded only the loud ones (they never hide).
cardEntries :: WorkView -> Card -> Array Entry
cardEntries v c = case c.ticket of
  Just t | ticketFolded v t.key -> filter loud c.entries
  _ -> c.entries
  where
  -- what a fold never hides (the review of story #282): a row that needs him, a stuck one, a failed one, or an agent
  -- whose own jobs hold one (jobsFold's loud rows)
  noisy a = kept a || failedJob a
  loud e = any noisy ([ e.fold.lead ] <> e.fold.same) || not (null (jobsFold e.kids).loud)

-- | The row ids of a Now list in screen order with its ticket cards (the cursor walks them): a folded card's agents are
-- | left out, as a folded agent's quiet jobs are.
workIds :: WorkView -> (Agent -> Maybe Ticket) -> Array Agent -> Array String
workIds v tk rows = concatMap (\(Tuple g _) -> cardIds v (ticketCards tk (tree rows g))) groups

-- | The row ids of Finished in screen order (finishedCards), the same way.
finishedIds :: WorkView -> (Agent -> Maybe Ticket) -> Array Agent -> Array String
finishedIds v tk rows = cardIds v (finishedCards tk (tree rows "finished"))

cardIds :: WorkView -> Array Card -> Array String
cardIds v = concatMap (\c -> concatMap (\e -> [ e.fold.lead.id ] <> map (_.lead.id) (shownKids v e)) (cardEntries v c))
