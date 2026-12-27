-- | Story #592: what of the Pictures grid is on screen, and its place (PicGrid.js).
module Utils.PicGrid (look, restore, top, show, chatAt, land) where

import Prelude (Unit)

import Effect (Effect)

-- | The pictures on screen, then the ones next to come (their uids); end: the list's end is near.
foreign import look :: Effect { ids :: Array String, end :: Boolean }
foreign import restore :: Effect Unit
foreign import top :: Effect Unit
-- | The element id of the message in the middle of the chat, or "" (its log is not on screen).
foreign import chatAt :: Effect String
-- | A message the chat was opened at: in the middle of the log (its top, when it is taller), marked for a while.
foreign import land :: String -> Effect Unit
foreign import show :: String -> Effect Unit
