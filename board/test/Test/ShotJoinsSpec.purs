-- | To-do #3266: the camera button while a message is being written: the screenshot joins it (Component.CaptureHelpers.joins,
-- | joined) and goes with its words as one message. In a real page, with the dictation: board/tools/shot-joins.mjs.
module Test.ShotJoinsSpec where

import Prelude

import Component.CaptureHelpers (Got(..), Origin, Sheet(..), joined, joins, placeFrom, placeWords, shotFrom)
import Component.Outbox (SendCheck(..), sendCheck)
import Component.ShotHelpers (Shot, going, joining, maxShots, outgoingShots, picture, screenshot, shotPaths, shotPlace, shotWords, trayLabel)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

box :: { draft :: String, shots :: Array Shot, listening :: Boolean, leaving :: Boolean, stuck :: Boolean }
box = { draft: "", shots: [], listening: false, leaving: false, stuck: false }

work :: Origin
work = { sheet: Nothing, lanes: [ "Work, Now" ], project: Nothing, open: [ "to-do #25" ], w: 390, h: 844, text: Nothing }

ok :: { got :: Boolean, room :: Int, hint :: Maybe String, chatSeen :: Boolean }
ok = { got: true, room: 5, hint: Nothing, chatSeen: false }

shot :: Int -> Origin -> String -> Shot
shot n o p = (joining n "blob:x" (placeFrom o) (shotFrom o)) { path = Just p }

spec :: Spec Unit
spec = describe "a screenshot joins the message he is writing (to-do #3266)" do
  it "words or a picture in the box: it joins; an empty box or blanks: the sheet" do
    joins box `shouldEqual` false
    joins box { draft = " \n\t " } `shouldEqual` false
    joins box { draft = "the chip is cut off" } `shouldEqual` true
    joins box { shots = [ picture 1 "blob:x" ] } `shouldEqual` true
    joins box { draft = " ", shots = [ screenshot 1 "blob:x" { short: "Plan", whole: "Plan" } ] } `shouldEqual` true

  it "the app listens for the box and has heard nothing yet: it joins, or the words and the picture would part (to-do #3292)" do
    joins box { listening = true } `shouldEqual` true
    joins box { listening = true, leaving = true } `shouldEqual` false

  it "a message on its way out, or a problem page: the sheet, as before" do
    joins box { draft = "going", leaving = true } `shouldEqual` false
    joins box { draft = "kept", stuck = true } `shouldEqual` false

  it "with Chat in front of him the tile says it; on another tab a line does, with Undo" do
    joined ok `shouldEqual` { take: true, text: "Added to your message", shown: true, undo: true }
    joined ok { chatSeen = true } `shouldEqual` { take: true, text: "Added to your message", shown: false, undo: false }
    let hint = "The code or token on this screen is covered in the picture."
    joined ok { chatSeen = true, hint = Just hint } `shouldEqual` { take: true, text: "Added to your message. " <> hint, shown: true, undo: false }

  it "a full message and a failed picture are said, wherever he is, and nothing is added" do
    for_ [ true, false ] \chatSeen -> do
      let
        full = joined ok { room = 0, chatSeen = chatSeen }
        none = joined ok { got = false, chatSeen = chatSeen }
      [ full.take, none.take, full.undo, none.undo ] `shouldEqual` [ false, false, false, false ]
      [ full.shown, none.shown ] `shouldEqual` [ true, true ]
      contains (Pattern ("already has " <> show maxShots)) full.text `shouldEqual` true
      contains (Pattern "No picture was taken") none.text `shouldEqual` true

  it "the tile says where it is from, as the sheet does" do
    placeFrom work `shouldEqual` { short: "Work, Now", whole: placeWords ThisPage work }
    placeFrom work { lanes = [ "Work, Now", "Plan", "Chat" ] } `shouldEqual` { short: "3 lanes", whole: "Work, Now | Plan | Chat" }
    placeFrom work { sheet = Just (SettingsOn "Tokens") } `shouldEqual` { short: "Settings", whole: "Settings, Tokens" }
    trayLabel (shot 1 work "/s/a.jpg") `shouldEqual` "Screenshot of Work, Now, to send"

  it "one message: his words, then each picture, a screenshot with its place over it" do
    let
      shots = [ (picture 1 "blob:p") { path = Just "/s/mine.jpg" }, shot 2 work "/s/a.jpg", shot 3 work { lanes = [ "Plan" ], open = [] } "/s/b.jpg" ]
      text = outgoingShots "it is cut off" shots
    text `shouldEqual` "it is cut off\n(screenshot: /s/mine.jpg)\n(shot from: Work, Now; open: to-do #25; 390 by 844)\n(screenshot: /s/a.jpg)\n(shot from: Plan; 390 by 844)\n(screenshot: /s/b.jpg)"
    shotWords text `shouldEqual` "it is cut off"
    shotPaths text `shouldEqual` [ "/s/mine.jpg", "/s/a.jpg", "/s/b.jpg" ]
    shotPlace text `shouldEqual` Just "Work, Now and Plan"
    shotPlace (outgoingShots "x" [ shot 1 work "/s/a.jpg", shot 2 work "/s/b.jpg" ]) `shouldEqual` Just "Work, Now"

  it "it goes up at once and with the next Send, which waits for it" do
    let up = (joining 1 "blob:x" (placeFrom work) (shotFrom work))
    map _.n (going [ up ]) `shouldEqual` [ 1 ]
    sendCheck { draft: "words", shots: [ up ], maxChars: 8000 } `shouldEqual` WaitUpload
    sendCheck { draft: "words", shots: [ up { path = Just "/s/a.jpg" } ], maxChars: 8000 } `shouldEqual` Go
