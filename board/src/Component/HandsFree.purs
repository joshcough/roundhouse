-- | Story #323, docs/plans/2026-12-18-hands-free.md: the hands-free loop (talk, it sends after a pause, Claude's answer
-- | is read aloud, it listens again). Pure: no effects, no DOM. Board.purs feeds it inputs and turns its effects into
-- | what exists (the app's `nrNative` handsfree messages, Send, a question card's answer). There is no effect that
-- | decides an Allow / Deny card: a hold is read, then hands-free ends.
module Component.HandsFree
  ( Phase(..)
  , Item(..)
  , Input(..)
  , Effect(..)
  , Model
  , Config
  , Step
  , config
  , idle
  , step
  , active
  , itemId
  , stopPhrase
  , matchOption
  , isEcho
  , normal
  , cardWords
  , holdWords
  , Line
  , lineOf
  ) where

import Prelude

import Bridge.Types.Status (Hold, QuestionCard)
import Bridge.Types.Thread (ThreadRow(..))
import Component.CardsHelpers (answersOnTap)
import Component.ChatHelpers (agentWords)
import Data.Array (catMaybes, cons, drop, elem, filter, find, findIndex, head, index, length, mapWithIndex, null, sortBy, take, uncons)
import Data.Foldable (all, any)
import Data.Int as Int
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), joinWith, split, toLower, trim)
import Data.String.Regex (replace)
import Data.String.Regex.Flags (global, unicode)
import Data.String.Regex.Unsafe (unsafeRegex)
import Data.String.CodeUnits as SCU

data Phase = Idle | Listening | Sending | Waiting | Speaking | Interrupted | Stopped String

derive instance Eq Phase
instance Show Phase where
  show = case _ of
    Idle -> "Idle"
    Listening -> "Listening"
    Sending -> "Sending"
    Waiting -> "Waiting"
    Speaking -> "Speaking"
    Interrupted -> "Interrupted"
    Stopped w -> "Stopped " <> show w

-- | What is read aloud: one of Claude's notes, a question card, an Allow / Deny card, or a line of the loop's own.
data Item = NoteItem { id :: String, text :: String } | QuestionItem QuestionCard | HoldItem Hold | SayItem String

instance Eq Item where
  eq a b = itemId a == itemId b

instance Show Item where
  show = itemId

