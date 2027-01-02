-- | To-do #1999 (chat #1947): "Why would it ever be grey if connected? Should go to the bridge and you pick it up when
-- | ready. That's why we have the check marks." Send used to be grey while the last message was on its way (up to 25 s
-- | through the relay, 75 s in the app), while a picture uploaded, while the app waited for dictated words, and past the
-- | length cap, with no word why. Now Send queues: the message leaves the box at once as a pending bubble of his that
-- | says in words what it waits for, and Board.purs sends the queue to the bridge in order, again until each lands (the
-- | ticks then show when Claude picked it up). Only a refusal (the bridge said no: too long, a bad reply) brings the words
-- | back to the box with why. The queue is kept on the device (Prefs "outbox"), so a reload or the app closing loses
-- | nothing. Pure: the decisions, so a spec pins them (Test.OutboxSpec).
module Component.Outbox
  ( Outgoing
  , SendCheck(..)
  , sendCheck
  , retryable
  , pictureFailed
  , PendingIn
  , pendingLine
  , landed
  , landedRow
  , landedWindow
  , encodeOutbox
  , decodeOutbox
  , queuedAnswers
  , answerOf
  , sendNoteOf
  , emptyHintMs
  ) where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.Types.Thread (ThreadRow(..), starKey)
import Component.ShotHelpers (Shot, fileLines, going, outgoingShots, ready, uploading)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromNumber, fromObject, fromString, stringify, toArray)
import Data.Array (any, catMaybes, filter, find, null, reverse)
import Data.Int (ceil, toNumber)
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String as S
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (bool, field, int, num, obj, parse, str)

