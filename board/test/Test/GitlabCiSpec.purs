-- | To-do #974: CI failures on a GitLab bridge, the lanes named for the code host (PRs on GitHub, MRs on GitLab; no
-- | Plan lane where stories cannot work), and the #175 reviewer's Settings polish. tests/gitlab-ci-watch.test.mjs proves
-- | the watcher's side; tests/code-host.test.mjs the bridge's `host` line.
module Test.GitlabCiSpec where

import Prelude

import Bridge.Types.Origins (noOrigins)

import Bridge.Types.Watcher (WatchersPage, decodeBridgeHost, decodeWatchersPage)
import Component.BoardHelpers (changeWords)
import Component.WatchersSettings (entries, rowLine, watchersBody)
import Data.Array (elem, filter, find, length)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Halogen.HTML as HH
import Test.CodeHostSpec (githubPage)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

now :: Number
now = 1800000000000.0

-- | A GitLab bridge with CI failures served (on, no list) and the worktree cleanup watcher.
gitlabCi :: Maybe WatchersPage
gitlabCi = parse ("{\"editable\": true, \"host\": {\"id\": \"gitlab\", \"label\": \"GitLab\", \"plan\": false}, \"glab\": {\"login\": \"labber\"}, \"watchers\": []"
  <> ", \"settings\": {\"ci\": {\"on\": true, \"everySec\": 300, \"owners\": [], \"repos\": [\"grp/sub/extra\"], \"exclude\": [], \"branches\": \"all\", \"errorLines\": true}"
  <> ", \"issues\": {\"on\": true, \"everySec\": 300, \"sources\": {\"github\": 0, \"gitlab\": 0, \"plans\": 0, \"jira\": false}}"
  <> ", \"worktrees\": {\"on\": true, \"everySec\": 3600, \"dryRun\": false, \"stuckDays\": 7, \"minIdleHours\": 2, \"repos\": [], \"roots\": []}}}") >>= decodeWatchersPage

page :: WatchersPage -> String -> Array String
page p id = htmlFacts (HH.div_ (watchersBody (Just p) Nothing (Just id) { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))

has :: String -> Array String -> Boolean
has = elem

hasText :: String -> Array String -> Boolean
hasText t f = length (filter (contains (Pattern t)) f) > 0

spec :: Spec Unit
spec = describe "GitLab CI and the lanes per code host (to-do #974)" do
  it "a change is a PR on a GitHub bridge and an MR on a GitLab one; the coordinator's own words stay unless they are the other host's" do
    changeWords (Just "github") Nothing `shouldEqual` { one: "PR", many: "PRs" }
    changeWords (Just "gitlab") Nothing `shouldEqual` { one: "MR", many: "MRs" }
    changeWords (Just "github") (Just { one: "MR", many: "MRs" }) `shouldEqual` { one: "PR", many: "PRs" }
    changeWords (Just "gitlab") (Just { one: "pull request", many: "Pull requests" }) `shouldEqual` { one: "MR", many: "MRs" }
    changeWords (Just "github") (Just { one: "Change", many: "Changes" }) `shouldEqual` { one: "Change", many: "Changes" }
    changeWords Nothing (Just { one: "MR", many: "MRs" }) `shouldEqual` { one: "MR", many: "MRs" }
    changeWords Nothing Nothing `shouldEqual` { one: "MR", many: "MRs" }

  it "the bridge's host line: the Plan lane only where stories work; an older bridge (no line) keeps it" do
    (parse "{\"watchers\": [], \"host\": {\"id\": \"gitlab\", \"label\": \"GitLab\", \"plan\": false}}" >>= decodeBridgeHost) `shouldEqual` Just { id: "gitlab", label: "GitLab", plan: false, hiddenTabs: [], origins: noOrigins, dismissedFinished: [] }
    (parse "{\"watchers\": [], \"host\": {\"id\": \"github\", \"label\": \"GitHub\", \"plan\": true}}" >>= decodeBridgeHost <#> _.plan) `shouldEqual` Just true
    (parse "{\"watchers\": []}" >>= decodeBridgeHost) `shouldEqual` Nothing

  it "CI failures on a GitLab bridge: listed, ready with no accounts, in GitLab's words, no owners or branch picker" do
    case gitlabCi of
      Nothing -> fail "the page did not decode"
      Just gl -> do
        map _.id (entries gl) `shouldEqual` [ "ci", "issues", "worktrees" ]
        map _.setup (find (\e -> e.id == "ci") (entries gl)) `shouldEqual` Just Nothing
        let f = page gl "ci"
        hasText "a pipeline fails on the default branch of one of your GitLab projects" f `shouldEqual` true
        has "testid=board.watcherCiGitlab" f `shouldEqual` true
        has "testid=board.watcherOwners" f `shouldEqual` false
        has "testid=board.watcherBranches" f `shouldEqual` false
        hasText "GitHub" f `shouldEqual` false
        hasText "Also watched: grp/sub/extra." f `shouldEqual` true
        case find (\e -> e.id == "ci") (entries gl) of
          Just e -> rowLine now (e { on = false }) `shouldEqual` "A to-do for Claude when a GitLab pipeline fails"
          Nothing -> fail "no ci entry"

  it "Settings polish (#175 review): the switch says what it does, no file names or docs paths, no warning glyph" do
    case gitlabCi, githubPage of
      Just gl, Just gh -> do
        let ci = page gh "ci"
        has "text=Run this watcher" ci `shouldEqual` true
        has "text=On" ci `shouldEqual` false
        let all = page gl "ci" <> page gl "issues" <> page gl "worktrees" <> ci
        hasText "watchers.json" all `shouldEqual` false
        hasText "docs/" all `shouldEqual` false
        hasText "More setup" all `shouldEqual` false
        hasText "Set on the Mac" all `shouldEqual` true
        hasText "⚠" all `shouldEqual` false
        hasText "Removes folders: this watcher deletes git worktrees on the Mac whose branch is merged." (page gl "worktrees") `shouldEqual` true
      _, _ -> fail "the pages did not decode"
