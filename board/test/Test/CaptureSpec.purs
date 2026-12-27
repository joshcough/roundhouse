-- | Story #512: a screenshot taken with the device's buttons, on its way into Chat's tray (phase 1), and the camera
-- | button's own: where it is from, its message, its status line, an older app or board (phases 2 and 3).
module Test.CaptureSpec where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.Native as Native
import Bridge.NativeHelpers (captureMessage, decodeAttachEvent, decodeCaptureEvent, decodeHandsFreeEvent, decodeNativeEvent, decodeRoadEvent, decodeScreenshotEvent)
import Component.BoardHelpers (Pane(..))
import Component.CaptureHelpers (Cap, Got(..), LineAct(..), OpenRow, Origin, Panel, Secrets, Sheet(..), Way(..), Why(..), aboutOf, aboutShown, decodeWaiting, drawnHint, encodeWaiting, fromMax, noteFits, originPlaces, panelWords, placeOf, placeWords, realOffered, secretShown, sendLine, sheetShort, sheetWords, shotFrom, shotFromGot, tapRefusal, verdict, wayOf, whyWords)
import Component.ChatHelpers (Reply, replyBody, replyChip)
import Component.Outbox (SendCheck(..), sendCheck)
import Component.ShotHelpers (captured, going, maxShots, myTurn, picture, release, room, screenshot, shotBadge, shotFromOf, shotPaths, shotPlace, shotTrouble, shotWords)
import Data.Argonaut.Core (Json, jsonNull, stringify, toArray, toNumber, toObject, toString)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (mapMaybe, range, replicate)
import Data.Array as A
import Data.Either (either)
import Data.Foldable (for_)
import Data.Int (fromNumber)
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
panel pane title = { pane, title, starred: false, pictures: false, finished: false, sub: "Needs you", graph: false, open: Nothing }

work :: Origin
work = { sheet: Nothing, lanes: [ "Work, Now" ], project: Nothing, open: [], w: 390, h: 844, text: Nothing }

todo25 :: OpenRow
todo25 = { word: "to-do #25", chip: "Re: to-do #25 Limiter flag", reply: { kind: "todo", id: 25, ref: "", snippet: "" }, question: false }

