-- | To-do #3114: a dictation app that presses Command-V again when the page was slow to show its words pastes once, in
-- | every text box of the board (PasteGuard.js has the rule).
module Utils.PasteGuard
  ( install
  ) where

import Prelude

import Effect (Effect)

-- | Once, before the board draws: it hears a paste before any box does.
foreign import install :: Effect Unit
