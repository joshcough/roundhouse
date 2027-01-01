-- | To-do #2017 (left from the review of PR #424, the board on his iPhone over the relay): the header's questions line
-- | is not drawn while Chat is on screen, an agent row's details name a change with the tab's word, and the bridge's
-- | card heads say agent, not worker. (Ask Claude through the relay: tests/browser-link.test.mjs, the parity rows; the
-- | page itself: node board/tools/shots.mjs <page port> --phone-left <out dir> --relay <mac port>.)
module Test.PhoneLeftSpec where

import Prelude

import Bridge.Types.Change (decodeChange)
import Component.AgentsPanel as AgentsPanel
import Component.BoardHelpers (questionsLine, questionsParts)
import Component.ChatHelpers (agentWords, askText)
import Component.ChatPanel (holdHead)
import Data.Array (catMaybes, elem)
import Data.Maybe (Maybe(..))
import Test.PhoneNitsSpec (agent, props)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

spec :: Spec Unit
spec = describe "phone leftovers (#2017)" do
  describe "the header's questions line" do
    it "points at Chat only while Chat is not on screen" do
      questionsLine 1 false `shouldEqual` Just "1 question for you: answer in Chat"
      questionsLine 3 false `shouldEqual` Just "3 questions for you: answer in Chat"
      questionsLine 1 true `shouldEqual` Nothing
      questionsLine 0 false `shouldEqual` Nothing
    it "has a short part for a phone (to-do #2306: \"1 question\" fits at 320 px) and the rest of the sentence" do
      map _.short (questionsParts 1 false) `shouldEqual` Just "1 question"
      map _.short (questionsParts 3 false) `shouldEqual` Just "3 questions"
      map _.rest (questionsParts 2 false) `shouldEqual` Just " for you: answer in Chat"
  describe "an agent row's details" do
    it "name its change with the tab's word (PR on a GitHub bridge), the label and the link alike" do
      let
        rows = catMaybes [ agent "w1" "running" """, "change": "Org/cb#41", "branch": "links" """ ]
        changes = catMaybes [ parse """{"id": "Org/cb#41", "ref": "#41", "title": "Agent links", "state": "open", "url": "https://forge.example/41"}""" >>= decodeChange ]
        f word = htmlFacts (AgentsPanel.render [] ((props rows) { open = [ "w1" ], changes = changes, changeOne = word }))
      map (\x -> elem x (f "PR")) [ "text=PR", "text=Open PR ↗", "text=MR", "text=Open MR ↗" ] `shouldEqual` [ true, true, false, false ]
      map (\x -> elem x (f "MR")) [ "text=MR", "text=Open MR ↗" ] `shouldEqual` [ true, true ]
  describe "an Ask Claude message in Chat (review round 2)" do
    it "is drawn without the emoji; a message he typed with one is left as it is" do
      map askText [ "\x2753 What is going on with this agent?", "\x2753 What is going on with this job?", "\x2753 is the build up?", "What is going on?" ]
        `shouldEqual` [ "What is going on with this agent?", "What is going on with this job?", "\x2753 is the build up?", "What is going on?" ]
  describe "the bridge's card heads (cardtext.mjs cardHead)" do
    it "say agent where the bridge says worker, and leave the rest" do
      map agentWords
        [ "Worker \"Piano build\" asks to use Bash"
        , "Worker \"a worker\" was refused"
        , "Worker \"Piano build\" was refused"
        , "Auto mode blocked worker \"Piano build\""
        , "Auto mode blocked this"
        , "Claude asks to use Bash"
        , "Claude asks to use Worker \"x\""
        ]
        `shouldEqual`
          [ "Agent \"Piano build\" asks to use Bash"
          , "Agent \"an agent\" was refused"
          , "Agent \"Piano build\" was refused"
          , "Auto mode blocked agent \"Piano build\""
          , "Auto mode blocked this"
          , "Claude asks to use Bash"
          , "Claude asks to use Worker \"x\""
          ]
    it "the card draws the bridge's head in those words" do
      holdHead { id: "a", kind: "permission", tool: "Bash", summary: "", worker: "Piano build", reason: "", retry: false, what: "", head: Just "Worker \"Piano build\" asks to use Bash", allow: Nothing, deny: Nothing, phone: Nothing }
        `shouldEqual` "Agent \"Piano build\" asks to use Bash"
