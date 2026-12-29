-- | One row-action model for every card on the board (2026-12-12, "reply everywhere"; design reviewed by Fable):
-- | Work (agents, jobs, services), To do and MRs rows all end their head line with the same bar, in the same place:
-- | a kind's extras, then "↩ Reply" (the chat composer with a chip naming the row; `q` on the cursor's row does the same).
-- | The bar is in the line's flow, never drawn over it, so it covers no title, chip, number or button, of its own row or
-- | the one above (to-dos #2139, #2063: it had floated on the card's top edge). With a mouse Reply is a small "↩", quiet
-- | until the row is hovered, the cursor's or focused; under a finger it is a 44 px button with its word. An extra is
-- | never faded.
-- |
-- | The word is Reply on every row, a question's and a review comment's too (to-do #2143); a reply ticks a question only
-- | when it is one of its options (to-do #683).
-- |
-- | Extras: a to-do question whose card is in Chat (Allow / Deny, options) adds "Answer in Chat" (shows the card) and its
-- | Reply only asks about it; an MR of his with something to fix adds
-- | "Fix it". A Work row has Reply alone: "This is wrong" and "Hide rows like this" stay in its opened details.
-- |
-- | Priority (msg 183): an open to-do's head line also has its priority chip ("High", "Normal", "Low"); one click
-- | moves it to the next level (normal → high → low → normal) and the bridge keeps it as his choice, which Claude's
-- | --todo-priority no longer overrides.
module Component.RowActions
  ( Bar
  , priorityChip
  , priorityWord
  , Extra
  , ReplyBtn
  , todoBar
  , agentBar
  , AskState
  , askSent
  , changeBar
  , todoReply
  , render
  , showCard
  , renderSvg
  , nodeBar
  , barWidth
  ) where

import Prelude

import Bridge.Types.Agent (Agent)
import Bridge.Types.Graph (Node, isTodo)
import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo, handActions, isCardQuestion, nextPriority)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.AgentsHelpers (kindOf)
import Component.ChatHelpers (Reply, agentReply, changeReply)
import Component.View (testId)
import Component.VoiceReply (voiceRow)
import Data.Array (elem, find, foldl, uncons)
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), length, stripPrefix)
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Web.UIEvent.KeyboardEvent as KE
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

type ReplyBtn = { label :: String, title :: String, aria :: String, reply :: Reply }

-- | `key` names it in its test id: ai.<panel>.<key>.<row>.
type Extra = { key :: String, label :: String, title :: String, action :: Action, disabled :: Boolean }

type Bar = { reply :: ReplyBtn, extras :: Array Extra }

todoReply :: Todo -> Maybe Reply
todoReply t = Just { kind: "todo", id: t.id, ref: "", snippet: "" }

-- | Chat with this question's card in view and lit for a moment (UI review: with Chat already on screen nothing moved).
showCard :: Todo -> Action
showCard t = maybe ShowCards (\a -> Jump ("ask:" <> a)) t.ask

todoBar :: Todo -> Bar
todoBar t =
  { reply:
      { label: "↩ Reply" -- to-do #2143: one word for one action (the chat box, naming the row), whatever the row is
      , title:
          if question then "Reply to Claude: your answer in the chat marks this question done (q)"
          else if t.source == "review" then "Reply to Claude about this comment; to answer the reviewer, open the comment (q)"
          else if card then "Reply to Claude about this; Allow or Deny is on its card in Chat (q)"
          else "Reply to Claude about this (q)"
      , aria: "Reply to to-do #" <> show t.id
      , reply: { kind: "todo", id: t.id, ref: "", snippet: "" }
      }
  , extras:
      (if card && not t.done then [ { key: "answer", label: "Answer in Chat", title: "Its card is in Chat: answer it there", action: showCard t, disabled: false } ] else [])
        <> (if elem "back" (handActions t) then [ { key: "back", label: "Bring back", title: "Back to " <> backTo <> " (it stays " <> backWhose <> ")", action: LaterTodo t.id false, disabled: false } ] else [])
        <> (if elem "dismiss" (handActions t) then [ { key: "dismiss", label: "Dismiss", title: "Hide it until its " <> t.source <> " reports something new (Undo brings it back)", action: DismissTodo t.id, disabled: false } ] else [])
  }
  where
  card = isCardQuestion t
  question = t.source == "question" && not card
  backTo = if map _.for t.later == Just "claude" then "Claude's work" else "Needs you"
  backWhose = if map _.for t.later == Just "claude" then "Claude's" else "yours"

