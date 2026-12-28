-- | To-do #3784: a picture that did not load is asked for again by itself: when, how often, and what its place says
-- | meanwhile (the walk on the real page: board/tools/pic-retry.mjs).
module Test.PicRetrySpec (spec) where

import Prelude

import Bridge.Api (ApiError(..))
import Component.ImagesHelpers (Held(..), afterFail, heldAs, imageGone, imageLoading, imagePlan, imageWaiting, isDue, kicked, noTry, peeked, smallKey, smallOf)
import Component.View (pictures)
import Data.Array (elem)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "a picture that did not load (to-do #3784)" do
  let fail now r = afterFail now Unreachable r
  it "is tried again a few times, slower each time, then waits for a tap" do
    let a = fail 1000.0 noTry
    let b = fail 4000.0 a.retry
    let c = fail 11000.0 b.retry
    let d = fail 27000.0 c.retry
    let e = fail 58000.0 d.retry
    map _.look [ a, b, c, d, e ] `shouldEqual` [ imageWaiting, imageWaiting, imageWaiting, imageWaiting, "" ]
    map (\x -> x.retry.due - x.retry.at) [ a, b, c, d ] `shouldEqual` [ 2000.0, 6000.0, 15000.0, 30000.0 ]
    isDue 2999.0 (Just a.retry) imageWaiting `shouldEqual` false
    isDue 3000.0 (Just a.retry) imageWaiting `shouldEqual` true
    map (isDue 9.0e9 (Just a.retry)) [ imageLoading, "", imageGone, "blob:x" ] `shouldEqual` [ false, false, false, false ]
  it "a file that is gone is never asked for again; a missing token is not repeated by the clock" do
    (afterFail 1.0 Missing noTry).look `shouldEqual` imageGone
    map (\e -> (afterFail 1.0 e noTry).look) [ WantsToken, StaleKey, Refused "no", Failed 413 "big" ] `shouldEqual` [ "", "", "", "" ]
    map (\e -> (afterFail 1.0 e noTry).look) [ BadAnswer, Failed 500 "x", Failed 429 "slow down" ] `shouldEqual` [ imageWaiting, imageWaiting, imageWaiting ]
  it "the app in front or the connection back: at once with all its tries, never within 2 s of the last; into view: one try, 5 s apart" do
    let r = { tries: 5, at: 50000.0, due: 50000.0 }
    kicked r `shouldEqual` { tries: 0, at: 50000.0, due: 52000.0 }
    peeked "" r `shouldEqual` r { due = 55000.0 }
    (fail 60000.0 (peeked "" r)).look `shouldEqual` ""
    (peeked imageWaiting { tries: 4, at: 50000.0, due: 80000.0 }).due `shouldEqual` 52000.0
  it "its marks are no object URLs: never revoked, never drawn as a picture" do
    (imagePlan 5 [] (M.fromFoldable [ Tuple "a" "", Tuple "b" imageLoading, Tuple "c" imageWaiting, Tuple "d" imageGone, Tuple "e" "blob:e" ])).revoke `shouldEqual` [ "blob:e" ]
    (map heldAs [ "", imageLoading, imageWaiting, imageGone, "blob:e" ] == [ Stopped, Trying, Trying, Gone, Here "blob:e" ]) `shouldEqual` true
    smallOf (smallKey "img_abc123") `shouldEqual` Just "img_abc123"
    smallOf "img_abc123" `shouldEqual` Nothing
  it "its place: the picture's own size, the words, and a button only when a tap helps" do
    let facts u = htmlFacts (pictures "t" (M.singleton "img_abc123" u) "Picture from Claude" [ { id: "img_abc123", w: 800, h: 600 } ])
    elem "text=Loading picture…" (facts imageWaiting) `shouldEqual` true
    elem "text=Tap to load it again" (facts "") `shouldEqual` true
    elem "text=This picture is gone" (facts imageGone) `shouldEqual` true
    map (\u -> elem "aria-label=Picture from Claude: Tap to load it again" (facts u)) [ imageWaiting, "", imageGone ] `shouldEqual` [ false, true, false ]
