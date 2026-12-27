-- | Which pictures the board holds as object URLs (batch 2 should-fix 3). Each held picture is a blob the browser keeps
-- | until its URL is revoked, so the board keeps only what is on screen now (the chat's notes while Chat is shown, the
-- | open agent rows'), at most `maxImages` of them (the newest), and revokes the rest: a row that closes, Chat hidden, a
-- | note that left the newest window.
module Component.ImagesHelpers
  ( maxImages
  , imagePlan
  , imageLoading
  , nearestLast
  , nearImages
  , picBox
  , sizedImage
  ) where

import Prelude

import Data.Int (round, toNumber)
import Data.Maybe (Maybe(..))
import Bridge.Types.Image (Image)

import Data.Array (filter, findIndex, fromFoldable, mapWithIndex, nub, sortWith, takeEnd)
import Data.Tuple (Tuple(..), snd)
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

-- | Story #592: how many are held far back in a long chat: each one that lands draws thousands of messages again.
nearImages :: Int
nearImages = 10

-- | Story #592: the rows with the ones around the first that `is` last (the plan keeps the last ones); none is: as they are.
nearestLast :: forall a. (a -> Boolean) -> Array a -> Array a
nearestLast is rows = case findIndex is rows of
  Nothing -> rows
  Just at -> map snd (sortWith (\(Tuple i _) -> negate (if i > at then i - at else at - i)) (mapWithIndex Tuple rows))

-- | To-do #2271: the box a picture of w x h px is drawn in, as board.css draws it (.pic img: at most 220 x 160, never
-- | enlarged, its shape kept). Known before the bytes come, so the note keeps that room from its first paint and
-- | nothing moves when the picture lands. Nothing: the size is not known (a picture he sent is named, not measured).
-- | To-do #2271: an image whose size the thread did not say (his own pictures) with the one the device knows.
sizedImage :: M.Map String { w :: Int, h :: Int } -> Image -> Image
sizedImage m im = if im.w > 0 && im.h > 0 then im else case M.lookup im.id m of
  Just s -> im { w = s.w, h = s.h }
  Nothing -> im

picBox :: Int -> Int -> Maybe { w :: Int, h :: Int }
picBox w h
  | w <= 0 || h <= 0 = Nothing
  | otherwise =
      let
        s = min 1.0 (min (220.0 / toNumber w) (160.0 / toNumber h))
      in
        Just { w: max 1 (round (toNumber w * s)), h: max 1 (round (toNumber h * s)) }
