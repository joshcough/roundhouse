-- | References in text (2026-12-11: "It's referencing number 58, and I don't even see 58 … make it a link"): `#58`
-- | names to-do 58, `!69` names merge request !69. Pure: the text is cut into pieces; Component.Refs draws them and
-- | decides, from the board's own rows, which are links.
-- |
-- | A reference is `#` or `!` and 1 to 6 digits, standing alone: the character before it is not a letter, digit, `_`,
-- | `&`, `/`, `#` or `!` ("a#1", "&#58;", "x/#58" are not), and the one after it is not a letter, digit or `_` ("#58a" is
-- | not). Message ids: a `#n` right after "msg", "message" or "note" ("msg #78") is a message, never a to-do (`Msg`), and
-- | is shown as plain text.
module Utils.Refs
  ( Piece(..)
  , pieces
  , isRef
  ) where

import Prelude

import Data.Array (snoc)
import Data.Generic.Rep (class Generic)
import Data.Int as Int
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Show.Generic (genericShow)
import Data.String (toLower, trim)
import Data.String.CodeUnits (charAt, length, slice, takeRight)

data Piece
  = Txt String
  | Todo Int String -- the number and the text as written ("#58")
  | Mr Int String
  | Msg Int String

derive instance Eq Piece
derive instance Generic Piece _
instance Show Piece where
  show = genericShow

isRef :: Piece -> Boolean
isRef = case _ of
  Txt _ -> false
  _ -> true

pieces :: String -> Array Piece
pieces s = go 0 0 []
  where
  n = length s
  txt a b acc = if b > a then snoc acc (Txt (slice a b s)) else acc
  go start i acc
    | i >= n = txt start n acc
    | otherwise = case charAt i s of
        Just c | (c == '#' || c == '!') && boundaryBefore i -> case digitsFrom (i + 1) of
          Just e | e - (i + 1) <= 6 && boundaryAfter e ->
            let
              raw = slice i e s
              num = fromMaybe 0 (Int.fromString (slice (i + 1) e s))
              piece = if c == '!' then Mr num raw else if message i then Msg num raw else Todo num raw
            in
              go e e (snoc (txt start i acc) piece)
          _ -> go start (i + 1) acc
        _ -> go start (i + 1) acc
  wordy c = c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == '_'
  boundaryBefore i = i == 0 || case charAt (i - 1) s of
    Just c -> not (wordy c || c == '&' || c == '/' || c == '#' || c == '!')
    Nothing -> true
  boundaryAfter e = case charAt e s of
    Just c -> not (wordy c)
    Nothing -> true
  digitsFrom j =
    let
      end k = case charAt k s of
        Just c | c >= '0' && c <= '9' -> end (k + 1)
        _ -> k
      e = end j
    in
      if e > j then Just e else Nothing
  -- "msg #78", "message #78", "note #78" (the word just before, case ignored)
  message i =
    let
      before = toLower (trim (slice (max 0 (i - 12)) i s))
    in
      takeRight 3 before == "msg" || takeRight 7 before == "message" || takeRight 4 before == "note"
