-- | The Processes list on the Work tab (story #569, to-do #3347): the tests, builds, waits, servers and simulators our
-- | scripts started, one slim line a job, as the stories above it. A line says in plain words what runs, for which story or
-- | to-do and for how long; a tap opens it: what that is, how it stands, whose it is, the command, the last line of its
-- | output, Reply and Stop. Several things of one job (a test, its simulator, its wait) are one line. Red is only for what
-- | outlived its job, orange only for what went quiet.
-- | To-do #3380: the list is one shut line under the stories (Component.SideLine) that holds all of them; an opened story
-- | (or an agent on none) lists its own (`within`); a job that just finished counts what still runs of it (`stillOf`).
module Component.ProcessesList
  ( Line
  , processLines
  , lineTitle
  , jobName
  , toneOf
  , sentence
  , headline
  , lineFor
  , shortCmd
  , replyFor
  , openReplies
  , stopKey
  , stopKeyOf
  , stopIds
  , openKey
  , stoppedText
  , processesDue
  , View
  , section
  , within
  , ofWork
  , stillOf
  , summary
  , leftOver
  ) where

import Prelude

import Bridge.Types.Process (Process, Processes)
import Bridge.Types.Story (Story)
import Bridge.Types.Todo (Todo)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ChatHelpers (Reply)
import Component.Icons (foldChev, kindIcon)
import Component.SideLine (Part)
import Component.SideLine as SideLine
import Component.View (domId, testId)
import Component.VoiceReply (voiceRow)
import Control.Alt ((<|>))
import Data.Array (any, catMaybes, concatMap, drop, elem, filter, find, head, last, length, mapMaybe, nub, null, sortWith, take)
import Data.Foldable (maximum)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), contains, joinWith, split, stripPrefix, toLower)
import Data.String as S
import Data.String.Regex (Regex, test)
import Data.String.Regex.Flags (noFlags)
import Data.String.Regex.Unsafe (unsafeRegex)
import Data.Tuple (Tuple(..))
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (span)

-- | One line of the list: all that runs or waits for one job; `lead` gives the line its age and its place in line.
type Line = { key :: String, lead :: Process, all :: Array Process }

-- ---- what a command is, in plain words

data What = Sim | Server | Wait | Install | Build | AppBuild | Browser | SimTest | Test | Script String

derive instance Eq What
derive instance Ord What

whatOf :: Process -> What
whatOf p
  | p.kind == "simulator" = Sim
  | p.kind == "server" = Server
  | says waitWords p = Wait
  | says "devicectl|ios-deploy" p = Install
  | says "build-for-testing" p = AppBuild
  | says "uitests?\\b" p = SimTest
  | says "playwright|chromium|puppeteer|\\b(walk|shots)[\\w-]*\\.\\w+" p = Browser
  | says "(^|[^a-z])(tests?|spec|check)\\b|\\.test\\." p = Test
  | says "xcodebuild|gradle|swift build" p = AppBuild
  | says "(^|[^a-z])(build|bundle|archive|assemble|compile)" p = Build
  | otherwise = Script (fromMaybe "" (find (test (re "\\.(sh|mjs|js|ts|py|rb)$")) (split (Pattern " ") (shortCmd p.cmd)) <|> head (split (Pattern " ") (shortCmd p.cmd))))

-- | Does the command, without its folders, say this?
says :: String -> Process -> Boolean
says r p = test (re r) (toLower (shortCmd p.cmd))

waitWords :: String
waitWords = "^(\\S*sh -c )?(until|while) |^(\\S+ )?wait[\\w-]*\\.\\w+|\\bdo sleep\\b|gh (run|pr) (watch|checks)|--wait-agent"

re :: String -> Regex
re s = unsafeRegex s noFlags

-- | One of it, and several ("tests on a simulator").
words :: What -> { one :: String, many :: String }
words = case _ of
  Sim -> { one: "Simulator", many: "simulators" }
  Server -> { one: "Server", many: "servers" }
  Wait -> { one: "Waiting for a result", many: "waits for a result" }
  Install -> { one: "Install on a device", many: "installs" }
  Build -> { one: "Build", many: "builds" }
  AppBuild -> { one: "Build of the app", many: "builds of the app" }
  Browser -> { one: "Test in a browser", many: "tests in a browser" }
  SimTest -> { one: "Test on a simulator", many: "tests on a simulator" }
  Test -> { one: "Test", many: "tests" }
  Script n -> { one: if n == "" then "Script" else "Script " <> n, many: "scripts" }

