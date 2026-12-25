-- | Story #177 (docs/plans/2026-12-16-plan-live.md): the Plan lane shows each story's live work, groups stories as Up
-- | next, In progress and Done, draws a graph of what blocks what, and the Jira lane uses the same list, groups and
-- | page. Each `it` names the criterion it checks. The stories fixture is GET /v1/stories as a throwaway bridge served
-- | the seed (agent w1, on acme/app#14, has its repo, branch, worktree and change).
module Test.PlanLiveSpec where

import Prelude

import Bridge.Types.Jira (decodeJiraPage)
import Bridge.Types.Story (Story)
import Component.GraphPanel as GraphPanel
import Component.JiraHelpers (applyPage, issues, jiraGroups, noJira)
import Component.JiraPanel as JiraPanel
import Component.Lanes (Lane(..), decode, defaultLayout, encode, graphLanes, graphOn, setGraph)
import Component.PlanGraph (storyGraph, storyNode)
import Component.PlanHelpers (applyStories, branchUrl, groups, inProgress, liveWork, noPlan, noPlanFilter, planCount)
import Component.PlanPanel as PlanPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, find, length)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.PlanSpec (has, load, now)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

changes :: Array { id :: String, ref :: String, title :: String, url :: Maybe String }
changes = [ { id: "shop-api!41", ref: "!41", title: "Rate limiter", url: Just "https://git.example/shop-api/-/merge_requests/41" } ]

draw :: { stories :: Array Story, open :: Maybe String, graph :: Boolean, doneOpen :: Boolean } -> Array String
draw x =
  htmlFacts
    ( PlanPanel.render
        { ask: PlanPanel.noAsk
        , order: PlanPanel.noOrder
        , plan: applyStories now (pageOf x.stories) noPlan
        , open: x.open
        , back: Nothing
        , filter: noPlanFilter
        , doneOpen: x.doneOpen
        , watcher: Nothing
        , now
        , changes
        , graph: if x.graph then Just (gprops x.stories) else Nothing
        , scope: Nothing
        }
    )
  where
  pageOf ss = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories: ss, errors: [], next: Nothing, more: false, error: Nothing, work: Nothing }

gprops :: Array Story -> GraphPanel.Props
gprops ss =
  let
    sg = storyGraph noPlanFilter ss
  in
    { readyList: Nothing, epics: [], chips: [], epicPick: Nothing, graph: Just sg.graph, missing: false, room: 400.0, flash: Nothing, ids: "ai.plan.graph", badge: \id -> M.lookup id sg.badges, ordered: true, lone: "No blockers", none: "No open stories to draw.", wide: Nothing, dim: sg.dim, group: false, mr: false, dashed: [], bar: const Nothing, note: Nothing, jira: [], zoom: Nothing, key: Nothing, ranks: Nothing, showDone: Nothing, lead: Nothing }

