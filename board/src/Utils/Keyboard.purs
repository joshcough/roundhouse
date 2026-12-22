-- | To-do #2244: on a phone, typing in the message box gives the screen to the messages and the box (Utils/Keyboard.js).
module Utils.Keyboard
  ( install
  ) where

import Prelude

import Effect (Effect)

-- | Once, before the board draws: watches the focus and the visible height (the keyboard) and sets the page's
-- | `phone-typing` class and its --vvh / --vvt sizes.
foreign import install :: Effect Unit
