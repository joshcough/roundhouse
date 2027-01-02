-- | To-do #4293: an answer to an earlier message moves nothing; the line over the box says what became of it. The page
-- | itself is walked by board/tools/first-unread.mjs --only=reply.
module Test.StayReplySpec where

import Prelude

import Component.ChatHelpers (Reply)
import Component.Outbox (Outgoing)
import Component.ChatPictures (Back(..), atEnd)
import Component.StayReply (After(..), add, after, back, heard, lineOf, quoteKey, sent)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

note :: Reply
note = { kind: "note", id: 7, ref: "", snippet: "Ship it?" }

o :: Outgoing
o = { key: 3, text: "yes", words: "yes", pics: 0, reply: Nothing, answers: Nothing, chip: Nothing, qid: Nothing, capture: false, at: 1000.0, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }

spec :: Spec Unit
spec = describe "To-do #4293: a reply while he reads further up" do
  let road = { offline: false, reconnecting: false, now: 5000.0 }
  let one = add 3 note []
  it "only a reply to a message, sent away from the end, keeps the view; at the end it goes as before" do
    after { reply: Just note, end: false, above: false } `shouldEqual` Stay
    after { reply: Just note { kind = "msg" }, end: false, above: true } `shouldEqual` Stay
    after { reply: Just note, end: true, above: false } `shouldEqual` End
    after { reply: Nothing, end: false, above: false } `shouldEqual` End
    after { reply: Just note { kind = "todo" }, end: false, above: false } `shouldEqual` End
  it "at the end with unread ones above that he went past: they stay unread" do
    after { reply: Just note, end: true, above: true } `shouldEqual` Skipped
  it "the line: on its way, sent (for 8 s, longer while the keyboard is on it), and why it waits" do
    let words = map _.words <<< lineOf road false [ o ]
    words one `shouldEqual` Just "Sending your reply…"
    map _.words (lineOf road { offline = true } false [ o ] one) `shouldEqual` Just "Reply not sent yet: the bridge is not answering. It goes by itself"
    map _.words (lineOf road false [ o { key = 2, error = Just "busy" }, o ] one) `shouldEqual` Just "Reply not sent yet: busy. It goes by itself"
    let done t = sent 3 (Just "msg:12") t one
    map _.words (lineOf road false [] (done 4000.0)) `shouldEqual` Just "Reply sent"
    lineOf road { now = 12001.0 } false [] (done 4000.0) `shouldEqual` Nothing
    map _.words (lineOf road { now = 99000.0 } false [] (map (_ { held = true }) (done 4000.0))) `shouldEqual` Just "Reply sent"
    lineOf road true [ o ] one `shouldEqual` Nothing
    lineOf road false [] one `shouldEqual` Nothing
  it "a screen reader hears that it is sent or held up, not every step" do
    heard (lineOf road false [ o ] one) `shouldEqual` ""
    heard (lineOf road false [] (sent 3 Nothing 4000.0 one)) `shouldEqual` "Reply sent"
  it "the bridge said no: what it answered comes back, unless he answers another one by now" do
    back 3 one Nothing `shouldEqual` { stays: [], replying: Just note }
    back 3 one (Just note { id = 9 }) `shouldEqual` { stays: [], replying: Just note { id = 9 } }
    back 4 one Nothing `shouldEqual` { stays: one, replying: Nothing }
  it "a quote leads to a message only" do
    let q = { kind: "note", id: 7, snippet: "", work: "", ref: "", who: "" }
    quoteKey q `shouldEqual` Just "note:7"
    quoteKey q { kind = "msg", id = 2 } `shouldEqual` Just "msg:2"
    map quoteKey [ q { kind = "todo" }, q { id = 0 } ] `shouldEqual` [ Nothing, Nothing ]
  it "scrolled to the end himself: a way back to the end is over, one to further up is not" do
    let at end = BackToPlace { raw: "", end, focus: "" } BackToPictures
    (atEnd (at true) == BackToPictures) `shouldEqual` true
    (atEnd (at false) == at false) `shouldEqual` true
