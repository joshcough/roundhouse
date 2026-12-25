-- | Story #248: the board's one project picker. A row's project is found from what it links to (not only a to-do's own
-- | repo field, which only CI, issue and plan rows carry: why the old menu listed two repos), the menu lists every repo
-- | with work plus All and No project, and the choice round-trips through its pref.
module Test.ProjectsSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Change (Change, decodeChange)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Projects (Ctx, Project(..), scopeWords, agentProject, changeProject, ctxOf, entries, nameOf, inProject, parseProject, projectPref, storyProject, textProject, todoProject, todoShown)
import Data.Array (any, filter, mapMaybe)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Component.TodosHelpers (groupChoices)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

changes :: Array Change
changes = mapMaybe (\t -> parse t >>= decodeChange)
  [ """{"id": "acme/board#256", "ref": "#256", "title": "Decisions", "state": "open", "repo": "acme/board"}"""
  , """{"id": "Lark-Org/sky-lark#30", "ref": "#30", "title": "Captures", "state": "open"}"""
  ]

agents :: Array Agent
agents = mapMaybe (\t -> parse t >>= decodeAgent)
  [ """{"id": "a1", "label": "Fix the iPad import", "change": "Lark-Org/sky-lark#30"}"""
  , """{"id": "a2", "label": "Board: filter by project", "brief": "This is story acme/board#248; read it first."}"""
  , """{"id": "a3", "label": "Release check", "repo": "tide-pool"}"""
  , """{"id": "j1", "label": "Run the dev server", "kind": "job", "parent": "a2"}"""
  , """{"id": "a4", "label": "Tidy the Mac"}"""
  , """{"id": "a5", "label": "On a story"}"""
  ]

todos :: Array Todo
todos = mapMaybe (\t -> parse t >>= decodeTodo)
  [ """{"id": 1, "title": "CI red: acme/board#256 test", "kind": "for-claude", "source": "ci", "repo": "acme/board"}"""
  , """{"id": 2, "title": "Try the import on iPad", "kind": "for-you", "work": {"agent": "a1", "label": "Fix the iPad import"}}"""
  , """{"id": 3, "title": "Left from: release check", "kind": "for-you", "from": {"agent": "a3", "label": "Release check"}}"""
  , """{"id": 4, "title": "Measure tap delay (story sky-lark#22 AC1)", "kind": "for-claude"}"""
  , """{"id": 5, "title": "Before the other Mac runs new Board: give it the hook", "kind": "for-you"}"""
  , """{"id": 6, "title": "Declare trader status in App Store Connect", "kind": "for-you"}"""
  , """{"id": 7, "title": "On a story's work", "kind": "for-claude"}"""
  , """{"id": 8, "title": "Look at it", "kind": "for-you", "detail": "Worktree: /Users/x/dev/acme/board-wt/fix-it"}"""
  ]

stories :: Array { ref :: String }
stories = [ { ref: "acme/board#248" }, { ref: "Lark-Org/sky-lark#22" }, { ref: "Lark-Org/tide-pool#3" }, { ref: "Lark-Org/sky-lark-ipad#5" } ]

ctx :: Ctx
ctx =
  let
    c = ctxOf [] todos agents changes Nothing (M.fromFoldable [ Tuple "todo:7" { ref: "Lark-Org/sky-lark-ipad#5", title: "iPad" }, Tuple "agent:a5" { ref: "acme/board#248", title: "Filter" } ])
  in
    c { known = c.known <> [ "Lark-Org/tide-pool", "Lark-Org/sky-lark-ipad" ] }

