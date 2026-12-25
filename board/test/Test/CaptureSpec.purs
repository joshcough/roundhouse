-- | Story #512: a screenshot taken with the device's buttons, on its way into Chat's tray (phase 1), and the camera
-- | button's own: where it is from, its message, its status line, an older app or board (phases 2 and 3).
module Test.CaptureSpec where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.Native as Native
import Bridge.NativeHelpers (captureMessage, decodeAttachEvent, decodeCaptureEvent, decodeHandsFreeEvent, decodeNativeEvent, decodeRoadEvent, decodeScreenshotEvent)
import Component.BoardHelpers (Pane(..))
import Component.CaptureHelpers (Cap, LineAct(..), Origin, Panel, Secrets, decodeWaiting, encodeWaiting, fromMax, noteFits, originPlaces, panelWords, placeOf, secretShown, sendLine, shotFrom, tapRefusal, verdict)
import Component.Outbox (SendCheck(..), sendCheck)
import Component.ShotHelpers (captured, going, maxShots, myTurn, picture, release, room, screenshot, shotBadge, shotFromOf, shotPaths, shotPlace, shotTrouble, shotWords)
import Data.Argonaut.Core (Json, jsonNull, stringify, toArray, toObject, toString)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (mapMaybe, range, replicate)
import Data.Either (either)
import Data.Maybe (Maybe(..), fromMaybe, isNothing)
import Data.String (Pattern(..), contains, joinWith, length)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.NativeChatSpec (installAppWith, installStandIn, postedMessages, removeApp, removeStandIn)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Quiet (quietSpot)

j :: String -> Json
j = either (const jsonNull) identity <<< jsonParser

plan :: { short :: String, whole :: String }
plan = { short: "Plan", whole: "Plan" }

none :: Secrets
none = { settings: true, qr: false, code: false, pairing: "", token: "", askToken: "" }

panel :: Pane -> String -> Panel
panel pane title = { pane, title, starred: false, finished: false, sub: "Needs you", graph: false, open: Nothing }

work :: Origin
work = { sheet: Nothing, lanes: [ "Work, Now" ], project: Nothing, w: 390, h: 844, text: Nothing }

cap :: Cap
cap = { shot: picture 1 "blob:x", place: "Work, Now", from: "Work, Now; 390 by 844", note: "", prep: Nothing, going: true, started: true, kept: Just true }

