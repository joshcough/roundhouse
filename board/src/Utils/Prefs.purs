-- | Device-local preferences in localStorage (#441: what was open comes back). Every read and write is wrapped:
-- | a private window or blocked storage gives the defaults and the board still draws. Nothing of the bridge's data is
-- | kept here.
module Utils.Prefs
  ( get
  , set
  , remove
  ) where

import Prelude

import Data.Either (either)
import Data.Maybe (Maybe(..))
import Effect (Effect)
import Effect.Exception (try)
import Web.HTML (window)
import Web.HTML.Window (localStorage)
import Web.Storage.Storage (getItem, removeItem, setItem)

get :: String -> Effect (Maybe String)
get k = either (const Nothing) identity <$> try (window >>= localStorage >>= getItem ("board." <> k))

set :: String -> String -> Effect Unit
set k v = either (const unit) identity <$> try (window >>= localStorage >>= setItem ("board." <> k) v)

remove :: String -> Effect Unit
remove k = either (const unit) identity <$> try (window >>= localStorage >>= removeItem ("board." <> k))
