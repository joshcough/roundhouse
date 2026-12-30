-- | To-do #1999 (chat #1947): "Why would it ever be grey if connected? Should go to the bridge and you pick it up when
-- | ready." Send was disabled while a message was on its way (up to 25 s over the relay, 75 s in the app), while a
-- | picture uploaded, and past the length cap, with no word why. Now Send queues: the message leaves the box at once as
-- | a pending bubble that says what it waits for, and goes to the bridge in order, again and again until it lands.
module Test.OutboxSpec where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.Types.Thread (ThreadRow(..))
import Component.Outbox (Outgoing, SendCheck(..), decodeOutbox, encodeOutbox, landed, pendingLine, retryable, sendCheck)
import Component.ShotHelpers (picture)
import Data.Argonaut.Core (fromString, stringify)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

o :: Outgoing
o = { key: 1, text: "ship it", words: "ship it", pics: 0, reply: Nothing, answers: Nothing, chip: Nothing, qid: Nothing, capture: false, at: 1000.0, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }

mine :: Int -> Number -> String -> ThreadRow
mine id t text = Msg { from: Nothing, id, t, text, device: Nothing, receivedAt: Just t, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

spec :: Spec Unit
spec = describe "Send queues (#1999)" do
  it "Send is grey only with nothing to send; a send on its way never greys it" do
    sendCheck { draft: "", shots: [], maxChars: 100 } `shouldEqual` Empty
    sendCheck { draft: "  ", shots: [], maxChars: 100 } `shouldEqual` Empty
    sendCheck { draft: "hi", shots: [], maxChars: 100 } `shouldEqual` Go
  it "a picture still uploading: Send waits for it and says so; one that failed or a message too long: Send says why" do
    sendCheck { draft: "look", shots: [ picture 1 "blob:x" ], maxChars: 100 } `shouldEqual` WaitUpload
    sendCheck { draft: "look", shots: [ (picture 1 "blob:x") { error = Just "too big" } ], maxChars: 100 } `shouldEqual` Fix "a picture is not uploaded. Press Try again under the pictures, or take it off"
    sendCheck { draft: "0123456789", shots: [], maxChars: 5 } `shouldEqual` Fix "too long: 10 of at most 5 characters"
  it "only a road that did not answer is tried again; a refusal comes back to the box" do
    map retryable [ Unreachable, Failed 502 "x", Failed 429 "slow down", BadAnswer ] `shouldEqual` [ true, true, true, true ]
    map retryable [ Refused "no", Failed 413 "too long", Failed 400 "bad", Missing, StaleKey, WantsToken ] `shouldEqual` [ false, false, false, false, false, false ]
  it "the pending bubble says what it waits for, in words" do
    let c = { offline: false, reconnecting: false, now: 5000.0 }
    pendingLine c o `shouldEqual` "Waiting to send"
    pendingLine c o { inFlight = true } `shouldEqual` "Sending…"
    pendingLine c o { tries = 2, error = Just "the bridge is not answering", nextAt = 9000.0 } `shouldEqual` "Not sent yet: the bridge is not answering. Trying again in 4 s"
    pendingLine c { offline = true } o { tries = 3 } `shouldEqual` "Not sent yet: the bridge is not answering. It goes by itself when the bridge answers"
    pendingLine c { reconnecting = true } o { tries = 1 } `shouldEqual` "Not sent yet: reconnecting to the bridge. It goes by itself"
  it "a send whose answer was lost is not sent twice: it landed when the thread holds his message with its words" do
    landed o [ mine 7 900.0 "ship it" ] `shouldEqual` true
    landed o [ mine 7 900.0 "ship it later" ] `shouldEqual` false
    landed o [ mine 7 (1000.0 - 120000.0) "ship it" ] `shouldEqual` false -- the same words long before: an older message
  it "the queue is kept on the device (a reload or the app closing loses nothing)" do
    let q = [ o, o { key = 2, text = "Gold", words = "Gold", reply = Just (fromString "x"), answers = Just true, chip = Just "Re: #30", pics = 1, qid = Just 30 } ]
    let shown = map (\x -> x { reply = stringify <$> x.reply })
    shown (decodeOutbox (encodeOutbox q)) `shouldEqual` shown q
    -- story #512: a screenshot sent from another screen is still one after a reload (a refusal never goes to the box)
    map _.capture (decodeOutbox (encodeOutbox [ o { capture = true }, o { key = 2 } ])) `shouldEqual` [ true, false ]
    shown (decodeOutbox "not json") `shouldEqual` []
