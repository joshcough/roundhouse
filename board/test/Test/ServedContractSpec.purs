-- | The served-rows contract (docs/plans/2026-12-12-convention-audit.md B1, B2, E2; to-do #126): tests/contract/served.json
-- | is made by the bridge's own code (tools/served-contract.mjs). The board decodes each `served` page and must draw the
-- | `expect` the bridge decided: a to-do's tag and the taps it offers, the tab counts, an agent's kind and the Finished
-- | count, a card's head and buttons. A value from a newer bridge it does not know draws as unknown with no tap.
module Test.ServedContractSpec where

import Prelude

import Bridge.Types.Agent (decodeAgentsPage)
import Bridge.Types.Change (decodeChangesPage)
import Bridge.Types.Status (decodeHold)
import Bridge.Types.Notice (decodeNotices)
import Bridge.Types.Phone (decodeUsage, usageWarning)
import Component.Notices (allNotices)
import Bridge.Types.Thread (quoteOf)
import Bridge.Types.Todo (decodeTodosPage, handActions, isBlocked)
import Bridge.Types.Watcher (decodeWatchers)
import Component.WatchersHelpers (watcherBit)
import Bridge.Api (ApiError(..), answerOf)
import Component.AgentsHelpers (clockFirst, icon, line, stepMark, ticketOf)
import Data.Either (Either(..))
import Data.String (Pattern(..), contains, trim)
import Data.String.Common (joinWith)
import Utils.Time (ago, secondsAgo, span)
import Component.ChatHelpers (agentWords, canSend, quoteWho)
import Component.ChatPanel (holdAllow, holdDeny, holdHead)
import Component.ConnHelpers (chatWarningOf, connState)
import Component.TodosHelpers (Tab(..), chipsOf, statusChip, tabOf, tagOf)
import Foreign.Object as FO
import Data.Argonaut.Core (Json, fromArray, fromObject, jsonNull, stringify, toArray, toBoolean, toString)
import Data.Array (drop, elem, filter, find, foldl, init, last, length, mapMaybe, replicate, reverse, sortBy, take)
import Data.Foldable (for_)
import Data.Traversable (traverse)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Effect.Aff (Aff)
import Effect (Effect)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (arr, bool, field, int, ints, num, obj, parse, str, strs)

foreign import zoneSwap :: String -> Effect String
foreign import blankAgentWords :: Json -> Json

load :: Aff Json
load = do
  t <- liftEffect (readTextFile UTF8 "../tests/contract/served.json")
  case parse t of
    Just j -> pure j
    Nothing -> fail "served.json is not JSON" *> pure jsonNull

-- | A page with its `todos` list rearranged (the board must not rely on the served order).
mapTodos :: (Array Json -> Array Json) -> Json -> Json
mapTodos f j = maybe j (\o -> fromObject (FO.insert "todos" (fromArray (f (arr o "todos"))) o)) (obj j)

-- | The value at a path of object keys (null when any is missing).
at :: Json -> Array String -> Json
at = foldl (\j k -> fromMaybe jsonNull (obj j >>= \o -> field o k))

list :: Json -> Array String -> Array Json
list j ks = fromMaybe [] (obj (at j (dropLast ks)) <#> \o -> arr o (lastKey ks))
  where
  dropLast xs = fromMaybe [] (init xs)
  lastKey xs = fromMaybe "" (last xs)

type TodoWant = { id :: Int, tag :: String, actions :: Array String }

todoWant :: Json -> Maybe TodoWant
todoWant j = obj j >>= \o -> { id: _, tag: _, actions: strs o "actions" } <$> int o "id" <*> str o "tag"

spec :: Spec Unit
spec = describe "the served-rows contract (tests/contract/served.json, from the bridge's own code)" do
  it "to-dos: the tag, the taps and the tab counts are the bridge's" do
    j <- load
    case decodeTodosPage (at j [ "todos", "served" ]) of
      Nothing -> fail "the todos page did not decode"
      Just p -> do
        p.todos.skipped `shouldEqual` 0
        map (\t -> { id: t.id, tag: tagOf t, actions: handActions t }) p.todos.items `shouldEqual` mapMaybe todoWant (list j [ "todos", "expect", "rows" ])
        let c = at j [ "todos", "expect", "counts" ]
        let n k = obj c >>= \o -> int o k
        (p.counts <#> \x -> [ x.forYou, x.forClaude, x.open, x.catchUp ]) `shouldEqual` (sequence' [ n "forYou", n "forClaude", n "open", n "catchUp" ])
  it "to-dos: a row's pictures are the served ones, in order (to-do #212)" do
    j <- load
    case decodeTodosPage (at j [ "todos", "served" ]) of
      Nothing -> fail "the todos page did not decode"
      Just p -> do
        let want = mapMaybe (\x -> obj x >>= \o -> int o "id" <#> \id -> { id, images: strs o "images" }) (list j [ "todos", "expect", "rows" ])
        map (\t -> { id: t.id, images: map _.id t.images }) p.todos.items `shouldEqual` want
        (find (\x -> x.images /= []) want <#> _.id) `shouldEqual` Just 10
  it "to-dos: Claude's recommended option is the served one, and one of the row's options (to-do #242)" do
    j <- load
    case decodeTodosPage (at j [ "todos", "served" ]) of
      Nothing -> fail "the todos page did not decode"
      Just p -> do
        let want = mapMaybe (\x -> obj x >>= \o -> int o "id" <#> \id -> { id, recommended: str o "recommended", noRecommendation: str o "noRecommendation" }) (list j [ "todos", "expect", "rows" ])
        map (\t -> { id: t.id, recommended: t.recommended, noRecommendation: t.noRecommendation }) p.todos.items `shouldEqual` want
        (find (\x -> isJust x.noRecommendation) want <#> _.id) `shouldEqual` Just 23
        (find (\x -> isJust x.recommended) want <#> _.id) `shouldEqual` Just 10
        map _.id (filter (\t -> maybe false (\r -> not (elem r t.options)) t.recommended) p.todos.items) `shouldEqual` []
  it "to-dos: the detail's parts are the served ones (to-do #283); an old run-on row comes cut into them" do
    j <- load
    case decodeTodosPage (at j [ "todos", "served" ]) of
      Nothing -> fail "the todos page did not decode"
      Just p -> do
        let
          partsOf o = field o "parts" >>= obj <#> \x -> { why: str x "why", steps: mapMaybe toString (fromMaybe [] (field x "steps" >>= toArray)), doneWhen: str x "doneWhen" }
          want = mapMaybe (\x -> obj x >>= \o -> int o "id" <#> \id -> { id, parts: partsOf o }) (list j [ "todos", "expect", "rows" ])
          got = map (\t -> { id: t.id, parts: if isJust t.why || t.steps /= [] || isJust t.doneWhen then Just { why: t.why, steps: t.steps, doneWhen: t.doneWhen } else Nothing }) p.todos.items
        got `shouldEqual` want
        map _.id (filter (\x -> isJust x.parts) want) `shouldEqual` [ 25, 26, 27 ]
  it "to-dos: each step's state and whether his tap ticks them are the served ones (to-do #295)" do
    j <- load
    case decodeTodosPage (at j [ "todos", "served" ]) of
      Nothing -> fail "the todos page did not decode"
      Just p -> do
        let
          stOf x = obj x <#> \o -> { done: fromMaybe false (field o "done" >>= toBoolean), tell: fromMaybe false (field o "tell" >>= toBoolean), input: str o "input", value: str o "value" }
          want = mapMaybe (\x -> obj x >>= \o -> int o "id" >>= \id -> field o "stepState" >>= toArray <#> \a -> { id, ticks: fromMaybe false (field o "stepTicks" >>= toBoolean), st: mapMaybe stOf a }) (list j [ "todos", "expect", "rows" ])
          got = map (\t -> { id: t.id, ticks: t.stepTicks, st: map (\s -> { done: s.done, tell: s.tell, input: s.input, value: s.value }) t.stepState }) (filter (\t -> t.stepState /= []) p.todos.items)
        got `shouldEqual` want
        map _.id (filter _.ticks want) `shouldEqual` [ 25, 26, 27 ]
        map (\w -> map _.done w.st) (filter (\w -> w.id == 27) want) `shouldEqual` [ [ true, true, true, false ] ]
  -- Thin bridge M2: the board makes the tag and the taps itself (views/todos.mjs), so a served tag or action list is not
  -- read: a source it does not know is Unknown, whatever a newer bridge names it, with no tap but Move to Later (parking
  -- moves no outcome, story #253: the bridge's own rule) (the app still draws the served tag: expectTodos).
  it "to-dos from a newer bridge: an unknown source is Unknown with only Move to Later, a served tag or tap list notwithstanding" do
    j <- load
    case decodeTodosPage (at j [ "unknown", "todos" ]) of
      Nothing -> fail "the unknown todos did not decode"
      Just p -> sortBy (comparing _.id) (map (\t -> { id: t.id, tag: tagOf t, actions: handActions t }) p.todos.items) `shouldEqual` map (\w -> w { tag = "Unknown", actions = [ "later" ] }) (mapMaybe todoWant (list j [ "unknown", "expectTodos" ]))
  it "to-dos: the board puts the rows in order itself (thin bridge M2), whatever order they come in" do
    j <- load
    let want = mapMaybe (\x -> obj x >>= \o -> int o "id") (list j [ "todos", "expect", "rows" ])
    for_ [ reverse, \xs -> drop 7 xs <> take 7 xs ] \shuffle ->
      case decodeTodosPage (mapTodos shuffle (at j [ "todos", "served" ])) of
        Nothing -> fail "the todos page did not decode"
        Just p -> map _.id p.todos.items `shouldEqual` want
  it "agents: the kind and the Finished count are the bridge's; an unknown kind draws the unknown glyph" do
    j <- load
    case decodeAgentsPage (at j [ "agents", "served" ]) of
      Nothing -> fail "the agents page did not decode"
      Just p -> do
        p.agents.skipped `shouldEqual` 0
        map (\a -> { id: a.id, kind: a.show.kind, group: a.show.group, system: a.system }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, kind: _, group: _, system: fromMaybe false (bool o "system") } <$> str o "id" <*> str o "kind" <*> str o "group") (list j [ "agents", "expect", "rows" ])
        let c = at j [ "agents", "expect", "counts" ]
        (p.counts <#> _.finished) `shouldEqual` (obj c >>= \o -> int o "finished")
        (p.counts <#> _.finishedAll) `shouldEqual` (obj c >>= \o -> int o "finishedAll")
        -- the Work tab's headline and pills are the bridge's too (counts.now)
        let n = obj c >>= \o -> field o "now" >>= obj
        (p.counts >>= _.now <#> \x -> [ x.agents, x.queued, x.needsYou, x.jobsOwn, x.jobsUnder, x.services, x.servicesDown ]) `shouldEqual` (n >>= \o -> traverse (int o) [ "agents", "queued", "needsYou", "jobsOwn", "jobsUnder", "services", "servicesDown" ])
        (p.counts >>= _.now <#> _.needsYou) `shouldEqual` Just (length (filter (\a -> a.show.group == "look" && not a.system) p.agents.items))
    case decodeAgentsPage (at j [ "unknown", "agents" ]) of
      Nothing -> fail "the unknown agents did not decode"
      Just p -> map (\a -> icon a.show.kind) p.agents.items `shouldEqual` [ "?" ]
  it "cards: the head and the buttons are the bridge's (its worker said as agent, to-do #2017)" do
    j <- load
    let holds = mapMaybe decodeHold (list j [ "asks", "served" ])
    map (\h -> { id: h.id, head: holdHead h, allow: holdAllow h, deny: holdDeny h, retry: h.retry }) holds `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, head: _, allow: _, deny: _, retry: fromMaybe false (bool o "retry") } <$> str o "id" <*> (agentWords <$> str o "head") <*> str o "allow" <*> str o "deny") (list j [ "asks", "expect" ])
  it "to-dos: the tab, blocked and the status chip are the bridge's; a tab it does not know is Later" do
    j <- load
    case decodeTodosPage (at j [ "todos", "served" ]) of
      Nothing -> fail "the todos page did not decode"
      Just p -> do
        let got = map (\t -> { id: t.id, tab: tabKey (tabOf t), blocked: isBlocked t, status: statusChip (tabOf t == CatchUp) t }) p.todos.items
        got `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, tab: _, blocked: fromMaybe false (bool o "blocked"), status: field o "status" >>= obj >>= \st -> { text: _, tone: _ } <$> str st "text" <*> str st "tone" } <$> int o "id" <*> str o "tab") (list j [ "todos", "expect", "rows" ])
    case decodeTodosPage (at j [ "unknown", "todoTabs" ]) of
      Nothing -> fail "the unknown tabs did not decode"
      Just p -> sortBy (comparing _.id) (map (\t -> { id: t.id, tab: tabKey (tabOf t) }) p.todos.items) `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, tab: _ } <$> int o "id" <*> str o "tab") (list j [ "unknown", "expectTodoTabs" ])
  it "agents: the board words each row itself from its say (thin bridge M1): the sentence, tone, step flag, bar and taps equal the bridge's, with the served words blanked" do
    j <- load
    let want = mapMaybe (\x -> obj x >>= \o -> { id: _, tone: _, line: _, step: _, actions: strs o "actions", bar: field o "bar" >>= obj >>= \b -> { done: _, total: _, open: fromMaybe false (bool b "open") } <$> num b "done" <*> num b "total" } <$> str o "id" <*> str o "tone" <*> str o "line" <*> (bool o "step")) (list j [ "agents", "expect", "rows" ])
    length want `shouldEqual` length (list j [ "agents", "expect", "rows" ])
    for_ [ at j [ "agents", "served" ], blankAgentWords (at j [ "agents", "served" ]) ] \page -> case decodeAgentsPage page of
      Nothing -> fail "the agents page did not decode"
      Just p -> map (\a -> { id: a.id, tone: a.show.tone, line: a.show.line, step: a.show.step, actions: a.actions, bar: a.show.bar }) p.agents.items `shouldEqual` want
  it "agents: a worker's steps and the bar (an open one when all are ticked) are the bridge's (to-dos #301, #324)" do
    j <- load
    case decodeAgentsPage (at j [ "agents", "served" ]) of
      Nothing -> fail "the agents page did not decode"
      Just p -> do
        let want = list j [ "agents", "expect", "rows" ]
        map (\a -> { id: a.id, steps: a.steps }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, steps: mapMaybe (\s -> obj s >>= \st -> { text: _, done: fromMaybe false (bool st "done"), missed: fromMaybe false (bool st "missed") } <$> str st "text") (arr o "steps") } <$> str o "id") want
        map (\a -> { id: a.id, bar: a.show.bar }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, bar: field o "bar" >>= obj >>= \b -> { done: _, total: _, open: fromMaybe false (bool b "open") } <$> num b "done" <*> num b "total" } <$> str o "id") want
  it "agents: a done row's never-ticked steps are marked not reported, never an empty circle (msgs #761-#762)" do
    j <- load
    case decodeAgentsPage (at j [ "agents", "served" ]) of
      Nothing -> fail "the agents page did not decode"
      Just p -> do
        let marks id = map (\st -> (stepMark st).label) (maybe [] _.steps (find (\a -> a.id == id) p.agents.items))
        marks "steps-missed" `shouldEqual` [ "done", "not reported", "not reported" ]
        marks "steps" `shouldEqual` [ "done", "waiting", "waiting" ]
  it "agents: a row's to-dos, story and parent are the bridge's; the ticket card each lands in (story #282)" do
    j <- load
    case decodeAgentsPage (at j [ "agents", "served" ]) of
      Nothing -> fail "the agents page did not decode"
      Just p -> do
        map (\a -> { id: a.id, todos: a.todos, story: a.story, parent: a.parent }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, todos: ints o "todos", story: str o "story", parent: str o "parent" } <$> str o "id") (list j [ "agents", "expect", "rows" ])
        let key id = find (\a -> a.id == id) p.agents.items >>= ticketOf p.agents.items [] <#> _.key
        map key [ "ticket-worker", "ticket-helper", "ticket-story", "working" ] `shouldEqual` [ Just "todo:41", Just "todo:41", Just "story:o/r#282", Nothing ]
  it "agents: finishedAt and quietSince are the bridge's; a row with no state is unknown, never running" do
    j <- load
    case decodeAgentsPage (at j [ "agents", "served" ]) of
      Nothing -> fail "the agents page did not decode"
      Just p -> map (\a -> { id: a.id, finishedAt: a.finishedAt, quietSince: a.quietSince }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, finishedAt: num o "finishedAt", quietSince: num o "quietSince" } <$> str o "id") (list j [ "agents", "expect", "rows" ])
    case decodeAgentsPage (at j [ "unknown", "agentsNoState" ]) of
      Nothing -> fail "the stateless agent did not decode"
      Just p -> map (\a -> { id: a.id, state: a.state, kind: a.show.kind, group: a.show.group }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, state: _, kind: _, group: _ } <$> str o "id" <*> str o "state" <*> str o "kind" <*> str o "group") (list j [ "unknown", "expectAgentsNoState" ])
  it "the AI state (thin bridge M5): the board's own label, tip and chat warning from the served state are the bridge's served aiText (deaf included); a state it does not know is unknown, never offline" do
    j <- load
    let
      ai = fromMaybe [] (arr' (at j [ "ai" ]))
      draw st = let c = connState { failures: 0, lastOk: 1.0, now: 2.0, aiState: st, problem: Nothing, keyStale: false, native: false, down: false, kept: false } in { label: c.label, tip: c.tip, warning: chatWarningOf (st <#> \s' -> { aiState: s' }) }
      want x = { label: fromMaybe "?" (obj x >>= \o -> str o "label"), tip: fromMaybe "?" (obj x >>= \o -> str o "tip") <> " · checked 0 s ago", warning: obj x >>= \o -> str o "warning" }
    map (\x -> draw (obj (at x [ "served" ]) >>= \o -> str o "aiState")) ai `shouldEqual` map (\x -> want (at x [ "served", "aiText" ])) ai
    map (\x -> draw (obj (at x [ "served" ]) >>= \o -> str o "aiState")) ai `shouldEqual` map (\x -> want (at x [ "expect" ])) ai
    draw (obj (at j [ "unknown", "ai" ]) >>= \o -> str o "aiState") `shouldEqual` want (at j [ "unknown", "ai", "expect" ])
  it "notices (to-do #309): the bridge's words, level and button, errors first; a newer bridge's level is info and its action no button" do
    j <- load
    let
      cases = fromMaybe [] (arr' (at j [ "notices" ]))
      drawn sv = map (\n -> { id: n.id, level: n.level, text: n.text, action: _.kind <$> n.action }) (allNotices { served: maybe [] decodeNotices (obj sv), keyStale: false, newBuild: false, native: false, appBehind: false, phoneError: Nothing, bridgeError: Nothing })
      want x = mapMaybe (\e -> obj e >>= \o -> { id: _, level: _, text: _, action: str o "action" } <$> str o "id" <*> str o "level" <*> str o "text") (fromMaybe [] (arr' x))
    map (\x -> drawn (at x [ "served" ])) cases `shouldEqual` map (\x -> want (at x [ "expect" ])) cases
    drawn (at j [ "unknown", "notices", "served" ]) `shouldEqual` want (at j [ "unknown", "notices", "expect" ])
  it "the relay budget's notice says what the meter in Settings says under it" do
    j <- load
    let
      cases = fromMaybe [] (arr' (at j [ "notices" ]))
      budget x = find (\e -> (obj e >>= \o -> str o "id") == Just "relay-budget") (fromMaybe [] (arr' (at x [ "expect" ]))) >>= obj >>= \o -> str o "text"
      meter x = decodeUsage (at x [ "input", "usage" ]) >>= usageWarning
    map meter cases `shouldEqual` map budget cases
  it "a quote's strip names the bridge's who; a kind it does not know is Unknown" do
    j <- load
    map (\x -> quoteWho <$> quoteOf (FO.singleton "replyTo" x)) (list j [ "replies", "served" ]) `shouldEqual` map toString (list j [ "replies", "expect" ])
    (quoteWho <$> quoteOf (FO.singleton "replyTo" (at j [ "unknown", "reply", "served" ]))) `shouldEqual` (obj (at j [ "unknown", "reply" ]) >>= \o -> str o "expect")
  it "watchers (to-do #480): the tone is the bridge's state (late and failing too) and the error as served; a state it does not know is unknown" do
    j <- load
    let want k = mapMaybe (\x -> obj x >>= \o -> { id: _, tone: _, error: str o "error" } <$> str o "id" <*> str o "tone") (list j k)
    map (\w -> { id: w.id, tone: (watcherBit 1800000000000.0 w).tone, error: w.error }) (decodeWatchers (at j [ "watchers", "served" ])) `shouldEqual` want [ "watchers", "expect" ]
    map (\w -> { id: w.id, tone: (watcherBit 1800000000000.0 w).tone, error: Nothing }) (decodeWatchers (at j [ "unknown", "watchers" ])) `shouldEqual` want [ "unknown", "expectWatchers" ]
  it "changes: role and state as served; none sent is unknown (nobody's), never mine or open" do
    j <- load
    let rows k = mapMaybe (\x -> obj x >>= \o -> { id: _, role: _, state: _ } <$> str o "id" <*> str o "role" <*> str o "state") (list j k)
    case decodeChangesPage (at j [ "changes", "served" ]) of
      Nothing -> fail "the changes page did not decode"
      Just p -> map (\c -> { id: c.id, role: c.role, state: c.state }) p.changes.items `shouldEqual` rows [ "changes", "expect" ]
    case decodeChangesPage (at j [ "unknown", "changes" ]) of
      Nothing -> fail "the unknown changes did not decode"
      Just p -> map (\c -> { id: c.id, role: c.role, state: c.state }) p.changes.items `shouldEqual` rows [ "unknown", "expectChanges" ]
  it "changes: Fix it is the bridge's fix text; a row it serves none on has no button" do
    j <- load
    case decodeChangesPage (at j [ "changes", "served" ]) of
      Nothing -> fail "the changes page did not decode"
      Just p -> map (\c -> { id: c.id, fix: c.fix }) p.changes.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, fix: str o "fix" } <$> str o "id") (list j [ "changes", "expect" ])
  it "changes: auto-fix's switch list, repo key and chip state are the bridge's (story #327)" do
    j <- load
    case decodeChangesPage (at j [ "autofix", "served" ]) of
      Nothing -> fail "the auto-fix page did not decode"
      Just p -> do
        map _.repos p.autofix `shouldEqual` (mapMaybe toString <$> toArray (at j [ "autofix", "expect", "top", "repos" ]))
        map (\c -> { id: c.id, autofixRepo: c.autofixRepo, chip: map _.state c.autofix }) p.changes.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, autofixRepo: str o "autofixRepo", chip: str o "chip" } <$> str o "id") (list j [ "autofix", "expect", "rows" ])
  it "to-dos: the waits and unblocks chips are the bridge's words, tone and jump; a kind it does not know has no jump; a time chip, made in the device's zone (#2167), is the bridge's in the same zone" do
    j <- load
    old <- liftEffect (zoneSwap "UTC") -- the zone the contract's bridge served in
    let
      got = decodeTodosPage (at j [ "todos", "served" ]) <#> \p -> map (\t -> { id: t.id, chips: map (\c -> { label: c.label, problem: c.problem, target: c.target, role: c.role }) (chipsOf 1800000000000.0 t) }) p.todos.items
    _ <- liftEffect (zoneSwap old)
    let
      jumps kind = kind == "todo" || kind == "agent" || kind == "change" -- a start time (kind "time", to-do #211) has no row to jump to
      wantChips o = map (\x -> fromMaybe { label: "?", problem: false, target: Nothing, role: "?" } (obj x >>= \c -> (\text kind id role tone -> { label: text, problem: tone == "warn", target: if jumps kind then Just (kind <> ":" <> id) else Nothing, role: if role == "unblocks" then "unblocks" else if role == "repeats" then "repeats" else if role == "from" then "" else "waits on" }) <$> str c "text" <*> str c "kind" <*> str c "id" <*> str c "role" <*> str c "tone")) (arr o "chips")
    case got of
      Nothing -> fail "the todos page did not decode"
      Just rows -> rows `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, chips: wantChips o } <$> int o "id") (list j [ "todos", "expect", "rows" ])
    case decodeTodosPage (at j [ "unknown", "chips" ]) of
      Nothing -> fail "the unknown chips did not decode"
      Just p -> map (\t -> map (\c -> { text: c.label, tone: if c.problem then "warn" else "plain", jump: c.target /= Nothing }) (chipsOf 1800000000000.0 t)) p.todos.items `shouldEqual` [ mapMaybe (\x -> obj x >>= \o -> { text: _, tone: _, jump: _ } <$> str o "text" <*> str o "tone" <*> bool o "jump") (list j [ "unknown", "expectChips" ]) ]
  it "times: span, ago and the checked line's seconds follow the bridge's one spec" do
    j <- load
    let cases = mapMaybe (\x -> obj x >>= \o -> { ms: _, span: _, ago: _, secondsAgo: _ } <$> num o "ms" <*> str o "span" <*> str o "ago" <*> str o "secondsAgo") (fromMaybe [] (arr' (at j [ "times" ])))
    (cases /= []) `shouldEqual` true
    map (\c -> { ms: c.ms, span: span c.ms, ago: ago c.ms, secondsAgo: secondsAgo c.ms }) cases `shouldEqual` cases
  it "his words come served already stripped: the board draws them as they come (trimmed), never strips a tag itself" do
    j <- load
    let cases = mapMaybe (\x -> obj x >>= \o -> str o "served") (fromMaybe [] (arr' (at j [ "shown" ])))
    (cases /= []) `shouldEqual` true
    map trim cases `shouldEqual` cases
  it "errors: every one carries a code; an already-open confirmation is told by its code, never by its words" do
    j <- load
    let bodies = mapMaybe (\x -> obj x >>= \o -> { status: _, body: _ } <$> int o "status" <*> field o "body") (list j [ "errors", "served" ])
    map (\b -> obj b.body >>= \o -> field o "error" >>= obj >>= \e -> str e "code") bodies `shouldEqual` map (\b -> obj (at j [ "errors", "codes" ]) >>= \o -> str o (show b.status)) bodies
    let ao = at j [ "errors", "alreadyOpen" ]
    case obj ao >>= \o -> field o "body" of
      Just b -> errOf (answerOf 409 (stringify b)) `shouldEqual` Just (AlreadyOpen "a Mac confirmation is already open: answer it first")
      Nothing -> fail "no alreadyOpen"
    errOf (answerOf 409 (stringify (fromMaybe jsonNull (map _.body (find (\b -> b.status == 409) bodies))))) `shouldEqual` Just (Failed 409 "words for a person")
  it "a message's length is UTF-16 units, as the bridge counts: Send is refused exactly where the bridge would refuse" do
    j <- load
    let cases = mapMaybe (\x -> obj x >>= \o -> { piece: _, count: _, ok: _ } <$> str o "piece" <*> int o "count" <*> bool o "ok") (list j [ "limits", "cases" ])
    (cases /= []) `shouldEqual` true
    map (\c -> canSend { draft: power c.piece c.count, sending: false }) cases `shouldEqual` map _.ok cases
  it "agents: a row with no show is unknown state; every served line fills all its tokens ({ship} too); the quiet rewrite still matches the bridge's words" do
    j <- load
    case decodeAgentsPage (at j [ "unknown", "agentsNoShow" ]) of
      Nothing -> fail "the no-show agents did not decode"
      Just p -> map (\a -> { id: a.id, kind: a.show.kind, group: a.show.group, line: a.show.line }) p.agents.items `shouldEqual` mapMaybe (\x -> obj x >>= \o -> { id: _, kind: _, group: _, line: _ } <$> str o "id" <*> str o "kind" <*> str o "group" <*> str o "line") (list j [ "unknown", "expectAgentsNoShow" ])
    case decodeAgentsPage (at j [ "agents", "served" ]) of
      Nothing -> fail "the agents page did not decode"
      Just p -> do
        filter (\a -> contains (Pattern "{") (line 0.0 1.8e12 a)) p.agents.items `shouldEqual` []
        map (\a -> clockFirst a.show.line /= a.show.line) (filter (\a -> a.show.kind == "quiet") p.agents.items) `shouldEqual` [ true ]
  where
  arr' x = toArray x
  tabKey = case _ of
    ForYou -> "forYou"
    ForClaude -> "forClaude"
    Open -> "open"
    CatchUp -> "catchUp"
    Done -> "done"
  errOf = case _ of
    Left e -> Just e
    Right _ -> Nothing
  power p n = joinWith "" (replicate n p)
  sequence' xs = foldl (\acc x -> (\as a -> as <> [ a ]) <$> acc <*> x) (Just []) xs
