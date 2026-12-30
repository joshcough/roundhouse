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
import Component.ShotHelpers (Shot, canSendWith, dropNote, dropSplit, fileLines, fileType, maxShots, msgFiles, myTurn, outgoing, outgoingAll, picture, ready, room, shotName, shotPaths, shotWords, sizeText, tooMany, uploading)
import Bridge.MonadBridge (fileQuery, uploadFile)
import Data.Argonaut.Core (fromObject, fromString)
import Data.Array (mapMaybe, replicate)
import Data.Array (range) as A
import Data.ArrayBuffer.Types (ArrayBuffer)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..))
import Data.String (joinWith)
import Data.Tuple (Tuple(..), fst, snd)
import Effect (Effect)
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Unsafe.Coerce (unsafeCoerce)

-- | No one watches how much is sent (to-do #2270: the Mock answers at once).
noProgress :: Number -> Effect Unit
noProgress _ = pure unit

p1 :: String
p1 = "/home/x/.roundhouse-bridge/shots/2026-12-11T10-20-30-123Z.png"

p2 :: String
p2 = "/home/x/.roundhouse-bridge/shots/2026-12-11T10-20-30-123Z-1.jpg"

up :: Int -> Shot
up n = (picture n ("blob:x/" <> show n)) { path = Just (if n == 1 then p1 else p2) }

-- | Story #277: an uploaded file in the tray, with the bridge's line.
fileUp :: Int -> Shot
fileUp n = (picture n "") { path = Just f1, line = Just l1, file = Just { name: "Q3 report (final).pdf", size: 2202009.0 } }

f1 :: String
f1 = "/home/x/.roundhouse-bridge/files/2026-12-11T10-20-30-123Z.pdf"

l1 :: String
l1 = "(file: " <> f1 <> ", Q3 report (final).pdf, 2.1 MB)"

msg :: Int -> String -> ThreadRow
msg id text = Msg { from: Nothing, id, t: 1000.0, text, device: Just "board", receivedAt: Just 1000.0, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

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
    c [ up 1, picture 2 "blob:y" ] "hi" `shouldEqual` false
    c [ up 1, (picture 2 "blob:y") { error = Just "too big" } ] "hi" `shouldEqual` false
    c [ up 1 ] (joinWith "" (replicate 150 "x")) `shouldEqual` false
    canSendWith { draft: "hi", sending: true, shots: [], maxChars: 200 } `shouldEqual` false
    uploading [ picture 2 "blob:y" ] `shouldEqual` true
    ready [ up 1, up 2 ] `shouldEqual` [ p1, p2 ]
    room [ up 1, up 2, up 1 ] `shouldEqual` (maxShots - 3)
    room (replicate (maxShots + 1) (up 1)) `shouldEqual` 0
  it "a message takes 20 pictures; going over says so in a plain sentence" do
    maxShots `shouldEqual` 20
    tooMany 0 `shouldEqual` "This message is full: it takes at most 20 pictures or files. Send the rest in another message."
    tooMany 1 `shouldEqual` "Added only the first one: a message takes at most 20 pictures or files. Send the rest in another message."
    tooMany 20 `shouldEqual` "Added only the first 20: a message takes at most 20 pictures or files. Send the rest in another message."
  it "twenty at once go up two at a time, in the tray's order; one that is up, failed or waits to be tried again holds nobody back" do
    let
      tray = map (\n -> picture n "blob:x") (A.range 1 20)
      turns shots = mapMaybe (\s -> if myTurn s.n shots then Just s.n else Nothing) shots
      with n f = map (\s -> if s.n == n then f s else s)
    turns tray `shouldEqual` [ 1, 2 ]
    myTurn 3 (with 1 (_ { path = Just p1 }) tray) `shouldEqual` true
    myTurn 3 (with 2 (_ { error = Just "too big" }) tray) `shouldEqual` true
    myTurn 3 (with 2 (_ { retryAt = 9.0 }) tray) `shouldEqual` true
    myTurn 4 (with 1 (_ { path = Just p1 }) tray) `shouldEqual` false
  it "the upload posts the bytes with their type to /v1/shot and answers the path; an answer with no path is BadAnswer" do
    let bytes = (unsafeCoerce unit :: ArrayBuffer)
    let ok = runMock (world [ Tuple "/v1/shot" (Right (fromObject (O.fromFoldable [ Tuple "path" (fromString p1) ]))) ]) (uploadShot noProgress "image/png" bytes)
    (fst ok == Right p1) `shouldEqual` true
    (snd' ok).calls `shouldEqual` [ "SHOT image/png" ]
    (fst (runMock (world [ Tuple "/v1/shot" (Right (fromObject O.empty)) ]) (uploadShot noProgress "image/png" bytes)) == Left BadAnswer) `shouldEqual` true
    (fst (runMock (world [ Tuple "/v1/shot" (Left (Failed 429 "slow down")) ]) (uploadShot noProgress "image/jpeg" bytes)) == Left (Failed 429 "slow down")) `shouldEqual` true
  it "story #277: a file rides as the bridge's own line after the pictures; files alone are \"(file only)\"; Send waits for it" do
    let c shots draft = canSendWith { draft, sending: false, shots, maxChars: 2000 }
    outgoingAll "read this" [ p1 ] [ l1 ] `shouldEqual` ("read this\n(screenshot: " <> p1 <> ")\n" <> l1)
    outgoingAll "" [] [ l1 ] `shouldEqual` ("(file only)\n" <> l1)
    outgoingAll "" [ p1 ] [ l1 ] `shouldEqual` ("(file only)\n(screenshot: " <> p1 <> ")\n" <> l1)
    ready [ up 1, fileUp 2 ] `shouldEqual` [ p1 ]
    fileLines [ up 1, fileUp 2 ] `shouldEqual` [ l1 ]
    c [ fileUp 2 ] "" `shouldEqual` true
    c [ (picture 3 "") { file = Just { name: "a.zip", size: 3.0 } } ] "" `shouldEqual` false
    c [ (picture 3 "") { file = Just { name: "a.zip", size: 3.0 }, error = Just "too big: a file is at most 10 MB" } ] "hi" `shouldEqual` true
    c [ fileUp 2, (picture 3 "") { file = Just { name: "a.zip", size: 3.0 }, error = Just "too big: a file is at most 10 MB" } ] "" `shouldEqual` true
    c [ (picture 3 "") { file = Just { name: "a.zip", size: 3.0 }, error = Just "too big: a file is at most 10 MB" } ] "" `shouldEqual` false
  it "story #277: his bubble lists each file (path, name, size); its words lose the lines; Reply names the files" do
    let t = outgoingAll "see" [ p1 ] [ l1 ]
    msgFiles t `shouldEqual` [ { path: f1, name: "Q3 report (final).pdf", size: "2.1 MB" } ]
    shotWords t `shouldEqual` "see"
    shotWords (outgoingAll "" [] [ l1 ]) `shouldEqual` ""
    msgFiles "no file (file: here, x, 1 B) inline" `shouldEqual` []
    case mapMaybe mine (items 0.0 2000.0 [ msg 9 (outgoingAll "" [] [ l1 ]) ]) of
      [ m ] -> do
        m.text `shouldEqual` ""
        map _.name m.files `shouldEqual` [ "Q3 report (final).pdf" ]
        (_.snippet <$> replyOf (Mine m)) `shouldEqual` Just "File: Q3 report (final).pdf"
      other -> map _.text other `shouldEqual` []
  it "story #277: the line after a drop says what became a path, what is uploaded instead and which folder was not found" do
    let
      none = { found: [], missed: [], folders: [], looked: true, finderRefused: false }
      pdf = { path: "/Users/j/Q3 report.pdf", folder: false }
      plans = { path: "/Users/j/Plans", folder: true }
      hint = "To let it look, allow Finder for the bridge in System Settings › Privacy & Security › Automation."
    dropNote none `shouldEqual` ""
    dropNote none { found = [ pdf ] } `shouldEqual` "Added the path of Q3 report.pdf. Not uploaded: Claude will read it on this Mac."
    dropNote none { found = [ plans ] } `shouldEqual` "Added the path of the folder Plans. Not uploaded: Claude will read it on this Mac."
    dropNote none { found = [ pdf, plans ] } `shouldEqual` "Added 2 paths: Q3 report.pdf, Plans. Not uploaded: Claude will read them on this Mac."
    dropNote none { found = [ pdf, plans, pdf, plans, pdf ] } `shouldEqual` "Added 5 paths: Q3 report.pdf, Plans, Q3 report.pdf and 2 more. Not uploaded: Claude will read them on this Mac."
    dropNote none { folders = [ "Plans" ] } `shouldEqual` "Couldn't get the path of the folder Plans. A folder can't be uploaded, so nothing was added for it."
    dropNote none { folders = [ "Plans", "src" ] } `shouldEqual` "Couldn't get the paths of 2 folders (Plans, src). A folder can't be uploaded, so nothing was added for them."
    -- one line per outcome (the panel draws each on its own line)
    dropNote none { found = [ pdf ], missed = [ { name: "a.zip", fits: true } ], folders = [ "Plans" ] }
      `shouldEqual` "Added the path of Q3 report.pdf. Not uploaded: Claude will read it on this Mac.\nCouldn't get the path of a.zip, so it goes with your message as an upload.\nCouldn't get the path of the folder Plans. A folder can't be uploaded, so nothing was added for it."
    dropNote none { missed = [ { name: "a.zip", fits: true }, { name: "b.txt", fits: true } ] } `shouldEqual` "Couldn't get the paths of 2 files (a.zip, b.txt), so they go with your message as uploads."
    dropNote none { missed = [ { name: "a.zip", fits: true }, { name: "big.mov", fits: false } ] } `shouldEqual` "Couldn't get the paths of 2 files (a.zip, big.mov): a.zip goes with your message as an upload."
    dropNote none { missed = [ { name: "big.mov", fits: false } ] } `shouldEqual` "Couldn't get the path of big.mov."
    dropNote none { folders = [ "Plans" ], finderRefused = true } `shouldEqual` ("Couldn't get the path of the folder Plans. A folder can't be uploaded, so nothing was added for it.\n" <> hint)
    dropNote none { found = [ pdf ], finderRefused = true } `shouldEqual` "Added the path of Q3 report.pdf. Not uploaded: Claude will read it on this Mac."
    -- the app (or the lookup refused): files go up without a word; a folder cannot be sent
    dropNote none { looked = false, missed = [ { name: "a.zip", fits: true } ] } `shouldEqual` ""
    dropNote none { looked = false, folders = [ "Plans" ] } `shouldEqual` "Can't send the folder Plans: pick the files in it."
    dropNote none { looked = false, folders = [ "Plans", "src" ], finderRefused = true } `shouldEqual` "Can't send 2 folders: pick the files in them."
  it "story #277: a drop split by the Mac's answer: paths (folders as the browser or the bridge says), files to upload, folders never" do
    let
      x name folder = { item: name, folder }
      loc paths folders = Just { paths, folders, finderRefused: false }
    dropSplit (loc [ Just "/a/Q3.pdf", Just "/a/Plans", Nothing, Nothing ] [ false, true ]) [ x "Q3.pdf" false, x "Plans" false, x "notes.txt" false, x "Old" true ]
      `shouldEqual` { found: [ { path: "/a/Q3.pdf", folder: false }, { path: "/a/Plans", folder: true } ], missedFiles: [ "notes.txt" ], missedFolders: [ "Old" ] }
    -- an older bridge (no folders): the browser's mark alone; the app or a refused lookup: nothing found
    dropSplit (loc [ Just "/a/Plans" ] []) [ x "Plans" true ] `shouldEqual` { found: [ { path: "/a/Plans", folder: true } ], missedFiles: [], missedFolders: [] }
    dropSplit (Nothing :: Maybe { paths :: Array (Maybe String), folders :: Array Boolean }) [ x "a.zip" false, x "Plans" true ] `shouldEqual` { found: [], missedFiles: [ "a.zip" ], missedFolders: [ "Plans" ] }
    -- past the 20th: never a path (a longer answer is not believed), a folder stays a folder
    let many = map (\n -> x ("f" <> show n) false) (A.range 1 20) <> [ x "file21" false, x "Dir22" true ]
    let r = dropSplit (loc (replicate 22 (Just "/a/x")) []) many
    r.missedFiles `shouldEqual` [ "file21" ]
    r.missedFolders `shouldEqual` [ "Dir22" ]
  it "story #277: a file's type label and size, as the chip and the bridge show them" do
    map fileType [ "a.pdf", "notes.Markdown", "Makefile", ".env", "x.tar.gz", "y.c" ] `shouldEqual` [ "PDF", "FILE", "FILE", "FILE", "GZ", "C" ]
    map sizeText [ 512.0, 12288.0, 2202009.0, 15728640.0 ] `shouldEqual` [ "512 B", "12 KB", "2.1 MB", "15 MB" ]
  it "story #277: the upload posts his name in a relay-safe query and answers path and line; no line is BadAnswer" do
    fileQuery "Q3 report (final)!.pdf" `shouldEqual` "name=Q3%20report%20%28final%29%21.pdf"
    let bytes = (unsafeCoerce unit :: ArrayBuffer)
    let ok = runMock (world [ Tuple "/v1/file" (Right (fromObject (O.fromFoldable [ Tuple "path" (fromString f1), Tuple "line" (fromString l1) ]))) ]) (uploadFile noProgress "a.pdf" bytes)
    (fst ok == Right { path: f1, line: l1 }) `shouldEqual` true
    (snd ok).calls `shouldEqual` [ "FILE a.pdf" ]
    (fst (runMock (world [ Tuple "/v1/file" (Right (fromObject (O.fromFoldable [ Tuple "path" (fromString f1) ]))) ]) (uploadFile noProgress "a.pdf" bytes)) == Left BadAnswer) `shouldEqual` true
  where
  mine = case _ of
    Mine m -> Just m
    _ -> Nothing
  snd' (Tuple _ b) = b
