-- | The chat pane's pure logic: his words without an app's context block, the bubbles with day/time separators and the
-- | routine acks folded (they are ticks, as in Roundhouse), the ticks, links, what Return does, when Send may send, the
-- | count on the hidden pane's button, and merging the thread's pages.
module Component.ChatHelpers
  ( Item(..)
  , Tick(..)
  , items
  , tickOf
  , tickLook
  , typing
  , typingMaxAge
  , Piece(..)
  , pieces
  , short
  , maxChars
  , canSend
  , ReturnKey(..)
  , returnKey
  , afterSent
  , unseen
  , seenToSend
  , composerRows
  , composerHeight
  , mergeRows
  , collapseAcks
  , pillWords
  , oldestT
  , newestNoteT
  , noteImages
  , msgShots
  , reactions
  , reactionAfter
  , noteReaction
  , setReaction
  , keepReactions
  , setStar
  , keepStars
  , isStarred
  , starLine
  , starWho
  , Reply
  , ReplyRows
  , replyOf
  , replyChip
  , replyBody
  , replyQuestion
  , questionWords
  , questionQuote
  , quoteShown
  , answeredWords
  , isAnsweredNote
  , localTraces
  , LocalTrace
  , itemsWith
  , encodeTraces
  , decodeTraces
  , collapseAcks
  , awayAck
  , isAwayNote
  , agentWords
  , askText
  , reactionName
  , agentReply
  , cardReply
  , ticketReply
  , aboutWord
  , changeReply
  , quoteWho
  , lastNoteReply
  , DictIn(..)
  , dictatedDraft
  , SendPlan(..)
  , sendPlan
  , sendWaitMs
  , sendsAgain
  , VoicePlan(..)
  , voicePlan
  , voiceOffered
  , sameReply
  , voiceBusy
  , voiceGoing
  , voiceLong
  ) where

import Prelude

import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)

import Bridge.Types.Image (Image, shotImage)
import Component.ShotHelpers (FileRef, msgFiles, shotName, shotPaths, shotPlace, shotWords)
import Bridge.Types.Thread (Quote, Star, ThreadRow(..), rowKey, rowOrder, rowStarred, rowT, starKey)
import Bridge.Types.Agent (Agent)
import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo)
import Bridge.Types.Status (QuestionCard)
import Component.AgentsHelpers (kindOf)
import Data.Argonaut.Core (Json, fromArray, fromNumber, fromObject, fromString, stringify, toArray)
import Utils.Json (num, obj, parse, str)
import Data.Either (Either(..))
import Data.Int (toNumber)
import Data.Int as Int
import Foreign.Object as O
import Data.Array (any, concat, elem, filter, find, foldl, fromFoldable, head, index, last, length, mapMaybe, mapWithIndex, null, sortBy)
import Data.Array as A
import Data.Foldable (maximum)
import Data.Map as M
import Utils.DataFold (quoteText)
import Utils.Details (foldNote)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), trim)
import Data.String as S
import Data.String.CodeUnits as CU
import Utils.Links as Links
import Data.Tuple (Tuple(..))
import Utils.Time (clock, dayText, fullText, sameDay, stamp)

data Tick = Stored | Delivered | Read

derive instance Eq Tick
derive instance Generic Tick _
instance Show Tick where
  show = genericShow

tickOf :: forall r. { receivedAt :: Maybe Number, deliveredAt :: Maybe Number, readAt :: Maybe Number | r } -> Maybe Tick
tickOf m
  | isJust m.readAt = Just Read
  | isJust m.deliveredAt = Just Delivered
  | isJust m.receivedAt = Just Stored
  | otherwise = Nothing

-- | How a tick is drawn, Roundhouse's ticks (AIWindow.ticks): one grey ✓ = sent (stored), two grey = delivered (the AI's
-- | watcher printed it), two blue = read (the AI acted on it). The class picks the colour; the label is what is spoken.
tickLook :: Tick -> { text :: String, cls :: String, label :: String }
tickLook = case _ of
  Stored -> { text: "✓", cls: "stored", label: "Sent" }
  Delivered -> { text: "✓✓", cls: "delivered", label: "Delivered" }
  Read -> { text: "✓✓", cls: "read", label: "Read" }

-- | An hour: dots for a message nobody answers stop then (Roundhouse's TypingRule.maxAge).
typingMaxAge :: Number
typingMaxAge = 3600000.0

-- | Roundhouse's TypingRule (#1439, #1501, #1830): the ••• bubble shows while the last row (routine acks aside, as they are
-- | ticks, not bubbles) is his own message that the AI has READ (blue ticks), with no tapback from the AI and no reply
-- | note after it, for at most an hour from when he sent it. Sent or delivered alone is not enough. Read with no reply meant
-- | (`--read n --no-reply`, #1554) ends it at once.
typing :: Number -> Array ThreadRow -> Boolean
typing now rows = case last (filter (not <<< routineRow) rows) of
  Just (Msg m) -> isJust m.readAt && m.reaction == Nothing && not m.noReply && now - m.t < typingMaxAge
  _ -> false
  where
  routineRow = case _ of
    Note n -> n.routine
    _ -> false

data Item
  = Separator String
  | Mine { key :: String, id :: Int, at :: String, full :: String, text :: String, shots :: Array Image, shotFrom :: Maybe String, files :: Array FileRef, tick :: Maybe Tick, reaction :: Maybe String, fromBoard :: Boolean, replyTo :: Maybe Quote, origin :: Maybe String, starred :: Boolean }
  | Theirs { key :: String, id :: Int, at :: String, full :: String, from :: String, text :: String, reaction :: Maybe String, images :: Array Image, replyTo :: Maybe Quote, starred :: Boolean }
  -- | #2005: a line in the log that is not a bubble: "Answered: Gold" where a question card he answered was (the bridge's
  -- | routine "Answered: …" note; `full` is its whole text, question and all)
  | Trace { key :: String, text :: String, full :: String }

