-- | Issue #435 (#1986, #1988): a Work card is Stuck from its agent's own activity, never from one quiet job under an
-- | active agent, and never from a service; its header names the cause and links to it; the card has its own Reply
-- | that quotes its to-do and the row the header names; an agent shows its newest commit.
module Test.WorkCauseSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (cardCause, cardState, commitLine, ticketCards, ticketOf, tree)
import Component.AgentsPanel (replyToCard)
import Component.AgentsPanel as AgentsPanel
import Component.ChatHelpers (agentReply, cardReply, replyBody, replyChip)
import Data.Argonaut.Core (stringify)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Test.WorkTicketSpec (has, props, todos)
import Utils.Json (parse)

ag :: String -> Agent
ag s = case parse s >>= decodeAgent of
  Just a -> a
  Nothing -> ag """{"id": "broken"}"""

now :: Number
now = 1796985720000.0

-- 22 minutes before now
quietSince :: String
quietSince = "1796984400000"

-- an agent on to-do #41: active (green), waiting on its own job (grey), or silent (its own stall)
agent :: String -> String -> String -> Agent
agent id kind tone = ag ("""{"id": """" <> id <> """", "label": "Build SDPC-126 Person data", "worker": "agent", "todos": [41], "state": "running", "startedAt": 1796980000000, "lastAt": """ <> quietSince <> """, "show": {"group": "working", "kind": """" <> kind <> """", "tone": """" <> tone <> """", "line": "Waiting on main CI · {last}", "step": false}}""")

-- a quiet job its agent started (kind stalled, as the bridge serves a quiet one); worker job or service; extra JSON
quietJob :: String -> String -> String -> String -> Agent
quietJob id parent worker extra = ag ("""{"id": """" <> id <> """", "label": "Start isolated stack; wait for it", "worker": """" <> worker <> """", "parent": """" <> parent <> """", """ <> extra <> """ "state": "running", "startedAt": 1796980000000, "lastAt": """ <> quietSince <> """, "show": {"group": "working", "kind": "stalled", "tone": "grey", "line": "Quiet for {last} · no output since it started", "step": false}}""")

cards :: Array Agent -> _
cards rows = ticketCards (ticketOf rows todos) (tree rows "working")

causeOf :: Array Agent -> Maybe { word :: String, row :: String, what :: String, why :: String }
causeOf rows = case cards rows of
  [ c ] -> (\x -> { word: x.word, row: x.row.id, what: x.what, why: x.why }) <$> cardCause 0.0 now c
  _ -> Nothing