-- | Inputs. Times come with `step`'s `now`. `Words`: are dictated words in the box now. `Heard`: the app ended an
-- | utterance at a pause (its cleaned words). `Silence`: the engine ended with nothing heard. `Stage`: what the app's
-- | microphone does now (permission, opening, listening, hearing, ending; to-do #3255). `Dismiss`: he touched the line that
-- | says why it is off.
data Input
  = SwitchOn { cards :: Array QuestionCard, holds :: Array Hold, newestNoteT :: Number }
  | SwitchOff
  | Tap
  | Key
  | Hidden String
  | Tick
  | Words Boolean
  | Heard String
  | Silence
  | Stage String
  | Dismiss
  | SendOk
  | SendFailed String
  | AnswerOk String
  | AnswerFailed String
  | Notes (Array ThreadRow)
  | Cards (Array QuestionCard)
  | Holds (Array Hold)
  | Spoke String
  | BargeIn
  | NativeEnded String

-- | Effects (the whole list). `Quiet`: the recogniser off, the voice off, the microphone only to the voice gate.
data Effect
  = Listen
  | Quiet
  | Speak { id :: String, text :: String, bargeIn :: Boolean }
  | End
  | SendText String
  | AnswerCard { card :: QuestionCard, label :: String }
  | ClearDraft

derive instance Eq Effect
instance Show Effect where
  show = case _ of
    Listen -> "Listen"
    Quiet -> "Quiet"
    Speak s -> "Speak " <> s.id <> (if s.bargeIn then "" else " (no barge-in)")
    End -> "End"
    SendText t -> "SendText " <> show t
    AnswerCard a -> "AnswerCard " <> a.card.id <> " " <> show a.label
    ClearDraft -> "ClearDraft"

type Model =
  { phase :: Phase
  , stage :: String -- the app's last Stage while it listens ("": none yet)
  , since :: Number -- when this phase began
  , baseT :: Number -- the newest note at switch-on: nothing older is read
  , read :: Array String -- item ids read or queued this session
  , queue :: Array Item
  , reading :: Maybe Item -- being read, or (Interrupted) the one cut off
  , card :: Maybe QuestionCard -- read, waiting for a spoken option
  , words :: Boolean -- dictated words in the box
  , quietSince :: Number -- last time something was heard or read
  , falseBargeIns :: Int
  , reread :: Array String -- items read a second time after a false barge-in
  , unanswered :: Boolean -- a message went and no note has come since (Waiting, not Listening)
  , bargeOk :: Boolean -- the reading now may be cut off by his voice (its `speak` said so)
  }

type Config =
  { waitMax :: Number -- Waiting goes back to Listening after this (a later answer is still read)
  , sendMax :: Number -- a send or an answer that takes longer ends hands-free
  , speakMax :: Number -- one item read for longer counts as read
  , quietMax :: Number -- nothing heard or read for this long ends hands-free
  , falseBargeIn :: Number -- a barge-in with nothing said in this long was the voice's own echo
  }

config :: Config
config = { waitMax: 90000.0, sendMax: 30000.0, speakMax: 120000.0, quietMax: 300000.0, falseBargeIn: 3000.0 }

type Step = { model :: Model, effects :: Array Effect }

idle :: Model
idle = { phase: Idle, stage: "", since: 0.0, baseT: 0.0, read: [], queue: [], reading: Nothing, card: Nothing, words: false, quietSince: 0.0, falseBargeIns: 0, reread: [], unanswered: false, bargeOk: false }

-- | On: anything but Idle and Stopped (the microphone or the voice may be in use).
active :: Model -> Boolean
active m = case m.phase of
  Idle -> false
  Stopped _ -> false
  _ -> true

itemId :: Item -> String
itemId = case _ of
  NoteItem n -> "n" <> n.id
  QuestionItem c -> "q" <> c.id
  HoldItem h -> "h" <> h.id
  SayItem t -> "say:" <> SCU.take 40 (normal t)   -- code review 5: well under the 64 the page sends

step :: Config -> Number -> Input -> Model -> Step
step cfg now input m = case m.phase, input of
  Idle, SwitchOn o -> switchOn o
  Stopped _, SwitchOn o -> switchOn o
  Stopped _, Dismiss -> same (m { phase = Idle, since = now })
  Idle, _ -> same m
  Stopped _, _ -> same m
  _, SwitchOn _ -> same m
  _, Stage w -> same (m { stage = w })
  _, SwitchOff -> stop ""
  _, Tap -> stop "you touched the screen"   -- UI review 5: the reason, as for a stop word
  _, Key -> stop "you pressed a key"
  _, Hidden why -> stop why
  _, NativeEnded why -> stop why
  _, Words w -> same (m { words = w, quietSince = if w then now else m.quietSince })
  _, Notes rows -> arrive (notesOf rows) (m { unanswered = if null (notesOf rows) then m.unanswered else false })
  _, Cards cs -> arrive (map QuestionItem (filter (\c -> not (elem ("q" <> c.id) m.read)) cs)) (m { card = m.card >>= \c -> if any (\x -> x.id == c.id) cs then Just c else Nothing })
  _, Holds hs -> arrive (map HoldItem (filter (\h -> not (elem ("h" <> h.id) m.read)) hs)) m
  Listening, Heard t -> heard t
  Waiting, Heard t -> heard t
  Interrupted, Heard t
    | isStop t -> stop "you said stop" `with` [ ClearDraft ]
    | maybe false (\i -> isEcho t (itemText i)) m.reading -> falseBarge (m { words = false }) `with` [ ClearDraft ]
    | otherwise -> heard t
  Listening, Silence -> quietCheck (go (m { phase = Listening }) [ Listen ])
  Waiting, Silence -> quietCheck (go m [ Listen ])
  Sending, SendOk -> enterListen (m { unanswered = not (any isNote m.queue) }) []   -- code review 13: an answer already came
  Sending, AnswerOk label -> speakNext (m { card = Nothing, queue = cons (SayItem ("Answered: " <> label <> ".")) m.queue }) []
  Sending, SendFailed why -> stop ("not sent: " <> why)
  Sending, AnswerFailed why -> stop ("not answered: " <> why)
  Sending, Tick | now - m.since >= cfg.sendMax -> stop "not sent in time"
  Waiting, Tick
    | now - m.quietSince >= cfg.quietMax -> stop "nothing heard for 5 minutes"
    | now - m.since >= cfg.waitMax -> same (m { phase = Listening, since = now, unanswered = false })
  Listening, Tick | now - m.quietSince >= cfg.quietMax -> stop "nothing heard for 5 minutes"
  Speaking, Spoke id | maybe false (\i -> itemId i == id) m.reading -> spoke []
  Speaking, Tick | now - m.since >= cfg.speakMax -> spoke [ Quiet ]
  Speaking, BargeIn | m.bargeOk -> same (m { phase = Interrupted, since = now, words = false })
  Interrupted, Silence -> falseBarge m
  Interrupted, Tick | not m.words && now - m.since >= cfg.falseBargeIn -> falseBarge m
  _, _ -> same m
  where
  same x = { model: x, effects: [] }
  go x es = { model: x { since = if x.phase == m.phase then m.since else now }, effects: es }
  with r es = r { effects = r.effects <> es }

  stop why = { model: m { phase = Stopped why, since = now, queue = [], reading = Nothing, card = Nothing, words = false }, effects: [ End ] }

  switchOn o =
    let
      items = map HoldItem o.holds <> map QuestionItem o.cards
      m0 = idle { phase = Listening, since = now, baseT = o.newestNoteT, read = map itemId items, queue = items, quietSince = now }
    in
      if null items then { model: m0, effects: [ Listen ] } else speakNext m0 []

  -- new items: read now when the box is empty and he is listening, else queued
  arrive items x
    | null items = same x
    | otherwise =
        let
          x' = x { queue = x.queue <> items, read = x.read <> map itemId items }
        in
          case x.phase of
            Listening | not x.words -> speakNext x' [ Quiet ]
            Waiting | not x.words -> speakNext x' [ Quiet ]
            _ -> same x'

  notesOf rows = catMaybes (rows <#> case _ of
    Note n | not n.routine && n.t > m.baseT && not (elem ("n" <> show n.id) m.read) && trim n.text /= "" -> Just (NoteItem { id: show n.id, text: n.text })
    _ -> Nothing)

  heard t
    | trim t == "" = go m [ Listen ]
    -- code review 10: an option called "Stop" is that option while its card waits
    | Just c <- m.card, Just label <- find (\l -> normal l == normal t) (optionLabels c) =
        go (m { phase = Sending, stage = "listening", words = false, quietSince = now }) [ Quiet, ClearDraft, AnswerCard { card: c, label } ]
    | isStop t = stop "you said stop" `with` [ ClearDraft ]
    | Just c <- m.card, Just label <- matchOption (optionLabels c) t =
        go (m { phase = Sending, stage = "listening", words = false, quietSince = now }) [ Quiet, ClearDraft, AnswerCard { card: c, label } ]
    | otherwise = go (m { phase = Sending, stage = "listening", words = false, quietSince = now }) [ Quiet, SendText (trim t) ]

  isStop t = stopPhrase t

  -- Listening or Waiting, unless something waits to be read and the box is empty
  enterListen x pre
    | not (null x.queue) && not x.words = speakNext x pre
    | otherwise = go (x { phase = if x.unanswered then Waiting else Listening, reading = Nothing }) (pre <> [ ClearDraft, Listen ])   -- code review 12: no stale words in the box

  speakNext x pre = case uncons x.queue of
    Nothing -> enterListen x pre
    Just { head: i, tail } ->
      let
        barge = bargeable i && x.falseBargeIns < 2 && isNothing x.card   -- code review 11: no echo may answer a waiting card
      in
        { model: x { phase = Speaking, since = now, queue = tail, reading = Just i, quietSince = now, bargeOk = barge }
        , effects: pre <> [ Speak { id: itemId i, text: itemText i, bargeIn: barge } ]
        }

  spoke pre = case m.reading of
    Just (HoldItem _) -> stop "Allow or Deny needs your tap" `with` []
    r ->
      let
        card = case r of
          Just (QuestionItem c) | answersOnTap c -> Just c
          _ -> m.card
      in
        enterListen (m { card = card, reading = Nothing, quietSince = now }) pre

  -- a barge-in with nothing said, or only the voice's own words: read the item again from its start without barge-in,
  -- once; after two of them the rest of the session is half-duplex (no barge-in at all)
  falseBarge x = case x.reading of
    Just i | not (elem (itemId i) x.reread) ->
      { model: x { phase = Speaking, since = now, reread = cons (itemId i) x.reread, falseBargeIns = x.falseBargeIns + 1, words = false, bargeOk = false }
      , effects: [ Quiet, Speak { id: itemId i, text: itemText i, bargeIn: false } ]
      }
    _ -> enterListen (x { reading = Nothing, words = false }) []

  quietCheck r = if now - m.quietSince >= cfg.quietMax then stop "nothing heard for 5 minutes" else r

-- | Only Claude's notes and the loop's own lines may be cut off by his voice; a card's reading is its labels, which are
-- | exactly what he would say back (plan review 2).
bargeable :: Item -> Boolean
bargeable = case _ of
  NoteItem _ -> true
  SayItem _ -> true
  _ -> false

isNote :: Item -> Boolean
isNote = case _ of
  NoteItem _ -> true
  _ -> false

itemText :: Item -> String
itemText = case _ of
  NoteItem n -> n.text
  QuestionItem c -> cardWords c
  HoldItem h -> holdWords h
  SayItem t -> t

optionLabels :: QuestionCard -> Array String
optionLabels c = maybe [] (map _.label <<< _.options) (head c.questions)

-- | Lower case, every character that is not a letter or a digit a space, spaces collapsed.
normal :: String -> String
normal s = trim (replace spaces " " (replace notWord " " (toLower s)))
  where
  notWord = unsafeRegex "[^\\p{L}\\p{N}]+" (global <> unicode)
  spaces = unsafeRegex "\\s+" global

wordsOf :: String -> Array String
wordsOf s = filter (_ /= "") (split (Pattern " ") (normal s))

stopPhrases :: Array String
stopPhrases = [ "stop", "stop listening", "stop hands free", "stop handsfree", "hands free off", "handsfree off", "goodbye", "good bye" ]

-- | The whole utterance is a stop phrase ("Stop.", "Hands free off!"); "stop the build" is not.
stopPhrase :: String -> Boolean
stopPhrase t = elem (normal t) stopPhrases

-- | Is `run` a run of whole words inside `ws`?
runIn :: Array String -> Array String -> Boolean
runIn run ws
  | null run = false
  | otherwise = go 0
      where
      n = length run
      go i
        | i + n > length ws = false
        | take n (drop i ws) == run = true
        | otherwise = go (i + 1)

-- | An utterance of at most 3 words that is a run of the text being read: the voice's own echo.
isEcho :: String -> String -> Boolean
isEcho heard reading =
  let
    h = wordsOf heard
  in
    not (null h) && length h <= 3 && runIn h (wordsOf reading)

negations :: Array String
negations = [ "no", "not", "don", "dont", "never", "without", "except", "nope" ]

numberWord :: String -> Maybe Int
numberWord w = case Int.fromString w of
  Just n -> Just n
  Nothing -> (_ + 1) <$> findIndex (elem w) table
  where
  table =
    [ [ "one", "won", "first" ]
    , [ "two", "to", "too", "second" ]
    , [ "three", "third" ]
    , [ "four", "for", "fourth" ]
    , [ "five", "fifth" ]
    , [ "six", "sixth" ]
    , [ "seven", "seventh" ]
    , [ "eight", "eighth" ]
    , [ "nine", "ninth" ]
    , [ "ten", "tenth" ]
    ]

ordinals :: Array String
ordinals = [ "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth", "tenth" ]

-- | A spoken option: equals a label; else a number in range ("2", "two", "option two", "the second one"); else exactly
-- | one label said inside at most two other words, none a negation ("deploy please"; "don't deploy" answers nothing).
matchOption :: Array String -> String -> Maybe String
matchOption labels heard =
  if null h then Nothing
  else case find (\l -> normal l == normal heard) labels of
    Just l -> Just l
    Nothing -> case byNumber of
      Just n -> index labels (n - 1)
      Nothing -> contained
  where
  h = wordsOf heard
  fillers = [ "option", "number", "the", "choice", "say", "pick" ]
  core =
    let
      c = filter (\w -> not (elem w fillers)) h
    in
      case c of
        [ o, "one" ] | elem o ordinals -> [ o ]
        _ -> c
  byNumber = case core of
    [ w ] -> numberWord w >>= \n -> if n >= 1 && n <= length labels then Just n else Nothing
    _ -> Nothing
  contained =
    let
      inside = filter (\l -> runIn (wordsOf l) h) labels
      longest = head (sortBy (\a b -> compare (length (wordsOf b)) (length (wordsOf a))) inside)
    in
      case longest of
        Just l
          | all (\o -> runIn (wordsOf o) (wordsOf l)) inside
          , length h - length (wordsOf l) <= 2
          , not (any (\w -> elem w negations) h) -> Just l
        _ -> Nothing

-- | A question card as it is read: one single-choice question with numbered options waits for a spoken one; several
-- | questions or a multi-select are read and need the screen.
cardWords :: QuestionCard -> String
cardWords c =
  let
    qs = c.questions
    one q = trim q.question <> " " <> joinWith " " (mapWithIndex (\i o -> "Option " <> show (i + 1) <> ": " <> trim o.label <> ".") q.options)
    body = joinWith " " (map one qs)
  in
    "Question. " <> body <> (if answersOnTap c then " Say the option or its number." else " This one needs the screen.")

-- | An Allow / Deny card as it is read: never decided by voice; hands-free ends after it.
holdWords :: Hold -> String
holdWords h =
  let
    what = fromMaybe (if h.what /= "" then h.what else h.summary) (agentWords <$> h.head)
  in
    "Claude needs permission. " <> trim what <> ". Allow or deny it on the screen. Hands-free is off."

-- | The one line that says what hands-free is doing now (to-do #3255; Nothing: it is off and has nothing to say). `words`:
-- | what he has said so far (the end of it). `level`: the little bar the microphone moves. `off`: it ended, and why; the
-- | line stays until he touches it or turns hands-free on again.
type Line = { text :: String, words :: String, level :: Boolean, off :: Boolean }

lineOf :: String -> Model -> Maybe Line
lineOf draft m = case m.phase of
  Idle -> Nothing
  Stopped "" -> Nothing
  Stopped why -> Just { text: "Hands-free is off: " <> why <> ".", words: "", level: false, off: true }
  Sending -> say "Sending…"
  Speaking -> say case m.reading of
    Just (QuestionItem _) -> "Reading the question…"
    Just (HoldItem _) -> "Reading the permission card. Allow or Deny needs your tap…"
    Just (SayItem t) -> t
    _ -> "Reading the answer…"
  _ -> case m.stage of
    "permission" -> say "Allow the microphone, and it begins…"
    "ending" -> say "Sending in a moment…"
    "hearing" -> Just { text: "Hearing you", words: tail (trim draft), level: true, off: false }
    "listening" -> Just { text: listening, words: "", level: true, off: false }
    _ | m.phase == Listening -> say "Turning the microphone on…"
    _ -> say listening
  where
  say t = Just { text: t, words: "", level: false, off: false }
  listening = case m.phase of
    Waiting -> "Waiting for Claude…"
    Interrupted -> "Stopped reading. Listening…"
    _ | isJust m.card -> "Listening. Say an option or its number."
    _ -> "Listening. Talk now."
  -- the newest words, whole ones: a long message does not make the line grow
  tail t
    | SCU.length t <= tailMax = t
    | otherwise =
        let
          end = SCU.drop (SCU.length t - tailMax) t
        in
          "…" <> maybe end (\i -> SCU.drop (i + 1) end) (SCU.indexOf (Pattern " ") end)
  tailMax = 60