derive instance Eq Item
derive instance Generic Item _
instance Show Item where
  show = genericShow

-- | Rows in time order to bubbles: a separator before the first row, wherever ten minutes passed and at each new day;
-- | each bubble carries its own time (`at`, Utils.Time.stamp) and its full date and time for the hover (`full`); routine
-- | notes ("Got it (#12).") are not bubbles.
items :: Number -> Number -> Array ThreadRow -> Array Item
items tz now rows = itemsWith tz now [] rows

-- | #2010: the log with this device's own "Answered: …" lines (LocalTrace, kept across a reload) each in its place in
-- | time, and a run of the bridge's "Claude isn't running… #n is saved" notes drawn as one (collapseAcks).
itemsWith :: Number -> Number -> Array LocalTrace -> Array ThreadRow -> Array Item
itemsWith tz now traces rows = concat (mapWithIndex step shown)
  where
  -- to-do #1338: each row looks back at the one before it (the fold that grew the array a row at a time copied it
  -- every time: with 500 notes, 125,000 copies on every 1 s tick)
  -- #2005: a routine note is a tick, not a bubble, except "Answered: …" (a question card he answered): it stays as a line
  shown = foldl placeTrace (map Left (collapseAcks (filter (not <<< routine) rows))) traces
  routine = case _ of
    Note n -> n.routine && not (isAnsweredNote n.text)
    _ -> false
  -- the rows are in time order: a line goes after every row from its time or before (at most 20 lines)
  placeTrace acc tr = fromMaybe (acc <> [ Right tr ]) (A.insertAt (length (A.takeWhile (\e -> entryT e <= tr.at) acc)) (Right tr) acc)
  entryT = case _ of
    Left r -> rowT r
    Right tr -> tr.at
  step i e =
    let
      t = entryT e
      sep = case entryT <$> (if i == 0 then Nothing else index shown (i - 1)) of
        Just l | t - l < 600000.0 && sameDay tz l t -> []
        _ -> [ Separator (dayText tz now t <> " " <> clock tz t) ]
      item = case e of
        Right tr -> Trace { key: "trace:" <> tr.key, text: tr.text, full: tr.full }
        Left r@(Msg m) -> Mine { key: rowKey r, id: m.id, at: stamp tz now t, full: fullText tz t, text: askText (shotWords (trim m.text)), shots: msgShots m.text, shotFrom: shotPlace m.text, files: msgFiles m.text, tick: tickOf m, reaction: m.reaction, fromBoard: m.device == Just "board", replyTo: m.replyTo, origin: m.origin, starred: m.starred }
        Left r@(Note n) | n.routine -> Trace { key: rowKey r, text: answeredWords n.text, full: n.text }
        Left r@(Note n) -> Theirs { key: rowKey r, id: n.id, at: stamp tz now t, full: fullText tz t, from: n.from, text: n.text, reaction: n.reaction, images: n.images, replyTo: n.replyTo, starred: n.starred }
    in
      sep <> [ item ]

-- | #2010: the message id in the bridge's canned answer to a message sent while Claude is away (server.mjs ackText:
-- | "Claude isn't running on the Mac (…). #12 is saved and Claude will get it when it starts.", or "Claude on the Mac
-- | isn't listening right now (…). #12 is saved and Claude gets it at its next turn.").
awayAck :: String -> Maybe Int
awayAck t
  | any (\p -> isJust (S.stripPrefix (Pattern p) t)) awayPrefixes =
      case S.split (Pattern " is saved") t of
        [ before, _ ] -> last (S.split (Pattern "#") before) >>= Int.fromString
        _ -> Nothing
  | otherwise = Nothing

-- | To-do #2017 (UI review): Ask Claude on a Work row is drawn as his message "❓ What is going on with this agent?"
-- | (views/thread.mjs askText, made in Bridge.Types.Thread from the row's `ask`); the board shows it without the emoji (style guide: no emoji in the UI's own words). Only that
-- | sentence: a message he typed with a ❓ is his and is left as it is.
askText :: String -> String
askText t = case S.stripPrefix (Pattern "\x2753 What is going on with this ") t of
  Just rest -> "What is going on with this " <> rest
  Nothing -> t

