-- | His pictures in a message (docs/plans/2026-12-11-board-send-pictures.md): the apps' convention (web/attach.js,
-- | BridgeChat ShotText). Each picture is uploaded with POST /v1/shot (a file on the Mac Claude can Read) and rides in the
-- | text as one "\n(screenshot: <path>)" line; a message of pictures alone is "(screenshot only)" and the lines. The
-- | watcher prints the text as is, so the AI gets each path. A bubble draws the lines as thumbnails.
-- | Story #277: any other file rides the same way, as the bridge's own "\n(file: <path>, <name>, <size>)" line (POST
-- | /v1/file answers it; bridge/files.mjs fileLine); a message of files alone is "(file only)". A bubble draws each as a
-- | chip: a type label, the name and the size.
module Component.ShotHelpers
  ( maxShots
  , fileMax
  , Shot
  , FileRef
  , picture
  , screenshot
  , joining
  , trayPictures
  , trayId
  , trayLabel
  , release
  , going
  , shotLine
  , outgoing
  , outgoingAll
  , outgoingShots
  , captured
  , shotFromOf
  , shotPlace
  , fileLines
  , msgFiles
  , fileType
  , sizeText
  , shotPaths
  , shotWords
  , shotName

  , room
  , myTurn
  , uploading
  , retryWait
  , shotBadge
  , shotTrouble
  , Trouble
  , TrayTrouble
  , trayTroubles
  , ready
  , canSendWith
  , tooMany
  , DropLook
  , dropSplit
  , dropNote
  , folderUnread
  ) where

import Prelude

import Data.Array (catMaybes, filter, head, length, mapMaybe, nub, null)
import Data.Array (index, mapWithIndex, take, takeWhile) as A
import Data.Int (ceil, floor, round) as I
import Data.Int (pow, toNumber)
import Data.Number.Format (fixed, toStringWith) as NF
import Data.String.Regex.Flags (noFlags)
import Data.Foldable (all, foldMap, minimum)
import Data.String (joinWith)
import Data.Array.NonEmpty as NEA
import Data.Either (hush)
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), drop, indexOf, joinWith, lastIndexOf, length, take, toUpper, trim) as S
import Data.String.CodeUnits as CU
import Data.String.Regex (Regex, match, regex, replace, test)
import Data.String.Regex.Flags (global)
import Data.String.Regex.Unsafe (unsafeRegex)
import Bridge.Types.Image (validShotName)

-- | At most this many in one message: the same number as the app's ShotText.max and the bridge's MESSAGE_SHOTS_MAX
-- | (tests/files.test.mjs fails when they differ).
maxShots :: Int
maxShots = 20

-- | The most a file is (bridge/files.mjs FILE_MAX): a bigger one is refused in the tray, before a byte is read.
fileMax :: Number
fileMax = 10.0 * 1024.0 * 1024.0

