-- | Work's Now list as slim lines (to-do #3293), and what each line says. To-do #3324 ("I do like the view though, it's one
-- | line ... It's just I expected it to be a story, and I expected that when I click into it, I still see agents and steps"):
-- | a line is a piece of work, its story or to-do; the agents on it are inside, their steps and helpers in them. The
-- | drawing is AgentsPanel's.
-- |
-- | A line: its state's icon, its title, a problem in words (only while there is one), how many agents or helpers it has,
-- | how far it is ("3 of 5": the steps of all its agents), and for how long it has run.
module Component.WorkRows
  ( Line(..)
  , cardLines
  , nested
  , helperCount
  , Work
  , NowWork
  , nowWork
  , workKey
  , agentCount
  , leadIds
  , rowsIn
  , workIds
  , workAlert
  , workLead
  , workProgress
  , workAge
  , workWho
  , spokenWork
  , Alert
  , lineAlert
  , Progress
  , progress
  , stateWord
  , doing
  , runFor
  , spoken
  , isOpenKey
  , toggleKey
  , agentOpen
  , toggleAgent
  , toggleWork
  , revealAgent
  , expandKeys
  , toggleExpand
  , isExpanded
  , openIds
  ) where

import Prelude

import Bridge.Types.Agent (Agent, finishTime, isFinished)
import Component.AgentsHelpers (Card, Entry, Ticket, groups, iconLabel, isHelper, isJob, jobAbout, jobStatus, stopAsked, ticketCards, tree)
import Control.Alt ((<|>))
import Data.Array (any, catMaybes, concatMap, delete, elem, filter, find, foldl, head, length, mapWithIndex, nub, null, sortWith)
import Data.Foldable (sum)
import Data.Int (round)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (joinWith, toLower, trim)
import Data.String as S
import Data.Tuple (Tuple(..))
import Utils.Time (ago, span)

-- | A running job and the helpers it started, each a line of its own once the job is opened.
newtype Line = Line { entry :: Entry, helpers :: Array Line }

-- | A card's jobs: every entry no other entry of the card started, with its helpers (and theirs) under it.
cardLines :: Card -> Array Line
cardLines c = roots <> map (\e -> Line { entry: e, helpers: [] }) (filter (\e -> not (elem (idOf e) reached)) c.entries)
  where
  idOf e = e.fold.lead.id
  roots = map (go 0) (filter (not <<< isHelper c) c.entries)
  reached = concatMap (\r -> map (\(Line l) -> idOf l.entry) ([ r ] <> nested r)) roots -- two rows that name each other as parent are still drawn

  go :: Int -> Entry -> Line
  go n e = Line { entry: e, helpers: if n >= 4 then [] else map (go (n + 1)) (filter (startedBy e) c.entries) }
  startedBy e x = x.fold.lead.id /= e.fold.lead.id && maybe false (\p -> p == e.fold.lead.id || Just p == e.fold.lead.aka) x.fold.lead.parent

nested :: Line -> Array Line
nested (Line l) = concatMap (\h -> [ h ] <> nested h) l.helpers

-- | How many helpers a job has: agents, never its background jobs (one of those that waits on him is a line under it too).
helperCount :: Line -> Int
helperCount l = length (filter (\(Line h) -> not (isJob h.entry.fold.lead)) (nested l))

-- | One line of Now: a story, a to-do or a Jira ticket with everything on it (`agents` at work or held back, `ended` ones
-- | that just failed, `jobs` whose agent is gone), or an agent on none. `group`: where it is drawn ("failed": only just
-- | failed agents).
type Work = { group :: String, ticket :: Maybe Ticket, card :: Card, agents :: Array Line, ended :: Array Line, jobs :: Array Line }

-- | Now as drawn: the lines, and the background jobs that are on no agent's story (each with its ticket, when known).
type NowWork = { work :: Array Work, background :: Array Line }

