-- | The Plan lane's pure logic (docs/plans/2026-12-16-stories.md section 9, story #149): what the board keeps of
-- | GET /v1/stories, when to ask, the groups (Planned, Not ranked yet, Closed with open criteria, Done lately), a row's
-- | words (state, criteria progress, what blocks it, who is on it), the filters, and the story tag on Work and To do rows.
module Component.PlanHelpers
  ( PlanState
  , noPlan
  , planDue
  , planPath
  , applyStories
  , PlanFilter
  , noPlanFilter
  , Groups
  , groups
  , inProgress
  , Work
  , liveWork
  , branchUrl
  , liveCriteria
  , progress
  , progressText
  , closedWithOpen
  , stateWord
  , blockedLine
  , whoLine
  , onLink
  , repoOf
  , shortRef
  , numberOf
  , storyRepos
  , findStory
  , StoryTag
  , storyTags
  , planCount
  , flagWords
  , storyRepoCheck
  , workOrder
  , orderOf
  , Ahead
  , aheadOfBlocker
  , aheadLine
  , Place(..)
  , movePlace
  , moveBy
  , workStories
  , workTodos
  , isTodoList
  , TodoMove
  , todoMove
  , Slot
  , dropAt
  , dropLayout
  , stuckWords
  , gripId
  , moveBtnId
  , askMessage
  , askBtnId
  , ReplyView
  , workReply
  ) where

import Prelude

import Bridge.Types.Story (Criterion, OnIt, StoriesPage, Story)
import Bridge.Types.WorkOrder (WorkRow)
import Component.ChatHelpers (Reply, ticketReply)
import Control.Alt ((<|>))
import Data.Array (any, mapMaybe, deleteAt, filter, find, findIndex, foldl, head, index, insertAt, length, mapWithIndex, nub, null, reverse, take, drop)
import Data.Tuple (Tuple(..))
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), contains, indexOf, joinWith, lastIndexOf, split, stripPrefix, toLower, trim)
import Data.String.CodeUnits as SCU

-- | What the board keeps of GET /v1/stories. missing: the bridge has no such route (an older one); page: the last full
-- | answer (configured); at: when it was last asked.
type PlanState =
  { loaded :: Boolean
  , missing :: Boolean
  , configured :: Boolean
  , page :: Maybe StoriesPage
  , error :: Maybe String
  , last :: String
  , at :: Number
  }

noPlan :: PlanState
noPlan = { loaded: false, missing: false, configured: false, page: Nothing, error: Nothing, last: "", at: 0.0 }

-- | Every round while the bridge has stories (cheap: ?since); else every 30 s (the watcher may have been turned on).
planDue :: PlanState -> Number -> Boolean
planDue p now = (p.configured && not p.missing) || now - p.at >= 30000.0

planPath :: PlanState -> String
planPath p = "../v1/stories" <> (if p.configured && p.last /= "" then "?since=" <> p.last else "")

applyStories :: Number -> StoriesPage -> PlanState -> PlanState
applyStories now pg p
  | pg.unchanged = p { at = now, loaded = true }
  | not pg.configured = noPlan { at = now, loaded = true, error = pg.error }
  | otherwise = { loaded: true, missing: false, configured: true, page: Just pg, error: Nothing, last: pg.last, at: now }

-- | The lane's filters: one repo (Nothing: all), ready only, and the lane bar's filter words.
type PlanFilter = { repos :: Maybe (Array String), ready :: Boolean, text :: String }

noPlanFilter :: PlanFilter
noPlanFilter = { repos: Nothing, ready: false, text: "" }

-- | "owner/repo#12" → "owner/repo".
repoOf :: String -> String
repoOf ref = case lastIndexOf (Pattern "#") ref of
  Just i -> SCU.take i ref
  Nothing -> ref

