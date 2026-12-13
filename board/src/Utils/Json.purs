-- | Tolerant JSON reading: a field that is missing or has an odd type is Nothing (or the default), never a failed row.
-- | A row that cannot be read at all is skipped and counted, so a panel never goes blank over one odd row.
module Utils.Json
  ( Obj
  , obj
  , str
  , strOr
  , num
  , int
  , intOr
  , bool
  , boolOr
  , arr
  , field
  , strs
  , ints
  , Many
  , many
  , parse
  ) where

import Prelude

import Data.Argonaut.Core (Json, toArray, toBoolean, toNumber, toObject, toString)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (length, mapMaybe)
import Data.Either (hush)
import Data.Int (fromNumber)
import Data.Maybe (Maybe, fromMaybe)
import Foreign.Object (Object, lookup)

type Obj = Object Json

obj :: Json -> Maybe Obj
obj = toObject

field :: Obj -> String -> Maybe Json
field o k = lookup k o

str :: Obj -> String -> Maybe String
str o k = lookup k o >>= toString

strOr :: String -> Obj -> String -> String
strOr d o k = fromMaybe d (str o k)

num :: Obj -> String -> Maybe Number
num o k = lookup k o >>= toNumber

int :: Obj -> String -> Maybe Int
int o k = num o k >>= fromNumber

intOr :: Int -> Obj -> String -> Int
intOr d o k = fromMaybe d (int o k)

bool :: Obj -> String -> Maybe Boolean
bool o k = lookup k o >>= toBoolean

boolOr :: Boolean -> Obj -> String -> Boolean
boolOr d o k = fromMaybe d (bool o k)

arr :: Obj -> String -> Array Json
arr o k = fromMaybe [] (lookup k o >>= toArray)

strs :: Obj -> String -> Array String
strs o k = mapMaybe toString (arr o k)

ints :: Obj -> String -> Array Int
ints o k = mapMaybe (\j -> toNumber j >>= fromNumber) (arr o k)

type Many a = { items :: Array a, skipped :: Int }

-- | Reads every row it can; counts the rest.
many :: forall a. (Json -> Maybe a) -> Array Json -> Many a
many f js = let items = mapMaybe f js in { items, skipped: length js - length items }

parse :: String -> Maybe Json
parse = hush <<< jsonParser
