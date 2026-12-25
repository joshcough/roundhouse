-- | Story #149 (docs/plans/2026-12-16-stories.md section 9): the board's Plan lane. Each `it` names the criterion it
-- | checks. The fixture is GET /v1/stories as a throwaway bridge served the seed's made-up stories
-- | (board/tools/seed.mjs seedStories, captured by board/tools/fixtures.mjs).
module Test.PlanSpec where

import Prelude

import Bridge.Types.Story (StoriesPage, decodeStoriesPage)
import Bridge.Types.Watcher (Watcher)
import Component.BoardHelpers (Pane(..), lanePane, paneLane, paneSlug, parsePane)
import Component.JiraHelpers (availableLanes, noJira)
import Component.Lanes (Lane(..), allLanes, decode, defaultLayout, encode, hide, lanes, onScreen, showLane)
import Component.PlanHelpers (storyRepoCheck, applyStories, blockedLine, groups, noPlan, noPlanFilter, planCount, planDue, planPath, progressText, stateWord, storyTags, whoLine)
import Component.PlanPanel as PlanPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, filter, find, length)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust)
import Data.String (Pattern(..), contains)
import Data.Tuple (Tuple(..))
import Bridge.Types.Watcher (decodeWatchersPage)
import Component.WatchersSettings (entries, rowLine, rowState, watchersBody)
import Utils.Json (parse)
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Halogen.HTML as HH

load :: Aff StoriesPage
load = do
  text <- liftEffect (readTextFile UTF8 "test/fixtures/stories.json")
  case hush (jsonParser text) >>= decodeStoriesPage of
    Just p -> pure p
    Nothing -> fail "stories.json did not decode" *> pure (fromMaybe' (hush (jsonParser """{"configured": true}""") >>= decodeStoriesPage))
  where
  fromMaybe' = case _ of
    Just x -> x
    Nothing -> { configured: false, unchanged: false, last: "", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories: [], errors: [], next: Nothing, more: false, error: Nothing, work: Nothing }

now :: Number
now = 1800000000000.0

watcher :: Boolean -> String -> Maybe String -> Maybe Watcher
watcher on state error = Just { id: "stories", label: "Stories", group: "source", groupLabel: "Source control", at: Nothing, nextAt: now, state, error, byBridge: true, on, everySec: 300.0, note: Nothing, open: 0, fails: 0, wait: Nothing }

draw :: { page :: Maybe StoriesPage, open :: Maybe String, w :: Maybe Watcher, doneOpen :: Boolean } -> Array String
draw x = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: plan, open: x.open, back: Nothing, filter: noPlanFilter, doneOpen: x.doneOpen, watcher: x.w, now, changes: [], graph: Nothing, scope: Nothing })
  where
  plan = case x.page of
    Just pg -> applyStories now pg noPlan
    Nothing -> noPlan { loaded = true }

has :: String -> Array String -> Boolean
has t f = elem t f

hasText :: String -> Array String -> Boolean
hasText t f = isJust (find (\x -> contains (Pattern t) x) f)