-- | "owner/repo#12" → "repo#12" (the owner is in the full reference, on the story's page).
shortRef :: String -> String
shortRef ref = case lastIndexOf (Pattern "/") ref of
  Just i -> SCU.drop (i + 1) ref
  Nothing -> ref

-- | "owner/repo#12" → "12".
numberOf :: String -> String
numberOf ref = case lastIndexOf (Pattern "#") ref of
  Just i -> SCU.drop (i + 1) ref
  Nothing -> ref

-- | The repos the chips offer: the watcher's, then any a story names that it no longer lists.
storyRepos :: StoriesPage -> Array String
storyRepos pg = nub (map _.repo pg.repos <> map (repoOf <<< _.ref) pg.stories)

findStory :: String -> Array Story -> Maybe Story
findStory ref = find (\s -> toLower s.ref == toLower ref)

passes :: PlanFilter -> Story -> Boolean
passes f s =
  (maybe' true (any (\r -> toLower (repoOf s.ref) == toLower r)) f.repos)
    && (not f.ready || s.state == "ready")
    && (f.text == "" || contains (Pattern (toLower f.text)) (toLower (s.ref <> " " <> s.title)))
  where
  maybe' d g = case _ of
    Just x -> g x
    Nothing -> d

-- | The lane's groups (story #177 AC2), each in rank order: Up next (open, nobody working it), In progress (an agent on
-- | it or an open pull request), Done (closed: done and dropped, closed lately first, as served). The served order is
-- | ranked first, then not ranked oldest first, so each group keeps it. Ready only draws Up next alone (ready ones).
type Groups = { upNext :: Array Story, inProgress :: Array Story, done :: Array Story }

groups :: PlanFilter -> Array Story -> Groups
groups f all' =
  let
    xs = filter (passes f) all'
    open = filter _.open xs
  in
    { upNext: filter (not <<< inProgress) open
    , inProgress: if f.ready then [] else filter inProgress open
    , done: if f.ready then [] else filter (not <<< _.open) xs
    }

-- | Someone is working it: an agent on it (any live state, paused too) or an open pull request. A to-do alone is not.
inProgress :: Story -> Boolean
inProgress s = s.open && (any (\o -> o.kind == "agent") s.on || any (\p -> p.state == "open") s.prs)

-- | The criteria that count: not dropped.
liveCriteria :: Story -> Array Criterion
liveCriteria s = filter (not <<< _.dropped) s.criteria

-- | Ticked of live; Nothing when it has none (a story not trusted, or not in the format).
progress :: Story -> Maybe { done :: Int, total :: Int }
progress s =
  let
    l = liveCriteria s
  in
    if null l then Nothing else Just { done: length (filter _.done l), total: length l }

progressText :: Story -> String
progressText s = case progress s of
  Just p -> show p.done <> " of " <> show p.total
  Nothing -> if s.trusted then "No criteria" else ""

closedWithOpen :: Story -> Boolean
closedWithOpen s = not s.open && s.reason == "completed" && any (not <<< _.done) (liveCriteria s)

-- | The state's word and tone (the colour never stands alone).
stateWord :: Story -> { word :: String, tone :: String }
stateWord s = case s.state of
  "ready" | s.waitsOnOwner -> { word: "Waits for your go", tone: "warn" } -- story #399 (UI review): the word the work order's Later uses
  "ready" -> { word: "Ready", tone: "ok" }
  "doing" -> { word: "Doing", tone: "running" }
  "blocked" -> { word: if s.worked then "Blocked, someone is on it" else "Blocked", tone: "warn" }
  "done" -> { word: "Done", tone: "done" }
  "dropped" -> { word: "Dropped", tone: "off" }
  "not-trusted" -> { word: "Not trusted", tone: "bad" }
  _ -> { word: "Unknown", tone: "off" }

-- | "Blocked by: <title>" for the first open blocker (its reference when it has no title), "and 2 more" for the others.
blockedLine :: Story -> Maybe String
blockedLine s =
  let
    open = filter _.open s.blockedBy
  in
    head open <#> \b ->
      "Blocked by: " <> fromMaybe b.ref b.title <> (if length open > 1 then " and " <> show (length open - 1) <> " more" else "")

-- | Who is on it, in one line: the agent's label, else the to-do, else the open pull request; Nothing: nobody.
whoLine :: Story -> Maybe String
whoLine s = case find (\o -> o.kind == "agent") s.on, find (\o -> o.kind == "todo") s.on, openPr of
  Just a, _, _ -> Just ("Agent: " <> a.label)
  _, Just t, _ -> Just ("To-do #" <> t.id <> ": " <> t.label)
  _, _, Just p -> Just ("Pull request #" <> show p.number)
  _, _, _ -> Nothing
  where
  openPr = case find (\p -> p.state == "open" && not p.part) s.prs of
    Just p -> Just p
    Nothing -> find (\p -> p.state == "open") s.prs

-- | The board's row link for who is on it (Component.RowLink: #row-agent-<id>, #row-todo-<id>).
onLink :: OnIt -> String
onLink o = "#row-" <> (if o.kind == "agent" then "agent" else "todo") <> "-" <> o.id

-- | The tag on a Work or To do row: the story it works on.
type StoryTag = { ref :: String, title :: String }

-- | "agent:<id>" and "todo:<id>" → the story it is on (the first, in rank order), from the stories' `on` lists.
storyTags :: Maybe StoriesPage -> Map String StoryTag
storyTags = case _ of
  Nothing -> M.empty
  Just pg -> foldl add M.empty pg.stories
  where
  add m s = foldl (\acc o -> let k = o.kind <> ":" <> o.id in if M.member k acc then acc else M.insert k { ref: s.ref, title: s.title } acc) m s.on

-- | The lane's one line of counts: "5 up next · 2 in progress · 3 done".
planCount :: Groups -> String
planCount g = joinWith " · " [ show (length g.upNext) <> " not started", show (length g.inProgress) <> " in progress", show (length g.done) <> " done" ]

-- | A story's format flags in words.
flagWords :: Story -> Array String
flagWords s =
  nub
    ( map word s.flags
        <> (if s.format && null s.flags then [ "it is not in the story format" ] else [])
    )
  where
  word = case _ of
    "no-why" -> "it has no Why"
    "no-criteria" -> "it has no acceptance criteria"
    "no-id" -> "a criterion has no id"
    "same-id" -> "two criteria share an id"
    x -> x

-- | A repo typed in Settings > Watchers > Stories: Nothing when it can be added, else why not, in words.
storyRepoCheck :: String -> Array String -> Maybe String
storyRepoCheck repo have =
  if repo == "" then Just "Type a repo first, as owner/repo."
  else if not (repoShape repo) then Just "Write it as owner/repo, like acme/app."
  else if any (\x -> toLower x == toLower repo) have then Just (repo <> " is already in the list.")
  else if length have >= 20 then Just "That is 20 repos already, the most it reads. Remove one first."
  else Nothing

-- | owner/repo: two names of letters, digits, _ . and -, neither starting with . or -.
repoShape :: String -> Boolean
repoShape r = case split (Pattern "/") r of
  [ o, n ] -> part o && part n && not (contains (Pattern "..") r)
  _ -> false
  where
  part x = x /= "" && SCU.length x <= 100 && SCU.take 1 x /= "." && SCU.take 1 x /= "-" && foldl (\acc c -> acc && word c) true (SCU.toCharArray x)
  word c = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '-'

-- | Story #177 AC1: where one agent's work on a story is. branch: "repo · branch" words and its forge link when the
-- | forge repo is known; pr: the agent's change (joined from the board's changes list), else the story's open pull
-- | request on that branch, else the story's open one: words and a link.
type Work =
  { agent :: OnIt
  , branch :: Maybe { name :: String, repo :: Maybe String, url :: Maybe String }
  , worktree :: Maybe String
  , pr :: Maybe { text :: String, url :: Maybe String, change :: Maybe String }
  }

