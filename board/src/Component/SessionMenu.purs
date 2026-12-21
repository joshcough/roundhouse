-- | Compact, Clear and Restart for the main Claude (story #357, docs/compact.md): one header chip, "Claude", left of the
-- | gear, opening a small menu of the three, each with one line saying what it does (greyed, with the bridge's reason,
-- | while it cannot act). Clear and Restart drop the conversation, so their tap asks first (the style guide: a question
-- | naming what is lost, a Secondary Cancel, then the Destructive answer). Compact opens a box for an optional note on
-- | what Claude should keep (to-do #2064). Only while the bridge sends `session` (the main
-- | Claude inside tmux); an older bridge sends only `compact`, and the board then draws Compact alone, as before.
module Component.SessionMenu
  ( SessionIn
  , CompactBox
  , chip
  , menu
  , afterWords
  , askText
  , refused
  , refusedText
  , whyText
  , restartHelp
  ) where

import Prelude

import Bridge.Types.Status (Compact, SessionCtl)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Maybe (Maybe(..), isJust, maybe)
import Component.Notices (sign)
import Data.String (Pattern(..), Replacement(..), contains, replace, toUpper, trim)
import Data.String.CodeUnits (length, take, takeRight)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

type SessionIn = { compact :: Maybe Compact, session :: Maybe SessionCtl, open :: Boolean, ask :: Maybe String, box :: CompactBox }

-- | Compact's box: the note, the request on its way, and why the last one failed.
type CompactBox = { note :: String, busy :: Boolean, error :: Maybe String }

-- | The header chip: nothing without `session` (the caller draws the old Compact button then).
chip :: forall w. SessionIn -> HH.HTML w Action
chip p = case p.session of
  Nothing -> HH.text ""
  Just _ ->
    HH.button
      [ cls [ "chip", "session-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SessionMenu (not p.open), HP.id "session-btn"
      , HP.title "Compact, clear or restart Claude", HP.attr (HH.AttrName "aria-expanded") (if p.open then "true" else "false")
      , HP.attr (HH.AttrName "aria-controls") "session-menu", testId "board.session"
      ]
      [ HH.text "Claude", chevron p.open ]
  where
  chevron open =
    SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 12.0, SA.height 12.0, SA.classes [ HH.ClassName "session-chev" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
      [ SE.path [ HP.attr (HH.AttrName "d") (if open then "M3.5 10 L8 5.5 L12.5 10" else "M3.5 6 L8 10.5 L12.5 6"), SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.8, HP.attr (HH.AttrName "stroke-linejoin") "round", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]

-- | The menu under the header (open), or the confirm of the one picked (ask).
menu :: forall w. SessionIn -> HH.HTML w Action
menu p = case p.session, p.compact of
  _, Just c | p.open && p.ask == Just "compact" -> panel (compactBox c) -- also from an older bridge's plain Compact button, which has no menu
  Just ctl, Just c | p.open ->
    panel
      case p.ask of
        Just k -> ask k ctl
        Nothing ->
          [ item "compact" "Compact" "Shortens the conversation to a summary. Claude keeps working where it was." c.ready c.why
          , item "clear" "Clear" "Starts an empty conversation. To-dos, stories, agents and files stay." ctl.clear.ready ctl.clear.why
          , item "restart" "Restart" "Quits Claude and starts it again in the same folder and profile, with an empty conversation. Running agents stop. Use it when Claude is stuck." ctl.restart.ready ctl.restart.why
          ]
  _, _ -> HH.text ""
  where
  panel = HH.div [ cls [ "session-menu" ], HP.id "session-menu", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Claude's conversation", testId "board.sessionMenu" ]
  compactBox c =
    let
      over = length (trim p.box.note) - c.noteMax
      line = case p.box.error of
        _ | over > 0 -> Just ("The note is too long: take out " <> show over <> (if over == 1 then " character." else " characters."))
        _ | p.box.busy -> Nothing
        _ | not c.ready -> Just ("Not now: " <> whyText "compact" c.why)
        e -> e
    in
      [ HH.div [ cls [ "session-ask" ], HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") "Compact the conversation", testId "board.session.ask.compact" ]
          [ HH.h3_ [ HH.label [ HP.for "compact-note" ] [ HH.text "What should Claude keep? (optional)" ] ]
          , HH.p [ HP.id "compact-hint" ] [ HH.text "Claude shortens the conversation to a summary. Name anything it must not lose, or leave this empty. ", HH.text ("At most " <> show c.noteMax <> " characters.") ]
          , HH.textarea
              [ cls [ "compact-input" ], HP.id "compact-note", HP.rows 3, HP.value p.box.note, HP.readOnly p.box.busy, HP.placeholder "For example: the plan we agreed on"
              , HP.attr (HH.AttrName "aria-describedby") "compact-hint", HE.onValueInput CompactDraft, HE.onKeyDown CompactKey, testId "board.compact.note"
              ]
          , HH.p [ cls [ "compact-keys", "dim" ] ] [ HH.span [ cls [ "for-keys" ] ] [ HH.text "Cmd or Ctrl+Return compacts. Esc closes and keeps your note; Cancel drops it." ], HH.span [ cls [ "for-touch" ] ] [ HH.text "Tap outside to close and keep your note; Cancel drops it." ] ]
          , HH.p [ cls [ "compact-problem" ], HP.attr (HH.AttrName "role") "status", testId "board.compact.problem" ] (maybe [] (\t -> [ sign "warning", HH.span_ [ HH.text t ] ]) line)
          , HH.div [ cls [ "session-ask-actions" ] ]
              [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CompactCancel, testId "board.compact.cancel" ] [ HH.text "Cancel" ]
              , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled (p.box.busy || over > 0 || not c.ready), HE.onClick \_ -> CompactSend, testId "board.compact.send" ] [ HH.text (if p.box.busy then "Compacting..." else "Compact") ]
              ]
          ]
      ]
  item k name desc ready why =
    HH.button
      [ cls [ "session-item", if ready then "ready" else "waiting" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SessionPick k
      , HP.attr (HH.AttrName "aria-disabled") (if ready then "false" else "true"), HP.id ("session-item-" <> k), testId ("board.session." <> k)
      ]
      [ HH.span [ cls [ "session-item-name" ] ] [ HH.text name ]
      , HH.span [ cls [ "session-item-desc" ] ] [ HH.text (if ready || why == "" then desc else (if k == "restart" && isJust (restartHelp why) then "" else "Not now: ") <> whyText k why) ]
      ]
  ask k ctl =
    let
      t = askText k ctl
    in
      [ HH.div [ cls [ "session-ask" ], HP.attr (HH.AttrName "role") "alertdialog", HP.attr (HH.AttrName "aria-label") t.title, testId ("board.session.ask." <> k) ]
          [ HH.h3_ [ HH.text t.title ]
          , HH.p_ [ HH.text t.body ]
          , HH.div [ cls [ "session-ask-actions" ] ]
              [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SessionCancel, HP.id "session-cancel", testId "board.session.cancel" ] [ HH.text "Cancel" ]
              , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SessionConfirm k, testId ("board.session.confirm." <> k) ] [ HH.text t.yes ]
              ]
          ]
      ]

-- | The confirm's question, what is lost, and the answer's words (the style guide: never OK or Yes).
askText :: String -> SessionCtl -> { title :: String, body :: String, yes :: String }
askText k ctl =
  if k == "restart" then
    { title: "Restart Claude?"
    , body: "Claude quits and starts again in the same folder and profile, with an empty conversation."
        <> (if ctl.restart.midTurn then " It is in the middle of a turn: that turn stops." else "")
        <> count ctl.restart.workers " running agent stops with it." " running agents stop with it."
        <> count ctl.restart.cards " waiting card closes." " waiting cards close."
        <> " To-dos, stories and files stay."
    , yes: "Restart Claude"
    }
  else
    { title: "Clear Claude's conversation?"
    , body: "Claude forgets this conversation and starts an empty one. To-dos, stories, agents and files stay."
    , yes: "Clear conversation"
    }
  where
  count n one many = if n <= 0 then "" else " " <> show n <> (if n == 1 then one else many)

-- | To-do #2134: a refused Compact, Clear or Restart (and one Claude did not come back from), in the header's status words:
-- | a warning sign, the words, and a close button.
refused :: forall w. String -> String -> HH.HTML w Action
refused id t =
  HH.span [ cls [ "session-refused" ], testId id, HP.attr (HH.AttrName "role") "alert" ]
    [ sign "warning"
    , HH.span [ cls [ "session-refused-text" ] ] [ HH.text t ]
    , HH.button [ cls [ "session-refused-close" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SessionRefusedClose, HP.id (id <> ".close"), HP.title "Close (Esc)", HP.attr (HH.AttrName "aria-label") "Close this message", testId (id <> ".close") ] [ HH.text "×" ]
    ]

-- | What did not happen, then why.
refusedText :: String -> String -> String
refusedText k why = head <> (if why == "" then "." else (if capital then ". " else ": ") <> dotted (whyText k why))
  where
  head = case k of
    "restart" -> "Claude was not restarted"
    "clear" -> "The conversation was not cleared"
    _ -> "The conversation was not compacted"
  capital = let c = take 1 why in toUpper c == c -- a sentence of its own ("2 agents are ..."), not a clause
  dotted t = if takeRight 1 t == "." then t else t <> "."

-- | The bridge's reason in the board's words (thin bridge): a worker is an agent, as in the Work lane
-- | (which also shows the paused and queued ones the bridge counts here, so "not finished", not "running"), and a
-- | Restart refused for how Claude was started says how to start it.
whyText :: String -> String -> String
whyText k why = case restartHelp why of
  Just how | k == "restart" -> how
  _ -> replace (Pattern "worker is still running") (Replacement "agent has not finished") (replace (Pattern "workers are still running") (Replacement "agents have not finished") why)

-- | How to start Claude so the board can restart it, when the reason (bridge/compact.mjs launcherCommand, paneCheck) is
-- | how it was started; Nothing for a reason that passes by itself (busy, scrolled back).
restartHelp :: String -> Maybe String
restartHelp why = case unit of
  _ | has "not started by a Roundhouse launcher" -> Just ("Restart only works when Roundhouse's launcher started Claude, and it did not start this one. " <> start ".")
    | has "would not start it fresh" || has "would run that prompt again" -> Just (why <> " " <> start (if has "prompt" then ", without a prompt." else ", without that option."))
    | has "tmux is not installed" -> Just ("Claude is not running in tmux, which Restart needs. Install it first: brew install tmux. " <> start ".")
    | has "not running inside tmux" || has "not running in the tmux pane" || has "tmux pane is gone" -> Just ("Claude is not running in the terminal window the board knows, so the board cannot restart it. " <> start ".")
  _ -> Nothing
  where
  has p = contains (Pattern p) why
  start end = "To make Restart work: quit Claude, then start it from your Roundhouse folder with bin/roundhouse-claude" <> end

-- | The status words while a Clear or Restart comes back, and when it did not (then: look at its terminal).
-- | until: when the words go (0: while the state lasts); "back" is said for a minute after the press.
afterWords :: SessionCtl -> Maybe { text :: String, bad :: Boolean, until :: Number, at :: Number, done :: Boolean }
afterWords ctl = case ctl.after of
  Just a | a.state == "lost" -> Just { text: a.why, bad: true, until: 0.0, at: a.at, done: true }
  Just a | a.state == "waiting" || a.state == "waking" -> Just { text: (if a.kind == "restart" then "Restarting Claude..." else "Clearing Claude's conversation..."), bad: false, until: 0.0, at: a.at, done: false }
  Just a | a.state == "back" -> Just { text: (if a.kind == "restart" then "Claude restarted." else "Conversation cleared."), bad: false, until: a.at + 60000.0, at: a.at, done: true }
  _ -> Nothing
