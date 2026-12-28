-- | Small shared pieces of the panels' drawing.
module Component.View
  ( testId
  , secret
  , button
  , empty
  , domId
  , pictures
  , picHold
  , picSay
  , brand
  ) where

import Prelude

import Bridge.Types.Image (Image)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.ImagesHelpers (Held(..), heldAt, heldWords, picBox)
import Data.Array (mapWithIndex, null)
import Data.Map (Map)
import Data.Maybe (Maybe(..), maybe)
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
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
-- | arrives, or when it cannot: picHold, the picture's own size when it is known (to-do #2271: the note does not grow
-- | under his eyes when the bytes land).
picture :: forall w. Map String String -> Action -> String -> Image -> HH.HTML w Action
picture urls open label im = case heldAt im.id urls of
  Here url ->
    HH.button [ cls [ "pic" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> open, testId ("ai.image." <> im.id), HP.title "Open full screen", HP.attr (HH.AttrName "aria-label") (label <> ": open full screen") ]
      [ HH.img ([ HP.src url, HP.alt label, HE.onError \_ -> PicBroken im.id url ] <> maybe [] (\b -> [ HP.width b.w, HP.height b.h ]) box) ]
  look -> picHold ("ai.image." <> im.id) im.id label box look
  where
  box = picBox im.w im.h

-- | To-do #3784: the place of a picture that is not here (chat, to-dos, agents, full screen): on its way, "Tap to load
-- | it again" (all of it is the button), or gone. `key`: which picture (ImagesHelpers.smallKey for a small one), also for
-- | Utils/PicSeen.js. A box too small for the words shows only their sign; a screen reader still has them.
picHold :: forall w. String -> String -> String -> Maybe { w :: Int, h :: Int } -> Held -> HH.HTML w Action
picHold id key label box look = case look of
  Stopped -> HH.button ([ HP.type_ HP.ButtonButton, HE.onClick \_ -> PicAgain key, HP.title words, HP.attr (HH.AttrName "aria-label") (label <> ": " <> words) ] <> props) inside
  _ -> HH.span ([ HP.title words ] <> props) inside
  where
  words = heldWords look
  tiny = maybe false (\b -> b.w < 72 || b.h < 72) box
  props :: forall r. Array (HP.IProp (class :: String | r) Action)
  props = [ cls ([ "pic", "pic-hold", if look == Stopped then "pic-again" else if look == Gone then "pic-gone" else "pic-loading" ] <> (if tiny then [ "tiny" ] else []) <> maybe [] (const [ "sized" ]) box), testId id, HP.attr (HH.AttrName "data-pic-hold") key ]
  inside = maybe [] (\b -> [ HH.canvas [ HP.width b.w, HP.height b.h ] ]) box <> [ picSay look ]

-- | The words of such a place under its sign (the Pictures tab's tiles have them too). Only a button's sign is drawn beside
-- | the words; board.css shows the others' (three dots, a struck-out picture) in a box too small for words.
picSay :: forall w i. Held -> HH.HTML w i
picSay look = HH.span [ cls [ "pic-say" ] ] [ sign, HH.span [ cls [ "pic-word" ] ] [ HH.text (heldWords look) ] ]
  where
  sign =
    SE.svg [ SA.viewBox 0.0 0.0 24.0 24.0, SA.width 22.0, SA.height 22.0, HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
      [ SE.path [ HP.attr (HH.AttrName "d") line, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth (if look == Trying then 3.0 else 2.0), HP.attr (HH.AttrName "stroke-linecap") "round", HP.attr (HH.AttrName "stroke-linejoin") "round" ] ]
  line = case look of
    Stopped -> "M19.5 12 A7.5 7.5 0 1 1 17 6.4 M17.4 2.6 V6.8 H13.2"
    Gone -> "M4 5.5 H20 V18.5 H4 Z M3 21.5 L21 2.5"
    _ -> "M5 12 h0.01 M12 12 h0.01 M19 12 h0.01"