spec :: Spec Unit
spec = describe "a screenshot from any screen (story #512)" do
  it "the app's event is a picture of its own kind, never an attach" do
    let e = j "{\"kind\":\"screenshot\",\"mime\":\"image/jpeg\",\"base64\":\"/9j/\"}"
    decodeScreenshotEvent e `shouldEqual` Just { mime: "image/jpeg", base64: "/9j/" }
    isNothing (decodeAttachEvent e) `shouldEqual` true
    decodeScreenshotEvent (j "{\"kind\":\"attach\",\"mime\":\"image/jpeg\",\"base64\":\"/9j/\"}") `shouldEqual` Nothing
    decodeScreenshotEvent (j "{\"kind\":\"screenshot\",\"mime\":\"image/gif\",\"base64\":\"R0lG\"}") `shouldEqual` Nothing
    decodeScreenshotEvent (j "{\"kind\":\"screenshot\",\"mime\":\"image/png\",\"base64\":\"\"}") `shouldEqual` Nothing

  it "the place: a sheet, one or two lanes by name, more by their number (all of them in the label)" do
    placeOf { sheet: Nothing, lanes: [ "Plan" ] } `shouldEqual` plan
    placeOf { sheet: Nothing, lanes: [ "Work", "To do" ] } `shouldEqual` { short: "Work, To do", whole: "Work, To do" }
    placeOf { sheet: Nothing, lanes: [ "Chat", "Work", "To do", "PRs" ] } `shouldEqual` { short: "4 lanes", whole: "Chat, Work, To do, PRs" }
    placeOf { sheet: Just "Settings", lanes: [ "Chat" ] } `shouldEqual` { short: "Settings", whole: "Settings" }
    placeOf { sheet: Nothing, lanes: [] } `shouldEqual` { short: "Roundhouse", whole: "Roundhouse" }

  it "a pairing code or a typed token is a secret; the same fields behind closed Settings are not on screen" do
    secretShown none `shouldEqual` Nothing
    secretShown none { qr = true } `shouldEqual` Just "a pairing code"
    secretShown none { code = true } `shouldEqual` Just "a pairing code"
    secretShown none { pairing = "rhpair1:x" } `shouldEqual` Just "a pairing code"
    secretShown none { token = "t0ken" } `shouldEqual` Just "a token"
    secretShown none { settings = false, qr = true, token = "t0ken" } `shouldEqual` Nothing
    secretShown none { settings = false, askToken = "t" } `shouldEqual` Just "a token"

  it "the line: only where Chat is not in front of him, and why when the picture was left out" do
    verdict { secret: Nothing, room: 20, chatSeen: false } `shouldEqual` { take: true, full: false, line: Just { text: "Screenshot is in Chat", go: true } }
    verdict { secret: Nothing, room: 20, chatSeen: true } `shouldEqual` { take: true, full: false, line: Nothing }
    verdict { secret: Nothing, room: 0, chatSeen: false } `shouldEqual` { take: false, full: true, line: Just { text: "Screenshot not added: Chat has 20 already", go: true } }
    verdict { secret: Nothing, room: 0, chatSeen: true } `shouldEqual` { take: false, full: true, line: Nothing }
    verdict { secret: Just "a pairing code", room: 20, chatSeen: true } `shouldEqual` { take: false, full: false, line: Just { text: "Screenshot not added: a pairing code is showing", go: false } }

  it "several collect up to the limit, and nothing is in the way of a picture he picked" do
    let many = map (\n -> screenshot n "blob:x" plan) (range 1 maxShots)
    room many `shouldEqual` 0
    room (map (\n -> screenshot n "blob:x" plan) (range 1 (maxShots - 1))) `shouldEqual` 1
    myTurn 99 (many <> [ picture 99 "blob:y" ]) `shouldEqual` true

  it "it waits for Send: no percent, no trouble, not in a message he did not press Send for; Send lets it go" do
    let
      s = screenshot 1 "blob:x" plan
      check shots = sendCheck { draft: "look", shots, maxChars: 1000 }
    s.from `shouldEqual` Just plan
    shotBadge s `shouldEqual` ""
    isNothing (shotTrouble 0.0 s) `shouldEqual` true
    check [ s ] `shouldEqual` Go -- the words go alone; the picture stays in the tray
    map _.n (going [ picture 2 "blob:y", s ]) `shouldEqual` [ 2 ]
    check (release [ s ]) `shouldEqual` WaitUpload
    check (map _ { path = Just "/shots/a.jpg" } (release [ s ])) `shouldEqual` Go
    sendCheck { draft: "", shots: [ s ], maxChars: 1000 } `shouldEqual` Empty

  it "the line's place is clear of every button, low and in the middle first; the least covered when none is" do
    let
      size = { w: 200.0, h: 44.0 }
      screen = { w: 390.0, h: 844.0 }
    quietSpot { boxes: [], size, screen } `shouldEqual` { x: 95.0, y: 784.0, free: true }
    -- a Reply at the right of the lowest row: beside it, not over it
    quietSpot { boxes: [ { x: 280.0, y: 780.0, w: 80.0, h: 44.0 } ], size, screen } `shouldEqual` { x: 71.0, y: 784.0, free: true }
    -- a bar of buttons across the foot: above it
    let up = quietSpot { boxes: [ { x: 0.0, y: 760.0, w: 390.0, h: 84.0 } ], size, screen }
    (up.free && up.y + size.h <= 756.0) `shouldEqual` true
    (quietSpot { boxes: [ { x: 0.0, y: 0.0, w: 390.0, h: 844.0 } ], size, screen }).free `shouldEqual` false

  it "the panel's words: the tab's own word, its sub-tab, the graph, the open story by its reference" do
    panelWords (panel Chat "Chat") `shouldEqual` "Chat"
    panelWords (panel Chat "Chat") { starred = true } `shouldEqual` "Chat, Starred"
    panelWords (panel Agents "Work") `shouldEqual` "Work, Now"
    panelWords (panel Agents "Work") { finished = true } `shouldEqual` "Work, Finished"
    panelWords (panel Todos "To do") `shouldEqual` "To do, Needs you"
    panelWords (panel Todos "To do") { graph = true } `shouldEqual` "To do, Needs you, graph"
    panelWords (panel Changes "MRs") `shouldEqual` "MRs"
    panelWords (panel Changes "PRs") { graph = true } `shouldEqual` "PRs, graph"
    panelWords (panel Plan "Plan") `shouldEqual` "Plan"
    panelWords (panel Plan "Plan") { open = Just "acme/app#12" } `shouldEqual` "Plan, acme/app#12"
    panelWords (panel Jira "Jira") { open = Just "ACME-7" } `shouldEqual` "Jira, ACME-7"

  it "where it is from: every lane on screen, the project, the size, the text when it is not the default" do
    shotFrom work `shouldEqual` "Work, Now; 390 by 844"
    shotFrom work { text = Just "Huge" } `shouldEqual` "Work, Now; 390 by 844, text Huge"
    shotFrom work { lanes = [ "Work, Now", "To do, Needs you", "Chat" ], project = Just "Acme", w = 1366, h = 1024 }
      `shouldEqual` "Work, Now | To do, Needs you | Chat; project Acme; 1366 by 1024"
    originPlaces work { sheet = Just "Settings" } `shouldEqual` "Settings"
    shotFrom work { sheet = Just "Bridge problem" } `shouldEqual` "Bridge problem; 390 by 844"

  it "it never ends its own line early, and never runs past its length: the places give way, not the size" do
    shotFrom work { lanes = [ "Plan, a)b\nc;d" ], project = Just "Old (2024)" } `shouldEqual` "Plan, ab c,d; project Old 2024; 390 by 844"
    let long = shotFrom work { lanes = replicate 9 "To do, Needs you, graph", project = Just (joinWith "" (replicate 90 "x")), text = Just "Huge" }
    (length long <= fromMax) `shouldEqual` true
    contains (Pattern "390 by 844, text Huge") long `shouldEqual` true
    shotFrom work { lanes = [] } `shouldEqual` "Roundhouse; 390 by 844"

  it "the message: his note, the place, the picture; no note is (screenshot only); the bubble reads it back" do
    let t = captured { note: " the +2 chip is cut off ", from: "Work, Now; 390 by 844", path: "/s/a.jpg" }
    t `shouldEqual` "the +2 chip is cut off\n(shot from: Work, Now; 390 by 844)\n(screenshot: /s/a.jpg)"
    shotWords t `shouldEqual` "the +2 chip is cut off"
    shotPaths t `shouldEqual` [ "/s/a.jpg" ]
    shotFromOf t `shouldEqual` Just "Work, Now; 390 by 844"
    shotPlace t `shouldEqual` Just "Work, Now"
    let bare = captured { note: "", from: "Work, Now; 390 by 844", path: "/s/a.jpg" }
    bare `shouldEqual` "(screenshot only)\n(shot from: Work, Now; 390 by 844)\n(screenshot: /s/a.jpg)"
    shotWords bare `shouldEqual` ""
    -- words he typed that look like the line, with no picture under them, stay his words
    shotWords "see\n(shot from: my phone)" `shouldEqual` "see\n(shot from: my phone)"
    shotPlace "see\n(shot from: my phone)" `shouldEqual` Nothing

  it "the parity fixture's message words (tests/fixtures/parity/shots.json; BridgeChat ShotsTests reads the same)" do
    f <- liftEffect (readTextFile UTF8 "../tests/fixtures/parity/shots.json")
    let
      field k = toObject >=> O.lookup k >=> toString
      cases = fromMaybe [] (toObject (j f) >>= O.lookup "words" >>= toArray) # mapMaybe \c -> { input: _, expected: _ } <$> field "input" c <*> field "board" c
    (cases /= []) `shouldEqual` true
    map (shotWords <<< _.input) cases `shouldEqual` map _.expected cases

  it "the note counts its place's and picture's lines against the message limit" do
    noteFits 1000 { note: "look", from: "Work" } `shouldEqual` 0
    noteFits 300 { note: joinWith "" (replicate 100 "x"), from: "Work" } `shouldEqual` 33

  it "one at a time: the button says why while one is open or being sent" do
    tapRefusal Nothing `shouldEqual` Nothing
    tapRefusal (Just cap { going = false }) `shouldEqual` Just "A screenshot is already open"
    tapRefusal (Just cap) `shouldEqual` Just "The last screenshot is still being sent"

  it "what is kept over a reload reads back; anything else is nothing" do
    decodeWaiting (encodeWaiting cap { note = "look\nhere" }) `shouldEqual` Just { place: "Work, Now", from: "Work, Now; 390 by 844", note: "look\nhere" }
    decodeWaiting "nonsense" `shouldEqual` Nothing

  it "the status line: how far it is, what stops it and what he can do, sent; nothing while the sheet is open" do
    let
      i = { cap: Nothing, refused: Nothing, queued: Nothing, said: Nothing, chatSeen: false, now: 1000.0 }
      up f = sendLine i { cap = Just cap { shot = f cap.shot } }
    sendLine i `shouldEqual` Nothing
    sendLine i { cap = Just cap { going = false }, said = Just { text: "Sent to Claude", sent: true } } `shouldEqual` Nothing
    up identity `shouldEqual` Just { text: "Sending the screenshot…", act: Nothing, discard: false, bad: false }
    up _ { sent = 0.42 } `shouldEqual` Just { text: "Sending the screenshot… 42%", act: Nothing, discard: false, bad: false }
    sendLine i { cap = Just cap { kept = Just false } } `shouldEqual` Just { text: "Sending the screenshot… Keep Roundhouse open until this is sent.", act: Nothing, discard: false, bad: false }
    up _ { retryAt = 9000.0, why = "no connection" } `shouldEqual` Just { text: "Screenshot not sent yet, but kept: no connection. Trying again in 8 s", act: Just TryNow, discard: true, bad: true }
    up _ { error = Just "too big" } `shouldEqual` Just { text: "Screenshot not sent, but kept: too big", act: Just TryAgain, discard: true, bad: true }
    sendLine i { queued = Just { wait: Nothing } } `shouldEqual` Just { text: "Sending the screenshot…", act: Nothing, discard: false, bad: false }
    sendLine i { refused = Just (Refused "too long") } `shouldEqual` Just { text: "Screenshot not sent, but kept: too long", act: Just TryAgain, discard: true, bad: true }
    sendLine i { said = Just { text: "Sent to Claude", sent: true } } `shouldEqual` Just { text: "Sent to Claude", act: Just OpenChat, discard: false, bad: false }
    sendLine i { said = Just { text: "Sent to Claude", sent: true }, chatSeen = true } `shouldEqual` Just { text: "Sent to Claude", act: Nothing, discard: false, bad: false }

  it "the app's answer: a picture, or none (never a wrong one); an older board knows nothing of the event" do
    stringify captureMessage `shouldEqual` "{\"v\":1,\"op\":\"capture\"}"
    let e = j "{\"kind\":\"capture\",\"picture\":{\"mime\":\"image/jpeg\",\"base64\":\"/9j/\"}}"
    decodeCaptureEvent e `shouldEqual` Just (Just { mime: "image/jpeg", base64: "/9j/" })
    decodeCaptureEvent (j "{\"kind\":\"capture\",\"picture\":null}") `shouldEqual` Just Nothing
    decodeCaptureEvent (j "{\"kind\":\"capture\",\"picture\":{\"mime\":\"image/gif\",\"base64\":\"R0lG\"}}") `shouldEqual` Just Nothing
    decodeCaptureEvent (j "{\"kind\":\"attach\"}") `shouldEqual` Nothing
    -- a new app and an old board: every event an older board reads leaves this one alone
    isNothing (decodeAttachEvent e) `shouldEqual` true
    decodeScreenshotEvent e `shouldEqual` Nothing
    isNothing (decodeNativeEvent e) `shouldEqual` true
    isNothing (decodeHandsFreeEvent e) `shouldEqual` true
    isNothing (decodeRoadEvent e) `shouldEqual` true

  it "an app that does not offer it (older) shows no button; one that does gets the message; a browser neither" do
    liftEffect removeApp
    b <- liftEffect Native.features
    b.capture `shouldEqual` false
    liftEffect (installAppWith "{\"dictation\":true,\"attach\":true}")
    old <- liftEffect Native.features
    { attach: old.attach, capture: old.capture } `shouldEqual` { attach: true, capture: false }
    liftEffect removeApp
    liftEffect (installAppWith "{\"dictation\":true,\"attach\":true,\"capture\":true}")
    new <- liftEffect Native.features
    new.capture `shouldEqual` true
    liftEffect (Native.post captureMessage)
    ms <- liftEffect postedMessages
    ms `shouldEqual` [ "{\"v\":1,\"op\":\"capture\"}" ]
    liftEffect removeApp
    -- the screenshots run's stand-in that offers hands-free alone is no camera
    liftEffect installStandIn
    s <- liftEffect Native.features
    s.capture `shouldEqual` false
    liftEffect removeStandIn