-- | changes: the board's Changes rows as {id, ref, title, url}.
liveWork :: Array { id :: String, ref :: String, title :: String, url :: Maybe String } -> Story -> Array Work
liveWork changes s = map one (filter (\o -> o.kind == "agent") s.on)
  where
  one o =
    let
      change = o.change >>= \id -> find (\c -> c.id == id) changes
      storyPr = case o.branch >>= \b -> find (\p -> p.branch == b && p.state /= "closed") s.prs of
        Just p -> Just p
        Nothing -> find (\p -> p.state == "open" && not p.part) s.prs <|> find (\p -> p.state == "open") s.prs
      branchPr = o.branch >>= \b -> find (\p -> p.branch == b) s.prs
      forge = (change >>= _.url) <|> (_.url <$> branchPr)
    in
      { agent: o
      , branch: o.branch <#> \b -> { name: b, repo: o.repo, url: forge >>= \u -> branchUrl u b }
      , worktree: o.worktree
      , pr: case change of
          Just c -> Just { text: c.ref <> " " <> c.title, url: c.url >>= https, change: Just c.id }
          Nothing -> storyPr <#> \p -> { text: "Pull request #" <> show p.number <> (if p.state == "merged" then " · merged" else ""), url: https p.url, change: Nothing }
      }
  https u = if SCU.take 8 u == "https://" then Just u else Nothing

