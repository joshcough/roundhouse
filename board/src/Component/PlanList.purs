-- | Story #177: the drawing the Plan and Jira lanes share, so a Jira issue reads like a story: one row (rank, title, tag,
-- | state word, criteria progress, lines under it, and the live work strip), a group with its heading and count, the
-- | folded Done group, and the page shell (Back, title, facts). Taken out of PlanPanel without changing its look. The
-- | row is a card holding the open button; the work strip's links and Copy sit beside it, never inside it (no nested
-- | interactive elements). Every word is a text node.
module Component.PlanList
  ( Item
  , Line
  , AskView
  , askButton
  , rowAskButton
  , askBox
  , askNote
  , replyButton
  , row
  , group
  , fold
  , stateChip
  , progressBits
  , workStrip
  , workFacts
  ) where

import Prelude

import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.PlanHelpers (ReplyView, Work, askBtnId)
import Component.View (empty, testId)
import Component.VoiceReply (replyIcon, voiceRow)
import Data.Array (length, null)
import Data.String as S
import Data.String (toLower, trim)
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Web.UIEvent.MouseEvent as ME

-- | One line under a row's head: its classes, its test id, its words.
type Line = { cls :: Array String, tid :: String, text :: String }

-- | A row. rank: the number before the title (Nothing: none); rankWord: a word in its place ("Not ranked yet").
-- | tid: the open button's test id. key: the test-id suffix of its parts. muted: the title dimmed (closed).
type Item =
  { key :: String
  , tid :: String
  , rank :: Maybe Int
  , rankWarn :: Boolean -- story #399: planned before its own blocker (the number drawn with a warning mark)
  , rankWord :: Maybe String
  , title :: String
  , tag :: String
  , tagTitle :: String
  , tagMono :: Boolean
  , state :: { word :: String, tone :: String }
  , stateCls :: String
  , progress :: Maybe { done :: Int, total :: Int }
  , noProgress :: Maybe String
  , lines :: Array Line
  , work :: Array Work
  , open :: Action
  , label :: String
  , ask :: Maybe AskView -- story #414: Ask Claude about this row (Nothing: the Jira rows)
  , reply :: Maybe ReplyView -- to-do #2469: Reply on a work-order row (a to-do or a story): the chat composer, tagged for it
  }

