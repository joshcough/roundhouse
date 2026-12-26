-- | GET /v1/agents rows (bridge/agents.mjs agentsView). Where a row is drawn (group, icon kind, rank) is the bridge's
-- | `show`; its words (tone, sentence, step flag, bar), taps and request line are made here from its `say` by the shared
-- | views/agents.mjs (thin bridge M1, Agent.js). A row without a `show` (an older bridge) gets `fallbackShow`.
module Bridge.Types.Agent where

import Prelude

import Bridge.Types.Image (Image, images)
import Data.Argonaut.Core (Json)
import Data.Array (elem, filter, mapMaybe, take, takeEnd)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (Many, arr, bool, boolOr, field, int, intOr, ints, many, num, obj, str, strOr, strs)

-- | The served row with its words made by views/agents.mjs (unchanged when it has no `say`: an older bridge).
foreign import agentViewJson :: Json -> Json

type AgentShow = { group :: String, kind :: String, tone :: String, line :: String, step :: Boolean, rank :: Int, bar :: Maybe { done :: Number, total :: Number, open :: Boolean } }

type Agent =
  { id :: String
  , label :: String
  , model :: String
  , state :: String
  , startedAt :: Number
  , endedAt :: Maybe Number
  , finishedAt :: Maybe Number
  , lastAt :: Maybe Number
  , stateAt :: Maybe Number
  , status :: Maybe String
  -- | When a hand-set `status` was said (the board shows its age; an automatic step's age is the line's "last step").
  , stepAt :: Maybe Number
  , rev :: Int
  , show :: AgentShow
  , brief :: String
  , messages :: Array AgentMessage
  , report :: Maybe String
  -- | Its report's result block (tools/report-result.mjs), "" for a part it left out: what changed, what shows it works,
  -- | what is left, its question. To-do #3267: the row says it, no message in Chat does.
  , result :: Maybe { summary :: String, proof :: String, notDone :: String, question :: String }
  , images :: Array Image
  -- | Where its work is (#2001): repo folder, branch, worktree path, its change (a Changes row id: the title, ref and url
  -- | are joined from GET /v1/changes), the commits it pushed, the message that started it, and `aka` (the Claude agent
  -- | id a hand-made row took; a to-do may wait on either id).
  , repo :: Maybe String
  , branch :: Maybe String
  , worktree :: Maybe String
  , change :: Maybe String
  , commits :: Array String
  , fromMsg :: Maybe Int
  , aka :: Maybe String
  -- | The Work panel (docs/plans/2026-12-11-session-bg-tasks.md): what kind of worker the row is ("agent", "job": a
  -- | background command or Monitor, "workflow"), a job's last output lines (data, shown as text) and its exit code.
  , worker :: String
  , tail :: Array String
  -- | story #306: a Claude agent the bridge can read on GET /v1/agents/<id>/output (Show output, only when tapped)
  , output :: Boolean
  , exit :: Maybe Int
  -- | A job that runs the Roundhouse's own plumbing (the changes poll, the watcher, the bridge CLI): the Work lane
  -- | hides it unless "Show system jobs" is on. "service" (worker): a job meant to run until stopped.
  , system :: Boolean
  -- | A page's own live updates (the bridge's `listener`), not work anybody started: never drawn, whatever is shown.
  , listener :: Boolean
  -- | Why the bridge ended it when the row did not finish by itself ("process gone", "session closed", "output says
  -- | killed", "closed by the user": docs/plans/2026-12-11-work-reconcile.md); the line in `show` already carries it.
  , ended :: Maybe String
  -- | Who started a job (the Work lane's "Started by"): `parent`, the agent that ran it, else `by` ("main": the main
  -- | session, "session": another session; never a session id). `cmd`: its command, first line, secrets masked
  -- | (tools/job-label.mjs), shown only in the opened row.
  , parent :: Maybe String
  , by :: Maybe String
  , cmd :: Maybe String
  -- | When the row stalled (to-do #176: the bridge's `stall.since`): fills the line's {stall} token ("since 14:05").
  , stallSince :: Maybe Number
  , tickAt :: Maybe Number -- the newest step tick (to-do #313): the {tick} token
  , timerEnd :: Maybe Number -- when a timer job (a bare `sleep N`) ends (to-do #994): the {timer} token
  -- | When the work reached his device (`ship.at`): fills the line's {ship} token.
  , shipAt :: Maybe Number
  -- | The last sign of life of a row the bridge calls quiet (agents.mjs `quietSince`; to-do #179): the card's "quiet since".
  -- | Nothing: not quiet (the board has no quiet rule of its own).
  , quietSince :: Maybe Number
  -- | A job (or an agent whose jobs all do) that waits on a lock (to-do #832; agents.mjs `lock`): what the lock is
  -- | called ("test slot"), who holds it (a label) and since when this row waits. Nothing: not waiting on a lock.
  , lock :: Maybe { name :: String, by :: String, since :: Number }
  -- | A worker's ordered steps (to-do #301: its brief's numbered list, ticked by --agent-step), in order; [] for none.
  -- | missed: the row is done and this step was never ticked (msgs #761-#762): shown "not reported".
  , steps :: Array { text :: String, done :: Boolean, missed :: Boolean }
  -- | Issue #434: the coordinator sent this finished worker back to work (bridge/agents.mjs agentsSendBack): when, and the
  -- | first line of its message. pastRuns: the steps of its runs before, oldest first. Nothing / [] for none.
  , sentBack :: Maybe { at :: Number, why :: String }
  , pastRuns :: Array { endedAt :: Number, steps :: Array { text :: String, done :: Boolean } }
  -- | Issue #435: the newest commit in an agent's worktree (bridge/agents.mjs worktreeCommit): when, its short sha and
  -- | subject. Nothing for a job or a row with no worktree.
  , commit :: Maybe { at :: Number, sha :: String, subject :: String }
  -- | Story #170: the Work check found this row stuck (dead, past its deadline): its reason. Issue #435: such a job keeps
  -- | its card Stuck even while its agent is active.
  , check :: Maybe { why :: String, since :: Number }
  -- | A job that waits on something outside (to-do #405; bridge/agents.mjs waitKeyOf): the same `key` is the same wait
  -- | (a GitHub run, a PR's checks, another job), `on` names it ("GitHub run 4924… (o/r)"). The Work lane folds rows with
  -- | one key into one row ("3 waits on …").
  , wait :: Maybe { key :: String, on :: String }
  -- | The taps the bridge takes on this row now (agents.mjs agentActions: "seen", "pause", "resume", "stop"); a client
  -- | offers these and no others. [] from an older bridge.
  , actions :: Array String
  -- | An open or lapsed Pause/Resume/Stop request (story #151; agents.mjs agentRequest): the bridge's words for it.
  , request :: Maybe { action :: String, lapsed :: Boolean, line :: String }
  -- | When he last tapped ❓ on this row (story #170; agents.mjs `asked.at`): the row shows it was sent for 15 minutes.
  , asked :: Maybe Number
  -- | Story #282 (the Work column's ticket cards): the to-dos its brief named (served `todos`, agent rows only) and the
  -- | story it is on (`story`, "owner/repo#12": its brief's "Story:" line or set by hand). [] / Nothing: none of its own.
  , todos :: Array Int
  , story :: Maybe String
  }

-- | One line of the thread between the main session and the agent (from "main" or "agent").
type AgentMessage = { fromMain :: Boolean, text :: String, at :: Maybe Number }

-- | counts (bridge/agents.mjs agentsCounts): the Finished tab's number without system jobs (`finished`) and with them
-- | (`finishedAll`), as the bridge counted them. Nothing from an older bridge.
-- | `finishedToday` (top-level agents that finished since the bridge's midnight) and `now` are newer: Nothing from a
-- | bridge without them.
type AgentCounts = { finished :: Int, finishedAll :: Int, finishedToday :: Maybe Int, now :: Maybe NowCounts }

-- | The Work tab's headline and pills as the bridge counted them (agentsCounts `now`), so the board, the app and the
-- | queue print the same numbers: live top-level workers, workers not started, rows of any kind under Needs a look, jobs
-- | no listed agent started, jobs drawn under their agent, services, services that are down.
type NowCounts = { agents :: Int, queued :: Int, needsYou :: Int, jobsOwn :: Int, jobsUnder :: Int, services :: Int, servicesDown :: Int }

type AgentsPage = { last :: Int, agents :: Many Agent, finished :: Maybe Int, more :: Boolean, counts :: Maybe AgentCounts }

-- | A row the bridge sent no `show` for: placed by its state, but its sentence is "Unknown state", never one of the
-- | board's own (to-do #195; the bridge always sends one). web/agents.js aiAgentFallbackShow and the app's fallbackShow
-- | are the twins (tests/fixtures/parity/agents.json "old bridge" rows).
fallbackShow :: String -> Maybe Number -> AgentShow
fallbackShow s _ = case s of
  "running" -> mk "working" "working" "green"
  "waiting" -> mk "working" "waiting" "green"
  "queued" -> mk "idle" "queued" "grey"
  "paused" -> mk "idle" "paused" "grey"
  "done" -> mk "finished" "done" "grey"
  "failed" -> mk "finished" "failed" "red"
  "stopped" -> mk "finished" "stopped" "grey"
  _ -> mk "idle" "unknown" "grey"
  where
  mk group kind tone = { group, kind, tone, line: "Unknown state", step: true, rank: 0, bar: Nothing }

decodeShow :: Json -> Maybe AgentShow
decodeShow j = do
  o <- obj j
  group <- str o "group"
  line <- str o "line"
  if elem group [ "look", "working", "idle", "finished" ] then pure unit else Nothing
  let tone = strOr "grey" o "tone"
  let r = intOr 0 o "rank"
  pure
    { group
    , kind: strOr "" o "kind"
    , tone: if elem tone [ "green", "orange", "red", "grey" ] then tone else "grey"
    , line
    , step: boolOr true o "step"
    , rank: if r >= 0 && r <= 9 then r else 0
    , bar: do
        b <- field o "bar" >>= obj
        done <- num b "done"
        total <- num b "total"
        -- open: every step ticked, no report yet (to-do #324): drawn grey, never a full green bar
        if total > 0.0 && done >= 0.0 then pure { done: min done total, total, open: fromMaybe false (bool b "open") } else Nothing
    }

decodeAgent :: Json -> Maybe Agent
decodeAgent j = do
  o <- obj (agentViewJson j)
  id <- str o "id"
  let state = strOr "unknown" o "state" -- a broken row with no state is unknown, never healthy work (convention audit B1)
  let lastAt = num o "lastAt"
  pure
    { id
    , label: strOr id o "label"
    , model: strOr "" o "model"
    , state
    , startedAt: fromMaybe 0.0 (num o "startedAt")
    , endedAt: num o "endedAt"
    , finishedAt: num o "finishedAt"
    , lastAt
    , stateAt: num o "stateAt"
    , status: str o "status"
    , stepAt: num o "stepAt"
    , rev: intOr 0 o "rev"
    , show: fromMaybe (fallbackShow state lastAt) (field o "show" >>= decodeShow)
    , brief: strOr "" o "brief"
    , messages: mapMaybe decodeMessage (arr o "messages")
    , report: case str o "report" of
        Just "" -> Nothing
        r -> r
    , result: field o "result" >>= obj >>= \r ->
        let
          x = { summary: strOr "" r "summary", proof: strOr "" r "proof", notDone: strOr "" r "not_done", question: strOr "" r "question" }
        in
          if x.summary <> x.proof <> x.notDone <> x.question == "" then Nothing else Just x
    , images: images o "images"
    , repo: str o "repo"
    , branch: str o "branch"
    , worktree: str o "worktree"
    , change: str o "change"
    , commits: strs o "commits"
    , fromMsg: int o "fromMsg"
    , aka: str o "aka"
    , worker: case str o "worker" of
        Just w | elem w [ "agent", "job", "service", "workflow" ] -> w
        _ -> "agent"
    , tail: take 5 (strs o "tail")
    , output: fromMaybe false (bool o "output")
    , exit: int o "exit"
    , system: fromMaybe false (bool o "system")
    , listener: boolOr false o "listener"
    , ended: str o "ended"
    , parent: str o "parent"
    , by: case str o "by" of
        Just b | elem b [ "main", "session" ] -> Just b
        _ -> Nothing
    , cmd: case str o "cmd" of
        Just "" -> Nothing
        c -> c
    , stallSince: field o "stall" >>= obj >>= \st -> num st "since"
    , tickAt: num o "tickAt"
    , timerEnd: num o "timerEnd"
    , shipAt: field o "ship" >>= obj >>= \sh -> num sh "at"
    , quietSince: num o "quietSince"
    , lock: do
        l <- field o "lock" >>= obj
        name <- str l "name"
        by <- str l "by"
        since <- num l "since"
        pure { name, by, since }
    , steps: take 20 (mapMaybe (\x -> obj x >>= \st -> { text: _, done: fromMaybe false (bool st "done"), missed: fromMaybe false (bool st "missed") } <$> str st "text") (arr o "steps"))
    , sentBack: field o "sentBack" >>= obj >>= \sb -> { at: _, why: strOr "" sb "why" } <$> num sb "at"
    , pastRuns: takeEnd 5 (mapMaybe (\x -> obj x >>= \r -> pure { endedAt: fromMaybe 0.0 (num r "endedAt"), steps: take 20 (mapMaybe (\y -> obj y >>= \st -> { text: _, done: fromMaybe false (bool st "done") } <$> str st "text") (arr r "steps")) }) (arr o "pastRuns"))
    , check: field o "check" >>= obj >>= \k -> { why: _, since: fromMaybe 0.0 (num k "since") } <$> str k "why"
    , commit: field o "commit" >>= obj >>= \c -> { at: _, sha: strOr "" c "sha", subject: strOr "" c "subject" } <$> num c "at"
    , wait: field o "wait" >>= obj >>= \w -> { key: _, on: _ } <$> str w "key" <*> pure (strOr "another job" w "on")
    , actions: strs o "actions"
    , request: field o "request" >>= obj >>= \r -> { action: _, lapsed: fromMaybe false (bool r "lapsed"), line: _ } <$> str r "action" <*> str r "line"
    , asked: field o "asked" >>= obj >>= \x -> num x "at"
    , todos: take 10 (filter (_ > 0) (ints o "todos"))
    , story: str o "story"
    }

decodeMessage :: Json -> Maybe AgentMessage
decodeMessage j = do
  o <- obj j
  text <- str o "text"
  pure { fromMain: str o "from" == Just "main", text, at: num o "at" }

decodeAgentsPage :: Json -> Maybe AgentsPage
decodeAgentsPage j = do
  o <- obj j
  pure { last: intOr 0 o "last", agents: many decodeAgent (arr o "agents"), finished: int o "finished", more: fromMaybe false (bool o "more"), counts: field o "counts" >>= obj >>= \c -> { finished: _, finishedAll: _, finishedToday: int c "finishedToday", now: field c "now" >>= obj >>= nowCounts } <$> int c "finished" <*> int c "finishedAll" }
  where
  nowCounts n = { agents: _, queued: _, needsYou: _, jobsOwn: _, jobsUnder: _, services: _, servicesDown: _ } <$> int n "agents" <*> int n "queued" <*> int n "needsYou" <*> int n "jobsOwn" <*> int n "jobsUnder" <*> int n "services" <*> int n "servicesDown"

finishTime :: Agent -> Number
finishTime a = fromMaybe (fromMaybe a.startedAt a.endedAt) a.finishedAt

isFinished :: Agent -> Boolean
isFinished a = a.show.group == "finished"
