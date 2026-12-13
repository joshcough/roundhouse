module Utils.Meta
  ( metaContent
  , showFailure
  ) where

import Prelude

import Effect (Effect)

foreign import metaContent :: String -> Effect String
foreign import showFailure :: String -> Effect Unit