-- | What a wait is for, when its command says so.
waitTitle :: Process -> String
waitTitle p
  | says "build" p = "Waiting for a build"
  | says "\\bgh\\b" p = "Waiting for GitHub"
  | says "tests?\\b|xcresult" p = "Waiting for a test"
  | otherwise = (words Wait).one

-- | What it is, for somebody who never saw one.
explain :: What -> String
explain = case _ of
  Sim -> "A simulator: a pretend iPhone or iPad on the Mac, on while a test needs it."
  Server -> "A server: it stays on in the background while the work needs it."
  Wait -> "It does no work itself: it waits until something else has finished."
  Install -> "It puts the app on a device."
  Build -> "A build: it turns the code into something that runs."
  AppBuild -> "A build: it turns the code into the app."
  Browser -> "A test: it uses the page in a browser and checks that it works."
  SimTest -> "A test: it uses the app on a pretend iPhone or iPad and checks that it works."
  Test -> "A test: it checks that the work does what it should."
  Script _ -> "A script: a list of commands, one after the other."

-- ---- the lines

-- | What only wraps another recorded one (the runner around a test) is not said twice; a simulator wraps nothing.
shown :: Processes -> Array Process
shown ps = filter (\p -> not (any (\x -> x.parent == Just p.id && x.kind /= "simulator") ps.list)) ps.list

-- | What is wrong first, then what runs, then the line in order.
processLines :: Processes -> Array Line
processLines ps = sortWith order (map line (nub (map keyOf rows)))
  where
  rows = shown ps
  -- a job's own; the main session's and nobody's are a line for each thing with what runs under it
  keyOf p = case p.job of
    Just j | not j.main -> "job:" <> j.id
    _ -> "one:" <> root 5 p
  root n p = case find (\x -> Just x.id == p.parent) ps.list of
    Just up | n > 0 -> root (n - 1) up
    _ -> p.id
  line key =
    let
      all = sortWith rank (filter (\p -> keyOf p == key) rows)
    in
      { key, lead: fromMaybe none (head all), all }
  none = { id: "", known: false, kind: "", state: "", cmd: "", name: "", place: Nothing, askedAt: Nothing, startedAt: Nothing, outAt: Nothing, cpuAt: Nothing, last: "", quietSince: Nothing, quiet: false, parent: Nothing, job: Nothing, sure: "", stopAt: Nothing }
  rank p = Tuple
    ( if p.state == "waiting" then 1
      else case whatOf p of
        Wait -> 2
        Sim -> 3
        Server -> 4
        _ -> 0
    )
    (Tuple (fromMaybe 0 p.place) (fromMaybe 0.0 p.startedAt))
  order l = Tuple (toneRank (toneOf ps.cleans ps.at l)) (Tuple (fromMaybe 0 l.lead.place) (fromMaybe 0.0 (l.lead.startedAt <|> l.lead.askedAt)))
  toneRank = case _ of
    "red" -> 0
    "orange" -> 1
    "wait" -> 3
    _ -> 2

-- | How a line stands. "red": its job is finished and it is still there after its time (the cleanup gives a finished job 5
-- | minutes, `stopAt`, then a pass or two to stop it). "orange": something of it went quiet. "end": its job is finished, its
-- | time is not over: nothing is wrong. "wait": all of it waits. "run": the rest.
toneOf :: Boolean -> Number -> Line -> String
toneOf cleans now l
  | any (overdue cleans now) l.all = "red"
  | any (maybe false _.finished <<< _.job) l.all = "end"
  | any quietOne l.all = "orange"
  | l.lead.state == "waiting" || whatOf l.lead == Wait = "wait"
  | otherwise = "run"

