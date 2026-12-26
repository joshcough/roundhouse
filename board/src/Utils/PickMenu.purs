-- | To-do #3383: the board's own drop-down (PickMenu.js, a custom element `pick-menu`; Component.Menu draws it), and what
-- | it decides, as plain functions.
module Utils.PickMenu
  ( Rect
  , Row
  , Spot
  , install
  , matching
  , place
  , searchOver
  , typeTo
  ) where

import Prelude

import Effect (Effect)

-- | Once, before the board draws.
foreign import install :: Effect Unit

-- | A list with more rows than this can be searched.
foreign import searchOver :: Int

type Rect = { left :: Number, right :: Number, top :: Number, bottom :: Number }

-- | side: "below" or "over" its button.
type Spot = { x :: Number, y :: Number, w :: Number, h :: Number, side :: String }

-- | room: what of the page a menu may use; was: the side it opened on, "" when it opens.
foreign import place :: { button :: Rect, menu :: { w :: Number, h :: Number }, room :: Rect, was :: String } -> Spot

-- | v: the value; t: the words; n: the whole name, where the words are a short one; g: its group's heading. "" for none.
type Row = { v :: String, t :: String, n :: String, g :: String }

-- | The rows a search leaves.
foreign import matching :: Array Row -> String -> Array Row

-- | A letter typed in a list without a search: the row it goes to (-1: none), and what the next letter needs to know.
foreign import typeTo :: { names :: Array String, lit :: Int, typed :: String, at :: Number, letter :: String, now :: Number } -> { typed :: String, at :: Number, row :: Int }
