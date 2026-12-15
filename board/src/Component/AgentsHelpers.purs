-- | The Agents panel's pure logic (the web twin of web/agents.js): merging a page, the order, the groups, the sentence
-- | with its time tokens filled.
module Component.AgentsHelpers
  ( groups
  , icon
  , merge
  , order
  , nowRows
  , finishedRows
  , finishedMatch
  , inGroup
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
  ) where

import Prelude

import Bridge.Types.Agent (Agent, AgentsPage, finishTime, isFinished)
import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo, Wait(..))
import Control.Alt ((<|>))
import Data.String as S
import Data.Array (all, any, catMaybes, concatMap, foldl, dropWhile, elem, filter, find, findIndex, fromFoldable, last, length, mapMaybe, mapWithIndex, modifyAt, nub, null, snoc, sortBy, takeEnd, uncons)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), Replacement(..), contains, joinWith, replaceAll, split, stripPrefix, toLower, trim)
import Data.String.CodeUnits (toCharArray)
import Data.String.CodeUnits as SCU
import Data.Tuple (Tuple(..))
import Utils.Time (ago, clock, dayText, finishedText, fullText, span)

-- | Now's three headed groups, in order (empty ones hidden).
groups :: Array (Tuple String String)
groups = [ Tuple "look" "Needs a look", Tuple "working" "Working", Tuple "idle" "Not started" ]

-- | The Work lane's rows: system jobs (the Roundhouse's own plumbing) only when "Show system jobs" is on, so the
-- | counts leave them out too.
workRows :: Boolean -> Array Agent -> Array Agent
workRows showSystem = if showSystem then identity else filter (not <<< _.system)

-- | What the Work lane shows (2026-12-11, "I should be able to hide services"; designed by Fable): the kinds turned
-- | off (board.workKindsOff; none: all shown), the hidden labels (board.workHidden: "Hide rows like this", keyed by
-- | hideKey) and whether the hidden rows are shown for now (not kept).
-- | `jobFolds` (msg #806, board.workJobFolds): the agents whose Job rows he folded ("-id") or unfolded ("+id") by hand.
type WorkView = { kindsOff :: Array String, hidden :: Array String, reveal :: Boolean, jobFolds :: Array String }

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
  summary = show n <> (if n == 1 then " job running" else " jobs running") <> maybe "" (\x -> (if n == 1 then " · " else " · newest: ") <> x.head.label) newest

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
workerTag :: String -> String
workerTag = case _ of
  "job" -> "Job"
  "service" -> "Service"
  "workflow" -> "Workflow"
  _ -> "Agent"

-- | A Job or Workflow row (not an agent): one line until opened.
isJob :: Agent -> Boolean
isJob a = a.worker /= "agent"

-- | A Job or Workflow row's short status, on its one line: "running · 4m" (elapsed; a Service: "running · up 1h 10m"),
-- | else "done", "failed" or "stopped" with its exit code when it has one ("failed · exit 3").
jobStatus :: Number -> Agent -> String
jobStatus now a
  | a.show.group /= "finished" = "running · " <> (if a.worker == "service" then "up " else "") <> span (now - a.startedAt) <> (if a.show.kind == "long" then " · may be stuck" else if a.show.kind == "stalled" then " · stuck" else "")
  | otherwise = word <> maybe "" (\e -> " · exit " <> show e) a.exit <> maybe "" (\w -> " · " <> w) a.ended <> maybe "" (\r -> " · ran " <> r) (times 0.0 now a).ran
      where
      word = case a.show.kind of
        "failed" -> "failed"
        "stopped" -> "stopped"
        "quiet" -> "stopped"
        _ -> "done"

-- | A failed job's last output line (the one time it matters on the closed row), else nothing.
jobFailLine :: Agent -> Maybe String
jobFailLine a = if a.show.kind == "failed" then filter (_ /= "") a.tail # last else Nothing

-- | One glyph per kind (never colour alone); the tone class colours it.
icon :: String -> String
icon = case _ of
  "stalled" -> "⏳"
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
      hay = [ a.label, a.id ] <> catMaybes [ a.report, a.worktree, a.branch, a.change, _.ref <$> c, _.title <$> c ]

nowRows :: Array Agent -> Array Agent
nowRows = filter (not <<< isFinished)

finishedRows :: Array Agent -> Array Agent
finishedRows = filter isFinished

inGroup :: String -> Array Agent -> Array Agent
inGroup g = filter (\a -> a.show.group == g)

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
    , Tuple "when" (let t = finishTime a in if t > 0.0 then Just (finishedText tz now t) else Nothing)
    , Tuple "ship" (finishedText tz now <$> a.shipAt)
    , Tuple "stall" (clock tz <$> a.stallSince)
    , Tuple "tick" ((\t -> span (now - t)) <$> a.tickAt)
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

-- | A time he can check against the clock, then how long ago (2026-12-11: "I would rather see a timestamp there
-- | … we could put both"): "4:04 PM · 1m ago", "Yesterday 9:10 PM · 7h 02m ago".
atText :: Number -> Number -> Number -> String
atText tz now t = (\d -> if d == "Today" then "" else d <> " ") (dayText tz now t) <> clock tz t <> " · " <> ago (now - t)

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
      { started: (\d -> if d == "Today" then "" else d <> " ") (dayText tz now a.startedAt) <> clock tz a.startedAt
      , quiet: if done then Nothing else (\q -> "since " <> (\d -> if d == "Today" then "" else d <> " ") (dayText tz now q) <> clock tz q <> " · " <> span (now - q)) <$> a.quietSince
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
stepMark st
  | st.done = { glyph: "✓", label: "done", cls: "done" }
  | st.missed = { glyph: "–", label: "not reported", cls: "missed" }
  | otherwise = { glyph: "○", label: "not done", cls: "" }

stepLine :: Number -> Number -> Agent -> String -> String
stepLine tz now a s = s <> maybe "" (\t -> " · set " <> atText tz now t) a.stepAt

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
-- | (any group) and the job does not need a look itself (a stuck job stays up in Needs a look). `rows`: the Now rows the
-- | filters leave, in order.
type Entry = { fold :: Fold, kids :: Array Fold }

tree :: Array Agent -> String -> Array Entry
tree rows g = map (\f -> { fold: f, kids: if isJob f.lead then [] else filter (\k -> map _.id (owner k) == Just f.lead.id) all }) (filter (\f -> owner f == Nothing) (byGroup g))
  where
  byGroup x = folds (inGroup x rows)
  all = concatMap (\(Tuple x _) -> byGroup x) groups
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