cap :: Cap
cap = { shot: picture 1 "blob:x", place: "Work, Now", from: "Work, Now; 390 by 844", about: Nothing, why: Nothing, hint: Nothing, got: ThisPage, note: "", prep: Nothing, going: true, started: true, kept: Just true }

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
    panelWords (panel Chat "Chat") { pictures = true } `shouldEqual` "Chat, Pictures"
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
    originPlaces work { sheet = Just SearchSheet } `shouldEqual` "Search"
    shotFrom work { sheet = Just (Problem "This bridge wants its token") } `shouldEqual` "Problem page: This bridge wants its token; 390 by 844"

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

  it "the apps' camera button writes the same line and message (the parity fixture; BridgeChat CaptureTests reads the same)" do
    f <- liftEffect (readTextFile UTF8 "../tests/fixtures/parity/shots.json")
    let
      str' k = O.lookup k >=> toString
      int' k = O.lookup k >=> toNumber >=> fromNumber
      list k = fromMaybe [] (toObject (j f) >>= O.lookup k >>= toArray) # mapMaybe toObject
      lines = list "shotFrom" # mapMaybe \c -> { place: _, w: _, h: _, text: str' "text" c, expected: _ } <$> str' "place" c <*> int' "w" c <*> int' "h" c <*> str' "expected" c
      sent = list "captured" # mapMaybe \c -> { shot: _, expected: _ } <$> ({ note: _, from: _, path: _ } <$> str' "note" c <*> str' "from" c <*> str' "path" c) <*> str' "expected" c
    (A.length lines > 3 && A.length sent > 1) `shouldEqual` true
    map (\c -> shotFrom work { lanes = [ c.place ], w = c.w, h = c.h, text = c.text }) lines `shouldEqual` map _.expected lines
    map (captured <<< _.shot) sent `shouldEqual` map _.expected sent

  it "the note counts its place's and picture's lines against the message limit" do
    noteFits 1000 { note: "look", from: "Work" } `shouldEqual` 0
    noteFits 300 { note: joinWith "" (replicate 100 "x"), from: "Work" } `shouldEqual` 33

  it "one at a time: the button says why while one is open or being sent" do
    tapRefusal Nothing `shouldEqual` Nothing
    tapRefusal (Just cap { going = false }) `shouldEqual` Just "A screenshot is already open"
    tapRefusal (Just cap) `shouldEqual` Just "The last screenshot is still being sent"

  it "what is kept over a reload reads back; anything else is nothing" do
    let back = decodeWaiting (encodeWaiting cap { note = "look\nhere" })
    (back <#> \w -> { place: w.place, from: w.from, note: w.note, about: _.chip <$> w.about }) `shouldEqual` Just { place: "Work, Now", from: "Work, Now; 390 by 844", note: "look\nhere", about: Nothing }
    isNothing (decodeWaiting "nonsense") `shouldEqual` true

  it "the status line: how far it is, what stops it and what he can do, sent; nothing while the sheet is open" do
    let
      i = { cap: Nothing, stuck: false, refused: Nothing, queued: Nothing, said: Nothing, chatSeen: false, now: 1000.0 }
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

  -- ---------------------------------------------------------------- phases 4 and 5
  it "who takes the picture: the app when it offers to, else the page draws itself; only a browser of his own can be asked for its picture" do
    let w = { app: false, offered: false, macShell: false, share: false }
    wayOf w { app = true, offered = true } `shouldEqual` Just AppTakes
    wayOf w { app = true, offered = true, share = true } `shouldEqual` Just AppTakes
    -- an app from before the button: the page's way, and its web view is never asked
    wayOf w { app = true } `shouldEqual` Just (PageDraws { share: false })
    wayOf w { app = true, share = true } `shouldEqual` Just (PageDraws { share: false })
    wayOf w { macShell = true, share = true } `shouldEqual` Nothing
    wayOf w { share = true } `shouldEqual` Just (PageDraws { share: true })
    wayOf w `shouldEqual` Just (PageDraws { share: false })

  it "an app from before the button: nothing asked of it, no picture of another kind taken for an answer" do
    liftEffect removeApp
    liftEffect (installAppWith "{\"dictation\":true,\"attach\":true}")
    f <- liftEffect Native.features
    app <- liftEffect Native.inApp
    wayOf { app, offered: f.capture, macShell: false, share: true } `shouldEqual` Just (PageDraws { share: false })
    liftEffect removeApp
    liftEffect (installAppWith "{\"dictation\":true,\"attach\":true,\"capture\":true}")
    g <- liftEffect Native.features
    app' <- liftEffect Native.inApp
    wayOf { app: app', offered: g.capture, macShell: false, share: true } `shouldEqual` Just AppTakes
    liftEffect removeApp

  it "the browser's own picture is offered only where there is one, and never while a code or token is on the screen" do
    realOffered (Just (PageDraws { share: true })) Nothing `shouldEqual` true
    realOffered (Just (PageDraws { share: true })) (Just "a token") `shouldEqual` false
    realOffered (Just (PageDraws { share: false })) Nothing `shouldEqual` false
    realOffered (Just AppTakes) Nothing `shouldEqual` false
    realOffered Nothing Nothing `shouldEqual` false

  it "the sheet says what a drawn picture leaves out" do
    drawnHint { missing: 0, blanked: 0 } `shouldEqual` Nothing
    drawnHint { missing: 0, blanked: 2 } `shouldEqual` Just "The code or token on this screen is covered in the picture."
    drawnHint { missing: 1, blanked: 0 } `shouldEqual` Just "One picture on this screen could not be drawn: it is an empty box here."
    drawnHint { missing: 3, blanked: 1 } `shouldEqual` Just "The code or token on this screen is covered in the picture. 3 pictures on this screen could not be drawn: they are empty boxes here."

  it "where it is from, place by place: every sheet, the problem page, the opened rows" do
    let
      t want o = { want, o }
      sh x = work { sheet = Just x }
      table =
        [ t "Work, Now; 390 by 844" work
        , t "Settings, Tokens; 390 by 844" (sh (SettingsOn "Tokens"))
        , t "Settings, Add-ons; 390 by 844" (sh (SettingsOn "Add-ons"))
        , t "Search; 390 by 844" (sh SearchSheet)
        , t "Changes of agent Fix the chips; 390 by 844" (sh (ChangesOf "agent Fix the chips" Nothing))
        , t "Changes of PR #69, src/a.js; 390 by 844" (sh (ChangesOf "PR #69" (Just "src/a.js")))
        , t "Graph of To do; 390 by 844" (sh (GraphOf "To do"))
        , t "Watcher run: Uptime check; 390 by 844" (sh (WatcherRun "Uptime check"))
        , t "Keys; 390 by 844" (sh KeysSheet)
        , t "Update ready; 390 by 844" (sh UpdateSheet)
        , t "A picture, full screen; 390 by 844" (sh PictureSheet)
        , t "Problem page: Open the board on the Mac that runs the bridge; 390 by 844" (sh (Problem "Open the board on the Mac that runs the bridge."))
        , t "Settings, Tokens; project Acme; 390 by 844" (sh (SettingsOn "Tokens")) { project = Just "Acme" }
        , t "To do, Needs you; open: to-do #25; 390 by 844" work { lanes = [ "To do, Needs you" ], open = [ "to-do #25" ] }
        , t "To do, Needs you; project Acme; open: to-do #25, agent Build it, +2 more; 390 by 844, text Huge"
            work { lanes = [ "To do, Needs you" ], project = Just "Acme", open = [ "to-do #25", "agent Build it", "PR #9", "to-do #1" ], text = Just "Huge" }
        , t "Plan, acme/app#12; 390 by 844" work { lanes = [ "Plan, acme/app#12" ], open = [ "" ] } -- the lane says it already
        , t "To do; open: agent ab c,d; 390 by 844" work { lanes = [ "To do" ], open = [ "agent a)b\nc;d" ] }
        ]
    for_ table \r -> shotFrom r.o `shouldEqual` r.want
    -- never past its length, and the size is always there
    let long = shotFrom (sh (ChangesOf (joinWith "" (replicate 300 "x")) (Just "y"))) { open = replicate 4 (joinWith "" (replicate 90 "z")), project = Just (joinWith "" (replicate 90 "p")) }
    (length long <= fromMax) `shouldEqual` true
    contains (Pattern "390 by 844") long `shouldEqual` true

  it "the tile under a picture in Chat's tray keeps its short names" do
    map sheetShort [ SettingsOn "Tokens", ChangesOf "x" Nothing, GraphOf "To do", WatcherRun "x", KeysSheet, SearchSheet, UpdateSheet, PictureSheet, OwnSheet, Problem "x" ]
      `shouldEqual` [ "Settings", "Changes", "Graph", "Watcher run", "Keys", "Search", "Update", "Picture", "The screenshot sheet", "Bridge problem" ]
    sheetWords OwnSheet `shouldEqual` "The screenshot sheet"

  it "a picture that is not this page never says it is: what it is, and what the board showed then" do
    let o = work { open = [ "to-do #25" ], project = Just "Acme" }
    shotFromGot ThisPage o `shouldEqual` "Work, Now; project Acme; open: to-do #25; 390 by 844"
    shotFromGot OtherWindow o `shouldEqual` "a window picked in the browser; the board showed Work, Now; project Acme; open: to-do #25; 390 by 844"
    shotFromGot Chosen o `shouldEqual` "a chosen picture; the board showed Work, Now; project Acme; open: to-do #25; 390 by 844"
    shotPlace (captured { note: "", from: shotFromGot Chosen o, path: "/s/a.jpg" }) `shouldEqual` Just "a chosen picture"
    placeWords ThisPage o `shouldEqual` "Work, Now"
    placeWords OtherWindow o `shouldEqual` "a window you picked in the browser"
    placeWords Chosen o `shouldEqual` "a picture you chose"
    (length (shotFromGot Chosen o { lanes = replicate 9 "To do, Needs you, graph" }) <= fromMax) `shouldEqual` true

  it "exactly one row open: the message is about it; none or several: about no row" do
    (_.chip <$> aboutOf [ todo25 ]) `shouldEqual` Just "Re: to-do #25 Limiter flag"
    aboutShown "Re: to-do #25 Limiter flag" `shouldEqual` "About: to-do #25 Limiter flag"
    isNothing (aboutOf []) `shouldEqual` true
    isNothing (aboutOf [ todo25, todo25 { word = "to-do #26" } ]) `shouldEqual` true
    -- its reply is the one the row's own Reply button sends
    (stringify <<< _.reply <$> aboutOf [ todo25 ]) `shouldEqual` Just (stringify (replyBody todo25.reply))
    replyChip { todos: [], agents: [], changes: [], one: "PR" } (todo25.reply :: Reply) `shouldEqual` Nothing

  it "the row survives a reload with the rest" do
    let kept = decodeWaiting (encodeWaiting cap { about = aboutOf [ todo25 { question = true } ] }) >>= _.about
    (_.chip <$> kept) `shouldEqual` Just "Re: to-do #25 Limiter flag"
    (_.question <$> kept) `shouldEqual` Just true
    (stringify <<< _.reply <$> kept) `shouldEqual` Just "{\"kind\":\"todo\",\"id\":25}"

  it "no picture taken: the sheet says why in plain words, and nothing can be sent yet" do
    for_ [ SaidNo, CannotHere, DidNotWork ] \y -> contains (Pattern "hoose") (whyWords y) `shouldEqual` true
    (whyWords SaidNo /= whyWords CannotHere && whyWords CannotHere /= whyWords DidNotWork) `shouldEqual` true

  it "on a problem page it is kept, and the line says when it goes" do
    sendLine { cap: Just cap { started = false }, stuck: true, refused: Nothing, queued: Nothing, said: Nothing, chatSeen: false, now: 0.0 }
      `shouldEqual` Just { text: "Screenshot kept. It is sent when the board works again.", act: Nothing, discard: true, bad: true }
    sendLine { cap: Just cap { started = false, kept = Just false }, stuck: true, refused: Nothing, queued: Nothing, said: Nothing, chatSeen: false, now: 0.0 }
      `shouldEqual` Just { text: "Screenshot kept. It is sent when the board works again. Keep Roundhouse open until then.", act: Nothing, discard: true, bad: true }
