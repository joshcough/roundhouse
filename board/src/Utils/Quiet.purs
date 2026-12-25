-- | Story #512: a line that never lies over a button: one that floats, and one at the foot of the page.
module Utils.Quiet (placeQuiet, dockLine, quietSpot, Rect) where

import Prelude

import Effect (Effect)

-- | The element with this id (position: fixed) put where no button, link or field lies, as low on the screen as it can
-- | be, and moved off one that scrolls or is drawn under it, for as long as it is on the page. The page never moves.
foreign import placeQuiet :: String -> Effect Unit

-- | The element with this id at the foot of the page: the page and every sheet end where it begins (`--foot`, its
-- | height, for as long as it is there).
foreign import dockLine :: String -> Effect Unit

type Rect = { x :: Number, y :: Number, w :: Number, h :: Number }

-- | Where a line of this size goes on a screen of that size: clear of every box, the lowest such place and nearest the
-- | middle; when there is none, the place that covers least. free: whether it is clear.
foreign import quietSpot :: { boxes :: Array Rect, size :: { w :: Number, h :: Number }, screen :: { w :: Number, h :: Number } } -> { x :: Number, y :: Number, free :: Boolean }
