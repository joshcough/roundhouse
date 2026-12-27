-- | To-do #3383: the board's one drop-down, in place of the browser's <select>: the native apps' look, and part of the page, so
-- | a picture can be taken while it is open. How it behaves is Utils/PickMenu.js's.
module Component.Menu
  ( Pick
  , grouped
  , pick
  , row
  , saying
  , whole
  ) where

import Prelude

import CSS.Class (cls)
import Component.View (testId)
import Data.Argonaut.Core (stringify)
import Data.Argonaut.Encode (encodeJson)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.PickMenu (Row)

-- | label: what it chooses, for a screen reader ("Project"); face: the button's words while value is none of the rows';
-- | acts: a list of things to do, where nothing stays chosen; look: its own classes; id: the button's, "" for none.
type Pick = { label :: String, value :: String, face :: String, acts :: Boolean, off :: Boolean, look :: Array String, id :: String, testId :: String }

-- | A menu that only says what it chooses and what is chosen: the rest is set on it.
saying :: String -> String -> String -> Pick
saying label value tid = { label, value, face: "", acts: false, off: false, look: [], id: "", testId: tid }

row :: String -> String -> Row
row v t = { v, t, n: "", g: "" }

-- | A row whose words are short for a longer name.
whole :: String -> Row -> Row
whole n r = r { n = n }

-- | Rows under a heading.
grouped :: String -> Array Row -> Array Row
grouped g = map (_ { g = g })

pick :: forall w i. Pick -> (String -> i) -> Array Row -> HH.HTML w i
pick p act rows =
  HH.element (HH.ElemName "pick-menu")
    ( [ cls ([ "pick" ] <> p.look)
      , at "items" (stringify (encodeJson rows))
      , at "value" p.value
      , at "label" p.label
      , testId p.testId
      , HE.onValueChange act
      ]
        <> (if p.face == "" then [] else [ at "face" p.face ])
        <> (if p.id == "" then [] else [ at "button-id" p.id ])
        <> (if p.acts then [ at "acts" "true" ] else [])
        <> (if p.off then [ at "off" "true" ] else [])
    )
    []
  where
  at k = HP.attr (HH.AttrName k)
