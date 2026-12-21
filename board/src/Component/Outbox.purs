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
  , PendingIn
  , pendingLine
  , landed
  , landedWindow
  , encodeOutbox
  , decodeOutbox
  ) where

import Prelude

import Bridge.Api (ApiError(..))
import Bridge.Types.Thread (ThreadRow(..))
import Component.ShotHelpers (Shot, fileLines, outgoingAll, ready, uploading)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromNumber, fromObject, fromString, stringify, toArray)
import Data.Array (any, catMaybes, filter, null)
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
sendCheck c =
  let
    n = CU.length (outgoingAll (S.trim c.draft) (ready c.shots) (fileLines c.shots)) -- UTF-16 units, as the bridge counts (to-do #195)
  in
    if S.trim c.draft == "" && null c.shots then Empty
    else if any (\s -> isJust s.error && isNothing s.file) c.shots then Fix "a picture did not upload: take it off (✕) first"
    else if uploading c.shots then WaitUpload
    else if S.trim c.draft == "" && null (ready c.shots) && null (fileLines c.shots) then Empty -- only files that failed: nothing goes
    else if n > c.maxChars then Fix ("too long: " <> show n <> " of at most " <> show c.maxChars <> " characters")
    else Go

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

encodeOutbox :: Array Outgoing -> String
encodeOutbox q = stringify (fromArray (map one q))
  where
  one o = fromObject $ O.fromFoldable $
    [ Tuple "key" (fromNumber (toNumber o.key)), Tuple "text" (fromString o.text), Tuple "words" (fromString o.words), Tuple "pics" (fromNumber (toNumber o.pics)), Tuple "at" (fromNumber o.at) ]
      <> maybe [] (\r -> [ Tuple "reply" r ]) o.reply
      <> maybe [] (\a -> [ Tuple "answers" (fromBoolean a) ]) o.answers
      <> maybe [] (\c -> [ Tuple "chip" (fromString c) ]) o.chip

decodeOutbox :: String -> Array Outgoing
decodeOutbox s = fromMaybe [] (parse s >>= toArray) # map one # catMaybes # filter (\o -> o.text /= "")
  where
  one j = do
    o <- obj j
    key <- int o "key"
    text <- str o "text"
    at <- num o "at"
    pure { key, text, words: fromMaybe text (str o "words"), pics: fromMaybe 0 (int o "pics"), reply: field o "reply", answers: bool o "answers", chip: str o "chip", at, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }
