-- | To-do #2291: the chat's pictures kept on this device (Utils/PicCache.js has the how and the limits), so an open
-- | draws them from here instead of fetching each one again over a slow link.
module Utils.PicCache
  ( get
  , put
  , remove
  , blobUrl
  , revoke
  , waitPut
  , waitGet
  , waitDrop
  ) where

import Prelude (Unit)

import Data.ArrayBuffer.Types (ArrayBuffer)
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Web.File.Blob (Blob)

foreign import getImpl :: String -> String -> EffectFnAff String
foreign import putImpl :: String -> String -> String -> Effect Unit
foreign import removeImpl :: String -> String -> Effect Unit
foreign import blobUrlImpl :: Blob -> Effect String
foreign import revokeImpl :: String -> Effect Unit

-- | The kept picture's object URL for this bridge (Kept.bridge) and picture id; "" when it is not kept.
get :: String -> String -> Aff String
get bridge id = fromEffectFnAff (getImpl bridge id)

-- | Keep the picture behind an object URL this page made (blobUrl, Pictures.bytesUrl, the app's), in the background.
put :: String -> String -> String -> Effect Unit
put = putImpl

-- | A kept picture that cannot be drawn: it is fetched again.
remove :: String -> String -> Effect Unit
remove = removeImpl

-- | A picture's object URL, its bytes remembered so `put` can keep them (the page's CSP never lets a blob: be fetched).
blobUrl :: Blob -> Effect String
blobUrl = blobUrlImpl

foreign import waitPutImpl :: String -> ArrayBuffer -> String -> EffectFnAff Boolean
foreign import waitGetImpl :: String -> EffectFnAff { ok :: Boolean, bytes :: ArrayBuffer, mime :: String }
foreign import waitDropImpl :: String -> Effect Unit

-- | Story #512: the screenshot being sent, kept for this bridge until its message is queued. False: the device refused.
waitPut :: String -> ArrayBuffer -> String -> Aff Boolean
waitPut bridge bytes mime = fromEffectFnAff (waitPutImpl bridge bytes mime)

-- | ok false: nothing is kept.
waitGet :: String -> Aff { ok :: Boolean, bytes :: ArrayBuffer, mime :: String }
waitGet bridge = fromEffectFnAff (waitGetImpl bridge)

waitDrop :: String -> Effect Unit
waitDrop = waitDropImpl

-- | Let an object URL and its bytes go (only a blob: URL).
revoke :: String -> Effect Unit
revoke = revokeImpl
