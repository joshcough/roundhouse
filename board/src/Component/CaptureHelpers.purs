-- | Story #512, phase 1 (docs/plans/2026-12-24-screenshot-to-chat.md): he presses the iPhone's or iPad's own screenshot
-- | buttons on any screen of the app; the app's picture of that screen goes into Chat's tray with the place it shows, and
-- | one short line says so where Chat is not on screen. The pure half: the place's name, what is never taken, the line.
module Component.CaptureHelpers
  ( Look
  , Place
  , placeOf
  , Secrets
  , secretShown
  , Line
  , lineMs
  , Verdict
  , verdict
  , joins
  , placeFrom
  , Joined
  , joined
  , Panel
  , panelWords
  , Sheet(..)
  , sheetWords
  , sheetShort
  , Origin
  , originPlaces
  , shotFrom
  , fromMax
  , Got(..)
  , placeWords
  , shotFromGot
  , OpenRow
  , About
  , aboutOf
  , aboutShown
  , Way(..)
  , WayIn
  , wayOf
  , stillDrawn
  , drawnHint
  , realOffered
  , Why(..)
  , whyWords
  , Cap
  , noteFits
  , canGo
  , encodeWaiting
  , decodeWaiting
  , tapRefusal
  , LineAct(..)
  , SendLine
  , sendLine
  ) where

import Prelude

import Bridge.Api (ApiError, errorText)
import Component.BoardHelpers (Pane(..))
import Component.ChatHelpers (Reply, maxChars, replyBody)
import Component.ShotHelpers (Shot, captured, maxShots, shotBadge)
import Data.Argonaut.Core (Json, fromBoolean, fromObject, fromString, stringify)
import Data.Array (catMaybes, drop, filter, length, null, take)
import Data.Int (ceil)
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, stripPrefix, stripSuffix, trim)
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (boolOr, field, obj, parse, str, strOr)
import Utils.Pictures (Prepared)

-- | What is on screen: a sheet over the lanes by its name, else the lanes in screen order.
type Look = { sheet :: Maybe String, lanes :: Array String }

-- | Where a screenshot is from: short, under its tile ("Plan", "Work, To do", "4 lanes"), and whole, for its label.
type Place = { short :: String, whole :: String }

placeOf :: Look -> Place
placeOf l = case l.sheet of
  Just s -> { short: s, whole: s }
  Nothing -> case length l.lanes of
    0 -> { short: "Roundhouse", whole: "Roundhouse" }
    n | n <= 2 -> let all = joinWith ", " l.lanes in { short: all, whole: all }
    n -> { short: show n <> " lanes", whole: joinWith ", " l.lanes }

-- | What could give a key away on the screen he pictured. settings: Settings is open (the codes and the profile's
-- | fields are drawn only there); qr: this Mac's pairing QR code and text; code: the code to type at the other Mac;
-- | pairing, token: what is typed in a profile's fields; askToken: what is typed where the board asks for its token.
type Secrets = { settings :: Boolean, qr :: Boolean, code :: Boolean, pairing :: String, token :: String, askToken :: String }

-- | What is showing, in words; Nothing when the screenshot may be taken.
secretShown :: Secrets -> Maybe String
secretShown s
  | s.settings && (s.qr || s.code || trim s.pairing /= "") = Just "a pairing code"
  | (s.settings && trim s.token /= "") || trim s.askToken /= "" = Just "a token"
  | otherwise = Nothing

-- | The line about a screenshot: its words, and whether a tap on it goes to Chat.
type Line = { text :: String, go :: Boolean }

-- | How long the line stays.
lineMs :: Number
lineMs = 6000.0

