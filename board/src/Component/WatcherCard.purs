-- | A watcher's card (to-do #710): tapping a row of the Work view's Watchers group opens it. What the watcher watches
-- | (one line), when it runs next and what that pass will look at, Run now (the Mac's board, a watcher the bridge runs),
-- | the to-dos it holds open now (the CI watcher's red runs, each with whether a worker is on it), and its last passes,
-- | newest first: what each checked and found, and what came of it, each to-do a link to its row and each PR or run a
-- | link out. The bridge serves it all (GET /v1/watchers/<id>); only the time words are made here.
module Component.WatcherCard
  ( Props
  , sheet
  , didTone
  , workText
  , passHead
  , openTitle
  ) where

import Prelude

import Bridge.Types.Watcher (CardTodo, CardWork, Watcher, WatcherAction, WatcherCard, WatcherPass)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.View (testId)
import Component.WatchersHelpers (watcherBit)
import Data.Array (elem, find, mapMaybe, null)
import Data.Int (round)
import Data.Maybe (Maybe(..), maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (ago, clock, span)

-- | id and label: the row tapped (the card's own words come once it is read); card: Nothing while it loads; known: the
-- | to-dos this board holds (a link jumps to one of them; another is named, not linked).
type Props =
  { id :: String
  , label :: String
  , card :: Maybe WatcherCard
  , error :: Maybe String
  , now :: Number
  , tz :: Number
  , known :: Array Int
  }

sheet :: forall w. Props -> HH.HTML w Action
sheet p =
  HH.div [ cls [ "sheet", "watcher-sheet" ], testId "board.watcherCard", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") (p.label <> " watcher") ]
    [ HH.div [ cls [ "sheet-body" ] ]
        ( [ HH.div [ cls [ "watcher-card-head" ] ]
              [ HH.h2_ [ HH.text p.label ]
              , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherClose, testId "board.watcherCard.close" ] [ HH.text "Close" ]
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
    <> openPart p c
    <> [ HH.h3 [ cls [ "watcher-card-h" ] ] [ HH.text "Last passes" ] ]
    <>
      if null c.passes then [ HH.p [ cls [ "dim" ], testId "board.watcherCard.noPasses" ] [ HH.text (if w.byBridge && not w.on then "None yet: it is off." else "None kept yet. Each pass from now on is listed here.") ] ]
      else [ HH.ol [ cls [ "watcher-passes" ], testId "board.watcherCard.passes" ] (map (passRow p c) c.passes) ]
  where
  w = c.watcher
  bit = watcherBit p.now w

-- | The state in words: "Ok", "Failing: <error>", "Running now", ...
stateLine :: Number -> Watcher -> String
stateLine now w = case w.state of
  "ok" -> "Ok · last pass " <> ran
  "late" -> "Late: it missed two runs · last pass " <> ran
  "error" -> "Failing" <> maybe "" (\n -> " (" <> show n <> " in a row)") (if w.fails > 0 then Just w.fails else Nothing) <> ": " <> maybe "no detail" identity w.error
  "running" -> "Running now · last pass " <> ran
  "new" -> "On; it has not run yet"
  "off" -> "Off: turn it on in Settings > Watchers"
  _ -> "Last pass " <> ran
  where
  ran = maybe "never" (\at -> ago (now - at)) w.at

nextLine :: forall w. Props -> Watcher -> WatcherCard -> Array (HH.HTML w Action)
nextLine p w c =
  [ HH.div_
      [ HH.span [ cls [ "dim" ] ] [ HH.text (if w.byBridge then "Next run " else "Next report due ") ]
      , HH.text (if w.byBridge && not w.on then "none (off)" else when)
      ]
  , HH.div_ [ HH.span [ cls [ "dim" ] ] [ HH.text "It will check " ], HH.text c.next ]
  ]
    <>
      if w.byBridge && w.on && c.editable then [ HH.button [ cls [ "chip", "watcher-run" ], HP.type_ HP.ButtonButton, HP.disabled (w.state == "running"), HE.onClick \_ -> WatcherRun w.id, testId "board.watcherCard.run" ] [ HH.text (if w.state == "running" then "Running…" else "Run now") ] ]
      else if w.byBridge && w.on then [ HH.p [ cls [ "dim", "watcher-ro" ] ] [ HH.text "Run now is on the Mac's board." ] ]
      else []
  where
  when = (if w.nextAt > p.now then "in " <> span (w.nextAt - p.now) else "due now") <> " (" <> clock p.tz w.nextAt <> ")"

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

-- | "3:04 PM · 2m ago · 4 s": when a pass ended, how long ago, how long it took.
passHead :: Number -> Number -> WatcherPass -> String
passHead tz now ps = clock tz ps.at <> " · " <> ago (now - ps.at) <> maybe "" (\s -> if ps.at - s >= 1000.0 then " · took " <> took (ps.at - s) else "") ps.startedAt
  where
  took ms = if ms < 60000.0 then show (round (ms / 1000.0)) <> " s" else span ms

passRow :: forall w. Props -> WatcherCard -> WatcherPass -> HH.HTML w Action
passRow p c ps =
  HH.li [ cls [ "watcher-pass", clsIf (not ps.ok) (if ps.interrupted then "interrupted" else "failed") ] ]
    ( [ HH.div [ cls [ "watcher-pass-head" ] ]
          [ HH.span [ cls [ "watcher-pass-tag", "tone-" <> (if ps.ok then "ok" else if ps.interrupted then "dim" else "bad") ] ] [ HH.text (if ps.ok then "Ok" else if ps.interrupted then "Interrupted" else "Failed") ]
          , HH.span [ cls [ "dim" ] ] [ HH.text (passHead p.tz p.now ps) ]
          ]
      ]
        <> line "Checked" ps.checked
        <> line "Found" ps.found
        <> (if ps.interrupted then [ HH.div [ cls [ "dim" ] ] [ HH.text "A bridge restart stopped it; it ran again a minute later." ] ] else [])
        <> maybe [] (\e -> [ HH.div [ cls [ "watcher-pass-error" ] ] [ HH.text e ] ]) ps.error
        <> (if null ps.actions then (if ps.ok && not ps.interrupted then [ HH.div [ cls [ "dim" ] ] [ HH.text "Did nothing: nothing changed." ] ] else []) else [ HH.ul [ cls [ "watcher-actions" ] ] (map (actionRow p c) ps.actions) ])
        <> (if ps.more > 0 then [ HH.div [ cls [ "dim" ] ] [ HH.text ("and " <> show ps.more <> " more") ] ] else [])
    )
  where
  line k = maybe [] (\v -> [ HH.div [ cls [ "watcher-pass-line" ] ] [ HH.span [ cls [ "dim" ] ] [ HH.text (k <> " ") ], HH.text v ] ])

actionRow :: forall w. Props -> WatcherCard -> WatcherAction -> HH.HTML w Action
actionRow p c a =
  HH.li [ cls [ "watcher-action" ] ]
    [ HH.span [ cls [ "watcher-did", "tone-" <> didTone a.did ] ] [ HH.text a.did ]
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
