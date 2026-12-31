-- | The board inside the app (docs/plans/2026-12-11-native-shell.md, step 2, "The board's second transport"): the page
-- | has no network, so every bridge call is a message to native code (Bridge.Native), which checks it, adds the token and
-- | the app's headers and calls the bridge. This is the pure half: the message for each call and what its reply means.
module Bridge.NativeHelpers
  ( NativeRequest
  , NativeReply
  , nativePath
  , getRequest
  , postRequest
  , imageRequest
  , shotRequest
  , fileRequest
  , replyOf
  , bytesOf
  , outsideBridge
  , DictationEvent
  , decodeNativeEvent
  , dictationMessage
  , dictationSend
  , cardsMessage
  , leaveCardMessage
  , CardsEvent
  , decodeCardsEvent
  , noCards
  , attachMessage
  , NativePicture
  , decodeAttachEvent
  , decodeScreenshotEvent
  , captureMessage
  , approveMessage
  , decodeApprovalEvent
  , decodeCaptureEvent
  , decodeRoadEvent
  , RoadEvent
  , maxDraft
  , HandsFreeEvent(..)
  , decodeHandsFreeEvent
  , handsFreeMessage
  , handsFreeEnd
  , handsFreeSpeak
  ) where

import Prelude

import Bridge.Api (ApiError(..), answerOf)
import Data.Argonaut.Core (Json, fromBoolean, fromNumber, fromObject, fromString, stringify, toArray, toObject, toString)
import Data.Array (mapMaybe)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (boolOr, num, str, strOr)
import Bridge.MonadBridge (fileQuery)
import Data.Either (Either(..), note)
import Data.Maybe (Maybe(..), fromMaybe, isNothing)
import Data.String (Pattern(..), stripPrefix, take)

-- | The message (v 1), less its id, which Bridge.Native numbers ("b<n>", for the log). A JSON body is its text; a
-- | picture is base64 (postMessage carries no ArrayBuffer).
type NativeRequest =
  { v :: Int
  , method :: String -- GET | POST
  , path :: String -- /v1/...
  , want :: String -- json | bytes
  , body :: Maybe String
  , bodyType :: Maybe String -- application/json | image/png | image/jpeg
  , bodyBase64 :: Boolean
  }

-- | The reply: status 0 is "the bridge was not reached" (down, timed out, cancelled); a relay refusal is a 403 with
-- | code app-board. `base64` only for `want: "bytes"` with status 200.
type NativeReply = { status :: Int, type :: String, body :: String, base64 :: Boolean }

outsideBridge :: ApiError
outsideBridge = Refused "the board asked for an address outside the bridge"