-- | take: the picture goes into the tray. full: Chat says that no more fit. line: what is said over the screen (nothing
-- | when Chat's tray is in front of him, unless the picture was left out).
type Verdict = { take :: Boolean, full :: Boolean, line :: Maybe Line }

verdict :: { secret :: Maybe String, room :: Int, chatSeen :: Boolean } -> Verdict
verdict v = case v.secret of
  Just what -> { take: false, full: false, line: Just { text: "Screenshot not added: " <> what <> " is showing", go: false } }
  Nothing ->
    let
      full = v.room <= 0
      words = if full then "Screenshot not added: Chat has " <> show maxShots <> " already" else "Screenshot is in Chat"
    in
      { take: not full, full, line: if v.chatSeen then Nothing else Just { text: words, go: true } }

-- | To-do #3266, the rule: the camera button's picture joins the message he is writing when there are words or a picture
-- | in its box (blanks are no words), or the app listens for it (its first words are on their way); else the sheet comes up. leaving: Send was pressed and what is in the box is on its
-- | way out already; stuck: a problem page is up, where Chat cannot be reached and the tray does not outlive a reload.
-- | The shared Swift chat has the same rule (AIWindowModel.captureJoins).
joins :: forall a. { draft :: String, shots :: Array a, listening :: Boolean, leaving :: Boolean, stuck :: Boolean } -> Boolean
joins b = not b.leaving && not b.stuck && (b.listening || trim b.draft /= "" || not (null b.shots))

-- | The tile's place: the sheet's own "From" words, whole, and in short.
placeFrom :: Origin -> Place
placeFrom o = (placeOf { sheet: sheetShort <$> o.sheet, lanes: o.lanes }) { whole = originPlaces o }

-- | What became of one that joins. take: it goes into the tray. text: what is said of it. shown: said on the screen too,
-- | not only to VoiceOver (with Chat in front of him its tile says it). undo: it can be taken off from where he is.
type Joined = { take :: Boolean, text :: String, shown :: Boolean, undo :: Boolean }

-- | got: there is a picture; hint: what in it is not as he sees it.
joined :: { got :: Boolean, room :: Int, hint :: Maybe String, chatSeen :: Boolean } -> Joined
joined j
  | not j.got = notTaken "No picture was taken: the board could not draw this screen. Take a screenshot the way you always do and attach it to your message."
  | j.room <= 0 = notTaken ("Screenshot not added: your message already has " <> show maxShots <> " pictures or files, the most it takes.")
  | otherwise = { take: true, text: "Added to your message" <> maybe "" (". " <> _) j.hint, shown: not j.chatSeen || isJust j.hint, undo: not j.chatSeen }

notTaken :: String -> Joined
notTaken text = { take: false, text, shown: true, undo: false }

-- ---------------------------------------------------------------- phase 2: the camera button (Component.Capture)

-- | One panel on screen as the words need it. title: the tab's own word ("PRs" or "MRs"); sub: the To do list's
-- | sub-tab; open: the open story, epic or ticket by its reference.
type Panel = { pane :: Pane, title :: String, starred :: Boolean, pictures :: Boolean, finished :: Boolean, sub :: String, graph :: Boolean, open :: Maybe String }

-- | "Chat, Starred", "Work, Now", "To do, Needs you, graph", "Plan, acme/app#12".
panelWords :: Panel -> String
panelWords p = joinWith ", " (filter (_ /= "") ([ p.title ] <> extra))
  where
  graph = if p.graph then "graph" else ""
  extra = case p.pane of
    Chat -> [ if p.starred then "Starred" else if p.pictures then "Pictures" else "" ]
    Agents -> [ if p.finished then "Finished" else "Now" ]
    Todos -> [ p.sub, graph ]
    Changes -> [ graph ]
    _ -> [ fromMaybe "" p.open, if isJust p.open then "" else graph ]

-- | What lies over the lanes. ChangesOf: the row's words, and the file open in it; the others that carry a name: the
-- | Settings tab, the graph's panel, the watcher, the problem page's title.
data Sheet
  = PictureSheet
  | OwnSheet
  | ChangesOf String (Maybe String)
  | WatcherRun String
  | GraphOf String
  | UpdateSheet
  | KeysSheet
  | SearchSheet
  | SettingsOn String
  | Problem String

sheetWords :: Sheet -> String
sheetWords = case _ of
  PictureSheet -> "A picture, full screen"
  OwnSheet -> "The screenshot sheet"
  ChangesOf row file -> "Changes of " <> row <> maybe "" (", " <> _) file
  WatcherRun name -> "Watcher run: " <> name
  GraphOf panel -> "Graph of " <> panel
  UpdateSheet -> "Update ready"
  KeysSheet -> "Keys"
  SearchSheet -> "Search"
  SettingsOn tab -> "Settings, " <> tab
  Problem title -> "Problem page: " <> fromMaybe title (stripSuffix (Pattern ".") title)

-- | The same in a word or two, under a picture's tile in Chat's tray (phase 1).
sheetShort :: Sheet -> String
sheetShort = case _ of
  PictureSheet -> "Picture"
  OwnSheet -> "The screenshot sheet"
  ChangesOf _ _ -> "Changes"
  WatcherRun _ -> "Watcher run"
  GraphOf _ -> "Graph"
  UpdateSheet -> "Update"
  KeysSheet -> "Keys"
  SearchSheet -> "Search"
  SettingsOn _ -> "Settings"
  Problem _ -> "Bridge problem"

-- | Where a screenshot is from: a sheet over the lanes, else each lane's words in screen order; the project picked; the
-- | opened rows on screen ("" for one its lane names already); the window in points; the text size when it is not the
-- | default.
type Origin = { sheet :: Maybe Sheet, lanes :: Array String, project :: Maybe String, open :: Array String, w :: Int, h :: Int, text :: Maybe String }

-- | The most characters of a "(shot from: …)" line's inside.
fromMax :: Int
fromMax = 200

-- | The places alone, as the sheet's From says them.
originPlaces :: Origin -> String
originPlaces o = maybe (joinWith " | " o.lanes) sheetWords o.sheet

-- | The inside of the message's "(shot from: …)" line. Never a bracket or a new line (the line's own end), nor a ";" in a
-- | name (it ends the place). Too long: the places give way, never the size.
shotFrom :: Origin -> String
shotFrom = shotFromGot ThisPage

