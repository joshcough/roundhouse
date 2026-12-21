-- | Reply everywhere (2026-12-12): every Work, To do and MRs row has the same bar (extras, then Reply); what each
-- | kind's Reply sends (the bridge turns it into the watcher's `[re …]` prefix), the chip it shows, and `q`'s key.
module Test.RowActionsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (sendReplyAnswers, sendReplyTo)
import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Change (Change, decodeChange)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.ChatHelpers (Reply, agentReply, changeReply, quoteWho, replyBody, replyChip, replyQuestion, questionWords)
import Bridge.Types.Graph (Node, decodeNode)
import Component.RowActions (Bar, agentBar, changeBar, nodeBar, todoBar)
import Data.Argonaut.Core (fromObject, stringify)
import Data.Either (Either(..))
import Data.Array (catMaybes)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

agent :: String -> Maybe Agent
agent s = parse s >>= decodeAgent

change :: String -> Maybe Change
change s = parse s >>= decodeChange

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

-- | What a bar draws, in order: its extras' labels then Reply's.
shape :: Bar -> Array String
shape b = map _.label b.extras <> [ b.reply.label ]

sent :: Reply -> String
sent = stringify <<< replyBody

spec :: Spec Unit
spec = describe "reply everywhere: one row bar" do
  it "what each kind's Reply sends: a to-do by number, a Work row by id with its label, an MR by id; never an MR's title" do
    let
      job = agent """{"id": "bjob1", "label": "npm test", "worker": "job"}"""
      mr = change """{"id": "cb!69", "title": "Reply chips", "ref": "!69"}"""
    map (sent <<< agentReply) job `shouldEqual` Just """{"kind":"agent","agent":"bjob1","snippet":"npm test"}"""
    map (sent <<< changeReply) mr `shouldEqual` Just """{"kind":"change","change":"cb!69"}"""
    sent { kind: "todo", id: 3, ref: "", snippet: "x" } `shouldEqual` """{"kind":"todo","id":3}"""
    sent { kind: "note", id: 12, ref: "", snippet: "x" } `shouldEqual` """{"kind":"note","id":12}"""
  it "the send is one POST of text and that replyTo" do
    case change """{"id": "cb!69", "title": "Reply chips"}""" of
      Nothing -> fail "no change"
      Just c -> do
        let Tuple _ w = runMock (world [ Tuple "terminal" (Right (fromObject O.empty)) ]) (sendReplyTo "why red?" (replyBody (changeReply c)))
        w.calls `shouldEqual` [ "POST ../v1/terminal" ]
        map stringify w.posted `shouldEqual` [ """{"text":"why red?","replyTo":{"kind":"change","change":"cb!69"}}""" ]
  it "story #361: a reply on an open question (its row, its note's one question, a one-question card's row) sends answers" do
    let
      ts = catMaybes
        [ todo """{"id": 1, "title": "Ship it?", "source": "question", "note": 7, "options": ["yes", "no"]}"""
        , todo """{"id": 2, "title": "A?", "source": "question", "note": 8, "options": ["x", "y"]}"""
        , todo """{"id": 3, "title": "B?", "source": "question", "note": 8, "options": ["x", "y"]}"""
        , todo """{"id": 4, "title": "Old?", "source": "question", "note": 9, "done": true}"""
        , todo """{"id": 5, "title": "Branch?", "source": "question", "ask": "c1", "options": ["main", "release"]}"""
        , todo """{"id": 6, "title": "Two? (+1 more)", "source": "question", "ask": "c2", "options": ["a", "b"]}"""
        , todo """{"id": 10, "title": "Sign in"}"""
        ]
      cards = [ { id: "c1", app: "chat", questions: [ q ], waitUntil: Nothing }, { id: "c2", app: "chat", questions: [ q, q ], waitUntil: Nothing } ]
      q = { question: "Q?", header: "", multi: false, options: [] }
      on k id = map _.id (replyQuestion ts cards { kind: k, id, ref: "", snippet: "" })
    on "todo" 1 `shouldEqual` Just 1
    on "note" 7 `shouldEqual` Just 1
    on "note" 8 `shouldEqual` Nothing -- two open questions on one note: no box (an option's words still answer one)
    on "todo" 4 `shouldEqual` Nothing -- closed
    on "note" 9 `shouldEqual` Nothing
    on "todo" 5 `shouldEqual` Just 5
    on "todo" 6 `shouldEqual` Nothing -- a two-question card is answered on the card only
    on "todo" 10 `shouldEqual` Nothing -- not a question
    on "msg" 1 `shouldEqual` Nothing
    questionWords "Ship it? Options: yes (recommended) | no" `shouldEqual` "Ship it?" -- the box names the question it answers
    let Tuple _ w = runMock (world [ Tuple "terminal" (Right (fromObject O.empty)) ]) (sendReplyAnswers "later" (replyBody { kind: "note", id: 7, ref: "", snippet: "" }) false)
    map stringify w.posted `shouldEqual` [ """{"text":"later","replyTo":{"kind":"note","id":7},"answers":false}""" ]
  it "the chip names the kind and the row while it is on the board (a workflow is a job), else the send goes plain" do
    let
      as = catMaybes ([ agent """{"id": "w1", "label": "Fix login", "worker": "agent"}""", agent """{"id": "b2", "label": "npm test", "worker": "job"}""", agent """{"id": "s3", "label": "dev server", "worker": "service"}""", agent """{"id": "f4", "label": "nightly", "worker": "workflow"}""" ])
      cs = catMaybes ([ change """{"id": "cb!69", "title": "Reply chips", "ref": "!69"}""" ])
      chip r = replyChip { todos: [], agents: as, changes: cs, one: "MR" } r
    map (chip <<< agentReply) as `shouldEqual` [ Just "Re: agent Fix login", Just "Re: job npm test", Just "Re: service dev server", Just "Re: job nightly" ]
    map (chip <<< changeReply) cs `shouldEqual` [ Just "Re: MR !69 Reply chips" ]
    chip { kind: "agent", id: 0, ref: "gone", snippet: "x" } `shouldEqual` Nothing
    chip { kind: "change", id: 0, ref: "gone!1", snippet: "" } `shouldEqual` Nothing
  it "a bubble's quote names a Work row by its kind and an MR by its ref" do
    quoteWho { kind: "agent", id: 0, snippet: "npm test", work: "job", ref: "", who: "Job" } `shouldEqual` "Job"
    quoteWho { kind: "change", id: 0, snippet: "x", work: "", ref: "!69", who: "MR !69" } `shouldEqual` "MR !69"
    quoteWho { kind: "agent", id: 0, snippet: "x", work: "", ref: "", who: "" } `shouldEqual` "Unknown" -- the bridge names who; the board builds none
  it "the bar per kind: Reply last everywhere, on a question and a review comment too (to-do #2143); Answer in Chat beside Reply on a card question; Work has Reply alone" do
    map (shape <<< todoBar) (todo """{"id": 1, "title": "Sign in"}""") `shouldEqual` Just [ "↩ Reply" ]
    map (shape <<< todoBar) (todo """{"id": 2, "title": "Which?", "source": "question", "options": ["a", "b"]}""") `shouldEqual` Just [ "↩ Reply" ]
    map (shape <<< todoBar) (todo """{"id": 4, "title": "dana: per user?", "source": "review"}""") `shouldEqual` Just [ "↩ Reply" ]
    map (shape <<< todoBar) (todo """{"id": 3, "title": "Allow push?", "source": "question", "ask": "ask-1", "options": ["Allow", "Deny"]}""") `shouldEqual` Just [ "Answer in Chat", "↩ Reply" ]
    map (shape <<< agentBar) (agent """{"id": "bjob1", "label": "npm test", "worker": "job"}""") `shouldEqual` Just [ "↩ Reply" ]
    map (shape <<< agentBar) (agent """{"id": "w1", "label": "Fix login"}""") `shouldEqual` Just [ "↩ Reply" ]
  it "an MR's bar: Fix it beside Reply while there is something to fix; Sending... while it goes; Reply alone otherwise" do
    case change """{"id": "cb!69", "title": "Reply chips", "ref": "!69"}""" of
      Nothing -> fail "no change"
      Just c -> do
        shape (changeBar Nothing c) `shouldEqual` [ "↩ Reply" ]
        shape (changeBar (Just { sending: false }) c) `shouldEqual` [ "Fix it", "↩ Reply" ]
        shape (changeBar (Just { sending: true }) c) `shouldEqual` [ "Sending...", "↩ Reply" ]
        map _.disabled (changeBar (Just { sending: true }) c).extras `shouldEqual` [ true ]
  it "every Reply says what it replies to, for a screen reader" do
    map (_.reply.aria <<< agentBar) (agent """{"id": "s3", "label": "dev server", "worker": "service"}""") `shouldEqual` Just "Reply to service dev server"
    map (_.reply.aria <<< todoBar) (todo """{"id": 7, "title": "x"}""") `shouldEqual` Just "Reply to to-do #7"
    map (\c -> (changeBar Nothing c).reply.aria) (change """{"id": "cb!69", "title": "t", "ref": "!69"}""") `shouldEqual` Just "Reply to change !69"

  it "graph boxes take the list's bar: same Reply bodies and extras, for a to-do, an MR and an agent box; a row not on the board still gets Reply" do
    let
      node j = parse j >>= decodeNode
      as = catMaybes [ agent """{"id": "bjob1", "label": "npm test", "worker": "job"}""" ]
      cs = catMaybes [ change """{"id": "cb!69", "title": "Reply chips", "ref": "!69"}""" ]
      ts = catMaybes [ todo """{"id": 3, "title": "Allow push?", "source": "question", "ask": "ask-1", "options": ["Allow", "Deny"]}""", todo """{"id": 1, "title": "Sign in"}""" ]
      bar fix = (_ >>= nodeBar { todos: ts, changes: cs, agents: as, fix: \_ -> fix }) <<< node
      body = map (\b -> sent b.reply.reply)
    body (bar Nothing """{"id": "t1", "type": "todo", "todo": 1}""") `shouldEqual` Just """{"kind":"todo","id":1}"""
    map shape (bar Nothing """{"id": "t3", "type": "todo", "todo": 3}""") `shouldEqual` Just [ "Answer in Chat", "↩ Reply" ]
    body (bar Nothing """{"id": "c:cb!69", "type": "change", "change": "cb!69", "label": "!69"}""") `shouldEqual` Just """{"kind":"change","change":"cb!69"}"""
    map shape (bar Nothing """{"id": "c:cb!69", "type": "change", "change": "cb!69"}""") `shouldEqual` Just [ "↩ Reply" ]
    map shape (bar (Just { sending: false }) """{"id": "c:cb!69", "type": "change", "change": "cb!69"}""") `shouldEqual` Just [ "Fix it", "↩ Reply" ]
    body (bar Nothing """{"id": "a:bjob1", "type": "agent", "agent": "bjob1", "label": "npm test"}""") `shouldEqual` Just """{"kind":"agent","agent":"bjob1","snippet":"npm test"}"""
    body (bar Nothing """{"id": "t9", "type": "todo", "todo": 9}""") `shouldEqual` Just """{"kind":"todo","id":9}"""
    body (bar Nothing """{"id": "c:gone", "type": "change", "change": "gone", "label": "!1"}""") `shouldEqual` Just """{"kind":"change","change":"gone"}"""
    map shape (bar Nothing """{"id": "x", "type": "other"}""") `shouldEqual` Nothing
