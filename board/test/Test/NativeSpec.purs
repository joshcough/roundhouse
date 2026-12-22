-- | The board's second transport (docs/plans/2026-12-11-native-shell.md, step 2): the app's bundled board sends every
-- | call to native code. The pure half (Bridge.NativeHelpers), a round trip through a fake `nrBridge`, and the native
-- | Input's problems (no key needed, a 401 says where the token is set, never a form).
module Test.NativeSpec where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.Native as Native
import Bridge.NativeHelpers (bytesOf, getRequest, imageRequest, nativePath, outsideBridge, postRequest, replyOf, shotRequest)
import Component.BoardHelpers (Problem(..), problemNotice, startProblem, tokenProblem)
import Data.Argonaut.Core (Json, fromObject, fromString, stringify)
import Data.ArrayBuffer.Types (ArrayBuffer)
import Data.Either (Either(..), isLeft)
import Data.Maybe (Maybe(..), isJust)
import Data.String (Pattern(..), contains, take)
import Data.Tuple (Tuple(..))
import Effect (Effect)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual, shouldSatisfy)

foreign import installFake :: Effect Unit
foreign import removeFake :: Effect Unit
foreign import lastMessage :: Effect String
foreign import pngBytes :: ArrayBuffer

reply :: Int -> String -> { status :: Int, type :: String, body :: String, base64 :: Boolean }
reply status body = { status, type: "application/json", body, base64: false }