-- | A ticket is one line wherever its agents stand (one working and one paused are both in it), in its first group. In a
-- | group the lines with something wrong come first, the others keep their places. `failed`: the agents that just failed;
-- | `parts`: the cards of to-dos between two parts' agents (AgentsHelpers.partCards), given the keys already drawn.
nowWork :: Number -> (Agent -> Maybe Ticket) -> Array Agent -> Array Agent -> (Array String -> Array Card) -> NowWork
nowWork now tk rows failed parts = { work: filter (\w -> w.group == "failed") sorted <> filter (\w -> w.group /= "failed") sorted, background }
  where
  cards = concatMap (\(Tuple g _) -> map (\c -> { g, c }) (ticketCards tk (tree rows g))) groups
  ticketed = foldl join' [] (filter (\x -> isJust x.c.ticket) cards)
  join' acc x = if any (\y -> y.c.key == x.c.key) acc then map (\y -> if y.c.key == x.c.key then y { c = y.c { entries = y.c.entries <> x.c.entries, todos = nub (y.c.todos <> x.c.todos) } } else y) acc else acc <> [ x ]
  loose = concatMap (\x -> map (\l -> { g: x.g, l }) (cardLines x.c)) (filter (\x -> not (isJust x.c.ticket)) cards)
  isJobLine (Line l) = isJob l.entry.fold.lead
  onTicket = map (\x -> let ls = cardLines x.c in { group: x.g, ticket: x.c.ticket, card: x.c, agents: filter (not <<< isJobLine) ls, ended: [], jobs: filter isJobLine ls }) ticketed
  -- a background job alone on a story is no line of its own: the lines are the agents' work
  drawn = filter (\w -> not (null w.agents)) onTicket
    <> map (\x -> { group: x.g, ticket: Nothing, card: { key: "", ticket: Nothing, entries: map (\(Line y) -> y.entry) ([ x.l ] <> nested x.l), todos: [] }, agents: [ x.l ], ended: [], jobs: [] }) (filter (\x -> not (isJobLine x.l)) loose)
  between = map (\c -> { group: "working", ticket: c.ticket, card: c, agents: [], ended: [], jobs: [] }) (parts (map _.card.key drawn))
  background = concatMap _.jobs (filter (\w -> null w.agents) onTicket) <> map _.l (filter (\x -> isJobLine x.l) loose)
  all' = foldl fail (drawn <> between) failed
  fail acc a =
    let
      t = tk a
      key = maybe "" _.key t
      l = Line { entry: { fold: { lead: a, same: [] }, kids: [] }, helpers: [] }
    in
      if key /= "" && any (\w -> w.card.key == key) acc then map (\w -> if w.card.key == key then w { ended = w.ended <> [ l ] } else w) acc
      else acc <> [ { group: "failed", ticket: t, card: { key, ticket: t, entries: [], todos: maybe [] _.todos t }, agents: [], ended: [ l ], jobs: [] } ]
  sorted = sortWith (\w -> if maybe false (\x -> x.tone /= "grey") (workAlert now w) then 0 else 1) all'

leadOf :: Line -> Agent
leadOf (Line l) = l.entry.fold.lead

-- | A line's key among the open ones: "ticket:<key>", or its agent's id when it is on no ticket.
workKey :: Work -> String
workKey w = case w.ticket of
  Just t -> "ticket:" <> t.key
  Nothing -> maybe "" (_.id <<< leadOf) (head (w.agents <> w.ended))

-- | The number on the tab: the agents at work, held back or waiting, never their helpers or a background job.
agentCount :: Array Work -> Int
agentCount = sum <<< map (length <<< _.agents)

-- | The agents on the lines (their helpers not): the ones "Expand all" opens with their line.
leadIds :: Array Work -> Array String
leadIds = concatMap \w -> map (_.id <<< leadOf) (w.agents <> w.ended)

-- | Every row in a line, at any depth: its agent, helpers and background jobs.
rowsIn :: Line -> Array Agent
rowsIn l = concatMap (\(Line x) -> concatMap (\f -> [ f.lead ] <> f.same) ([ x.entry.fold ] <> x.entry.kids)) ([ l ] <> nested l)

-- | The agents that are alone on their line: such a one opens when he taps the line (its steps are what he taps for);
-- | several are lines of their own inside, each opened by a tap.
soleIds :: Array Work -> Array String
soleIds = concatMap \w -> let xs = w.agents <> w.ended in if length xs == 1 then map (_.id <<< leadOf) xs else []