-- | The board's paths are relative to /board/ (../v1/x?y); the relay's are the bridge's own (/v1/x?y). Anything else is
-- | refused here and nothing is sent.
nativePath :: String -> Either ApiError String
nativePath p = note outsideBridge (stripPrefix (Pattern "../v1/") p <#> \rest -> "/v1/" <> rest)

getRequest :: String -> Either ApiError NativeRequest
getRequest p = nativePath p <#> \path -> { v: 1, method: "GET", path, want: "json", body: Nothing, bodyType: Nothing, bodyBase64: false }

postRequest :: String -> Json -> Either ApiError NativeRequest
postRequest p b = nativePath p <#> \path -> { v: 1, method: "POST", path, want: "json", body: Just (stringify b), bodyType: Just "application/json", bodyBase64: false }

-- | A picture's bytes (GET /v1/images/<id>, /v1/shots/<name>): the relay answers them base64.
imageRequest :: String -> Either ApiError NativeRequest
imageRequest p = nativePath p <#> \path -> { v: 1, method: "GET", path, want: "bytes", body: Nothing, bodyType: Nothing, bodyBase64: false }

-- | POST /v1/shot: his picture, its bytes base64, declared as what they are.
shotRequest :: String -> String -> NativeRequest
shotRequest mime b64 = { v: 1, method: "POST", path: "/v1/shot", want: "json", body: Just b64, bodyType: Just mime, bodyBase64: true }

-- | POST /v1/file?name=… (story #277): his file, its bytes base64, as application/octet-stream.
fileRequest :: String -> String -> NativeRequest
fileRequest name b64 = { v: 1, method: "POST", path: "/v1/file?" <> fileQuery name, want: "json", body: Just b64, bodyType: Just "application/octet-stream", bodyBase64: true }

-- | A JSON reply as Bridge.Api's fetch would word it. A negative status is a reply that was not the agreed shape.
replyOf :: NativeReply -> Either ApiError Json
replyOf r
  | r.status == 0 = Left Unreachable
  | r.status < 0 = Left BadAnswer
  | otherwise = answerOf r.status r.body

-- | A picture's reply: its type and base64 bytes on a 200, else the error as any reply words it (a 200 that is not
-- | bytes is not understood).
bytesOf :: NativeReply -> Either ApiError { mime :: String, base64 :: String }
bytesOf r
  | r.status == 200 && r.base64 = Right { mime: r.type, base64: r.body }
  | r.status == 200 = Left BadAnswer
  | otherwise = case replyOf r of
      Left e -> Left e
      Right _ -> Left BadAnswer

-- | Steps 3 to 5 (docs/plans/2026-12-11-native-shell.md, "Step 4"): the app's native side of the chat. The page asks
-- | (`nrNative`, fire and forget) and the app answers with an `nr-native` event on window. Dictation: the app's engine
-- | listens and keeps the text logic (Apple's live words, the Mac's Whisper pass); each event carries the whole new box
-- | (`text`) and the box it replaces (`was`), and the page takes it only while its box is still `was` (his edit wins).
-- | `starting`: asked to start, and the app keeps no sound yet (to-do #2728; an older app never says it).
type DictationEvent = { listening :: Boolean, starting :: Boolean, refining :: Boolean, note :: String, was :: Maybe String, text :: Maybe String }

-- | An `nr-native` event's detail; Nothing for anything that is not a dictation event (ignored).
decodeNativeEvent :: Json -> Maybe DictationEvent
decodeNativeEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "dictation" then Nothing
  else Just
    { listening: boolOr false o "listening"
    , starting: boolOr false o "starting"
    , refining: boolOr false o "refining"
    , note: strOr "" o "note"
    , was: str o "was"
    , text: str o "text"
    }

-- | The most of the box sent with a start (the composer's own cap).
maxDraft :: Int
maxDraft = 20000

-- | {v: 1, op: "dictation", action: start | stop | cancel, draft}: the box goes only with a start (the base the words
-- | are added to).
dictationMessage :: String -> String -> Json
dictationMessage action draft = fromObject (O.fromFoldable
  ( [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "dictation"), Tuple "action" (fromString action) ]
      <> (if action == "start" then [ Tuple "draft" (fromString (take maxDraft draft)) ] else [])
  ))

-- | {v: 1, op: "dictation", action: "stop", send: true}: the stop a message waits for (to-do #3270). The app then gives the
-- | Mac's correction a short time only, and writes nothing after it said the words are in. An older app reads a plain stop.
dictationSend :: Json
dictationSend = fromObject (O.fromFoldable
  [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "dictation"), Tuple "action" (fromString "stop"), Tuple "send" (fromBoolean true) ])

-- | {v: 1, op: "cards"}: the app opens its own Allow / Deny sheet (the page never decides a card).
cardsMessage :: Json
cardsMessage = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "cards") ])

-- | {v: 1, op: "cards", leave: id}: Leave it on a card this device cannot allow (to-do #3071). The app puts it away here,
-- | as its own Leave it does; nothing is granted, and the app takes it only while it cannot answer cards itself.
leaveCardMessage :: String -> Json
leaveCardMessage id = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "cards"), Tuple "leave" (fromString id) ])

-- | To-do #3071: {kind: "cards", road, device, left}: where a card is answered on this device: "direct" (the bridge takes
-- | the app's Allow), "paired" (the paired approvals, Face ID) or "none" (it can answer none); the device's word, and the
-- | cards put away here. An older app never says it (noCards): its cards button, as before. Nothing for any other event.
type CardsEvent = { road :: String, device :: String, left :: Array String }