spec :: Spec Unit
spec = describe "the project picker (story #248)" do
  it "AC2: a to-do's project comes from its own repo, its worker, its story or its words, not only the repo field" do
    map (todoProject ctx) todos `shouldEqual`
      [ Just "acme/board" -- its own repo (a CI row: the only kind the old menu saw)
      , Just "Lark-Org/sky-lark" -- its worker's change
      , Just "Lark-Org/tide-pool" -- the agent that left it works in a tide-pool checkout
      , Just "Lark-Org/sky-lark" -- "sky-lark#22" in its title
      , Just "acme/board" -- the repo's name as a word
      , Nothing -- names no repo: No project
      , Just "Lark-Org/sky-lark-ipad" -- the story it is on
      , Just "acme/board" -- a worktree folder in its detail
      ]
  it "an agent's project: its change, its story, its repo folder, its parent, its brief; a job follows its agent" do
    map (agentProject ctx) agents `shouldEqual` [ Just "Lark-Org/sky-lark", Just "acme/board", Just "Lark-Org/tide-pool", Just "acme/board", Nothing, Just "acme/board" ]
  it "changes and stories by their reference" do
    map changeProject changes `shouldEqual` [ Just "acme/board", Just "Lark-Org/sky-lark" ]
    map storyProject stories `shouldEqual` map Just [ "acme/board", "Lark-Org/sky-lark", "Lark-Org/tide-pool", "Lark-Org/sky-lark-ipad" ]
  it "words: the longer name wins at one place, a name inside another word does not count" do
    textProject ctx "Try Sky Lark iPad 1.1.1" `shouldEqual` Just "Lark-Org/sky-lark-ipad"
    textProject ctx "Try Sky Lark on the web" `shouldEqual` Just "Lark-Org/sky-lark"
    textProject ctx "the keyboard shortcut" `shouldEqual` Nothing
    textProject ctx "see acme/board#9 then sky-lark#2" `shouldEqual` Just "acme/board"
  it "AC1, AC3: one project narrows every list; All keeps every row; No project keeps the rows with none" do
    let
      ids p = map _.id (filter (inProject ctx p <<< todoProject ctx) todos)
    ids AllProjects `shouldEqual` [ 1, 2, 3, 4, 5, 6, 7, 8 ]
    ids (OneProject "acme/board") `shouldEqual` [ 1, 5, 8 ]
    ids (OneProject "ACME/Board") `shouldEqual` [ 1, 5, 8 ]
    ids NoProject `shouldEqual` [ 6 ]
    map _.id (filter (inProject ctx (OneProject "Lark-Org/sky-lark") <<< agentProject ctx) agents) `shouldEqual` [ "a1" ]
    map _.id (filter (inProject ctx NoProject <<< agentProject ctx) agents) `shouldEqual` [ "a4" ]
    map _.id (filter (inProject ctx (OneProject "acme/board") <<< changeProject) changes) `shouldEqual` [ "acme/board#256" ]
    filter (inProject ctx (OneProject "acme/board") <<< storyProject) stories `shouldEqual` [ { ref: "acme/board#248" } ]
  it "issue #352: a to-do no repo is found for stays in every project's To do list, so no row is in no tab" do
    let
      ids p = map _.id (filter (todoShown ctx p <<< todoProject ctx) todos)
    ids AllProjects `shouldEqual` [ 1, 2, 3, 4, 5, 6, 7, 8 ]
    ids (OneProject "acme/board") `shouldEqual` [ 1, 5, 6, 8 ]
    ids (OneProject "Lark-Org/sky-lark") `shouldEqual` [ 2, 4, 6 ]
    ids NoProject `shouldEqual` [ 6 ]
    -- and no row is left out of every narrowed view
    let projects = [ AllProjects, NoProject, OneProject "acme/board", OneProject "Lark-Org/sky-lark", OneProject "Lark-Org/tide-pool", OneProject "Lark-Org/sky-lark-ipad" ]
    map _.id (filter (\t -> not (any (\p -> p /= AllProjects && todoShown ctx p (todoProject ctx t)) projects)) todos) `shouldEqual` []
  it "AC2: the menu lists every repo with work by name, then No project; the chosen repo stays listed" do
    let
      found = map (todoProject ctx) todos <> map (agentProject ctx) agents <> map changeProject changes <> map storyProject stories
    map _.label (entries ctx AllProjects found) `shouldEqual` [ "All projects", "board", "sky-lark", "sky-lark-ipad", "tide-pool", "No project" ]
    map _.value (entries ctx (OneProject "other/gone") []) `shouldEqual` [ "", "other/gone", "@none" ]
    map _.label (entries ctx AllProjects [ Just "a/app", Just "b/app" ]) `shouldEqual` [ "All projects", "a/app", "b/app", "No project" ]
  it "AC1: the choice is kept as the device's pref and read back" do
    map (parseProject <<< projectPref) [ AllProjects, NoProject, OneProject "acme/board" ] `shouldEqual` [ AllProjects, NoProject, OneProject "acme/board" ]
    parseProject Nothing `shouldEqual` AllProjects
    parseProject (Just "") `shouldEqual` AllProjects
  it "an empty panel names the project in words" do
    map (scopeWords ctx) [ AllProjects, NoProject, OneProject "acme/board" ] `shouldEqual` [ Nothing, Just "without a project", Just "in board" ]
  describe "products (to-do #2622)" do
    let
      products = [ { name: "Tide Pool", repos: [ "Lark-Org/tide-pool", "acme/tide-pool-ipad" ] }, { name: "Sky Lark", repos: [ "Lark-Org/sky-lark" ] } ]
      rows = mapMaybe (\t -> parse t >>= decodeTodo)
        [ """{"id": 1, "title": "CI red", "source": "ci", "repo": "Lark-Org/tide-pool"}"""
        , """{"id": 2, "title": "The iPad", "repo": "acme/tide-pool-ipad"}"""
        , """{"id": 3, "title": "By hand", "repo": "Lark-Org/tide-pool", "group": "sky lark"}"""
        , """{"id": 4, "title": "A heading, not a product", "repo": "Lark-Org/tide-pool", "group": "Housekeeping"}"""
        , """{"id": 5, "title": "Left from Tide Pool: the last job", "group": "Housekeeping"}"""
        , """{"id": 6, "title": "Buy milk"}"""
        ]
      moved = mapMaybe (\t -> parse t >>= decodeChange)
        [ """{"id": "tide-pool#4", "title": "Bare name", "state": "open", "repo": "tide-pool"}"""
        , """{"id": "board#5", "title": "No product", "state": "open", "repo": "board"}"""
        , """{"id": "acme/board#6", "title": "No product, in full", "state": "open", "repo": "acme/board"}"""
        ]
      c = ctxOf products rows [] moved Nothing M.empty
      found = map (todoProject c) rows <> map changeProject moved
    it "the menu shows each product once, whatever the spelling of its repo; a repo of no product once too" do
      map _.label (entries c AllProjects found) `shouldEqual` [ "All projects", "board", "Sky Lark", "Tide Pool", "No project" ]
      map _.full (filter (\e -> e.label == "Tide Pool") (entries c AllProjects found)) `shouldEqual` [ "Tide Pool: Lark-Org/tide-pool, acme/tide-pool-ipad" ]
      map (nameOf c) [ "tide-pool", "LARK-ORG/Tide-Pool", "acme/tide-pool-ipad", "Tide Pool", "board", "someone/tide-pool" ] `shouldEqual` [ "Tide Pool", "Tide Pool", "Tide Pool", "Tide Pool", "acme/board", "someone/tide-pool" ]
    it "with no list, one repo under two spellings is one line" do
      let c0 = ctxOf [] rows [] moved Nothing M.empty
      map _.label (entries c0 AllProjects (map changeProject moved <> [ Just "Lark-Org/tide-pool" ])) `shouldEqual` [ "All projects", "board", "tide-pool", "No project" ]
    it "one product's rows: by group first, then by repo; a heading that is no product leaves the repo to say; a choice saved as a repo still works" do
      let ids p = map _.id (filter (inProject c (OneProject p) <<< todoProject c) rows)
      ids "Tide Pool" `shouldEqual` [ 1, 2, 4, 5 ]
      ids "Sky Lark" `shouldEqual` [ 3 ]
      ids "Lark-Org/tide-pool" `shouldEqual` [ 1, 2, 4, 5 ]
      map _.id (filter (inProject c (OneProject "Tide Pool") <<< changeProject) moved) `shouldEqual` [ "tide-pool#4" ]
      scopeWords c (OneProject "tide-pool") `shouldEqual` Just "in Tide Pool"
    it "the Project field offers every product, and the other groups in use" do
      groupChoices (map _.name products) rows `shouldEqual` { projects: [ "Sky Lark", "Tide Pool" ], groups: [ "Housekeeping" ] }
