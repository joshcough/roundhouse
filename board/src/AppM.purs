-- | The app's monad, his AppM: ReaderT over Aff with the bridge's Env (the key, kept in memory only, and the token).
module AppM
  ( AppM
  , runAppM
  ) where

import Prelude

import Bridge.Api (Env, getBlobUrl, getRaw, postBytes, postRaw, revokeBlobUrl)
import Bridge.MonadBridge (class MonadBridge, fileQuery)
import Data.Argonaut.Core (Json, fromObject, fromString, toObject)
import Data.Maybe (maybe)
import Foreign.Object as O
import Utils.Meta (nativeShell)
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

-- | To-do #340: a message sent from the Mac app's window (window.nrNativeShell, app/App/Sources/MacShell.swift) says so,
-- | so the bridge tags it "Mac app", not "Web" (the keyed board is the same page in both).
fromMacApp :: Json -> Json
fromMacApp b = maybe b (\o -> fromObject (O.insert "shell" (fromString "mac") o)) (toObject b)

instance MonadBridge AppM where
  getJson p = do
    env <- asks identity
    liftAff (getRaw env p)
  postJson p b = do
    env <- asks identity
    mac <- liftEffect nativeShell
    liftAff (postRaw env p (if mac && p == "../v1/terminal" then fromMacApp b else b))
  getImageUrl p = do
    env <- asks identity
    liftAff (getBlobUrl env p)
  dropImageUrl u = liftEffect (revokeBlobUrl u)
  postShot f m b = do
    env <- asks identity
    liftAff (postBytes env f "../v1/shot" m b)
  postFile f n b = do
    env <- asks identity
    liftAff (postBytes env f ("../v1/file?" <> fileQuery n) "application/octet-stream" b)
