-- | Story #248: the board's one project picker. A row's project is found from what it links to (not only a to-do's own
-- | repo field, which only CI, issue and plan rows carry: why the old menu listed two repos), the menu lists every repo
-- | with work plus All and No project, and the choice round-trips through its pref.
module Test.ProjectsSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Change (Change, decodeChange)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Projects (Ctx, Project(..), scopeWords, agentProject, changeProject, ctxOf, entries, inProject, parseProject, projectPref, storyProject, textProject, todoProject)
import Data.Array (filter, mapMaybe)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

changes :: Array Change
changes = mapMaybe (\t -> parse t >>= decodeChange)
  [ """{"id": "acme/board#256", "ref": "#256", "title": "Decisions", "state": "open", "repo": "acme/board"}"""
  , """{"id": "Night-Org/night-roll#30", "ref": "#30", "title": "Captures", "state": "open"}"""
  ]

agents :: Array Agent
agents = mapMaybe (\t -> parse t >>= decodeAgent)
  [ """{"id": "a1", "label": "Fix the iPad import", "change": "Night-Org/night-roll#30"}"""
  , """{"id": "a2", "label": "Board: filter by project", "brief": "This is story acme/board#248; read it first."}"""
  , """{"id": "a3", "label": "Release check", "repo": "retro-player"}"""
  , """{"id": "j1", "label": "Run the dev server", "kind": "job", "parent": "a2"}"""
  , """{"id": "a4", "label": "Tidy the Mac"}"""
  , """{"id": "a5", "label": "On a story"}"""
  ]

todos :: Array Todo
todos = mapMaybe (\t -> parse t >>= decodeTodo)
  [ """{"id": 1, "title": "CI red: acme/board#256 test", "kind": "for-claude", "source": "ci", "repo": "acme/board"}"""
  , """{"id": 2, "title": "Try the import on iPad", "kind": "for-you", "work": {"agent": "a1", "label": "Fix the iPad import"}}"""
  , """{"id": 3, "title": "Left from: release check", "kind": "for-you", "from": {"agent": "a3", "label": "Release check"}}"""
  , """{"id": 4, "title": "Measure tap delay (story night-roll#22 AC1)", "kind": "for-claude"}"""
  , """{"id": 5, "title": "Before the other Mac runs new Board: give it the hook", "kind": "for-you"}"""
  , """{"id": 6, "title": "Declare trader status in App Store Connect", "kind": "for-you"}"""
  , """{"id": 7, "title": "On a story's work", "kind": "for-claude"}"""
  , """{"id": 8, "title": "Look at it", "kind": "for-you", "detail": "Worktree: /Users/x/dev/acme/board-wt/fix-it"}"""
  ]

stories :: Array { ref :: String }
stories = [ { ref: "acme/board#248" }, { ref: "Night-Org/night-roll#22" }, { ref: "Night-Org/retro-player#3" }, { ref: "Night-Org/night-roll-ipad#5" } ]

ctx :: Ctx
ctx =
  let
    c = ctxOf todos agents changes Nothing (M.fromFoldable [ Tuple "todo:7" { ref: "Night-Org/night-roll-ipad#5", title: "iPad" }, Tuple "agent:a5" { ref: "acme/board#248", title: "Filter" } ])
  in
    c { known = c.known <> [ "Night-Org/retro-player", "Night-Org/night-roll-ipad" ] }

spec :: Spec Unit
spec = describe "the project picker (story #248)" do
  it "AC2: a to-do's project comes from its own repo, its worker, its story or its words, not only the repo field" do
    map (todoProject ctx) todos `shouldEqual`
      [ Just "acme/board" -- its own repo (a CI row: the only kind the old menu saw)
      , Just "Night-Org/night-roll" -- its worker's change
      , Just "Night-Org/retro-player" -- the agent that left it works in a retro-player checkout
      , Just "Night-Org/night-roll" -- "night-roll#22" in its title
      , Just "acme/board" -- the repo's name as a word
      , Nothing -- names no repo: No project
      , Just "Night-Org/night-roll-ipad" -- the story it is on
      , Just "acme/board" -- a worktree folder in its detail
      ]
  it "an agent's project: its change, its story, its repo folder, its parent, its brief; a job follows its agent" do
    map (agentProject ctx) agents `shouldEqual` [ Just "Night-Org/night-roll", Just "acme/board", Just "Night-Org/retro-player", Just "acme/board", Nothing, Just "acme/board" ]
  it "changes and stories by their reference" do
    map changeProject changes `shouldEqual` [ Just "acme/board", Just "Night-Org/night-roll" ]
    map storyProject stories `shouldEqual` map Just [ "acme/board", "Night-Org/night-roll", "Night-Org/retro-player", "Night-Org/night-roll-ipad" ]
  it "words: the longer name wins at one place, a name inside another word does not count" do
    textProject ctx "Try Night Roll iPad 1.1.1" `shouldEqual` Just "Night-Org/night-roll-ipad"
    textProject ctx "Try Night Roll on the web" `shouldEqual` Just "Night-Org/night-roll"
    textProject ctx "the keyboard shortcut" `shouldEqual` Nothing
    textProject ctx "see acme/board#9 then night-roll#2" `shouldEqual` Just "acme/board"
  it "AC1, AC3: one project narrows every list; All keeps every row; No project keeps the rows with none" do
    let
      ids p = map _.id (filter (inProject p <<< todoProject ctx) todos)
    ids AllProjects `shouldEqual` [ 1, 2, 3, 4, 5, 6, 7, 8 ]
    ids (OneProject "acme/board") `shouldEqual` [ 1, 5, 8 ]
    ids (OneProject "ACME/Board") `shouldEqual` [ 1, 5, 8 ]
    ids NoProject `shouldEqual` [ 6 ]
    map _.id (filter (inProject (OneProject "Night-Org/night-roll") <<< agentProject ctx) agents) `shouldEqual` [ "a1" ]
    map _.id (filter (inProject NoProject <<< agentProject ctx) agents) `shouldEqual` [ "a4" ]
    map _.id (filter (inProject (OneProject "acme/board") <<< changeProject) changes) `shouldEqual` [ "acme/board#256" ]
    filter (inProject (OneProject "acme/board") <<< storyProject) stories `shouldEqual` [ { ref: "acme/board#248" } ]
  it "AC2: the menu lists every repo with work by name, then No project; the chosen repo stays listed" do
    let
      found = map (todoProject ctx) todos <> map (agentProject ctx) agents <> map changeProject changes <> map storyProject stories
    map _.label (entries ctx AllProjects found) `shouldEqual` [ "All projects", "board", "night-roll", "night-roll-ipad", "retro-player", "No project" ]
    map _.value (entries ctx (OneProject "other/gone") []) `shouldEqual` [ "", "other/gone", "@none" ]
    map _.label (entries ctx AllProjects [ Just "a/app", Just "b/app" ]) `shouldEqual` [ "All projects", "a/app", "b/app", "No project" ]
  it "AC1: the choice is kept as the device's pref and read back" do
    map (parseProject <<< projectPref) [ AllProjects, NoProject, OneProject "acme/board" ] `shouldEqual` [ AllProjects, NoProject, OneProject "acme/board" ]
    parseProject Nothing `shouldEqual` AllProjects
    parseProject (Just "") `shouldEqual` AllProjects
  it "an empty panel names the project in words" do
    map scopeWords [ AllProjects, NoProject, OneProject "acme/board" ] `shouldEqual` [ Nothing, Just "without a project", Just "in board" ]
