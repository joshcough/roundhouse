-- | To-do #3877: from a to-do back to the message it came from, and the chat read back to one message however old. A
-- | message is named by its star key: "note:<id>" Claude's, "msg:<id>" his. Pure; the reading itself is Board.chatLoad.
module Component.ChatFind
  ( chatHome
  , readFrom
  , passed
  , inChat
  , keyName
  , lookingWords
  , goneWords
  , failedWords
  ) where

import Prelude

import Bridge.Types.Thread (ThreadRow(..), rowT, starKey)
import Bridge.Types.Todo (Todo)
import Data.Array (any, foldl, last, mapMaybe)
import Data.Int as Int
import Data.Maybe (Maybe(..), maybe)
import Data.String (Pattern(..), stripPrefix)

-- | Where "Show in chat" on an opened to-do goes: the note it was made from, else his message; Nothing: it came from neither.
chatHome :: Todo -> Maybe String
chatHome t = case t.note, t.from >>= _.msg of
  Just n, _ -> Just ("note:" <> show n)
  Nothing, m -> (\n -> "msg:" <> show n) <$> m

type Key = { note :: Boolean, id :: Int }

keyOf :: String -> Maybe Key
keyOf k = case stripPrefix (Pattern "note:") k, stripPrefix (Pattern "msg:") k of
  Just n, _ -> { note: true, id: _ } <$> Int.fromString n
  _, Just n -> { note: false, id: _ } <$> Int.fromString n
  _, _ -> Nothing

rowsLike :: Key -> Array ThreadRow -> Array { id :: Int, t :: Number }
rowsLike k = mapMaybe case _ of
  Note n | k.note -> Just { id: n.id, t: n.t }
  Msg m | not k.note -> Just { id: m.id, t: m.t }
  _ -> Nothing

-- | The time to read back from: the held row of its kind that comes right after it (the held rows may have a hole, so the
-- | oldest one held is not always older or newer than it); none: the newest row held.
readFrom :: String -> Array ThreadRow -> Maybe Number
readFrom key rows = case keyOf key of
  Just k | Just r <- foldl (nearer k) Nothing (rowsLike k rows) -> Just r.t
  _ -> rowT <$> last rows
  where
  nearer k best r
    | r.id <= k.id = best
    | otherwise = case best of
        Just b | b.id <= r.id -> best
        _ -> Just r

-- | A page read on the way holds a row of its kind from before it, and the message is not there: it never will be.
passed :: String -> Array ThreadRow -> Boolean
passed key page = maybe false (\k -> any (\r -> r.id < k.id) (rowsLike k page)) (keyOf key)

-- | Held, and drawn as a bubble (a routine note has none).
inChat :: String -> Array ThreadRow -> Boolean
inChat key = any \r -> starKey r == key && case r of
  Note n -> not n.routine
  Msg _ -> true

-- | "note #636", "message #12".
keyName :: String -> String
keyName key = case keyOf key of
  Just k -> (if k.note then "note #" else "message #") <> show k.id
  Nothing -> "that message"

lookingWords :: String -> String
lookingWords key = "Looking for " <> keyName key <> " in the chat…"

goneWords :: String -> String
goneWords key = "Not found: " <> keyName key <> " is no longer in this chat."

failedWords :: String -> String -> String
failedWords key why = "Could not look for " <> keyName key <> ": " <> why <> "."