spec :: Spec Unit
spec = describe "the Plan lane (story #149)" do
  it "decodes GET /v1/stories as a real bridge serves it: ranks, states, who is on it" do
    pg <- load
    pg.configured `shouldEqual` true
    length pg.stories `shouldEqual` 10
    map _.state pg.stories `shouldEqual` [ "ready", "doing", "blocked", "ready", "ready", "ready", "not-trusted", "done", "done", "dropped" ]
    map _.rank pg.stories `shouldEqual` [ Just 1, Just 2, Just 3, Just 4, Just 5, Nothing, Nothing, Nothing, Nothing, Nothing ]
    pg.next `shouldEqual` Just "acme/app#12"
    map _.error pg.repos `shouldEqual` [ Nothing, Nothing, Just "gh: Could not resolve to a Repository with the name 'acme/site'" ]
    (find (\s -> s.ref == "acme/app#14") pg.stories <#> map _.kind <<< _.on) `shouldEqual` Just [ "agent" ]
    (find (\s -> s.ref == "acme/app#16") pg.stories <#> map _.id <<< _.on) `shouldEqual` Just [ "5" ]

  it "AC1: open stories in rank order with rank, title, repo, state and criteria progress as \"2 of 5\"" do
    pg <- load
    let g = groups noPlanFilter pg.stories
    let open = g.upNext <> g.inProgress
    map progressText open `shouldEqual` [ "2 of 5", "0 of 2", "0 of 3", "No criteria", "0 of 2", "", "1 of 3" ] -- a dropped criterion does not count
    map (_.word <<< stateWord) open `shouldEqual` [ "Ready", "Blocked, someone is on it", "Ready", "Ready", "Ready", "Not trusted", "Doing" ]
    let f = draw { page: Just pg, open: Nothing, w: watcher true "ok" Nothing, doneOpen: false }
    has "testid=ai.plan.row.acme/app#12" f `shouldEqual` true
    has "testid=ai.plan.rank.acme/app#12" f `shouldEqual` true
    has "text=Sign in with a passkey" f `shouldEqual` true
    has "text=app#12" f `shouldEqual` true
    has "text=2 of 5" f `shouldEqual` true
    has "text=Ready" f `shouldEqual` true
    has "text=Up next 6" f `shouldEqual` true

  it "AC2: a blocked story names its blocker by title; a story someone is on names the agent, to-do or pull request" do
    pg <- load
    let byRef r = find (\s -> s.ref == r) pg.stories
    (byRef "acme/app#16" >>= blockedLine) `shouldEqual` Just "Blocked by: Sign in with a passkey and 1 more"
    (byRef "acme/app#14" >>= whoLine) `shouldEqual` Just "Agent: Piano store build"
    (byRef "acme/app#16" >>= whoLine) `shouldEqual` Just "To-do #5: Ship the rate limiter once it merges"
    (byRef "acme/app#12" >>= whoLine) `shouldEqual` Nothing
    let pr = byRef "acme/app#12" <#> \s -> s { prs = [ { number: 7, url: "https://github.com/acme/app/pull/7", state: "open", branch: "x", part: false } ] }
    (pr >>= whoLine) `shouldEqual` Just "Pull request #7"
    let f = draw { page: Just pg, open: Nothing, w: watcher true "ok" Nothing, doneOpen: false }
    has "text=Blocked by: Sign in with a passkey and 1 more" f `shouldEqual` true
    has "text=Piano store build" f `shouldEqual` true -- story #177: the work strip names the agent

  it "AC3: a story's page: why, the criteria with ids, Blocked by and Blocks that jump, who is on it, Open on GitHub" do
    pg <- load
    let f = draw { page: Just pg, open: Just "acme/app#16", w: watcher true "ok" Nothing, doneOpen: false }
    has "testid=ai.plan.story" f `shouldEqual` true
    has "testid=ai.plan.back" f `shouldEqual` true
    has "text=Why" f `shouldEqual` true
    has "text=After an update the app opens on Home, and the user has to find the song again." f `shouldEqual` true
    has "text=Acceptance criteria" f `shouldEqual` true
    has "text=AC1" f `shouldEqual` true
    has "text=The app reopens on the screen it was closed on" f `shouldEqual` true
    has "text=Blocked by" f `shouldEqual` true
    has "testid=ai.plan.jump.acme/app#12" f `shouldEqual` true -- a story on the list: opens its page
    has "testid=ai.plan.out.acme/tools#40" f `shouldEqual` true -- not a story on the list: a link to the forge
    has "text=Blocks" f `shouldEqual` true
    has "testid=ai.plan.onRow.todo.5" f `shouldEqual` true
    has "testid=ai.plan.github" f `shouldEqual` true
    has "text=Ask in chat to change this story." f `shouldEqual` true
    let g = draw { page: Just pg, open: Just "acme/app#12", w: watcher true "ok" Nothing, doneOpen: false }
    has "testid=ai.plan.jump.acme/app#16" g `shouldEqual` true -- Blocks jumps too
    -- a story not trusted: title only
    let u = draw { page: Just pg, open: Just "acme/app#23", w: watcher true "ok" Nothing, doneOpen: false }
    has "testid=ai.plan.untrusted" u `shouldEqual` true
    has "text=Why" u `shouldEqual` false
    -- a story that is not in the format says so; text that was cut says so
    has "testid=ai.plan.format" (draw { page: Just pg, open: Just "acme/tools#9", w: Nothing, doneOpen: false }) `shouldEqual` true
    has "testid=ai.plan.cut" (draw { page: Just pg, open: Just "acme/app#5", w: Nothing, doneOpen: false }) `shouldEqual` true

  it "AC4: Not ranked yet, Done folded, closed with open criteria called out" do
    pg <- load
    let g = groups noPlanFilter pg.stories
    map _.ref g.done `shouldEqual` [ "acme/app#9", "acme/app#5", "acme/tools#3" ]
    let f = draw { page: Just pg, open: Nothing, w: watcher true "ok" Nothing, doneOpen: false }
    has "text=Not ranked yet" f `shouldEqual` true
    has "testid=ai.plan.doneFold" f `shouldEqual` true
    has "testid=ai.plan.row.acme/app#5" f `shouldEqual` false -- folded
    let opened = draw { page: Just pg, open: Nothing, w: Nothing, doneOpen: true }
    has "testid=ai.plan.row.acme/app#5" opened `shouldEqual` true
    has "testid=ai.plan.closedOpen.acme/app#9" opened `shouldEqual` true
    has "testid=ai.plan.closedOpen" (draw { page: Just pg, open: Just "acme/app#9", w: Nothing, doneOpen: false }) `shouldEqual` true
    -- Ready only: the ready open stories alone
    map _.ref (groups noPlanFilter { ready = true } pg.stories).upNext `shouldEqual` [ "acme/app#12", "acme/tools#7", "acme/tools#9", "acme/app#21" ]
    (groups noPlanFilter { ready = true } pg.stories).done `shouldEqual` []
    (groups noPlanFilter { ready = true } pg.stories).inProgress `shouldEqual` []
    -- one repo
    map _.ref (groups noPlanFilter { repos = Just [ "acme/tools" ] } pg.stories).upNext `shouldEqual` [ "acme/tools#7", "acme/tools#9" ]

  it "AC5: a to-do or agent row with a story gets a tag that opens it" do
    pg <- load
    let t = storyTags (Just pg)
    (M.lookup "agent:w1" t <#> _.ref) `shouldEqual` Just "acme/app#14"
    (M.lookup "todo:5" t <#> _.ref) `shouldEqual` Just "acme/app#16"
    M.lookup "todo:1" t `shouldEqual` Nothing
    let f = htmlFacts (HH.div_ (PlanPanel.storyChip "ai.todos.story.5" (M.lookup "todo:5" t)))
    has "testid=ai.todos.story.5" f `shouldEqual` true
    has "text=Story" f `shouldEqual` true
    has "text= app#16" f `shouldEqual` true
    PlanPanel.storyChip "x" Nothing `shouldEqual'` 0

  it "AC6: no watcher on, the watcher's first list not in, no stories, a failed repo: the lane says what to do" do
    pg <- load
    let off = draw { page: Nothing, open: Nothing, w: watcher false "off" Nothing, doneOpen: false }
    has "testid=ai.plan.off" off `shouldEqual` true
    has "testid=ai.plan.settings" off `shouldEqual` true
    hasText "Settings › Watchers › Stories" off `shouldEqual` true
    let waiting = draw { page: Nothing, open: Nothing, w: watcher true "error" (Just "gh is not signed in"), doneOpen: false }
    has "testid=ai.plan.waiting" waiting `shouldEqual` true
    has "text=Its last check failed: gh is not signed in" waiting `shouldEqual` true
    let none = draw { page: Just pg { stories = [] }, open: Nothing, w: watcher true "ok" Nothing, doneOpen: false }
    has "testid=ai.plan.none" none `shouldEqual` true
    hasText "Ask Claude in chat to write the first story" none `shouldEqual` true
    let f = draw { page: Just pg, open: Nothing, w: watcher false "off" Nothing, doneOpen: false }
    has "testid=ai.plan.repoError.acme/site" f `shouldEqual` true
    has "text=acme/site was not found on GitHub. Check its name in Stories settings, or remove it there." f `shouldEqual` true
    has "testid=ai.plan.watcherOff" f `shouldEqual` true -- stories kept, and the watcher being off said
    has "testid=ai.plan.row.acme/app#12" f `shouldEqual` true
    has "testid=ai.plan.old" (htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: noPlan { loaded = true, missing = true }, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })) `shouldEqual` true
    has "testid=ai.plan.loading" (htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })) `shouldEqual` true

  it "asks with ?since once it has a list; every round while it has one, else every 30 s" do
    pg <- load
    let p = applyStories now pg noPlan
    planPath noPlan `shouldEqual` "../v1/stories"
    planPath p `shouldEqual` ("../v1/stories?since=" <> pg.last)
    planDue p now `shouldEqual` true
    planDue (noPlan { at = now }) (now + 10000.0) `shouldEqual` false
    planDue (noPlan { at = now }) (now + 30000.0) `shouldEqual` true
    -- unchanged keeps the list
    let same = applyStories now (pg { unchanged = true, stories = [] }) p
    (map (length <<< _.stories) same.page) `shouldEqual` Just 10

  it "the Plan is a lane of its own: a chip on every bridge, saved under its own key, Jira's place kept" do
    elem LPlan (availableLanes true noJira) `shouldEqual` true
    elem LPlan (availableLanes false noJira) `shouldEqual` false -- to-do #974: a GitLab bridge, where stories do not work
    elem LJira (availableLanes false noJira) `shouldEqual` true -- story #177: Jira too, with a sample until it is connected
    paneSlug Plan `shouldEqual` "plan"
    parsePane "plan" `shouldEqual` Just Plan
    paneLane Plan `shouldEqual` Just LPlan
    lanePane LPlan `shouldEqual` Plan
    -- never shown: the layout is saved exactly as before, and the four lanes are on screen
    onScreen defaultLayout 4 allLanes `shouldEqual` lanes
    encode (hide allLanes LPlan defaultLayout) `shouldEqual` encode defaultLayout
    -- shown: last in the order; with Jira too, both places round trip
    let l = showLane LPlan defaultLayout
    l.order `shouldEqual` (lanes <> [ LPlan ])
    let both = (showLane LJira l) { order = [ LChat, LPlan, LAgents, LTodos, LMrs, LJira ], widths = M.fromFoldable [ Tuple LPlan 420.0 ] }
    (decode (Just (encode both))).order `shouldEqual` both.order
    (decode (Just (encode both))).widths `shouldEqual` both.widths
    (decode (Just (encode both))).last `shouldEqual` Just LJira
    let hiddenPlan = both { hidden = [ LPlan ], last = Just LPlan }
    (decode (Just (encode hiddenPlan))).hidden `shouldEqual` [ LPlan ]
    (decode (Just (encode hiddenPlan))).last `shouldEqual` Just LPlan
    contains (Pattern "\"plan\":") (encode both) `shouldEqual` true
    filter (_ == LPlan) (decode (Just (encode defaultLayout))).order `shouldEqual` []

  it "Settings > Watchers lists Stories, and its page sets on, the repos and the order issue" do
    let
      page repos on = parse ("{\"editable\": true, \"watchers\": [{\"id\": \"stories\", \"label\": \"Stories\", \"nextAt\": 1, \"state\": \"" <> (if on then "ok" else "off") <> "\", \"by\": \"bridge\", \"on\": " <> (if on then "true" else "false") <> "}], \"settings\": {\"stories\": {\"on\": " <> (if on then "true" else "false") <> ", \"everySec\": 300, \"repos\": " <> repos <> ", \"order\": \"acme/tools\", \"doneDays\": 14}}}") >>= decodeWatchersPage
    case page "[]" false, page "[\"acme/app\", \"acme/tools\"]" true of
      Just empty0, Just set -> do
        map _.id (entries set) `shouldEqual` [ "stories" ]
        map (\e -> (rowState e).word) (entries set) `shouldEqual` [ "On" ]
        map (rowLine now) (entries empty0) `shouldEqual` [ "Reads your stories for the Plan lane" ]
        let f = htmlFacts (HH.div_ (watchersBody (Just set) Nothing (Just "stories") { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
        has "testid=board.watcher.stories" f `shouldEqual` true
        has "testid=board.watcherStoriesRepo.acme/app" f `shouldEqual` true
        has "testid=board.watcherStoriesRemove.acme/tools" f `shouldEqual` true
        has "testid=board.watcherStoriesInput" f `shouldEqual` true
        has "testid=board.watcherSet.stories.order" f `shouldEqual` true
        has "text= · order issue" f `shouldEqual` true
        let g = htmlFacts (HH.div_ (watchersBody (Just empty0) Nothing (Just "stories") { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
        has "testid=board.watcherStoriesNone" g `shouldEqual` true
        has "text=Add a repo under \"Repos\" below before you switch it on." g `shouldEqual` true
      _, _ -> fail "the watchers page did not decode"

  it "a repo typed in Stories settings is checked in words before it is sent" do
    storyRepoCheck "acme/app" [] `shouldEqual` Nothing
    storyRepoCheck "not a repo" [] `shouldEqual` Just "Write it as owner/repo, like acme/app."
    storyRepoCheck "acme/app/x" [] `shouldEqual` Just "Write it as owner/repo, like acme/app."
    storyRepoCheck "Acme/App" [ "acme/app" ] `shouldEqual` Just "Acme/App is already in the list."
    storyRepoCheck "" [] `shouldEqual` Just "Type a repo first, as owner/repo."

  it "a jump from one story to another: Back returns to the story it came from" do
    pg <- load
    let f = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: applyStories now pg noPlan, open: Just "acme/app#12", back: Just "acme/app#16", filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
    has "text=‹ Back" f `shouldEqual` true
    has "text=‹ Plan" (draw { page: Just pg, open: Just "acme/app#12", w: Nothing, doneOpen: false }) `shouldEqual` true
  where
  shouldEqual' xs n = length xs `shouldEqual` n
