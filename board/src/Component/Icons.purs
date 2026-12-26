-- | The Work tab's drawn signs, shared by its lists: a row's kind and the fold chevron (the style guide: inline stroke
-- | icons on the web, never a glyph or emoji).
module Component.Icons (kindIcon, foldChev) where

import Prelude

import CSS.Class (cls)
import Component.AgentsHelpers (iconLabel, iconShape)
import Halogen.HTML as HH
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

-- | A row's kind as an icon, named for a screen reader and on hover.
kindIcon :: forall w i. String -> String -> HH.HTML w i
kindIcon tone kind =
  let
    sh = iconShape kind
  in
    HH.span [ cls [ "icon", "tone-" <> tone ], HP.title (iconLabel kind), HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") (iconLabel kind) ]
      [ SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 16.0, SA.height 16.0, SA.classes [ HH.ClassName "kind-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
          [ SE.path [ HP.attr (HH.AttrName "d") sh.d, SA.fill (if sh.filled then SA.Named "currentColor" else SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5, HP.attr (HH.AttrName "stroke-linejoin") "round", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]
      ]

-- | A stroke chevron: right when folded, down when open.
foldChev :: forall w i. Boolean -> HH.HTML w i
foldChev shut =
  SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, SA.classes [ HH.ClassName "bg-jobs-chev" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
    [ SE.path [ HP.attr (HH.AttrName "d") (if shut then "M6 3.5 L10.5 8 L6 12.5" else "M3.5 6 L8 10.5 L12.5 6"), SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.8, HP.attr (HH.AttrName "stroke-linejoin") "round", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]
