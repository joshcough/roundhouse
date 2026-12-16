-- | Story #175 (docs/plans/2026-12-16-code-host.md): the code host in Settings. Each `it` names the criterion it checks.
-- | The pages are GET /v1/watchers?settings=1 as a GitHub and a GitLab bridge serve it (the bridge leaves out what does
-- | not work with its host; tests/code-host.test.mjs proves that side).
module Test.CodeHostSpec where

import Prelude

import Bridge.Types.Shell (browserShell)
import Bridge.Types.Watcher (WatchersPage, decodeWatchersPage)
import Component.Settings (SettingsView, sheet)
import Component.SettingsTab (Tab(..))
import Component.SettingsTab as Tab
import Component.WatchersSettings (codeHostNoteText, entries, watchersBody)
import Data.Array (elem, filter, length)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Halogen.HTML as HH
import Test.PhoneSpec (settingsFacts)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

now :: Number
now = 1800000000000.0

hosts :: String
hosts = "[{\"id\": \"github\", \"label\": \"GitHub\"}, {\"id\": \"gitlab\", \"label\": \"GitLab\"}]"

gitlabPage :: Boolean -> Maybe WatchersPage
gitlabPage editable = parse ("{\"editable\": " <> show editable <> ", \"host\": {\"id\": \"gitlab\", \"label\": \"GitLab\"}, \"glab\": {\"login\": \"labber\"}"
  <> ", \"codeHost\": {\"host\": \"gitlab\", \"label\": \"GitLab\", \"from\": \"file\", \"editable\": " <> show editable <> ", \"hosts\": " <> hosts <> ", \"stopped\": [\"CI failures\", \"2 GitHub repos of Issues and plans\"]}"
  <> ", \"watchers\": [{\"id\": \"changes\", \"label\": \"Changes\", \"nextAt\": 1, \"state\": \"ok\", \"by\": \"bridge\", \"on\": true}]"
  <> ", \"settings\": {\"changes\": {\"on\": true, \"everySec\": 300, \"forge\": \"gitlab\", \"review\": true, \"recentDays\": 14, \"watch\": [], \"gitlabHost\": \"\"}"
  <> ", \"issues\": {\"on\": false, \"everySec\": 300, \"sources\": {\"github\": 0, \"gitlab\": 1, \"plans\": 0, \"jira\": false}}"
  <> ", \"disk\": {\"on\": true, \"everySec\": 900, \"minFreePct\": 10, \"minFreeGB\": 20}}}") >>= decodeWatchersPage

githubPage :: Maybe WatchersPage
githubPage = parse ("{\"editable\": true, \"host\": {\"id\": \"github\", \"label\": \"GitHub\"}, \"gh\": {\"login\": \"hubber\", \"owners\": [\"hubber\"]}"
  <> ", \"codeHost\": {\"host\": \"github\", \"label\": \"GitHub\", \"from\": \"default\", \"editable\": true, \"hosts\": " <> hosts <> ", \"stopped\": [], \"preview\": {\"gitlab\": {\"hides\": [\"CI failures\", \"Stories\", \"Actions minutes\"], \"turnsOn\": [\"changes\"]}}}"
  <> ", \"watchers\": []"
  <> ", \"settings\": {\"ci\": {\"on\": false, \"everySec\": 300, \"owners\": [], \"repos\": [], \"exclude\": [], \"branches\": \"all\", \"errorLines\": true}"
  <> ", \"changes\": {\"on\": false, \"everySec\": 300, \"forge\": \"github\", \"review\": true, \"recentDays\": 14, \"watch\": [], \"gitlabHost\": \"\"}}}") >>= decodeWatchersPage

view :: Maybe WatchersPage -> Tab -> SettingsView
view p tab = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: Nothing, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native: false, now, shell: browserShell, profileForm: Nothing, removing: Nothing, watchers: p, watchersError: Nothing, codeHost: p >>= _.codeHost, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab, liveRoad: "" }

has :: String -> Array String -> Boolean
has = elem

hasText :: String -> Array String -> Boolean
hasText t f = length (filter (contains (Pattern t)) f) > 0