-- | To-do #2017 (#1830: view words are the board's): the bridge's card head (cardtext.mjs cardHead) names a worker;
-- | the board says agent, as its Work tab does. Only the head's own patterns: a label in quotes is left as it is.
agentWords :: String -> String
agentWords t = case S.stripPrefix (Pattern "Worker \"a worker\"") t of
  Just rest -> "Agent \"an agent\"" <> rest
  Nothing -> case S.stripPrefix (Pattern "Worker \"") t of
    Just rest -> "Agent \"" <> rest
    Nothing -> case S.stripPrefix (Pattern "Auto mode blocked worker \"") t of
      Just rest -> "Auto mode blocked agent \"" <> rest
      Nothing -> t

-- | To-do #2015: a note that is one of those (its `#n` are his messages).
isAwayNote :: String -> Boolean
isAwayNote t = any (\p -> isJust (S.stripPrefix (Pattern p) t)) awayPrefixes -- one or a run drawn as one ("#1 and #2 are saved")

-- | The canned answer (ackText) and, review round 1, the outage alarm a minute later (server.mjs outage: "Claude on the
-- | Mac has stopped (…). #1 is saved for when it starts again.", "… is not listening (…). #1 is saved and waits for its
-- | next turn."), which said the same again in other words.
awayPrefixes :: Array String
awayPrefixes = [ "Claude isn't running on the Mac (", "Claude on the Mac isn't listening right now (", "Claude on the Mac has stopped (", "Claude on the Mac is not listening (" ]

-- | #2010: on a phone with the keyboard up the log is about 60 px, and one of these notes after each message pushed his
-- | newest message out. A run of them, with only his messages (and ticks) between, is drawn as the newest one naming
-- | every message it saved: "#12, #13 and #14 are saved and Claude will get them when it starts." A note of any other
-- | kind ends the run. Two passes (each row's run so far, and whether a later one follows in its run), no copying.
collapseAcks :: Array ThreadRow -> Array ThreadRow
collapseAcks rows = A.catMaybes (mapWithIndex one rows)
  where
  kind = case _ of
    Note n | not n.routine -> maybe Other Ack (awayAck n.text)
    _ -> Pass
  sofar = A.scanl (\acc r -> case kind r of
    Ack i -> acc <> [ i ]
    Pass -> acc
    Other -> []) [] rows
  ahead = A.scanr (\r b -> case kind r of
    Ack _ -> true
    Pass -> b
    Other -> false) false rows
  one i r = case kind r, r of
    Ack _, _ | fromMaybe false (index ahead (i + 1)) -> Nothing
    Ack _, Note n | Just ids <- index sofar i, length (A.nub ids) > 1 -> Just (Note n { text = savedAll ids n.text })
    _, _ -> Just r
  savedAll ids t =
    let
      named = map (\x -> "#" <> show x) (A.nub ids)
      list = S.joinWith ", " (A.dropEnd 1 named) <> " and " <> fromMaybe "" (last named)
      own = fromMaybe 0 (last ids)
    in
      S.replace (Pattern " and waits for its") (S.Replacement " and wait for their")
        $ S.replace (Pattern " gets it at its") (S.Replacement " gets them at its")
        (S.replace (Pattern " will get it when") (S.Replacement " will get them when")
          (S.replace (Pattern ("#" <> show own <> " is saved")) (S.Replacement (list <> " are saved")) t))

data AckKind = Ack Int | Pass | Other

data Piece = Text String | Link String

derive instance Eq Piece
derive instance Generic Piece _
instance Show Piece where
  show = genericShow

-- | Web addresses made clickable (Utils.Links: http(s) ones, and a bare host with a path, github.com/x/y); nothing else is
-- | ever a link (javascript:, data:, a relative path stay text). `Link` holds the address as written; Utils.Links.href
-- | is where it goes.
pieces :: String -> Array Piece
pieces s = Links.cut s <#> \p -> case p.href of
  Just _ -> Link p.text
  Nothing -> Text p.text

maxChars :: Int
maxChars = 20000

canSend :: { draft :: String, sending :: Boolean } -> Boolean
canSend c = not c.sending && trim c.draft /= "" && CU.length (trim c.draft) <= maxChars -- UTF-16 units, as the bridge counts (to-do #195)

data ReturnKey = SendIt | Newline | LetBe

derive instance Eq ReturnKey
derive instance Generic ReturnKey _
instance Show ReturnKey where
  show = genericShow

-- | Return sends; Shift-Return makes a new line; Return while an input method is composing never sends.
-- | msgs #657-#660 (iPhone): on a touch screen's own keyboard (`touch`: no hover, a coarse pointer) Return is a new
-- | line and only Send sends: its Return sits beside the space bar, and a thumb that hit it mid-sentence sent half a
-- | thought (one sentence arrived as three messages). A Mac, or an iPad with a trackpad, keeps Return sends.
returnKey :: { key :: String, shift :: Boolean, composing :: Boolean, touch :: Boolean } -> ReturnKey
returnKey k
  | k.key /= "Enter" = LetBe
  | k.composing = LetBe
  | k.touch = LetBe
  | k.shift = Newline
  | otherwise = SendIt

-- | What stays in the box once a send is answered: `sent` (the draft as it went) out, every word typed while it was on
-- | its way kept. msg #660: the box was emptied on the answer, so words typed meanwhile were lost. A box that only lost
-- | letters off its end is empty (all of it went); one he changed some other way is left as it is.
afterSent :: String -> String -> String
afterSent sent now = case S.stripPrefix (Pattern sent) now of
  Just rest -> S.trim rest
  Nothing
    | isJust (S.stripPrefix (Pattern (S.trim now)) sent) -> ""
    | otherwise -> now

-- | The hidden pane's count: the AI's real notes newer than the last one he saw.
unseen :: Number -> Array ThreadRow -> Int
unseen seen rows = length (filter fresh rows)
  where
  fresh = case _ of
    Note n -> not n.routine && n.t > seen
    _ -> false

-- | To-do #2424: the seen time to tell the bridge (POST /v1/board/seen), so the app icon's badge is this same count on
-- | every device: once per page load (`sent` starts at 0), then each time he has seen a newer note. Nothing before any note.
seenToSend :: Number -> Number -> Maybe Number
seenToSend sent t = if t > 0.0 && t > sent then Just t else Nothing

newestNoteT :: Array ThreadRow -> Number
newestNoteT rows = fromMaybe 0.0 (maximum (map rowT (filter isNote rows)))
  where
  isNote = case _ of
    Note _ -> true
    _ -> false

-- | The composer grows with its lines (the `rows` attribute: the CSP forbids an inline style), 1 to 8.
composerRows :: String -> Int
composerRows d = max 1 (min 8 (length (S.split (Pattern "\n") d)))

-- | The composer's height in px: its content's height, but at most the cap (about 40% of the window; past it the box scrolls).
composerHeight :: Number -> Number -> Number
composerHeight content cap = max 0.0 (min content cap)

-- | The newest window (which wins) folded into what is shown (older pages kept), in the thread's order, once per row.
mergeRows :: Array ThreadRow -> Array ThreadRow -> Array ThreadRow
mergeRows shown fresh =
  let
    m = M.fromFoldable (map (\r -> Tuple (rowKey r) r) shown <> map (\r -> Tuple (rowKey r) r) fresh)
  in
    sortBy rowOrder (fromFoldable (M.values m)) -- thin bridge M9: views/thread.mjs threadOrder, the bridge's own order

-- | To-do #2291: the "new" pill's words, short as iMessage's: one says so, more say how many.
pillWords :: Int -> String
pillWords n
  | n == 1 = "New message"
  | n > 1 = show n <> " new messages"
  | otherwise = "New messages"

oldestT :: Array ThreadRow -> Maybe Number
oldestT rows = rowT <$> head rows

-- | The pictures the conversation's notes carry (the board fetches each once).
noteImages :: Array ThreadRow -> Array Image
noteImages rows = foldl add [] rows
  where
  add acc = case _ of
    Note n -> acc <> n.images
    Msg m -> acc <> msgShots m.text

-- | The pictures his message carries (its "(screenshot: <path>)" lines), by the bridge's file names; a path the bridge
-- | did not make is no picture.
msgShots :: String -> Array Image
msgShots t = map shotImage (mapMaybe shotName (shotPaths t))

-- | His tapbacks on a note (#2002, Roundhouse's bar #1814), in the bar's order; the bridge takes exactly these.
reactions :: Array String
reactions = [ "❤️", "👍", "👎", "‼️", "❓" ]

-- | To-do #2015 (checked against the style guide, "No emoji in UI"): the tapbacks stay emoji, as on his iPhone and in
-- | Roundhouse: they are what he sends (the bridge stores the emoji, Claude reads it), content like a message's words,
-- | not a control's label. Each control around them is words: the bar's buttons are named in words for a screen
-- | reader and the hover, and the ⋯ that opens the bar is a glyph, not an emoji.
reactionName :: String -> String
reactionName = case _ of
  "❤️" -> "Love"
  "👍" -> "Like"
  "👎" -> "Dislike"
  "‼️" -> "Emphasize"
  "❓" -> "Question"
  e -> e

-- | What a tap on `e` sends for a note that has `was`: the same one again takes it off (""), as in Roundhouse.
reactionAfter :: Maybe String -> String -> String
reactionAfter was e = if was == Just e then "" else e

-- | A note's tapback in the shown rows (Nothing: no such note, or none).
noteReaction :: Int -> Array ThreadRow -> Maybe String
noteReaction id rows = find isIt rows >>= case _ of
  Note n -> n.reaction
  _ -> Nothing
  where
  isIt = case _ of
    Note n -> n.id == id
    _ -> false

-- | A note's tapback set ("" takes it off) in the shown rows, drawn at once before the bridge answers; his messages and
-- | other notes are untouched.
setReaction :: Int -> String -> Array ThreadRow -> Array ThreadRow
setReaction id e = map case _ of
  Note n | n.id == id -> Note n { reaction = if e == "" then Nothing else Just e }
  r -> r

-- | A thread poll's rows with the shown tapback kept on the notes whose tapback is still in flight: a poll that left
-- | before the bridge stored it would otherwise draw the old one for a moment (a flicker). Everything else is fresh.
keepReactions :: Array Int -> Array ThreadRow -> Array ThreadRow -> Array ThreadRow
keepReactions [] _ fresh = fresh
keepReactions inFlight shown fresh = map keep fresh
  where
  keep = case _ of
    Note n | elem n.id inFlight -> Note n { reaction = noteReaction n.id shown }
    r -> r

-- | What the next send answers (#2013, Roundhouse's Reply; reply everywhere): kind "todo" (a To-do row, by number),
-- | "msg" (his message), "note" (Claude's), by `id`; "agent" (a Work row: agent, job or service) and "change" (an MRs row)
-- | by their string id, `ref`; "process" (a line of Work's Processes list) by its `ref`, `snippet` the board's words for it
-- | (sent as its quote); "card", "story" and "ticket" (a Work card: cardReply, ticketReply). The snippet is only what the chip shows: the bridge quotes the stored title.
type Reply = { kind :: String, id :: Int, ref :: String, snippet :: String }

-- | The rows a reply chip looks its row up in.
-- | one: the coordinator's word for a change ("MR"), as GET /v1/changes serves it (to-do #195).
type ReplyRows = { todos :: Array Todo, agents :: Array Agent, changes :: Array Change, one :: String }

-- | Reply on a bubble: his message quotes its row, Claude's note its inbox id.
replyOf :: Item -> Maybe Reply
replyOf = case _ of
  Mine x -> Just { kind: "msg", id: x.id, ref: "", snippet: if x.text == "" && not (null x.shots) then "📷 picture" else if x.text == "" && not (null x.files) then "File: " <> S.joinWith ", " (map _.name x.files) else short x.text }
  Theirs x -> Just { kind: "note", id: x.id, ref: "", snippet: short (questionQuote (foldNote x.text).shown) }
  Separator _ -> Nothing
  Trace _ -> Nothing

-- | Reply on a Work row (agent, job or service). The label rides as the snippet: the bridge uses its own for a row in its
-- | store and this one only for an older row it no longer holds.
agentReply :: Agent -> Reply
agentReply a = { kind: "agent", id: 0, ref: a.id, snippet: a.label }

-- | Issue #435: a to-do card's own Reply. kind "card": `id` its to-do, `ref` the row its header names (Stuck, Waiting,
-- | ...; "" for none), `snippet` the word why ("stuck", "waiting", "needs-you", "failed"; "" for none). Sent as a to-do
-- | reply with `about` (replyBody). `detail` ("quiet 36m", "on CI"): the cause's own words for the chip only, after a "|".
cardReply :: Int -> String -> String -> String -> Reply
cardReply todo row why detail = { kind: "card", id: todo, ref: row, snippet: if why == "" || detail == "" then why else why <> "|" <> detail }

-- | To-do #2148: a story's or Jira ticket's card, answered as that story ("story", "owner/repo#14") or ticket ("ticket",
-- | "ABC-12"), never as one of its agents. The snippet is "why|detail|subject|title"; the rest is as cardReply.
ticketReply :: String -> String -> String -> String -> String -> String -> Reply
ticketReply kind subject title row why detail = { kind, id: 0, ref: row, snippet: S.joinWith "|" [ why, detail, subject, title ] }

cardParts :: Reply -> { why :: String, detail :: String, subject :: String, title :: String }
cardParts r = { why: at 0, detail: at 1, subject: at 2, title: S.joinWith "|" (A.drop 3 parts) }
  where
  parts = S.split (Pattern "|") r.snippet
  at i = fromMaybe "" (A.index parts i)

-- | A card cause's word as the reply chip says it.
aboutWord :: String -> String
aboutWord = case _ of
  "needs-you" -> "needs you"
  w -> w

-- | Reply on an MRs row, by its id.
changeReply :: Change -> Reply
changeReply c = { kind: "change", id: 0, ref: c.id, snippet: "" }

-- | The chip over the box: "Re: to-do #3 Sign in to Xcode", "Re: job npm test", "Re: MR !69 Reply chips" while that row
-- | is still on the board (else Nothing: the send goes plain), "Replying to you: …" / "Replying to Claude: …" for a message.
replyChip :: ReplyRows -> Reply -> Maybe String
replyChip rows r = case r.kind of
  "todo" -> (\t -> "Re: to-do #" <> show r.id <> " " <> (if t.source == "question" then questionWords t.title else t.title)) <$> find (\t -> t.id == r.id) rows.todos
  "agent" -> (\a -> "Re: " <> kindOf a <> " " <> a.label) <$> find (\a -> a.id == r.ref) rows.agents
  "change" -> (\c -> "Re: " <> rows.one <> " " <> c.ref <> " " <> c.title) <$> find (\c -> c.id == r.ref) rows.changes
  "process" -> Just ("Re: " <> r.snippet) -- story #569: it goes also when that process has ended meanwhile
  -- issue #435: "Re: to-do #510 · stuck: job Start isolated stack quiet 22m" (the title only with no cause)
  "card" -> (\t -> "Re: to-do #" <> show r.id <> aboutOr t.title) <$> find (\t -> t.id == r.id) rows.todos
  -- to-do #2148: the chip names what the message is tagged with ("[re story owner/repo#14]", "[re ticket ABC-12 …]")
  "story" -> Just ("Re: story " <> w.subject <> aboutOr w.title)
  "ticket" -> Just ("Re: ticket " <> w.subject <> aboutOr w.title)
  -- #2010: "Re: Claude: …" read as a double colon; the chip says who in words
  "msg" -> Just ("Replying to you: " <> r.snippet)
  _ -> Just ("Replying to Claude: " <> r.snippet)
  where
  w = cardParts r
  -- confirmation pass: the row's name only when it is not the card's own title again ("stuck: agent quiet 36m")
  aboutOr title = case find (\a -> a.id == r.ref) rows.agents of
    Just a | w.why /= "" -> " · " <> aboutWord w.why <> ": " <> kindOf a <> (if a.label == title then "" else " " <> a.label) <> (if w.detail == "" then "" else " " <> w.detail)
    _ -> if title == "" then "" else " " <> title

-- | The send's replyTo: {kind, id} for a to-do or a message, {kind: "agent", agent, snippet} for a Work row and
-- | {kind: "change", change} for an MR, {kind: "process", process, snippet} for a line of the Processes list; a card's {kind: "todo", id}, {kind: "story"|"ticket", ref, snippet} with `about`,
-- | the row its header names. Never a to-do's or an MR's title.
replyBody :: Reply -> Json
replyBody r = fromObject $ O.fromFoldable case r.kind of
  "agent" -> [ Tuple "kind" (fromString "agent"), Tuple "agent" (fromString r.ref), Tuple "snippet" (fromString r.snippet) ]
  "process" -> [ Tuple "kind" (fromString "process"), Tuple "process" (fromString r.ref), Tuple "snippet" (fromString r.snippet) ]
  "change" -> [ Tuple "kind" (fromString "change"), Tuple "change" (fromString r.ref) ]
  "card" -> [ Tuple "kind" (fromString "todo"), Tuple "id" (fromNumber (toNumber r.id)) ] <> about
  k | k == "story" || k == "ticket" -> [ Tuple "kind" (fromString k), Tuple "ref" (fromString w.subject), Tuple "snippet" (fromString w.title) ] <> about
  k -> [ Tuple "kind" (fromString k), Tuple "id" (fromNumber (toNumber r.id)) ]
  where
  w = cardParts r
  about = if r.ref == "" || w.why == "" then [] else [ Tuple "about" (fromObject (O.fromFoldable [ Tuple "agent" (fromString r.ref), Tuple "why" (fromString w.why) ])) ]

-- | Story #361: the open question a reply answers, if any: the row replied on when it is an open question (a card's row
-- | only while its card is open with one question), or the one open question of the note replied to. Nothing: no
-- | question, or a note with more than one open (then only an option's words answer one, the bridge's rule).
replyQuestion :: Array Todo -> Array QuestionCard -> Reply -> Maybe Todo
replyQuestion todos cards r = case r.kind of
  "todo" -> find (\t -> t.id == r.id) todos >>= \t -> if openQ t && answerable t then Just t else Nothing
  "note" | r.id > 0 -> case filter (\t -> openQ t && t.ask == Nothing && t.note == Just r.id) todos of
    [ t ] -> Just t
    _ -> Nothing
  _ -> Nothing
  where
  openQ t = t.source == "question" && not t.done
  answerable t = case t.ask of
    Nothing -> true
    Just a -> maybe false (\c -> length c.questions == 1) (find (\c -> c.id == a) cards)

-- | A question row's words for the reply box: its title without the " Options: …" tail, at most 80 characters.
questionWords :: String -> String
questionWords t =
  let
    bare = trim (fromMaybe t (head (S.split (Pattern " Options:") t)))
  in
    if S.length bare > 80 then trim (S.take 79 bare) <> "…" else bare

-- | #2005: a quote of a note that asked a question (--ask) reads as the question, never the raw line: each
-- | "QUESTION: Ship it? Options: Yes | No [default: Yes; expires: 1h]" line becomes "Ship it?"; the note's other words stay.
questionQuote :: String -> String
-- | Review round 1: the bridge's stored quote joins the note's lines with spaces, so a QUESTION may start mid-line;
-- | each one keeps its sentence up to " Options:" (the rest of that line goes).
questionQuote s = case S.split (Pattern "QUESTION:") s of
  [ _ ] -> s
  parts -> trim (S.joinWith "" (A.take 1 parts <> map one (A.drop 1 parts)))
  where
  one p = case S.split (Pattern "\n") p of
    [ l ] -> sentence l
    ls -> S.joinWith "\n" ([ sentence (fromMaybe "" (head ls)) ] <> A.drop 1 ls)
  sentence l = trim (cut " [default:" (cut " Options:" l))
  cut p t = fromMaybe t (head (S.split (Pattern p) t))

-- | Review round 1: how a bubble's quote strip reads. A quote of a question row (the bridge stores its title, "Ship it?
-- | Options: Yes | No", and names it "To-do #31", a row a chat-only user never saw) reads "Claude asked" and the
-- | question; any other quote has its QUESTION lines cut to their sentence.
quoteShown :: Quote -> { who :: String, text :: String }
quoteShown q
  | q.kind == "todo" && S.contains (Pattern " Options:") q.snippet = { who: "Claude asked", text: questionWords q.snippet }
  | otherwise = { who: quoteWho q, text: questionQuote q.snippet }

-- | #2005: the bridge's note for an answered question card (server.mjs cardAnswered: "Answered: <question> → <answer>",
-- | several joined by "; ").
isAnsweredNote :: String -> Boolean
isAnsweredNote t = isJust (S.stripPrefix (Pattern "Answered: ") t)

-- | #2005: that note as the log's line: "Answered: Gold" (the question is on the line's hover).
answeredWords :: String -> String
answeredWords t = case S.stripPrefix (Pattern "Answered: ") t of
  Just rest -> case S.split (Pattern "; ") rest of
    -- review round 1: one question names it after the answer ("Answered: Moon · Which icon?"); several, only the answers
    [ one ] -> "Answered: " <> pick one <> maybe "" (\q -> " \x00B7 " <> q) (asked one)
    parts -> "Answered: " <> S.joinWith "; " (map pick parts)
  Nothing -> t
  where
  pick part = fromMaybe part (last (S.split (Pattern " \x2192 ") part))
  asked part = case S.split (Pattern " \x2192 ") part of
    [ q, _ ] | trim q /= "" -> Just (trim q)
    _ -> Nothing

-- | #2005: the "Answered: …" lines this device made for cards it answered, until the bridge's own note with the same
-- | words is in the thread (then that note is the line, in its place in time).
-- | #2010: kept with its time (the log places it there) and across a reload (Board: Prefs "cardTraces").
type LocalTrace = { key :: String, text :: String, full :: String, at :: Number }

localTraces :: Array ThreadRow -> Array LocalTrace -> Array LocalTrace
localTraces rows ts = filter (\t -> not (any (noted t) rows) && inView t) ts
  where
  -- #2010: one from before the oldest note loaded stays out (it would sit at the log's top, out of its place)
  inView t = maybe true (\r -> t.at >= rowT r) (head rows)
  -- the same words, from about then (a phone's clock and the Mac's may differ a little)
  noted t = case _ of
    Note n -> n.routine && answeredWords n.text == t.text && n.t >= t.at - 300000.0
    _ -> false

-- | Who a bubble's quote strip names: the bridge's `who`; a quote stored by an older bridge, the board's own words (a
-- | kind it does not know: "Unknown", never "Claude").
quoteWho :: Quote -> String
quoteWho q = if q.who /= "" then q.who else "Unknown" -- the bridge names who on every quote it stores (served.mjs replyWho)

-- | `q` with no to-do under the cursor: Claude's last note that is not a routine ack.
lastNoteReply :: Array ThreadRow -> Maybe Reply
lastNoteReply rows = last (filter real rows) >>= case _ of
  Note n -> Just { kind: "note", id: n.id, ref: "", snippet: short n.text }
  _ -> Nothing
  where
  real = case _ of
    Note n -> not n.routine
    _ -> false

short :: String -> String
short t =
  let
    one = trim (S.joinWith " " (S.split (Pattern "\n") (quoteText t)))
  in
    if S.length one > 120 then trim (S.take 119 one) <> "…" else one

-- | To-do #3292: where the words of the app's dictation go: the message box, the screenshot window's note, or nowhere any more
-- | (that window is gone: a word still on its way is in no other box).
data DictIn = InBox | InNote | Nowhere

derive instance Eq DictIn

-- | The app's dictation (docs/plans/2026-12-11-native-shell.md, step 4): the box the event writes, or Nothing to leave
-- | it alone. Only while the box is still exactly the one the app last wrote (`was`): once he typed, his edit wins.
-- | To-do #2728: or the one it last wrote here (`dictated`): an update that never came must not have every later one refused.
dictatedDraft :: { draft :: String, dictated :: Maybe String } -> { was :: Maybe String, text :: Maybe String } -> Maybe String
dictatedDraft b e = case e.was, e.text of
  Just w, Just t | (w == b.draft || b.dictated == Just b.draft) && t /= b.draft -> Just t
  _, _ -> Nothing

-- | P3-R1 / C3-2: what Send does while the app's dictation is on. The box is still what the app last wrote: hold the
-- | message (stop the microphone; it goes when the Mac's words are in or the wait ran out). He edited it since: his words
-- | go at once and the dictation is cancelled (the Mac's text would be refused anyway). No dictation: send.
data SendPlan = SendAtOnce | HoldForWords | CancelThenSend

derive instance Eq SendPlan
derive instance Generic SendPlan _
instance Show SendPlan where
  show = genericShow

sendPlan :: { listening :: Boolean, refining :: Boolean, draft :: String, dictated :: Maybe String } -> SendPlan
sendPlan d
  | not d.listening && not d.refining = SendAtOnce
  | d.dictated == Just d.draft = HoldForWords
  | otherwise = CancelThenSend

-- | How long a held Send waits for the app to say the dictated words are in: past the longest it takes itself (an engine that
-- | came on late, about 12 s), so only for an app that never answers (to-do #3270: it was 65 s, for the Mac's pass).
sendWaitMs :: Number
sendWaitMs = 15000.0

-- | To-do #3047: does another Send, while one is held for the app's words (until `until`), send the box as it is? Not in the
-- | first 3 s (a double tap would cut the last words, which take up to 2 s); after that yes, and at once when he changed the box.
sendsAgain :: { now :: Number, until :: Number, draft :: String, dictated :: Maybe String } -> Boolean
sendsAgain d = d.dictated /= Just d.draft || d.now >= d.until - sendWaitMs + 3000.0

-- | To-do #3096: Reply by voice, the microphone beside Reply: Reply, then Speak, in one tap. VoiceStart: the chip, and the
-- | app listens. VoiceMove: it already listens and has heard nothing: the chip moves, the microphone stays on. VoiceOn: it
-- | already listens for this very message. VoiceHold: nothing changes, and the line over the box says why.
data VoicePlan = VoiceStart | VoiceMove | VoiceOn | VoiceHold String

derive instance Eq VoicePlan
derive instance Generic VoicePlan _
instance Show VoicePlan where
  show = genericShow

-- | listening: the app listens, or was just asked to; settling: the last words are on their way after Stop; sending: a
-- | message waits for its last words before it goes; words: anything in the box or the tray; long: past what Speak takes;
-- | about: the message on the chip. Words said or written for one message never move to another: the plain Reply does that,
-- | where he sees the words he moves.
voicePlan :: { listening :: Boolean, settling :: Boolean, sending :: Boolean, words :: Boolean, long :: Boolean, about :: Maybe Reply, to :: Reply } -> VoicePlan
voicePlan v = go (maybe false (sameReply v.to) v.about)
  where
  go same
    | v.sending = VoiceHold voiceGoing
    | v.listening && same = VoiceOn
    | v.words && not same && (isJust v.about || v.listening || v.settling) = VoiceHold voiceBusy
    | v.listening = VoiceMove
    | v.long = VoiceHold voiceLong
    | otherwise = VoiceStart

-- | One message or row, whatever its quoted words.
sameReply :: Reply -> Reply -> Boolean
sameReply a b = a.kind == b.kind && a.id == b.id && a.ref == b.ref

voiceBusy :: String
voiceBusy = "Send or clear the message in the box first, then tap the microphone again"

voiceGoing :: String
voiceGoing = "Your last message is still going. Tap the microphone again in a moment"

voiceLong :: String
voiceLong = "The message in the box is too long to add to by voice"

-- | The microphone beside Reply shows only where the app listens: an iPhone or an iPad (Utils.Meta.deviceKind).
voiceOffered :: { speak :: Boolean, kind :: String } -> Boolean
voiceOffered d = d.speak && elem d.kind [ "iPhone", "iPad" ]

-- | Story #212: his star on a row ("msg:<id>" or "note:<id>"), drawn at once; every other row is untouched.
setStar :: String -> Boolean -> Array ThreadRow -> Array ThreadRow
setStar key on = map \r -> if starKey r /= key then r else case r of
  Msg m -> Msg m { starred = on }
  Note n -> Note n { starred = on }

isStarred :: String -> Array ThreadRow -> Boolean
isStarred key rows = maybe false rowStarred (find (\r -> starKey r == key) rows)

-- | A thread poll's rows with the shown star kept on the rows whose star is still on its way (no flicker), as keepReactions.
keepStars :: Array String -> Array ThreadRow -> Array ThreadRow -> Array ThreadRow
keepStars [] _ fresh = fresh
keepStars inFlight shown fresh = map keep fresh
  where
  keep r = if elem (starKey r) inFlight then (if isStarred (starKey r) shown then setOne true r else setOne false r) else r
  setOne on = case _ of
    Msg m -> Msg m { starred = on }
    Note n -> Note n { starred = on }

-- | Who a starred message is from, as the Starred list names it: "You" (his) or "Claude" (a note; a worker's own name when the
-- | note says one).
starWho :: Star -> String
starWho st
  | st.kind == "msg" = "You"
  | st.from == "" || st.from == "terminal" || st.from == "claude" = "Claude"
  | otherwise = st.from

-- | A starred message's line in the list: who, and its time (today: the clock; else the day too), as the chat's own stamp.
starLine :: Number -> Number -> Star -> { who :: String, at :: String, full :: String }
starLine tz now st = { who: starWho st, at: stamp tz now st.t, full: fullText tz st.t }

-- | #2010: his "Answered: …" lines on this device (Prefs "cardTraces"): a reload kept the card answered but lost the
-- | line, when the bridge sends no note of its own for it. The newest 20.
encodeTraces :: Array LocalTrace -> String
encodeTraces ts = stringify (fromArray (map one (A.takeEnd 20 ts)))
  where
  one t = fromObject (O.fromFoldable [ Tuple "key" (fromString t.key), Tuple "text" (fromString t.text), Tuple "full" (fromString t.full), Tuple "at" (fromNumber t.at) ])

decodeTraces :: String -> Array LocalTrace
decodeTraces s = A.takeEnd 20 (A.catMaybes (map one (fromMaybe [] (parse s >>= toArray))))
  where
  one j = do
    o <- obj j
    key <- str o "key"
    text <- str o "text"
    at <- num o "at"
    pure { key, text, full: fromMaybe text (str o "full"), at }
