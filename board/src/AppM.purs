-- | The app's monad, his AppM: ReaderT over Aff with the bridge's Env (the key, kept in memory only, and the token).
module AppM
  ( AppM
  , runAppM
  ) where

import Prelude

import Bridge.Api (Env, getBlobUrl, getRaw, postBytes, postRaw, revokeBlobUrl)
import Bridge.MonadBridge (class MonadBridge)
import Control.Monad.Reader (class MonadAsk, ReaderT, asks, runReaderT)
import Effect.Aff (Aff)
import Effect.Aff.Class (class MonadAff, liftAff)
import Effect.Class (class MonadEffect, liftEffect)

newtype AppM a = AppM (ReaderT Env Aff a)

runAppM :: forall a. Env -> AppM a -> Aff a
runAppM env (AppM m) = runReaderT m env

derive newtype instance Functor AppM
derive newtype instance Apply AppM
derive newtype instance Applicative AppM
derive newtype instance Bind AppM
derive newtype instance Monad AppM
derive newtype instance MonadEffect AppM
derive newtype instance MonadAff AppM
derive newtype instance MonadAsk Env AppM

instance MonadBridge AppM where
  getJson p = do
    env <- asks identity
    liftAff (getRaw env p)
  postJson p b = do
    env <- asks identity
    liftAff (postRaw env p b)
  getImageUrl p = do
    env <- asks identity
    liftAff (getBlobUrl env p)
  dropImageUrl u = liftEffect (revokeBlobUrl u)
  postShot m b = do
    env <- asks identity
    liftAff (postBytes env "../v1/shot" m b)
