-- | Device-local preferences (#441: what was open comes back). Utils/Prefs.js has where each one lives (to-do #1273):
-- | a bridge's own (its repos, Jira list, draft, token, ...) per bridge; everything else the device's, one copy for
-- | every bridge. Every read and write is wrapped: a private window or blocked storage gives the defaults and the board
-- | still draws. Nothing of the bridge's data is kept here.
module Utils.Prefs
  ( get
  , set
  , remove
  ) where

import Prelude

import Data.Maybe (Maybe(..))
import Effect (Effect)

foreign import getImpl :: (String -> Maybe String) -> Maybe String -> String -> Effect (Maybe String)
foreign import setImpl :: String -> String -> Effect Unit
foreign import removeImpl :: String -> Effect Unit

get :: String -> Effect (Maybe String)
get = getImpl Just Nothing

set :: String -> String -> Effect Unit
set = setImpl

remove :: String -> Effect Unit
remove = removeImpl
