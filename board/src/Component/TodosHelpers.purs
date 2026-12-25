-- | The To do panel's pure logic: the five tabs (For you, For Claude, Open, Catch up, Done; the app's TodosTab has all but
-- | Catch up, docs/plans/2026-12-11-todo-catch-up.md), the ready
-- | number, a tab's ready rows then its blocked group, the chips' targets, the text filter.
module Component.TodosHelpers
  ( Tab(..)
  , tabs
  , tabName
  , tabCaption
  , ownerOf
  , moveText
  , tabId
  , tabOf
  , parseTab
  , rowCount
  , rowsOf
  , isIdle
  , Chip
  , chipsOf
  , runOfText
  , matches
  , nextTab
  , kindName
  , changeLink
  , detailLines
  , withoutTitle
  , Line
  , Src(..)
  , srcs
  , srcName
  , srcSummary
  , srcId
  , parseSrc
  , SrcFilter
  , noFilter
  , passes
  , tagOf
  , questionStatus
  , endedChip
  , catchUpWhy
  , unseenIds
  , questionTimes
  , optionsClickable
  , pickTarget
  , optionLabel
  , isRecommended
  , recommendedChip
  , questionStatusClass
  , statusChip
  , toneClass
  , tagClass
  , followUpLine
  , reviewsBadge
  , isJira
  , fileName
  , TodoGroup
  , groupsOf
  , groupsBy
  , groupNames
  , groupChoices
  , Grouping
  , groupKeyOf
  , MoveUndo
  , movedWords
  , movedOne
  , movedAgain
  , undoRows
  , undoneWords
  , Held
  , holdMs
  , holdOf
  , holdsTick
  , holdRows
  , heldLines
  , heldLine
  ) where

import Prelude

import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo, TodoCounts, handActions, isBlocked, repeatWords, runWords, startWords)
import Data.Number as Number
import Data.Array (filter, findIndex, index, last, length, mapMaybe, nub, sort)
import Data.Array as Array
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), contains, joinWith, split, stripSuffix, toLower, trim)
import Data.String.CodeUnits (drop, take)
import Data.String.CodeUnits as SCU
import Utils.Markdown (draftInfo)
import Utils.Time (ago, clock, dayText, span)

data Tab = ForYou | ForClaude | Open | CatchUp | Done

derive instance Eq Tab

tabs :: Array Tab
tabs = [ ForYou, ForClaude, Open, CatchUp, Done ]

tabName :: Tab -> String
tabName = case _ of
  ForYou -> "Needs you"
  ForClaude -> "Claude's work"
  Open -> "Later"
  CatchUp -> "Catch up"
  Done -> "Done"

-- | The Swift panel's accessibility ids (TodosTab raw values: For you's is `open`, kept for saved tabs; Open's is `later`).
tabId :: Tab -> String
tabId = case _ of
  ForYou -> "open"
  ForClaude -> "claude"
  Open -> "later"
  CatchUp -> "catchup"
  Done -> "done"

parseTab :: String -> Maybe Tab
parseTab s = case s of
  "open" -> Just ForYou
  "claude" -> Just ForClaude
  "later" -> Just Open
  "catchup" -> Just CatchUp
  "done" -> Just Done
  _ -> Nothing

-- | A kind a newer bridge adds reads as For you. A done row he has not seen yet is Catch up's; Done holds the seen ones.
tabOf :: Todo -> Tab
tabOf t = case t.tab of
  Just "forYou" -> ForYou
  Just "forClaude" -> ForClaude
  Just "open" -> Open
  Just "catchUp" -> CatchUp
  Just "done" -> Done
  Just _ -> Open -- a tab a newer bridge adds: Later, never his For you (convention audit B1)
  Nothing -- an older bridge: the board's own rule
    | t.done && t.unseen -> CatchUp
    | t.done -> Done
    | t.kind == "for-claude" -> ForClaude
    | t.kind == "open" -> Open
    | t.kind == "for-you" || t.kind == "result" -> ForYou
    | otherwise -> Open

