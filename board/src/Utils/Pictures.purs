-- | His pictures for a message: the files in a paste, a drop or the file picker, and the bytes to upload (Pictures.js).
module Utils.Pictures
  ( Prepared
  , pastedFiles
  , dragHasFiles
  , droppedFiles
  , inputFiles
  , fileIsPicture
  , objectUrl
  , prepImage
  , guardDrops
  , leftPane
  , nativeFiles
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
foreign import objectUrl :: File -> Effect String
foreign import guardDrops :: Effect Unit
foreign import leftPane :: Event -> Effect Boolean
-- | The app's attach menu's pictures (Bridge.NativeHelpers.decodeAttachEvent) as files, so they go the picker's way.
foreign import nativeFiles :: Array { mime :: String, base64 :: String } -> Effect (Array File)
foreign import prepImageImpl :: File -> EffectFnAff Prepared

prepImage :: File -> Aff Prepared
prepImage f = fromEffectFnAff (prepImageImpl f)
