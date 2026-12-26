-- | To-do #2299: the picture viewer's gestures, focus and Save (PicViewer.js).
module Utils.PicViewer
  ( install
  , opened
  , moved
  , closed
  , key
  , save
  , saveNote
  ) where

import Prelude

import Data.Maybe (Maybe(..))
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)

foreign import install :: Effect Unit
-- | The viewer opened on this picture of its set, and moved on to that one (to-do #3253).
foreign import opened :: Int -> Effect Unit
foreign import moved :: Int -> Effect Unit
foreign import closed :: Effect Unit
-- | To-do #3412: a key (+ - 0, an arrow) given to the picture: true when it zoomed or moved it.
foreign import key :: String -> Effect Boolean
foreign import saveImpl :: String -> String -> EffectFnAff String

-- | The picture behind `url` (an object URL the board made) handed over under its own name (`id`): "shared",
-- | "downloaded", "cancelled" or "failed".
save :: String -> String -> Aff String
save url id = fromEffectFnAff (saveImpl url id)

-- | What the viewer says after a Save: nothing when the share sheet said it all (shared, or he closed it).
saveNote :: String -> Maybe String
saveNote = case _ of
  "downloaded" -> Just "Sent to your downloads."
  "shared" -> Nothing
  "cancelled" -> Nothing
  _ -> Just "Not saved: this device could not share or download the picture."