spec :: Spec Unit
spec = describe "Code host (story #175)" do
  it "AC1: General shows the code host with its two choices, the chosen one pressed; the app's board shows it read-only" do
    Tab.sectionTab "codehost" `shouldEqual` General
    let f = settingsFacts (sheet (view (gitlabPage true) General))
    has "testid=board.codeHost" f `shouldEqual` true
    has "testid=board.codeHost.github" f `shouldEqual` true
    has "testid=board.codeHost.gitlab" f `shouldEqual` true
    has "text=This bridge's code host: GitLab." f `shouldEqual` true
    has "text=Only the watchers and add-ons that work with GitLab are offered." f `shouldEqual` true
    has "text=Signed in to GitLab as labber." f `shouldEqual` true
    hasText "Not running while the code host is GitLab: CI failures, 2 GitHub repos of Issues and plans. They come back with GitHub." f `shouldEqual` true
    let ro = settingsFacts (sheet (view (gitlabPage false) General))
    has "testid=board.codeHost.github" ro `shouldEqual` false
    has "testid=board.codeHostReadOnly" ro `shouldEqual` true
    has "text=This bridge's code host: GitLab." ro `shouldEqual` true
    codeHostNoteText "gitlab" "GitLab" [ "changes" ] [] `shouldEqual` "Now GitLab. Turned on: Merge requests."
    codeHostNoteText "github" "GitHub" [] [ "changes" ] `shouldEqual` "Now GitHub. Put back as they were before: Pull requests."
    -- an older bridge sends no code host: no section
    let old = settingsFacts (sheet (view Nothing General))
    has "testid=board.codeHost" old `shouldEqual` false

  it "AC1 (UI review): a tap on the other host asks first, naming what it hides and what it turns on; Cancel and Switch" do
    let
      v = (view githubPage General) { codeHostAsk = Just "gitlab" }
      f = settingsFacts (sheet v)
    has "testid=board.codeHostConfirm" f `shouldEqual` true
    has "text=Switch this bridge to GitLab?" f `shouldEqual` true
    has "text=Not shown or run on GitLab: CI failures, Stories, Actions minutes. Their settings are kept." f `shouldEqual` true
    has "text=Turned on: Merge requests. Switching back turns it off again." f `shouldEqual` true
    has "testid=board.codeHostCancel" f `shouldEqual` true
    has "text=Switch to GitLab" f `shouldEqual` true
    has "testid=board.codeHostConfirm" (settingsFacts (sheet (view githubPage General))) `shouldEqual` false

  it "AC2: a GitLab bridge's Watchers tab lists only what it serves, names the host, and shows no GitHub word; the reverse on GitHub" do
    case gitlabPage true, githubPage of
      Just gl, Just gh -> do
        map _.id (entries gl) `shouldEqual` [ "issues", "changes", "disk" ]
        let f = htmlFacts (HH.div_ (watchersBody (Just gl) Nothing Nothing { text: "", error: Nothing } now))
        has "testid=board.watchersHost" f `shouldEqual` true
        hasText "GitHub" f `shouldEqual` false
        hasText "gh auth" f `shouldEqual` false
        let ch = htmlFacts (HH.div_ (watchersBody (Just gl) Nothing (Just "changes") { text: "", error: Nothing } now))
        has "testid=board.watcherSet.changes.forge" ch `shouldEqual` false
        has "text=Code host: GitLab (set under General)." ch `shouldEqual` true
        has "text=Signed in to GitLab as labber." ch `shouldEqual` true
        hasText "GitHub" ch `shouldEqual` false
        let is = htmlFacts (HH.div_ (watchersBody (Just gl) Nothing (Just "issues") { text: "", error: Nothing } now))
        hasText "GitHub" is `shouldEqual` false
        map _.id (entries gh) `shouldEqual` [ "ci", "changes" ]
        let g = htmlFacts (HH.div_ (watchersBody (Just gh) Nothing (Just "changes") { text: "", error: Nothing } now))
        hasText "GitLab" g `shouldEqual` false
        has "text=Signed in to GitHub as hubber." g `shouldEqual` true
      _, _ -> fail "the pages did not decode"
