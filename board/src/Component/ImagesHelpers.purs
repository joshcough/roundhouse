-- | Which pictures the board holds as object URLs (batch 2 should-fix 3). Each held picture is a blob the browser keeps
-- | until its URL is revoked, so the board keeps only what is on screen now (the chat's notes while Chat is shown, the
-- | open agent rows'), at most `maxImages` of them (the newest), and revokes the rest: a row that closes, Chat hidden, a
-- | note that left the newest window.
module Component.ImagesHelpers
  ( maxImages
  , imagePlan
  , imageLoading
  , imageWaiting
  , imageGone
  , Held(..)
  , heldAs
  , heldAt
  , heldWords
  , trying
  , Retry
  , noTry
  , retryWait
  , afterFail
  , kicked
  , peeked
  , isDue
  , smallKey
  , smallOf
  , nearestLast
  , nearImages
  , picBox
  , sizedImage
  ) where

import Prelude

import Data.Int (round, toNumber)
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), stripPrefix)
import Bridge.Api (ApiError(..))
import Bridge.Types.Image (Image)
import Component.Outbox (retryable)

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

-- | To-do #3784: one that did not come and is asked for again by itself (its Retry says when); one whose file is gone.
-- | "" is one that was tried a few times: a tap, the app coming to the front, the connection back or the picture
-- | scrolled into view asks for it again.
imageWaiting :: String
imageWaiting = "waiting"

imageGone :: String
imageGone = "gone"

-- | What a picture's place shows.
data Held = Here String | Trying | Stopped | Gone

derive instance Eq Held

heldAs :: String -> Held
heldAs u
  | u == "" = Stopped
  | u == imageLoading || u == imageWaiting = Trying
  | u == imageGone = Gone
  | otherwise = Here u

-- | A picture not asked for yet is on its way.
heldAt :: String -> Map String String -> Held
heldAt id = maybe Trying heldAs <<< M.lookup id

heldWords :: Held -> String
heldWords = case _ of
  Here _ -> ""
  Trying -> "Loading picture…"
  Stopped -> "Tap to load it again"
  Gone -> "This picture is gone"

trying :: String -> Boolean
trying u = u == imageLoading || u == imageWaiting

-- | tries: the failed ones in a row; at: the last one; due: when a waiting picture is asked for again.
type Retry = { tries :: Int, at :: Number, due :: Number }

noTry :: Retry
noTry = { tries: 0, at: 0.0, due: 0.0 }

-- | The wait after the nth failed try in ms, slower each time; Nothing: it stops and offers the tap.
retryWait :: Int -> Maybe Number
retryWait = case _ of
  1 -> Just 2000.0
  2 -> Just 6000.0
  3 -> Just 15000.0
  4 -> Just 30000.0
  _ -> Nothing

-- | A try that failed at `now`: what the picture is held as, and its Retry. A 404 is never asked for again; what a
-- | second try cannot mend (an old key, a missing token) is not repeated by the clock, only by `kicked` and a tap.
afterFail :: Number -> ApiError -> Retry -> { look :: String, retry :: Retry }
afterFail now e r = case e of
  Missing -> { look: imageGone, retry: next now }
  _ -> case if retryable e then retryWait n else Nothing of
    Just wait -> { look: imageWaiting, retry: next (now + wait) }
    Nothing -> { look: "", retry: next now }
  where
  n = r.tries + 1
  next due = { tries: n, at: now, due }

-- | The app came to the front or the connection is back: now, all its tries again (never within 2 s of the last one).
kicked :: Retry -> Retry
kicked r = { tries: 0, at: r.at, due: r.at + 2000.0 }

-- | Scrolled into view: one try, at most every 5 s once the clock's tries are over.
peeked :: String -> Retry -> Retry
peeked u r = if u == "" then r { due = r.at + 5000.0 } else r { due = min r.due (r.at + 2000.0) }

isDue :: Number -> Maybe Retry -> String -> Boolean
isDue now r u = u == imageWaiting && maybe true (\x -> x.due <= now) r

-- | The Pictures tab's small picture of an id has a place of its own among the tries.
smallKey :: String -> String
smallKey id = "small:" <> id

smallOf :: String -> Maybe String
smallOf = stripPrefix (Pattern "small:")

imagePlan :: Int -> Array String -> Map String String -> { keep :: Map String String, revoke :: Array String, fetch :: Array String }
imagePlan cap wanted held =
  let
    kept = takeEnd (max 0 cap) (nub wanted)
    keepSet = Set.fromFoldable kept
    keep = M.filterKeys (\k -> Set.member k keepSet) held
    revoke = filter (\u -> heldAs u == Here u) (fromFoldable (M.values (M.filterKeys (\k -> not (Set.member k keepSet)) held)))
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
