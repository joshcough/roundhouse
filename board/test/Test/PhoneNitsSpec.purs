-- | To-dos #1957 and #2015 (the Fable reviews of PR #411 and PR #422, the board on his iPhone over the relay): a
-- | labelled Reply among an agent row's buttons (the floating "↩" sat over the card's corner), the Show chips say on or
-- | off by a mark, a "#n" in the bridge's away note is his message (it linked to a to-do), the tapbacks named in words.
-- | (The page itself is measured over the relay: node board/tools/shots.mjs <page port> --phone-nits <out dir>
-- | --relay <mac port>, with board/tools/relay-dev.mjs.)
module Test.PhoneNitsSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Component.AgentsHelpers (WorkView)
import Component.AgentsPanel as AgentsPanel
import Component.ChatHelpers (isAwayNote, reactionName, reactions)
import Component.Markdown (renderRefs)
import Component.Refs (Target(..), msgRefs, refCtx, target)
import Data.Array (catMaybes, elem, filter)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)
import Utils.Refs (Piece(..))

work :: WorkView
work = { kindsOff: [ "job" ], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }

agent :: String -> String -> String -> Maybe Agent
agent id state extra = parse ("""{"id": """ <> show id <> """, "label": "Scroll fix", "state": """ <> show state <> """, "worker": "agent", "startedAt": 0, "show": {"group": "working", "kind": "working", "tone": "green", "line": "Working", "step": false}""" <> extra <> "}") >>= decodeAgent

props :: Array Agent -> AgentsPanel.Props
props agents =
  { refs: refCtx false [] false [], agents, work, tab: "now", finished: Nothing, scope: Nothing, counts: Nothing, olderMore: false, now: 0.0, dismissed: [], tz: 0.0, filter: "", search: "", cursor: Nothing, flash: Nothing, loaded: true, open: [], images: M.empty, changes: [], todos: [], wrongAsk: Nothing, stopAsk: Nothing, wrongSending: [], resumeSending: [], wrongNote: Nothing, stories: M.empty, ask: { now: 0.0, asking: [] }, storyList: [], jira: { host: Nothing, rows: [] }, askNote: Nothing, outputs: M.empty, diffDrafts: M.empty, changeOne: "MR" }

-- the bridge's one away sentence (bridge/server.mjs awayText), the instant answer and the alarm alike
away :: String
away = "Claude isn't running on the Mac (last seen 4:02 PM). #12 is saved and Claude will get it when it starts."

spec :: Spec Unit
spec = describe "phone nits (#1957, #2015)" do
  describe "an agent row on the Work tab" do
    let
      rows = catMaybes [ agent "w1" "running" """, "actions": ["pause", "stop"]""", agent "w2" "queued" "" ]
      f = htmlFacts (AgentsPanel.render [] (props rows))
    it "has a Reply button with its word among its buttons, on a row with Stop and on one with none" do
      map (\x -> elem x f) [ "testid=ai.agents.sideReply.w1", "testid=ai.agents.sideReply.w2", "text=Reply", "testid=ai.agents.stop.w1" ]
        `shouldEqual` [ true, true, true, true ]
    it "keeps the hover circle for a mouse (CSS draws one or the other by the pointer)" do
      elem "testid=ai.agents.reply.w1" f `shouldEqual` true
    it "a kind in the Filter menu that is on carries a mark; one that is off has none" do
      let m = htmlFacts (AgentsPanel.renderWithFilters true [] [] (props rows))
      map (\x -> elem x m) [ "testid=ai.agents.kind.agent.mark", "testid=ai.agents.kind.job.mark" ] `shouldEqual` [ true, false ]
  describe "a #n in the bridge's away note" do
    it "is his message there, a to-do anywhere else" do
      isAwayNote away `shouldEqual` true
      isAwayNote "Claude isn't running on the Mac (last seen 4:02 PM). #1 and #2 are saved and Claude will get them when it starts." `shouldEqual` true
      isAwayNote "Done: #12 is in." `shouldEqual` false
      let ctx = refCtx true [] true []
      target (msgRefs ctx) (Todo 12 "#12") `shouldEqual` ToMsg 12
      target ctx (Todo 12 "#12") `shouldEqual` Missing "#12"
    it "links to the message, never to a to-do" do
      let f = htmlFacts (renderRefs (msgRefs (refCtx true [] true [])) away)
      map (\x -> elem x f) [ "testid=ai.ref.msg.12", "testid=ai.ref.missing.#12" ] `shouldEqual` [ true, false ]
  describe "the tapbacks" do
    it "each has a name in words (the emoji is what he sends, its button says what it is)" do
      map reactionName reactions `shouldEqual` [ "Love", "Like", "Dislike", "Emphasize", "Question" ]
      filter (contains (Pattern "React")) (map reactionName reactions) `shouldEqual` []
