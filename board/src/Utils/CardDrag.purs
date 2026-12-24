-- | To-do #2523: a card dragged in a list: it lifts and follows the pointer, the others slide apart to open a gap where
-- | it will land, and on the drop it settles there (CardDrag.js). One drag at a time.
module Utils.CardDrag
  ( Rules
  , lift
  , moveTo
  , settle
  , done
  , goBack
  , held
  ) where

import Prelude

import Component.PlanHelpers (Slot)
import Effect (Effect)

-- | dropAt: the spot a card held at this top would land in (an index among the others); layout: how far each card slides
-- | to open that spot, and how far the held card is from it.
type Rules =
  { dropAt :: Array Slot -> Int -> Number -> Int
  , layout :: Array Slot -> Int -> Int -> { shifts :: Array Number, land :: Number }
  }

-- | The rows' selector, which one, and the client y it was pressed at. False: the page has no such row.
foreign import lift :: Rules -> String -> Int -> Number -> Effect Boolean
foreign import moveTo :: Number -> Effect Unit

-- | Let go: the card settles into the gap (ms) and waits there. over: the spot, -1 when nothing was held.
foreign import settle :: Effect { over :: Int, ms :: Number }

-- | The list has been drawn in its new order: the marks go, with nothing moving on screen.
foreign import done :: Effect Unit

-- | Not moved: every card slides back.
foreign import goBack :: Effect Unit
foreign import held :: Effect Boolean