-- | A level in words: "High", "Normal", "Low".
priorityWord :: String -> String
priorityWord = case _ of
  "high" -> "High"
  "low" -> "Low"
  _ -> "Normal"

-- | The priority chip on an open to-do (`busy`: a change in flight). The word always says the level (colour is never the
-- | only sign); High has an up mark, Low a down mark. Its test id: ai.todos.prio.<row>.
priorityChip :: forall w. Boolean -> Todo -> HH.HTML w Action
priorityChip busy t =
  HH.button
    [ cls [ "prio", "prio-" <> t.priority, clsIf t.prioMine "mine" ]
    , HP.type_ HP.ButtonButton
    , HP.disabled busy
    , HE.onClick \_ -> PriorityTodo t.id next
    , HP.title ("Priority: " <> priorityWord t.priority <> (if t.prioMine then " (your choice)" else " (Claude's guess)") <> ". Click for " <> priorityWord next)
    , HP.attr (HH.AttrName "aria-label") ("Priority of #" <> show t.id <> ": " <> priorityWord t.priority <> ". Change to " <> priorityWord next)
    , testId ("ai.todos.prio." <> show t.id)
    ]
    [ HH.text (mark <> priorityWord t.priority) ]
  where
  next = nextPriority t.priority
  mark = case t.priority of
    "high" -> "▲ "
    "low" -> "▽ "
    _ -> ""

-- | Story #170: ❓ on any Work row asks Claude about it in one tap (a REACTION line naming the row, like a tapback on a
-- | note). Not in this hover bar (UI review: a mouse hid "sent", and on a touch screen it was small and crowded): the Work
-- | row draws it on its own action line (AgentsPanel). Sent: while on its way, and for 15 minutes after the bridge took it.
type AskState = { now :: Number, asking :: Array String }

askAgainMs :: Number
askAgainMs = 15.0 * 60000.0

askSent :: AskState -> Agent -> Boolean
askSent w a = elem a.id w.asking || maybe false (\t -> w.now - t < askAgainMs) a.asked

agentBar :: Agent -> Bar
agentBar a =
  { reply: { label: "↩ Reply", title: "Reply to Claude about this " <> kindOf a <> " (q)", aria: "Reply to " <> kindOf a <> " " <> a.label, reply: agentReply a }
  , extras: []
  }

-- | `fix`: Just the "Fix it" state when the row has something to fix and its question is not open: sending or not.
changeBar :: Maybe { sending :: Boolean } -> Change -> Bar
changeBar fix c =
  { reply: { label: "↩ Reply", title: "Reply to Claude about this change (q)", aria: "Reply to change " <> c.ref, reply: changeReply c }
  , extras: case fix of
      Just f -> [ { key: "fix", label: if f.sending then "Sending..." else "Fix it", title: "Send Claude what to fix on this change (asks first)", action: FixAsk c.id, disabled: f.sending } ]
      Nothing -> []
  }