-- | What the picture shows: this page; another window he picked in the browser's own question (Safari and Firefox let
-- | him pick, and another tab can be picked too); or a picture he chose himself.
data Got = ThisPage | OtherWindow | Chosen

derive instance Eq Got

-- | The sheet's From.
placeWords :: Got -> Origin -> String
placeWords g o = case g of
  ThisPage -> originPlaces o
  OtherWindow -> "a window you picked in the browser"
  Chosen -> "a picture you chose"

-- | shotFrom for any of them. The board cannot know what another window or a chosen picture shows, so the line says what
-- | it is, and what the board showed then.
shotFromGot :: Got -> Origin -> String
shotFromGot got o = lead <> cut (fromMax - CU.length lead - CU.length tail) places <> tail
  where
  lead = case got of
    ThisPage -> ""
    OtherWindow -> "a window picked in the browser; the board showed "
    Chosen -> "a chosen picture; the board showed "
  places = if trim (clean (originPlaces o)) == "" then "Roundhouse" else clean (originPlaces o)
  rows = map (cut (if got == ThisPage then 40 else 20) <<< clean) (filter (_ /= "") o.open)
  opened = if rows == [] then "" else "; open: " <> joinWith ", " (take 2 rows <> (if length rows > 2 then [ "+" <> show (length (drop 2 rows)) <> " more" ] else []))
  -- short enough beside each other that the places always keep some room
  tail = maybe "" (\p -> "; project " <> cut (if rows == [] then 60 else 30) (clean p)) o.project <> opened <> "; " <> show o.w <> " by " <> show o.h <> maybe "" (\t -> ", text " <> clean t) o.text
  clean = one "(" "" >>> one ")" "" >>> one "\n" " " >>> one "\r" " " >>> one ";" ","
  one a b = replaceAll (Pattern a) (Replacement b)
  cut n t = if CU.length t <= n then t else CU.take (n - 1) t <> "…"

-- | One opened row on screen (or an open story's or ticket's page): its words in the message's line, and the Reply its
-- | own Reply button gives, with that reply's chip. question: it is an open question.
type OpenRow = { word :: String, chip :: String, reply :: Reply, question :: Boolean }

-- | The row the message is a reply to.
type About = { chip :: String, reply :: Json, question :: Boolean }

-- | Exactly one row open: the message is about it. Several: about none (the line names them).
aboutOf :: Array OpenRow -> Maybe About
aboutOf = case _ of
  [ r ] -> Just { chip: r.chip, reply: replyBody r.reply, question: r.question }
  _ -> Nothing

