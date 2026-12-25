-- | Story #512, phase 4: a picture of this page by the browser's own screen capture, and which rows are on screen (Capture.js).
module Utils.Capture
  ( Grab
  , canShare
  , grab
  , onScreen
  ) where

import Effect (Effect)
import Effect.Aff (Aff)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Web.File.File (File)

-- | got: "page" (this very page), "other" (another window or tab he picked, or a browser that cannot say which), "no" (he
-- | said no) or "failed"; files: the picture of the first two; moved: the browser's sharing bar changed the page's height.
type Grab = { got :: String, files :: Array File, moved :: Boolean }

-- | Can this browser capture this page: not on a phone, and only on this Mac's own address or over https.
foreign import canShare :: Effect Boolean

foreign import grabImpl :: EffectFnAff Grab

-- | Asks him (the browser's own question), takes one frame as big as the screen and stops. Never fails.
grab :: Aff Grab
grab = fromEffectFnAff grabImpl

-- | Which of these elements (by id) can be seen now.
foreign import onScreen :: Array String -> Effect (Array String)
