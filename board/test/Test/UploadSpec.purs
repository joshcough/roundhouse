-- | To-do #2270 (a phone on a slow link): each picture shows how much of it is sent, a big one goes smaller, an upload
-- | the road dropped is tried again by itself while the message waits, and Send sends once the pictures are up. The
-- | page itself, on a throttled link and a dropped upload: node board/tools/shots.mjs <port> --uploads <out dir>.
module Test.UploadSpec where

import Prelude

import Bridge.Api (ApiError(..), Env, postBytes)
import Bridge.Native as Native
import Component.Outbox (SendCheck(..), retryable, sendCheck)
import Component.ShotHelpers (picture, retryWait, shotBadge, shotTrouble, trayTroubles, uploading)
import Data.Argonaut.Core (stringify)
import Data.Array (last, length, nub, snoc)
import Data.ArrayBuffer.Types (ArrayBuffer)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Effect (Effect)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Effect.Class (liftEffect)
import Effect.Ref as Ref
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual, shouldSatisfy)

foreign import installPieces :: Int -> Int -> Effect Unit
foreign import removePieces :: Effect Unit
foreign import installXhr :: Int -> Int -> Boolean -> Effect Unit
foreign import removeXhr :: Effect Unit
foreign import lastXhrHeaders :: Effect String
foreign import bytes :: Int -> ArrayBuffer
foreign import keeps :: String -> Number -> Number -> Number -> String -> Boolean
foreign import firstRung :: String -> Number -> Number -> Array Int
foreign import rungs :: String -> Number -> Number -> Int
foreign import xhrPostShort :: Number -> (Number -> Effect Unit) -> EffectFnAff { status :: Int, text :: String }

-- | Collects what an upload says it sent.
collect :: Effect { ref :: Ref.Ref (Array Number), progress :: Number -> Effect Unit }
collect = do
  ref <- Ref.new []
  pure { ref, progress: \f -> Ref.modify_ (\xs -> snoc xs f) ref }