-- | Its job is finished and the time a finished job gets is over.
overdue :: Boolean -> Number -> Process -> Boolean
overdue cleans now p = maybe false _.finished p.job && maybe true (\t -> now >= t + (if cleans then 180000.0 else 0.0)) p.stopAt

-- | A wait is quiet by nature.
quietOne :: Process -> Boolean
quietOne p = p.quiet && p.state /= "waiting" && whatOf p /= Wait

-- | "Test on a simulator", "Build of the app", "Waiting for a build", "Test, 2nd in line", "Test and a server",
-- | "Test, 1 more in line". A test's or build's own simulator and wait are part of it; a simulator alone goes by its own
-- | name ("Simulator Test iPad").
lineTitle :: Line -> String
lineTitle l = case runs, queued of
  [], [] -> case head (filter (\p -> whatOf p == Wait) l.all) of
    Just w | not hasSim -> waitTitle w
    _ -> case filter (\p -> whatOf p == Sim) l.all of
      [ x ] | x.name /= "" -> "Simulator " <> x.name
      [ _ ] -> "Simulator"
      xs -> show (length xs) <> " simulators"
  [], _ -> (words (kindOf l.lead)).one <> ", " <> maybe "waiting in line" (\n -> nth n <> " in line") l.lead.place <> more (length queued - 1) " more"
  _, _ -> joined (map phrase (nub (map kindOf runs))) <> more (length queued) " more in line"
  where
  hasSim = any (\p -> whatOf p == Sim) l.all
  own = filter (\p -> not (elem (whatOf p) [ Sim, Wait ])) l.all
  runs = filter (\p -> p.state /= "waiting") own
  queued = filter (\p -> p.state == "waiting") own
  kindOf p = case whatOf p of
    Test | hasSim && p.state /= "waiting" -> SimTest
    w -> w
  phrase w = let n = length (filter (\p -> kindOf p == w) runs) in { n, one: (words w).one, many: (words w).many }
  more n t = if n <= 0 then "" else ", " <> show n <> t
  joined xs = case xs of
    [ x ] -> if x.n == 1 then x.one else show x.n <> " " <> x.many
    _ -> joinWith " and " (catMaybes [ (\x -> if x.n == 1 then x.one else show x.n <> " " <> x.many) <$> head xs ] <> map (\x -> if x.n == 1 then (if S.take 6 x.one == "Script" then "the " else "a ") <> lower x.one else show x.n <> " " <> x.many) (drop 1 xs))
  lower s = toLower (S.take 1 s) <> S.drop 1 s

-- | The story or to-do it is for, by its title, as its line above is called; else the agent's own name.
jobName :: { stories :: Array Story, todos :: Array Todo } -> Line -> { name :: String, ref :: String }
jobName w l = case l.lead.job of
  Nothing -> { name: "", ref: "" }
  Just j | j.main -> { name: "Claude itself", ref: "" }
  Just j -> case j.story, j.todo of
    Just s, _ -> { name: fromMaybe j.label (_.title <$> find (\x -> toLower x.ref == toLower s) w.stories), ref: "Story #" <> fromMaybe s (last (split (Pattern "#") s)) }
    _, Just n -> { name: fromMaybe j.label (_.title <$> find (\t -> t.id == n) w.todos), ref: "To-do #" <> show n }
    _, _ -> { name: j.label, ref: "" }

