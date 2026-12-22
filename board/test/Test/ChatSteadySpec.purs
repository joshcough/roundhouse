-- | To-do #2271 ("text just moves around, even when I'm trying to grab it"): at the bottom the chat stays glued to the
-- | newest note; scrolled back it never moves, whatever lands late (a picture above or below, history merged in above, a
-- | new note at the end, a note drawn again); a new note while he is back is what the pill is for; and a picture of known
-- | size keeps its room from the first paint. The page-level proof is board/tools/chat-steady.mjs (headless, phone).
module Test.ChatSteadySpec where

import Prelude

import Bridge.Types.Thread (ThreadRow(..))
import Component.Action (Action)
import Component.ImagesHelpers (imageLoading, picBox, sizedImage)
import Component.View (picture)
import Data.Array (filter)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Data.Tuple (Tuple(..))
import Component.ChatHelpers (newAtEnd, newSince, pillWords)
import Effect (Effect)
import Effect.Class (liftEffect)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

foreign import steadyCases :: Effect (Array String)
foreign import canvasSizes :: forall w. HH.HTML w Action -> Array String

note :: Int -> Number -> ThreadRow
note id t = Note { id, t, from: "terminal", text: "n", routine: false, reaction: Nothing, images: [], replyTo: Nothing, starred: false }

spec :: Spec Unit
spec = describe "To-do #2271: the chat stays put" do
  it "scrolled back, the note he reads stays where it is on screen whatever lands; at the end it stays glued" do
    r <- liftEffect steadyCases
    r `shouldEqual`
      [ "picture above: moved 0"
      , "picture in the note cut at the top: moved 0"
      , "picture below: moved 0"
      , "history above: moved 0"
      , "new note while back: moved 0, scroll kept"
      , "note drawn again: moved 0"
      , "two changes above: moved 0"
      , "scroll not yet heard: kept"
      , "follow: gap 10"
      , "hidden: untouched"
      ]
  it "the pill: only a row after the newest shown is new, not history merged in above" do
    let shown = [ note 5 500.0, note 6 600.0 ]
    newAtEnd shown (shown <> [ note 7 700.0 ]) `shouldEqual` true
    newAtEnd shown ([ note 3 300.0, note 4 400.0 ] <> shown) `shouldEqual` false
    newAtEnd shown shown `shouldEqual` false
    newAtEnd [] [ note 1 100.0 ] `shouldEqual` true
  it "a picture's box is known before its bytes (at most 220 x 160, its shape kept, never enlarged)" do
    picBox 160 96 `shouldEqual` Just { w: 160, h: 96 }
    picBox 600 400 `shouldEqual` Just { w: 220, h: 147 }
    picBox 300 900 `shouldEqual` Just { w: 53, h: 160 }
    picBox 1200 300 `shouldEqual` Just { w: 220, h: 55 }
    picBox 0 0 `shouldEqual` Nothing
  it "his own pictures take the size the device knows; a size the thread gave wins" do
    let m = M.fromFoldable [ Tuple "a.png" { w: 600, h: 400 } ]
    sizedImage m { id: "a.png", w: 0, h: 0 } `shouldEqual` { id: "a.png", w: 600, h: 400 }
    sizedImage m { id: "b.png", w: 0, h: 0 } `shouldEqual` { id: "b.png", w: 0, h: 0 }
    sizedImage m { id: "a.png", w: 10, h: 20 } `shouldEqual` { id: "a.png", w: 10, h: 20 }
  it "a loading picture of known size is drawn in that box, and the picture itself at it" do
    let im = { id: "img_abcdef12", w: 600, h: 400 }
    canvasSizes (picture (M.singleton im.id imageLoading) [] "p" im) `shouldEqual` [ "canvas 220x147" ]
    canvasSizes (picture (M.singleton im.id "blob:x/1") [] "p" im) `shouldEqual` [ "img 220x147" ]
    -- a picture he sent is named, not measured: the words alone, as before
    filter (contains (Pattern "canvas")) (canvasSizes (picture M.empty [] "p" { id: "img_abcdef12", w: 0, h: 0 })) `shouldEqual` []
  it "to-do #2291: the new pill counts what came after the newest he had, and says one as one" do
    let rows = [ note 1 1.0, note 2 2.0, note 3 3.0 ]
    newSince (Just (note 1 1.0)) rows `shouldEqual` 2
    newSince (Just (note 3 3.0)) rows `shouldEqual` 0
    newSince Nothing rows `shouldEqual` 3
    pillWords 1 `shouldEqual` "New message"
    pillWords 3 `shouldEqual` "3 new messages"
    pillWords 0 `shouldEqual` "New messages"