spec :: Spec Unit
spec = describe "the board in the app (native transport)" do
  it "nativePath: the board's ../v1/ paths become the bridge's /v1/; anything else is refused and sends nothing" do
    nativePath "../v1/todos?since=3" `shouldEqual` Right "/v1/todos?since=3"
    nativePath "../v1/agents/a:b/wrong" `shouldEqual` Right "/v1/agents/a:b/wrong"
    nativePath "/v1/todos" `shouldEqual` Left outsideBridge
    nativePath "https://example.invalid/v1/todos" `shouldEqual` Left outsideBridge
    nativePath "../board/notices" `shouldEqual` Left outsideBridge
    nativePath "" `shouldEqual` Left outsideBridge
  it "the request for getJson, postJson, a picture and postShot" do
    getRequest "../v1/status" `shouldEqual` Right { v: 1, method: "GET", path: "/v1/status", want: "json", body: Nothing, bodyType: Nothing, bodyBase64: false }
    let b = fromObject (O.fromFoldable [ Tuple "text" (fromString "hi") ])
    postRequest "../v1/terminal" b `shouldEqual` Right { v: 1, method: "POST", path: "/v1/terminal", want: "json", body: Just (stringify b), bodyType: Just "application/json", bodyBase64: false }
    imageRequest "../v1/images/img_1" `shouldEqual` Right { v: 1, method: "GET", path: "/v1/images/img_1", want: "bytes", body: Nothing, bodyType: Nothing, bodyBase64: false }
    shotRequest "image/png" "iVBORw==" `shouldEqual` { v: 1, method: "POST", path: "/v1/shot", want: "json", body: Just "iVBORw==", bodyType: Just "image/png", bodyBase64: true }
    (getRequest "/v1/status" # isLeft) `shouldEqual` true
  it "replyOf words a reply as the fetch path does; status 0 is the bridge not reached" do
    js (replyOf (reply 200 "{\"ok\":true}")) `shouldEqual` Right "{\"ok\":true}"
    js (replyOf (reply 200 "<html>")) `shouldEqual` Left BadAnswer
    js (replyOf (reply 401 "{}")) `shouldEqual` Left WantsToken
    js (replyOf (reply 403 "{\"error\":{\"message\":\"the app's board may not do this\",\"code\":\"app-board\"}}")) `shouldEqual` Left (Refused "the app's board may not do this")
    js (replyOf (reply 403 "")) `shouldEqual` Left (Refused "HTTP 403")
    js (replyOf (reply 404 "")) `shouldEqual` Left Missing
    js (replyOf (reply 500 "{\"error\":{\"message\":\"boom\"}}")) `shouldEqual` Left (Failed 500 "boom")
    js (replyOf (reply 0 "")) `shouldEqual` Left Unreachable
    js (replyOf (reply (-1) "")) `shouldEqual` Left BadAnswer
  it "bytesOf: a picture's 200 is base64 bytes; a 200 that is not bytes is not understood; errors as any reply" do
    bytesOf { status: 200, type: "image/png", body: "iVBO", base64: true } `shouldEqual` Right { mime: "image/png", base64: "iVBO" }
    bytesOf (reply 200 "{}") `shouldEqual` Left BadAnswer
    bytesOf (reply 404 "") `shouldEqual` Left Missing
    bytesOf (reply 0 "") `shouldEqual` Left Unreachable
  it "outside the app there is no handler: not available, and a call is Unreachable" do
    liftEffect removeFake
    av <- liftEffect Native.available
    av `shouldEqual` false
    r <- Native.getJsonWith 1000.0 "../v1/status"
    js r `shouldEqual` Left Unreachable
  it "a round trip through the fake handler: the message, then the answer" do
    liftEffect installFake
    r <- Native.getJsonWith 1000.0 "../v1/status"
    js r `shouldEqual` Right "{\"ok\":true}"
    m <- liftEffect lastMessage
    m `shouldSatisfy` contains (Pattern "\"v\":1,\"id\":\"b")
    m `shouldSatisfy` contains (Pattern "\"method\":\"GET\",\"path\":\"/v1/status\",\"want\":\"json\",\"body\":null,\"bodyType\":null,\"bodyBase64\":false")
    p <- Native.postJsonWith 1000.0 "../v1/terminal" (fromObject (O.fromFoldable [ Tuple "text" (fromString "hi") ]))
    js p `shouldEqual` Right "{\"id\":5}"
    m2 <- liftEffect lastMessage
    m2 `shouldSatisfy` contains (Pattern "\"body\":\"{\\\"text\\\":\\\"hi\\\"}\",\"bodyType\":\"application/json\",\"bodyBase64\":false")
    refused <- Native.postJsonWith 1000.0 "../v1/todos/1/action" (fromObject O.empty)
    js refused `shouldEqual` Left (Refused "the app's board may not do this")
  it "postShot sends the bytes base64, declared as what they are" do
    liftEffect installFake
    r <- Native.postShotWith 1000.0 (\_ -> pure unit) "image/png" pngBytes
    js r `shouldEqual` Right "{\"path\":\"/x/shots/s.png\"}"
    m <- liftEffect lastMessage
    m `shouldSatisfy` contains (Pattern "\"method\":\"POST\",\"path\":\"/v1/shot\",\"want\":\"json\",\"body\":\"iVBORw==\",\"bodyType\":\"image/png\",\"bodyBase64\":true")
  it "a picture comes back as an object URL; a missing one is Missing" do
    liftEffect installFake
    u <- Native.getImageUrlWith 1000.0 "../v1/images/img_1"
    (map (take 5) u) `shouldEqual` Right "blob:"
    m <- liftEffect lastMessage
    m `shouldSatisfy` contains (Pattern "\"want\":\"bytes\"")
    missing <- Native.getImageUrlWith 1000.0 "../v1/images/img_2"
    missing `shouldEqual` Left Missing
  it "a handler that never answers ends as Unreachable (the page's guard); a rejection too; an odd reply is not understood" do
    liftEffect installFake
    never <- Native.getJsonWith 50.0 "../v1/never"
    js never `shouldEqual` Left Unreachable
    rejected <- Native.getJsonWith 1000.0 "../v1/reject"
    js rejected `shouldEqual` Left Unreachable
    odd <- Native.getJsonWith 1000.0 "../v1/odd"
    js odd `shouldEqual` Left BadAnswer
    liftEffect removeFake
  it "a path outside the bridge is refused before any message" do
    liftEffect installFake
    r <- Native.getJsonWith 1000.0 "https://example.invalid/x"
    js r `shouldEqual` Left outsideBridge
    m <- liftEffect lastMessage
    m `shouldEqual` ""
    liftEffect removeFake
  it "native Input: no key is no problem; a 401 is a notice naming the app's Settings, never the token form" do
    startProblem { key: "", native: true } `shouldEqual` Nothing
    startProblem { key: "", native: false } `shouldEqual` Just NoKey
    startProblem { key: "k", native: false } `shouldEqual` Nothing
    tokenProblem true `shouldEqual` AppToken
    tokenProblem false `shouldEqual` NeedToken
    map _.title (problemNotice true AppToken) `shouldSatisfy` maybeContains "the app's Settings"
    problemNotice false NeedToken `shouldEqual` Nothing -- the browser's form
    (problemNotice true Refusing # isJust) `shouldEqual` true
    map _.title (problemNotice true Refusing) `shouldSatisfy` (not <<< maybeContains "Brave")
  where
  js = map stringify
  maybeContains s = case _ of
    Just t -> contains (Pattern s) t
    Nothing -> false
