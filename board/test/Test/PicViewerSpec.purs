-- | To-do #2299: a chat picture opens full screen (Component.PicViewer): a dialog with Close and Save over the picture;
-- | while the bytes are not here (on their way, or gone) it says so and offers no Save. The picture in the chat is a
-- | button that opens it (no more enlarging in place: the chat behind never moves).
module Test.PicViewerSpec where

import Prelude

import Component.ImagesHelpers (imageLoading)
import Component.PicViewer as PicViewer
import Component.ShotHelpers (picture, screenshot, trayPictures) as Shots
import Component.View (pictures)
import Data.Array (elem, filter, length)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "the picture viewer (to-do #2299)" do
  let v = { set: [ { id: "img_abc123", label: "Picture from Claude" } ], at: 0, saving: false, note: Nothing }
  it "open: a dialog with the picture, Close and Save" do
    let f = htmlFacts (PicViewer.render (M.singleton "img_abc123" "blob:pic-1") v)
    elem "testid=board.picViewer" f `shouldEqual` true
    elem "role=dialog" f `shouldEqual` true
    elem "src=blob:pic-1" f `shouldEqual` true
    elem "testid=board.picViewer.close" f `shouldEqual` true
    elem "text=Close" f `shouldEqual` true
    elem "testid=board.picViewer.save" f `shouldEqual` true
    elem "text=Save" f `shouldEqual` true
  it "a Save under way says so; what it did is said after" do
    let f = htmlFacts (PicViewer.render (M.singleton "img_abc123" "blob:pic-1") v { saving = true })
    elem "text=Saving…" f `shouldEqual` true
    let g = htmlFacts (PicViewer.render (M.singleton "img_abc123" "blob:pic-1") v { note = Just "Sent to your downloads." })
    elem "testid=board.picViewer.note" g `shouldEqual` true
    elem "text=Sent to your downloads." g `shouldEqual` true
  it "no bytes yet, or none to be had: the words, Close, and no Save" do
    let loading = htmlFacts (PicViewer.render (M.singleton "img_abc123" imageLoading) v)
    elem "text=Loading picture…" loading `shouldEqual` true
    elem "testid=board.picViewer.save" loading `shouldEqual` false
    elem "testid=board.picViewer.close" loading `shouldEqual` true
    let gone = htmlFacts (PicViewer.render (M.singleton "img_abc123" "") v)
    elem "text=Picture not available" gone `shouldEqual` true
    elem "testid=board.picViewer.save" gone `shouldEqual` false
  it "in the chat a fetched picture is a button that opens it (the same in every lane)" do
    let f = htmlFacts (pictures "ai.chat.images.1" (M.singleton "img_abc123" "blob:pic-1") "Picture from Claude" [ { id: "img_abc123", w: 640, h: 480 } ])
    elem "testid=ai.image.img_abc123" f `shouldEqual` true
    elem "src=blob:pic-1" f `shouldEqual` true
  it "one picture alone: no count, no side buttons, nothing said (to-do #3253)" do
    let f = htmlFacts (PicViewer.render (M.singleton "img_abc123" "blob:pic-1") v)
    map (\id -> elem ("testid=board.picViewer." <> id) f) [ "count", "prev", "next", "said" ] `shouldEqual` [ false, false, false, false ]
    elem "aria-label=Picture from Claude" f `shouldEqual` true
  it "four: 2 of 4 said and shown, both side buttons, the picture and its neighbours drawn and no more" do
    let
      four = map (\n -> { id: "img_" <> show n, label: "Picture " <> show n }) [ 1, 2, 3, 4 ]
      urls = M.fromFoldable (map (\n -> Tuple ("img_" <> show n) ("blob:" <> show n)) [ 1, 2, 3, 4 ])
      at i = htmlFacts (PicViewer.render urls v { set = four, at = i })
      drawn f = map (\n -> elem ("src=blob:" <> show n) f) [ 1, 2, 3, 4 ]
      sides f = map (\id -> elem ("testid=board.picViewer." <> id) f) [ "prev", "next" ]
    elem "text=2 of 4" (at 1) `shouldEqual` true
    elem "text=Picture 2 of 4: Picture 2" (at 1) `shouldEqual` true
    drawn (at 1) `shouldEqual` [ true, true, true, false ]
    sides (at 1) `shouldEqual` [ true, true ]
    drawn (at 0) `shouldEqual` [ true, true, false, false ]
    sides (at 0) `shouldEqual` [ false, true ]
    sides (at 3) `shouldEqual` [ true, false ]
  it "Zoom out, Zoom in and Whole picture, named; whole at first, so only Zoom in can do something; none without a picture (to-do #3412)" do
    let
      f = htmlFacts (PicViewer.render (M.singleton "img_abc123" "blob:pic-1") v)
      zooms g = map (\id -> elem ("testid=board.picViewer.zoom." <> id) g) [ "out", "in", "whole" ]
    zooms f `shouldEqual` [ true, true, true ]
    map (\words -> elem ("aria-label=" <> words) f) [ "Zoom out", "Zoom in", "Whole picture" ] `shouldEqual` [ true, true, true ]
    length (filter (_ == "aria-disabled=true") f) `shouldEqual` 2
    length (filter (_ == "aria-disabled=false") f) `shouldEqual` 1
    zooms (htmlFacts (PicViewer.render (M.singleton "img_abc123" imageLoading) v)) `shouldEqual` [ false, false, false ]
  it "the message box's pictures are one set too: files left out, the whole picture once it is made ready" do
    let
      a = (Shots.picture 1 "blob:small-1") { full = "blob:whole-1" }
      file = (Shots.picture 2 "") { file = Just { name: "notes.txt", size: 10.0 } }
      b = Shots.screenshot 3 "blob:small-3" { short: "Tuner", whole: "Tuner, iPad" }
    map (\t -> { n: t.n, label: t.pic.label, url: t.url }) (Shots.trayPictures [ a, file, b ]) `shouldEqual`
      [ { n: 1, label: "Picture to send", url: "blob:whole-1" }, { n: 3, label: "Screenshot of Tuner, iPad, to send", url: "blob:small-3" } ]