-- | A branch's page from a pull or merge request's https url: GitHub ".../pull/12" → ".../tree/<branch>", GitLab
-- | ".../-/merge_requests/12" → ".../-/tree/<branch>". Any other url: Nothing (never guessed).
branchUrl :: String -> String -> Maybe String
branchUrl u b
  | SCU.take 8 u /= "https://" = Nothing
  | otherwise = case indexOf (Pattern "/-/merge_requests/") u of
      Just i -> Just (SCU.take i u <> "/-/tree/" <> b)
      Nothing -> case lastIndexOf (Pattern "/pull/") u of
        Just i -> Just (SCU.take i u <> "/tree/" <> b)
        Nothing -> Nothing

-- | Story #399: the work order, the Up next group's stories in the served order (ranked first, then not ranked oldest
-- | first; nobody on them yet), whatever the lane's filters: the numbers 1, 2, 3 the list and the graph both show.
workOrder :: Array Story -> Array String
workOrder all' = map _.ref (groups noPlanFilter all').upNext

-- | A story's number in the work order (1 is next), by its reference (any case).
orderOf :: Array Story -> Map String Int
orderOf all' = M.fromFoldable (mapWithIndex (\i r -> Tuple (toLower r) (i + 1)) (workOrder all'))

-- | A story planned before one of its own open blockers: the blocker later in the work order (the first such).
type Ahead = { ref :: String, title :: String, n :: Int }

aheadOfBlocker :: Map String Int -> Story -> Maybe Ahead
aheadOfBlocker nums s = do
  mine <- M.lookup (toLower s.ref) nums
  head
    ( foldl
        ( \acc b -> case M.lookup (toLower b.ref) nums of
            Just n | b.open && n > mine -> acc <> [ { ref: b.ref, title: fromMaybe b.ref b.title, n } ]
            _ -> acc
        )
        []
        s.blockedBy
    )

-- | "Planned before its blocker: Index songs (number 6). Claude skips it until that one is done." (the queue lists only
-- | ready stories, so a blocked one is passed over, never waited on).
aheadLine :: Ahead -> String
aheadLine a = "Planned before its blocker: " <> a.title <> " (number " <> show a.n <> "). Claude skips it until that one is done."

