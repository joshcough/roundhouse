-- | To-do #2523: a card dragged in a list: it lifts and follows the pointer, the others slide apart to open a gap where
-- | it will land, and on the drop it settles there (CardDrag.js). One drag at a time.
module Utils.CardDrag
  ( Rules
  , lift
  , watch
  , pressing
  , keepPage
  , settle
  , done
  , goBack
  , held
  ) where

import Prelude

import Component.PlanHelpers (Slot)
import Data.Maybe (Maybe)
import Effect (Effect)
import Web.Event.Event (Event)

-- | dropAt: the spot a card held at this top would land in (an index among the others); layout: how far each card slides
-- | to open that spot, and how far the held card is from it.
type Rules =
  { dropAt :: Array Slot -> Int -> Number -> Int
  , layout :: Array Slot -> Int -> Int -> { shifts :: Array Number, land :: Number }
  }

-- | The rows' selector, which one, and the client y it was pressed at. False: the page has no such row.
foreign import lift :: Rules -> String -> Int -> Number -> Effect Boolean

-- | To-do #2494: the presses that lift a card, from listeners on the document (installed once, Init): a mouse pulling
-- | anywhere on it, a finger resting on it, the grip at once. Lifted (its list, its ref, the client y it was pressed at),
-- | let go, taken away; and a card that cannot move was pulled (its data-stay). The moves between never reach the board.
foreign import watch :: (String -> String -> Number -> Effect Unit) -> Effect Unit -> Effect Unit -> (String -> Effect Unit) -> Effect Unit

-- | Is the pointer that lifted a card still down?
foreign import pressing :: Effect Boolean

-- | For a card's touchmove (HE.handler'): the page stays still while the finger holds the card. No action comes of it.
foreign import keepPage :: forall a. Maybe a -> Event -> Maybe a

-- | Let go: the card settles into the gap (ms) and waits there. over: the spot, -1 when nothing was held; past: he pulled
-- | it well above (-1) or below (1) its list, else 0.
foreign import settle :: Effect { over :: Int, ms :: Number, past :: Int }

-- | The list has been drawn in its new order: the marks go, with nothing moving on screen.
foreign import done :: Effect Unit

-- | Not moved: every card slides back.
foreign import goBack :: Effect Unit
foreign import held :: Effect Boolean
