-- | #527: the message box's rules (MessageText.js): plain Markdown to lines and pieces and back, and what Return,
-- | Backspace, a cut and "Make it a code block" do to it. Pure; Utils.MessageBox is the element that uses them, and
-- | `sent` the same rules for a message that was sent (Component.OwnWords).
module Utils.MessageText (Rules, rules, pieces, sent, typed, Node(..), Row(..), ListLine) where

import Prelude

import Data.Foldable (foldMap)
import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)

-- | The rules as one record of functions, for the element.
foreign import data Rules :: Type
foreign import rules :: Rules

-- | A text's looks by name, in order, each with the words it covers (the tests hold them against Utils.Markdown).
foreign import pieces :: String -> Array { look :: String, text :: String }

-- | Words, or a look ("strong", "em", "code") with the mark that stands at each end of it.
data Node = Text String | Look String String (Array Node)

derive instance Eq Node
derive instance Generic Node _
instance Show Node where
  show x = genericShow x

-- | One line of a list: its mark as typed ("- ", "  2) "), how deep a bullet is, and its line end.
type ListLine = { bullet :: Boolean, nest :: Int, mark :: String, words :: Array Node, end :: String }

data Row
  = Words (Array Node)
  | Lines (Array ListLine)
  | Block { info :: String, open :: String, body :: String, close :: String, end :: String }

derive instance Eq Row
derive instance Generic Row _
instance Show Row where
  show = genericShow

type Make =
  { text :: String -> Node
  , look :: String -> String -> Array Node -> Node
  , words :: Array Node -> Row
  , list :: Array ListLine -> Row
  , block :: { info :: String, open :: String, body :: String, close :: String, end :: String } -> Row
  }

foreign import sentImpl :: Make -> String -> Array Row

-- | A sent message as its bubble draws it.
sent :: String -> Array Row
sent = sentImpl { text: Text, look: Look, words: Words, list: Lines, block: Block }

-- | The text those rows came from, every character of it.
typed :: Array Row -> String
typed = foldMap row
  where
  row = case _ of
    Words xs -> foldMap node xs
    Lines ls -> foldMap (\l -> l.mark <> foldMap node l.words <> l.end) ls
    Block b -> b.open <> "\n" <> b.body <> "\n" <> b.close <> b.end
  node = case _ of
    Text t -> t
    Look _ m xs -> m <> foldMap node xs <> m