-- | Whom a line names. A simulator on its own is known by the agent that uses it: with the story's title it read as if the
-- | story itself still ran (to-do #3411). The rest: the story or to-do.
usedBy :: { stories :: Array Story, todos :: Array Todo } -> Line -> String
usedBy w l = case l.lead.job of
  Just j | not j.main, j.label /= "", not (any (\p -> not (elem (whatOf p) [ Sim, Wait ])) l.all), any (\p -> whatOf p == Sim) l.all -> j.label
  _ -> (jobName w l).name

-- | "for Export a song"; nobody known: said so.
forWhat :: String -> String
forWhat n = if n == "" then "not known for what" else "for " <> n

age :: Number -> Line -> String
age now l = since now (if l.lead.state == "waiting" then l.lead.askedAt else l.lead.startedAt <|> l.lead.askedAt)

-- | The few words a line says when it is not simply running.
lineAlert :: Boolean -> Number -> Line -> Maybe { text :: String, tone :: String }
lineAlert cleans now l = case toneOf cleans now l of
  "red" -> Just { text: "Left over", tone: "red" }
  "orange" -> Just { text: "Quiet " <> since now (quietAt l), tone: "orange" }
  "end" -> Just { text: if cleans then "Ends soon" else "Job is done", tone: "grey" }
  _ -> Nothing

quietAt :: Line -> Maybe Number
quietAt l = head (sortWith identity (mapMaybe _.quietSince (filter quietOne l.all)))

-- | How it stands, in sentences.
sentence :: Boolean -> Number -> Line -> String
sentence cleans now l = case toneOf cleans now l of
  "red" -> "Its job finished" <> finishedAgo <> " and nothing needs it any more. " <> (if cleans then "It should have been stopped by now: tap Stop." else "Nothing stops it by itself: tap Stop.")
  "end" -> "Its job finished" <> finishedAgo <> ". " <>
    ( if not cleans then "Nothing stops it by itself: tap Stop when you do not need it."
      else case l.lead.stopAt of
        Just t | t > now -> "It is stopped by itself in " <> span (t - now) <> ", unless that job goes on."
        _ -> "It is stopped by itself at the next check."
    )
  "orange" -> "Nothing has come from it for " <> since now (quietAt l) <> ", so it is probably stuck." <> (if cleans && maybe false (not <<< _.main) l.lead.job then " Claude is told; it is not stopped by itself." else " It is not stopped by itself.")
  "wait" | l.lead.state == "waiting" -> "It has not started: only a few run on this Mac at once. "
    <>
      ( case l.lead.place of
          Just 1 -> "It is the next one"
          Just n -> show (n - 1) <> (if n == 2 then " is" else " are") <> " before it"
          Nothing -> "It waits for its turn"
      )
    <> ". It has waited "
    <> since now l.lead.askedAt
    <> "."
  "wait" -> "Waiting for " <> age now l <> "."
  _ -> "Running for " <> age now l <> "." <> sign
  where
  finishedAgo = maybe "" (\t -> " " <> since now (Just t) <> " ago") (l.lead.job >>= _.finishedAt)
  sign = case maximum (catMaybes (concatMap (\p -> [ p.outAt, p.cpuAt ]) l.all)) of
    Just t | now - t >= 180000.0 -> " Its last sign of life was " <> since now (Just t) <> " ago."
    Just _ -> " It is busy now."
    Nothing -> ""

-- | The command without the folders its words name.
shortCmd :: String -> String
shortCmd c = joinWith " " (map word (filter (_ /= "") (split (Pattern " ") c)))
  where
  word w = if S.take 1 w == "/" then fromMaybe w (last (filter (_ /= "") (split (Pattern "/") w))) else w

nth :: Int -> String
nth n = show n <>
  ( if n `mod` 100 >= 11 && n `mod` 100 <= 13 then "th"
    else case n `mod` 10 of
      1 -> "st"
      2 -> "nd"
      3 -> "rd"
      _ -> "th"
  )

since :: Number -> Maybe Number -> String
since now = maybe "" (\t -> span (max 0.0 (now - t)))

-- | The heading's words: what is wrong (drawn in its colour), then the calm rest: "5 running, 1 waiting".
headline :: Boolean -> Number -> Array Line -> Array { text :: String, tone :: String }
headline cleans now ls = catMaybes [ count [ "red" ] "left over" "red", count [ "orange" ] "quiet" "orange", count [ "run", "end" ] "running" "", count [ "wait" ] "waiting" "" ]
  where
  count ts w tone = let n = length (filter (\l -> elem (toneOf cleans now l) ts) ls) in if n == 0 then Nothing else Just { text: show n <> " " <> w, tone }

-- | The shut line's words: how many lines it holds and what is wrong with any; `all`: how every one of them stands,
-- | once it is open. `told`: the jobs with a line of their own on screen, which says itself that a test of theirs is quiet, so a
-- | trouble is said once, where he acts on it.
summary :: Number -> Array String -> Processes -> { n :: Int, wrong :: Array Part, all :: String }
summary now told ps =
  { n: length ls
  , wrong: filter (\x -> x.tone /= "") (headline ps.cleans now (filter (not <<< onStory) ls))
  , all: joinWith ", " (map _.text (headline ps.cleans now ls))
  }
  where
  ls = processLines ps
  onStory l = toneOf ps.cleans now l == "orange" && maybe false (\j -> elem j.id told) l.lead.job

leftOver :: Number -> Processes -> Int
leftOver now ps = length (filter (\l -> toneOf ps.cleans now l == "red") (processLines ps))

-- | Is a line of this piece of work: one of its agents, helpers or background jobs started it, or its job was on the same
-- | story or to-do (an agent that has finished has no row in it any more; what it left running does).
ofWork :: { ids :: Array String, story :: Maybe String, todos :: Array Int } -> Line -> Boolean
ofWork x l = case l.lead.job of
  Just j | not j.main -> elem j.id x.ids || (isJust x.story && map toLower j.story == map toLower x.story) || maybe false (\n -> elem n x.todos) j.todo
  _ -> false

-- | What a finished job left behind: still running in the time it gets, or left over after it.
stillOf :: Number -> Maybe Processes -> String -> { still :: Int, left :: Int }
stillOf now ps id = { still: length mine - left, left }
  where
  mine = maybe [] (filter (maybe false (\j -> j.id == id && j.finished) <<< _.job) <<< shown) ps
  left = length (filter (overdue (maybe false _.cleans ps) now) mine)

-- | On a job's own line, in few words (a phone's line has room for no more): a test of it went quiet ("Test quiet 19m"),
-- | else its test waits in line ("2nd in line"), the one furthest ahead. `spoken` is the whole sentence.
lineFor :: Number -> Maybe Processes -> String -> Maybe { text :: String, spoken :: String, tone :: String }
lineFor now ps id = case find (\x -> quietOne x && mine x) rows of
  Just q -> Just { text: "Test quiet " <> since now q.quietSince, spoken: "Test quiet for " <> since now q.quietSince, tone: "orange" }
  Nothing -> (\p -> { text: maybe "In line to test" (\n -> nth n <> " in line") p.place, spoken: "In line for a test: " <> joinWith " · " (filter (_ /= "") [ maybe "" nth p.place, maybe "" (\_ -> "waiting " <> since now p.askedAt) p.askedAt ]), tone: "grey" }) <$> head (sortWith _.place (filter (\x -> x.state == "waiting" && mine x) rows))
  where
  rows = maybe [] shown ps
  mine x = maybe false (\j -> j.id == id) x.job

