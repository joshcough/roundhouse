-- | To-do #2299: the picture viewer's gestures, focus and Save (PicViewer.js).
module Utils.PicViewer
  ( install
  , opened
  , closed
  , save
  , saveNote
  ) where

import Prelude

import Data.Maybe (Maybe(..))
import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)

foreign import install :: Effect Unit
foreign import opened :: Effect Unit
foreign import closed :: Effect Unit
foreign import saveImpl :: String -> String -> EffectFnAff String

-- | The picture behind `url` (an object URL the board made) handed over under its own name (`id`): "shared",
-- | "downloaded", "cancelled" or "failed".
save :: String -> String -> Aff String
save url id = fromEffectFnAff (saveImpl url id)

-- | What the viewer says after a Save: nothing when the share sheet said it all (shared, or he closed it).
saveNote :: String -> Maybe String
saveNote = case _ of
  "downloaded" -> Just "Saved to your downloads."
  "shared" -> Nothing
  "cancelled" -> Nothing
  _ -> Just "Not saved: this device could not share or download the picture."
