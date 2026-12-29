-- | To-do #2726: the chat never scrolls past unread messages. What is unread (Claude's notes after the read mark), where
-- | the "New" line stands and what it says, and how far the read mark may move. The rules of the page itself (where the
-- | log is held, what was really on screen) are Utils/Unread.js; Board.purs says when.
module Component.Unread
  ( At(..)
  , Fresh
  , Line
  , Pill(..)
  , advance
  , arrive
  , finished
  , floorIds
  , gapBelow
  , leave
  , lineAt
  , lineId
  , lineView
  , liveKey
  , pill
  , pillFace
  , startLine
  , started
  , unread
  , unseen
  , withLines
  ) where

import Prelude

import Bridge.Types.Thread (ThreadRow(..), rowKey)
import CSS.Class (cls, clsIf)
import Component.ChatHelpers (collapseAcks, newestNoteT, pillWords)
import Component.View (domId, testId)
import Data.Array (all, elem, filter, find, findIndex, foldl, insertAt, length, mapMaybe, null, (!!))
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), stripPrefix)
import Data.Tuple (Tuple(..), fst)
import Halogen.HTML as HH
import Halogen.HTML.Properties as HP

-- | An unread note: its row's key, its id on the page (as ChatPanel draws it), its time.
type Fresh = { key :: String, page :: String, t :: Number }

-- | The "New" line: over the note `key`, `n` messages. `open`: some of them are still unread (more that come are counted
-- | on it); once all are read the line stays where it is until he leaves. `gone`: a line whose messages are read and that
-- | a newer line replaced while he was looking: its room is kept (nothing moves), its words are not drawn.
type Line = { key :: String, page :: String, n :: Int, open :: Boolean, gone :: Boolean }

-- | Claude's notes after the read mark, as drawn (a run of "#12 is saved" notes is one). No mark yet: nothing is unread
-- | (this device has not heard from the bridge what he has read).
unread :: Number -> Array ThreadRow -> Array Fresh
unread mark rows
  | mark <= 0.0 = []
  | otherwise = mapMaybe one (collapseAcks (filter late rows))
      where
      late = case _ of
        Note n -> n.t > mark
        _ -> false
      one = case _ of
        r@(Note n) | not n.routine -> Just { key: rowKey r, page: domId ("note:" <> show n.id), t: n.t }
        _ -> Nothing

-- | The read mark after the notes `seen` (their page ids) were on screen: it moves over them in order and stops before the first one that
-- | was not, so nothing he has not seen counts as read. All seen: the newest note's time. Never back.
advance :: Number -> Array String -> Array ThreadRow -> Number
advance mark seen rows =
  let
    un = unread mark rows
    isSeen x = elem x.page seen
  in
    if null un then mark
    else if all isSeen un then max mark (newestNoteT rows)
    else
      let
        stop = foldl (\m x -> if isSeen x then m else min m x.t) 1.0e300 un
      in
        foldl (\m x -> if x.t < stop then max m x.t else m) mark un

-- | To-do #3816: where the first unread message is from what he sees. `Here`: at the top of it, or he is reading down
-- | the pile and it is the next one.
data At = Here | Above | Below

derive instance eqAt :: Eq At

-- | The button over the log's foot. It says what a tap does, and does what it said when he pressed it.
data Pill
  = ToFirst At Int -- to the first unread message; how many are new
  | ToEnd -- he is at the first unread one: to the end, and what that passes stays unread
  | Finding -- the pages with the first one are on their way

derive instance eqPill :: Eq Pill

-- | `n` messages are new to him, the first of them `at`; `end`: he is at the end of the chat.
pill :: { finding :: Boolean, end :: Boolean, at :: At, n :: Int } -> Maybe Pill
pill p
  | p.finding = Just Finding
  | p.n <= 0 = Nothing
  | p.at == Above = Just (ToFirst Above p.n)
  | p.end = Nothing
  | p.at == Below = Just (ToFirst Below p.n)
  | otherwise = Just ToEnd

pillFace :: Pill -> { words :: String, arrow :: String }
pillFace = case _ of
  ToFirst at n -> { words: pillWords n, arrow: if at == Above then "↑" else "↓" }
  ToEnd -> { words: "Go to the end", arrow: "↓" }
  Finding -> { words: "Finding the first new message…", arrow: "" }

