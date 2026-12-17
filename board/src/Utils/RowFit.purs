-- | To-do #1272: a closed to-do row's meta on one line, what does not fit counted in "+N" (Utils/RowFit.js).
module Utils.RowFit
  ( install
  ) where

import Prelude

import Effect (Effect)

-- | Once, before the board draws: refits the rows after every draw, a lane's resize and a Text size change.
foreign import install :: Effect Unit
