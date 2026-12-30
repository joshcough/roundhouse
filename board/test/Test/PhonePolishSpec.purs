-- | To-do #2010 (the Fable reviews of #420 and #421, chat #1946/#1947 on his iPhone over the relay): with the keyboard
-- | up, one "Claude isn't running… #n is saved" note after each message pushed his newest message out; the board's
-- | "Answered: …" line was gone after a reload; "Re: Claude: …" read as a double colon; "Direct" said nothing about
-- | itself. (The page itself is measured over the relay: node board/tools/shots.mjs <page port> --phone-cards <out dir>
-- | --relay <mac port>, with board/tools/relay-dev.mjs.)
module Test.PhonePolishSpec where

import Prelude

import Bridge.Types.Thread (ThreadRow(..))
import Component.ChatHelpers (Item(..), awayAck, collapseAcks, decodeTraces, encodeTraces, itemsWith, localTraces, replyChip)
import Component.ConnPopover (explain)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

note :: Int -> Number -> String -> ThreadRow
note id t text = Note { id, t, from: "terminal", text, routine: false, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

msg :: Int -> Number -> String -> ThreadRow
msg id t text = Msg { from: Nothing, id, t, text, device: Nothing, receivedAt: Nothing, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

-- the bridge's own words (bridge/server.mjs ackText)
away :: Int -> String
away n = "Claude isn't running on the Mac (last seen 4:02 PM). #" <> show n <> " is saved and Claude will get it when it starts."

deaf :: Int -> String
deaf n = "Claude on the Mac isn't listening right now (last heard 4:02 PM). #" <> show n <> " is saved and Claude gets it at its next turn."

texts :: Array ThreadRow -> Array String
texts = mapMaybe case _ of
  Note n -> Just n.text
  Msg m -> Just ("me: " <> m.text)

shown :: Array Item -> Array String
shown = mapMaybe case _ of
  Mine x -> Just ("me: " <> x.text)
  Theirs x -> Just x.text
  Trace x -> Just ("line: " <> x.text)
  Separator _ -> Nothing

spec :: Spec Unit
spec = describe "phone polish (#2010)" do
  describe "the bridge's away notes" do
    it "reads the message number from either wording, and nothing from any other note" do
      awayAck (away 12) `shouldEqual` Just 12
      awayAck (deaf 7) `shouldEqual` Just 7
      awayAck "Claude is busy and will see #12 shortly." `shouldEqual` Nothing
      awayAck "#12 is saved, says a note of Claude's own" `shouldEqual` Nothing
    it "a run of them with only his messages between is one note, the newest, naming every message" do
      texts (collapseAcks [ msg 1 1.0 "a", note 10 2.0 (away 1), msg 2 3.0 "b", note 11 4.0 (away 2), msg 3 5.0 "c", note 12 6.0 (away 3) ])
        `shouldEqual` [ "me: a", "me: b", "me: c", "Claude isn't running on the Mac (last seen 4:02 PM). #1, #2 and #3 are saved and Claude will get them when it starts." ]
    it "two say \"#1 and #2\"; the not-listening wording too" do
      texts (collapseAcks [ msg 1 1.0 "a", note 10 2.0 (deaf 1), msg 2 3.0 "b", note 11 4.0 (deaf 2) ])
        `shouldEqual` [ "me: a", "me: b", "Claude on the Mac isn't listening right now (last heard 4:02 PM). #1 and #2 are saved and Claude gets them at its next turn." ]
    it "a note of any other kind ends the run: each side keeps its own" do
      texts (collapseAcks [ msg 1 1.0 "a", note 10 2.0 (away 1), note 11 3.0 "Done: the build is up.", msg 2 4.0 "b", note 12 5.0 (away 2) ])
        `shouldEqual` [ "me: a", away 1, "Done: the build is up.", "me: b", away 2 ]
    it "review round 1: the outage alarm a minute later joins the run, each message named once" do
      texts (collapseAcks [ msg 1 1.0 "a", note 10 2.0 (away 1), msg 2 3.0 "b", note 11 4.0 (away 2), note 12 5.0 "Claude on the Mac has stopped (not heard since 4:02 PM). #1 is saved for when it starts again." ])
        `shouldEqual` [ "me: a", "me: b", "Claude on the Mac has stopped (not heard since 4:02 PM). #1 and #2 are saved for when it starts again." ]
    it "one alone is left as the bridge wrote it" do
      texts (collapseAcks [ msg 1 1.0 "a", note 10 2.0 (away 1) ]) `shouldEqual` [ "me: a", away 1 ]
    it "the log draws the run as one bubble" do
      shown (itemsWith 0.0 10.0 [] [ msg 1 1.0 "a", note 10 2.0 (away 1), msg 2 3.0 "b", note 11 4.0 (away 2) ])
        `shouldEqual` [ "me: a", "me: b", "Claude isn't running on the Mac (last seen 4:02 PM). #1 and #2 are saved and Claude will get them when it starts." ]
  describe "his Answered lines" do
    let t = { key: "card-1", text: "Answered: Gold \x00B7 Which colour?", full: "Answered: Which colour? \x2192 Gold", at: 2500.0 }
    it "sit in their place in time, not under the newest note" do
      shown (itemsWith 0.0 10000.0 [ t ] [ msg 1 1000.0 "a", note 10 2000.0 "first", note 11 3000.0 "later" ])
        `shouldEqual` [ "me: a", "first", "line: Answered: Gold \x00B7 Which colour?", "later" ]
    it "are kept on the device: what is written reads back the same (the newest 20)" do
      decodeTraces (encodeTraces [ t ]) `shouldEqual` [ t ]
      decodeTraces "not json" `shouldEqual` []
      decodeTraces "[{\"key\": \"x\"}]" `shouldEqual` []
    it "one older than the oldest note loaded stays out (it would sit at the top of the log)" do
      localTraces [ note 10 5000.0 "first" ] [ t ] `shouldEqual` []
      localTraces [ note 10 2000.0 "first" ] [ t ] `shouldEqual` [ t ]
  describe "the reply chip" do
    let rows = { todos: [], agents: [], changes: [], one: "MR" }
    it "names who in words, with one colon" do
      replyChip rows { kind: "note", id: 5, ref: "", snippet: "Yes." } `shouldEqual` Just "Replying to Claude: Yes."
      replyChip rows { kind: "msg", id: 4, ref: "", snippet: "is it signed?" } `shouldEqual` Just "Replying to you: is it signed?"
  describe "the connection chip's word, in a sentence" do
    it "Direct, Relay, VPN, Offline and Demo each say what they mean" do
      contains (Pattern "straight to the bridge on your Mac (192.168.1.20)") (explain { word: "Direct", host: "192.168.1.20" }) `shouldEqual` true
      contains (Pattern "through the relay") (explain { word: "Relay", host: "" }) `shouldEqual` true
      contains (Pattern "over your VPN") (explain { word: "Direct \x00B7 VPN", host: "100.64.0.2" }) `shouldEqual` true
      contains (Pattern "not answering") (explain { word: "Offline", host: "" }) `shouldEqual` true
      contains (Pattern "demo") (explain { word: "Demo", host: "" }) `shouldEqual` true
