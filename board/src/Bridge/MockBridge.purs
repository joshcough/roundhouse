-- | A bridge for the specs (his MockBackend): canned answers by path, every call recorded.
module Bridge.MockBridge
  ( MockM
  , World
  , runMock
  , world
  ) where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.MonadBridge (class MonadBridge)
import Control.Monad.State (class MonadState, State, get, modify_, runState)
import Data.Argonaut.Core (Json)
import Data.Array (find, snoc)
import Data.Either (Either(..))
import Data.Maybe (fromMaybe)
import Data.String (Pattern(..), contains)
import Data.Tuple (Tuple, fst, snd)

type World = { answers :: Array (Tuple String (Either ApiError Json)), calls :: Array String, posted :: Array Json }

newtype MockM a = MockM (State World a)

derive newtype instance Functor MockM
derive newtype instance Apply MockM
derive newtype instance Applicative MockM
derive newtype instance Bind MockM
derive newtype instance Monad MockM
derive newtype instance MonadState World MockM

world :: Array (Tuple String (Either ApiError Json)) -> World
world answers = { answers, calls: [], posted: [] }

runMock :: forall a. World -> MockM a -> Tuple a World
runMock w (MockM m) = runState m w

pick :: World -> String -> Either ApiError Json
pick w p = fromMaybe (Left Unreachable) (snd <$> find (\a -> contains (Pattern (fst a)) p) w.answers)

instance MonadBridge MockM where
  getJson p = MockM do
    modify_ \w -> w { calls = snoc w.calls ("GET " <> p) }
    w <- get
    pure (pick w p)
  postJson p b = MockM do
    modify_ \w -> w { calls = snoc w.calls ("POST " <> p), posted = snoc w.posted b }
    w <- get
    pure (pick w p)
  getImageUrl p = MockM do
    modify_ \w -> w { calls = snoc w.calls ("IMAGE " <> p) }
    pure (Right ("blob:mock/" <> p))
  dropImageUrl u = MockM do
    modify_ \w -> w { calls = snoc w.calls ("REVOKE " <> u) }
  postShot _ m _ = MockM do
    modify_ \w -> w { calls = snoc w.calls ("SHOT " <> m) }
    w <- get
    pure (pick w "/v1/shot")
  postFile _ n _ = MockM do
    modify_ \w -> w { calls = snoc w.calls ("FILE " <> n) }
    w <- get
    pure (pick w "/v1/file")