-- | The sheet's chip: "About: to-do #25 Limiter flag".
aboutShown :: String -> String
aboutShown chip = "About: " <> fromMaybe chip (stripPrefix (Pattern "Re: ") chip)

-- | Who takes the picture when the button is pressed: the app; or the page draws itself (Utils.Draw), with nobody asked.
-- | share: the browser's own capture can be asked for as well, from the sheet.
data Way = AppTakes | PageDraws { share :: Boolean }

derive instance Eq Way
instance Show Way where
  show = case _ of
    AppTakes -> "the app"
    PageDraws w -> if w.share then "the page, or the browser" else "the page"

-- | app: the board runs in the iPhone's or iPad's app; offered: the app (or the screenshots run's stand-in) says it takes
-- | pictures; macShell: the old Mac app's window; share: this browser can capture this page.
type WayIn = { app :: Boolean, offered :: Boolean, macShell :: Boolean, share :: Boolean }

-- | Nothing: no button (the retired Mac window). An app from before the button draws the page like a browser, but its web
-- | view is never asked for a capture.
wayOf :: WayIn -> Maybe Way
wayOf w
  | w.offered = Just AppTakes
  | w.macShell = Nothing
  | otherwise = Just (PageDraws { share: w.share && not w.app })

-- | The line under a drawn picture: what in it is not as he sees it. Nothing: it is all there.
drawnHint :: { missing :: Int, blanked :: Int } -> Maybe String
drawnHint d = case catMaybes [ secret, gone ] of
  [] -> Nothing
  ls -> Just (joinWith " " ls)
  where
  secret = if d.blanked > 0 then Just "The code or token on this screen is covered in the picture." else Nothing
  gone
    | d.missing <= 0 = Nothing
    | d.missing == 1 = Just "One picture on this screen could not be drawn: it is an empty box here."
    | otherwise = Just (show d.missing <> " pictures on this screen could not be drawn: they are empty boxes here.")

-- | May the browser's own picture be asked for in place of the drawn one? Never while a secret is on the screen: it
-- | would be in that one.
realOffered :: Maybe Way -> Maybe String -> Boolean
realOffered way secret = case way of
  Just (PageDraws w) -> w.share && isNothing secret
  _ -> false

-- | Why the sheet has no picture yet.
-- | The browser was asked for its picture and gave none.
stillDrawn :: String
stillDrawn = "The browser took no picture. This is the one the board drew."

data Why = SaidNo | CannotHere | DidNotWork

derive instance Eq Why

whyWords :: Why -> String
whyWords = case _ of
  SaidNo -> "No picture was taken: the browser was not allowed to. Ask it again, or choose a picture you already have."
  CannotHere -> "The board could not draw this screen here. Take a screenshot the way you always do, then choose it."
  DidNotWork -> "No picture was taken: it did not work here. Ask the browser for one, or choose a picture you already have."

-- | The one capture: its picture (never in Chat's tray; ShotHelpers.Shot, so the upload is the tray's own), where it is
-- | from (place: the sheet's words, from: the message's line),
-- | the row it is about, his note, the bytes once made ready. why: there is no picture yet, and why; hint: one line about
-- | the picture; got: what it shows. going: he pressed Send; started: its upload began; kept: the device holds it until
-- | it is queued (Nothing: not known yet).
type Cap =
  { shot :: Shot
  , place :: String
  , from :: String
  , about :: Maybe About
  , why :: Maybe Why
  , hint :: Maybe String
  , got :: Got
  , note :: String
  , prep :: Maybe Prepared
  , going :: Boolean
  , started :: Boolean
  , kept :: Maybe Boolean
  }

-- | How many characters the message is past the limit with this note (0: it fits). The picture's path is not known
-- | before the upload: 200 characters are kept for it.
noteFits :: forall r. Int -> { note :: String, from :: String | r } -> Int
noteFits most c = max 0 (CU.length (captured { note: c.note, from: c.from, path: "" }) + 200 - most)

-- | May Send send it: not on its way yet, a picture that can go, a note that fits.
canGo :: Cap -> Boolean
canGo c = not (c.going || isJust c.why || isJust c.shot.error || noteFits maxChars c > 0)

-- | What is kept on the device beside the picture's bytes while it is sent (Prefs "capture").
encodeWaiting :: forall r. { place :: String, from :: String, note :: String, about :: Maybe About | r } -> String
encodeWaiting c = stringify (fromObject (O.fromFoldable ([ Tuple "place" (fromString c.place), Tuple "from" (fromString c.from), Tuple "note" (fromString c.note) ] <> maybe [] about c.about)))
  where
  about a = [ Tuple "chip" (fromString a.chip), Tuple "reply" a.reply, Tuple "question" (fromBoolean a.question) ]

decodeWaiting :: String -> Maybe { place :: String, from :: String, note :: String, about :: Maybe About }
decodeWaiting s = do
  o <- parse s >>= obj
  from <- str o "from"
  pure { from, place: strOr from o "place", note: strOr "" o "note", about: (\chip reply -> { chip, reply, question: boolOr false o "question" }) <$> str o "chip" <*> field o "reply" }

-- | Why the camera button does nothing now, in words; Nothing: it takes a picture.
tapRefusal :: Maybe Cap -> Maybe String
tapRefusal = case _ of
  Just c | c.going -> Just "The last screenshot is still being sent"
  Just _ -> Just "A screenshot is already open"
  Nothing -> Nothing

data LineAct = TryNow | TryAgain | OpenChat

derive instance Eq LineAct
instance Show LineAct where
  show = case _ of
    TryNow -> "Try now"
    TryAgain -> "Try again"
    OpenChat -> "Open Chat"

-- | The status line about a capture that is being sent: its words, the one thing to press, and whether it can be let go.
type SendLine = { text :: String, act :: Maybe LineAct, discard :: Boolean, bad :: Boolean }

-- | cap: the capture (nothing is said while its sheet is open); stuck: a problem page is up, so nothing can go; refused: the bridge said no to a queued one; queued: one in
-- | the queue, with why it waits when the road failed; said: the last thing that happened (sent, or could not be taken).
sendLine :: { cap :: Maybe Cap, stuck :: Boolean, refused :: Maybe ApiError, queued :: Maybe { wait :: Maybe String }, said :: Maybe { text :: String, sent :: Boolean }, chatSeen :: Boolean, now :: Number } -> Maybe SendLine
sendLine i
  | Just c <- i.cap, not c.going = Nothing
  | Just c <- i.cap, i.stuck, not c.started = Just { text: "Screenshot kept. It is sent when the board works again." <> (if c.kept == Just false then " Keep Roundhouse open until then." else ""), act: Nothing, discard: true, bad: true }
  | Just c <- i.cap = Just (uploadLine i.now c)
  | Just e <- i.refused = Just { text: "Screenshot not sent, but kept: " <> errorText e, act: Just TryAgain, discard: true, bad: true }
  | Just q <- i.queued = Just { text: fromMaybe "Sending the screenshot…" q.wait, act: Nothing, discard: false, bad: isJust q.wait }
  | Just d <- i.said = Just { text: d.text, act: if d.sent && not i.chatSeen then Just OpenChat else Nothing, discard: false, bad: not d.sent }
  | otherwise = Nothing

uploadLine :: Number -> Cap -> SendLine
uploadLine now c = case c.shot.error of
  Just e -> { text: "Screenshot not sent, but kept: " <> e, act: if c.shot.again then Just TryAgain else Nothing, discard: true, bad: true }
  Nothing
    | c.shot.retryAt > 0.0 -> { text: "Screenshot not sent yet, but kept: " <> c.shot.why <> ". Trying again in " <> show (max 1 (ceil ((c.shot.retryAt - now) / 1000.0))) <> " s", act: Just TryNow, discard: true, bad: true }
    | otherwise ->
        { text: joinWith " " (catMaybes [ Just "Sending the screenshot…", percent c.shot, if c.kept == Just false then Just "Keep Roundhouse open until this is sent." else Nothing ]), act: Nothing, discard: false, bad: false }
  where
  percent s = case shotBadge s of
    "" -> Nothing
    "Starting" -> Nothing
    b -> Just b