-- ---- Reply and Stop

-- | Reply, as on a background job: the message goes tagged [re process <id> "Test on a simulator, for Export a song"].
replyFor :: { stories :: Array Story, todos :: Array Todo } -> Line -> Reply
replyFor w l = { kind: "process", id: 0, ref: l.lead.id, snippet: lineTitle l <> ", " <> forWhat (usedBy w l) }

-- | The opened lines, for a picture or a message about what is on screen: the row's element and its Reply.
openReplies :: { stories :: Array Story, todos :: Array Todo } -> Array String -> Maybe Processes -> Array { id :: String, reply :: Reply }
openReplies w open ps = mapMaybe one open
  where
  one k = do
    key <- stripPrefix (Pattern "more:process:") k
    l <- lineOf ps key
    pure { id: rowId key, reply: replyFor w l }

rowId :: String -> String
rowId key = domId ("process:" <> key)

-- | A line drawn in its story is a row of its own, opened and asked about apart from the one in the list: its key ends in
-- | the story's ("job:b1@ticket:story:me/repo#5").
keyIn :: String -> Line -> String
keyIn place l = l.key <> (if place == "" then "" else "@" <> place)

-- | A line in the Work tab's one open Stop question (State.stopAsk), beside the rows' ids.
stopKey :: String -> String
stopKey key = "process:" <> key

stopKeyOf :: String -> Maybe String
stopKeyOf = stripPrefix (Pattern "process:")

-- | What Stop on that line ends, the one that holds the others first.
stopIds :: Maybe Processes -> String -> Array String
stopIds ps key = maybe [] (map _.id <<< filter _.known <<< _.all) (lineOf ps key)