noCards :: CardsEvent
noCards = { road: "", device: "", left: [] }

decodeCardsEvent :: Json -> Maybe CardsEvent
decodeCardsEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "cards" then Nothing else Just { road: strOr "" o "road", device: strOr "" o "device", left: mapMaybe toString (fromMaybe [] (O.lookup "left" o >>= toArray)) }

-- | To-do #3653, {v: 1, op: "approve"}: the app asks the Mac to count this device's taps as his.
approveMessage :: Json
approveMessage = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "approve") ])

-- | {kind: "approval", state, device}: what came of it, as the board says it; ok: approved.
decodeApprovalEvent :: Json -> Maybe { ok :: Boolean, text :: String }
decodeApprovalEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "approval" then Nothing
  else Just case str o "state" of
    Just "approved" -> { ok: true, text: "This " <> strOr "device" o "device" <> " is approved. Do it once more and it is saved." }
    Just "refused" -> { ok: false, text: "Not approved: Allow was not pressed on your Mac." }
    Just "busy" -> { ok: false, text: "Your Mac is already asking something. Answer that window first, then ask again." }
    Just "off" -> { ok: false, text: "This Mac cannot approve a device. Turn on \"Approve requests on the board\" in its settings." }
    _ -> { ok: false, text: "Your Mac did not answer. Ask again when it is awake." }

-- | {v: 1, op: "attach"}: the app opens its own attach menu (a screenshot of the app as it is now, the photo library,
-- | the camera, files) and hands back what he picks as an `nr-native` event (decodeAttachEvent).
attachMessage :: Json
attachMessage = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "attach") ])

-- | {kind: "road", road: "direct" | "relay" | "", host, why, net, tried}: the road the app's calls take now and the
-- | address's host (msg #750, the header's connection label; BoardSettings.road). To-do #2328: on the relay, why
-- | ("chosen", "noAddress", "noAnswer"), the network's kind ("wifi", "cellular", "") and when the app last tried the
-- | address (epoch ms, 0 never); an older app sends none of them ("", "", 0).
-- | To-do #4034: fix: what keeps the app off its relay ("locked", "unpaired", "addressOnly"; "" nothing). Nothing for any other event.
decodeRoadEvent :: Json -> Maybe RoadEvent
decodeRoadEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "road" then Nothing else Just { road: strOr "" o "road", host: strOr "" o "host", why: strOr "" o "why", net: strOr "" o "net", tried: fromMaybe 0.0 (num o "tried"), fix: strOr "" o "fix" }

type RoadEvent = { road :: String, host :: String, why :: String, net :: String, tried :: Number, fix :: String }

-- | One picture from the app's attach menu: its bytes base64, as a PNG or a JPEG.
type NativePicture = { mime :: String, base64 :: String }

-- | One file from the app's Files picker (story #277): its name and bytes base64, or (tooBig) only its name and size.
type NativeFile = { name :: String, base64 :: String, size :: Number, tooBig :: Boolean }

-- | {kind: "attach", pictures: [{mime, base64}], files: [{name, base64} | {name, size, tooBig: true}]}: what he picked
-- | in the app's attach menu (a picture is a PNG or a JPEG; anything else is left out); Nothing for any other event.
decodeAttachEvent :: Json -> Maybe { pictures :: Array NativePicture, files :: Array NativeFile }
decodeAttachEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "attach" then Nothing
  else do
    let ps = O.lookup "pictures" o >>= toArray
    let fs = O.lookup "files" o >>= toArray
    if isNothing ps && isNothing fs then Nothing else pure { pictures: mapMaybe pictureOf (fromMaybe [] ps), files: mapMaybe file (fromMaybe [] fs) }
  where
  file f = do
    fo <- toObject f
    name <- str fo "name"
    let tooBig = boolOr false fo "tooBig"
    let b64 = strOr "" fo "base64"
    if name == "" || (not tooBig && b64 == "") then Nothing else Just { name, base64: if tooBig then "" else b64, size: fromMaybe 0.0 (num fo "size"), tooBig }