-- | Where a move puts a story, as POST /v1/stories/order takes it (the order issue's anchors are ranked stories).
data Place = Top | Before String | After String

derive instance eqPlace :: Eq Place

instance showPlace :: Show Place where
  show Top = "Top"
  show (Before r) = "Before " <> r
  show (After r) = "After " <> r

-- | The story `ref` dropped at index `to` of Up next (counted without it): before the first ranked story after that
-- | spot, else after the last ranked one before it, else the top. Nothing when it would not move.
movePlace :: Array Story -> String -> Int -> Maybe Place
movePlace up ref to = do
  from <- findIndex (\s -> toLower s.ref == toLower ref) up
  me <- index up from
  rest <- deleteAt from up
  let at = max 0 (min (length rest) to)
  if at == from then Nothing else pure unit
  moved <- insertAt at me rest
  let
    after = drop (at + 1) moved
    before = reverse (take at moved)
    ranked x = isJust x.rank
  pure case find ranked after, find ranked before of
    Just a, _ -> Before a.ref
    _, Just b -> After b.ref
    _, _ -> Top

-- | A move of one place up (-1) or down (+1), from the keyboard: Nothing at an end.
moveBy :: Array Story -> String -> Int -> Maybe Place
moveBy up ref d = do
  from <- findIndex (\x -> toLower x.ref == toLower ref) up
  movePlace up ref (from + d)

-- | To-do #2480: the stories of a work order section (Up next's or Later's rows), in its order, as the list a drag or an
-- | arrow moves in: its to-do and worker rows are left out (to-dos go by priority), and a row whose story the page does
-- | not hold is dropped.
workStories :: Array WorkRow -> Array Story -> Array Story
workStories rows ss = mapMaybe (\r -> if r.kind == "story" then findStory r.ref ss else Nothing) rows

-- | To-do #2496: the to-do rows of a work order section (Up next's or Later's), in its order: the list a to-do's grip or
-- | arrows move in ("todo" in Up next, "latertodo" in Later; to-dos always come before the section's stories).
workTodos :: Array WorkRow -> Array WorkRow
workTodos = filter (\r -> r.kind == "todo" && r.todo > 0)

-- | To-do #2496: whether a drag list holds to-dos (a move writes POST /v1/todos/order) or stories (POST /v1/stories/order).
isTodoList :: String -> Boolean
isTodoList l = l == "todo" || l == "latertodo"

-- | To-do #2496: what one to-do move sends: the section's to-do ids in the new order, the row moved, and the priority
-- | it takes when the move crossed a priority (Nothing: it keeps its own).
type TodoMove = { ids :: Array Int, id :: Int, priority :: Maybe String }

-- | To-do #2496: the to-do row `key` dropped at index `to` of its list (counted without it). The work order lists to-dos
-- | by priority first, so a row dropped past one of another priority takes its new neighbours' (a high row dropped below
-- | a normal one becomes normal; a low one dropped above a normal one, normal), and keeps its own between rows of its
-- | own and a neighbouring priority. Nothing when it would not move.
todoMove :: Array WorkRow -> String -> Int -> Maybe TodoMove
todoMove rows key to = do
  from <- findIndex (\r -> r.key == key) rows
  me <- index rows from
  rest <- deleteAt from rows
  let at = max 0 (min (length rest) to)
  if at == from then Nothing else pure unit
  moved <- insertAt at me rest
  let
    rank r = case r.level of
      "high" -> 0
      "low" -> 2
      _ -> 1
    word k = if k == 0 then "high" else if k == 2 then "low" else "normal"
    mine = rank me
    above = if at == 0 then Nothing else rank <$> index rest (at - 1)
    below = rank <$> index rest at
    now = case above, below of
      Just a, _ | a > mine -> a
      _, Just b | b < mine -> b
      _, _ -> mine
  pure { ids: map _.todo moved, id: me.todo, priority: if now == mine then Nothing else Just (word now) }

-- | To-do #2494: he let a card go where it started, having pulled it well above (-1) or below (1) its list: why it went
-- | back. running: something runs above Up next; other: the section has cards of the other kind (to-dos, then stories).
stuckWords :: String -> Int -> { running :: Boolean, other :: Boolean } -> Maybe String
stuckWords list past at = case list, past of
  "todo", 1 | at.other -> Just "Not moved: to-dos always come before stories."
  "latertodo", 1 | at.other -> Just "Not moved: to-dos always come before stories."
  "work", (-1) | at.other -> Just "Not moved: stories always come after to-dos."
  "later", (-1) | at.other -> Just "Not moved: stories always come after to-dos."
  "todo", (-1) | at.running -> Just "Not moved: what is running now stays first."
  "work", (-1) | at.running -> Just "Not moved: what is running now stays first."
  "latertodo", (-1) -> Just "Not moved: a card leaves Later by itself, when what it waits on is done."
  "later", (-1) -> Just "Not moved: a card leaves Later by itself, when what it waits on is done."
  _, _ -> Nothing

-- | To-do #2523: a card's place in its drag list, in px from the list's top, as measured when the drag began.
type Slot = { top :: Number, height :: Number }

-- | To-do #2523: where card `me`, held with its top edge at `top`, would land: an index among the others (as movePlace
-- | and todoMove take it). A card above gives way once the held card's top passes its middle, one below once the held
-- | card's bottom does, so a short card and a tall one trade places alike. Always from the places the drag began with:
-- | a card that slid away does not change the answer, so the gap never flickers.
dropAt :: Array Slot -> Int -> Number -> Int
dropAt slots me top = case index slots me of
  Nothing -> me
  Just mine ->
    let
      before i s = let mid = s.top + s.height / 2.0 in if i < me then mid <= top else i > me && mid < top + mine.height
    in
      length (filter identity (mapWithIndex before slots))

