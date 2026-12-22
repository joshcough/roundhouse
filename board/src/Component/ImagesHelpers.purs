-- | Which pictures the board holds as object URLs (batch 2 should-fix 3). Each held picture is a blob the browser keeps
-- | until its URL is revoked, so the board keeps only what is on screen now (the chat's notes while Chat is shown, the
-- | open agent rows'), at most `maxImages` of them (the newest), and revokes the rest: a row that closes, Chat hidden, a
-- | note that left the newest window.
module Component.ImagesHelpers
  ( maxImages
  , imagePlan
  , imageLoading
  ) where

import Prelude

import Data.Array (filter, fromFoldable, nub, takeEnd)
import Data.Map (Map)
import Data.Map as M
import Data.Set as Set

maxImages :: Int
maxImages = 48

-- | `wanted`: the picture ids on screen, oldest first. `held`: id -> object URL ("" while loading or after a failure).
-- | Answers the map to keep, the URLs to revoke (never ""), and the ids to fetch (kept, not held yet), in page order.
-- | To-do #2270: a picture on its way (drawn "loading picture…"); "" is one that could not be fetched.
imageLoading :: String
imageLoading = "loading"

imagePlan :: Int -> Array String -> Map String String -> { keep :: Map String String, revoke :: Array String, fetch :: Array String }
imagePlan cap wanted held =
  let
    kept = takeEnd (max 0 cap) (nub wanted)
    keepSet = Set.fromFoldable kept
    keep = M.filterKeys (\k -> Set.member k keepSet) held
    revoke = filter (\u -> u /= "" && u /= imageLoading) (fromFoldable (M.values (M.filterKeys (\k -> not (Set.member k keepSet)) held)))
  in
    { keep, revoke, fetch: filter (\k -> not (M.member k held)) kept }