spec :: Spec Unit
spec = describe "to-do #2270: picture uploads on a slow link" do
  it "progress: the tile says how much is sent, Starting before it is known, Waiting before a try again, Failed" do
    let p = picture 1 "blob:x"
    shotBadge p `shouldEqual` "Starting"
    shotBadge p { sent = 0.0 } `shouldEqual` "0%"
    shotBadge p { sent = 0.427 } `shouldEqual` "42%"
    shotBadge p { sent = 1.0 } `shouldEqual` "99%" -- sent, but not up until the bridge answers its path
    shotBadge p { retryAt = 5.0 } `shouldEqual` "Waiting"
    shotBadge p { error = Just "too big" } `shouldEqual` "Failed"
    shotBadge p { path = Just "/x/s.png" } `shouldEqual` ""

  it "auto-retry: 2, 4, 8, 16 s, then every 30 s; only a dropped road or a busy or broken answer is tried again" do
    map retryWait [ 1, 2, 3, 4, 5, 6, 20 ] `shouldEqual` [ 2000.0, 4000.0, 8000.0, 16000.0, 30000.0, 30000.0, 30000.0 ]
    map retryable [ Unreachable, Failed 503 "busy", Failed 429 "slow down" ] `shouldEqual` [ true, true, true ]
    map retryable [ Failed 413 "too big", Refused "no", Missing ] `shouldEqual` [ false, false, false ]

  it "the failure words are a line of their own: why, when it tries again, what he can press" do
    let p = picture 1 "blob:x"
    shotTrouble 0.0 p `shouldEqual` Nothing
    shotTrouble 0.0 p { sent = 0.5 } `shouldEqual` Nothing
    shotTrouble 1000.0 p { tries = 2, retryAt = 8500.0, why = "the bridge is not answering" }
      `shouldEqual` Just { words: "Not uploaded yet: the bridge is not answering. Trying again in 8 s.", waiting: true }
    shotTrouble 0.0 p { tries = 2, why = "the bridge is not answering", sent = 0.3 }
      `shouldEqual` Nothing -- a try again that moves shows its percent, no warning (UI review)
    shotTrouble 0.0 p { error = Just "too big to send through the relay (at most 1 MB)" }
      `shouldEqual` Just { words: "Couldn't upload this picture: too big to send through the relay (at most 1 MB).", waiting: false }
    shotTrouble 0.0 p { file = Just { name: "a.pdf", size: 10.0 }, error = Just "too big" }
      `shouldEqual` Just { words: "Not uploaded: too big. Send leaves it out.", waiting: false }
    shotTrouble 0.0 p { path = Just "/x/s.png", tries = 3 } `shouldEqual` Nothing

  it "UI review: one line per kind of trouble under the tray, however many pictures; the buttons act on all of it" do
    let
      p = picture 1 "blob:x"
      q = picture 2 "blob:y"
      w = p { tries = 1, retryAt = 4500.0, why = "no connection" }
      ts = trayTroubles 1000.0 [ w, q { tries = 2, retryAt = 9000.0, why = "no connection" }, (picture 3 "blob:z") { path = Just "/x/c.png" } ]
    map _.words ts `shouldEqual` [ "2 pictures not uploaded yet: no connection. Trying again in 4 s." ]
    map (\t -> [ t.retry, t.off ]) ts `shouldEqual` [ [ [ 1, 2 ], [] ] ]
    map _.retryLabel ts `shouldEqual` [ "Try now" ]
    let
      bad = trayTroubles 0.0 [ p { error = Just "that picture is too big for this bridge" }, q { error = Just "x", again = false }, (picture 4 "blob:f") { file = Just { name: "a.pdf", size: 9.0 }, error = Just "too big", again = false } ]
    map _.words bad `shouldEqual` [ "Couldn't upload 2 pictures: that picture is too big for this bridge.", "Not uploaded: a.pdf (too big). Send leaves it out." ]
    map (\t -> { retry: t.retry, off: t.off, label: t.offLabel }) bad `shouldEqual` [ { retry: [ 1 ], off: [ 1, 2 ], label: "Take them off" }, { retry: [], off: [ 4 ], label: "Take it off" } ]
    map _.words (trayTroubles 0.0 [ w ]) `shouldEqual` [ "Picture not uploaded yet: no connection. Trying again in 5 s." ]
    trayTroubles 0.0 [ p { sent = 0.4, tries = 3 } ] `shouldEqual` []

  it "send after upload: a picture uploading or waiting to try again holds the message, which goes once it is up" do
    let p = picture 1 "blob:x"
    sendCheck { draft: "look", shots: [ p { sent = 0.4 } ], maxChars: 1000 } `shouldEqual` WaitUpload
    sendCheck { draft: "look", shots: [ p { retryAt = 9.0, tries = 1, why = "the bridge is not answering" } ], maxChars: 1000 } `shouldEqual` WaitUpload
    uploading [ p { retryAt = 9.0 } ] `shouldEqual` true
    sendCheck { draft: "look", shots: [ p { path = Just "/x/a.png" }, (picture 2 "blob:y") { path = Just "/x/b.png" } ], maxChars: 1000 } `shouldEqual` Go
    sendCheck { draft: "look", shots: [ p { error = Just "too big" } ], maxChars: 1000 } `shouldEqual` Fix "a picture is not uploaded. Press Try again under the pictures, or take it off"

  it "downscale: on the relay a picture goes at most 1568 px, 1.15 MP and 250 KB; on the bridge's own address 2752 px and 2 MB" do
    keeps "slow" 200000.0 1179.0 2556.0 "png" `shouldEqual` false -- an iPhone screenshot is taller than 1568
    keeps "slow" 200000.0 720.0 1560.0 "png" `shouldEqual` true
    keeps "slow" 300000.0 720.0 1560.0 "jpeg" `shouldEqual` false
    keeps "slow" 200000.0 1200.0 1000.0 "jpeg" `shouldEqual` false -- 1.2 megapixels
    keeps "slow" 100000.0 720.0 1560.0 "" `shouldEqual` false -- a HEIC or WebP is always drawn again
    keeps "fast" 1500000.0 2000.0 1000.0 "png" `shouldEqual` true
    keeps "fast" 2500000.0 2000.0 1000.0 "jpeg" `shouldEqual` false
    firstRung "slow" 3024.0 4032.0 `shouldEqual` [ 929, 1238, 75 ] -- 1.15 megapixels, what Claude reads in full
    firstRung "slow" 1179.0 2556.0 `shouldEqual` [ 723, 1568, 75 ] -- an iPhone screenshot: 1568 on its long side
    firstRung "fast" 3024.0 4032.0 `shouldEqual` [ 2064, 2752, 85 ]
    firstRung "slow" 800.0 600.0 `shouldEqual` [ 800, 600, 75 ] -- never drawn bigger than it is
    rungs "slow" 3024.0 4032.0 `shouldEqual` 5

  it "the app: each relay piece the app says it sent is progress, and keeps the guard from cutting a slow upload off" do
    liftEffect (installPieces 10 60)
    c <- liftEffect collect
    -- the guard is 300 ms; the pieces take 660 ms in all, never 300 ms without one
    r <- Native.postShotWith 300.0 c.progress "image/jpeg" (bytes 8)
    liftEffect removePieces
    map stringify r `shouldEqual` Right "{\"path\":\"/x/shots/s.png\"}"
    got <- liftEffect (Ref.read c.ref)
    got `shouldEqual` [ 0.0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1.0 ] -- never another call's events
    (length (nub got) == length got) `shouldEqual` true

  it "the app: no piece for the guard's time is the bridge not answering" do
    liftEffect (installPieces 3 400)
    c <- liftEffect collect
    r <- Native.postShotWith 300.0 c.progress "image/jpeg" (bytes 8)
    liftEffect removePieces
    map stringify r `shouldEqual` Left Unreachable

  it "the bridge's own address: the upload's bytes as they go are progress, with the key; nothing moving is Unreachable" do
    liftEffect (installXhr 4 20 false)
    c <- liftEffect collect
    token <- liftEffect (Ref.new "")
    let env = { key: "k1", token } :: Env
    r <- postBytes env c.progress "../v1/shot" "image/jpeg" (bytes 4000)
    map stringify r `shouldEqual` Right "{\"path\":\"/x/shots/x.jpg\"}"
    got <- liftEffect (Ref.read c.ref)
    got `shouldEqual` [ 0.25, 0.5, 0.75, 1.0 ]
    h <- liftEffect lastXhrHeaders
    h `shouldSatisfy` contains (Pattern "[\"x-board-key\",\"k1\"]")
    h `shouldSatisfy` contains (Pattern "[\"content-type\",\"image/jpeg\"]")
    liftEffect (installXhr 3 150 true)
    c2 <- liftEffect collect
    stuck <- fromEffectFnAff (xhrPostShort 100.0 c2.progress)
    liftEffect removeXhr
    stuck.status `shouldEqual` 0
    moved <- liftEffect (Ref.read c2.ref)
    last moved `shouldEqual` Nothing -- the first step came after the 100 ms idle time: cut off before it
    liftEffect (installXhr 5 40 false)
    c3 <- liftEffect collect
    slow <- fromEffectFnAff (xhrPostShort 100.0 c3.progress)
    liftEffect removeXhr
    slow.status `shouldEqual` 200 -- 200 ms in all, but never 100 ms without a byte: a slow link that keeps moving goes on
