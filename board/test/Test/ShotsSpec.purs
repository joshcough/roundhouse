-- | His pictures in a message (docs/plans/2026-12-11-board-send-pictures.md): the apps' "(screenshot: <path>)" lines
-- | (web/attach.js, BridgeChat ShotText), what Send may send, the names the board fetches, and the upload's answer.
module Test.ShotsSpec where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (uploadShot)
import Bridge.Types.Image (imagePath, shotImage)
import Bridge.Types.Thread (ThreadRow(..))
import Component.ChatHelpers (Item(..), items, msgShots, noteImages, replyOf)
import Component.ShotHelpers (Shot, canSendWith, maxShots, outgoing, ready, room, shotName, shotPaths, shotWords, uploading)
import Data.Argonaut.Core (fromObject, fromString)
import Data.Array (mapMaybe, replicate)
import Data.ArrayBuffer.Types (ArrayBuffer)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..))
import Data.String (joinWith)
import Data.Tuple (Tuple(..), fst)
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Unsafe.Coerce (unsafeCoerce)

p1 :: String
p1 = "/home/x/.roundhouse-bridge/shots/2026-12-11T10-20-30-123Z.png"

p2 :: String
p2 = "/home/x/.roundhouse-bridge/shots/2026-12-11T10-20-30-123Z-1.jpg"

up :: Int -> Shot
up n = { n, url: "blob:x/" <> show n, path: Just (if n == 1 then p1 else p2), error: Nothing }

msg :: Int -> String -> ThreadRow
msg id text = Msg { id, t: 1000.0, text, device: Just "board", receivedAt: Just 1000.0, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false }

spec :: Spec Unit
spec = describe "board pictures" do
  it "outgoing is ShotText.outgoing: the words, then one line per picture; pictures alone are \"(screenshot only)\"" do
    outgoing "look" [] `shouldEqual` "look"
    outgoing "look" [ p1, p2 ] `shouldEqual` ("look\n(screenshot: " <> p1 <> ")\n(screenshot: " <> p2 <> ")")
    outgoing "" [ p1 ] `shouldEqual` ("(screenshot only)\n(screenshot: " <> p1 <> ")")
  it "a message's paths come back in order; its words lose the lines; pictures alone have no words" do
    shotPaths (outgoing "look" [ p1, p2 ]) `shouldEqual` [ p1, p2 ]
    shotWords (outgoing "look\nhere" [ p1, p2 ]) `shouldEqual` "look\nhere"
    shotWords (outgoing "" [ p1 ]) `shouldEqual` ""
    shotWords "no pictures (screenshot: inline) stays" `shouldEqual` "no pictures (screenshot: inline) stays"
    shotPaths "plain" `shouldEqual` []
  it "only the bridge's own file names are fetched, from ../v1/shots/<name>; anything else is no picture" do
    shotName p1 `shouldEqual` Just "2026-12-11T10-20-30-123Z.png"
    shotName p2 `shouldEqual` Just "2026-12-11T10-20-30-123Z-1.jpg"
    map shotName [ "/etc/passwd", "/x/..png", "/x/2026-12-11T10-20-30-123Z.jpeg", "/x/2026-12-11T10-20-30-123Z-0.png", "/x/2026-12-11T10-20-30-123Z-100.png", "/x/2026-12-11T10-20-30-123Z.png?x" ] `shouldEqual` replicate 6 Nothing
    imagePath (shotImage "2026-12-11T10-20-30-123Z.png") `shouldEqual` Just "../v1/shots/2026-12-11T10-20-30-123Z.png"
    imagePath (shotImage "../secret.png") `shouldEqual` Nothing
    imagePath { id: "img_abcdef12", w: 0, h: 0 } `shouldEqual` Just "../v1/images/img_abcdef12"
  it "his bubble: the words without the lines and the pictures as thumbnails; the picture loader wants them; Reply quotes the words" do
    let r = msg 7 (outgoing "see this" [ p1, "/tmp/elsewhere.png" ])
    msgShots (outgoing "see this" [ p1, "/tmp/elsewhere.png" ]) `shouldEqual` [ shotImage "2026-12-11T10-20-30-123Z.png" ]
    noteImages [ r ] `shouldEqual` [ shotImage "2026-12-11T10-20-30-123Z.png" ]
    case mapMaybe mine (items 0.0 2000.0 [ r ]) of
      [ m ] -> do
        m.text `shouldEqual` "see this"
        m.shots `shouldEqual` [ shotImage "2026-12-11T10-20-30-123Z.png" ]
        (_.snippet <$> replyOf (Mine m)) `shouldEqual` Just "see this"
      other -> map _.text other `shouldEqual` []
    case mapMaybe mine (items 0.0 2000.0 [ msg 8 (outgoing "" [ p1 ]) ]) of
      [ m ] -> do
        m.text `shouldEqual` ""
        (_.snippet <$> replyOf (Mine m)) `shouldEqual` Just "📷 picture"
      other -> map _.text other `shouldEqual` []
  it "Send waits for every upload, refuses while a failed one is in the tray, sends pictures alone, and measures the whole text" do
    let c shots draft = canSendWith { draft, sending: false, shots, maxChars: 200 }
    c [] "" `shouldEqual` false
    c [] "hi" `shouldEqual` true
    c [ up 1 ] "" `shouldEqual` true
    c [ up 1, { n: 2, url: "blob:y", path: Nothing, error: Nothing } ] "hi" `shouldEqual` false
    c [ up 1, { n: 2, url: "blob:y", path: Nothing, error: Just "too big" } ] "hi" `shouldEqual` false
    c [ up 1 ] (joinWith "" (replicate 150 "x")) `shouldEqual` false
    canSendWith { draft: "hi", sending: true, shots: [], maxChars: 200 } `shouldEqual` false
    uploading [ { n: 2, url: "blob:y", path: Nothing, error: Nothing } ] `shouldEqual` true
    ready [ up 1, up 2 ] `shouldEqual` [ p1, p2 ]
    room [ up 1, up 2, up 1 ] `shouldEqual` (maxShots - 3)
    room (replicate 5 (up 1)) `shouldEqual` 0
  it "the upload posts the bytes with their type to /v1/shot and answers the path; an answer with no path is BadAnswer" do
    let bytes = (unsafeCoerce unit :: ArrayBuffer)
    let ok = runMock (world [ Tuple "/v1/shot" (Right (fromObject (O.fromFoldable [ Tuple "path" (fromString p1) ]))) ]) (uploadShot "image/png" bytes)
    (fst ok == Right p1) `shouldEqual` true
    (snd' ok).calls `shouldEqual` [ "SHOT image/png" ]
    (fst (runMock (world [ Tuple "/v1/shot" (Right (fromObject O.empty)) ]) (uploadShot "image/png" bytes)) == Left BadAnswer) `shouldEqual` true
    (fst (runMock (world [ Tuple "/v1/shot" (Left (Failed 429 "slow down")) ]) (uploadShot "image/jpeg" bytes)) == Left (Failed 429 "slow down")) `shouldEqual` true
  where
  mine = case _ of
    Mine m -> Just m
    _ -> Nothing
  snd' (Tuple _ b) = b
