-- | To-do #2299: a chat picture opens full screen (Component.PicViewer): a dialog with Close and Save over the picture;
-- | while the bytes are not here (on their way, or gone) it says so and offers no Save. The picture in the chat is a
-- | button that opens it (no more enlarging in place: the chat behind never moves).
module Test.PicViewerSpec where

import Prelude

import Component.ImagesHelpers (imageLoading)
import Component.PicViewer as PicViewer
import Component.View (picture)
import Data.Array (elem)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "the picture viewer (to-do #2299)" do
  let v = { id: "img_abc123", label: "Picture from Claude", saving: false, note: Nothing }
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
    let g = htmlFacts (PicViewer.render (M.singleton "img_abc123" "blob:pic-1") v { note = Just "Saved to your downloads." })
    elem "testid=board.picViewer.note" g `shouldEqual` true
    elem "text=Saved to your downloads." g `shouldEqual` true
  it "no bytes yet, or none to be had: the words, Close, and no Save" do
    let loading = htmlFacts (PicViewer.render (M.singleton "img_abc123" imageLoading) v)
    elem "text=Loading picture…" loading `shouldEqual` true
    elem "testid=board.picViewer.save" loading `shouldEqual` false
    elem "testid=board.picViewer.close" loading `shouldEqual` true
    let gone = htmlFacts (PicViewer.render (M.singleton "img_abc123" "") v)
    elem "text=Picture not available" gone `shouldEqual` true
    elem "testid=board.picViewer.save" gone `shouldEqual` false
  it "in the chat a fetched picture is a button that opens it (the same in every lane)" do
    let f = htmlFacts (picture (M.singleton "img_abc123" "blob:pic-1") "Picture from Claude" { id: "img_abc123", w: 640, h: 480 })
    elem "testid=ai.image.img_abc123" f `shouldEqual` true
    elem "src=blob:pic-1" f `shouldEqual` true