-- | One message waiting to land. text: what goes (his words and the pictures' and files' lines); words and pics: what
-- | the pending bubble shows; reply, answers, chip: the reply it carries (ChatHelpers.replyBody, story #361's answers,
-- | the chip's words). tries, nextAt, error, inFlight: the sending (never kept on the device).
type Outgoing =
  { key :: Int
  , text :: String
  , words :: String
  , pics :: Int
  , reply :: Maybe Json
  , answers :: Maybe Boolean
  , chip :: Maybe String
  -- | #2005: the note question row (--ask) this answers: an option tapped in a note goes through the queue too
  , qid :: Maybe Int
  -- | story #512: a screenshot sent from another screen; a refusal goes to its own line, never into the message box
  , capture :: Boolean
  , at :: Number
  , tries :: Int
  , nextAt :: Number
  , error :: Maybe String
  , inFlight :: Boolean
  }

-- | What Send does with the box. Empty: nothing to send (the one time Send is grey). Go: it queues. WaitUpload: a
-- | picture or file is still uploading; the message goes by itself once it is up. Fix: why it cannot go as it is.
data SendCheck = Empty | Go | WaitUpload | Fix String

derive instance Eq SendCheck
instance Show SendCheck where
  show = case _ of
    Empty -> "Empty"
    Go -> "Go"
    WaitUpload -> "WaitUpload"
    Fix s -> "Fix " <> show s

sendCheck :: { draft :: String, shots :: Array Shot, maxChars :: Int } -> SendCheck
sendCheck c0 =
  let
    c = c0 { shots = going c0.shots } -- story #512: a held screenshot is not in this message
    n = CU.length (outgoingShots (S.trim c.draft) c.shots) -- UTF-16 units, as the bridge counts (to-do #195)
  in
    if S.trim c.draft == "" && null c.shots then Empty
    else if any (\s -> isJust s.error && isNothing s.file) c.shots then Fix pictureFailed
    else if uploading c.shots then WaitUpload
    else if S.trim c.draft == "" && null (ready c.shots) && null (fileLines c.shots) then Empty -- only files that failed: nothing goes
    else if n > c.maxChars then Fix ("too long: " <> show n <> " of at most " <> show c.maxChars <> " characters")
    else Go

-- | To-do #2270: why Send cannot go while a picture failed for good (its own line under the tray has Try again; the
-- | box's Retry would only say this again, so it is not shown with it).
pictureFailed :: String
pictureFailed = "a picture is not uploaded. Press Try again under the pictures, or take it off"

-- | Tried again: the road did not answer, or answered that it is busy or broken. Anything else is the bridge's no.
retryable :: ApiError -> Boolean
retryable = case _ of
  Unreachable -> true
  BadAnswer -> true
  Failed s _ -> s == 0 || s == 429 || s >= 500
  _ -> false

type PendingIn = { offline :: Boolean, reconnecting :: Boolean, now :: Number }

-- | The words under a pending bubble.
pendingLine :: PendingIn -> Outgoing -> String
pendingLine c o
  | o.inFlight = "Sending…"
  | c.offline = "Not sent yet: the bridge is not answering. It goes by itself when the bridge answers"
  | c.reconnecting = "Not sent yet: reconnecting to the bridge. It goes by itself"
  | Just e <- o.error =
      let
        s = ceil ((o.nextAt - c.now) / 1000.0)
      in
        "Not sent yet: " <> e <> ". " <> (if s > 0 then "Trying again in " <> show s <> " s" else "Trying again now")
  | otherwise = "Waiting to send"

-- | How far back a message of his with the same words counts as this one having landed.
landedWindow :: Number
landedWindow = 60000.0

-- | A send whose answer was lost (the road timed out after the bridge took it): the thread holds his message with
-- | these words, from about when it was queued. Then it is not sent again.
landed :: Outgoing -> Array ThreadRow -> Boolean
landed o = any case _ of
  Msg m -> m.text == o.text && m.t >= o.at - landedWindow
  _ -> false

-- | The message it became ("msg:12"), as the thread holds it.
landedRow :: Outgoing -> Array ThreadRow -> Maybe String
landedRow o rows = starKey <$> find (\r -> landed o [ r ]) (reverse rows)

encodeOutbox :: Array Outgoing -> String
encodeOutbox q = stringify (fromArray (map one q))
  where
  one o = fromObject $ O.fromFoldable $
    [ Tuple "key" (fromNumber (toNumber o.key)), Tuple "text" (fromString o.text), Tuple "words" (fromString o.words), Tuple "pics" (fromNumber (toNumber o.pics)), Tuple "at" (fromNumber o.at) ]
      <> maybe [] (\r -> [ Tuple "reply" r ]) o.reply
      <> maybe [] (\a -> [ Tuple "answers" (fromBoolean a) ]) o.answers
      <> maybe [] (\c -> [ Tuple "chip" (fromString c) ]) o.chip
      <> maybe [] (\q -> [ Tuple "qid" (fromNumber (toNumber q)) ]) o.qid
      <> (if o.capture then [ Tuple "capture" (fromBoolean true) ] else [])

decodeOutbox :: String -> Array Outgoing
decodeOutbox s = fromMaybe [] (parse s >>= toArray) # map one # catMaybes # filter (\o -> o.text /= "")
  where
  one j = do
    o <- obj j
    key <- int o "key"
    text <- str o "text"
    at <- num o "at"
    pure { key, text, words: fromMaybe text (str o "words"), pics: fromMaybe 0 (int o "pics"), reply: field o "reply", answers: bool o "answers", chip: str o "chip", qid: int o "qid", capture: bool o "capture" == Just true, at, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }

-- | #2005: the note questions whose answer waits in the queue, with the option (the note's card says so, no buttons:
-- | a second tap can never send it twice).
queuedAnswers :: Array Outgoing -> Array { id :: Int, option :: String }
queuedAnswers = catMaybes <<< map \o -> o.qid <#> \id -> { id, option: o.words }

-- | #2005: an option tapped in a note's question (row `id`) as a message in the queue: the option's words replying to
-- | the row (the bridge closes the row as answered, as the To do lane's own send). Nothing when one already waits.
answerOf :: { key :: Int, id :: Int, option :: String, question :: String, reply :: Json, at :: Number } -> Array Outgoing -> Maybe Outgoing
answerOf a q
  | any (\o -> o.qid == Just a.id) q = Nothing
  | otherwise = Just { key: a.key, text: a.option, words: a.option, pics: 0, reply: Just a.reply, answers: Nothing, chip: Just ("Claude asked: " <> a.question), qid: Just a.id, capture: false, at: a.at, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }

-- | #2005: how long the empty-box line stays after a tap on Send.
emptyHintMs :: Number
emptyHintMs = 5000.0

-- | The line over the box about Send: a picture still uploading (it goes by itself), or (#2005) Send tapped with
-- | nothing in the box, in words: Send looks disabled then, but a tap is never a dead button.
sendNoteOf :: { waitUpload :: Boolean, hintAt :: Number, now :: Number } -> Maybe String
sendNoteOf c
  | c.waitUpload = Just "Sends by itself once the upload finishes"
  | c.hintAt > 0.0 && c.now - c.hintAt < emptyHintMs = Just "Nothing to send yet: type a message or attach a picture first"
  | otherwise = Nothing
