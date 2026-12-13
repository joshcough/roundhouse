-- | A JSON object or array inside a message (a peer's raw reply, a status dump) is data, not words: the board draws it
-- | folded, labelled "data" with its first keys, and a reply quote never shows it raw. The text around it stays text.
-- | Prose with braces ("use {x}", "see [1]") is not JSON and is left alone.
module Utils.DataFold
  ( Seg(..)
  , segments
  , hasData
  , quoteText
  ) where

import Prelude

import Data.Argonaut.Core (Json, stringifyWithIndent, toArray, toObject)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (length, null, take)
import Data.Array as A
import Data.Either (hush)
import Data.Maybe (Maybe(..), isJust)
import Data.String (Pattern(..), contains, joinWith, trim)
import Data.String.CodeUnits (charAt, slice, toCharArray)
import Data.String.CodeUnits as CU
import Foreign.Object as O

data Seg
  = Words String
  | Data { summary :: String, pretty :: String }

derive instance Eq Seg
instance Show Seg where
  show = case _ of
    Words s -> "Words " <> show s
    Data d -> "Data " <> show d.summary

-- | Longest text we scan: a bigger body is shown as it is.
scanMax :: Int
scanMax = 100000

hasData :: String -> Boolean
hasData s = A.any isData (segments s)

isData :: Seg -> Boolean
isData = case _ of
  Data _ -> true
  _ -> false

-- | The text cut into words and data, in order. Text with a ``` fence is only folded when the whole body is data.
segments :: String -> Array Seg
segments s
  | CU.length s > scanMax = [ Words s ]
  | otherwise = case whole of
      Just d -> [ d ]
      Nothing | contains (Pattern "```") s -> [ Words s ]
      Nothing -> scan (toCharArray s) 0 0 []
  where
  whole = dataOf (trim s)
  n = CU.length s
  -- `from`: start of the pending words; `i`: where to look next
  scan cs from i acc
    | i >= n = finish from acc
    | otherwise = case A.index cs i of
        Just c | c == '{' || c == '[' -> case closeAt cs i of
          Just j -> case dataOf (slice i (j + 1) s) of
            Just d -> scan cs (j + 1) (j + 1) (acc <> pending from i <> [ d ])
            Nothing -> scan cs from (i + 1) acc
          Nothing -> scan cs from (i + 1) acc
        _ -> scan cs from (i + 1) acc
  pending from to = let w = slice from to s in if trim w == "" then [] else [ Words w ]
  finish from acc = case acc <> pending from n of
    [] -> [ Words s ]
    r -> r

-- | The index of the bracket closing the one at `i` (strings and escapes respected), if it closes at all.
closeAt :: Array Char -> Int -> Maybe Int
closeAt cs i0 = go (i0 + 1) 1 false false
  where
  go i depth inStr esc = case A.index cs i of
    Nothing -> Nothing
    Just c
      | inStr -> if esc then go (i + 1) depth true false else if c == '\\' then go (i + 1) depth true true else go (i + 1) depth (c /= '"') false
      | c == '"' -> go (i + 1) depth true false
      | c == '{' || c == '[' -> go (i + 1) (depth + 1) false false
      | c == '}' || c == ']' -> if depth == 1 then Just i else go (i + 1) (depth - 1) false false
      | otherwise -> go (i + 1) depth false false

-- | `t` as data when it parses as a non-empty object, or an array holding an object or at least three items.
dataOf :: String -> Maybe Seg
dataOf t = case charAt 0 t of
  Just c | c == '{' || c == '[' -> hush (jsonParser t) >>= fold
  _ -> Nothing
  where
  fold j = case toObject j, toArray j of
    Just o, _ | not (O.isEmpty o) -> Just (Data { summary: "data: " <> keys (O.keys o), pretty: stringifyWithIndent 2 j })
    _, Just a | worth a -> Just (Data { summary: "data: " <> arraySummary a, pretty: stringifyWithIndent 2 j })
    _, _ -> Nothing
  worth a = length a >= 3 || A.any (\x -> isJust (toObject x)) a

keys :: Array String -> String
keys ks = joinWith ", " (take 3 ks) <> (if length ks > 3 then "…" else "")

arraySummary :: Array Json -> String
arraySummary a =
  let
    first = A.head a >>= toObject
    count = show (length a) <> (if length a == 1 then " item" else " items")
  in
    case first of
      Just o | not (null (O.keys o)) -> count <> ": " <> keys (O.keys o)
      _ -> count

-- | What a reply quote shows for a source that starts with { or [: "(data)" for the data and the plain words around it,
-- | never the raw JSON. Any other source is as it was.
quoteText :: String -> String
quoteText s = quoteOf s (trim s)

quoteOf :: String -> String -> String
quoteOf s t
  | startsData t && hasData s = trim (joinWith " " (map segLabel (segments s)))
  | startsData t && jsonish t = case lastClose t of
      Just j -> trim ("(data) " <> CU.drop (j + 1) t)
      Nothing -> "(data)"
  | otherwise = s

startsData :: String -> Boolean
startsData x = case charAt 0 x of
  Just c -> c == '{' || c == '['
  Nothing -> false

-- a quote cut short mid-JSON still reads as data: the first thing inside is a key, a string or another bracket
jsonish :: String -> Boolean
jsonish x = case charAt 0 (trim (CU.drop 1 x)) of
  Just c -> c == '"' || c == '{' || c == '['
  Nothing -> false

lastClose :: String -> Maybe Int
lastClose t = A.last (A.filter (\i -> charAt i t == Just '}' || charAt i t == Just ']') (A.range 0 (CU.length t - 1)))

segLabel :: Seg -> String
segLabel = case _ of
  Words w -> trim w
  Data _ -> "(data)"
