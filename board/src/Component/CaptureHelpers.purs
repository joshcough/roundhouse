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
  , Panel
  , panelWords
  , Origin
  , originPlaces
  , shotFrom
  , fromMax
  , Cap
  , noteFits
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
import Component.ShotHelpers (Shot, captured, maxShots, shotBadge)
import Data.Argonaut.Core (fromObject, fromString, stringify)
import Data.Array (catMaybes, filter, length)
import Data.Int (ceil)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, trim)
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (obj, parse, str, strOr)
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

-- ---------------------------------------------------------------- phase 2: the camera button (Component.Capture)

-- | One panel on screen as the words need it. title: the tab's own word ("PRs" or "MRs"); sub: the To do list's
-- | sub-tab; open: the open story, epic or ticket by its reference.
type Panel = { pane :: Pane, title :: String, starred :: Boolean, finished :: Boolean, sub :: String, graph :: Boolean, open :: Maybe String }

-- | "Chat, Starred", "Work, Now", "To do, Needs you, graph", "Plan, acme/app#12".
panelWords :: Panel -> String
panelWords p = joinWith ", " (filter (_ /= "") ([ p.title ] <> extra))
  where
  graph = if p.graph then "graph" else ""
  extra = case p.pane of
    Chat -> [ if p.starred then "Starred" else "" ]
    Agents -> [ if p.finished then "Finished" else "Now" ]
    Todos -> [ p.sub, graph ]
    Changes -> [ graph ]
    _ -> [ fromMaybe "" p.open, if isJust p.open then "" else graph ]

-- | Where a screenshot is from: a sheet over the lanes, else each lane's words in screen order; the project picked; the
-- | window in points; the text size when it is not the default.
type Origin = { sheet :: Maybe String, lanes :: Array String, project :: Maybe String, w :: Int, h :: Int, text :: Maybe String }

-- | The most characters of a "(shot from: …)" line's inside.
fromMax :: Int
fromMax = 200

-- | The places alone, as the sheet's From says them.
originPlaces :: Origin -> String
originPlaces o = fromMaybe (joinWith " | " o.lanes) o.sheet

-- | The inside of the message's "(shot from: …)" line. Never a bracket or a new line (the line's own end), nor a ";" in a
-- | name (it ends the place). Too long: the places give way, never the size.
shotFrom :: Origin -> String
shotFrom o = cut (fromMax - CU.length tail) places <> tail
  where
  places = if trim (clean (originPlaces o)) == "" then "Roundhouse" else clean (originPlaces o)
  tail = maybe "" (\p -> "; project " <> cut 60 (clean p)) o.project <> "; " <> show o.w <> " by " <> show o.h <> maybe "" (\t -> ", text " <> clean t) o.text
  clean = one "(" "" >>> one ")" "" >>> one "\n" " " >>> one "\r" " " >>> one ";" ","
  one a b = replaceAll (Pattern a) (Replacement b)
  cut n t = if CU.length t <= n then t else CU.take (n - 1) t <> "…"

-- | The one capture: its picture (never in Chat's tray; ShotHelpers.Shot, so the upload is the tray's own), where it is
-- | from (place: the sheet's words, from: the message's line), his note, the bytes once made ready. going: he pressed
-- | Send; started: its upload began; kept: the device holds it until it is queued (Nothing: not known yet).
type Cap = { shot :: Shot, place :: String, from :: String, note :: String, prep :: Maybe Prepared, going :: Boolean, started :: Boolean, kept :: Maybe Boolean }

-- | How many characters the message is past the limit with this note (0: it fits). The picture's path is not known
-- | before the upload: 200 characters are kept for it.
noteFits :: forall r. Int -> { note :: String, from :: String | r } -> Int
noteFits maxChars c = max 0 (CU.length (captured { note: c.note, from: c.from, path: "" }) + 200 - maxChars)

-- | What is kept on the device beside the picture's bytes while it is sent (Prefs "capture").
encodeWaiting :: forall r. { place :: String, from :: String, note :: String | r } -> String
encodeWaiting c = stringify (fromObject (O.fromFoldable [ Tuple "place" (fromString c.place), Tuple "from" (fromString c.from), Tuple "note" (fromString c.note) ]))

decodeWaiting :: String -> Maybe { place :: String, from :: String, note :: String }
decodeWaiting s = do
  o <- parse s >>= obj
  from <- str o "from"
  pure { from, place: strOr from o "place", note: strOr "" o "note" }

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

-- | cap: the capture (nothing is said while its sheet is open); refused: the bridge said no to a queued one; queued: one in
-- | the queue, with why it waits when the road failed; said: the last thing that happened (sent, or could not be taken).
sendLine :: { cap :: Maybe Cap, refused :: Maybe ApiError, queued :: Maybe { wait :: Maybe String }, said :: Maybe { text :: String, sent :: Boolean }, chatSeen :: Boolean, now :: Number } -> Maybe SendLine
sendLine i
  | Just c <- i.cap, not c.going = Nothing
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