-- | To-do #2523: the gap opened at `over`: how far each card slides (the held one's own entry is 0), and how far from its
-- | old place the held card lands.
dropLayout :: Array Slot -> Int -> Int -> { shifts :: Array Number, land :: Number }
dropLayout slots me over = case index slots me of
  Nothing -> { shifts: map (const 0.0) slots, land: 0.0 }
  Just mine ->
    let
      foot s = s.top + s.height
      space = case index slots (me + 1), index slots (me - 1) of
        Just n, _ -> n.top - foot mine
        _, Just p -> mine.top - foot p
        _, _ -> 0.0
      step = mine.height + space
      shift i _ = if i < me && i >= over then step else if i > me && i <= over then -step else 0.0
      land = case index slots over of
        Just s | over < me -> s.top - mine.top
        Just s | over > me -> foot s - mine.height - mine.top
        _ -> 0.0
    in
      { shifts: mapWithIndex shift slots, land }

-- | To-do #2480: the DOM id of a story's grip in one list (focus stays on it after an arrow key moves it).
gripId :: String -> String -> String
gripId list ref = "plan-grip-" <> list <> "-" <> ref

-- | To-do #2480: the DOM id of a story's touch arrow ("up" or "down") in one list: focus follows the story it moved.
moveBtnId :: String -> String -> String -> String
moveBtnId dir list ref = "plan-move-" <> dir <> "-" <> list <> "-" <> ref

-- | Story #414: the chat message an Ask on a story sends: the tag the bridge and Claude know from a comment on a story
-- | ("[re story owner/repo#12] "), the page section it was asked from when there is one, then his words.
askMessage :: String -> Maybe String -> String -> String
askMessage ref section words = "[re story " <> ref <> "] " <> maybe "" (\s -> "(asked from the \"" <> s <> "\" section of its plan) ") section <> trim words

-- | The DOM id of the Ask chip for a story (and section), so focus goes back to it when its box closes.
askBtnId :: String -> Maybe String -> String
askBtnId ref section = "plan-askbtn-" <> ref <> maybe "" (\s -> "-" <> s) section

-- | To-do #2469 (chat #2299): a row of the work order is asked about in one tap, as on the To do tab: Reply opens the
-- | chat composer with a chip naming the row, and the message goes tagged [re to-do #n] (or [re story owner/repo#n]).
-- | name: the row in words ("to-do #2467", "story owner/repo#14", "this worker"); title: its title.
type ReplyView = { reply :: Reply, name :: String, title :: String }

-- | A work-order row's Reply: a to-do by its number (the To do tab's own reply), a story by its ref (a Work card's story
-- | reply), what runs now as that worker (a Work row's own reply), by the id in its key ("agent:w1").
workReply :: WorkRow -> Maybe ReplyView
workReply r
  | r.kind == "todo" && r.todo > 0 = Just { reply: { kind: "todo", id: r.todo, ref: "", snippet: "" }, name: "to-do #" <> show r.todo, title: r.title }
  | r.kind == "story" && r.ref /= "" = Just { reply: ticketReply "story" r.ref r.title "" "" "", name: "story " <> r.ref, title: r.title }
  | r.kind == "agent" = stripPrefix (Pattern "agent:") r.key <#> \id -> { reply: { kind: "agent", id: 0, ref: id, snippet: r.title }, name: "this worker", title: r.title }
  | otherwise = Nothing
