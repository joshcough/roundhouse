-- | GET /v1/todos (bridge/todos.mjs todosView): the rows, each blocked row with its `waits`, a ready one with the rows it
-- | `blocks`. `{last, unchanged: true}` when nothing moved. Thin bridge M2: the board puts them in order (ready, then
-- | blocked by depth, then done) and makes each row's tab, tag, hand actions and status chip itself, with the shared
-- | views/todos.mjs (by FFI, Todo.js); the served ones are left for the bridge's other clients.
module Bridge.Types.Todo where

import Prelude

import Bridge.Types.Image (Image, images)
import Data.Argonaut.Core (Json, toNumber)
import Data.Int (fromNumber)
import Data.Tuple (Tuple(..))
import Foreign.Object (Object)
import Foreign.Object as FO
import Data.Array (elem, filter, index, length, mapMaybe, null)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), stripPrefix, take)
import Utils.Json (Many, arr, bool, boolOr, field, int, intOr, ints, many, num, obj, str, strOr, strs)
import Utils.Time (span)

-- | Thin bridge M2 (views/todos.mjs, by FFI): the served rows in the order drawn, one row's tab, tag, hand actions and
-- | status chip (its text "": none), and a parked row's tag by whose it stays.
foreign import sortTodosJson :: Array Json -> Array Json
foreign import todoViewOf :: Json -> { tab :: String, tag :: String, actions :: Array String, status :: Status }
foreign import laterTagOf :: String -> String
-- | The chips' time words in the device's time zone (views/todos.mjs; to-do #2167): a start time ("from Dec 14 21:00"),
-- | a recurring row's chip (its schedule, next / due as epoch ms, 0 for none; paused) and a finished run ("Run 3 · …").
foreign import startWords :: Number -> Boolean -> Boolean -> Number -> String
foreign import repeatWords :: String -> Number -> Number -> Boolean -> Number -> String
foreign import runWords :: Int -> Number -> Number -> String
-- | To-do #2195 (views/todos.mjs blockedWhy): why a row waits, from its served waits, the board's changes (their titles)
-- | and its word for one change, the time in the device's zone. has false: it waits on nothing.
foreign import blockedWhyOf :: Array Json -> Number -> Array { id :: String, ref :: String, title :: String } -> String -> BlockedWhy

-- | Story #460 (views/parts.mjs, by FFI): a job's parts as drawn, from the served row: the summary ("2 of 5 done ·
-- | 1 running · 1 parked", "" with no parts), whether its card stays under Working, and each part's words.
foreign import jobPartsOf :: Json -> JobParts

type JobParts = { summary :: String, working :: Boolean, parts :: Array JobPart }

-- | One part: its number and title, state (done, running, merge, problem, parked, waiting) and its word and tone, a
-- | mark glyph, its worker's label, "PR #12" and its link ("" for none), and how it was ticked.
type JobPart = { n :: Int, title :: String, state :: String, word :: String, tone :: String, mark :: String, worker :: String, agent :: String, pr :: String, url :: String, note :: String }

type BlockedWhy = { has :: Boolean, dated :: Boolean, until :: Number, short :: String, parts :: Array { sep :: String, text :: String }, lines :: Array { text :: String, target :: String, warn :: Boolean } }

-- | One thing a row waits on: a to-do, an agent, a change, or a kind a newer bridge adds (its label only).
data Wait
  = WaitTodo Int String
  | WaitAgent String String (Maybe String)
  | WaitChange String String (Maybe String)
  | WaitOther String

derive instance Eq Wait

-- | Where a row came from (#1999, #2000; bridge/todos.mjs todoFrom): every field optional, an older row has none.
type From =
  { app :: Maybe String
  , at :: Maybe Number
  , msg :: Maybe Int
  , agent :: Maybe String
  , label :: Maybe String
  , repo :: Maybe String
  , branch :: Maybe String
  , worktree :: Maybe String
  , change :: Maybe String
  , url :: Maybe String
  , commits :: Array String
  , files :: Array String
  }

type Todo =
  { id :: Int
  , title :: String
  , detail :: Maybe String
  -- | To-do #283: the detail as parts (bridge/todos.mjs todoParts): a short Why, numbered steps, Done when. Drawn in
  -- | place of `detail` when any is served (an old run-on row is served cut into them too).
  , why :: Maybe String
  , steps :: Array String
  , doneWhen :: Maybe String
  -- | To-do #295: one state per step (bridge/todos.mjs todoStepState; same order as `steps`) and whether his tap may tick
  -- | them (`stepTicks`). A tell step's tick messages Claude; an input step asks for a value and is ticked by entering it.
  , stepState :: Array StepState
  , stepTicks :: Boolean
  , note :: Maybe Int
  , images :: Array Image -- to-do #212: its pictures (a question's note's, or --todo-image), shown in the detail
  , noDetail :: Boolean
  , from :: Maybe From
  , kind :: String
  , app :: Maybe String
  , done :: Boolean
  , doneAt :: Maybe Number
  , created :: Number
  , order :: Maybe Int
  , waits :: Array Wait
  -- | To-do #2195: the served waits as they came (blockedWhyOf reads them: a date's time, a row's title, a problem).
  , waitsJson :: Array Json
  -- | The chips the bridge serves (to-do #195; bridge/todos.mjs todoChips): one per wait, then one per row it unblocks,
  -- | drawn as they come. None served: none drawn.
  , chips :: Array ServedChip
  , blocks :: Array Int
  , readyAt :: Maybe Number
  , closesOn :: Array String
  , closesOnChanges :: Array String -- #2026: the changes among closesOn (their ids), for the MR graph
  , doneNote :: Maybe String
  -- docs/plans/2026-12-10-todo-sources.md: where the row comes from. "quick" (the default: every row a person or the CLI
  -- adds), "issue" (an issue assigned to him) or "plan" (a `- [ ]` line in a repo's docs/plans). An issue or plan row has
  -- its repo, and a link (issue) or a file and line (plan); it is never ticked by hand. "ci": a workflow red on main
  -- (For Claude, a link to the run); it ticks itself when that workflow is green again.
  , source :: String
  , repo :: Maybe String
  , url :: Maybe String
  , path :: Maybe String
  , line :: Maybe Int
  , change :: Maybe String -- story #178 / to-do #989: a review row's Changes row id (the bridge serves it top level)
  , ext :: Maybe String -- an issue or plan row's stable key (issue:github:o/r#12, issue:jira:<host>/ABC-12, plan:...)
  -- docs/plans/2026-12-11-todo-questions.md: a "question" row is an open question to him. A card row names its question
  -- card (`ask`) and the first question's option labels; it leaves the list when the card closes, never by a tick.
  , ask :: Maybe String
  , options :: Array String
  -- How a closed question row ended (the bridge's questionOutcome): "answered", "timed out", "withdrawn", "closed" (lost
  -- to a restart) or "superseded"; Nothing on a hand tick and on every other row. doneNote says the rest ("Answered: main").
  , outcome :: Maybe String
  -- docs/plans/2026-12-11-question-expiry.md: when an open question times out (a note's bracket, or its card's life) and
  -- what Claude goes with then (JSON `default`). Nothing: never expires / not known.
  , expiresAt :: Maybe Number
  , qDefault :: Maybe String
  -- To-do #242: the option Claude recommends (JSON `recommended`, always one of `options`; a card row's keeps the card's own
  -- " (Recommended)" label, which the row draws without the marker). Nothing: no pick, or not a question row.
  , recommended :: Maybe String
  -- msg #383: why Claude has no pick (JSON `noRecommendation`, from `[no recommendation: <reason>]`). Nothing: none given.
  , noRecommendation :: Maybe String
  -- docs/plans/2026-12-11-todo-catch-up.md: a done row he did not finish himself, not yet marked seen (the Catch up tab),
  -- and who ticked it: "auto" (closes-on), "source" (its issue, plan or question), "claude" (the CLI); Nothing: him.
  , unseen :: Boolean
  , doneBy :: Maybe String
  -- Why it is in Catch up (to-do #150, bridge/catchup.mjs): money, data, others, irreversible, against-pref, failure or
  -- yours (his to-do, ticked by Claude). Kept after he has seen it. Nothing: routine, or his own.
  , catchUp :: Maybe String
  -- Story #247 (bridge/decisions.mjs): where this Catch up row's entry in a repo's docs/decisions.md went, in the bridge's
  -- words ("Decision logged in o/r (docs/decisions.md, PR #41)", "Decision will be logged in ...", "Decision not logged in ...: held back, ..."),
  -- and the PR once there is one. Nothing: not a Catch up row, or an older bridge.
  , recorded :: Maybe Recorded
  -- Priority (msg 183; bridge/todos.mjs): "high", "normal" or "low" (absent or any other word: normal, so an older
  -- bridge's rows read as normal). prioMine: he set it himself (prioBy "user"); Claude's --todo-priority no longer moves it.
  , priority :: String
  , prioMine :: Boolean
  -- claude-skills docs/plans/2026-12-12-instructions-to-code.md (item 1): the worker on an open row (bridge/todos.mjs
  -- `work`: its agent, label and st: "merge", "decision", or why it is back to open: "blocked", "failed", "stopped",
  -- "no result", "change closed") and whether the row is started (served `stage: "started"`). Nothing: no worker.
  , work :: Maybe Work
  -- | The story this row works on (docs/stories.md; "owner/repo#12", set with --todo-story). Story #282: the Work column
  -- | draws a to-do's card as its story's card. Nothing: none.
  , story :: Maybe String
  -- | Story #358: his hand-made group (--todo-group, or the opened row's Group field). The panel draws the rows of one
  -- | group (or, with none, of one story) under one header. Nothing: none.
  , group :: Maybe String
  , started :: Boolean
  -- Issue #52 (bridge/todos.mjs `ended`): a change the row names merged or closed and no rule closes the row. Nothing:
  -- no flag (an older bridge, or a done row).
  , ended :: Maybe Ended
  -- Thin bridge M2 (views/todos.mjs todoTag, todoActions; convention audit B1, B2): the row's tag and the hand actions
  -- the bridge accepts (done, undo, delete, foryou, ...), made by the board from the served row; a source the board does
  -- not know reads "Unknown" with no action. Always Just from decodeTodo (Maybe: a tap's own guess may set them).
  , tag :: Maybe String
  , actions :: Maybe (Array String)
  -- The tab the row is on (views/todos.mjs todoTab, from the bridge's `turn`: forYou, forClaude, open, catchUp, done)
  -- and a done row's status chip {text, tone} where one is shown (views/todos.mjs todoStatus). Whether it is blocked
  -- (its waits) is the bridge's.
  , tab :: Maybe String
  -- Lanes (docs/plans/2026-12-15-lanes-and-counts.md): whose move it is ("you" | "claude" | "later"), his step when the
  -- move is his by a step, and how the row changed hands. All the bridge's; Nothing / empty from an older one.
  , turn :: Maybe String
  , yourStep :: Maybe YourStep
  , moves :: Array Move
  -- The Idle rule (bridge/todos.mjs todoIdle): Claude's move, no worker, no wait, no date, past its time. `idle` is the
  -- chip's words; `stale` the rows a "Still want these?" row lists (each with its own idle words, "" when settled since).
  , idle :: Maybe String
  , stale :: Array Stale
  , blockedServed :: Maybe Boolean
  -- | Story #253: a for-you or for-claude row parked in Later keeps whose it is: `for` ("you" | "claude", the column
  -- | Bring back returns it to) and `tag` (the words of its tag, "For you" / "For Claude"). Nothing: not parked.
  , later :: Maybe { for :: String, tag :: String }
  , status :: Maybe Status
  -- To-do #1052 (bridge/todos.mjs questionFollowUp): an answered question's follow-up row names the question and his answer
  -- (`followUpOf`); the answered question names its follow-up and whether it is done (`followUp`). Nothing: no link.
  , followUpOf :: Maybe FollowUpOf
  , followUp :: Maybe FollowUp
  -- Story #324 (bridge/todos.mjs todoRepeatServed): a recurring row's schedule in words, its next time (armed) or the
  -- time it fired (due), paused, and how many runs it finished. `runOf`: a done row that is one finished run of a
  -- recurring row, with its words ("Run 3 · Dec 19 07:12"). Nothing: an ordinary row, or an older bridge.
  , repeat :: Maybe Repeat
  , runOf :: Maybe RunOf
  -- | Story #460: a job in parts (views/parts.mjs). summary "" and no parts: an ordinary row.
  , jobParts :: JobParts
  }

type Repeat = { text :: String, next :: Maybe Number, due :: Maybe Number, paused :: Boolean, runs :: Int }
type RunOf = { todo :: Int, n :: Int, text :: String }

-- | `mine`: the follow-up is his step (served `for: "you"`), else Claude's.
type FollowUpOf = { todo :: Int, title :: String, answer :: String, mine :: Boolean }

type FollowUp = { todo :: Int, title :: String, answer :: String, done :: Boolean, mine :: Boolean }

-- | One step's state (to-do #295): ticked (by "user" or "claude"), a tell step, the label of the value it asks for and the
-- | value entered.
-- | Lanes: `who` ("user" | "claude") when the step has an owner, the choices of a step he answers with one tap, and
-- | `back` on a step he sent back to Claude.
type StepState = { done :: Boolean, tell :: Boolean, input :: Maybe String, value :: Maybe String, by :: Maybe String, who :: Maybe String, options :: Array String, back :: Boolean }

-- | His step on a row in his lane (bridge/todos.mjs todosView `yourStep`): which step, its words, the value or choices it
-- | asks for, what Claude does after it, and whether he may send it back to Claude.
type YourStep = { n :: Int, of :: Int, text :: String, input :: Maybe String, options :: Array String, next :: Array String, back :: Boolean }

-- | One change of hands (`moves`): to "you" or "claude", when, and who did it ("user" | "claude").
type Move = { to :: String, at :: Number, by :: String }

-- | One row a "Still want these?" row asks about.
type Stale = { id :: Int, title :: String, text :: String }

decodeStepState :: Json -> Maybe StepState
decodeStepState j = do
  o <- obj j
  let some k = str o k >>= \v -> if v == "" then Nothing else Just v
  pure { done: boolOr false o "done", tell: boolOr false o "tell", input: some "input", value: some "value", by: str o "by", who: some "who", options: strs o "options", back: boolOr false o "back" }

-- | The state of step i (0-based): an older bridge serves none, so every step reads unticked.
stepAt :: Todo -> Int -> StepState
stepAt t i = fromMaybe { done: false, tell: false, input: Nothing, value: Nothing, by: Nothing, who: Nothing, options: [], back: false } (index t.stepState i)

-- | "2/5" on a row whose steps are ticked by hand; Nothing on any other row.
stepsProgress :: Todo -> Maybe String
stepsProgress t = if t.stepTicks && not (null t.steps) then Just (show (length (filter _.done t.stepState)) <> "/" <> show (length t.steps)) else Nothing

-- | A done row's chip (bridge/todos.mjs todoStatus): its words and tone (ok, claude, info, miss).
type Status = { text :: String, tone :: String }

-- | The tab counts as the bridge counted them (todosView `counts`); Nothing from an older bridge.
-- | Story #178: `reviews` the open Reviews rows (new comments on his changes), `reviewsBy` the same by change id: the
-- | PRs/MRs lane's red count and its rows' chips. 0 and empty from an older bridge.
type TodoCounts = { forYou :: Int, forClaude :: Int, open :: Int, catchUp :: Int, idle :: Int, reviews :: Int, reviewsBy :: Object Int }

type Ended = { change :: String, label :: String, state :: String }
type Recorded = { text :: String, state :: String, url :: Maybe String }

type Work = { agent :: String, label :: String, st :: Maybe String, stuck :: Maybe { what :: String, since :: Number } }

type TodosPage = { last :: Int, unchanged :: Boolean, todos :: Many Todo, changes :: Maybe Int, counts :: Maybe TodoCounts, products :: Array Product }

-- | To-do #2622: one product and its repos, from the bridge's private list (<state>/todo-products.json). None: an older
-- | bridge, or no list.
type Product = { name :: String, repos :: Array String }

-- | One served chip: kind (todo, agent, change; another is drawn with no jump), the row's id, role (waits, unblocks),
-- | its words and tone (plain, warn).
type ServedChip = { kind :: String, id :: String, role :: String, text :: String, tone :: String }

decodeChip :: Json -> Maybe ServedChip
decodeChip j = do
  o <- obj j
  text <- str o "text"
  pure { kind: strOr "unknown" o "kind", id: strOr "" o "id", role: strOr "waits" o "role", text, tone: strOr "plain" o "tone" }

decodeWait :: Json -> Maybe Wait
decodeWait j = do
  o <- obj j
  case int o "todo" of
    Just n -> pure (WaitTodo n (strOr ("#" <> show n) o "title"))
    Nothing -> case str o "agent" of
      Just a -> pure (WaitAgent a (strOr a o "label") (str o "problem"))
      Nothing -> case str o "change" of
        Just c -> pure (WaitChange c (strOr c o "label") (str o "problem"))
        Nothing -> WaitOther <$> str o "label"

-- | Only an http(s) link is kept (the board draws it as a link).
decodeFrom :: Json -> Maybe From
decodeFrom j = do
  o <- obj j
  let
    s k = case str o k of
      Just "" -> Nothing
      v -> v
  pure
    { app: s "app"
    , at: num o "at"
    , msg: case int o "msg" of
        Just n | n > 0 -> Just n
        _ -> Nothing
    , agent: s "agent"
    , label: s "label"
    , repo: s "repo"
    , branch: s "branch"
    , worktree: s "worktree"
    , change: s "change"
    , url: s "url" >>= \u -> if isWeb u then Just u else Nothing
    , commits: strs o "commits"
    , files: strs o "files"
    }

-- | An http(s) link (the board draws it as a link); anything else is dropped.
isWeb :: String -> Boolean
isWeb u = stripPrefix (Pattern "https://") u /= Nothing || stripPrefix (Pattern "http://") u /= Nothing

decodeTodo :: Json -> Maybe Todo
decodeTodo j = do
  o <- obj j
  id <- int o "id"
  title <- str o "title"
  let
    ws = many decodeWait (arr o "waits")
    v = todoViewOf j
  pure
    { id
    , title
    , detail: case str o "detail" of
        Just "" -> Nothing
        d -> d
    , why: nonEmpty (str o "why")
    , steps: filter (_ /= "") (strs o "steps")
    , doneWhen: nonEmpty (str o "doneWhen")
    , stepState: mapMaybe decodeStepState (arr o "stepState")
    , stepTicks: boolOr false o "stepTicks"
    , note: int o "note"
    , images: images o "images"
    , noDetail: boolOr false o "noDetail"
    , from: field o "from" >>= decodeFrom
    , kind: strOr "unknown" o "kind" -- a row with no kind is not his to-do (convention audit B1): the tab rule puts it on Later
    , app: str o "app"
    , done: boolOr false o "done"
    , doneAt: num o "doneAt"
    , created: fromMaybe 0.0 (num o "created")
    , order: case int o "order" of
        Just n | n > 0 -> Just n
        _ -> Nothing
    , waits: ws.items
    , waitsJson: arr o "waits"
    , jobParts: jobPartsOf j
    , chips: (many decodeChip (arr o "chips")).items
    , blocks: ints o "blocks"
    , readyAt: num o "readyAt"
    , turn: str o "turn"
    , yourStep: field o "yourStep" >>= obj >>= \y -> { n: _, of: _, text: _, input: nonEmpty (str y "input"), options: strs y "options", next: strs y "then", back: boolOr false y "back" } <$> int y "n" <*> int y "of" <*> str y "text"
    , moves: mapMaybe (\m -> obj m >>= \x -> { to: _, at: _, by: fromMaybe "" (str x "by") } <$> str x "to" <*> num x "at") (arr o "moves")
    , idle: field o "idle" >>= obj >>= \i -> str i "text"
    , stale: mapMaybe (\x -> obj x >>= \y -> { id: _, title: strOr "" y "title", text: strOr "" y "text" } <$> int y "id") (arr o "stale")
    , closesOn: (many decodeClose (arr o "closesOn")).items
    , closesOnChanges: (many (\c -> obj c >>= \x -> str x "change") (arr o "closesOn")).items
    , doneNote: case str o "doneNote" of
        Just "" -> Nothing
        d -> d
    , source: case str o "source" of
        Just "issue" -> "issue"
        Just "plan" -> "plan"
        Just "ci" -> "ci"
        Just "review" -> "review"
        Just "question" -> "question"
        Just "quick" -> "quick"
        Nothing -> "quick"
        Just "" -> "quick"
        _ -> "unknown"
    , repo: nonEmpty (str o "repo")
    , url: nonEmpty (str o "url") >>= \u -> if isWeb u then Just u else Nothing
    , path: nonEmpty (str o "path")
    , line: case int o "line" of
        Just n | n > 0 -> Just n
        _ -> Nothing
    , change: nonEmpty (str o "change")
    , ext: nonEmpty (str o "ext")
    , ask: nonEmpty (str o "ask")
    , options: strs o "options"
    , outcome: nonEmpty (str o "outcome")
    , expiresAt: case num o "expiresAt" of
        Just n | n > 0.0 -> Just n
        _ -> Nothing
    , qDefault: nonEmpty (str o "default")
    , recommended: nonEmpty (str o "recommended")
    , noRecommendation: nonEmpty (str o "noRecommendation")
    , unseen: boolOr false o "unseen" && boolOr false o "done"
    , doneBy: nonEmpty (str o "doneBy")
    , catchUp: nonEmpty (str o "catchUp")
    , recorded: field o "recorded" >>= decodeRecorded
    , priority: case str o "priority" of
        Just "high" -> "high"
        Just "low" -> "low"
        _ -> "normal"
    , prioMine: str o "prioBy" == Just "user" || str o "prioBy" == Just "josh" -- "josh": rows stored before the rename
    , work: field o "work" >>= decodeWork
    , story: nonEmpty (str o "story")
    , group: nonEmpty (str o "group")
    , started: str o "stage" == Just "started" && not (boolOr false o "done")
    , ended: if boolOr false o "done" then Nothing else field o "ended" >>= decodeEnded
    , tag: Just v.tag
    , actions: Just v.actions
    , tab: Just v.tab
    , blockedServed: bool o "blocked"
    , later: if boolOr false o "done" then Nothing else field o "later" >>= obj <#> \x -> let for = strOr "you" x "for" in { for, tag: laterTagOf for }
    , status: if v.status.text == "" then Nothing else Just v.status
    , followUpOf: field o "followUpOf" >>= obj >>= \x -> { todo: _, title: strOr "" x "title", answer: strOr "" x "answer", mine: str x "for" == Just "you" } <$> int x "todo"
    , followUp: field o "followUp" >>= obj >>= \x -> { todo: _, title: strOr "" x "title", answer: strOr "" x "answer", done: boolOr false x "done", mine: str x "for" == Just "you" } <$> int x "todo"
    , repeat: if boolOr false o "done" then Nothing else field o "repeat" >>= obj >>= \x -> { text: _, next: num x "next", due: num x "due", paused: boolOr false x "paused", runs: intOr 0 x "runs" } <$> nonEmpty (str x "text")
    , runOf: field o "runOf" >>= obj >>= \x -> { todo: _, n: intOr 0 x "n", text: strOr "" x "text" } <$> int x "todo"
    }
  where
  nonEmpty = case _ of
    Just "" -> Nothing
    v -> v

decodeWork :: Json -> Maybe Work
decodeWork j = do
  o <- obj j
  agent <- str o "agent"
  pure { agent, label: strOr agent o "label", st: nonEmpty (str o "st"), stuck: field o "stuck" >>= obj >>= \k -> { what: _, since: _ } <$> str k "what" <*> num k "since" }
  where
  nonEmpty = case _ of
    Just "" -> Nothing
    v -> v

-- | The row's worker chip (item 1): "In progress · <label>" while started ("· waiting for merge", "· needs your answer"),
-- | and why it is open again when its worker did not finish ("Worker failed · <label>"). `problem` draws it orange.
-- | A worker with no sign of life for 20 minutes (to-do #405): "Quiet for <how long> · last: <the last thing it did> · <label>" (grey, never "Stuck": the Work check tells Claude).
workChip :: Number -> Todo -> Maybe { text :: String, problem :: Boolean, agent :: String }
workChip now t = case t.work of
  Just w | not t.done ->
    let
      tail = case w.st of
        Just "merge" -> " · waiting for merge"
        Just "decision" -> " · needs your answer"
        _ -> ""
    in
      if t.started then case w.st, w.stuck of
        Just "stuck", Just k -> Just { text: "Quiet for " <> span (now - k.since) <> " · last: " <> k.what <> " · " <> w.label, problem: false, agent: w.agent }
        _, _ -> Just { text: "In progress · " <> w.label <> tail, problem: w.st == Just "decision", agent: w.agent }
      else Just { text: "Worker " <> fromMaybe "stopped" w.st <> " · " <> w.label, problem: true, agent: w.agent }
  _ -> Nothing

decodeRecorded :: Json -> Maybe Recorded
decodeRecorded j = do
  o <- obj j
  text <- str o "text"
  if text == "" then Nothing else pure { text, state: strOr "" o "state", url: str o "url" >>= \u -> if isWeb u then Just u else Nothing }

decodeEnded :: Json -> Maybe Ended
decodeEnded j = do
  o <- obj j
  change <- str o "change"
  pure { change, label: strOr change o "label", state: strOr "ended" o "state" }

-- | The "MR ended: still needed?" chip (issue #52): orange, its tap ticks the row done. Its words and its tooltip.
endedFlag :: Todo -> Maybe { text :: String, tip :: String }
endedFlag t = case t.ended of
  Just e | not t.done -> Just { text: "MR ended (" <> e.label <> " " <> e.state <> "): still needed? · Done", tip: "Change " <> e.change <> " " <> e.state <> " and nothing closes this row by itself. Tap to mark it done; leave it if it is still needed." }
  _ -> Nothing

-- | One closes-on condition (#2012; bridge/todos.mjs closeText) in words: what ticks the row by itself. A kind a newer
-- | bridge adds shows its label.
decodeClose :: Json -> Maybe String
decodeClose j = do
  o <- obj j
  case str o "change" of
    Just c -> pure
      ( "change " <> c <> case str o "when" of
          Just "closed" -> " closed unmerged"
          Just "ended" -> " ends"
          _ -> " merged"
      )
    Nothing -> case str o "agent" of
      Just a -> pure ("agent \"" <> strOr a o "label" <> "\" done")
      Nothing -> str o "label"

decodeTodosPage :: Json -> Maybe TodosPage
decodeTodosPage j = do
  o <- obj j
  pure { last: intOr 0 o "last", unchanged: boolOr false o "unchanged", todos: many decodeTodo (sortTodosJson (arr o "todos")), changes: int o "changes", counts: field o "counts" >>= obj >>= counts, products: mapMaybe (\p -> obj p >>= \q -> str q "name" <#> \name -> { name, repos: strs q "repos" }) (arr o "products") }
  where
  counts c = do
    forYou <- int c "forYou"
    pure { forYou, forClaude: intOr 0 c "forClaude", open: intOr 0 c "open", catchUp: intOr 0 c "catchUp", idle: intOr 0 c "idle", reviews: intOr 0 c "reviews", reviewsBy: maybe FO.empty byChange (field c "reviewsBy" >>= obj) }
  byChange o = FO.fromFoldable (mapMaybe (\(Tuple k v) -> Tuple k <$> (fromNumber =<< toNumber v)) (FO.toUnfoldable o :: Array (Tuple String Json)))

-- | The hand actions a row accepts: the bridge's list; an older bridge's row: the board's old rule; a source the board
-- | does not know: none.
handActions :: Todo -> Array String
handActions t = case t.actions of
  Just a -> a
  Nothing
    | t.source == "unknown" || isExternal t || isCardQuestion t -> []
    | t.done -> [ "undo", "delete" ]
    | otherwise -> [ "done", "delete" ] <> (if t.kind == "for-you" then [] else [ "foryou" ])

-- | A tick box (tick or un-tick) is drawn only when the bridge takes that tap.
canTick :: Todo -> Boolean
canTick t = elem (if t.done then "undo" else "done") (handActions t)

-- | An issue or plan row: done when its source says so, never by hand (the bridge refuses a tick).
isExternal :: Todo -> Boolean
isExternal t = t.source == "issue" || t.source == "plan" || t.source == "ci" || t.source == "review"

-- | A question card's row: answered only through its card (the chat's), so it has no tick box.
isCardQuestion :: Todo -> Boolean
isCardQuestion t = t.source == "question" && t.ask /= Nothing

-- | The priority chip's next level, one click at a time: normal → high → low → normal.
nextPriority :: String -> String
nextPriority = case _ of
  "normal" -> "high"
  "high" -> "low"
  _ -> "normal"

isBlocked :: Todo -> Boolean
isBlocked t = case t.blockedServed of
  Just b -> b
  Nothing -> not t.done && t.waits /= []

-- | A commit as shown: its first 7 characters.
shortSha :: String -> String
shortSha = take 7
