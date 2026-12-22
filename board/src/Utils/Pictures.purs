-- | His pictures for a message: the files in a paste, a drop or the file picker, and the bytes to upload (Pictures.js).
module Utils.Pictures
  ( Prepared
  , pastedFiles
  , dragHasFiles
  , droppedFiles
  , inputFiles
  , fileIsPicture
  , fileIsFolder
  , fileUntyped
  , objectUrl
  , bytesUrl
  , thumbUrl
  , prepImage
  , guardDrops
  , leftPane
  , nativeFiles
  , nativeDocs
  , fileInfo
  , fileBytes
  , terminalPath
  , keptSizes
  , keepSize
  , bytesSize
  , urlSize
  ) where

import Prelude (Unit)
import Data.ArrayBuffer.Types (ArrayBuffer)
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Web.Event.Event (Event)
import Web.File.File (File)

type Prepared = { bytes :: ArrayBuffer, mime :: String }

foreign import pastedFiles :: Event -> Effect (Array File)
foreign import dragHasFiles :: Event -> Effect Boolean
foreign import droppedFiles :: Event -> Effect (Array File)
foreign import inputFiles :: Event -> Effect (Array File)
foreign import fileIsPicture :: File -> Boolean
-- | Story #277: a folder dropped or pasted from Finder (its path only; a folder is never uploaded).
foreign import fileIsFolder :: File -> Boolean
-- | Story #277: no type and no extension, as a folder the browser did not mark looks.
foreign import fileUntyped :: File -> Boolean
foreign import objectUrl :: File -> Effect String

-- | To-do #2270 review: the tray tile draws the prepared (smaller) picture, never the camera's 12 MP original.
foreign import bytesUrl :: ArrayBuffer -> String -> Effect String
foreign import guardDrops :: Effect Unit
foreign import leftPane :: Event -> Effect Boolean
-- | The app's attach menu's pictures (Bridge.NativeHelpers.decodeAttachEvent) as files, so they go the picker's way.
foreign import nativeFiles :: Array { mime :: String, base64 :: String } -> Effect (Array File)
foreign import prepImageImpl :: String -> File -> EffectFnAff Prepared
-- | Story #277: the app's Files picker's other files (Bridge.NativeHelpers.decodeAttachEvent), as files with no type.
foreign import nativeDocs :: Array { name :: String, base64 :: String } -> Effect (Array File)
-- | A file's name, size (bytes) and lastModified (ms): what the bridge needs to find it on the Mac.
foreign import fileInfo :: File -> { name :: String, size :: Number, modified :: Number }
foreign import fileBytesImpl :: File -> EffectFnAff ArrayBuffer
-- | A path as the terminal types a dropped file (a backslash before each space and shell character).
foreign import terminalPath :: String -> String

fileBytes :: File -> Aff ArrayBuffer
fileBytes f = fromEffectFnAff (fileBytesImpl f)

-- | The bytes to upload: as they are within the road's budget, else drawn again as a smaller JPEG (Pictures.js BUDGETS).
-- | slow: the app or a relay profile (at most 1568 px, 1.15 MP and 250 KB, to-do #2270); else the bridge's own address.
-- | UI review 2: the tray tile's picture, at most 160 px (the prepared bytes as they are when it cannot be drawn).
foreign import thumbUrlImpl :: ArrayBuffer -> String -> EffectFnAff String

thumbUrl :: ArrayBuffer -> String -> Aff String
thumbUrl bytes mime = fromEffectFnAff (thumbUrlImpl bytes mime)

prepImage :: Boolean -> File -> Aff Prepared
prepImage slow f = fromEffectFnAff (prepImageImpl (if slow then "slow" else "fast") f)

-- | To-do #2271: his pictures' sizes kept on the device (Pictures.js), so each keeps its box before it loads.
foreign import keptSizes :: Effect (Array { id :: String, w :: Int, h :: Int })
foreign import keepSize :: String -> Int -> Int -> Effect Unit
foreign import bytesSizeImpl :: ArrayBuffer -> String -> EffectFnAff { w :: Int, h :: Int }
foreign import urlSizeImpl :: String -> EffectFnAff { w :: Int, h :: Int }

bytesSize :: ArrayBuffer -> String -> Aff { w :: Int, h :: Int }
bytesSize b t = fromEffectFnAff (bytesSizeImpl b t)

urlSize :: String -> Aff { w :: Int, h :: Int }
urlSize u = fromEffectFnAff (urlSizeImpl u)
