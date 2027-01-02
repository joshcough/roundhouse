-- | To-do #4293: an answer to an earlier message, sent while he is not at the chat's end, moves nothing: he reads on where
-- | he was, and a small line over the box says what became of it. Pure: what Send does with the view, and the line's words.
-- | Board.purs holds the view still and takes him to the message and back.
module Component.StayReply
  ( After(..)
  , Line
  , Stay
  , add
  , after
  , back
  , heard
  , lineMs
  , lineOf
  , quoteKey
  , sent
  ) where

import Prelude

import Bridge.Types.Thread (Quote)
import Component.ChatHelpers (Reply)
import Component.Outbox (Outgoing, PendingIn)
import Data.Array (any, filter, find, head, last, snoc)
import Data.Maybe (Maybe(..), isNothing, maybe)

-- | Stay: nothing moves. Skipped: to the end, and the unread messages above it stay unread (he went past them before).
-- | End: to the end, and what is there counts as read.
data After = Stay | Skipped | End

derive instance Eq After
instance Show After where
  show = case _ of
    Stay -> "Stay"
    Skipped -> "Skipped"
    End -> "End"

-- | `end`: he is at the chat's end; `above`: unread messages he has not seen are above it.
after :: { reply :: Maybe Reply, end :: Boolean, above :: Boolean } -> After
after c
  | not (maybe false (\r -> r.kind == "msg" || r.kind == "note") c.reply) = End
  | not c.end = Stay
  | c.above = Skipped
  | otherwise = End

-- | One such answer. key: its place in the queue (Outbox); to: what it answers; row: its message in the chat ("msg:12"),
-- | once the bridge has it; at: when it was in the chat; held: the keyboard's focus is on its line, which waits.
type Stay = { key :: Int, to :: Reply, row :: Maybe String, at :: Maybe Number, held :: Boolean }

-- | Another one: those that are in the chat by now are done with.
add :: Int -> Reply -> Array Stay -> Array Stay
add key to stays = snoc (filter (isNothing <<< _.at) stays) { key, to, row: Nothing, at: Nothing, held: false }

sent :: Int -> Maybe String -> Number -> Array Stay -> Array Stay
sent key row t = map \x -> if x.key == key then x { row = if isNothing x.row then row else x.row, at = Just t } else x

-- | The bridge said no: what it answered goes back over the box with his words, unless he answers another one by now.
back :: Int -> Array Stay -> Maybe Reply -> { stays :: Array Stay, replying :: Maybe Reply }
back key stays replying =
  { stays: filter (\x -> x.key /= key) stays
  , replying: case replying of
      Nothing -> _.to <$> find (\x -> x.key == key) stays
      r -> r
  }

-- | How long "Reply sent" stays.
lineMs :: Number
lineMs = 8000.0

-- | words: what became of it; ok: it is in the chat; waits: something holds it up.
type Line = { words :: String, ok :: Boolean, waits :: Boolean }

-- | The line for the newest of them. Nothing: none, he is at the end (the message itself is on screen), or it was said.
lineOf :: PendingIn -> Boolean -> Array Outgoing -> Array Stay -> Maybe Line
lineOf c end queue stays = case last stays of
  Just x
    | end -> Nothing
    | Just t <- x.at -> if x.held || c.now - t < lineMs then Just { words: "Reply sent", ok: true, waits: false } else Nothing
    | not (any (\o -> o.key == x.key) queue) -> Nothing
    | c.offline -> waits "the bridge is not answering"
    | c.reconnecting -> waits "reconnecting to the bridge"
    | Just e <- head queue >>= _.error -> waits e -- they go in order: what holds the first one up holds this one up
    | otherwise -> Just { words: "Sending your reply…", ok: false, waits: false }
  Nothing -> Nothing
  where
  waits why = Just { words: "Reply not sent yet: " <> why <> ". It goes by itself", ok: false, waits: true }

-- | The words a screen reader says: not the moment on its way.
heard :: Maybe Line -> String
heard = case _ of
  Just l | l.ok || l.waits -> l.words
  _ -> ""

-- | The message in this chat a quote is of ("note:12" Claude's, "msg:7" his); Nothing: it quotes something else.
quoteKey :: Quote -> Maybe String
quoteKey q
  | q.id > 0 && (q.kind == "note" || q.kind == "msg") = Just (q.kind <> ":" <> show q.id)
  | otherwise = Nothing