-- | How many rows a tab lists (to-do #2149): its number, from the function that makes the list, so the two never differ.
rowCount :: Tab -> String -> Array Todo -> Int
rowCount tab q ts = let r = rowsOf tab q ts in length r.ready + length r.blocked

matches :: String -> Todo -> Boolean
matches q t = q == "" || contains (Pattern (toLower q)) (toLower (t.title <> " #" <> show t.id <> maybe "" (" " <> _) t.group)) -- story #358: a group's name finds its rows

-- | A tab's rows in the served order: ready, then the blocked group (Done: the done rows).
rowsOf :: Tab -> String -> Array Todo -> { ready :: Array Todo, blocked :: Array Todo }
rowsOf tab q ts =
  let
    mine = filter (\t -> tabOf t == tab && matches q t) ts
    ready = filter (not <<< isBlocked) mine
  in
    -- idle rows first (the Idle group): the order the panel draws and the keys walk
    { ready: filter isIdle ready <> filter (not <<< isIdle) ready, blocked: filter isBlocked mine }

-- | An open row the bridge calls idle (Claude's move; no worker, no wait, no date; past its time).
isIdle :: Todo -> Boolean
isIdle t = not t.done && isJust t.idle

-- | One chip on a row: what it waits on, or what it unblocks, as the bridge served it (to-do #195). `target` is where a
-- | tap jumps (a to-do row, an agent row, a change row; a kind this board does not know, such as a start time: nowhere);
-- | `problem` turns it orange; `role` is the dim word before it ("" for none).
type Chip = { label :: String, target :: Maybe String, problem :: Boolean, role :: String }

chipsOf :: Number -> Todo -> Array Chip
chipsOf now t = map one t.chips
  where
  -- to-do #2167: a time chip's words are made here, in the device's time zone (the served ones are the Mac's)
  words c = case c.kind, t.repeat of
    "repeat", Just rp -> repeatWords rp.text (fromMaybe 0.0 rp.next) (fromMaybe 0.0 rp.due) rp.paused now
    "time", rp | Just ms <- Number.fromString c.id -> startWords ms (isJust rp) (maybe false _.paused rp) now
    _, _ -> c.text
  one c =
    { label: words c
    , target: if c.kind == "todo" || c.kind == "agent" || c.kind == "change" then Just (c.kind <> ":" <> c.id) else Nothing
    , problem: c.tone == "warn"
    , role: if c.role == "unblocks" then "unblocks" else if c.role == "repeats" then "repeats" else if c.role == "from" then "" else "waits on" -- "from": a start time (to-do #211), its words say it all; "repeats": a recurring row (story #324)
    }

-- | A finished run's words (story #324): "Run 3 · Dec 19 07:12", in the device's time zone (to-do #2167), at when it was
-- | ticked (its doneAt, else when it was made).
runOfText :: Number -> Todo -> String
runOfText now t = case t.runOf of
  Just r | r.text == "" -> "Run " <> show r.n -- an older bridge's run with no words: as before
  Just r -> runWords r.n
    ( case t.doneAt of
        Just d | d /= 0.0 -> d
        _ -> t.created
    )
    now
  Nothing -> ""

nextTab :: Tab -> Tab
nextTab t = fromMaybe ForYou (index tabs (((fromMaybe 0 (findIndex (_ == t) tabs)) + 1) `mod` length tabs))

-- | The line under the tabs (lanes): which lane this is, so the two can never be confused.
tabCaption :: Tab -> Maybe String
tabCaption = case _ of
  ForYou -> Just "Only you can do these. Claude is waiting."
  ForClaude -> Just "Claude does these. Nothing here needs you."
  Open -> Just "Parked for now: nobody starts these. Bring back returns a row to its column."
  _ -> Nothing

-- | A row's owner mark (lanes): whose outcome it is, on every tab. "you" (a for-you row, a question, a result to read)
-- | or "claude" (for-claude); Nothing on a Later row.
ownerOf :: Todo -> Maybe { key :: String, text :: String }
ownerOf t | Just l <- t.later = Just { key: if l.for == "claude" then "claude" else "you", text: l.tag } -- story #253: parked in Later, still his or Claude's
ownerOf t = case t.kind of
  "for-claude" -> Just { key: "claude", text: "Claude" }
  "open" -> Nothing
  _ -> Just { key: "you", text: "You" }

-- | "You → Claude" for a move to Claude, "Claude → you" for one to him.
moveText :: forall r. { to :: String | r } -> String
moveText m = if m.to == "claude" then "You → Claude" else "Claude → you"

-- | The detail view's kind words (#1999).
kindName :: Todo -> String
kindName t = case t.kind of
  "result" -> "Result"
  "for-claude" -> "For Claude"
  "open" -> "Open question"
  _ -> "For you"

-- | The change a row's detail links (#2000): the one the bridge stored (it links a branch's change by itself once one is
-- | upserted), with "!41 Rate limiter" when the Changes pane has the row, else its id. gone: the Changes pane has loaded
-- | and no longer holds it (pruned or removed): drawn as plain "gone" words, never a chip that leads nowhere.
changeLink :: Boolean -> Array Change -> Todo -> Maybe { id :: String, label :: String, gone :: Boolean }
changeLink loaded cs t = do
  f <- t.from
  id <- f.change
  let c = find' (\x -> x.id == id) cs
  pure { id, label: fromMaybe id ((\x -> x.ref <> " " <> x.title) <$> c), gone: loaded && isNothing c }
  where
  find' p xs = index (filter p xs) 0

-- | A detail cut into its words and its command lines ("$ x" or inside a ``` fence: shown in a box, as in Roundhouse).
-- | A ```draft fence (a message for him to pass on) stays whole, fences and all, as words: Markdown draws it as the
-- | draft card with its Copy button.
type Line = { words :: String, command :: Boolean }

-- | A detail that starts by saying the title again ("kim on lib-core#9: Is it so?", then "Is it so?"): the title is right
-- | above it, so an opened row starts with what is new.
withoutTitle :: String -> String -> String
withoutTitle title d = case Array.uncons (split (Pattern "\n") d) of
  Just { head, tail } | trim head /= "" && (trim head == trim title || isJust (stripSuffix (Pattern (": " <> trim head)) (trim title))) -> joinWith "\n" (Array.dropWhile (\l -> trim l == "") tail)
  _ -> d

detailLines :: String -> Array Line
detailLines d = go (split (Pattern "\n") d) false [] []
  where
  go ls fenced acc buf = case index ls 0 of
    Nothing -> flush acc buf
    Just l
      | not fenced && isJust (draftInfo l) ->
          let
            body = Array.takeWhile (\x -> take 3 x /= "```") (drop1 ls)
            n = Array.length body
          in
            go (Array.drop (n + 2) ls) false (flush acc buf <> [ { words: joinWith "\n" ([ l ] <> body <> [ "```" ]), command: false } ]) []
      | take 3 l == "```" -> go (drop1 ls) (not fenced) (flush acc buf) []
      | fenced -> go (drop1 ls) fenced (flush acc buf <> [ { words: l, command: true } ]) []
      | take 2 l == "$ " -> go (drop1 ls) fenced (flush acc buf <> [ { words: drop 2 l, command: true } ]) []
      | otherwise -> go (drop1 ls) fenced acc (buf <> [ l ])
  flush acc buf = if buf == [] then acc else acc <> [ { words: joinWith "\n" buf, command: false } ]
  drop1 xs = Array.drop 1 xs

-- | docs/plans/2026-12-10-todo-sources.md: the "From" chips over the To do tabs. All, or one source.
data Src = AllSrc | Quick | Issues | Plans | Reviews | Questions

derive instance Eq Src

instance Show Src where
  show = srcId

srcs :: Array Src
srcs = [ AllSrc, Quick, Issues, Plans, Reviews, Questions ]

srcName :: Src -> String
srcName = case _ of
  AllSrc -> "All"
  Quick -> "Quick"
  Issues -> "Issues"
  Plans -> "Plans"
  Reviews -> "Reviews"
  Questions -> "Questions"

-- | The saved value (board.todoFrom) and the test ids.
srcId :: Src -> String
srcId = case _ of
  AllSrc -> "all"
  Quick -> "quick"
  Issues -> "issue"
  Plans -> "plan"
  Reviews -> "review"
  Questions -> "question"

parseSrc :: String -> Maybe Src
parseSrc = case _ of
  "all" -> Just AllSrc
  "quick" -> Just Quick
  "issue" -> Just Issues
  "plan" -> Just Plans
  "review" -> Just Reviews
  "question" -> Just Questions
  _ -> Nothing

-- | The lane's filter: a source, saved with the device's prefs (story #248: the repo is the board's one project picker,
-- | Component.Projects).
type SrcFilter = { from :: Src, change :: Maybe String } -- change: one change's review rows (not saved)

noFilter :: SrcFilter
noFilter = { from: AllSrc, change: Nothing }

-- | To-do #2138: what the shut Filters button says is on: "All", "Questions", "only shop-api!41".
srcSummary :: SrcFilter -> String
srcSummary f = case f.change of
  Just c -> "only " <> c
  Nothing -> srcName f.from

passes :: SrcFilter -> Todo -> Boolean
passes f t = srcOk && changeOk
  where
  srcOk = case f.from of
    AllSrc -> true
    Quick -> t.source == "quick"
    Issues -> t.source == "issue"
    Plans -> t.source == "plan"
    Reviews -> t.source == "review"
    Questions -> t.source == "question" || isJust t.followUpOf -- to-do #1052: an answered question's follow-up stays where it was
  -- to-do #989: a change's "comments to answer" chip opens that change's review rows only
  changeOk = case f.change of
    Nothing -> true
    c -> t.change == c

-- | A Jira ticket's row (docs/plans/2026-12-10-jira.md): an issue row whose ext is issue:jira:<host>/<KEY>. It stays
-- | under the Issues chip; only its tag differs.
isJira :: Todo -> Boolean
isJira t = t.source == "issue" && maybe false (startsWith "issue:jira:") t.ext
  where
  startsWith pre x = take (length' pre) x == pre
  length' = SCU.length

-- | The small tag on a row: the bridge's (todos.mjs todoTag), else (an older bridge) the board's own words; a source
-- | the board does not know reads "Unknown", never "Quick".
tagOf :: Todo -> String
tagOf t = fromMaybe (localTag t) t.tag

localTag :: Todo -> String
localTag t = case t.source of
  "issue" | isJira t -> "Jira"
  "issue" -> "Issue"
  "plan" -> "Plan"
  "ci" -> "CI"
  "review" -> "Review"
  "question" -> "Question"
  "quick" -> "Quick"
  _ -> "Unknown"

-- | A done question row's status chip: how it ended ("Answered", "Timed out", "Withdrawn", "Closed", "Superseded"; a
-- | newer bridge's word as it comes), "Done" when he marked it done by hand (an older row with no outcome: "Answered" when
-- | it was a card or its note says so). Nothing on an open row or any other row.
questionStatus :: Todo -> Maybe String
questionStatus t
  | t.source /= "question" || not t.done = Nothing
  | otherwise = Just case t.outcome of
      Just "answered" -> "Answered"
      Just "timed out" -> "Timed out"
      Just "withdrawn" -> "Withdrawn"
      Just "closed" -> "Closed"
      Just "superseded" -> "Superseded"
      Just "decided by Claude" -> "Claude decided"
      Just o -> o
      -- a row ticked before `outcome` existed: a card row was only ever ticked by its answer
      Nothing | t.ask /= Nothing || t.doneNote == Just "answered in the chat" -> "Answered"
      Nothing -> "Done"

-- | How a Catch up row ended, for one that is not a question (those use questionStatus): "Auto-closed" (closes-on),
-- | "Issue closed" / "Plan done" (its source), "Done by Claude" (the CLI), "Done" (him, or an older bridge).
endedChip :: Todo -> Maybe String
endedChip t
  | not t.done = Nothing
  | t.source == "question" = questionStatus t
  | otherwise = Just case t.doneBy of
      Just "auto" -> "Auto-closed"
      Just "source" | t.source == "plan" -> "Plan done"
      Just "source" | t.source == "ci" -> "CI green"
      Just "source" | t.source == "review" -> "Answered"
      Just "dismissed" | t.source == "review" -> "Handled"
      Just "source" -> "Issue closed"
      Just "claude" -> "Done by Claude"
      Just o -> o
      Nothing -> "Done"

-- | Why a Catch up row is worth his look (to-do #150, bridge/catchup.mjs CATCH_UP_WORDS), in his words; an unknown word as
-- | served; Nothing: no reason stored.
catchUpWhy :: Todo -> Maybe String
catchUpWhy t = map words t.catchUp
  where
  words = case _ of
    "money" -> "Money"
    "data" -> "Your data"
    "others" -> "Sent to others"
    "irreversible" -> "Can't be undone"
    "against-pref" -> "Against your preference"
    "failure" -> "Failed"
    "yours" -> "Your to-do"
    w -> w

-- | Mark all seen's ids: the Catch up rows shown (a row that arrives after he looked stays unseen).
unseenIds :: Array Todo -> Array Int
unseenIds ts = map _.id (filter (\t -> tabOf t == CatchUp) ts)

-- | The status chip a row shows (bridge/todos.mjs todoStatus, served as `status`; to-do #179): the bridge's words and
-- | tone. A row from an older bridge (no `tab`) falls back to the board's own words: endedChip on Catch up, else
-- | questionStatus.
statusChip :: Boolean -> Todo -> Maybe { text :: String, tone :: String }
statusChip catchUp t = case t.status of
  Just s -> Just s
  Nothing
    | isJust t.tab -> Nothing
    | otherwise -> (\s -> { text: s, tone: drop 2 (questionStatusClass s) }) <$> (if catchUp then endedChip t else questionStatus t)

-- | A served tone's class (q-ok, q-claude, q-info, q-miss); a tone the board does not know is neutral.
toneClass :: String -> String
toneClass tone = if Array.elem tone [ "ok", "claude", "info", "miss" ] then "q-" <> tone else "q-info"

-- | The status chip's class: q-ok (his answer or tick), q-claude (Claude closed it itself: orange, filled), q-info (Catch up:
-- | finished by someone else, neutral), q-miss (the rest).
questionStatusClass :: String -> String
questionStatusClass s
  | s == "Answered" || s == "Done" || s == "Ticked" = "q-ok" -- "Ticked": an older bridge's word
  | s == "Claude decided" = "q-claude"
  | s == "Auto-closed" || s == "Issue closed" || s == "Plan done" || s == "Done by Claude" || s == "Plan ticked" || s == "Claude ticked" = "q-info" -- Catch up: finished, nothing missed
  | otherwise = "q-miss"

-- | A question row's times, on the row itself (docs/plans/2026-12-11-question-expiry.md): open, "asked 8:20 AM · expires
-- | 10:20 AM · default: wait" (no expiry: "asked 8:20 AM"; a note row that expires with no default: "default: Claude's
-- | pick"; a card with none: no default part); done, "asked 8:20 AM". Another day shows the day first. `tip`: the same
-- | in relative words ("asked 2h 05m ago · expires in 12m"). Nothing on any other row.
questionTimes :: Number -> Number -> Todo -> Maybe { text :: String, tip :: String }
questionTimes tz now t
  | t.source /= "question" || t.created <= 0.0 = Nothing
  | otherwise =
      let
        at ms = let d = dayText tz now ms in (if d == "Today" then "" else d <> " ") <> clock tz ms
        asked = "asked " <> at t.created
        askedTip = "asked " <> ago (now - t.created)
        exp = if t.done then Nothing else t.expiresAt
        dflt = case t.qDefault of
          Just d -> " · default: " <> d
          Nothing | t.ask == Nothing -> " · default: Claude's pick"
          Nothing -> ""
      in
        Just case exp of
          Nothing -> { text: asked, tip: askedTip }
          Just e ->
            { text: asked <> " · expires " <> at e <> dflt
            , tip: askedTip <> " · " <> (if e > now then "expires in " <> span (e - now) else "expired " <> ago (now - e))
            }

-- | Whether a question row's options are buttons he can answer with (docs/plans/2026-12-11-question-expiry.md): an open
-- | question row with options that is a note row (the answer is his reply to the row) or a card row whose card the board
-- | holds and answers in one tap (one single-choice question: `oneTap` holds those card ids).
optionsClickable :: Array String -> Todo -> Boolean
optionsClickable oneTap t = t.source == "question" && not t.done && not (Array.null t.options) && case t.ask of
  Nothing -> true
  Just a -> Array.elem a oneTap

-- | The row a selected option answers, checked again at Send against the rows the board holds now: still open, still a
-- | question, and the option still one of its own. Anything else: Nothing (nothing is sent).
pickTarget :: Array String -> Array Todo -> { id :: Int, option :: String } -> Maybe Todo
pickTarget oneTap rows p = case Array.find (\t -> t.id == p.id) rows of
  Just t | optionsClickable oneTap t && Array.elem p.option t.options -> Just t
  _ -> Nothing

-- | An option as the row draws it (to-do #242): a trailing " (recommended)" (any case; a card's own label carries it) is
-- | left out, since the Recommended badge says it. What a tap sends stays the option as served.
optionLabel :: String -> String
optionLabel o =
  let
    m = "(recommended)"
    n = SCU.length o
    k = SCU.length m
  in
    if n > k && toLower (drop (n - k) o) == m then trimEnd (take (n - k) o) else o
  where
  trimEnd s = case SCU.stripSuffix (Pattern " ") s of
    Just r -> trimEnd r
    Nothing -> s

-- | Whether this option of the row is the one Claude recommends (to-do #242).
isRecommended :: Todo -> String -> Boolean
isRecommended t o = t.recommended == Just o

-- | The row summary's badge for an open question (to-do #242): "Recommended: <option>" (`rec` true), or, when Claude said
-- | it has no pick (msg #383), "No recommendation: <reason>" (`rec` false). Nothing on a done row, a row with neither, or
-- | any other row.
recommendedChip :: Todo -> Maybe { text :: String, rec :: Boolean }
recommendedChip t
  | t.source /= "question" || t.done = Nothing
  | otherwise = case t.recommended, t.noRecommendation of
      Just r, _ -> Just { text: "Recommended: " <> optionLabel r, rec: true }
      Nothing, Just why -> Just { text: "No recommendation: " <> why, rec: false }
      Nothing, Nothing -> Nothing

-- | The tag's class: src-quick, src-issue, src-plan, src-question, or src-jira for a Jira ticket.
tagClass :: Todo -> String
tagClass t = if isJira t then "src-jira" else if isJust t.followUpOf && t.source == "quick" then "src-question" else "src-" <> t.source

-- | A plan row's file name and line ("multi-tab-board.md:42"), from its path.
fileName :: Todo -> Maybe String
fileName t = (\p -> fromMaybe p (last (split (Pattern "/") p)) <> maybe' t.line) <$> t.path
  where
  maybe' = case _ of
    Just n -> ":" <> show n
    Nothing -> ""

-- | Story #178: the PRs/MRs lane chip's red count: open Reviews to-dos as the bridge counted them, and its words; Nothing
-- | at 0 (or from an older bridge), so no badge is drawn.
reviewsBadge :: Maybe TodoCounts -> Maybe { n :: Int, words :: String }
reviewsBadge = case _ of
  Just c | c.reviews > 0 -> Just { n: c.reviews, words: show c.reviews <> (if c.reviews == 1 then " review comment" else " review comments") <> " to answer" }
  _ -> Nothing

-- | To-do #1052: the line that links an answered question and its follow-up row. On the follow-up: "Your answer “yes”
-- | to" and the question (#7 Ship the fix?), then how it closes (`hint`; none once done). On the answered question:
-- | "Waiting on you:" (his step), "Claude is doing:" or "Done:" and the follow-up row with his answer. `target` is the
-- | row a tap jumps to. Nothing on any other row.
followUpLine :: Todo -> Maybe { lead :: String, link :: String, target :: Int, done :: Boolean, hint :: String }
followUpLine t = case t.followUpOf, t.followUp of
  Just q, _ ->
    Just
      { lead: (if t.done then "Finished. " else "") <> (if q.answer == "" then "Follows up" else "Your answer \x201C" <> q.answer <> "\x201D to")
      , link: "#" <> show q.todo <> " " <> q.title
      , target: q.todo
      , done: t.done
      , hint: if t.done then "" else if q.mine then "Closes when you tick it." else "Closes when Claude's work lands, or by hand."
      }
  _, Just f ->
    Just
      { lead: if f.done then "Done:" else if f.mine then "Waiting on you:" else "Claude is doing:"
      , link: "#" <> show f.todo <> " " <> (if f.answer == "" then f.title else f.answer)
      , target: f.todo
      , done: f.done
      , hint: ""
      }
  _, _ -> Nothing

-- | Story #358: a group on the To do panel: the rows of one hand-made group (key "g:<name, lower case>"), or of one story
-- | ("s:<ref>") when they have no group of their own. `name` is the group's name as first written, or the story's ref.
type TodoGroup = { key :: String, name :: String, story :: Maybe String, rows :: Array Todo }

-- | The group a row is drawn under: its own group's name wins over its story.
groupKeyOf :: Todo -> Maybe { key :: String, name :: String, story :: Maybe String }
groupKeyOf t = case t.group, t.story of
  Just g, _ -> Just { key: "g:" <> toLower (joinWith " " (filter (_ /= "") (split (Pattern " ") g))), name: g, story: Nothing }
  Nothing, Just s -> Just { key: "s:" <> s, name: s, story: Just s }
  Nothing, Nothing -> Nothing

-- | A tab's rows (in the order drawn) split into its groups, in the order of each group's first row, and the rest. Only on
-- | For you, For Claude and Later (Catch up and Done are records). A hand-made group shows with any number of rows (he
-- | made it); a story's rows only make a group when two or more are on the tab.
groupsOf :: Tab -> Array Todo -> { groups :: Array TodoGroup, rest :: Array Todo }
groupsOf = groupsBy groupKeyOf

-- | The same, by another rule for a row's group.
groupsBy :: (Todo -> Maybe { key :: String, name :: String, story :: Maybe String }) -> Tab -> Array Todo -> { groups :: Array TodoGroup, rest :: Array Todo }
groupsBy keyOf tab ts
  | tab == CatchUp || tab == Done = { groups: [], rest: ts }
  | otherwise =
      let
        keyed = mapMaybe (\t -> keyOf t <#> \k -> { k, t }) ts
        keys = nub (map _.k.key keyed)
        one key = let rs = filter (\x -> x.k.key == key) keyed in Array.head rs <#> \h -> { key, name: h.k.name, story: h.k.story, rows: map _.t rs }
        kept g = isNothing g.story || length g.rows >= 2
        groups = filter kept (mapMaybe one keys)
        inGroup t = maybe false (\k -> Array.elem k.key (map _.key groups)) (keyOf t)
      in
        { groups, rest: filter (not <<< inGroup) ts }

-- | A group's move that can still be undone (to-do #2133): the rows it moved (never one that was already there, nor one
-- | the bridge skipped), how many, which way, and the toast's words.
type MoveUndo = { ids :: Array Int, total :: Int, park :: Boolean, text :: String, at :: Number }

countTodos :: Int -> String
countTodos n = if n == 1 then "1 to-do" else show n <> " to-dos"

-- | The toast after a group's button: how many rows moved, and how many did not (with the bridge's reason, if it gave one).
movedWords :: { park :: Boolean, moved :: Int, left :: Int, why :: Maybe String } -> String
movedWords m
  | m.moved == 0 = "Nothing moved: " <> fromMaybe "these to-dos changed since the list was read" m.why
  | otherwise = (if m.park then "Moved " else "Brought ") <> count <> (if m.park then " to Later" else " back") <> rest
      where
      count = if m.left == 0 then countTodos m.moved else show m.moved <> " of " <> countTodos (m.moved + m.left)
      rest = if m.left == 0 then "" else ". " <> show m.left <> " did not move" <> maybe "" (": " <> _) m.why

-- | One row's own Bring back or Move to Later, in the same toast. `home`: the column it came back to.
movedOne :: Boolean -> Int -> String -> String
movedOne park id home = if park then "Moved #" <> show id <> " to Later" else "Brought #" <> show id <> " back to " <> home

-- | He moves one row of the last move the other way himself: the toast keeps Undo for the rest of them (Nothing: it was not
-- | one of them, or it was the last).
movedAgain :: Boolean -> Int -> MoveUndo -> Maybe MoveUndo
movedAgain park id u =
  if u.park /= park && Array.elem id u.ids && n > 0 then Just (u { ids = rest, total = n, text = "#" <> show id <> (if u.park then " is back. " else " is in Later again. ") <> countTodos n <> " from that move " <> (if n == 1 then "is" else "are") <> (if u.park then " still in Later" else " still back") })
  else Nothing
  where
  rest = filter (_ /= id) u.ids
  n = length rest

-- | The rows Undo sends: of the ones that move moved, those still where it put them. A row ticked, brought back or given
-- | to someone since is left as it is now.
undoRows :: MoveUndo -> Array Todo -> Array Int
undoRows u ts = filter (\id -> maybe false still (Array.find (\t -> t.id == id) ts)) u.ids
  where
  still t = not t.done && Array.elem (if u.park then "back" else "later") (handActions t)

-- | What Undo did, in words: all of them, some (the rest changed since), or none.
undoneWords :: MoveUndo -> Int -> String
undoneWords u n = case u.total - n of
  _ | n == 0 -> "Nothing to undo: " <> (if u.total == 1 then "that to-do has" else "those to-dos have") <> " changed since"
  left | left > 0 -> show n <> " of " <> countTodos u.total <> place <> ". " <> show left <> " had changed since, so " <> (if left == 1 then "it was" else "they were") <> " left alone"
  _ -> countTodos n <> place
  where
  place = (if n == 1 then " is" else " are") <> (if u.park then " back where " <> (if n == 1 then "it was" else "they were") else " in Later again")

-- | The hand-made groups' names in use (the Group field's suggestions), as first written, A to Z.
groupNames :: Array Todo -> Array String
groupNames ts = sort (map _.name (Array.nubByEq (\a b -> a.key == b.key) (mapMaybe (\t -> if isJust t.group then groupKeyOf t else Nothing) ts)))

-- | To-do #2475: a row his own tick has just moved out of the tab he is looking at (finished, handed to Claude, opened
-- | again from Done). It is drawn where it was, saying where it goes, with an Undo, until he has moved on: `at` is pushed
-- | on while the pointer or the keyboard is on the list and by every further tick, and the row leaves `holdMs` after it.
-- | `after` is the rows that followed it when he ticked (its place); `step` the step he ticked, `wasDone` the row before.
type Held = { id :: Int, from :: Tab, after :: Array Int, at :: Number, step :: Maybe Int, wasDone :: Boolean, title :: String }

-- | How long a held row stays once nothing holds it: time to see the tick land and to reach Undo, short enough that the
-- | list is true again when he looks back.
holdMs :: Number
holdMs = 5000.0

-- | The hold a tick on `row` starts, at the moment he ticks: where it is and what follows it in the list.
holdOf :: Number -> Maybe Int -> Todo -> Array Todo -> Held
holdOf now step row ts =
  { id: row.id, from: tabOf row, after: map _.id (Array.drop 1 (Array.dropWhile (\t -> t.id /= row.id) ts)), at: now, step, wasDone: row.done, title: row.title }

-- | Each second: while the list is held (the pointer or the keyboard on it, a tick on its way) every hold starts again;
-- | otherwise the ones older than `holdMs` go.
holdsTick :: Boolean -> Number -> Array Held -> { stay :: Array Held, go :: Array Held }
holdsTick listHeld now hs =
  if listHeld then { stay: map (_ { at = now }) hs, go: [] }
  else { stay: filter (\h -> h.at + holdMs > now) hs, go: filter (\h -> h.at + holdMs <= now) hs }

-- | The bridge's word for a tab (a served row's `tab`).
tabKey :: Tab -> String
tabKey = case _ of
  ForYou -> "forYou"
  ForClaude -> "forClaude"
  Open -> "open"
  CatchUp -> "catchUp"
  Done -> "done"

-- | The list as the panel draws it while rows are held: each held row that has left its tab is back in it, before the
-- | first row that followed it and is still there (so nothing under the pointer moves). A row still in its tab, or gone
-- | from the list, is left to the bridge.
holdRows :: Array Held -> Array Todo -> Array Todo
holdRows hs ts = Array.foldl place ts hs
  where
  place acc h = case Array.find (\t -> t.id == h.id) acc of
    Just t | tabOf t /= h.from ->
      let
        rest = filter (\x -> x.id /= h.id) acc
        kept = t { tab = Just (tabKey h.from) }
      in
        case findIndex (\x -> Array.elem x.id h.after) rest of
          Just i -> fromMaybe (rest <> [ kept ]) (Array.insertAt i kept rest)
          Nothing -> rest <> [ kept ]
    _ -> acc

-- | The line on each held row that has left its tab, by the row as the bridge has it now.
heldLines :: Array Held -> Array Todo -> Array { id :: Int, text :: String, touch :: String }
heldLines hs ts = mapMaybe (\h -> Array.find (\t -> t.id == h.id) ts >>= \t -> if tabOf t == h.from then Nothing else Just (heldLine t)) hs

-- | What happened, and when the row goes where: with a pointer it stays while the pointer is on the list; a finger has
-- | no hover, so there it is a few seconds after the last touch (`touch`). The panel draws the one the device needs.
heldLine :: Todo -> { id :: Int, text :: String, touch :: String }
heldLine t =
  { id: t.id
  , text: what <> " It stays here until you leave this list, then moves to " <> tabName (tabOf t) <> "."
  , touch: what <> " It moves to " <> tabName (tabOf t) <> " a few seconds after your last touch on this list."
  }
  where
  what = if t.done then "Done." else if tabOf t == ForClaude then "Claude's move now." else "Open again."

-- | To-do #2622: what an opened row's Project field offers: the bridge's products, and the groups in use that are none of
-- | them, each A to Z. No products (no list on the bridge): the Group field, a name typed in. `loose`: while one project
-- | is picked, the rows of no project, which every project shows. `byLinks`: an open row's project as its repo, change
-- | or words say, whatever group it is put in: a row in no group is drawn under it when it is a product.
type Grouping = { projects :: Array String, groups :: Array String, loose :: Array Int, byLinks :: Array { id :: Int, name :: String } }

-- | The products, and the groups in use that are no product. A group spelled another way than its product ("tide pool")
-- | is that product.
groupChoices :: Array String -> Array Todo -> { projects :: Array String, groups :: Array String }
groupChoices products ts = { projects: products', groups: _ } $ filter (\n -> not (Array.elem (toLower n) (map toLower products'))) (groupNames ts)
  where
  products' = sort products