-- | The keys in screen order (the cursor walks them): a line, then what is drawn in it while it is open.
workIds :: Array String -> NowWork -> Array String
workIds ks n = concatMap one n.work <> concatMap (ids []) n.background
  where
  soles = leadIds n.work
  one w = case w.ticket of
    Nothing -> concatMap (ids soles) (w.agents <> w.ended)
    Just t -> [ "ticket:" <> t.key ] <> if isOpenKey ks (workKey w) then concatMap (ids soles) (w.agents <> w.ended <> w.jobs) else []
  ids ss (Line l) = let a = l.entry.fold.lead in [ "agent:" <> a.id ] <> if agentOpen ks ss a.id then concatMap (ids ss) l.helpers <> map (\k -> "agent:" <> k.lead.id) l.entry.kids else []

-- | What is wrong with any agent on the line, the loudest.
workAlert :: Number -> Work -> Maybe Alert
workAlert now w = _.alert <$> head (sortWith _.rank (concatMap (rankedAlerts now) (w.agents <> w.ended) <> concatMap (map (under "Job") <<< rankedAlerts now) w.jobs))

-- | The agent whose state the line's icon shows: one with something wrong, else one at work.
workLead :: Number -> Work -> Maybe Agent
workLead now w = leadOf <$> head (sortWith rank (w.agents <> w.ended))
  where
  rank l = case lineAlert now l of
    Just x | x.tone /= "grey" -> 0
    _ -> if (leadOf l).show.kind == "working" then 1 else 2

-- | How far: the steps of all its agents together.
workProgress :: Work -> Maybe Progress
workProgress w = case catMaybes (map (progress <<< leadOf) (if null w.agents then w.ended else w.agents)) of
  [] -> Nothing
  ps -> Just { done: sum (map _.done ps), total: sum (map _.total ps) }

-- | For how long: since the first of its agents started; one that only failed: how long ago.
workAge :: Number -> Work -> String
workAge now w = case head (sortWith _.startedAt (filter (\a -> a.state /= "queued" && a.startedAt > 0.0) (map leadOf w.agents))) of
  Just a -> runFor now a
  Nothing -> maybe "" (runFor now <<< leadOf) (head w.ended)

-- | The small word beside the title: "2 agents"; nothing for one (helpers are said on their agent, inside: beside a
-- | number of agents they read as more of them).
workWho :: Work -> String
workWho w
  | length w.agents > 1 = show (length w.agents) <> " agents"
  | otherwise = ""

helpersWord :: Int -> String
helpersWord n = if n == 0 then "" else show n <> (if n == 1 then " helper" else " helpers")

-- | The line for a screen reader: what it is, its title, what is wrong, who is on it, how far, since when.
spokenWork :: Number -> String -> String -> Work -> String
spokenWork now kind name w = joinWith ". " (filter (_ /= "") [ (if kind == "" then "" else kind <> ": ") <> name, maybe "" _.spoken (workAlert now w), agents, far, ran ])
  where
  n = length w.agents
  agents
    | n == 0 = if null w.ended then "No agent on it now" else ""
    | n == 1 = "1 agent" <> (let h = helpersWord (sum (map helperCount w.agents)) in if h == "" then "" else ", " <> h)
    | otherwise = show n <> " agents"
  far = maybe "" (\p -> show p.done <> " of " <> show p.total <> " steps done" <> (if n > 1 then ", all agents together" else "")) (workProgress w)
  ran = (\t -> if t == "" then "" else (if n == 0 then "Ended " else "Running for ") <> t) (workAge now w)

-- | What is wrong with a job, in as few words as say it, and who has it when it is one of its helpers or background jobs.
type Alert = { text :: String, spoken :: String, tone :: String }

type Ranked = { rank :: Int, alert :: Alert }

-- | The loudest first: it waits on him, it failed, it is stuck, it is quiet; its own before its helpers'; then a request on
-- | its way. A background job counts as the card's cause does (AgentsHelpers.cardCause): a quiet one is news only while its
-- | agent is not at work itself, and a service never is.
lineAlert :: Number -> Line -> Maybe Alert
lineAlert now l = _.alert <$> head (sortWith _.rank (rankedAlerts now l))

-- | The same said on the line above the one it is on.
under :: String -> Ranked -> Ranked
under who r = r { rank = r.rank * 2 + 1, alert = r.alert { text = who <> ": " <> lower r.alert.text, spoken = who <> ": " <> lower r.alert.spoken } }
  where
  lower t = toLower (S.take 1 t) <> S.drop 1 t

