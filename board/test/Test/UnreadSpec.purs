-- | To-do #2726: the chat never scrolls past unread messages: what is unread, the "New" line, the read mark, and what
-- | counts as having been on screen. The page itself is walked by board/tools/first-unread.mjs (headless, phone).
module Test.UnreadSpec where

import Prelude

import Bridge.Types.Thread (ThreadRow(..))
import Component.Unread (At(..), Pill(..), advance, arrive, finished, floorIds, gapBelow, leave, lineAt, liveKey, pill, pillFace, startLine, started, unread, withLines)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..), fst)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

foreign import onScreen :: { items :: Array { id :: String, top :: Number, foot :: Number }, st :: Number, from :: Number, h :: Number } -> Array String

foreign import atEnd :: { gap :: Number, since :: Number, now :: Number } -> Boolean

foreign import placed :: { top :: Number, foot :: Number, h :: Number, next :: Boolean } -> String

noteOf :: Boolean -> Int -> Number -> ThreadRow
noteOf routine id t = Note { id, t, from: "terminal", text: "n", routine, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

note :: Int -> Number -> ThreadRow
note = noteOf false

spec :: Spec Unit
spec = describe "To-do #2726: unread messages in the chat" do
  let rows = [ note 1 1.0, note 2 2.0, noteOf true 3 3.0, note 4 4.0, note 5 5.0, noteOf true 6 6.0 ]
  it "unread: Claude's own notes after the mark, not the bridge's routine lines; no mark yet, nothing" do
    map _.key (unread 1.0 rows) `shouldEqual` [ "n2", "n4", "n5" ]
    unread 0.0 rows `shouldEqual` []
  it "the mark moves in order and stops before one that was not on screen; all seen is the newest; never back" do
    advance 1.0 [ "row-note-2" ] rows `shouldEqual` 2.0
    advance 1.0 [ "row-note-4", "row-note-5" ] rows `shouldEqual` 1.0
    advance 1.0 [ "row-note-5", "row-note-2" ] rows `shouldEqual` 2.0
    advance 1.0 [ "row-note-2", "row-note-4", "row-note-5" ] rows `shouldEqual` 6.0
    advance 9.0 [ "row-note-2" ] rows `shouldEqual` 9.0
    advance 1.0 [ "row-note-2" ] [ note 2 2.0, note 3 2.0 ] `shouldEqual` 1.0
  it "the line: over the first unread one, counts what comes while some are unread, stays when read, goes when he leaves" do
    let l1 = startLine (unread 1.0 rows) []
    map _.n l1 `shouldEqual` [ 3 ]
    liveKey l1 `shouldEqual` Just "n2"
    startLine (unread 2.0 rows) l1 `shouldEqual` l1
    map _.n (arrive 2 l1) `shouldEqual` [ 5 ]
    leave l1 `shouldEqual` l1
    arrive 2 (finished l1) `shouldEqual` finished l1
    leave (finished l1) `shouldEqual` []
    -- a new pile under a line he is done with: a new line, and the old one keeps its room
    let l2 = startLine (unread 4.0 rows) (finished l1)
    map _.gone l2 `shouldEqual` [ true, false ]
    liveKey l2 `shouldEqual` Just "n5"
    leave (finished l2) `shouldEqual` []
  it "the view may not go past the line while its messages are unread, else the first unread one" do
    let l1 = startLine (unread 1.0 rows) []
    floorIds (unread 1.0 rows) l1 `shouldEqual` [ "unread-line", "row-note-2", "row-note-2" ]
    floorIds (unread 4.0 rows) (finished l1) `shouldEqual` [ "row-note-5" ]
    floorIds [] l1 `shouldEqual` []
  it "the line is drawn over the note and the time line it has" do
    let put = map fst <<< withLines (const unit) (startLine (unread 1.0 rows) [])
    put [ Tuple "n1" unit, Tuple "n2" unit ] `shouldEqual` [ "n1", "unread:n2", "n2" ]
    put [ Tuple "n1" unit, Tuple "sep:x:n2" unit, Tuple "n2" unit ] `shouldEqual` [ "n1", "unread:n2", "sep:x:n2", "n2" ]
    put [ Tuple "n9" unit ] `shouldEqual` [ "n9" ]
  it "on screen: its end, or a screenful of it; his own scroll carries what it passed, a jump does not" do
    let
      items = [ { id: "a", top: 0.0, foot: 100.0 }, { id: "long", top: 100.0, foot: 2000.0 }, { id: "c", top: 2000.0, foot: 2100.0 } ]
      at st = onScreen { items, st, from: st, h: 500.0 }
    at 0.0 `shouldEqual` [ "a" ]
    at 64.0 `shouldEqual` [ "a" ] -- the long one's start is not a screenful
    at 110.0 `shouldEqual` [ "long" ]
    at 1600.0 `shouldEqual` [ "long", "c" ]
    onScreen { items, st: 1600.0, from: 0.0, h: 500.0 } `shouldEqual` [ "a", "long", "c" ]
  it "at the end (to-do #3415): only there, only for the whole moment, and not on the first look" do
    atEnd { gap: 0.0, since: 1000.0, now: 1350.0 } `shouldEqual` true
    atEnd { gap: 0.0, since: 1000.0, now: 1200.0 } `shouldEqual` false
    atEnd { gap: 3.0, since: 1000.0, now: 9000.0 } `shouldEqual` false
    atEnd { gap: 0.0, since: -1.0, now: 9000.0 } `shouldEqual` false
  it "the button (to-do #3816): the first unread one, then the end; at the end it leads back up to what he went past" do
    let b end at n = pill { finding: false, end, at, n }
    let is a x = (a == x) `shouldEqual` true
    b false Below 12 `is` Just (ToFirst Below 12)
    b false Here 12 `is` Just ToEnd
    b true Here 1 `is` Nothing -- it is on screen with the end: a moment and it is read
    b true Above 9 `is` Just (ToFirst Above 9)
    b false Above 9 `is` Just (ToFirst Above 9)
    b false Below 0 `is` Nothing
    pill { finding: true, end: false, at: Below, n: 3 } `is` Just Finding
    map pillFace [ ToFirst Below 12, ToFirst Above 1, ToEnd ] `shouldEqual` [ { words: "12 new messages", arrow: "↓" }, { words: "New message", arrow: "↑" }, { words: "Go to the end", arrow: "↓" } ]
  it "where the first unread one is: at the top half it is here, under that it is below, unless he is reading down to it" do
    let at top foot next = placed { top, foot, h: 500.0, next }
    at 36.0 120.0 false `shouldEqual` "here"
    at (-900.0) 2000.0 false `shouldEqual` "here"
    at 400.0 480.0 false `shouldEqual` "below"
    at 520.0 600.0 true `shouldEqual` "here"
    at (-300.0) (-20.0) false `shouldEqual` "above"
  it "a tap puts the line over the first one he has not read, and only there" do
    let l1 = startLine (unread 1.0 rows) []
    started (unread 1.0 rows) l1 `shouldEqual` false
    started (unread 2.0 rows) l1 `shouldEqual` true
    lineAt [] (unread 1.0 rows) l1 `shouldEqual` l1
    map _.key (lineAt [] (unread 2.0 rows) l1) `shouldEqual` [ "n4" ]
    map _.n (lineAt [] (unread 2.0 rows) l1) `shouldEqual` [ 2 ]
    map _.n (lineAt [ "row-note-5" ] (unread 2.0 rows) l1) `shouldEqual` [ 1 ] -- one he saw at the end
    lineAt [] [] l1 `shouldEqual` l1
  it "rows missing between what is drawn and a newer answer" do
    let g = { from: 500.0, newest: 600.0, gap: 0.0, fresh: false, more: true }
    gapBelow g `shouldEqual` 0.0
    gapBelow g { newest = 400.0 } `shouldEqual` 500.0
    gapBelow g { gap = 300.0 } `shouldEqual` 300.0 -- one from before, not filled yet
    gapBelow g { fresh = true } `shouldEqual` 500.0
    gapBelow g { newest = 400.0, more = false } `shouldEqual` 0.0
