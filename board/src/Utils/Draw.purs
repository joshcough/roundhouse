-- | Story #512: the page's picture of itself (Draw.js): what is on screen, drawn again from the styles the browser
-- | computed, with nobody asked and nothing sent.
module Utils.Draw
  ( Drawn
  , cameraHidden
  , draw
  ) where

import Prelude (Unit)

import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Web.File.File (File)

-- | ok: there is a picture; missing: how many things in it could not be drawn (empty boxes); blanked: how many secrets
-- | (a token's box, anything marked data-secret) are covered.
type Drawn = { ok :: Boolean, files :: Array File, missing :: Int, blanked :: Int }

foreign import drawImpl :: EffectFnAff Drawn

-- | The page draws itself as it is now: nobody is asked. Never fails.
draw :: Aff Drawn
draw = fromEffectFnAff drawImpl

-- | Hides the camera buttons while a picture is taken (true), and shows them again.
foreign import cameraHidden :: Boolean -> Effect Unit
