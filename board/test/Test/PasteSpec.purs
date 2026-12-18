-- | #1493, #1509: a text paste always reaches the chat box. The board's paste handler (Board ComposerPaste) takes a
-- | paste (preventDefault) only when Utils.Paste.filesOnly says the clipboard holds files and nothing else, and then
-- | Utils.Pictures.pastedFiles finds some; any words on the clipboard, in any flavor, are the browser's to paste.
module Test.PasteSpec where

import Prelude

import Data.Tuple (Tuple(..))
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Paste (filesOnly)
import Utils.Pictures (fileInfo, pastedFiles)
import Web.Event.Event (Event)

foreign import pasteEventImpl :: Array (Tuple String String) -> Event
foreign import noClipboard :: Event
foreign import brokenClipboard :: Event

-- the names of the files the board takes from this paste, as ComposerPaste decides ([]: the browser pastes)
taken :: Event -> Aff (Array String)
taken e = liftEffect do
  only <- filesOnly e
  if only then map (map (_.name <<< fileInfo)) (pastedFiles e) else pure []

paste :: Array (Tuple String String) -> Event
paste = pasteEventImpl

words :: String -> Tuple String String
words t = Tuple "string" t

file :: String -> Tuple String String
file t = Tuple "file" t

spec :: Spec Unit
spec = describe "Paste in the chat box (#1493, #1509)" do
  it "plain words: the browser pastes them" do
    r <- taken (paste [ words "text/plain" ])
    r `shouldEqual` []
  it "words with HTML (Superwhisper, a web page): the browser pastes them" do
    r <- taken (paste [ words "text/plain", words "text/html" ])
    r `shouldEqual` []
  it "words with HTML and RTF (TextEdit, Notes): the browser pastes them" do
    r <- taken (paste [ words "text/html", words "text/rtf", words "text/plain" ])
    r `shouldEqual` []
  it "HTML, RTF or a link with no plain words: still the browser's" do
    r1 <- taken (paste [ words "text/html", file "image/png" ])
    r1 `shouldEqual` []
    r2 <- taken (paste [ words "text/rtf", file "application/pdf" ])
    r2 `shouldEqual` []
    r3 <- taken (paste [ words "text/uri-list" ])
    r3 `shouldEqual` []
  it "words with a rendered picture (cells from Numbers or Excel): the words win" do
    r <- taken (paste [ words "text/plain", words "text/html", file "image/png" ])
    r `shouldEqual` []
  it "words with a file: the words win" do
    r <- taken (paste [ file "application/pdf", words "text/plain" ])
    r `shouldEqual` []
  it "a screenshot alone: the board takes it for the tray" do
    r <- taken (paste [ file "image/png" ])
    r `shouldEqual` [ "image.png" ]
  it "no clipboard, an empty one, or one the browser refuses to show: left to the browser" do
    r1 <- taken noClipboard
    r1 `shouldEqual` []
    r2 <- taken brokenClipboard
    r2 `shouldEqual` []
    r3 <- taken (paste [])
    r3 `shouldEqual` []
