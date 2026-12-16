-- | Story #213: the chat history kept on this device, past the bridge's last 200 (Utils/History.js has the how and the
-- | bounds). `add` writes the rows of a thread answer; `older` pages back through what this device kept (an answer
-- | decodeThread reads: {rows, more}); `line` is the Settings line.
module Utils.History
  ( add
  , older
  , newest
  , line
  , page
  , use
  , prune
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)

foreign import addImpl :: Json -> Effect Unit
foreign import olderImpl :: Number -> Int -> EffectFnAff Json
foreign import lineImpl :: EffectFnAff String
foreign import useImpl :: String -> Effect Unit
foreign import pruneImpl :: Json -> Effect Unit

-- | The bridge whose history this page keeps: Utils.Kept's key ("": none, nothing is kept).
use :: String -> Effect Unit
use = useImpl

-- | The rows of profiles that are gone go ({prefix, keys}: Utils.Kept.pruneKeys).
prune :: Json -> Effect Unit
prune = pruneImpl

-- | Rows per page from the device.
page :: Int
page = 200

-- | A GET /v1/board/thread answer's rows, kept (an `unchanged` answer is nothing).
add :: Json -> Effect Unit
add = addImpl

-- | The page of rows older than a time.
older :: Number -> Aff Json
older t = fromEffectFnAff (olderImpl t page)

-- | The newest page this device kept.
newest :: Aff Json
newest = older infinity
  where
  infinity = 1.0 / 0.0

-- | How much is kept, and the bound.
line :: Aff String
line = fromEffectFnAff lineImpl