spec :: Spec Unit
spec = describe "Plan live (story #177)" do
  it "to-do #960: Wide is offered only where the sheet is wider than the lane (never on a phone, where both are the window)" do
    map (\x -> GraphPanel.wideHelps x.window x.room) [ { window: 390.0, room: 342.0 }, { window: 1194.0, room: 240.0 }, { window: 834.0, room: 786.0 } ] `shouldEqual` [ false, true, false ]
  it "AC1 (#177): a story in progress shows its agent, branch, worktree (copyable) and pull request, each a link where one exists" do
    pg <- load
    case find (\s -> s.ref == "acme/app#14") pg.stories of
      Nothing -> fail "acme/app#14 is not in the fixture"
      Just s -> do
        let ws = liveWork changes s
        length ws `shouldEqual` 1
        (map _.agent.id ws) `shouldEqual` [ "w1" ]
        (map _.branch ws) `shouldEqual` [ Just { name: "rate-limit", repo: Just "shop-api", url: Just "https://git.example/shop-api/-/tree/rate-limit" } ]
        (map _.worktree ws) `shouldEqual` [ Just "/Users/me/work/wt/shop-api-rate-limit" ]
        (map _.pr ws) `shouldEqual` [ Just { text: "!41 Rate limiter", url: Just "https://git.example/shop-api/-/merge_requests/41", change: Just "shop-api!41" } ]
        -- the change not in the board's list: the story's open pull request, and the branch is not linked (never guessed)
        let bare = liveWork [] s
        (map _.pr bare) `shouldEqual` [ Just { text: "Pull request #88", url: Just "https://github.com/acme/app/pull/88", change: Nothing } ]
        (map _.branch bare) `shouldEqual` [ Just { name: "rate-limit", repo: Just "shop-api", url: Nothing } ]
        -- a story pull request on the agent's branch gives the branch its GitHub page
        let onBranch = liveWork [] (s { prs = [ { number: 88, url: "https://github.com/acme/app/pull/88", state: "open", branch: "rate-limit", part: false } ] })
        (map (\w -> w.branch >>= _.url) onBranch) `shouldEqual` [ Just "https://github.com/acme/app/tree/rate-limit" ]
        branchUrl "https://github.com/o/r/pull/3" "x" `shouldEqual` Just "https://github.com/o/r/tree/x"
        branchUrl "javascript:alert(1)/pull/3" "x" `shouldEqual` Nothing
        branchUrl "https://example.com/somewhere" "x" `shouldEqual` Nothing
        -- on screen: the row's work strip, and the page's Who is on it
        let f = draw { stories: pg.stories, open: Nothing, graph: false, doneOpen: false }
        has "testid=ai.plan.work.acme/app#14" f `shouldEqual` true
        has "testid=ai.plan.work.acme/app#14.agent.w1" f `shouldEqual` true
        has "href=#row-agent-w1" f `shouldEqual` true
        has "testid=ai.plan.work.acme/app#14.branch.w1" f `shouldEqual` true
        has "href=https://git.example/shop-api/-/tree/rate-limit" f `shouldEqual` true
        has "text=/Users/me/work/wt/shop-api-rate-limit" f `shouldEqual` true
        has "testid=ai.plan.work.acme/app#14.copy.w1" f `shouldEqual` true
        has "text=Copy" f `shouldEqual` true
        has "text=Copied" f `shouldEqual` true -- the word after a copy, not only a colour
        has "href=https://git.example/shop-api/-/merge_requests/41" f `shouldEqual` true
        let page = draw { stories: pg.stories, open: Just "acme/app#14", graph: false, doneOpen: false }
        has "testid=ai.plan.page.work" page `shouldEqual` true
        has "testid=ai.plan.page.work.copy.w1" page `shouldEqual` true
        has "text=Worktree" page `shouldEqual` true
        has "text=Agent's pull request" page `shouldEqual` true
        has "text=Pull requests linked to the story" page `shouldEqual` true

  it "AC2 (#177): Plan groups stories as Up next, In progress and Done, in rank order" do
    pg <- load
    let g = groups noPlanFilter pg.stories
    map _.ref g.upNext `shouldEqual` [ "acme/app#12", "acme/app#16", "acme/tools#7", "acme/tools#9", "acme/app#21", "acme/app#23" ]
    map _.ref g.inProgress `shouldEqual` [ "acme/app#14" ]
    map _.ref g.done `shouldEqual` [ "acme/app#9", "acme/app#5", "acme/tools#3" ]
    planCount g `shouldEqual` "6 not started · 1 in progress · 3 done"
    -- a to-do alone is not in progress; a paused agent or an open pull request is
    let s16 = find (\s -> s.ref == "acme/app#16") pg.stories
    (inProgress <$> s16) `shouldEqual` Just false
    let paused = s16 <#> \s -> s { on = [ { kind: "agent", id: "w9", label: "x", state: "paused", repo: Nothing, branch: Nothing, worktree: Nothing, change: Nothing } ] }
    (inProgress <$> paused) `shouldEqual` Just true
    -- in progress keeps rank order, the not-ranked after
    let moved = map (\s -> if s.ref == "acme/app#12" || s.ref == "acme/app#21" then s { prs = [ { number: 1, url: "https://github.com/x/y/pull/1", state: "open", branch: "b", part: false } ] } else s) pg.stories
    map _.ref (groups noPlanFilter moved).inProgress `shouldEqual` [ "acme/app#12", "acme/app#14", "acme/app#21" ]
    let f = draw { stories: pg.stories, open: Nothing, graph: false, doneOpen: false }
    has "testid=ai.plan.group.upNext" f `shouldEqual` true
    has "testid=ai.plan.group.inProgress" f `shouldEqual` true
    has "testid=ai.plan.group.done" f `shouldEqual` true
    has "text=Up next 6" f `shouldEqual` true
    has "text=In progress 1" f `shouldEqual` true
    has "text=▸ Done 3" f `shouldEqual` true

  it "AC3 (#177): a Graph toggle draws stories as boxes with arrows from blocker to blocked; tapping a box opens the story" do
    pg <- load
    let sg = storyGraph noPlanFilter pg.stories
    map _.id sg.graph.nodes `shouldEqual` [ "acme/app#14", "acme/app#12", "acme/app#16", "acme/tools#7", "acme/tools#9", "acme/app#21", "acme/app#23", "acme/tools#40" ] -- story #399: the one being worked on first, then the work order
    map (\e -> e.from <> " → " <> e.to) sg.graph.edges `shouldEqual` [ "acme/app#12 → acme/app#16", "acme/tools#40 → acme/app#16" ]
    sg.dim `shouldEqual` [ "acme/tools#40" ] -- an issue that is not a story on the list: kept for its arrow, dimmed
    (find (\n -> n.id == "acme/tools#40") sg.graph.nodes <#> _.type) `shouldEqual` Just "issue"
    -- a blocker the filter hides stays, one hop, dimmed
    let tools = storyGraph noPlanFilter { repos = Just [ "acme/app" ] } pg.stories
    elem "acme/app#12" (map _.id tools.graph.nodes) `shouldEqual` true
    -- the box's target opens the story; an outside issue has none
    case find (\s -> s.ref == "acme/app#14") pg.stories of
      Just s -> GraphPanel.targetOf (storyNode s) `shouldEqual` Just "story:acme/app#14"
      Nothing -> fail "acme/app#14 missing"
    (find (\n -> n.id == "acme/tools#40") sg.graph.nodes >>= GraphPanel.targetOf) `shouldEqual` Nothing
    -- the switch: Plan has a graph mode, and it survives a reload
    elem LPlan graphLanes `shouldEqual` true
    graphOn LPlan (decode (Just (encode (setGraph LPlan true defaultLayout)))) `shouldEqual` true
    -- drawn: the boxes, the legend, the chips stay
    let f = draw { stories: pg.stories, open: Nothing, graph: true, doneOpen: false }
    has "testid=ai.plan.graph.node.acme/app#12" f `shouldEqual` true
    has "testid=ai.plan.graph.node.acme/app#16" f `shouldEqual` true
    has "testid=ai.plan.graph.legend" f `shouldEqual` true
    has "testid=ai.plan.filters" f `shouldEqual` true
    has "testid=ai.plan.group.upNext" f `shouldEqual` false
    has "role=button" f `shouldEqual` true
    -- a story open shows its page over the graph
    has "testid=ai.plan.story" (draw { stories: pg.stories, open: Just "acme/app#16", graph: true, doneOpen: false }) `shouldEqual` true

  it "AC4 (#177): the Jira tab uses the same list, groups and page for Jira issues, with a sample when Jira is not connected" do
    text <- liftEffect (readTextFile UTF8 "test/fixtures/jira.json")
    case hush (jsonParser text) >>= decodeJiraPage of
      Nothing -> fail "jira.json did not decode"
      Just pg -> do
        let st = applyPage now pg noJira
        let is = issues st.lists
        let g = jiraGroups is
        length is `shouldEqual` length (issues st.lists) -- one item per key
        map (\i -> i.row.cat) g.inProgress `shouldEqual` map (const "indeterminate") g.inProgress
        map (\i -> i.row.cat) g.done `shouldEqual` map (const "done") g.done
        let jdraw open doneOpen j = htmlFacts (JiraPanel.render { jira: j, pick: Nothing, filter: "", now, open, doneOpen, graph: Nothing })
        let f = jdraw Nothing false st
        has "testid=ai.jira.group.upNext" f `shouldEqual` true
        has "testid=ai.jira.group.inProgress" f `shouldEqual` true
        has "testid=ai.jira.sample" f `shouldEqual` false
        has "testid=ai.jira.3.error" f `shouldEqual` true -- a list that failed to update says so
        case g.inProgress of
          [] -> fail "no issue in progress in the fixture"
          _ -> pure unit
        let key = fromMaybe "" (map (\i -> i.row.key) (find (const true) g.inProgress))
        has ("testid=ai.jira.row." <> key) f `shouldEqual` true
        let page = jdraw (Just key) false st
        has "testid=ai.jira.issue" page `shouldEqual` true
        has "testid=ai.jira.back" page `shouldEqual` true
        has "text=Assignee" page `shouldEqual` true
        has "text=In lists" page `shouldEqual` true
        has "testid=ai.jira.open" page `shouldEqual` true
        -- not connected: the sample, said to be one, with the same groups and a page that links nowhere
        let off = noJira { loaded = true }
        let s = jdraw Nothing false off
        has "testid=ai.jira.sample" s `shouldEqual` true
        has "testid=ai.jira.settings" s `shouldEqual` true
        has "testid=ai.jira.row.DEMO-12" s `shouldEqual` true
        has "text=Up next 3" s `shouldEqual` true
        has "text=In progress 2" s `shouldEqual` true
        has "text=▸ Done 2" s `shouldEqual` true
        let sp = jdraw (Just "DEMO-12") false off
        has "testid=ai.jira.issue.sample" sp `shouldEqual` true
        has "testid=ai.jira.open" sp `shouldEqual` false
  it "story #248: a project with no stories says the Project menu hides them, never \"No stories yet\"" do
    let
      f sc = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: applyStories now { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories: [], errors: [], next: Nothing, more: false, error: Nothing, work: Nothing } noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes, graph: Nothing, scope: sc })
    has "text=No stories in docs" (f (Just "in docs")) `shouldEqual` true
    has "text=Pick All projects on the lane bar to see every story." (f (Just "in docs")) `shouldEqual` true
    has "text=No stories yet" (f Nothing) `shouldEqual` true
