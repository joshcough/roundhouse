-- | To-do #3293 ("when we have four different or five different things running I can't see them all ... our cards are too
-- | big"): Work's Now list as slim lines, one a running job, and what each line says. The drawing is AgentsPanel's.
-- |
-- | A line: its state's icon, its name, a problem in words (only while there is one), how many helpers it has, how far it
-- | is ("3 of 5"), and for how long it has run. Everything else (Stop, Reply, the steps, the helpers' own lines) is under it
-- | once it is opened.
module Component.WorkRows
  ( Line(..)
  , cardLines
  , nowCards
  , lineIds
  , nested
  , helperCount
  , plainName
  , Alert
  , lineAlert
  , Progress
  , progress
  , stateWord
  , runFor
  , spoken
  , isOpenKey
  , toggleKey
  , rowOpen
  , toggleRow
  , openRow
  , expandKeys
  , isExpanded
  , openIds
  , parentIds
  ) where

import Prelude

import Bridge.Types.Agent (Agent, finishTime, isFinished)
import Component.AgentsHelpers (Card, Entry, Ticket, groups, iconLabel, isHelper, isJob, jobAbout, jobStatus, stopAsked, ticketCards, tree)
import Control.Alt ((<|>))
import Data.Array (any, catMaybes, concatMap, delete, elem, filter, find, foldl, head, length, null, sortWith)
import Data.Int (round)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, split, toLower, trim)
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

-- | A Now group's cards in the order drawn: ticketCards', and before the rest those with something wrong (it waits on
-- | him, it failed, it is stuck or quiet), so trouble is never below the fold. The others keep their places.
nowCards :: Number -> (Agent -> Maybe Ticket) -> Array Agent -> String -> Array Card
nowCards now tk rows g = sortWith (\c -> if any loud (cardLines c) then 0 else 1) (ticketCards tk (tree rows g))
  where
  loud l = maybe false (\x -> x.tone /= "grey") (lineAlert now l)

-- | The row ids in screen order (the cursor walks them): a job, then its helpers and its background jobs while it is open.
lineIds :: Number -> (Agent -> Boolean) -> (Agent -> Maybe Ticket) -> Array Agent -> Array String
lineIds now open tk rows = concatMap (\(Tuple g _) -> concatMap (concatMap ids <<< cardLines) (nowCards now tk rows g)) groups
  where
  ids (Line l) = [ l.entry.fold.lead.id ] <> if open l.entry.fold.lead then concatMap ids l.helpers <> map _.lead.id l.entry.kids else []

-- | One name for a job alone on its to-do, whose title and worker's name often say the same thing twice. The worker's own
-- | name (short, made for this list), unless it is only a code ("w6", "rate-limit-2") or the title says the same shorter.
plainName :: Maybe String -> String -> String
plainName title label = case trim <$> title of
  Just t | t /= "" && (coded || (S.length t < S.length label && alike t)) -> t
  _ -> label
  where
  coded = length (words label) < 2
  words s = filter (_ /= "") (split (Pattern " ") (trim s))
  plain s = filter (\w -> S.length w > 2) (words (foldl (\x p -> replaceAll (Pattern p) (Replacement " ") x) (toLower s) [ ",", ".", ":", ";", "(", ")", "\"" ]))
  alike t = let ws = plain t in length ws > 0 && 2 * length (filter (\w -> elem w (plain label)) ws) >= length ws

-- | What is wrong with a job, in as few words as say it, and who has it when it is one of its helpers or background jobs.
type Alert = { text :: String, spoken :: String, tone :: String }

type Ranked = { rank :: Int, alert :: Alert }

-- | The loudest first: it waits on him, it failed, it is stuck, it is quiet; its own before its helpers'; then a request on
-- | its way. A background job counts as the card's cause does (AgentsHelpers.cardCause): a quiet one is news only while its
-- | agent is not at work itself, and a service never is.
lineAlert :: Number -> Line -> Maybe Alert
lineAlert now (Line l) = _.alert <$> head (sortWith _.rank (own <> under))
  where
  a = l.entry.fold.lead
  own = catMaybes ([ if isJob a then jobTrouble false a else trouble a ] <> map (jobTrouble false) l.entry.fold.same) <> request
  under = concatMap (\(Line h) -> if isJob h.entry.fold.lead then map (theirs "Job") (catMaybes (map (jobTrouble false) (rowsOf h.entry.fold))) else map (theirs "Helper") (helperTrouble h.entry)) (nested (Line l))
    <> map (theirs "Job") (catMaybes (map (jobTrouble (active a)) (concatMap rowsOf l.entry.kids)))
  helperTrouble e = catMaybes ([ trouble e.fold.lead ] <> map (jobTrouble (active e.fold.lead)) (concatMap rowsOf e.kids))
  rowsOf f = [ f.lead ] <> f.same
  active x = x.show.tone == "green" && not (isFinished x)
  theirs who r = r { rank = r.rank * 2 + 1, alert = r.alert { text = who <> ": " <> lower r.alert.text, spoken = who <> ": " <> lower r.alert.spoken } }
  lower t = toLower (S.take 1 t) <> S.drop 1 t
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

-- | The rows that are open, as one list of keys (a row's id; "ticket:<key>", a group's own details; "more:<id>", an opened
-- | row's brief and messages). "*" in it is the expanded view (msg #3089): every running job is open but the ones he
-- | closed there ("-<key>"); a job's helpers stay lines in it.
expandKeys :: Array String
expandKeys = [ "*" ]

isExpanded :: Array String -> Boolean
isExpanded = elem "*"

isOpenKey :: Array String -> String -> Boolean
isOpenKey ks k = elem k ks || (isExpanded ks && not (elem ("-" <> k) ks))

-- | A key the expanded view opens (a job, a group) tapped, in either view.
toggleKey :: String -> Array String -> Array String
toggleKey k ks
  | isOpenKey ks k = filter (_ /= k) ks <> (if isExpanded ks then [ "-" <> k ] else [])
  | otherwise = delete ("-" <> k) ks <> (if isExpanded ks then [] else [ k ])

-- | Is a row open? A running job in either view; a finished one, or a row under a running job, only by his own tap.
rowOpen :: Array String -> Array Agent -> Agent -> Boolean
rowOpen ks rows a = if ownLine rows a then isOpenKey ks a.id else elem a.id ks

toggleRow :: Array Agent -> String -> Array String -> Array String
toggleRow rows id ks
  | maybe false (ownLine rows) (find (\a -> a.id == id) rows) = toggleKey id ks
  | otherwise = if elem id ks then filter (_ /= id) ks else ks <> [ id ]

openRow :: Array Agent -> String -> Array String -> Array String
openRow rows id ks = if maybe (elem id ks) (rowOpen ks rows) (find (\a -> a.id == id) rows) then ks else toggleRow rows id ks

ownLine :: Array Agent -> Agent -> Boolean
ownLine rows a = not (isFinished a) && null (parentIds (filter (not <<< isFinished) rows) a)

openIds :: Array String -> Array Agent -> Array String
openIds ks rows = map _.id (filter (\a -> rowOpen ks rows a || elem ("more:" <> a.id) ks) rows)

-- | The rows above one (a helper's worker, a background job's agent), so a jump to it can open them.
parentIds :: Array Agent -> Agent -> Array String
parentIds rows = go 0
  where
  go n a = case a.parent >>= \p -> find (\x -> x.id == p || x.aka == Just p) rows of
    Just x | n < 4 && x.id /= a.id -> [ x.id ] <> go (n + 1) x
    _ -> []