-- | The Reply button: the To do tab's own (RowActions, .row-reply), with its word where the card has room for it. It
-- | shares the card's state line (to-do #2494: on a line of its own it made every card taller).
replyButton :: forall w. String -> ReplyView -> HH.HTML w Action
replyButton tid r =
  HH.button
    [ cls [ "row-reply", "plan-act-btn" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyTo r.reply, testId tid
    , HP.title ("Reply in Chat: your message says it is about " <> r.name)
    , HP.attr (HH.AttrName "aria-label") ("Reply to Claude about " <> r.name <> ": " <> (if S.length r.title > 80 then S.take 79 r.title <> "…" else r.title))
    ]
    [ HH.span [ cls [ "reply-mark" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ replyIcon ], HH.span [ cls [ "reply-word", "act-face" ] ] [ HH.text "Reply" ] ]

-- | Story #414: Ask Claude about a story. ref and title name it; section is the page section it was asked from (Nothing:
-- | from the story as a whole); open: its box is showing here; text: the words typed; busy: Ask Claude is sending; note:
-- | what the last Ask did, in words.
type AskView = { ref :: String, title :: String, section :: Maybe String, open :: Boolean, text :: String, busy :: Boolean, note :: Maybe { text :: String, bad :: Boolean } }

-- | The Ask button: a Secondary chip at 44 px on a touch screen, naming the story (and section) to a screen reader.
askButton :: forall w. String -> AskView -> HH.HTML w Action
askButton tid a =
  HH.button
    [ cls [ "chip", "plan-ask-btn" ], HP.type_ HP.ButtonButton, HP.id (askBtnId a.ref a.section), HE.onClick \_ -> PlanAskOpen a.ref a.section, testId tid
    , HP.attr (HH.AttrName "aria-expanded") (if a.open then "true" else "false")
    , HP.attr (HH.AttrName "aria-label") ("Ask Claude about " <> a.title <> maybe "" (\s -> ", " <> s) a.section)
    ]
    [ HH.text "Ask Claude" ]

-- | The same on a story's row, small, where Reply is on the others ("Ask" alone on a narrow card).
rowAskButton :: forall w. String -> AskView -> HH.HTML w Action
rowAskButton tid a =
  HH.button
    [ cls [ "plan-act-btn", "plan-row-askbtn" ], HP.type_ HP.ButtonButton, HP.id (askBtnId a.ref a.section), HE.onClick \_ -> PlanAskOpen a.ref a.section, testId tid
    , HP.attr (HH.AttrName "aria-expanded") (if a.open then "true" else "false")
    , HP.attr (HH.AttrName "aria-label") ("Ask Claude about " <> a.title)
    ]
    [ HH.span [ cls [ "act-face" ] ] [ HH.text "Ask", HH.span [ cls [ "ask-who" ] ] [ HH.text " Claude" ] ] ]

-- | The box under it: the tag it sends in words, the question, Ask Claude (Primary) and Cancel. The tag is shown, not
-- | typed, so deleting it can never turn the question into a plain chat message.
askBox :: forall w. String -> AskView -> Array (HH.HTML w Action)
askBox tid a =
  if not a.open then []
  else
    [ HH.div [ cls [ "plan-askbox" ], testId tid, HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("Ask Claude about " <> a.title) ]
        [ HH.p [ cls [ "plan-ask-re", "dim" ], testId (tid <> ".re") ]
            [ HH.text ("Re: story " <> a.ref <> maybe "" (\s -> " · from " <> s) a.section) ]
        , HH.textarea
            [ cls [ "plan-ask-input" ], HP.id "plan-ask-input", HP.rows 3, HP.value a.text, HP.disabled a.busy
            , HP.placeholder ("Your question about " <> maybe "this story" (\s -> "the " <> toLower s) a.section)
            , HP.attr (HH.AttrName "aria-label") ("Your question about " <> a.title <> maybe "" (\s -> ", " <> s) a.section)
            , HE.onValueInput PlanAskInput, HE.onKeyDown PlanAskKey, testId (tid <> ".input")
            ]
        , HH.p [ cls [ "plan-ask-hint", "dim" ] ] [ HH.text "Claude answers in Chat and posts the answer under the story on GitHub. Cmd or Ctrl+Return sends; Escape closes." ]
        , HH.div [ cls [ "plan-ask-btns" ] ]
            [ HH.button [ cls [ "send", "plan-ask-send" ], HP.type_ HP.ButtonButton, HP.disabled (a.busy || trim a.text == ""), HE.onClick \_ -> PlanAskSend, testId (tid <> ".send") ] [ HH.text (if a.busy then "Sending…" else "Send question") ]
            , HH.button [ cls [ "chip", "plan-ask-cancel" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanAskCancel, testId (tid <> ".cancel") ] [ HH.text "Cancel" ]
            ]
        ]
    ]

-- | What the last Ask did (sent, or not sent and why), under the story it was for.
askNote :: forall w. String -> AskView -> Array (HH.HTML w Action)
askNote tid a = case a.note of
  Just n | not a.open -> [ HH.p [ cls [ "plan-ask-note", clsIf n.bad "plan-warn" ], testId tid, HP.attr (HH.AttrName "role") "status" ] [ HH.text n.text ] ]
  _ -> []

row :: forall w. String -> Item -> HH.HTML w Action
row ids it =
  HH.div [ cls [ "row", "plan-row", it.stateCls, clsIf (not (null it.work)) "has-work" ] ]
    -- the open button lies under the card's words, over its whole face (its label says them all), so Reply can share a
    -- line with them and is still no button inside a button
    ( [ HH.div [ cls [ "plan-card" ] ]
          [ HH.button [ cls [ "plan-open" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> it.open, testId it.tid, HP.attr (HH.AttrName "aria-label") it.label ] []
          , HH.div [ cls [ "plan-words" ] ]
              ( [ HH.span [ cls [ "row-head" ], hidden ] (rank <> [ HH.span [ cls [ "title" ] ] [ HH.text it.title ] ])
                , HH.div [ cls [ "plan-state" ] ] ([ HH.span [ cls [ "facts", "plan-facts" ], hidden ] facts ] <> act)
                ]
                  <> map (\l -> HH.span [ cls ([ "plan-line" ] <> l.cls), hidden, testId l.tid ] [ HH.text l.text ]) it.lines
              )
          ]
      ]
        <> (if null it.work then [] else [ workStrip (ids <> ".work." <> it.key) it.work ])
        <> maybe [] (\a -> askBox (ids <> ".askbox." <> it.key) a <> askNote (ids <> ".asknote." <> it.key) a) it.ask
    )
  where
  hidden = HP.attr (HH.AttrName "aria-hidden") "true"
  rank = case it.rank of
    Just n -> [ HH.span [ cls [ "plan-rank", "mono", clsIf it.rankWarn "warn" ], testId (ids <> ".rank." <> it.key) ] ((if it.rankWarn then [ HH.span [ cls [ "rank-mark" ], hidden ] [] ] else []) <> [ HH.text (show n) ]) ]
    Nothing -> []
  facts =
    [ HH.span [ cls ([ "src-tag", "plan-repo" ] <> (if it.tagMono then [ "mono" ] else [])), HP.title it.tagTitle ] [ HH.text it.tag ]
    , stateChip it.state
    ]
      <> maybe [] (\w -> [ HH.span [ cls [ "plan-unranked", "dim" ] ] [ HH.text w ] ]) it.rankWord
      <> progressBits (ids <> ".progress." <> it.key) it.progress it.noProgress
  -- the row's one button, at the end of its state line
  act = maybe [] (\a -> [ rowAskButton (ids <> ".ask." <> it.key) a ]) it.ask <> maybe [] (\r -> [ HH.span [ cls [ "reply-pair" ] ] [ replyButton (ids <> ".reply." <> it.key) r, voiceRow [ "plan-act-btn" ] (ids <> ".reply." <> it.key) ("Reply to " <> r.name) r.reply ] ]) it.reply

-- | A group: its heading with the count, a note when it has one, the rows.
group :: forall w. String -> { key :: String, title :: String, rows :: Array Item, note :: Maybe String } -> Array (HH.HTML w Action) -> HH.HTML w Action
group ids g after =
  HH.section [ cls [ "plan-group" ], testId (ids <> ".group." <> g.key) ]
    ( [ HH.h3 [ cls [ "group" ] ] [ HH.text (g.title <> " " <> show (length g.rows)) ] ]
        <> maybe [] (\n -> [ empty (ids <> ".group." <> g.key <> ".empty") n ]) g.note
        <> after
        <> [ HH.div [ cls [ "rows" ] ] (map (row ids) g.rows) ]
    )

-- | The Done group, folded until opened.
fold :: forall w. String -> { title :: String, open :: Boolean, toggle :: Boolean -> Action, rows :: Array Item } -> HH.HTML w Action
fold ids f =
  HH.section [ cls [ "plan-group" ], testId (ids <> ".group.done") ]
    ( [ HH.button [ cls [ "group", "plan-fold" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> f.toggle (not f.open), HP.attr (HH.AttrName "aria-expanded") (if f.open then "true" else "false"), testId (ids <> ".doneFold") ]
          [ HH.text ((if f.open then "▾ " else "▸ ") <> f.title <> " " <> show (length f.rows)) ]
      ]
        <> (if f.open then [ HH.div [ cls [ "rows" ] ] (map (row ids) f.rows) ] else [])
    )

stateChip :: forall w i. { word :: String, tone :: String } -> HH.HTML w i
stateChip st = HH.span [ cls [ "state-word", "tone-" <> st.tone ] ] [ HH.span [ cls [ "state-dot" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.text st.word ]

progressBits :: forall w i. String -> Maybe { done :: Int, total :: Int } -> Maybe String -> Array (HH.HTML w i)
progressBits tid pr none = case pr of
  Just p ->
    [ HH.span [ cls [ "plan-progress" ], testId tid ]
        [ HH.progress [ cls [ "plan-bar", clsIf (p.done == p.total) "full" ], HP.max (toNumber p.total), HP.value (toNumber p.done), HP.attr (HH.AttrName "aria-hidden") "true" ] []
        , HH.text (show p.done <> " of " <> show p.total)
        ]
    ]
  Nothing -> maybe [] (\t -> [ HH.span [ cls [ "plan-progress", "dim" ] ] [ HH.text t ] ]) none

-- | The live work under a row (AC1): per agent, one line each of agent, branch, worktree (with Copy) and pull request.
workStrip :: forall w. String -> Array Work -> HH.HTML w Action
workStrip tid ws = HH.div [ cls [ "plan-work" ], testId tid ] (map (\w -> HH.div [ cls [ "plan-work-one" ] ] (workFacts tid w)) ws)

-- | One agent's facts, each labelled: Agent (its Work row), Branch (the forge's branch page when known), Worktree (the
-- | path, selectable, and Copy), Pull request (the forge page; an MR row also opens in the MRs lane).
workFacts :: forall w. String -> Work -> Array (HH.HTML w Action)
workFacts tid w =
  [ fact "Agent"
      [ HH.a [ cls [ "plan-work-link" ], HP.href ("#row-agent-" <> w.agent.id), testId (tid <> ".agent." <> w.agent.id) ] [ HH.text w.agent.label ]
      , HH.span [ cls [ "dim" ] ] [ HH.text (if w.agent.state == "" then "" else " · " <> w.agent.state) ]
      ]
  ]
    <> maybe [] (\b -> [ fact "Branch" ([ link (tid <> ".branch." <> w.agent.id) b.url [ "mono" ] b.name ] <> maybe [] (\r -> [ HH.span [ cls [ "dim" ] ] [ HH.text (" in " <> r) ] ]) b.repo) ]) w.branch
    <> maybe []
      ( \p ->
          [ HH.div [ cls [ "plan-work-fact", "plan-worktree" ] ]
              [ HH.span [ cls [ "k", "dim" ] ] [ HH.text "Worktree" ]
              , HH.span [ cls [ "v", "mono" ], testId (tid <> ".worktree." <> w.agent.id) ] [ HH.text p ]
              , HH.button [ cls [ "chip", "copy-btn", "plan-copy" ], HP.type_ HP.ButtonButton, HE.onClick \e -> CopyText p (ME.toEvent e), testId (tid <> ".copy." <> w.agent.id), HP.attr (HH.AttrName "aria-label") "Copy the worktree path" ]
                  [ HH.span [ cls [ "copy-label" ] ] [ HH.text "Copy" ], HH.span [ cls [ "copy-done" ], HP.attr (HH.AttrName "aria-live") "polite" ] [ HH.text "Copied" ], HH.span [ cls [ "copy-fail" ] ] [ HH.text "Select and copy" ] ]
              ]
          ]
      )
      w.worktree
    <> maybe [] (\p -> [ fact (if p.change == Nothing then "Story's pull request" else "Agent's pull request") [ link (tid <> ".pr." <> w.agent.id) p.url [] (p.text <> maybe "" (const " ↗") p.url) ] ]) w.pr
  where
  fact k v = HH.div [ cls [ "plan-work-fact" ] ] ([ HH.span [ cls [ "k", "dim" ] ] [ HH.text k ] ] <> [ HH.span [ cls [ "v" ] ] v ])
  link t url extra words = case url of
    Just u -> HH.a [ cls ([ "plan-work-link" ] <> extra), HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", testId t ] [ HH.text words ]
    Nothing -> HH.span [ cls extra, testId t ] [ HH.text words ]
