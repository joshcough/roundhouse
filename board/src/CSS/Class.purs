-- | Class names (his typed-class habit, over the hand-written board.css on the shared style tokens).
module CSS.Class
  ( cls
  , clsIf
  ) where

import Prelude

import Data.Array (filter)
import Data.String (joinWith)
import Halogen.HTML (ClassName(..))
import Halogen.HTML.Properties as HP

cls :: forall r i. Array String -> HP.IProp (class :: String | r) i
cls xs = HP.class_ (ClassName (joinWith " " (filter (_ /= "") xs)))

clsIf :: Boolean -> String -> String
clsIf b c = if b then c else ""
