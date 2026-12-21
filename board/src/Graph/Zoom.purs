-- | To-do #1907 (Josh #1838): zoom on the Jira graph. The buttons (out, the scale back to 100%, in, Fit), a pinch on a
-- | touch screen and ctrl/cmd + the wheel or a trackpad pinch on a Mac scale the drawing; it still scrolls left and
-- | right (and up and down) inside its frame. The point under the fingers or the pointer stays put.
module Graph.Zoom
  ( ZoomOp(..)
  , minZoom
  , maxZoom
  , clampZoom
  , zoomStep
  , stepZoom
  , fitZoom
  , percent
  , wheelFactor
  , pinchGap
  , keepPoint
  , scrollHome
  , panBox
  ) where

import Prelude

import Data.Int (round, toNumber)
import Effect (Effect)
import Web.Event.Event (Event)

-- | ZoomFit carries the drawing's own size (at 100%).
data ZoomOp = ZoomIn | ZoomOut | ZoomReset | ZoomFit Number Number | ZoomWheel | PinchStart | PinchMove | PinchEnd

derive instance Eq ZoomOp

minZoom :: Number
minZoom = 0.2

maxZoom :: Number
maxZoom = 2.0

-- | One press of + or −.
zoomStep :: Number
zoomStep = 1.25

-- | One press of + (true) or −: a step that would pass 100% stops at it (after Fit at 64%, + + gives 80% then 100%).
stepZoom :: Boolean -> Number -> Number
stepZoom up z =
  let
    n = if up then z * zoomStep else z / zoomStep
  in
    clampZoom (if (z < 1.0 && n > 1.0) || (z > 1.0 && n < 1.0) then 1.0 else n)

-- | In range, and to a whole percent (so 100% after in, out is 100% again).
clampZoom :: Number -> Number
clampZoom z = toNumber (round (max minZoom (min maxZoom z) * 100.0)) / 100.0

-- | The scale that shows the whole drawing in its frame, never above 100% (a small graph is not blown up).
fitZoom :: { w :: Number, h :: Number } -> { w :: Number, h :: Number } -> Number
fitZoom frame drawing
  | drawing.w <= 0.0 || drawing.h <= 0.0 = 1.0
  | otherwise = clampZoom (min 1.0 (min (frame.w / drawing.w) (frame.h / drawing.h)))

percent :: Number -> String
percent z = show (round (z * 100.0)) <> "%"

-- | A wheel event with ctrl or cmd held (a trackpad pinch on a Mac comes this way): its default (the page's own zoom)
-- | stopped, and the factor to scale by; 0.0 for a plain wheel (it scrolls as ever).
foreign import wheelFactor :: Event -> Effect Number

-- | The gap between the first two fingers of a touch event (a touchmove's default stopped), -1.0 under two fingers.
foreign import pinchGap :: Event -> Effect Number

-- | Called before the drawing changes scale (old, new): after the redraw, scroll its frame so the point under the
-- | pointer or the fingers (a button: the frame's middle) is where it was.
foreign import keepPoint :: Event -> Number -> Number -> Effect Unit

-- | After Fit: the frame scrolled back to its top left.
foreign import scrollHome :: Event -> Effect Unit

-- | The frame's size (the room the drawing has before it scrolls).
foreign import panBox :: Event -> Effect { w :: Number, h :: Number }