pictureOf :: Json -> Maybe NativePicture
pictureOf p = do
  po <- toObject p
  mime <- str po "mime"
  b64 <- str po "base64"
  if (mime == "image/png" || mime == "image/jpeg") && b64 /= "" then Just { mime, base64: b64 } else Nothing

-- | Story #512: {kind: "screenshot", mime, base64}: he pressed the device's screenshot buttons in the app, and this is
-- | the app's own picture of that screen (BridgeChat PageScreenshot). Nothing for any other event.
decodeScreenshotEvent :: Json -> Maybe NativePicture
decodeScreenshotEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k == "screenshot" then pictureOf j else Nothing

-- | Story #512: {v: 1, op: "capture"}: the board's camera button; the app takes its own picture of the screen as it is now.
captureMessage :: Json
captureMessage = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "capture") ])

-- | The app's answer, {kind: "capture", picture: {mime, base64}}; Just Nothing: it could not take one (no picture in it,
-- | or one that is neither a PNG nor a JPEG). Nothing for any other event.
decodeCaptureEvent :: Json -> Maybe (Maybe NativePicture)
decodeCaptureEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "capture" then Nothing else Just (O.lookup "picture" o >>= pictureOf)

-- | Story #323: what the app says about hands-free, `{kind: "handsfree", event, text?, id?, why?}`. `Heard`: an
-- | utterance ended at a pause (its cleaned words); `Silence`: the engine ended with nothing heard; `Spoke`: a reading
-- | finished by itself; `BargeIn`: his voice cut a reading off (the app already stopped it and listens); `Ended`: the app
-- | ended the session itself (background, a sheet, an interruption, a refusal), with why. `Stage` (to-do #3255): what its
-- | microphone does now (Component.HandsFree.lineOf).
data HandsFreeEvent = HFStage String | HFHeard String | HFSilence | HFSpoke String | HFBargeIn | HFEnded String

derive instance Eq HandsFreeEvent
instance Show HandsFreeEvent where
  show = case _ of
    HFStage s -> "stage " <> s
    HFHeard t -> "heard " <> show t
    HFSilence -> "silence"
    HFSpoke id -> "spoke " <> id
    HFBargeIn -> "bargeIn"
    HFEnded w -> "ended " <> show w

decodeHandsFreeEvent :: Json -> Maybe HandsFreeEvent
decodeHandsFreeEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "handsfree" then Nothing
  else case str o "event" of
    Just "stage" -> Just (HFStage (strOr "" o "text"))
    Just "heard" -> Just (HFHeard (strOr "" o "text"))
    Just "silence" -> Just HFSilence
    Just "spoke" -> HFSpoke <$> str o "id"
    Just "bargeIn" -> Just HFBargeIn
    Just "ended" -> Just (HFEnded (strOr "" o "why"))
    _ -> Nothing

-- | {v: 1, op: "handsfree", action: listen | quiet | end}: the app listens (its recogniser on, the voice off), goes
-- | quiet (neither: the microphone only to its voice gate), or ends the session (everything off).
handsFreeMessage :: String -> Json
handsFreeMessage action = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "handsfree"), Tuple "action" (fromString action) ])

-- | The end, with the page's own reason for the app's stage log (to-do #3255; never his words: the reasons are ours).
handsFreeEnd :: String -> Json
handsFreeEnd why = fromObject (O.fromFoldable [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "handsfree"), Tuple "action" (fromString "end"), Tuple "why" (fromString (take 120 why)) ])

-- | {v: 1, op: "handsfree", action: "speak", id, text, bargeIn}: read `text` aloud (the app turns Markdown into words and
-- | cuts a long note); `bargeIn` false: his voice may not cut it off (a card's reading is its own options).
handsFreeSpeak :: { id :: String, text :: String, bargeIn :: Boolean } -> Json
handsFreeSpeak s = fromObject (O.fromFoldable
  [ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString "handsfree"), Tuple "action" (fromString "speak")
  , Tuple "id" (fromString (take 64 s.id)), Tuple "text" (fromString (take 8000 s.text)), Tuple "bargeIn" (fromBoolean s.bargeIn)
  ])
