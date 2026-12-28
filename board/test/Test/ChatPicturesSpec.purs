-- | Story #592: Chat's Pictures (Component.ChatPictures): the bridge's page read, merged and narrowed, the days, the
-- | search over the words, what the view says when there is nothing, and the grid's look at what is on screen.
module Test.ChatPicturesSpec (spec) where

import Prelude

import Bridge.Api (ApiError(..))
import Component.ChatPictures (Page, Pic, State, Who(..), countOf, days, elsewhere, decodePage, emptyLine, extend, found, merge, none, oldest, pagePath, picError, picLabel, smallPath, statusLine, tileOf, wantsAll)
import Component.ImagesHelpers (Held(..), imageLoading, nearestLast)
import Data.Array (length)
import Data.Map as M
import Data.Maybe (Maybe(..), isJust)
import Data.Tuple (Tuple(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

foreign import lookAt :: Array { uid :: String, top :: Number, bottom :: Number } -> Number -> Number -> Array String

page :: String -> Maybe Page
page s = parse s >>= decodePage

two :: String
two = """{"messages":[
  {"kind":"note","id":7,"t":90000000,"from":"terminal","text":"The harbour at night","pictures":[{"id":"img_aaaaaa","w":800,"h":600},{"id":"img_bbbbbb","gone":true},{"id":"../x"}]},
  {"kind":"msg","id":4,"t":80000000,"from":"you","text":"a Sheet of figures","pictures":[{"id":"2026-01-02T10-00-00-000Z.png","w":9,"h":5}]},
  {"kind":"other","id":1,"t":1,"pictures":[{"id":"img_cccccc"}]}],"more":true,"totals":{"mine":5,"theirs":9}}"""

pic :: String -> Number -> Pic
pic key t = { uid: key <> "/0", key, id: "img_" <> "aaaaaa", w: 1, h: 1, t, who: "Claude", mine: false, text: "", gone: false }

one :: Boolean -> Array Pic -> Page
one more pics = { pics, more, totals: { mine: 0, theirs: length pics } }

uids :: State -> Array String
uids = map _.uid <<< found

spec :: Spec Unit
spec = describe "Chat's Pictures (story #592)" do
  it "reads the bridge's page: each picture with its message; an odd id or kind is left out" do
    (map (map \p -> [ p.uid, p.who, p.id ]) (_.pics <$> page two)) `shouldEqual` Just
      [ [ "note:7/0", "Claude", "img_aaaaaa" ], [ "note:7/1", "Claude", "img_bbbbbb" ], [ "msg:4/0", "You", "2026-01-02T10-00-00-000Z.png" ] ]
    (map _.gone <<< _.pics <$> page two) `shouldEqual` Just [ false, true, false ]
    (_.totals <$> page two) `shouldEqual` Just { mine: 5, theirs: 9 }
  it "narrows to mine or Claude's, and searches the words: every word, any case" do
    let s = maybe' (\p -> merge true p none) (page two)
    uids s `shouldEqual` [ "note:7/0", "note:7/1", "msg:4/0" ]
    uids s { who = Mine } `shouldEqual` [ "msg:4/0" ]
    uids s { who = Theirs } `shouldEqual` [ "note:7/0", "note:7/1" ]
    uids s { query = " FIGURES sheet " } `shouldEqual` [ "msg:4/0" ]
    uids s { query = "harbour", who = Mine } `shouldEqual` []
    elsewhere s { query = "harbour", who = Mine } `shouldEqual` 2
    elsewhere s { who = Mine } `shouldEqual` 0
    countOf s `shouldEqual` 14
    countOf s { who = Mine } `shouldEqual` 5
    wantsAll s `shouldEqual` false
    wantsAll s { query = "x" } `shouldEqual` true
    statusLine s { query = "sheet" } `shouldEqual` "Looking through older pictures… 1 picture so far"
    statusLine s { query = "sheet", more = false } `shouldEqual` "1 picture"
  it "merges pages newest first, each picture once; a newest page that does not reach the held ones replaces them" do
    let
      a = merge true (one true [ pic "note:5" 50.0, pic "note:4" 40.0 ]) none
      b = merge false (one false [ pic "note:3" 30.0 ]) a
      c = merge true (one true [ pic "note:6" 60.0, pic "note:5" 50.0 ]) b
      d = merge true (one true [ pic "note:9" 90.0, pic "note:8" 80.0 ]) c
    uids b `shouldEqual` [ "note:5/0", "note:4/0", "note:3/0" ]
    uids c `shouldEqual` [ "note:6/0", "note:5/0", "note:4/0", "note:3/0" ]
    c.more `shouldEqual` false
    uids d `shouldEqual` [ "note:9/0", "note:8/0" ]
    d.more `shouldEqual` true
    oldest b `shouldEqual` Just 30.0
    pagePath (oldest b) `shouldEqual` "../v1/board/pictures?before=30"
    pagePath (Just 1796310000000.0) `shouldEqual` "../v1/board/pictures?before=1796310000000"
  it "has a heading for each day" do
    let day = 86400000.0
    map _.day (days 0.0 (day * 10.5) [ pic "note:3" (day * 10.2), pic "note:2" (day * 10.1), pic "note:1" (day * 9.9), pic "note:0" (day * 2.0) ])
      `shouldEqual` [ "Today", "Yesterday", "Jan 3" ]
  it "says what is so when there is nothing to show" do
    emptyLine none `shouldEqual` Nothing
    let empty = none { loaded = true }
    emptyLine empty `shouldEqual` Just "No pictures yet. The ones you send and the ones Claude sends are kept here."
    let s = merge true (one false [ pic "note:1" 1.0 ]) none
    emptyLine s `shouldEqual` Nothing
    emptyLine s { who = Mine } `shouldEqual` Just "You have not sent a picture yet."
    isJust (emptyLine s { query = "zebra" }) `shouldEqual` true
    emptyLine s { query = "zebra", more = true } `shouldEqual` Nothing
    picError Missing `shouldEqual` "This bridge can't list pictures yet: update it."
  it "draws a tile: waiting, there, not come, its file gone; the small picture's own address" do
    let p = pic "note:1" 1.0
    (tileOf M.empty p == Trying) `shouldEqual` true
    (tileOf (M.fromFoldable [ Tuple p.id imageLoading ]) p == Trying) `shouldEqual` true
    (tileOf (M.fromFoldable [ Tuple p.id "blob:x" ]) p == Here "blob:x") `shouldEqual` true
    (tileOf (M.fromFoldable [ Tuple p.id "" ]) p == Stopped) `shouldEqual` true
    (tileOf M.empty p { gone = true } == Gone) `shouldEqual` true
    smallPath p `shouldEqual` Just "../v1/images/img_aaaaaa?thumb=2"
    picLabel 0.0 1000.0 p { mine = true, text = "my words" } `shouldEqual` "Picture from you, 12:00 AM: my words"
  it "the viewer's pictures grow at the end only" do
    let set = [ pic "note:5" 50.0, pic "note:4" 40.0 ]
    map _.key (extend set [ pic "note:6" 60.0, pic "note:5" 50.0, pic "note:4" 40.0, pic "note:3" 30.0 ]) `shouldEqual` [ "note:5", "note:4", "note:3" ]
    map _.key (extend [] set) `shouldEqual` []
  it "fetches what is on screen first, then the next screen, then the one above; nothing further" do
    let box i = { uid: show i, top: 100.0 * i, bottom: 100.0 * i + 100.0 }
    lookAt (map box [ 0.0, 1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0, 9.0 ]) 400.0 600.0 `shouldEqual` map show [ 4.0, 5.0, 6.0, 7.0, 8.0, 3.0, 2.0, 1.0 ]
  it "far back in the chat the pictures around the message he reads are kept" do
    nearestLast (_ == 3) [ 1, 2, 3, 4, 5, 6 ] `shouldEqual` [ 6, 1, 5, 2, 4, 3 ]
    nearestLast (_ == 9) [ 1, 2 ] `shouldEqual` [ 1, 2 ]
  where
  maybe' f = case _ of
    Just x -> f x
    Nothing -> none