lineOf :: Maybe Processes -> String -> Maybe Line
lineOf ps key = find (\l -> Just l.key == head (split (Pattern "@") key)) (maybe [] processLines ps)

-- | What came of a Stop, by name: its line is gone by then.
stoppedText :: { stories :: Array Story, todos :: Array Todo } -> Maybe Processes -> String -> String
stoppedText w ps key = maybe "Stopped." (\l -> "Stopped: " <> (replyFor w l).snippet) (lineOf ps key)

-- | How often the board asks: the list moves in minutes.
processesDue :: Maybe Number -> Number -> Boolean
processesDue at now = maybe true (\t -> now - t >= 15000.0) at

-- | Beside the watcher groups' folds (a device's): the list is one line until he opens it, at every width.
openKey :: String
openKey = "processes-open"

openOf :: String -> String
openOf key = "more:process:" <> key

type View = { now :: Number, told :: Array String, folds :: Array String, open :: Array String, filter :: String, stopAsk :: Maybe String, sending :: Array String, note :: Maybe { id :: String, text :: String }, stories :: Array Story, todos :: Array Todo }

-- | The list: one line under the stories that says how many there are and what is wrong; opened, all of them, each with
-- | the work it is for. While the panel's filter has words it is open and lists what matches.
section :: forall w. View -> Processes -> Array (HH.HTML w Action)
section v ps =
  if null all || (searching && null rows) then said
  else
    [ HH.div [ cls [ "bg-jobs", clsIf open "open" ], testId "ai.agents.processes", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Processes" ]
        ( [ SideLine.line { id: "ai.agents.processes", name: "Processes", n: Just sum.n, parts: sum.wrong, hint: "tests, builds and scripts on the Mac", open, searching, act: FoldWatcherGroup openKey } ]
            <> said
            <> (if open then [ HH.div [ cls [ "process-hint", "dim" ] ] [ HH.text (sum.all <> ". Tests, builds and scripts on the Mac, each with the work it is for.") ] ] <> map (row v ps "" true) rows else [])
        )
    ]
  where
  all = processLines ps
  sum = summary v.now v.told ps
  searching = v.filter /= ""
  rows = filter match all
  open = searching || elem openKey v.folds
  w = { stories: v.stories, todos: v.todos }
  match l = v.filter == "" || contains (Pattern (toLower v.filter)) (toLower (joinWith " " ([ (replyFor w l).snippet, maybe "" _.label l.lead.job ] <> map _.cmd l.all)))
  -- what came of a Stop: its line is gone by then, so it is said under the heading
  said = noteAt v (\k -> not (contains (Pattern "@") k))

noteAt :: forall w. View -> (String -> Boolean) -> Array (HH.HTML w Action)
noteAt v here = case v.note of
  Just n | maybe false here (stopKeyOf n.id) -> [ HH.div [ cls [ "process-said", "dim" ], HP.attr (HH.AttrName "role") "status", testId "ai.agents.processes.note" ] [ HH.text n.text ] ]
  _ -> []

-- | An opened story's (`place`: its key) own processes, drawn as in the list; `named`: several agents are on it, so each
-- | line says whose it is. With none the heading stays over one quiet line of a row's height: a test that starts or ends
-- | moves nothing under his finger.
within :: forall w. View -> Processes -> { place :: String, named :: Boolean } -> (Line -> Boolean) -> Array (HH.HTML w Action)
within v ps x mine =
  [ HH.h4 [ cls [ "slim-head" ] ] [ HH.text "Processes" ] ]
    <> noteAt v (\k -> drop 1 (split (Pattern "@") k) == [ x.place ])
    <>
      [ HH.div [ cls [ "slim-kids" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Its processes", testId ("ai.agents.processes.of." <> x.place) ]
          ( case filter mine (processLines ps) of
              [] ->
                [ HH.div [ cls [ "row", "agent", "slim", "process-none" ], testId ("ai.agents.processes.none." <> x.place) ]
                    [ HH.div [ cls [ "slim-btn" ] ] [ HH.span [ cls [ "slim-name" ] ] [ HH.text "None now" ], HH.span [ cls [ "slim-facts" ] ] [ HH.text "No test or build runs for it" ] ] ]
                ]
              ls -> map (row v ps x.place x.named) ls
          )
      ]

row :: forall w. View -> Processes -> String -> Boolean -> Line -> HH.HTML w Action
row v ps place named = closedOrOpen
  where
  w = { stories: v.stories, todos: v.todos }
  closedOrOpen l =
    let
      key = keyIn place l
      title = lineTitle l
      -- in the list: the work it is for; in a story that several agents are on: which of them
      whose
        | place == "" = forWhat (usedBy w l)
        | named = maybe "" (\j -> "for " <> j.label) l.lead.job
        | otherwise = ""
      alert = lineAlert ps.cleans v.now l
      isOpen = elem (openOf key) v.open
      tid = "ai.agents.process." <> key
      tone = toneOf ps.cleans v.now l
    in
      HH.div [ cls [ "row", "agent", "slim", "process", clsIf isOpen "open", maybe "" (\a -> "alert-" <> a.tone) alert ], HP.id (rowId key), testId tid ]
        ( [ HH.button
              [ cls [ "slim-btn" ]
              , HP.type_ HP.ButtonButton
              , HE.onClick \_ -> ToggleWork (openOf key)
              , HP.attr (HH.AttrName "aria-expanded") (if isOpen then "true" else "false")
              , HP.attr (HH.AttrName "aria-label") (joinWith ", " (filter (_ /= "") [ title, whose, maybe "" _.text alert, (if tone == "wait" then "waiting " else "running ") <> age v.now l ]))
              , HP.title (joinWith ", " (filter (_ /= "") [ title, whose ]))
              , testId (tid <> ".toggle")
              ]
              [ kindIcon (maybe (if tone == "wait" then "grey" else "green") _.tone alert) (if tone == "orange" then "quiet" else if tone == "red" then "orphaned" else if tone == "wait" then "waiting" else "working")
              , HH.span [ cls [ "slim-name" ], testId (tid <> ".title") ] [ HH.text title ]
              , HH.span [ cls [ "slim-facts" ] ]
                  ( maybe [] (\a -> [ HH.span [ cls [ "slim-alert", "tone-" <> a.tone ], testId (tid <> ".alert") ] [ HH.text a.text ] ]) alert
                      <> [ HH.span [ cls [ "slim-owner" ], testId (tid <> ".for") ] [ HH.text whose ], HH.span [ cls [ "slim-age" ], testId (tid <> ".age") ] [ HH.text (age v.now l) ] ]
                  )
              , foldChev (not isOpen)
              ]
          ] <> (if isOpen then [ opened tid l ] else [])
        )
  opened tid l =
    let
      key = stopKey (keyIn place l)
      known = filter _.known l.all
      asking = v.stopAsk == Just key
      busy = elem key v.sending
      r = replyFor w l
      aria = "Reply about " <> r.snippet
      j = jobName w l
      -- a test's or a build's own simulator and wait are named, not explained
      kinds = nub (map whatOf l.all)
      own = filter (\k -> not (elem k [ Sim, Wait ])) kinds
      about =
        if null own then joinWith " " (map explain kinds)
        else joinWith " " (map explain own) <>
          ( case filter (_ /= "") [ if elem Sim kinds then "its simulator" else "", if elem Wait kinds then "a wait for its result" else "" ] of
              [] -> ""
              xs -> " It also has " <> joinWith " and " xs <> "."
          )
      jump tid' act t = HH.button [ cls [ "linkish", "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId tid' ] [ HH.text t ]
      fact k x = HH.div [ cls [ "fact" ] ] [ HH.span [ cls [ "k", "dim" ] ] [ HH.text k ], HH.span [ cls [ "v" ] ] x ]
      -- a simulator's is only its long number: said when there is nothing else
      cmds = let c = filter (\p -> whatOf p /= Sim) l.all in if null c then l.all else c
      output = head (filter (_ /= "") (map _.last l.all))
    in
      HH.div [ cls [ "slim-open" ], testId (tid <> ".opened") ]
        ( [ HH.div [ cls [ "slim-what", "dim" ] ] [ HH.text about ]
          , HH.div [ cls [ "slim-doing" ], testId (tid <> ".state") ] [ HH.text (sentence ps.cleans v.now l) ]
          , HH.div [ cls [ "slim-acts" ] ]
              ( ( if null known then []
                  else [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (busy || asking), HE.onClick \_ -> StopAsk key, testId ("ai.agents.stop." <> key), HP.title "Stop it (asks first)", HP.attr (HH.AttrName "aria-label") ("Stop " <> r.snippet) ] [ HH.text (if busy then "Stopping..." else "Stop") ] ]
                ) <>
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyTo r, HP.title "Ask Claude about it, in the chat", HP.attr (HH.AttrName "aria-label") aria, testId (tid <> ".reply") ] [ HH.text "Reply" ]
                  , voiceRow [ "chip" ] (tid <> ".reply") aria r
                  ]
              )
          ]
            <> (if asking then [ ask key l (length known) ] else [])
            <>
              [ HH.div [ cls [ "links" ] ]
                  ( ( case l.lead.job of
                        Nothing -> [ fact "For" [ HH.text "It is not known which work started it." ] ]
                        Just x | x.main -> [ fact "For" [ HH.text "Claude itself, not one of the agents above" ] ]
                        Just x -> catMaybes
                          [ if j.ref == "" || contains (Pattern "@ticket:") tid then Nothing -- in its story: said above it
                            else Just (fact (if isJust x.story then "Story" else "To-do") [ jump (tid <> ".open") (maybe (Jump ("todo:" <> maybe "" show x.todo)) (PlanOpen <<< Just) x.story) (S.drop (S.length (if isJust x.story then "Story " else "To-do ")) j.ref <> " " <> j.name) ])
                          , Just (fact "Agent" [ jump (tid <> ".agent") (Jump ("agent:" <> x.id)) x.label, HH.span [ cls [ "dim" ] ] [ HH.text (if x.finished then "finished" else "at work") ], if l.lead.sure == "likely" then HH.span [ cls [ "dim" ] ] [ HH.text "(probably: it runs in that agent's folder)" ] else HH.text "" ])
                          ]
                    )
                      <> (maybe [] (\t -> [ fact "Last output" [ HH.span [ cls [ "mono" ], testId (tid <> ".last") ] [ HH.text t ] ] ]) output)
                      <> [ fact (if length cmds == 1 then "Command" else "Commands") (map (\p -> HH.div [ cls [ "mono", "dim", "process-cmd" ], HP.title p.cmd ] [ HH.text ((if length cmds == 1 then "" else (if whatOf p == Wait then "Wait" else (words (whatOf p)).one) <> ": ") <> (if whatOf p == Sim then fromMaybe p.cmd (stripPrefix (Pattern "simulator ") p.cmd) else shortCmd p.cmd)) ]) cmds) ]
                  )
              ]
        )
  ask key l n =
    HH.div [ cls [ "fix-ask" ], HP.attr (HH.AttrName "role") "alert", testId ("ai.agents.stop.ask." <> key) ]
      [ HH.div [] [ HH.text (question l n) ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StopCancel, testId ("ai.agents.stop.cancel." <> key) ] [ HH.text "Cancel" ]
      , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StopSend key, testId ("ai.agents.stop.confirm." <> key) ] [ HH.text (if queued l then (if n == 1 then "Take it out" else "Take all " <> show n <> " out") else if n == 1 then "Stop it" else "Stop all " <> show n) ]
      ]
  queued l = l.lead.state == "waiting" && not (maybe false _.finished l.lead.job)
  question l n =
    let
      it = if n == 1 then "it" else "all " <> show n <> " parts of it"
    in
      case l.lead.job of
        Just j | j.finished -> "Stop " <> it <> "? Its job is finished; nothing waits for it."
        _ | queued l -> "Take " <> it <> " out of the line? The agent that asked for it is still at work."
        Just j | not j.main -> "Stop " <> it <> "? The agent that started it is still at work and loses this run."
        Just _ -> "Stop " <> it <> "? Claude started it and loses this run."
        Nothing -> "Stop " <> it <> "? It is not known which work started it."
