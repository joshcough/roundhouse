-- | Small shared pieces of the panels' drawing.
module Component.View
  ( testId
  , button
  , empty
  , domId
  , picture
  , brand
  ) where

import Prelude

import Bridge.Types.Image (Image)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ImagesHelpers (imageLoading, picBox)
import Data.Array (elem)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), Replacement(..), replaceAll)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

testId :: forall r i. String -> HP.IProp r i
testId = HP.attr (HH.AttrName "data-testid")

-- | The header's brand (#267): the Roundhouse icon (the 180 px apple-touch-icon, drawn at 28 px so it is crisp on a
-- | retina screen; served beside index.html by the bridge and the app's BoardShell) left of the gold title. The icon is
-- | decoration (the title says the name), so its alt is empty.
brand :: forall w i. HH.HTML w i
brand =
  HH.div [ cls [ "brand" ], testId "board.brand" ]
    [ HH.img [ cls [ "brand-icon" ], HP.src "apple-touch-icon.png", HP.alt "", HP.width 28, HP.height 28, testId "board.brand.icon" ]
    , HH.span [ cls [ "gold" ] ] [ HH.text "Roundhouse" ]
    ]

button :: forall w. Array String -> String -> Action -> String -> HH.HTML w Action
button classes id act label = HH.button [ cls classes, HP.type_ HP.ButtonButton, testId id, HE.onClick \_ -> act ] [ HH.text label ]

empty :: forall w i. String -> String -> HH.HTML w i
empty id text = HH.p [ cls [ "empty" ], testId id ] [ HH.text text ]

-- | The element id of a row ("todo:3" -> "row-todo-3"), for jumps and the cursor.
domId :: String -> String
domId s = "row-" <> replaceAll (Pattern ":") (Replacement "-") (replaceAll (Pattern "!") (Replacement "_") s)

-- | A picture from the bridge, drawn from the object URL the board fetched with its key (an <img src> pointing at the
-- | bridge could not send it). A click makes it full width and back. Until it arrives: a placeholder, the picture's own
-- | size when it is known (to-do #2271: the note does not grow under his eyes when the bytes land).
picture :: forall w. Map String String -> Array String -> String -> Image -> HH.HTML w Action
picture urls zoomed label im = case M.lookup im.id urls of
  Just u | u == imageLoading -> waiting "pic-loading" "loading picture…"
  Just "" -> waiting "pic-missing" "picture not available"
  Just url ->
    HH.button [ cls [ "pic", clsIf (elem im.id zoomed) "zoomed" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleImage im.id, testId ("ai.image." <> im.id), HP.title "Click to enlarge or shrink" ]
      [ HH.img ([ HP.src url, HP.alt label ] <> maybe [] (\b -> [ HP.width b.w, HP.height b.h ]) box) ]
  Nothing -> waiting "pic-loading" "loading picture…"
  where
  box = picBox im.w im.h
  waiting c words = case box of
    Just b -> HH.span [ cls [ "pic", c, "sized" ], testId ("ai.image." <> im.id) ] [ HH.canvas [ HP.width b.w, HP.height b.h ], HH.span [ cls [ "pic-word" ] ] [ HH.text words ] ]
    Nothing -> HH.span [ cls [ "pic", c ], testId ("ai.image." <> im.id) ] [ HH.text words ]