-- | A picture in the tray over the box: its preview (a blob: URL of the file he gave), and once uploaded its path on the
-- | Mac; an upload that failed for good keeps its reason (Send waits until he tries it again or takes it off).
-- | To-do #2270: sent, how much of the upload is sent (0 to 1; -1 while that is not known); an upload the road dropped
-- | is tried again by itself: tries so far, retryAt (when the next try starts; 0 when none waits) and why (the last
-- | try's failure, in words). again: Try again is offered on a failure (not for a picture that could not be read).
-- | A file (story #277) has no preview (url ""): file holds its name and size, and line, once uploaded, the bridge's
-- | "(file: …)" line for the message.
type Shot =
  { n :: Int
  , url :: String
  , path :: Maybe String
  , error :: Maybe String
  , file :: Maybe { name :: String, size :: Number }
  , line :: Maybe String
  , sent :: Number
  , tries :: Int
  , retryAt :: Number
  , why :: String
  , again :: Boolean
  -- | to-do #2291: the prepared picture's own object URL (the sent bubble draws it at once, never fetched back; to-do #3253: the viewer too)
  , full :: String
  -- | story #512: a screenshot the app took by itself says where it is from, and stays on this device until Send
  , from :: Maybe { short :: String, whole :: String }
  , held :: Boolean
  -- | to-do #3266: the camera button's, joined to the message: the inside of its own "(shot from: …)" line
  , place :: Maybe String
  }

-- | A picture in the tray (as before story #277).
picture :: Int -> String -> Shot
picture n url = { n, url, path: Nothing, error: Nothing, file: Nothing, line: Nothing, sent: -1.0, tries: 0, retryAt: 0.0, why: "", again: true, full: "", from: Nothing, held: false, place: Nothing }

-- | Story #512: a screenshot the app took when he pressed the device's screenshot buttons. He may have wanted it only in
-- | Photos, so nothing of it leaves the device before he presses Send (release).
screenshot :: Int -> String -> { short :: String, whole :: String } -> Shot
screenshot n url from = (picture n url) { from = Just from, held = true }

-- | To-do #3266: the camera button's, while words or a picture were in the message box: it joins them. He asked for it to
-- | go to Claude, so it goes up at once like a picture he picked. place: CaptureHelpers.shotFrom.
joining :: Int -> String -> { short :: String, whole :: String } -> String -> Shot
joining n url from place = (picture n url) { from = Just from, place = Just place }

-- | To-do #3253: the tray's pictures as the full-screen viewer opens them (files are not pictures): a name of its own
-- | for each, and the best copy at hand (the tile's own is small; `full` once it is made ready).
trayPictures :: Array Shot -> Array { n :: Int, pic :: { id :: String, label :: String }, url :: String }
trayPictures = filter (isNothing <<< _.file) >>> map \s ->
  { n: s.n, pic: { id: trayId s.n, label: trayLabel s }, url: if s.full /= "" then s.full else s.url }

trayId :: Int -> String
trayId n = "picture-to-send-" <> show n

trayLabel :: Shot -> String
trayLabel s = maybe "Picture to send" (\f -> "Screenshot of " <> f.whole <> ", to send") s.from

-- | Send pressed: the held ones go with this message. One taken after that press waits for the next.
release :: Array Shot -> Array Shot
release = map _ { held = false }

-- | What the message being sent carries.
going :: Array Shot -> Array Shot
going = filter (not <<< _.held)

-- | A file in a message: where the bridge keeps it, his name for it and its size as the line says it.
type FileRef = { path :: String, name :: String, size :: String }

shotLine :: String -> String
shotLine p = "(screenshot: " <> p <> ")"

-- | What Send sends: his words, then each picture's line (ShotText.outgoing).
outgoing :: String -> Array String -> String
outgoing text paths = outgoingAll text paths []

-- | His words, each picture's line, then each file's line (the bridge's own, as it answered the upload); words-less:
-- | "(screenshot only)" for pictures alone, "(file only)" when a file is in it.
outgoingAll :: String -> Array String -> Array String -> String
outgoingAll text paths = outgoingLines text (map shotLine paths)

outgoingLines :: String -> Array String -> Array String -> String
outgoingLines text pics lines
  | null pics && null lines = text
  | otherwise = (if text /= "" then text else if null lines then "(screenshot only)" else "(file only)") <> foldMap (\l -> "\n" <> l) (pics <> lines)

-- | The tray's message: a screenshot that joined it says where it is from, right over its own picture's line.
outgoingShots :: String -> Array Shot -> String
outgoingShots text shots = outgoingLines text (mapMaybe pic shots) (fileLines shots)
  where
  pic s = if isJust s.file then Nothing else s.path <#> \p -> maybe "" (\f -> fromLine f <> "\n") s.place <> shotLine p

fromLine :: String -> String
fromLine f = "(shot from: " <> f <> ")"

-- | Story #512: one screenshot sent from another screen (Component.Capture): his note, where it is from
-- | (CaptureHelpers.shotFrom), then the picture's line.
captured :: { note :: String, from :: String, path :: String } -> String
captured c = (if S.trim c.note == "" then "(screenshot only)" else S.trim c.note) <> "\n" <> fromLine c.from <> "\n" <> shotLine c.path

-- | The "(shot from: …)" line, only right over a picture's line (words he typed that look like it stay his words). The
-- | same pattern in BridgeChat ShotText and bridge/shot-lines.mjs (tests/fixtures/parity/shots.json).
fromRe :: Maybe Regex
fromRe = hush (regex "\\n\\(shot from: ([^)\\n]*)\\)(?=\\n\\(screenshot: [^)\\n]*\\))" noFlags)

-- | The same, every one of them: several screenshots can have joined one message (to-do #3266).
fromAllRe :: Maybe Regex
fromAllRe = hush (regex "\\n\\(shot from: ([^)\\n]*)\\)(?=\\n\\(screenshot: [^)\\n]*\\))" global)

-- | Where a message's screenshot is from, the whole of it ("Work, Now; 390 by 844"); the first one's when it has several.
shotFromOf :: String -> Maybe String
shotFromOf s = fromRe >>= \re -> match re s >>= \g -> join (NEA.index g 1)

-- | The place alone, for the caption under the picture ("Work, Now"); several: each once ("Work, Now and Plan").
shotPlace :: String -> Maybe String
shotPlace s = case nub (map place (mapMaybe from lines)) of
  [] -> Nothing
  ps -> Just (joinWith " and " ps)
  where
  lines = maybe [] NEA.toArray (fromAllRe >>= \re -> match re s)
  from l = l >>= \x -> shotFromOf (x <> "\n(screenshot: )")
  place f = maybe f (\i -> S.take i f) (S.indexOf (S.Pattern "; ") f)

-- | The uploaded files' lines, in tray order.
fileLines :: Array Shot -> Array String
fileLines = mapMaybe _.line

fileLineRe :: Maybe Regex
fileLineRe = hush (regex "\\n\\(file: (/[^,\\n]*), ([^\\n]*), ([0-9]+(?:\\.[0-9])? (?:B|KB|MB))\\)" global)

fileLineOne :: Maybe Regex
fileLineOne = hush (regex "^\\n\\(file: (/[^,\\n]*), ([^\\n]*), ([0-9]+(?:\\.[0-9])? (?:B|KB|MB))\\)$" noFlags)

-- | The files a message's lines carry, in order.
msgFiles :: String -> Array FileRef
msgFiles s = case fileLineRe >>= \re -> match re s of
  Just ms -> mapMaybe one (NEA.toArray ms)
  Nothing -> []
  where
  one ml = do
    l <- ml
    re <- fileLineOne
    g <- match re l
    let at i = join (NEA.index g i)
    path <- at 1
    name <- at 2
    size <- at 3
    pure { path, name, size }

-- | A file's type as its chip shows it: its extension in capitals (at most 4 letters), else "FILE".
fileType :: String -> String
fileType name = case S.lastIndexOf (S.Pattern ".") name of
  Just i | i > 0 ->
    let
      e = S.drop (i + 1) name
    in
      if S.length e >= 1 && S.length e <= 4 && test (unsafeRegex "^[A-Za-z0-9]+$" noFlags) e then S.toUpper e else "FILE"
  _ -> "FILE"

-- | 512 B, 12 KB, 2.1 MB (bridge/files.mjs sizeText).
sizeText :: Number -> String
sizeText b
  | b < 1024.0 = show (I.round b) <> " B"
  | b < 1024.0 * 1024.0 = show (I.round (b / 1024.0)) <> " KB"
  | otherwise =
      let
        mb = b / (1024.0 * 1024.0)
      in
        (if mb < 10.0 then NF.toStringWith (NF.fixed 1) mb else show (I.round mb)) <> " MB"

lineRe :: Maybe Regex
lineRe = hush (regex "\\n\\(screenshot: [^)\\n]*\\)" global)

-- | The paths a message's lines carry, in order (ShotText.paths).
shotPaths :: String -> Array String
shotPaths s = case lineRe >>= \re -> match re s of
  Just ms -> mapMaybe (map (\l -> S.take (S.length l - 15) (S.drop 14 l))) (NEA.toArray ms)
  Nothing -> []

-- | A bubble's words: the lines out (the thumbnails and chips show them); "(screenshot only)" and "(file only)" are no
-- | words at all.
shotWords :: String -> String
shotWords s =
  let
    hit = case lineRe, fileLineRe of
      Just a, Just b -> test a s || test b s
      _, _ -> false
  in
    if not hit then s
    else
      let
        noFrom = maybe s (\re -> replace re "" s) fromAllRe
        noShots = maybe noFrom (\re -> replace re "" noFrom) lineRe
        head = S.trim (maybe noShots (\re -> replace re "" noShots) fileLineRe)
      in
        if head == "(screenshot only)" || head == "(file only)" then "" else head

-- | The file name of a path, when it is one the bridge made.
shotName :: String -> Maybe String
shotName p =
  let
    n = case S.lastIndexOf (S.Pattern "/") p of
      Just i -> S.drop (i + 1) p
      Nothing -> p
  in
    if validShotName n then Just n else Nothing

-- | How many more fit in this message.
room :: Array Shot -> Int
room shots = max 0 (maxShots - length shots)

-- | May this one start? With 20 pictures picked at once only two are read and sent at a time, in the tray's order: the
-- | relay takes two long requests at once, and a phone cannot hold twenty open photos. One that is up, failed or waits
-- | to be tried again holds nobody back.
myTurn :: Int -> Array Shot -> Boolean
myTurn n shots = length (filter moving (A.takeWhile (\s -> s.n /= n) shots)) < 2
  where
  moving s = not s.held && isNothing s.path && isNothing s.line && isNothing s.error && s.retryAt <= 0.0

-- | To-do #2270: how long before the next try of an upload the road dropped: 2, 4, 8, 16 s, then every 30 s (tries: the
-- | failed tries so far, from 1). It goes on while the picture is in the tray: he can take it off, or press Try now.
retryWait :: Int -> Number
retryWait tries = if tries >= 5 then 30000.0 else 1000.0 * toNumber (pow 2 (max 1 tries))

-- | The few words on a picture's tile while it is not up: how much is sent ("42%"), "Waiting" before a try again,
-- | "Failed", or "" (up). A file's chip says more (shotTrouble).
shotBadge :: Shot -> String
shotBadge s
  | isJust s.error = "Failed"
  | isJust s.path || isJust s.line || s.held = ""
  | s.retryAt > 0.0 = "Waiting"
  | s.sent < 0.0 = "Starting"
  | otherwise = show (min 99 (I.floor (s.sent * 100.0))) <> "%"

-- | A line under the tray about a picture or file in trouble: its words, and whether it waits to be tried again (Try
-- | now) or failed for good (Try again, when `again`).
type Trouble = { words :: String, waiting :: Boolean }

-- | To-do #2270: what is wrong with one, in words he can read (never crammed in its tile), or Nothing.
shotTrouble :: Number -> Shot -> Maybe Trouble
shotTrouble now s = case s.error of
  Just e
    | isJust s.file -> Just { words: "Not uploaded: " <> e <> ". Send leaves it out.", waiting: false }
    | otherwise -> Just { words: "Couldn't upload this picture: " <> e <> ".", waiting: false }
  Nothing
    | isJust s.path || isJust s.line -> Nothing
    | s.retryAt > 0.0 ->
        let
          secs = max 1 (I.ceil ((s.retryAt - now) / 1000.0))
        in
          Just { words: "Not uploaded yet: " <> s.why <> ". Trying again in " <> show secs <> " s.", waiting: true }
    | otherwise -> Nothing -- a try again that is moving is an upload like any other: its tile's percent and bar (UI review)

-- | To-do #2270 UI review: the lines under the tray, one per kind of trouble however many pictures are in it (one line
-- | each pushed the box and Send off a small screen): the ones waiting to be tried again (Try now), the pictures that
-- | failed for good (Try again, Take it off), the files that failed (Take it off). Each tile says which: Waiting or
-- | Failed. `retry` and `off` are the tray numbers the buttons act on; an empty one is no button.
type TrayTrouble = { key :: String, words :: String, retry :: Array Int, retryLabel :: String, off :: Array Int, offLabel :: String }

trayTroubles :: Number -> Array Shot -> Array TrayTrouble
trayTroubles now shots = catMaybes [ waitLine, picLine, fileLine ]
  where
  waiting = filter (\s -> isNothing s.error && isNothing s.path && isNothing s.line && s.retryAt > 0.0) shots
  badPics = filter (\s -> isJust s.error && isNothing s.file) shots
  badFiles = filter (\s -> isJust s.error && isJust s.file) shots
  ns = map _.n
  again = ns <<< filter _.again
  offLabel xs = if length xs == 1 then "Take it off" else "Take them off"
  noun xs = if all (isJust <<< _.file) xs then "file" else if all (isNothing <<< _.file) xs then "picture" else "upload"
  counted xs = case length xs of
    1 -> case noun xs of
      "file" -> "File"
      "upload" -> "Upload"
      _ -> "Picture"
    k -> show k <> " " <> noun xs <> "s"
  firstWhy xs = fromMaybe "" (_.why <$> head xs)
  -- to-do #2291 UI review: a bare "HTTP 400" means nothing to him: it is the bridge saying no
  firstError xs = plainUp (fromMaybe "" (head xs >>= _.error))
  plainUp e = if S.take 5 e == "HTTP " then "the bridge refused it (" <> e <> ")" else e
  waitLine = if null waiting then Nothing else
    let
      secs = max 1 (I.ceil ((fromMaybe now (minimum (map _.retryAt waiting)) - now) / 1000.0))
    in
      Just { key: "waiting", words: counted waiting <> " not uploaded yet: " <> firstWhy waiting <> ". Trying again in " <> show secs <> " s.", retry: ns waiting, retryLabel: "Try now", off: [], offLabel: "" }
  picLine = if null badPics then Nothing else
    Just { key: "failed", words: (if length badPics == 1 then "Couldn't upload this picture: " else "Couldn't upload " <> show (length badPics) <> " pictures: ") <> firstError badPics <> ".", retry: again badPics, retryLabel: "Try again", off: ns badPics, offLabel: offLabel badPics }
  fileLine = if null badFiles then Nothing else
    Just { key: "files", words: "Not uploaded: " <> joinWith ", " (mapMaybe (map _.name <<< _.file) badFiles) <> " (" <> firstError badFiles <> "). Send leaves " <> (if length badFiles == 1 then "it" else "them") <> " out.", retry: again badFiles, retryLabel: "Try again", off: ns badFiles, offLabel: offLabel badFiles }

uploading :: Array Shot -> Boolean
uploading = not <<< null <<< filter (\s -> isNothing s.path && isNothing s.error)

-- | The uploaded pictures' paths (a file goes as its line: fileLines).
ready :: Array Shot -> Array String
ready = mapMaybe (\s -> if isJust s.file then Nothing else s.path)

-- | Send may send: nothing on its way, no failed picture still in the tray, and words or a picture. A file that failed
-- | (too big, say) never holds Send up: its chip says Send leaves it out (story #277 review).
canSendWith :: { draft :: String, sending :: Boolean, shots :: Array Shot, maxChars :: Int } -> Boolean
canSendWith c =
  not c.sending && not (uploading c.shots) && null (filter (\s -> isJust s.error && isNothing s.file) c.shots)
    && (S.trim c.draft /= "" || not (null (ready c.shots)) || not (null (fileLines c.shots)))
    && CU.length (outgoingShots (S.trim c.draft) c.shots) <= c.maxChars -- UTF-16 units, as the bridge counts (to-do #195)

-- | The note when he gave more than fit (kept: how many did).
tooMany :: Int -> String
tooMany kept
  | kept <= 0 = "This message is full: it takes at most " <> show maxShots <> " pictures or files. Send the rest in another message."
  | otherwise = "Added only the first " <> (if kept == 1 then "one" else show kept) <> ": a message takes at most " <> show maxShots <> " pictures or files. Send the rest in another message."

-- | Story #277: what came of a drop or paste of files and folders that are not pictures, on one line over the box.
-- | found: the paths typed into the box, each with whether it is a folder. missed: files not found, each with whether
-- | it fits the upload limit (those go up instead). folders: folders not found, by name (a folder is never uploaded).
-- | looked: the Mac's lookup answered (false: the app, or the lookup refused, where nothing is said about files).
type DropLook =
  { found :: Array { path :: String, folder :: Boolean }
  , missed :: Array { name :: String, fits :: Boolean }
  , folders :: Array String
  , looked :: Boolean
  , finderRefused :: Boolean
  }

-- | Story #277: a drop's files and folders after the Mac's lookup (Nothing: the app, or the lookup refused). The
-- | lookup answers for the first 20 at most; each found one is a path (a folder when the browser marked it or the bridge
-- | said so); the rest are files to upload and folders that never are.
dropSplit
  :: forall a r
   . Maybe { paths :: Array (Maybe String), folders :: Array Boolean | r }
  -> Array { item :: a, folder :: Boolean }
  -> { found :: Array { path :: String, folder :: Boolean }, missedFiles :: Array a, missedFolders :: Array a }
dropSplit loc xs =
  let
    paths = maybe [] (A.take 20 <<< _.paths) loc
    dirs = maybe [] _.folders loc
    rows = A.mapWithIndex (\i x -> { item: x.item, p: join (A.index paths i), d: x.folder || fromMaybe false (A.index dirs i) }) xs
    missed = filter (isNothing <<< _.p) rows
  in
    { found: mapMaybe (\r -> map (\p -> { path: p, folder: r.d }) r.p) rows
    , missedFiles: map _.item (filter (not <<< _.d) missed)
    , missedFolders: map _.item (filter _.d missed)
    }

dropNote :: DropLook -> String
dropNote d = S.joinWith "\n" (filter (_ /= "") [ named, missing, folderLine, hint ])
  where
  named = case d.found of
    [] -> ""
    [ one ] -> "Added the path of " <> (if one.folder then "the folder " else "") <> lastSegment one.path <> ". Not uploaded: Claude will read it on this Mac."
    many -> "Added " <> show (length many) <> " paths: " <> names (map (lastSegment <<< _.path) many) <> ". Not uploaded: Claude will read them on this Mac."
  fits = filter _.fits d.missed
  missing
    | not d.looked || null d.missed = ""
    | null fits = "Couldn't get the " <> pathOf d.missed <> "."
    | length fits == length d.missed = "Couldn't get the " <> pathOf d.missed <> ", so " <> (if length fits == 1 then "it goes with your message as an upload." else "they go with your message as uploads.")
    | otherwise = "Couldn't get the " <> pathOf d.missed <> ": " <> names (map _.name fits) <> (if length fits == 1 then " goes with your message as an upload." else " go with your message as uploads.")
  folderLine = case d.folders of
    [] -> ""
    [ one ] -> if d.looked then "Couldn't get the path of the folder " <> one <> ". A folder can't be uploaded, so nothing was added for it." else "Can't send the folder " <> one <> ": pick the files in it."
    fs -> if d.looked then "Couldn't get the paths of " <> show (length fs) <> " folders (" <> names fs <> "). A folder can't be uploaded, so nothing was added for them." else "Can't send " <> show (length fs) <> " folders: pick the files in them."
  hint = if d.finderRefused && d.looked && not (null d.missed && null d.folders) then "To let it look, allow Finder for the bridge in System Settings › Privacy & Security › Automation." else ""
  pathOf ms = case ms of
    [ m ] -> "path of " <> m.name
    _ -> "paths of " <> show (length ms) <> " files (" <> names (map _.name ms) <> ")"
  -- at most 3 names, then how many more
  names ns = S.joinWith ", " (A.take 3 ns) <> (if length ns > 3 then " and " <> show (length ns - 3) <> " more" else "")
  lastSegment p = case S.lastIndexOf (S.Pattern "/") p of
    Just i -> S.drop (i + 1) p
    Nothing -> p

-- | A file with no type whose bytes cannot be read (a pasted folder the browser did not mark): the chip says so.
folderUnread :: String
folderUnread = "can't be read: if it is a folder, pick the files in it"
