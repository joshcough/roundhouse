-- | The board's second transport (docs/plans/2026-12-11-native-shell.md, step 2): inside the app the page has no
-- | network, so each call is a message to the app's `nrBridge` handler (Native.js). The messages and what their replies
-- | mean are Bridge.NativeHelpers'. No new dependency: makeAff's EffectFnAff around the handler's promise.
module Bridge.Native
  ( available
  , inApp
  , shellAvailable
  , markApp
  , installStopSeen
  , showVoiceReply
  , watchHandsFreeLevel
  , guardMs
  , shotGuardMs
  , getJsonWith
  , postJsonWith
  , getImageUrlWith
  , postShotWith
  , postFileWith
  , features
  , post
  , eventDetail
  ) where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.NativeHelpers (NativeReply, NativeRequest, bytesOf, getRequest, imageRequest, postRequest, replyOf, shotRequest, fileRequest)
import Data.Argonaut.Core (Json)
import Data.ArrayBuffer.Types (ArrayBuffer)
import Data.Either (Either(..))
import Data.Maybe (fromMaybe, isJust)
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Effect.Class (liftEffect)
import Web.Event.Event (Event)

type Wire = { v :: Int, method :: String, path :: String, want :: String, hasBody :: Boolean, body :: String, bodyType :: String, bodyBase64 :: Boolean }

foreign import availableImpl :: Effect Boolean
foreign import inAppImpl :: Effect Boolean
foreign import shellImpl :: Effect Boolean
foreign import markApp :: Effect Unit
-- | To-do #3256: `nrStopSeen()`, which the app asks while its microphone is on: can he see and press the page's Stop?
foreign import installStopSeen :: Effect Unit
foreign import showVoiceReply :: Effect Unit
foreign import callImpl :: Number -> Wire -> EffectFnAff NativeReply
foreign import callUpImpl :: Number -> (Number -> Effect Unit) -> Wire -> EffectFnAff NativeReply
foreign import base64Of :: ArrayBuffer -> String
foreign import blobUrlImpl :: String -> String -> Effect String
foreign import featuresImpl :: Effect { dictation :: Boolean, attach :: Boolean, handsFree :: Boolean, capture :: Boolean }
foreign import postImpl :: Json -> Effect Unit
-- | To-do #3255: the app's microphone level moves the bar beside hands-free's line.
foreign import watchHandsFreeLevel :: Effect Unit
-- | An `nr-native` event's detail (JSON null when it has none).
foreign import eventDetail :: Event -> Json

-- | What the app's native side offers the page (step 4): its dictation, and its attach menu (a screenshot of the app, the
-- | photo library, the camera, files), and hands-free (story #323: an iPhone or iPad, or the screenshots run's stand-in).
-- | Capture (story #512): it takes a picture of the screen when the board's camera button asks.
-- | All false in a browser and the Mac's keyed shell.
features :: Effect { dictation :: Boolean, attach :: Boolean, handsFree :: Boolean, capture :: Boolean }
features = featuresImpl

-- | A message to the app's `nrNative` handler (Bridge.NativeHelpers: dictationMessage, cardsMessage). Nothing outside the app.
post :: Json -> Effect Unit
post = postImpl

-- | True only in the app's bundled board: the nr-board: scheme and the handler. The Mac shell has neither.
available :: Effect Boolean
available = availableImpl

-- | The app's bundled board only (a browser board on another bridge's profile is `available` but not this).
inApp :: Effect Boolean
inApp = inAppImpl

-- | Settings' shell answers `nrNative` profile messages: the app's, or a browser's own (Bridge.Link, to-do #351).
shellAvailable :: Effect Boolean
shellAvailable = shellImpl

-- | The page's own guard: the native side times out at 15 s (JSON) and 60 s (a picture); no reply in 75 s is Unreachable.
guardMs :: Number
guardMs = 75000.0

-- | A picture's own guard: through the phone relay it goes in a few hundred pieces (docs/phone-approvals.md), which
-- | takes longer than any JSON call. To-do #2270: it counts from the last piece the app said it sent (Native.js
-- | callUpImpl), so a slow link that keeps moving is never cut off.
shotGuardMs :: Number
shotGuardMs = 180000.0

wire :: NativeRequest -> Wire
wire r = { v: r.v, method: r.method, path: r.path, want: r.want, hasBody: isJust r.body, body: fromMaybe "" r.body, bodyType: fromMaybe "" r.bodyType, bodyBase64: r.bodyBase64 }

call :: Number -> NativeRequest -> Aff NativeReply
call guard r = fromEffectFnAff (callImpl guard (wire r))

json :: Number -> Either ApiError NativeRequest -> Aff (Either ApiError Json)
json guard = case _ of
  Left e -> pure (Left e)
  Right r -> replyOf <$> call guard r

getJsonWith :: Number -> String -> Aff (Either ApiError Json)
getJsonWith guard p = json guard (getRequest p)

postJsonWith :: Number -> String -> Json -> Aff (Either ApiError Json)
postJsonWith guard p b = json guard (postRequest p b)

-- | His picture, its bytes base64; how much is sent goes to `progress` (0 to 1) as the app says (to-do #2270).
postShotWith :: Number -> (Number -> Effect Unit) -> String -> ArrayBuffer -> Aff (Either ApiError Json)
postShotWith guard progress mime bytes = replyOf <$> fromEffectFnAff (callUpImpl guard progress (wire (shotRequest mime (base64Of bytes))))

-- | Story #277: a file, its bytes base64, as application/octet-stream.
postFileWith :: Number -> (Number -> Effect Unit) -> String -> ArrayBuffer -> Aff (Either ApiError Json)
postFileWith guard progress name bytes = replyOf <$> fromEffectFnAff (callUpImpl guard progress (wire (fileRequest name (base64Of bytes))))

-- | A picture: its bytes become a Blob and an object URL, as Bridge.Api.getBlobUrl's do (revoked the same way).
getImageUrlWith :: Number -> String -> Aff (Either ApiError String)
getImageUrlWith guard p = case imageRequest p of
  Left e -> pure (Left e)
  Right r -> do
    reply <- call guard r
    case bytesOf reply of
      Left e -> pure (Left e)
      Right b -> do
        u <- liftEffect (blobUrlImpl b.mime b.base64)
        pure (if u == "" then Left BadAnswer else Right u)
