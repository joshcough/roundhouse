-- | Settings' Text size (to-do #760, msg #899: "the text is too small for me"): five steps, kept per device
-- | (localStorage `board.textSize`; in the app also the app's own Text size, Bridge.Types.Shell) and applied by setting
-- | --ts on <html>. The served board.css multiplies every px text size by it (board/tools/text-scale.mjs), so every
-- | panel grows; boxes sized in px (lane widths, tap targets) stay as they are.
module Utils.TextSize
  ( TextSize(..)
  , all
  , key
  , fromKey
  , label
  , scale
  , nativeStep
  , fromNativeStep
  , prefKey
  , apply
  , restore
  , save
  ) where

import Prelude

import Data.Array (find)
import Data.Maybe (Maybe)
import Data.Traversable (traverse_)
import Effect (Effect)
import Utils.Prefs as Prefs

data TextSize = Small | Default | Large | ExtraLarge | Huge

derive instance Eq TextSize

instance Show TextSize where
  show = key

-- | Smallest first; Default is the board as it always was.
all :: Array TextSize
all = [ Small, Default, Large, ExtraLarge, Huge ]

-- | What is saved, and the buttons' test ids.
key :: TextSize -> String
key = case _ of
  Small -> "small"
  Default -> "default"
  Large -> "large"
  ExtraLarge -> "extraLarge"
  Huge -> "huge"

fromKey :: String -> Maybe TextSize
fromKey k = find (\t -> key t == k) all

-- | The app's words for the same steps (BridgeChat TextSize.words).
label :: TextSize -> String
label = case _ of
  Small -> "Small"
  Default -> "Default"
  Large -> "Large"
  ExtraLarge -> "Extra large"
  Huge -> "Huge"

-- | What every text size is multiplied by: 14 px body text becomes 12.6, 14, 16.1, 18.2 and 21 px.
scale :: TextSize -> Number
scale = case _ of
  Small -> 0.9
  Default -> 1.0
  Large -> 1.15
  ExtraLarge -> 1.3
  Huge -> 1.5

-- | The app keeps the same five steps as numbers (BridgeChat TextSize's raw values).
nativeStep :: TextSize -> Int
nativeStep = case _ of
  Small -> -1
  Default -> 0
  Large -> 2
  ExtraLarge -> 4
  Huge -> 6

fromNativeStep :: Int -> Maybe TextSize
fromNativeStep n = find (\t -> nativeStep t == n) all

-- | Utils.Prefs' key (localStorage `board.textSize`).
prefKey :: String
prefKey = "textSize"

foreign import setRootImpl :: String -> String -> Effect Unit

-- | On the page now: --ts on <html> (through the CSSOM, which the CSP allows) and data-text-size beside it.
apply :: TextSize -> Effect Unit
apply t = setRootImpl (key t) (show (scale t))

-- | At start, before anything is drawn: the saved size, if there is one.
restore :: Effect (Maybe TextSize)
restore = do
  t <- (_ >>= fromKey) <$> Prefs.get prefKey
  traverse_ apply t
  pure t

save :: TextSize -> Effect Unit
save t = Prefs.set prefKey (key t)
