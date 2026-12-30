-- | Story #175 (docs/plans/2026-12-16-code-host.md): the code host in Settings. Each `it` names the criterion it checks.
-- | The pages are GET /v1/watchers?settings=1 as a GitHub and a GitLab bridge serve it (the bridge leaves out what does
-- | not work with its host; tests/code-host.test.mjs proves that side).
module Test.CodeHostSpec where

import Prelude

import Bridge.Types.Shell (browserShell)
import Bridge.Types.Watcher (WatchersPage, decodeGhLine, decodeWatchersPage)
import Component.Settings (SettingsView, sheet)
import Component.SettingsTab (Tab(..))
import Component.SettingsTab as Tab
import Component.WatchersSettings (codeHostNoteText, entries, gitlabCheckResult, gitlabHostIdle, watchersBody)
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

-- | To-do #1069: a GitLab page with this glab line and saved GitLab host.
glabPage :: Boolean -> String -> String -> Maybe WatchersPage
glabPage editable glab saved = parse ("{\"editable\": " <> show editable <> ", \"host\": {\"id\": \"gitlab\", \"label\": \"GitLab\"}, \"glab\": " <> glab
  <> ", \"codeHost\": {\"host\": \"gitlab\", \"label\": \"GitLab\", \"from\": \"file\", \"editable\": " <> show editable <> ", \"hosts\": " <> hosts <> ", \"stopped\": []}"
  <> ", \"watchers\": [], \"settings\": {\"changes\": {\"on\": true, \"everySec\": 300, \"forge\": \"gitlab\", \"review\": true, \"recentDays\": 14, \"watch\": [], \"gitlabHost\": \"" <> saved <> "\"}}}") >>= decodeWatchersPage

