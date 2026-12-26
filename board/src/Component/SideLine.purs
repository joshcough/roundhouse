-- | The Work tab's side topics (story #569, to-do #3380): under the stories and Just finished, each topic that is not a
-- | piece of work (Processes, New versions, Background jobs, Watchers) is one slim line, shut until he opens it: "Processes
-- | 6". What is wrong is said in that line, in its colour, and never opens it; when all is well the number is all it says.
module Component.SideLine
  ( Part
  , Side
  , line
  ) where

import Prelude

import CSS.Class (cls)
import Component.Action (Action)
import Component.Icons (foldChev)
import Component.View (testId)
import Data.Array (concat, mapWithIndex)
import Data.Maybe (Maybe, isNothing, maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | A few words and their colour: "red", "orange", or "" (the line's own).
type Part = { text :: String, tone :: String }

-- | `id`: its test ids; `n`: how many it lists; `hint`: what the topic is, beside it where there is room; `searching`: the
-- | panel's filter has words, so it is open and a tap does nothing.
type Side = { id :: String, name :: String, n :: Maybe Int, parts :: Array Part, hint :: String, open :: Boolean, searching :: Boolean, act :: Action }

line :: forall w. Side -> HH.HTML w Action
line s =
  HH.button
    [ cls [ "bg-jobs-toggle" ]
    , HP.type_ HP.ButtonButton
    , HE.onClick \_ -> s.act
    , HP.attr (HH.AttrName "aria-expanded") (if s.open then "true" else "false")
    , HP.disabled s.searching
    , HP.title (if s.searching then "Open while the filter has words" else if s.open then "Fold these into one line" else "Show them: " <> s.hint)
    , testId (s.id <> ".toggle")
    ]
    ( (if s.searching then [] else [ foldChev (not s.open) ])
        <>
          [ HH.span [ cls [ "bg-jobs-name" ] ] [ HH.text s.name ]
          , HH.span [ cls [ "bg-jobs-n" ], testId (s.id <> ".line") ]
              (maybe [] (\n -> [ HH.span [ testId (s.id <> ".n") ] [ HH.text (show n) ] ]) s.n <> commas (map part s.parts))
          , HH.span [ cls [ "bg-jobs-hint" ] ] [ HH.text s.hint ]
          ]
    )
  where
  part x = HH.span [ cls [ "side-part", if x.tone == "" then "" else "side-" <> x.tone ] ] [ HH.text x.text ]
  -- a comma before each, but not before the first of a line with no number
  commas xs = concat (mapWithIndex (\i x -> if i == 0 && isNothing s.n then [ x ] else [ HH.text ", ", x ]) xs)
