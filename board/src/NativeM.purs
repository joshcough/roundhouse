-- | The app's bundled board (docs/plans/2026-12-11-native-shell.md, step 2): Aff, with every bridge call a message to
-- | the app (Bridge.Native). No key and no token here: the app adds the token, and the page never holds it.
module NativeM
  ( NativeM
  , runNativeM
  ) where

import Prelude

import Bridge.Api (revokeBlobUrl)
import Bridge.MonadBridge (class MonadBridge)
import Bridge.Native as Native
import Effect.Aff (Aff)
import Effect.Aff.Class (class MonadAff, liftAff)
import Effect.Class (class MonadEffect, liftEffect)

newtype NativeM a = NativeM (Aff a)

runNativeM :: forall a. NativeM a -> Aff a
runNativeM (NativeM m) = m

derive newtype instance Functor NativeM
derive newtype instance Apply NativeM
derive newtype instance Applicative NativeM
derive newtype instance Bind NativeM
derive newtype instance Monad NativeM
derive newtype instance MonadEffect NativeM
derive newtype instance MonadAff NativeM

instance MonadBridge NativeM where
  getJson p = liftAff (Native.getJsonWith Native.guardMs p)
  postJson p b = liftAff (Native.postJsonWith Native.guardMs p b)
  getImageUrl p = liftAff (Native.getImageUrlWith Native.guardMs p)
  dropImageUrl u = liftEffect (revokeBlobUrl u)
  postShot f m b = liftAff (Native.postShotWith Native.shotGuardMs f m b)
  postFile f n b = liftAff (Native.postFileWith Native.shotGuardMs f n b)