-- | He has read some of the pile under the line: the first unread one is no longer the one it stands over.
started :: Array Fresh -> Array Line -> Boolean
started un lines = case live lines, un !! 0 of
  Just l, Just f -> l.open && l.key /= f.key
  _, _ -> false

-- | The ones not on screen yet: those he saw at the end while others before them wait are not new to him.
unseen :: Array String -> Array Fresh -> Array Fresh
unseen seen = filter (\x -> not (elem x.page seen))

-- | The line over the first of `un` and nowhere else (a tap brought him there: the pile's old line, higher up, goes). It
-- | says the number the button said: the ones not in `seen`.
lineAt :: Array String -> Array Fresh -> Array Line -> Array Line
lineAt seen un lines = case un !! 0 of
  Nothing -> lines
  Just f -> [ { key: f.key, page: f.page, n: length (unseen seen un), open: true, gone: false } ]

-- | Rows are missing between those drawn and the bridge's newest answer (more than a page came): the time the drawn rows
-- | are whole down to; 0 when none are missing. `from`: the oldest of that answer; `newest`: the newest one drawn before
-- | it; `gap`: this value before it; `fresh`: what was drawn before is not to be trusted (he was away).
gapBelow :: { from :: Number, newest :: Number, gap :: Number, fresh :: Boolean, more :: Boolean } -> Number
gapBelow g
  | not g.more = 0.0
  | not g.fresh && g.newest >= g.from = g.gap
  | otherwise = g.from

lineId :: String
lineId = "unread-line"

live :: Array Line -> Maybe Line
live = find (not <<< _.gone)

liveKey :: Array Line -> Maybe String
liveKey = map _.key <<< live

-- | The line over the first of `un`. One that still has unread messages under it stays; one that is done keeps its room.
startLine :: Array Fresh -> Array Line -> Array Line
startLine un lines = case un !! 0, live lines of
  Nothing, _ -> lines
  Just _, Just l | l.open -> lines
  Just f, _ -> map (_ { gone = true }) (filter (\l -> l.key /= f.key) lines) <> [ { key: f.key, page: f.page, n: foldl (\n _ -> n + 1) 0 un, open: true, gone: false } ]

-- | `k` more messages came: counted on the line while some of its messages are still unread.
arrive :: Int -> Array Line -> Array Line
arrive k = map \l -> if l.open then l { n = l.n + k } else l

-- | Nothing is unread any more.
finished :: Array Line -> Array Line
finished = map (_ { open = false })

-- | He left the chat: a line whose messages he has seen goes.
leave :: Array Line -> Array Line
leave = filter _.open

-- | What the view may not go past (page ids, the first one drawn counts): the line while its messages are unread, else
-- | the first unread note.
floorIds :: Array Fresh -> Array Line -> Array String
floorIds un lines = case live lines, un !! 0 of
  Just l, Just f | l.open -> [ lineId, l.page, f.page ]
  _, Just f -> [ f.page ]
  _, Nothing -> []

lineWords :: Int -> String
lineWords n = "New · " <> show n <> (if n == 1 then " message" else " messages")

lineView :: forall w i. Line -> HH.HTML w i
lineView l
  | l.gone = HH.div [ cls [ "unread-line", "gone" ], HP.attr (HH.AttrName "aria-hidden") "true" ] []
  | otherwise = HH.div [ cls [ "unread-line", clsIf l.open "open" ], HP.id lineId, testId "ai.chat.unread", HP.attr (HH.AttrName "role") "separator", HP.attr (HH.AttrName "aria-label") (lineWords l.n) ] [ HH.span [] [ HH.text (lineWords l.n) ] ]

-- | The lines put into the drawn rows (keyed by the note's key), each over its note and over the time line it may have.
withLines :: forall h. (Line -> h) -> Array Line -> Array (Tuple String h) -> Array (Tuple String h)
withLines view lines rows = foldl put rows lines
  where
  put rs l = fromMaybe rs do
    i <- findIndex (\r -> fst r == l.key) rs
    let at = if maybe false (isJust <<< stripPrefix (Pattern "sep:") <<< fst) (rs !! (i - 1)) then i - 1 else i
    insertAt at (Tuple ("unread:" <> l.key) (view l)) rs
