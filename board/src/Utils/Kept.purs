-- | What the board keeps between opens (to-do #766; Utils/Kept.js has the how and the limits): the last answer of each
-- | list with the bridge's cursor, in the browser's IndexedDB, per bridge. `open` reads this bridge's (once, before
-- | the first round); `fold` turns an answer to GET ...?cur=<cursor> into the whole answer the board now holds; `keep`
-- | stores it (and makes its cursor the next one sent).
module Utils.Kept
  ( Folded(..)
  , open
  , cursor
  , kept
  , fold
  , keep
  , drop
  , clear
  , prune
  , withCur
  , bridge
  , pruneKeys
  , watchPlace
  , place
  , restorePlace
  , releasePlace
  , hereNow
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Foreign.Object (Object)

foreign import openImpl :: EffectFnAff (Object Json)
foreign import cursorImpl :: String -> Effect String
foreign import foldImpl :: String -> Json -> Effect { kind :: String, full :: Json, stale :: Boolean }
foreign import keptImpl :: (Json -> Maybe Json) -> Maybe Json -> String -> Effect (Maybe Json)
foreign import keepImpl :: String -> Json -> Effect Unit
foreign import dropImpl :: String -> Effect Unit
foreign import clearImpl :: Effect Unit
foreign import pruneImpl :: Json -> Effect Unit
foreign import bridgeImpl :: Effect String
foreign import pruneKeysImpl :: Json -> Effect Json
foreign import watchPlaceImpl :: Effect Unit
foreign import placeImpl :: Effect String
foreign import restorePlaceImpl :: String -> Effect Boolean

-- | An answer against what was kept: nothing moved; the whole answer as it is now (a delta folded in, or everything);
-- | or a delta that does not fit what is kept (the cursor is dropped and the next ask gets everything).
data Folded = Unchanged | Whole Json | Broken

-- | This bridge's kept answers by list name ({} when there are none, or storage does not answer).
open :: Aff (Object Json)
open = fromEffectFnAff openImpl

cursor :: String -> Effect String
cursor = cursorImpl

fold :: String -> Json -> Effect Folded
fold name j = do
  r <- foldImpl name j
  case r.kind of
    "unchanged" -> pure Unchanged
    "whole" -> pure (Whole r.full)
    _ -> dropImpl name $> Broken

-- | The whole answer held for a list now.
kept :: String -> Effect (Maybe Json)
kept = keptImpl Just Nothing

keep :: String -> Json -> Effect Unit
keep = keepImpl

drop :: String -> Effect Unit
drop = dropImpl

-- | This bridge's kept answers go (it wants a token again).
clear :: Effect Unit
clear = clearImpl

-- | A `shell` event's detail: the kept answers of profiles that are gone go.
prune :: Json -> Effect Unit
prune = pruneImpl

-- | A path with the list's cursor: path?cur=<cursor> (or &cur= after a query).
withCur :: String -> String -> Effect String
withCur name path = cursor name <#> \c -> path <> (if contains (Pattern "?") path then "&" else "?") <> "cur=" <> c

-- | Story #213: this page's bridge key ("" when nothing is kept), known once `open` is back.
bridge :: Effect String
bridge = bridgeImpl

-- | Story #213: a `shell` event's detail as {prefix, keys} of the profiles it lists (null: not a shell event).
pruneKeys :: Json -> Effect Json
pruneKeys = pruneKeysImpl

-- | To-do #2291: the chat's place is kept a moment after the log stops moving (Utils/Kept.js), once hooked.
watchPlace :: Effect Unit
watchPlace = watchPlaceImpl

-- | The place kept for this bridge ("": none, or he was at the end), known once `open` is back.
place :: Effect String
place = placeImpl

-- | To-do #2726: the place put back is no longer held (the log goes to unread messages instead).
foreign import releasePlace :: Effect Unit

-- | To-do #4293: where the chat is now, as restorePlace takes it ("": nothing on screen).
foreign import hereNow :: Effect String

-- | The kept place put back in the drawn log; false when its note is not there.
restorePlace :: String -> Effect Boolean
restorePlace = restorePlaceImpl
