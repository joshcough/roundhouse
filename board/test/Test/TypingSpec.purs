-- | #2011: the chat's delivery ticks and ••• bubble follow Roundhouse's rules (BridgeStatus.RowTick.state, AIWindow.ticks,
-- | TypingRule): grey ✓ sent, grey ✓✓ delivered, blue ✓✓ read; dots only while his last message is read and unanswered.
module Test.TypingSpec where

import Prelude

import Bridge.Types.Thread (ThreadRow(..))
import Component.ChatHelpers (Tick(..), tickLook, tickOf, typing, typingMaxAge)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

type Marks = { receivedAt :: Maybe Number, deliveredAt :: Maybe Number, readAt :: Maybe Number }

sent :: Marks
sent = { receivedAt: Just 1000.0, deliveredAt: Nothing, readAt: Nothing }

delivered :: Marks
delivered = sent { deliveredAt = Just 1100.0 }

read :: Marks
read = delivered { readAt = Just 1200.0 }

msg :: Marks -> Maybe String -> ThreadRow
msg m reaction = Msg { from: Nothing, id: 7, t: 1000.0, text: "is it signed?", device: Just "board", receivedAt: m.receivedAt, deliveredAt: m.deliveredAt, readAt: m.readAt, reaction, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

-- | #1554: read with no words back (`--read n --no-reply`)
readNoReply :: ThreadRow
readNoReply = case msg read Nothing of
  Msg m -> Msg m { noReply = true }
  r -> r

note :: Boolean -> ThreadRow
note routine = Note { id: 3, t: 1300.0, from: "terminal", text: if routine then "Claude has #7 now." else "Yes, signed.", routine, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

spec :: Spec Unit
spec = describe "ticks and typing (#2011)" do
  it "the state is the furthest mark, as in the app" do
    tickOf sent `shouldEqual` Just Stored
    tickOf delivered `shouldEqual` Just Delivered
    tickOf read `shouldEqual` Just Read
    tickOf { receivedAt: Nothing, deliveredAt: Nothing, readAt: Nothing } `shouldEqual` Nothing
  it "one tick for sent, two for delivered and read; only read is blue" do
    tickLook Stored `shouldEqual` { text: "✓", cls: "stored", label: "Sent" }
    tickLook Delivered `shouldEqual` { text: "✓✓", cls: "delivered", label: "Delivered" }
    tickLook Read `shouldEqual` { text: "✓✓", cls: "read", label: "Read" }
  it "no dots while his message is only sent or delivered" do
    typing 2000.0 [ msg sent Nothing ] `shouldEqual` false
    typing 2000.0 [ msg delivered Nothing ] `shouldEqual` false
  it "dots once the AI has read it (blue ticks) and nothing came back" do
    typing 2000.0 [ note false, msg read Nothing ] `shouldEqual` true
  it "a routine ack after it is a tick, not a reply: the dots stay" do
    typing 2000.0 [ msg read Nothing, note true ] `shouldEqual` true
  it "gone when the answer arrives, or the AI tapbacks his message" do
    typing 2000.0 [ msg read Nothing, note false ] `shouldEqual` false
    typing 2000.0 [ msg read (Just "👍") ] `shouldEqual` false
  it "gone at once when the AI reads it with no reply meant (--read --no-reply, #1554)" do
    typing 2000.0 [ readNoReply ] `shouldEqual` false
    typing 2000.0 [ readNoReply, note true ] `shouldEqual` false
  it "gone an hour after he sent it, and on an empty chat" do
    typing (1000.0 + typingMaxAge - 1.0) [ msg read Nothing ] `shouldEqual` true
    typing (1000.0 + typingMaxAge) [ msg read Nothing ] `shouldEqual` false
    typing 2000.0 [] `shouldEqual` false
