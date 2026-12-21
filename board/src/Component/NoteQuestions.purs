-- | To-do #1999 (chat #1946): a question Claude asked with --ask (bridge/server.mjs POST /v1/questions) is a note whose
-- | "QUESTION: …" line made a [question] row (bridge/todos.mjs todosNoteQuestions). In Chat the note showed only that raw
-- | line: nothing to tap, and nothing changed when it expired. Here each of the note's question rows becomes a card in
-- | the note: its options as buttons while it is open (a tap is his reply to the row, the To do lane's own send), how it
-- | ended once it is answered, expired or closed. A question past its expiry settles at once on this device, before the
-- | bridge's sweep closes the row, so a phone that reads the rows late through the relay never shows a dead question as
-- | open. Pure: Board.purs builds the input, ChatPanel draws it.
module Component.NoteQuestions
  ( NoteQ
  , QOption
  , QLook(..)
  , QIn
  , questionsByNote
  , noteQuestions
  , withoutQuestionLines
  ) where

import Prelude

import Bridge.Types.Todo (Todo)
import Component.ChatHelpers (questionWords)
import Component.TodosHelpers (optionLabel, questionStatus, questionStatusClass)
import Data.Array (elem, filter, find, foldl, sortWith)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), joinWith, split, stripPrefix, trim)
import Utils.Time (clock, dayText)

type QOption = { value :: String, label :: String, recommended :: Boolean }

-- | Open: the buttons, and a line on when it expires and what Claude goes with then. Sending: his tap on its way.
-- | Queued: his tap waits in the outbox (#2005: the bridge was not answering; it goes by itself, once).
-- | Sent: it went (the option); the row closes at the next read. Settled: how it ended (word, the bridge's line, the
-- | status chip's class).
data QLook
  = Open String
  | Sending
  | Queued String
  | Sent String
  | Settled { word :: String, line :: String, cls :: String }

derive instance Eq QLook
instance Show QLook where
  show = case _ of
    Open s -> "Open " <> show s
    Sending -> "Sending"
    Queued s -> "Queued " <> show s
    Sent s -> "Sent " <> show s
    Settled s -> "Settled " <> show s

type NoteQ = { id :: Int, question :: String, options :: Array QOption, look :: QLook, error :: Maybe String }

type QIn = { now :: Number, tz :: Number, picking :: Array Int, queued :: Array { id :: Int, option :: String }, sent :: Array { id :: Int, option :: String }, errors :: Array { id :: Int, text :: String } }

-- | A note's own question rows, by note id: [question] rows from a note's QUESTION line (a card's row has `ask`: its
-- | card in Chat answers it), in the order they were made.
questionsByNote :: Array Todo -> Map Int (Array Todo)
questionsByNote ts = map (sortWith _.id) (foldl add M.empty (filter (\t -> t.source == "question" && t.ask == Nothing) ts))
  where
  add m t = case t.note of
    Just n -> M.alter (Just <<< (_ <> [ t ]) <<< fromMaybe []) n m
    Nothing -> m

noteQuestions :: QIn -> Maybe (Array Todo) -> Array NoteQ
noteQuestions c = maybe [] (map one)
  where
  one t =
    { id: t.id
    , question: questionWords t.title
    , options: map (\o -> { value: o, label: optionLabel o, recommended: t.recommended == Just o }) t.options
    , look: lookOf t
    , error: _.text <$> find (\e -> e.id == t.id) c.errors
    }
  lookOf t
    | t.done =
        let
          w = fromMaybe "Closed" (questionStatus t)
          word = if w == "Timed out" then "Expired" else w
        in
          Settled { word, line: said (fromMaybe "" t.doneNote), cls: questionStatusClass w }
    | maybe false (_ <= c.now) t.expiresAt = Settled { word: "Expired", line: goesWith t, cls: "q-miss" }
    | elem t.id c.picking = Sending
    | Just q <- find (\x -> x.id == t.id) c.queued = Queued q.option
    | Just s <- find (\x -> x.id == t.id) c.sent = Sent s.option
    | otherwise = Open (openLine t)
  -- #1999 review: the chip already says Answered; the line says what he said
  said n = maybe n ("You said: " <> _) (stripPrefix (Pattern "Answered: ") n)
  goesWith t = maybe "Claude picks its own default" ("Claude goes with " <> _) t.qDefault
  openLine t = case t.expiresAt of
    Just e -> "Expires " <> at e <> " · if you don't answer, " <> goesWith t
    Nothing -> "No time limit"
  at ms = let d = dayText c.tz c.now ms in (if d == "Today" then "" else d <> " ") <> clock c.tz ms

-- | The note's words without its QUESTION lines (its cards show them).
withoutQuestionLines :: String -> String
withoutQuestionLines s = joinWith "\n" (filter (\l -> stripPrefix (Pattern "QUESTION:") (trim l) == Nothing) (split (Pattern "\n") s))
