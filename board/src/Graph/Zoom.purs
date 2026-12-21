-- | To-do #1907 (msg #1838): zoom on the Jira graph. The buttons (out, the scale back to 100%, in, Fit), a pinch on a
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
  , pinchRatio
  , keepPoint
  , scrollHome
  , panBox
  , placeNew
  , placeAgain
  , ladder
  ) where

import Prelude

import Data.Array (filter, head, last)
import Data.Int (floor, round, toNumber)
import Data.Maybe (fromMaybe)
import Effect (Effect)
import Web.Event.Event (Event)

-- | ZoomFit carries the drawing's own size (at 100%).
data ZoomOp = ZoomIn | ZoomOut | ZoomReset | ZoomFit Number Number | ZoomWheel | PinchStart | PinchMove

derive instance Eq ZoomOp

minZoom :: Number
minZoom = 0.1

maxZoom :: Number
maxZoom = 2.0

-- | One press of + or − at most (the ladder's steps are at most this far apart).
zoomStep :: Number
zoomStep = 1.25

-- | The scales + and − step through (a step is never a 1% nudge: after Fit at 64%, + gives 75%, then 90%, then 100%).
ladder :: Array Number
ladder = [ 0.1, 0.15, 0.2, 0.25, 0.33, 0.4, 0.5, 0.6, 0.75, 0.9, 1.0, 1.25, 1.5, 1.75, 2.0 ]

-- | One press of + (true) or −: the next scale on the ladder at least 5% away.
stepZoom :: Boolean -> Number -> Number
stepZoom up z =
  if up then fromMaybe maxZoom (head (filter (\x -> x >= z * 1.05) ladder))
  else fromMaybe minZoom (last (filter (\x -> x <= z / 1.05) ladder))

-- | In range, and to a whole percent (so 100% after in, out is 100% again).
clampZoom :: Number -> Number
clampZoom z = toNumber (round (max minZoom (min maxZoom z) * 100.0)) / 100.0

-- | The scale that shows the whole drawing in its frame, never above 100% (a small graph is not blown up). A drawing
-- | far taller than its frame (epic frames stacked on a phone or in a lane, #2053) fits its width instead and scrolls
-- | down: whole, it would be a sliver.
fitZoom :: { w :: Number, h :: Number } -> { w :: Number, h :: Number } -> Number
fitZoom frame drawing
  | drawing.w <= 0.0 || drawing.h <= 0.0 = 1.0
  | otherwise =
      let
        byW = frame.w / drawing.w
        whole = min byW (frame.h / drawing.h)
        z = if whole < byW / 2.0 then byW else whole
      in
        max minZoom (toNumber (floor (min 1.0 z * 100.0)) / 100.0) -- down: it fits

percent :: Number -> String
percent z = show (round (z * 100.0)) <> "%"

-- | A wheel event with ctrl or cmd held (a trackpad pinch on a Mac comes this way): its default (the page's own zoom)
-- | stopped, and the factor to scale by; 0.0 for a plain wheel (it scrolls as ever).
foreign import wheelFactor :: Event -> Effect Number

-- | A "graphpinch" event's fingers' gap over their gap at the start (-1.0: none). The touch listeners are passive ones
-- | on the document (Zoom.js), never Halogen's: a scroll must never wait on the page (to-do #1257).
foreign import pinchRatio :: Event -> Effect Number

-- | Called before the drawing changes scale (old, new): after the redraw, scroll its frame so the point under the
-- | pointer or the fingers (a button: the frame's middle) is where it was.
foreign import keepPoint :: Event -> Number -> Number -> Effect Unit

-- | After Fit: the frame scrolled back to its top left.
foreign import scrollHome :: Event -> Effect Unit

-- | A Jira graph's frame drawn for the first time (the lane's Graph switch, Wide, a list chip, a poll): after the
-- | redraw, scrolled to the drawing's left edge, or right just enough that the first box of its top row is in view
-- | (to-do #1940: the layered drawing may start its left column lower down). A frame is placed once; a later redraw leaves where he scrolled alone.
foreign import placeNew :: Effect Unit

-- | Story #428: the Jira graph placed again (its frames changed: an epic chip).
foreign import placeAgain :: Effect Unit

-- | The frame's size (the room the drawing has before it scrolls).
foreign import panBox :: Event -> Effect { w :: Number, h :: Number }
