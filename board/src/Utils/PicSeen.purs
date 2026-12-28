-- | To-do #3784: which places of pictures that did not load came into view (PicSeen.js).
module Utils.PicSeen (watch) where

import Prelude (Unit)

import Effect (Effect)

-- | Told the pictures' keys (ImagesHelpers.smallKey for a tile's), for as long as the page lives.
foreign import watch :: (Array String -> Effect Unit) -> Effect Unit
