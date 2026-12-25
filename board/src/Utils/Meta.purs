module Utils.Meta
  ( metaContent
  , showFailure
  , deviceKind
  ) where

import Prelude

import Effect (Effect)

foreign import metaContent :: String -> Effect String
foreign import showFailure :: String -> Effect Unit

-- | The device the app says it runs on, "iPhone", "iPad" or "Mac"; "" in a browser. The page's one source for it.
foreign import deviceKind :: Effect String
