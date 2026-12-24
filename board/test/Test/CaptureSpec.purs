-- | Story #512, phase 1: a screenshot taken with the device's buttons, on its way into Chat's tray.
module Test.CaptureSpec where

import Prelude

import Bridge.NativeHelpers (decodeAttachEvent, decodeScreenshotEvent)
import Component.CaptureHelpers (Secrets, placeOf, secretShown, verdict)
import Component.Outbox (SendCheck(..), sendCheck)
import Component.ShotHelpers (going, maxShots, myTurn, picture, release, room, screenshot, shotBadge, shotTrouble)
import Data.Argonaut.Core (Json, jsonNull)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (range)
import Data.Either (either)
import Data.Maybe (Maybe(..), isNothing)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Quiet (quietSpot)

j :: String -> Json
j = either (const jsonNull) identity <<< jsonParser

plan :: { short :: String, whole :: String }
plan = { short: "Plan", whole: "Plan" }

none :: Secrets
none = { settings: true, qr: false, code: false, pairing: "", token: "", askToken: "" }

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