rankedAlerts :: Number -> Line -> Array Ranked
rankedAlerts now (Line l) = own <> inside
  where
  a = l.entry.fold.lead
  own = catMaybes ([ if isJob a then jobTrouble false a else trouble a ] <> map (jobTrouble false) l.entry.fold.same) <> request
  inside = concatMap (\(Line h) -> if isJob h.entry.fold.lead then map (theirs "Job") (catMaybes (map (jobTrouble false) (rowsOf h.entry.fold))) else map (theirs "Helper") (helperTrouble h.entry)) (nested (Line l))
    <> map (theirs "Job") (catMaybes (map (jobTrouble (active a)) (concatMap rowsOf l.entry.kids)))
  helperTrouble e = catMaybes ([ trouble e.fold.lead ] <> map (jobTrouble (active e.fold.lead)) (concatMap rowsOf e.kids))
  rowsOf f = [ f.lead ] <> f.same
  active x = x.show.tone == "green" && not (isFinished x)
  theirs = under
  since t = maybe "" (\x -> " " <> span (now - x)) t
  is rank text tone = Just { rank: rank * 2, alert: { text, spoken: text, tone } }
  silent rank word tone t = Just { rank: rank * 2, alert: { text: word <> since t, spoken: word <> maybe "" (\x -> ", no sign of life for " <> span (now - x)) t, tone } }
  trouble x
    | x.show.group == "look" = is 0 (if x.show.kind == "refused" then "Refused" else "Needs you") "orange"
    | failed x = is 1 "Failed" "red"
    | x.show.kind == "stalled" = silent 2 "Stuck" "red" x.lastAt
    | x.show.group == "working" && (x.show.kind == "quiet" || x.show.tone == "orange") = silent 3 "Quiet" "orange" (x.quietSince <|> x.lastAt)
    | otherwise = Nothing
  jobTrouble busy x
    | x.show.group == "look" = is 0 "Needs you" "orange"
    | failed x = is 1 "Failed" "red"
    | x.show.kind == "stalled" && x.worker /= "service" && (isJust x.check || not busy) = silent 2 "Stuck" "red" x.lastAt
    | otherwise = Nothing
  failed x = x.show.kind == "failed" || maybe false (_ /= 0) x.exit
  request = case a.request of
    Just r
      | r.lapsed -> catMaybes [ is 4 "Not answered" "orange" ]
      | otherwise -> catMaybes [ is 4 (if stopAsked a then "Stopping" else if r.action == "resume" then "Resuming" else "Pausing") "grey" ]
    Nothing -> []

type Progress = { done :: Int, total :: Int }

-- | How far it is: the bar the bridge serves, else its steps (a row that waits is served no bar, and its count must not
-- | come and go). Nothing for a row with no steps.
progress :: Agent -> Maybe Progress
progress a = case a.show.bar of
  Just b -> Just { done: round b.done, total: round b.total }
  Nothing | null a.steps -> Nothing
  Nothing -> Just { done: length (filter _.done a.steps), total: length a.steps }

-- | For a row that counts no steps: its state in one word, where the count would be.
stateWord :: Agent -> String
stateWord a = case a.show.kind of
  k | elem k [ "working", "waiting", "queued", "paused" ] -> iconLabel k
  _ -> if a.show.group == "working" then "Running" else ""

-- | For how long it has run (one that ended: how long ago); nothing for one that has not started.
runFor :: Number -> Agent -> String
runFor now a
  | isFinished a = ago (now - finishTime a)
  | otherwise = if a.state == "queued" || a.startedAt <= 0.0 then "" else span (max 0.0 (now - a.startedAt))

-- | The whole line for a screen reader, as sentences: the name first, then what is wrong.
spoken :: Number -> Array Agent -> String -> Line -> String
spoken now rows name line@(Line l) = joinWith ". " (filter (_ /= "") [ name, maybe "" _.spoken (lineAlert now line), far, helpers, ran ])
  where
  a = l.entry.fold.lead
  n = helperCount line
  helpers = if n == 0 then "" else show n <> (if n == 1 then " helper" else " helpers")
  far = case progress a of
    Just p -> show p.done <> " of " <> show p.total <> " done"
    Nothing | isJob a -> fromMaybe (jobStatus now a) (jobAbout rows a)
    Nothing -> stateWord a
  ran = (\t -> if t == "" then "" else (if isFinished a then "Ended " else "Running for ") <> t) (runFor now a)

