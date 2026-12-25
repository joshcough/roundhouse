-- | A watcher's card (to-do #710): tapping a row of the Work view's Watchers group opens it. What the watcher watches
-- | (one line), when it runs next and what that pass will look at, Run now (the Mac's board, a watcher the bridge runs),
-- | the to-dos it holds open now (the CI watcher's red runs, each with whether a worker is on it), and its last passes,
-- | newest first, a table of one-line rows that open (the newest open): what each checked and found, and what came of it, each to-do a link to its row and each PR or run a
-- | link out. The bridge serves it all (GET /v1/watchers/<id>); only the time words are made here.
module Component.WatcherCard
  ( Props
  , sheet
  , didTone
  , workText
  , passHead
  , passWhen
  , passTook
  , passStatus
  , passSummary
  , passMark
  , openTitle
  , elapsedText
  , limitText
  , runStatusText
  , liveElapsed
  , outputNote
  , runHint
  ) where

import Prelude

import Bridge.Types.Watcher (CardTodo, CardWork, LiveRun, Watcher, WatcherAction, WatcherCard, WatcherPass)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.Capture (Camera, beside)
import Component.View (testId)
import Component.WatchersHelpers (watcherBit)
import Data.Array (any, elem, filter, find, length, mapMaybe, mapWithIndex, nub, null)
import Data.Int (floor, round)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (drop, joinWith, take, toUpper)
import Data.Tuple (Tuple(..))
import Halogen.HTML as HH
import Halogen.HTML.Elements.Keyed as HK
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (ago, clock, span)

-- | id and label: the row tapped (the card's own words come once it is read); card: Nothing while it loads; known: the
-- | to-dos this board holds (a link jumps to one of them; another is named, not linked); loadedAt: when the card was
-- | last read (story #197: a running pass's time counts on from what the bridge said then).
type Props =
  { id :: String
  , label :: String
  , card :: Maybe WatcherCard
  , error :: Maybe String
  , now :: Number
  , tz :: Number
  , known :: Array Int
  , loadedAt :: Number
  }

-- | "filed" → "Filed": a pass's action tag in sentence case (UI review, story #432).
upperFirst :: String -> String
upperFirst s = toUpper (take 1 s) <> drop 1 s

sheet :: forall w. Maybe Camera -> Props -> HH.HTML w Action
sheet camera p =
  HH.div [ cls [ "sheet", "watcher-sheet" ], testId "board.watcherCard", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") (p.label <> " watcher") ]
    [ HH.div [ cls [ "sheet-body" ] ]
        ( [ HH.div [ cls [ "watcher-card-head" ] ]
              [ HH.h2_ [ HH.text p.label ]
              , beside camera "watcher" $ HH.button [ cls [ "chip", "watcher-run", "watcher-close" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherClose, testId "board.watcherCard.close" ] [ HH.text "Close" ]
              ]
          ]
            <> case p.card of
              Nothing -> [ HH.p [ cls [ if maybe false (const true) p.error then "warn" else "dim" ] ] [ HH.text (maybe "Reading…" identity p.error) ] ]
              Just c -> body p c
        )
    ]

body :: forall w. Props -> WatcherCard -> Array (HH.HTML w Action)
body p c =
  [ HH.p [ cls [ "watcher-about" ], testId "board.watcherCard.about" ] [ HH.text c.about ]
  , HH.div [ cls [ "watcher-now", "watcher-" <> bit.tone ], testId "board.watcherCard.state" ]
      [ HH.span [ cls [ "watcher-dot" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.span_ [ HH.text (stateLine p.now w) ] ]
  , HH.div [ cls [ "watcher-next" ], testId "board.watcherCard.next" ] (nextLine p w c)
  ]
    <> maybe [] (\e -> [ HH.p [ cls [ "warn" ] ] [ HH.text e ] ]) p.error
    <> livePart c
    <> openPart p c
    <> [ HH.h3 [ cls [ "watcher-card-h" ] ] [ HH.text "Last runs" ] ]
    <>
      if null c.passes then [ HH.p [ cls [ "dim" ], testId "board.watcherCard.noPasses" ] [ HH.text (if w.byBridge && not w.on then "None yet: it is off." else "None kept yet. Each run from now on is listed here.") ] ]
      else [ passTable p c ]
  where
  w = c.watcher
  bit = watcherBit p.now w

-- | The state in words: "Ok", "Failing: <error>", "Running now", ...
stateLine :: Number -> Watcher -> String
stateLine now w = case w.state of
  "ok" -> "OK · last run " <> ran
  "late" -> "Late: it missed two runs · last run " <> ran
  "error" -> (if w.fails >= 2 then "Failed " <> show w.fails <> " times in a row" else "Failing") <> ": " <> maybe "no detail" identity w.error
  "running" -> "Running now · last run " <> ran
  "new" -> "On; it has not run yet"
  "off" -> "Off: turn it on in Settings > Watchers"
  _ -> "Last run " <> ran
  where
  ran = maybe "never" (\at -> ago (now - at)) w.at

nextLine :: forall w. Props -> Watcher -> WatcherCard -> Array (HH.HTML w Action)
nextLine p w c =
  [ HH.div_
      [ HH.span [ cls [ "dim" ] ] [ HH.text (if w.byBridge then "Next run " else "Next report due ") ]
      , HH.text (if w.byBridge && not w.on then "none (off)" else if w.state == "running" then "after this one ends" else when)
      ]
  , HH.div_ [ HH.span [ cls [ "dim" ] ] [ HH.text (if take 4 w.id == "own-" then "It runs " else "It will check ") ], HH.text c.next ]
  ]
    <>
      -- story #197 (AC3): while a pass runs, a status in this place, never a button that looks pressable; idle, the
      -- button and what it does
      if w.byBridge && w.on && w.state == "running" then
        [ HH.div [ cls [ "watcher-run-status" ], testId "board.watcherCard.running" ]
            [ HH.span [ cls [ "watcher-run-state" ], HP.attr (HH.AttrName "role") "status" ] [ HH.span [ cls [ "watcher-dot" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.text "Running now" ]
            , HH.span [ cls [ "watcher-run-time" ], testId "board.watcherCard.elapsed" ] [ HH.text (runStatusText (map (liveElapsed p) c.live) (maybe c.limitSec (Just <<< _.limitSec) c.live)) ]
            ]
        ]
      else if w.byBridge && w.on && c.editable then
        [ HH.div [ cls [ "watcher-run-row" ] ]
            [ HH.button [ cls [ "chip", "watcher-run" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherRun w.id, HP.attr (HH.AttrName "aria-describedby") "watcher-run-hint", testId "board.watcherCard.run" ] [ HH.text "Run now" ]
            , HH.span [ cls [ "dim", "watcher-run-hint" ], HP.id "watcher-run-hint" ] [ HH.text (runHint c.limitSec) ]
            ]
        ]
      else if w.byBridge && w.on then [ HH.p [ cls [ "dim", "watcher-ro" ] ] [ HH.text "Run now is on the Mac's board." ] ]
      else []
  where
  when = (if w.nextAt > p.now then "in " <> span (w.nextAt - p.now) else "due now") <> " (" <> clock p.tz w.nextAt <> ")"

-- | Story #197 (AC1): the pass running now, its output so far as the bridge served it (secrets removed there), read
-- | again every second or two while the sheet is open. The newest lines stay in view (Utils.Dom keepAtEnd) unless he
-- | scrolled up to read.
livePart :: forall w. WatcherCard -> Array (HH.HTML w Action)
livePart c = case c.live of
  Nothing -> []
  Just l ->
    [ HH.h3 [ cls [ "watcher-card-h" ] ] [ HH.text "Output so far" ] ]
      <> (if l.cut then [ HH.p [ cls [ "dim", "watcher-output-note" ] ] [ HH.text "Earlier lines are not shown; these are the newest." ] ] else [])
      <>
        if l.output == "" then [ HH.p [ cls [ "dim" ], testId "board.watcherCard.liveEmpty" ] [ HH.text "Nothing printed yet." ] ]
        else [ HH.pre [ cls [ "watcher-output" ], HP.id "watcher-live-output", HP.tabIndex 0, HP.attr (HH.AttrName "aria-label") "Output so far", testId "board.watcherCard.live" ] [ HH.text l.output ] ]

-- | How long the running pass has run: what the bridge said when the card was read, plus the time since.
liveElapsed :: Props -> LiveRun -> Number
liveElapsed p l = l.elapsedMs + max 0.0 (p.now - p.loadedAt)

-- | "42 s", "3 min 05 s", "1 h 02 min".
elapsedText :: Number -> String
elapsedText ms =
  let
    s = floor (max 0.0 ms / 1000.0)
    two n = (if n < 10 then "0" else "") <> show n
  in
    if s < 60 then show s <> " s"
    else if s < 3600 then show (s / 60) <> " min " <> two (s `mod` 60) <> " s"
    else show (s / 3600) <> " h " <> two ((s / 60) `mod` 60) <> " min"

-- | A time limit in words: "45 s", "10 min".
limitText :: Number -> String
limitText sec = if sec < 60.0 then show (round sec) <> " s" else show (round (sec / 60.0)) <> " min"

-- | The words beside "Running now": "for 42 s · stopped if it runs past 10 min".
runStatusText :: Maybe Number -> Maybe Number -> String
runStatusText elapsed limit = joinWith " · " (maybe [] (\ms -> [ "for " <> elapsedText ms ]) elapsed <> maybe [] (\l -> [ "stopped if it runs past " <> limitText l ]) limit)

-- | What Run now does, beside it while nothing runs.
runHint :: Maybe Number -> String
runHint limit = "Runs once now, without waiting for the next run." <> maybe "" (\l -> " A run is stopped if it goes past " <> limitText l <> ".") limit

-- | Under a kept pass with no output: why (i: its place, newest first; the bridge keeps the newest keep outputs).
outputNote :: Int -> Int -> String
outputNote keep i = if i < keep then "No output kept for this run." else "Output is kept for the newest " <> show keep <> " runs only."

-- | The to-dos it holds open now: for the CI watcher its failures, each with whether a worker is on it.
openPart :: forall w. Props -> WatcherCard -> Array (HH.HTML w Action)
openPart p c =
  let
    rows = mapMaybe (\n -> find (\t -> t.id == n) c.todos) c.open
  in
    if null c.open then (if c.watcher.id == "ci" && (c.watcher.on || not c.watcher.byBridge) then [ HH.h3 [ cls [ "watcher-card-h" ] ] [ HH.text "Failures now" ], HH.p [ cls [ "dim" ], testId "board.watcherCard.noOpen" ] [ HH.text "None: every workflow it watches is green." ] ] else [])
    else
      [ HH.h3 [ cls [ "watcher-card-h" ] ] [ HH.text (openTitle c.watcher.id) ]
      , HH.ul [ cls [ "watcher-open" ], testId "board.watcherCard.open" ] (map (openRow p c.watcher.id) rows)
      ]

openTitle :: String -> String
openTitle id = if id == "ci" then "Failures now" else "Open now"

openRow :: forall w. Props -> String -> CardTodo -> HH.HTML w Action
openRow p wid t =
  HH.li [ cls [ "watcher-open-row" ], testId ("board.watcherCard.open." <> show t.id) ]
    [ HH.div [ cls [ "watcher-open-title" ] ] ([ todoLink p t.id t.title ] <> outLink "Run ↗" t.url)
    , HH.div [ cls [ "watcher-work", "tone-" <> workTone t.work ], testId ("board.watcherCard.work." <> show t.id) ] [ HH.text (if t.kind == "for-you" then "For you" else workText wid t.work) ]
    ]

-- | Whether a worker is on it, in words: "Agent on it: Fix CI (running)", "Agent Fix CI ended: failed", "No agent on it yet".
workText :: String -> Maybe CardWork -> String
workText _ = case _ of
  Nothing -> "No agent on it yet"
  Just w -> case w.st of
    Just st -> "Agent " <> w.label <> " stopped: " <> st
    Nothing -> case w.state of
      Just s | elem s [ "done", "failed", "stopped" ] -> "Agent " <> w.label <> " ended: " <> s
      Just s -> "Agent on it: " <> w.label <> " (" <> s <> ")"
      Nothing -> "Agent on it: " <> w.label

workTone :: Maybe CardWork -> String
workTone = case _ of
  Nothing -> "warn"
  Just w -> case w.st, w.state of
    Just _, _ -> "bad"
    _, Just s | elem s [ "failed", "stopped" ] -> "bad"
    _, Just "done" -> "dim"
    _, _ -> "ok"

-- | "3:04 PM · 2m ago": when a pass ended and how long ago (a row's When cell).
passWhen :: Number -> Number -> WatcherPass -> String
passWhen tz now ps = clock tz ps.at <> " · " <> ago (now - ps.at)

-- | "14 s", "2m": how long a pass took; Nothing when it did not say when it started (or took under a second).
passTook :: WatcherPass -> Maybe String
passTook ps = ps.startedAt >>= \s -> if ps.at - s >= 1000.0 then Just (took (ps.at - s)) else Nothing
  where
  took ms = if ms < 60000.0 then show (round (ms / 1000.0)) <> " s" else if ms < 3600000.0 then show (round (ms / 60000.0)) <> " min" else span ms

-- | "3:04 PM · 2m ago · took 4 s": when a pass ended, how long ago, how long it took.
passHead :: Number -> Number -> WatcherPass -> String
passHead tz now ps = passWhen tz now ps <> maybe "" (\t -> " · took " <> t) (passTook ps)

-- | A pass's row chip: Ok, Failed, or Interrupted (lost to a bridge restart).
passStatus :: WatcherPass -> { words :: String, tone :: String }
passStatus ps
  | ps.ok = { words: "OK", tone: "ok" }
  | ps.timedOut = { words: "Timed out", tone: "bad" }
  | ps.interrupted = { words: "Interrupted", tone: "warn" }
  | otherwise = { words: "Failed", tone: "bad" }

-- | A pass in one line, for its folded row: its error; else what it did, counted by kind in the order they first come
-- | ("4 new, 2 updated, 1 closed"), with the ones the bridge left out as "+3 more"; "nothing new" when it did nothing.
passSummary :: WatcherPass -> String
passSummary ps
  | ps.interrupted = "stopped by a bridge restart"
  | ps.timedOut = "ran past its time limit and was stopped"
  | not ps.ok = fromMaybe "failed" ps.error
  | null ps.actions && ps.more <= 0 = "nothing new"
  | otherwise = joinWith ", " (map (\d -> show (count d) <> " " <> d) (nub (map _.did ps.actions)) <> (if ps.more > 0 then [ "+" <> show ps.more <> " more" ] else []))
      where
      count d = length (filter (\a -> a.did == d) ps.actions)

-- | Whether a folded row is marked, and how: "bad" for a pass that failed or carries an error, "warn" for one that was
-- | interrupted or did something that wants a look (filed, reopened, failing, dropped: didTone's warn); Nothing: routine.
passMark :: WatcherPass -> Maybe String
passMark ps
  | (not ps.ok && not ps.interrupted) || isJust ps.error = Just "bad"
  | ps.interrupted || any (\a -> didTone a.did == "warn") ps.actions = Just "warn"
  | otherwise = Nothing

-- | The passes as a table (msg #890): one row each, newest first: its chip, when, how long, one line, and a mark when
-- | it failed or did something notable. A row is a <details>: the newest is open, a tap, a click, Enter or Space opens
-- | or folds any of them (the browser's own, so what he opened stays as he left it while the card reads again). Keyed
-- | by when the pass ended: a new pass comes in open at the top and the one it displaces folds.
passTable :: forall w. Props -> WatcherCard -> HH.HTML w Action
passTable p c =
  HH.div [ cls [ "watcher-pass-table" ] ]
    [ HH.div [ cls [ "watcher-pass-cols" ], HP.attr (HH.AttrName "aria-hidden") "true" ] (map (\t -> HH.span_ [ HH.text t ]) [ "Status", "When", "Took", "Result" ])
    , HK.ol [ cls [ "watcher-passes" ], testId "board.watcherCard.passes" ] (mapWithIndex (\i ps -> Tuple (show ps.at) (passRow p c (i == 0) i ps)) c.passes)
    ]

passRow :: forall w. Props -> WatcherCard -> Boolean -> Int -> WatcherPass -> HH.HTML w Action
passRow p c open i ps =
  HH.li [ cls [ "watcher-pass", clsIf (not ps.ok) (if ps.interrupted then "interrupted" else "failed") ] ]
    [ HH.element (HH.ElemName "details") ([ cls [ "watcher-pass-fold" ], testId ("board.watcherCard.pass." <> show i) ] <> (if open then [ HP.attr (HH.AttrName "open") "" ] else []))
        [ HH.element (HH.ElemName "summary") [ cls ([ "watcher-pass-row" ] <> maybe [] (\t -> [ "marked", "mark-" <> t ]) mark), testId ("board.watcherCard.passRow." <> show i) ]
            [ HH.span [ cls [ "watcher-pass-tag", "tone-" <> st.tone ] ] [ HH.text st.words ]
            , HH.span [ cls [ "watcher-pass-when" ] ] [ HH.text (passWhen p.tz p.now ps) ]
            , HH.span [ cls [ "watcher-pass-took", "dim" ] ] [ HH.text (fromMaybe "" (passTook ps)) ]
            , HH.span [ cls [ "watcher-pass-sum" ] ]
                ( maybe [] (\t -> [ HH.span [ cls [ "watcher-pass-mark", "tone-" <> t ], HP.title (if t == "bad" then "It failed" else "Worth a look"), testId ("board.watcherCard.passMark." <> show i) ] [ HH.text "●" ] ]) mark
                    <> [ HH.span [ cls [ "watcher-pass-sum-text" ] ] [ HH.text (passSummary ps) ] ]
                )
            , HH.span [ cls [ "watcher-pass-chev", "dim" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "›" ]
            ]
        , HH.div [ cls [ "watcher-pass-body" ] ]
            ( line "Checked" ps.checked
                <> line "Found" ps.found
                <> (if ps.interrupted then [ HH.div [ cls [ "dim" ] ] [ HH.text "A bridge restart stopped it; it ran again a minute later." ] ] else [])
                <> maybe [] (\e -> [ HH.div [ cls [ "watcher-pass-error" ] ] [ HH.text e ] ]) ps.error
                <> (if null ps.actions then (if ps.ok && not ps.interrupted then [ HH.div [ cls [ "dim" ] ] [ HH.text "Did nothing: nothing changed." ] ] else []) else [ HH.ul [ cls [ "watcher-actions" ] ] (map (actionRow p c) ps.actions) ])
                <> (if ps.more > 0 then [ HH.div [ cls [ "dim" ] ] [ HH.text ("and " <> show ps.more <> " more") ] ] else [])
                <> outputPart
            )
        ]
    ]
  where
  st = passStatus ps
  mark = passMark ps
  line k = maybe [] (\v -> [ HH.div [ cls [ "watcher-pass-line" ] ] [ HH.span [ cls [ "dim" ] ] [ HH.text (k <> " ") ], HH.text v ] ])
  -- story #197 (AC2): what the run printed (the bridge's own watchers; the newest few keep it)
  outputPart
    | not c.watcher.byBridge || ps.interrupted = []
    | otherwise = case ps.output of
        Just o ->
          [ HH.div [ cls [ "watcher-pass-line", "dim", "watcher-output-h" ] ] [ HH.text (if ps.cut then "Output (its last lines)" else "Output") ]
          , HH.pre [ cls [ "watcher-output" ], HP.tabIndex 0, HP.attr (HH.AttrName "aria-label") "Output of this run", testId ("board.watcherCard.output." <> show i) ] [ HH.text o ]
          ]
        Nothing -> [ HH.div [ cls [ "dim", "watcher-output-h" ], testId ("board.watcherCard.noOutput." <> show i) ] [ HH.text (outputNote 5 i) ] ]

actionRow :: forall w. Props -> WatcherCard -> WatcherAction -> HH.HTML w Action
actionRow p c a =
  HH.li [ cls [ "watcher-action" ] ]
    [ HH.span [ cls [ "watcher-did", "tone-" <> didTone a.did ] ] [ HH.text (upperFirst a.did) ]
    , HH.span [ cls [ "watcher-action-text" ] ]
        ( [ HH.text a.text ]
            <> maybe [] (\n -> [ HH.text " ", todoLink p n ("#" <> show n), HH.text " ", stateOf n ]) a.todo
            <> (if a.url == Nothing then [] else [ HH.text " " ])
            <> outLink "↗" a.url
        )
    ]
  where
  stateOf n = case find (\t -> t.id == n) c.todos of
    Just t -> HH.span [ cls [ "dim", "watcher-todo-state" ] ] [ HH.text (if t.done then "done" else maybe "open" (\w -> if maybe false (\s -> elem s [ "done", "failed", "stopped" ]) w.state then "open" else "agent on it") t.work) ]
    Nothing -> HH.text ""

-- | The tone of what a pass did: filed and reopened want a look, ticked and merged are good news.
didTone :: String -> String
didTone d
  | elem d [ "filed", "reopened", "failing", "dropped" ] = "warn"
  | elem d [ "ticked", "merged", "removed" ] = "ok"
  | otherwise = "dim"

-- | A link to a to-do on this board (it jumps there and closes the card); a to-do the board does not hold is named only.
todoLink :: forall w. Props -> Int -> String -> HH.HTML w Action
todoLink p n words =
  if elem n p.known then HH.button [ cls [ "ref", "watcher-todo" ], HP.type_ HP.ButtonButton, HP.title ("To-do #" <> show n), HE.onClick \_ -> Jump ("todo:" <> show n), testId ("board.watcherCard.todo." <> show n) ] [ HH.text words ]
  else HH.span [ cls [ "watcher-todo" ], HP.title ("To-do #" <> show n <> " (not on this board now)") ] [ HH.text words ]

outLink :: forall w. String -> Maybe String -> Array (HH.HTML w Action)
outLink words = maybe [] (\u -> [ HH.a [ cls [ "watcher-out" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer" ] [ HH.text words ] ])