view :: Maybe WatchersPage -> Tab -> SettingsView
view p tab = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: Nothing, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native: false, now, shell: browserShell, profileForm: Nothing, removing: Nothing, watchers: p, watchersError: Nothing, codeHost: p >>= _.codeHost, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, gitlabHost: gitlabHostIdle, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, ownUi: { form: Nothing, deleting: Nothing }, tokens: Nothing, tokensError: Nothing, paceDraft: { used: Nothing, reset: Nothing, error: Nothing }, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab, liveRoad: "", origins: { devices: [], apps: [], edit: Nothing, error: Nothing }, hiddenTabs: [], tabsError: Nothing, shownTabs: [], history: "", transcript: { busy: false, line: "", saved: false, note: Nothing }, messageBox: { on: true, works: true }, installs: Nothing }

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
        let f = htmlFacts (HH.div_ (watchersBody (Just gl) Nothing Nothing { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
        has "testid=board.watchersHost" f `shouldEqual` true
        hasText "GitHub" f `shouldEqual` false
        hasText "gh auth" f `shouldEqual` false
        let ch = htmlFacts (HH.div_ (watchersBody (Just gl) Nothing (Just "changes") { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
        has "testid=board.watcherSet.changes.forge" ch `shouldEqual` false
        has "text=Code host: GitLab (set under General)." ch `shouldEqual` true
        has "text=Signed in to GitLab as labber." ch `shouldEqual` true
        hasText "GitHub" ch `shouldEqual` false
        let is = htmlFacts (HH.div_ (watchersBody (Just gl) Nothing (Just "issues") { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
        hasText "GitHub" is `shouldEqual` false
        map _.id (entries gh) `shouldEqual` [ "ci", "changes" ]
        let g = htmlFacts (HH.div_ (watchersBody (Just gh) Nothing (Just "changes") { text: "", error: Nothing } { form: Nothing, deleting: Nothing } now))
        hasText "GitLab" g `shouldEqual` false
        has "text=Signed in to GitHub as hubber." g `shouldEqual` true
      _, _ -> fail "the pages did not decode"

  it "#1069: GitLab's sign-in line names the host asked and glab's own reason; the cause first, each command alone, glab's words last" do
    let facts g = settingsFacts (sheet (view (glabPage true g "") General))
    has "text=Signed in to GitLab at code.example.test as labber, the one host glab is signed in to." (facts "{\"login\": \"labber\", \"host\": \"code.example.test\", \"from\": \"only\"}") `shouldEqual` true
    let missing = facts "{\"error\": \"glab, GitLab's command-line tool, was not found on the Mac\", \"why\": \"missing\", \"fix\": [\"brew install glab\", \"glab auth login\"], \"detail\": \"The bridge looked on its PATH and in /opt/homebrew/bin and /usr/local/bin.\"}"
    has "text=glab, GitLab's command-line tool, was not found on the Mac." missing `shouldEqual` true
    has "text=In a terminal on the Mac, run:" missing `shouldEqual` true
    has "text=brew" missing `shouldEqual` true
    has "text=--hostname" missing `shouldEqual` false
    has "text=Then press Save and check." missing `shouldEqual` true
    has "text=The bridge looked on its PATH and in /opt/homebrew/bin and /usr/local/bin." missing `shouldEqual` true
    hasText "is not signed in" missing `shouldEqual` false
    let signin = facts "{\"error\": \"glab is not signed in to gitlab.com\", \"said\": \"401 Unauthorized\", \"why\": \"signin\", \"host\": \"gitlab.com\", \"fix\": [\"glab auth login --hostname gitlab.com\"], \"hints\": [\"glab has no settings file where the bridge looks.\"]}"
    has "text=glab is not signed in to gitlab.com." signin `shouldEqual` true
    has "text=--hostname" signin `shouldEqual` true
    has "text=glab said: 401 Unauthorized" signin `shouldEqual` true
    has "text=glab has no settings file where the bridge looks." signin `shouldEqual` true
    let typo = facts "{\"error\": \"glab is not signed in to wrong.example.test. It is signed in to code.example.test\", \"why\": \"signin\", \"host\": \"wrong.example.test\", \"signedIn\": [\"code.example.test\"], \"fix\": [\"glab auth login --hostname wrong.example.test\"]}"
    has "text=glab is not signed in to wrong.example.test. It is signed in to code.example.test: check the GitLab host below." typo `shouldEqual` true
    has "text=Or, to sign in to wrong.example.test, run in a terminal on the Mac:" typo `shouldEqual` true
    let pick = facts "{\"error\": \"glab is signed in to more than one GitLab host: a.example.test, b.example.test\", \"why\": \"pick\", \"hosts\": [\"a.example.test\", \"b.example.test\"]}"
    has "text=glab is signed in to more than one GitLab host: a.example.test, b.example.test. Type the one this bridge uses under GitLab host." pick `shouldEqual` true
    -- an older bridge's line (no why): the old words with its reason
    has "text=GitLab is not signed in on the Mac (no token). In a terminal there, run: glab auth login" (facts "{\"error\": \"no token\"}") `shouldEqual` true

  it "#1069: the GitLab host field and Check on the Mac's board; the host in words elsewhere; none on GitHub" do
    let f = settingsFacts (sheet (view (glabPage true "{\"login\": \"labber\"}" "b.example.test") General))
    has "testid=board.gitlabHostInput" f `shouldEqual` true
    has "testid=board.gitlabHostCheck" f `shouldEqual` true
    has "text=Save and check" f `shouldEqual` true
    has "text=GitLab host" f `shouldEqual` true
    let busy = settingsFacts (sheet ((view (glabPage true "{\"login\": \"labber\"}" "") General) { gitlabHost = gitlabHostIdle { text = Just "x", error = Just "the GitLab host is a host name, like gitlab.example.com (or empty for glab's own)" } }))
    has "testid=board.gitlabHostError" busy `shouldEqual` true
    let ro = settingsFacts (sheet (view (glabPage false "{\"login\": \"labber\"}" "b.example.test") General))
    has "testid=board.gitlabHostInput" ro `shouldEqual` false
    has "text=GitLab host: b.example.test." ro `shouldEqual` true
    has "testid=board.gitlabHostInput" (settingsFacts (sheet (view githubPage General))) `shouldEqual` false

  it "#998: signed in with no host set: the host in words and 'Use a different host', no field until it is tapped" do
    let
      signedIn = "{\"login\": \"labber\", \"host\": \"code.example.test\", \"from\": \"only\"}"
      f = settingsFacts (sheet (view (glabPage true signedIn "") General))
    has "text=GitLab host: code.example.test." f `shouldEqual` true
    has "testid=board.gitlabHostOther" f `shouldEqual` true
    has "text=Use a different host" f `shouldEqual` true
    has "testid=board.gitlabHostInput" f `shouldEqual` false
    let opened = settingsFacts (sheet ((view (glabPage true signedIn "") General) { gitlabHost = gitlabHostIdle { open = true } }))
    has "testid=board.gitlabHostInput" opened `shouldEqual` true
    has "testid=board.gitlabHostOther" opened `shouldEqual` false
    has "autofocus" opened `shouldEqual` false
    -- the field shows by itself: not signed in, several hosts, or a saved host (its value)
    let notIn = settingsFacts (sheet (view (glabPage true "{\"error\": \"glab is not signed in to gitlab.com\", \"why\": \"signin\", \"host\": \"gitlab.com\"}" "") General))
    has "testid=board.gitlabHostInput" notIn `shouldEqual` true
    let pick = settingsFacts (sheet (view (glabPage true "{\"error\": \"glab is signed in to more than one GitLab host: a.example.test, b.example.test\", \"why\": \"pick\", \"hosts\": [\"a.example.test\", \"b.example.test\"]}" "") General))
    has "testid=board.gitlabHostInput" pick `shouldEqual` true
    let saved = settingsFacts (sheet (view (glabPage true "{\"login\": \"labber\", \"host\": \"b.example.test\", \"from\": \"setting\"}" "b.example.test") General))
    has "testid=board.gitlabHostInput" saved `shouldEqual` true
    has "value=b.example.test" saved `shouldEqual` true
    -- the app's board: the found host in words
    has "text=GitLab host: code.example.test." (settingsFacts (sheet (view (glabPage false signedIn "") General))) `shouldEqual` true

  it "#1000: Save and check always ends with a line: signed in, or the plain reason" do
    let
      line j = decodeGhLine =<< parse j
    gitlabCheckResult (line "{\"login\": \"labber\", \"host\": \"b.example.test\", \"from\": \"setting\"}") `shouldEqual` { ok: true, text: "Saved. Signed in to b.example.test as labber." }
    gitlabCheckResult (line "{\"error\": \"glab is not signed in to wrong.example.test. It is signed in to b.example.test\", \"why\": \"signin\", \"said\": \"401 Unauthorized\"}") `shouldEqual` { ok: false, text: "Saved, but glab is not signed in to wrong.example.test. It is signed in to b.example.test. glab said: 401 Unauthorized" }
    gitlabCheckResult Nothing `shouldEqual` { ok: true, text: "Saved." }
    let
      r = { ok: true, text: "Saved. Signed in to b.example.test as labber." }
      shown = settingsFacts (sheet ((view (glabPage true "{\"login\": \"labber\", \"host\": \"b.example.test\", \"from\": \"setting\"}" "b.example.test") General) { gitlabHost = gitlabHostIdle { result = Just r } }))
    has "testid=board.gitlabHostResult" shown `shouldEqual` true
    has "text=Saved. Signed in to b.example.test as labber." shown `shouldEqual` true
    -- with no host saved, the result shows under the host in words
    let words = settingsFacts (sheet ((view (glabPage true "{\"login\": \"labber\", \"host\": \"code.example.test\", \"from\": \"only\"}" "") General) { gitlabHost = gitlabHostIdle { result = Just r } }))
    has "testid=board.gitlabHostResult" words `shouldEqual` true
    -- not while it is checking
    has "testid=board.gitlabHostResult" (settingsFacts (sheet ((view (glabPage true "{\"login\": \"labber\"}" "") General) { gitlabHost = gitlabHostIdle { result = Just r, checking = true } }))) `shouldEqual` false
    -- UI review: a failed Save and check says its reason once, in the result; the card keeps only the commands
    let
      bad = "{\"error\": \"glab is not signed in to wrong.example.test\", \"why\": \"signin\", \"host\": \"wrong.example.test\", \"said\": \"Unauthenticated.\", \"fix\": [\"glab auth login --hostname wrong.example.test\"]}"
      failed = settingsFacts (sheet ((view (glabPage true bad "wrong.example.test") General) { gitlabHost = gitlabHostIdle { result = Just { ok: false, text: "Saved, but glab is not signed in to wrong.example.test. glab said: Unauthenticated." } } }))
    has "text=Then press Save and check." failed `shouldEqual` false
    has "text=glab said: Unauthenticated." failed `shouldEqual` false
    has "text=Saved, but glab is not signed in to wrong.example.test. glab said: Unauthenticated." failed `shouldEqual` true
    has "text=--hostname" failed `shouldEqual` true
