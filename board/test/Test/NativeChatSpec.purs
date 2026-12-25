-- | Steps 3 to 5 (step 4 of docs/plans/2026-12-11-native-shell.md): the board's half of the app's native chat pieces.
-- | The `nrNative` messages (dictation start / stop / cancel, the cards sheet), the `nr-native` event's decoder, and the
-- | rule that the app's words go into the box only while the box is still the one the app last wrote.
module Test.NativeChatSpec where

import Prelude

import Bridge.Native as Native
import Bridge.NativeHelpers (HandsFreeEvent(..), attachMessage, cardsMessage, decodeAttachEvent, decodeCardsEvent, leaveCardMessage, decodeHandsFreeEvent, decodeNativeEvent, decodeRoadEvent, dictationMessage, handsFreeMessage, handsFreeSpeak, maxDraft)
import Component.ChatHelpers (SendPlan(..), dictatedDraft, sendPlan, sendWaitMs, sendsAgain)
import Data.Argonaut.Core (Json, jsonNull, stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Either (either)
import Data.Maybe (Maybe(..))
import Data.String (length)
import Data.String.CodeUnits (fromCharArray)
import Data.Array (replicate)
import Effect (Effect)
import Effect.Class (liftEffect)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (obj, str)
import Web.Event.Event (Event)

foreign import installApp :: Boolean -> Effect Unit
foreign import installAppWith :: String -> Effect Unit
foreign import removeApp :: Effect Unit
foreign import postedMessages :: Effect (Array String)
foreign import nativeEvent :: Json -> Event
foreign import bareEvent :: Event
foreign import installStandIn :: Effect Unit
foreign import removeStandIn :: Effect Unit

j :: String -> Json
j s = either (const jsonNull) identity (jsonParser s)

spec :: Spec Unit
spec = describe "the app's native chat pieces (step 4)" do
  -- to-do #2328: the road event says why it is the relay and when the app last tried the address; an older app says neither
  it "decodes the road event with its reason and last try" do
    decodeRoadEvent (j "{\"kind\":\"road\",\"road\":\"relay\",\"host\":\"192.168.1.20\",\"why\":\"noAnswer\",\"net\":\"wifi\",\"tried\":1700000000000}")
      `shouldEqual` Just { road: "relay", host: "192.168.1.20", why: "noAnswer", net: "wifi", tried: 1700000000000.0 }
    decodeRoadEvent (j "{\"kind\":\"road\",\"road\":\"direct\",\"host\":\"mac\"}")
      `shouldEqual` Just { road: "direct", host: "mac", why: "", net: "", tried: 0.0 }
    decodeRoadEvent (j "{\"kind\":\"attach\"}") `shouldEqual` Nothing
  it "to-do #3071: where the app answers a card, and Leave it on one it cannot answer" do
    decodeCardsEvent (j "{\"kind\":\"cards\",\"road\":\"none\",\"device\":\"iPad\",\"left\":[\"ask-1\",2]}")
      `shouldEqual` Just { road: "none", device: "iPad", left: [ "ask-1" ] }
    decodeCardsEvent (j "{\"kind\":\"cards\"}") `shouldEqual` Just { road: "", device: "", left: [] }
    decodeCardsEvent (j "{\"kind\":\"road\",\"road\":\"direct\"}") `shouldEqual` Nothing
    stringify (leaveCardMessage "ask-1") `shouldEqual` "{\"v\":1,\"op\":\"cards\",\"leave\":\"ask-1\"}"
  it "the messages: a start carries the box, stop and cancel do not, the cards message is only an op" do
    stringify (dictationMessage "start" "hello") `shouldEqual` "{\"v\":1,\"op\":\"dictation\",\"action\":\"start\",\"draft\":\"hello\"}"
    stringify (dictationMessage "stop" "hello") `shouldEqual` "{\"v\":1,\"op\":\"dictation\",\"action\":\"stop\"}"
    stringify (dictationMessage "cancel" "") `shouldEqual` "{\"v\":1,\"op\":\"dictation\",\"action\":\"cancel\"}"
    stringify cardsMessage `shouldEqual` "{\"v\":1,\"op\":\"cards\"}"
  it "a start's box is cut to the composer's cap" do
    let long = fromCharArray (replicate (maxDraft + 50) 'a')
    let sent = decodeDraft (dictationMessage "start" long)
    sent `shouldEqual` Just maxDraft
  it "the event decoder: a dictation event with or without text; anything else is ignored" do
    decodeNativeEvent (j "{\"kind\":\"dictation\",\"listening\":true,\"refining\":false,\"note\":\"\",\"was\":\"a\",\"text\":\"a b\"}")
      `shouldEqual` Just { listening: true, refining: false, note: "", was: Just "a", text: Just "a b" }
    decodeNativeEvent (j "{\"kind\":\"dictation\",\"listening\":false,\"refining\":true,\"note\":\"Mac didn't answer\",\"was\":null,\"text\":null}")
      `shouldEqual` Just { listening: false, refining: true, note: "Mac didn't answer", was: Nothing, text: Nothing }
    decodeNativeEvent (j "{\"kind\":\"dictation\"}") `shouldEqual` Just { listening: false, refining: false, note: "", was: Nothing, text: Nothing }
    decodeNativeEvent (j "{\"kind\":\"other\",\"text\":\"x\"}") `shouldEqual` Nothing
    decodeNativeEvent (j "\"dictation\"") `shouldEqual` Nothing
    decodeNativeEvent jsonNull `shouldEqual` Nothing
    decodeNativeEvent (Native.eventDetail bareEvent) `shouldEqual` Nothing
    decodeNativeEvent (Native.eventDetail (nativeEvent (j "{\"kind\":\"dictation\",\"listening\":true}"))) `shouldEqual` Just { listening: true, refining: false, note: "", was: Nothing, text: Nothing }
  it "the attach menu: its message is only an op; its event's pictures are PNGs and JPEGs with bytes, anything else left out" do
    stringify attachMessage `shouldEqual` "{\"v\":1,\"op\":\"attach\"}"
    decodeAttachEvent (j "{\"kind\":\"attach\",\"pictures\":[{\"mime\":\"image/png\",\"base64\":\"iVBO\"},{\"mime\":\"image/gif\",\"base64\":\"R0lG\"},{\"mime\":\"image/jpeg\",\"base64\":\"\"},{\"mime\":\"image/jpeg\",\"base64\":\"/9j/\"},7]}")
      `shouldEqual` Just { pictures: [ { mime: "image/png", base64: "iVBO" }, { mime: "image/jpeg", base64: "/9j/" } ], files: [] }
  it "story #277: the attach event's files: a name with bytes, or a name and size marked too big; a nameless or empty one is left out" do
    decodeAttachEvent (j "{\"kind\":\"attach\",\"pictures\":[],\"files\":[{\"name\":\"a.pdf\",\"base64\":\"JVBE\"},{\"name\":\"big.zip\",\"size\":20000000,\"tooBig\":true},{\"name\":\"\",\"base64\":\"eA\"},{\"name\":\"empty.txt\",\"base64\":\"\"}]}")
      `shouldEqual` Just { pictures: [], files: [ { name: "a.pdf", base64: "JVBE", size: 0.0, tooBig: false }, { name: "big.zip", base64: "", size: 20000000.0, tooBig: true } ] }
    decodeAttachEvent (j "{\"kind\":\"attach\",\"files\":[{\"name\":\"n.txt\",\"base64\":\"eA\"}]}")
      `shouldEqual` Just { pictures: [], files: [ { name: "n.txt", base64: "eA", size: 0.0, tooBig: false } ] }
    decodeAttachEvent (j "{\"kind\":\"attach\"}") `shouldEqual` Nothing
    decodeAttachEvent (j "{\"kind\":\"dictation\",\"pictures\":[]}") `shouldEqual` Nothing
    decodeNativeEvent (j "{\"kind\":\"attach\",\"pictures\":[]}") `shouldEqual` Nothing
  it "dictatedDraft: the app's words go in only while the box is the one it last wrote (his edit wins)" do
    dictatedDraft "fix the" { was: Just "fix the", text: Just "fix the board" } `shouldEqual` Just "fix the board"
    dictatedDraft "fix the!" { was: Just "fix the", text: Just "fix the board" } `shouldEqual` Nothing
    dictatedDraft "" { was: Just "", text: Just "hello" } `shouldEqual` Just "hello"
    dictatedDraft "same" { was: Just "same", text: Just "same" } `shouldEqual` Nothing
    dictatedDraft "x" { was: Nothing, text: Just "y" } `shouldEqual` Nothing
    dictatedDraft "x" { was: Just "x", text: Nothing } `shouldEqual` Nothing
  it "sendPlan: Send holds for the app's words only while the box is what the app wrote; an edited box goes at once (C3-2)" do
    sendPlan { listening: false, refining: false, draft: "x", dictated: Just "x" } `shouldEqual` SendAtOnce
    sendPlan { listening: true, refining: false, draft: "fix the", dictated: Just "fix the" } `shouldEqual` HoldForWords
    sendPlan { listening: false, refining: true, draft: "fix the", dictated: Just "fix the" } `shouldEqual` HoldForWords
    sendPlan { listening: true, refining: false, draft: "fix the!", dictated: Just "fix the" } `shouldEqual` CancelThenSend
    sendPlan { listening: false, refining: true, draft: "typed", dictated: Nothing } `shouldEqual` CancelThenSend
  it "sendsAgain: a double tap keeps waiting for the last words; a press 3 s later, or a changed box, sends (#3047)" do
    let held = { now: 1000.0, until: 1000.0 + sendWaitMs, draft: "fix the", dictated: Just "fix the" }
    sendsAgain held `shouldEqual` false
    sendsAgain held { now = 3900.0 } `shouldEqual` false
    sendsAgain held { now = 4000.0 } `shouldEqual` true
    sendsAgain held { draft = "fix the board" } `shouldEqual` true
  it "outside the app: no features and nothing posted" do
    liftEffect removeApp
    f <- liftEffect Native.features
    f.dictation `shouldEqual` false
    f.attach `shouldEqual` false
    liftEffect (Native.post cardsMessage)
  it "in the app: the features it says, and each message reaches nrNative as it is" do
    liftEffect (installApp true)
    f <- liftEffect Native.features
    f.dictation `shouldEqual` true
    f.attach `shouldEqual` true
    liftEffect (Native.post (dictationMessage "start" "hi"))
    liftEffect (Native.post cardsMessage)
    liftEffect (Native.post attachMessage)
    ms <- liftEffect postedMessages
    ms `shouldEqual` [ "{\"v\":1,\"op\":\"dictation\",\"action\":\"start\",\"draft\":\"hi\"}", "{\"v\":1,\"op\":\"cards\"}", "{\"v\":1,\"op\":\"attach\"}" ]
    liftEffect removeApp
    liftEffect (installApp false)
    g <- liftEffect Native.features
    g.dictation `shouldEqual` false
    g.attach `shouldEqual` false
    liftEffect removeApp
  it "story #323: the hands-free messages and events" do
    stringify (handsFreeMessage "listen") `shouldEqual` "{\"v\":1,\"op\":\"handsfree\",\"action\":\"listen\"}"
    stringify (handsFreeSpeak { id: "n7", text: "Done.", bargeIn: true }) `shouldEqual` "{\"v\":1,\"op\":\"handsfree\",\"action\":\"speak\",\"id\":\"n7\",\"text\":\"Done.\",\"bargeIn\":true}"
    decodeHandsFreeEvent (j "{\"kind\":\"handsfree\",\"event\":\"heard\",\"text\":\"deploy it\"}") `shouldEqual` Just (HFHeard "deploy it")
    decodeHandsFreeEvent (j "{\"kind\":\"handsfree\",\"event\":\"spoke\",\"id\":\"n7\"}") `shouldEqual` Just (HFSpoke "n7")
    decodeHandsFreeEvent (j "{\"kind\":\"handsfree\",\"event\":\"spoke\"}") `shouldEqual` Nothing
    decodeHandsFreeEvent (j "{\"kind\":\"handsfree\",\"event\":\"ended\",\"why\":\"the app left the screen\"}") `shouldEqual` Just (HFEnded "the app left the screen")
    decodeHandsFreeEvent (j "{\"kind\":\"handsfree\",\"event\":\"bargeIn\"}") `shouldEqual` Just HFBargeIn
    decodeHandsFreeEvent (j "{\"kind\":\"handsfree\",\"event\":\"approve\"}") `shouldEqual` Nothing
    decodeHandsFreeEvent (j "{\"kind\":\"dictation\",\"event\":\"heard\"}") `shouldEqual` Nothing
  it "story #323: no hands-free outside the app; the screenshots run's stand-in offers it alone and gets only its messages" do
    liftEffect removeApp
    f <- liftEffect Native.features
    f.handsFree `shouldEqual` false
    liftEffect installStandIn
    g <- liftEffect Native.features
    g.handsFree `shouldEqual` true
    g.dictation `shouldEqual` false
    liftEffect (Native.post (handsFreeMessage "listen"))
    liftEffect (Native.post cardsMessage)
    ms <- liftEffect postedMessages
    ms `shouldEqual` [ "{\"v\":1,\"op\":\"handsfree\",\"action\":\"listen\"}" ]
    liftEffect removeStandIn
  where
  decodeDraft m = length <$> (obj m >>= \o -> str o "draft")