-- | What an agent is doing, in one sentence: the step it is on, else its own last words.
doing :: Agent -> String
doing a
  | isFinished a = ""
  | otherwise = case find (\x -> not x.s.done) (mapWithIndex (\i s -> { i, s }) a.steps) of
      Just x -> verb <> " step " <> show (x.i + 1) <> " of " <> show (length a.steps) <> ": " <> x.s.text
      Nothing
        | not (null a.steps) -> "All " <> show (length a.steps) <> " steps are done; its report is next"
        | otherwise -> case a.status of
            Just t | trim t /= "" -> word <> ": " <> trim t
            _ -> word <> "; it gave no list of steps"
  where
  verb = case a.state of
    "queued" -> "Not started yet; first is"
    "paused" -> "Paused at"
    _ | a.show.group == "look" -> "Waits for you at"
    _ | a.show.kind == "waiting" -> "Waiting at"
    _ | a.show.kind == "stalled" || a.show.kind == "quiet" -> "Silent at"
    _ -> "Working on"
  word = case stateWord a of
    "" -> "Running"
    w -> w

-- | The open rows, as one list of keys: "ticket:<key>", a line; an agent's id; "more:<id>", an opened agent's brief and
-- | messages. "*" in it is the expanded view (msg #3089): every line and every agent on it is open, but the ones he closed
-- | ("-<key>"); helpers stay lines.
expandKeys :: Array String
expandKeys = [ "*" ]

-- | The button: expanding shuts nothing he had opened (a helper, an agent's brief); collapsing shuts all.
toggleExpand :: Array String -> Array String
toggleExpand ks = if isExpanded ks then [] else expandKeys <> ks

isExpanded :: Array String -> Boolean
isExpanded = elem "*"

isOpenKey :: Array String -> String -> Boolean
isOpenKey ks k = elem k ks || (isExpanded ks && not (elem ("-" <> k) ks))

-- | A key the expanded view opens (a line, its only agent) tapped, in either view.
toggleKey :: String -> Array String -> Array String
toggleKey k ks
  | isOpenKey ks k = filter (_ /= k) ks <> (if isExpanded ks then [ "-" <> k ] else [])
  | otherwise = delete ("-" <> k) ks <> (if isExpanded ks then [] else [ k ])

-- | Is an agent's (or a job's) row open? `soles`: leadIds.
agentOpen :: Array String -> Array String -> String -> Boolean
agentOpen ks soles id = if elem id soles then isOpenKey ks id else elem id ks

toggleAgent :: Array String -> String -> Array String -> Array String
toggleAgent soles id ks
  | elem id soles = toggleKey id ks
  | elem id ks = filter (_ /= id) ks
  | otherwise = ks <> [ id ]

-- | A line tapped: it opens, and its only agent with it (kept as open, so it stays so when a second agent joins).
toggleWork :: Array Work -> String -> Array String -> Array String
toggleWork works k ks = if isOpenKey next k then foldl (\acc id -> if agentOpen acc soles id then acc else toggleAgent soles id acc) next soles else next
  where
  next = toggleKey k ks
  soles = soleIds (filter (\w -> workKey w == k) works)

-- | A jump to an agent, a helper or a job: its line opens, and every row above it.
revealAgent :: Array Work -> Array Agent -> Agent -> Array String -> Array String
revealAgent works rows a ks0 = foldl openOne (foldl openLine ks0 (filter holds works)) above
  where
  above = parentIds rows a
  soles = leadIds works
  holds w = isJust w.ticket && any (\(Line l) -> any (\i -> i == l.entry.fold.lead.id || any (\s -> s.id == i) l.entry.fold.same) ([ a.id ] <> above)) (w.agents <> w.ended <> w.jobs)
  openLine ks w = if isOpenKey ks (workKey w) then ks else toggleWork works (workKey w) ks
  openOne ks id = if agentOpen ks soles id then ks else toggleAgent soles id ks

openIds :: Array String -> Array Work -> Array Agent -> Array String
openIds ks works rows = map _.id (filter (\a -> agentOpen ks soles a.id || elem ("more:" <> a.id) ks) rows)
  where
  soles = leadIds works

-- | The rows above one (a helper's worker, a background job's agent).
parentIds :: Array Agent -> Agent -> Array String
parentIds rows = go 0
  where
  go n a = case a.parent >>= \p -> find (\x -> x.id == p || x.aka == Just p) rows of
    Just x | n < 4 && x.id /= a.id -> [ x.id ] <> go (n + 1) x
    _ -> []
