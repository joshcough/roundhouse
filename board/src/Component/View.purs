-- | Small shared pieces of the panels' drawing.
module Component.View
  ( testId
  , secret
  , button
  , empty
  , domId
  , pictures
  , brand
  ) where

import Prelude

import Bridge.Types.Image (Image)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.ImagesHelpers (imageLoading, picBox)
import Data.Array (mapWithIndex, null)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), Replacement(..), replaceAll)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

testId :: forall r i. String -> HP.IProp r i
testId = HP.attr (HH.AttrName "data-testid")

-- | Story #512: what this shows must never be in a picture the page draws of itself (Utils/Draw.js covers it).
secret :: forall r i. HP.IProp r i
secret = HP.attr (HH.AttrName "data-secret") "true"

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

-- | The pictures of one message, to-do or agent, in one block (none: nothing). They are one set: a tap on one opens it
-- | full screen and the others are a swipe away, in this order (to-do #3253).
pictures :: forall w. String -> Map String String -> String -> Array Image -> HH.HTML w Action
pictures id urls label ims
  | null ims = HH.text ""
  | otherwise = HH.div [ cls [ "pics" ], testId id ] (mapWithIndex (\i -> picture urls (ViewImage (map (\im -> { id: im.id, label }) ims) i) label) ims)

-- | A picture from the bridge, drawn from the object URL the board fetched with its key (an <img src> pointing at the
-- | bridge could not send it). A tap opens it full screen (to-do #2299: Component.PicViewer, where Save is). Until it
-- | arrives: a placeholder, the picture's own size when it is known (to-do #2271: the note does not grow under his eyes
-- | when the bytes land).
picture :: forall w. Map String String -> Action -> String -> Image -> HH.HTML w Action
picture urls open label im = case M.lookup im.id urls of
  Just u | u == imageLoading -> waiting "pic-loading" "Loading picture…"
  Just "" -> waiting "pic-missing" "Picture not available"
  Just url ->
    HH.button [ cls [ "pic" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> open, testId ("ai.image." <> im.id), HP.title "Open full screen", HP.attr (HH.AttrName "aria-label") (label <> ": open full screen") ]
      [ HH.img ([ HP.src url, HP.alt label ] <> maybe [] (\b -> [ HP.width b.w, HP.height b.h ]) box) ]
  Nothing -> waiting "pic-loading" "Loading picture…"
  where
  box = picBox im.w im.h
  waiting c words = case box of
    Just b -> HH.span [ cls [ "pic", c, "sized" ], testId ("ai.image." <> im.id) ] [ HH.canvas [ HP.width b.w, HP.height b.h ], HH.span [ cls [ "pic-word" ] ] [ HH.text words ] ]
    Nothing -> HH.span [ cls [ "pic", c ], testId ("ai.image." <> im.id) ] [ HH.text words ]