-- | The bar, the last thing on a row's head line: extras, then Reply.
render :: forall w. String -> String -> Bar -> HH.HTML w Action
render panel key b =
  HH.span [ cls [ "row-act" ], testId ("ai." <> panel <> ".actions." <> key) ]
    ( map extra b.extras
        <>
          [ HH.button
              [ cls [ "row-reply" ]
              , HP.type_ HP.ButtonButton
              , HE.onClick \_ -> ReplyTo b.reply.reply
              , HP.title b.reply.title
              , HP.attr (HH.AttrName "aria-label") b.reply.aria
              , testId ("ai." <> panel <> ".reply." <> key)
              ]
              [ HH.span [ cls [ "reply-mark" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "↩" ]
              , HH.span [ cls [ "reply-word", "act-face" ] ] [ HH.text (fromMaybe b.reply.label (stripPrefix (Pattern "↩ ") b.reply.label)) ]
              ]
          , voiceRow [] ("ai." <> panel <> ".reply." <> key) b.reply.aria b.reply.reply
          ]
    )
  where
  extra e = HH.button [ cls [ "row-extra", "extra-" <> e.key ], HP.type_ HP.ButtonButton, HP.disabled e.disabled, HE.onClick \_ -> e.action, HP.title e.title, testId ("ai." <> panel <> "." <> e.key <> "." <> key) ] [ HH.span [ cls [ "act-face" ] ] [ HH.text e.label ] ]

-- | A graph box's bar (2026-12-12, "all cards"): the same model as the list rows, built from the row the box
-- | stands for: a to-do by number (its question's Answer / Answer in Chat as in the list), an MR by id (Fix it when
-- | the list shows it), an agent by id. `fix` is the list's own rule for an MR; a row not found still gets Reply.
nodeBar :: { todos :: Array Todo, changes :: Array Change, agents :: Array Agent, fix :: Change -> Maybe { sending :: Boolean } } -> Node -> Maybe Bar
nodeBar w n
  | isTodo n = case n.todo of
      Just i -> Just case find (\t -> t.id == i) w.todos of
        Just t -> todoBar t
        Nothing -> plain ("Reply to to-do #" <> show i) { kind: "todo", id: i, ref: "", snippet: "" }
      Nothing -> Nothing
  | n.type == "change" = case n.change of
      Just i -> Just case find (\c -> c.id == i) w.changes of
        Just c -> changeBar (w.fix c) c
        Nothing -> plain ("Reply to change " <> fromMaybe i n.label) { kind: "change", id: 0, ref: i, snippet: "" }
      Nothing -> Nothing
  | n.type == "agent" = case n.agent of
      Just i -> Just case find (\a -> a.id == i) w.agents of
        Just a -> agentBar a
        Nothing -> plain ("Reply to agent " <> fromMaybe i n.label) { kind: "agent", id: 0, ref: i, snippet: fromMaybe i n.label }
      Nothing -> Nothing
  | otherwise = Nothing

plain :: String -> Reply -> Bar
plain aria r = { reply: { label: "↩ Reply", title: "Reply to Claude about this (q)", aria, reply: r }, extras: [] }

-- | A button's width in the SVG bar: its label's characters and padding.
barWidth :: String -> Number
barWidth l = 14.0 + 6.2 * toNumber (length l)

-- | The same bar on a graph box: the "↩" circle (and extras left of it) floats over the box's top-right corner, in the gap
-- | above it, clear of the MR tag and title. A sibling of the box, never inside it, so a click here does not jump to the
-- | row. `x`/`y`/`w`: the box's top edge. Hidden until the box is hovered or focused (CSS .gact), dimmed on touch.
renderSvg :: forall w. String -> String -> Bar -> { x :: Number, y :: Number, w :: Number } -> HH.HTML w Action
renderSvg panel key b r = SE.g [ SA.classes [ HH.ClassName "gact" ], testId ("ai." <> panel <> ".actions." <> key) ] (go (r.x + r.w - 6.0) (foldl (\acc x -> [ x ] <> acc) [] items))
  where
  items = map (\e -> { cls: "gx", id: panel <> "." <> e.key <> "." <> key, label: e.label, title: e.title, aria: e.label, action: e.action, off: e.disabled }) b.extras
    <> [ { cls: "gr", id: panel <> ".reply." <> key, label: "↩", title: b.reply.title, aria: b.reply.aria, action: ReplyTo b.reply.reply, off: false } ]
  cy = r.y - 8.0
  go _ [] = []
  go right xs = case uncons xs of
    Nothing -> []
    Just { head: i, tail } ->
      let
        bw = if i.cls == "gr" then 24.0 else barWidth i.label
        bh = if i.cls == "gr" then 24.0 else 20.0
        x0 = right - bw
        hw = max 26.0 bw
      in
        [ SE.g
            ( [ SA.classes [ HH.ClassName i.cls ], HP.tabIndex 0, HP.attr (HH.AttrName "role") "button", HP.attr (HH.AttrName "aria-label") i.aria, testId ("ai." <> i.id) ]
                <>
                  if i.off then [ HP.attr (HH.AttrName "aria-disabled") "true" ]
                  else [ HE.onClick \_ -> i.action, HE.onKeyDown \e -> if KE.key e == "Enter" || KE.key e == " " then i.action else Tick ]
            )
            [ SE.title [] [ HH.text i.title ]
            , SE.rect [ SA.x (x0 + (bw - hw) / 2.0), SA.y (cy - 13.0), SA.width hw, SA.height 26.0, SA.classes [ HH.ClassName "hit" ] ]
            , SE.rect [ SA.x x0, SA.y (cy - bh / 2.0), SA.width bw, SA.height bh, SA.rx (bh / 2.0), SA.classes [ HH.ClassName "pill" ] ]
            , SE.text [ SA.x (x0 + bw / 2.0), SA.y (cy + 4.5), HP.attr (HH.AttrName "text-anchor") "middle", SA.classes [ HH.ClassName "gl" ] ] [ HH.text i.label ]
            ]
        ] <> go (x0 - 6.0) tail