spec :: Spec Unit
spec = describe "Work card cause (issue #435)" do
  it "a quiet job under an active agent never makes the card Stuck (#1986: the agent made 2 commits meanwhile)" do
    let rows = [ agent "w1" "working" "green", quietJob "j1" "w1" "job" "" ]
    causeOf rows `shouldEqual` Nothing
    map cardState (cards rows) `shouldEqual` [ Nothing ]
  it "a quiet job under an agent that is itself waiting is the cause, named with how long it has been quiet" do
    causeOf [ agent "w1" "waiting" "grey", quietJob "j1" "w1" "job" "" ] `shouldEqual` Just { word: "Stuck", row: "j1", what: "job Start isolated stack; wait for… · quiet 22m", why: "stuck" }
  it "an agent's own stall is Stuck; a service never is (#1988), even under a waiting agent" do
    causeOf [ agent "w1" "stalled" "grey" ] `shouldEqual` Just { word: "Stuck", row: "w1", what: "agent Build SDPC-126 Person data · quiet 22m", why: "stuck" }
    (map _.word (causeOf [ agent "w1" "waiting" "grey", quietJob "s1" "w1" "service" "" ])) `shouldEqual` Just "Waiting"
  it "a job the Work check marked keeps the card Stuck even under an active agent" do
    (map _.row (causeOf [ agent "w1" "working" "green", quietJob "j1" "w1" "job" """"check": {"why": "its process is gone", "since": 1796984400000},""" ])) `shouldEqual` Just "j1"
  it "Waiting names what it waits on, only when no agent in the card is active" do
    causeOf [ agent "w1" "waiting" "grey" ] `shouldEqual` Just { word: "Waiting", row: "w1", what: "agent Build SDPC-126 Person data · on main CI", why: "waiting" }
    causeOf [ agent "w1" "waiting" "grey", agent "w2" "working" "green" ] `shouldEqual` Nothing
  it "the card's Reply quotes its to-do and the cause; with no cause, the to-do alone" do
    stringify (replyBody (cardReply 41 "j1" "stuck" "quiet 22m")) `shouldEqual` """{"kind":"todo","id":41,"about":{"agent":"j1","why":"stuck"}}"""
    stringify (replyBody (cardReply 41 "w1" "" "")) `shouldEqual` """{"kind":"todo","id":41}"""
    let rows = [ agent "w1" "waiting" "grey", quietJob "j1" "w1" "job" "" ]
    replyChip { todos, agents: rows, changes: [], one: "MR" } (cardReply 41 "j1" "stuck" "quiet 22m") `shouldEqual` Just "Re: to-do #41 · stuck: job Start isolated stack; wait for it quiet 22m"
    replyChip { todos, agents: rows, changes: [], one: "MR" } (cardReply 41 "w1" "" "") `shouldEqual` Just "Re: to-do #41 Fix the tick"
  it "to-do #2148: a story's card is answered as the story, a Jira card as the ticket, with the row its header names; the chip says the same" do
    let
      rows = [ agent "w1" "waiting" "grey" ]
      cause = case cards rows of
        [ c ] -> cardCause 0.0 now c
        _ -> Nothing
      chip = replyChip { todos, agents: rows, changes: [], one: "MR" }
      both r = { chip: chip r, sent: stringify (replyBody r) }
      story = { key: "story:acme/app#14", kind: "story", ref: "acme/app#14", num: 14, todos: [] }
      jira = { key: "jira:ABC-12", kind: "jira", ref: "ABC-12", num: 0, todos: [] }
      todo = { key: "todo:41", kind: "todo", ref: "#41", num: 41, todos: [ 41 ] }
    both (replyToCard story (Just "Export a song | PDF") Nothing) `shouldEqual`
      { chip: Just "Re: story acme/app#14 Export a song | PDF", sent: """{"kind":"story","ref":"acme/app#14","snippet":"Export a song | PDF"}""" }
    both (replyToCard story (Just "Export a song") cause) `shouldEqual`
      { chip: Just "Re: story acme/app#14 · waiting: agent Build SDPC-126 Person data on main CI", sent: """{"kind":"story","ref":"acme/app#14","snippet":"Export a song","about":{"agent":"w1","why":"waiting"}}""" }
    both (replyToCard jira (Just "Rate limits") Nothing) `shouldEqual`
      { chip: Just "Re: ticket ABC-12 Rate limits", sent: """{"kind":"ticket","ref":"ABC-12","snippet":"Rate limits"}""" }
    both (replyToCard jira Nothing cause) `shouldEqual`
      { chip: Just "Re: ticket ABC-12 · waiting: agent Build SDPC-126 Person data on main CI", sent: """{"kind":"ticket","ref":"ABC-12","snippet":"","about":{"agent":"w1","why":"waiting"}}""" }
    -- its row left the board: the story is still what he answers
    replyChip { todos: [], agents: [], changes: [], one: "MR" } (replyToCard story (Just "Export a song") cause) `shouldEqual` Just "Re: story acme/app#14 Export a song"
    -- a to-do's card and one agent's own Reply are as before
    both (replyToCard todo (Just "Fix the tick") cause) `shouldEqual`
      { chip: Just "Re: to-do #41 · waiting: agent Build SDPC-126 Person data on main CI", sent: """{"kind":"todo","id":41,"about":{"agent":"w1","why":"waiting"}}""" }
    both (agentReply (agent "w1" "waiting" "grey")) `shouldEqual`
      { chip: Just "Re: agent Build SDPC-126 Person data", sent: """{"kind":"agent","agent":"w1","snippet":"Build SDPC-126 Person data"}""" }
  it "the panel: the header names the cause as a link to its row, and the card has its own Reply" do
    let
      f = htmlFacts (AgentsPanel.render [] ((props [ agent "w1" "waiting" "grey", quietJob "j1" "w1" "job" "" ]) { now = now }))
      card = "testid=ai.agents.ticket.working.todo:41"
    for_ [ card <> ".cause", card <> ".causeLink", card <> ".reply", "text=Stuck:", "text=job Start isolated stack; wait for… · quiet 22m", "text=Reply to #41" ] \x -> has f x `shouldEqual` { x, has: true }
    let g = htmlFacts (AgentsPanel.render [] ((props [ agent "w1" "working" "green", quietJob "j1" "w1" "job" "" ]) { now = now }))
    for_ [ card <> ".cause", "text=Stuck:" ] \x -> has g x `shouldEqual` { x, has: false }
    has g (card <> ".reply") `shouldEqual` { x: card <> ".reply", has: true }
  it "a stuck card comes first in its group, and a stuck agent's line starts with the same word" do
    let
      rows = [ agent "w1" "working" "green", (agent "w2" "stalled" "grey") ]
      tk a = if a.id == "w2" then Just { key: "todo:50", kind: "todo", ref: "#50", num: 50, todos: [ 50 ] } else ticketOf rows todos a
    map (map _.key <<< _.ticket) (ticketCards tk (tree rows "working")) `shouldEqual` [ Just "todo:50", Just "todo:41" ]
    let f = htmlFacts (AgentsPanel.render [] ((props [ agent "w2" "stalled" "grey" ]) { now = now }))
    for_ [ "testid=ai.agents.stuck.w2", "text=Stuck" ] \x -> has f x `shouldEqual` { x, has: true }
  it "an agent's newest commit, and how long ago" do
    let a = ag """{"id": "w1", "label": "x", "worker": "agent", "state": "running", "startedAt": 1796980000000, "commit": {"at": 1796985480000, "sha": "abc1234", "subject": "Board: card cause"}, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": true}}"""
    commitLine now a `shouldEqual` Just "Last commit 4m ago: Board: card cause"
    let f = htmlFacts (AgentsPanel.render [] ((props [ a ]) { now = now }))
    has f "testid=ai.agents.commit.w1" `shouldEqual` { x: "testid=ai.agents.commit.w1", has: true }
