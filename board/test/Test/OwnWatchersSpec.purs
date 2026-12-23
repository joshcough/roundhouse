-- | Story #432: your own watchers in Settings > Watchers. GET /v1/watchers?settings=1 carries each under its own- id
-- | (settings.<id>.own), with its last run; the list shows them under "Your own watchers" with Add a watcher (the Mac's
-- | board); a watcher's page shows its last run (a failed or timed-out one with what it printed), its command, Edit and
-- | Delete; the app's board shows them read-only but may switch one on or off.
module Test.OwnWatchersSpec where

import Prelude

import Bridge.Types.Watcher (WatchersPage, decodeWatchersPage)
import Component.WatchersSettings (OwnUi, entries, ownFormBody, ownFormCheck, ownFormNew, ownFormSet, rowLine, rowState, watchersBody)
import Data.Argonaut.Core (stringify)
import Data.Array (elem, find)
import Data.Maybe (Maybe(..), maybe)
import Data.Traversable (traverse)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

now :: Number
now = 1800000000000.0

ownPage :: Boolean -> Maybe WatchersPage
ownPage editable = parse body >>= decodeWatchersPage
  where
  body =
    """{"watchers": [
      {"id": "disk", "label": "Disk space", "group": "computer", "at": 1799999000000, "everySec": 900, "nextAt": 1800000300000, "state": "ok", "by": "bridge", "on": true},
      {"id": "own-ready", "label": "Jira: ready for dev", "group": "own", "at": 1799999400000, "everySec": 600, "nextAt": 1800000000000, "state": "ok", "by": "bridge", "on": true, "note": "2 stories moved", "open": 2},
      {"id": "own-broken", "label": "Broken", "group": "own", "at": 1799999700000, "everySec": 900, "nextAt": 1800000600000, "state": "error", "error": "no token", "fails": 1, "by": "bridge", "on": true},
      {"id": "own-slow", "label": "Slow", "group": "own", "at": 1799999760000, "everySec": 900, "nextAt": 1800000660000, "state": "error", "error": "ran past its 30 s time limit and was stopped", "by": "bridge", "on": true},
      {"id": "own-off", "label": "Off one", "group": "own", "everySec": 3600, "nextAt": 1800000000000, "state": "off", "by": "bridge", "on": false}],
    "settings": {"disk": {"on": true, "everySec": 900, "minFreePct": 10, "minFreeGB": 20},
      "own-ready": {"own": true, "name": "Jira: ready for dev", "command": "node ~/bin/jira-ready.mjs", "everySec": 600, "timeoutSec": 60, "on": true, "last": {"at": 1799999400000, "ok": true, "output": "checked 5 stories"}},
      "own-broken": {"own": true, "name": "Broken", "command": "node ~/bin/broken.mjs", "everySec": 900, "timeoutSec": 60, "on": true, "last": {"at": 1799999700000, "ok": false, "error": "no token", "output": "half way\nbroken: no token"}},
      "own-slow": {"own": true, "name": "Slow", "command": "sleep 100", "everySec": 900, "timeoutSec": 30, "on": true, "last": {"at": 1799999760000, "ok": false, "timedOut": true, "error": "ran past its 30 s time limit and was stopped", "output": "started"}},
      "own-off": {"own": true, "name": "Off one", "command": "true", "everySec": 3600, "timeoutSec": 60, "on": false}},
    "ownSwitch": true, "editable": """ <> (if editable then "true" else "false") <> "}"

none :: OwnUi
none = { form: Nothing, deleting: Nothing }

spec :: Spec Unit
spec = describe "your own watchers (story #432)" do
  it "the page decodes each of your own, in the served order, with its last run" do
    let p = ownPage true
    map (map _.id <<< _.own) p `shouldEqual` Just [ "own-ready", "own-broken", "own-slow", "own-off" ]
    map (map (\o -> maybe false _.timedOut o.last) <<< _.own) p `shouldEqual` Just [ false, false, true, false ]
    map _.ownSwitch (ownPage false) `shouldEqual` Just true
  it "the list: under Your own watchers, each row with its state; a failure and a time-out read as the last run; Add a watcher on the Mac's board" do
    let f = facts (ownPage true) Nothing none
    for' [ "text=Your own watchers", "testid=board.ownList", "testid=board.watcherRow.own-ready", "testid=board.ownAdd", "text=Add a watcher" ] \x -> elem x f `shouldEqual` true
    let es = maybe [] entries (ownPage true)
    map rowState (find (\e -> e.id == "own-broken") es) `shouldEqual` Just { word: "Failing", tone: "bad" }
    map (rowLine now) (find (\e -> e.id == "own-broken") es) `shouldEqual` Just "The last run failed: no token"
    map (rowLine now) (find (\e -> e.id == "own-slow") es) `shouldEqual` Just "The last run ran past its 30 s time limit and was stopped"
    map (rowLine now) (find (\e -> e.id == "own-ready") es) `shouldEqual` Just "2 stories moved"
    map (rowLine now) (find (\e -> e.id == "own-off") es) `shouldEqual` Just "Runs true"
  it "a failed run's page: Failed, the error, what it printed, See every run; its command with Edit and Delete" do
    let f = facts (ownPage true) (Just "own-broken") none
    for' [ "testid=board.ownLast.own-broken", "text=Failed", "testid=board.ownOutput.own-broken", "text=half way\nbroken: no token", "testid=board.ownRuns.own-broken", "testid=board.ownCommand.own-broken", "text=node ~/bin/broken.mjs", "testid=board.ownEdit.own-broken", "testid=board.ownDeleteAsk.own-broken", "testid=board.watcherToggle.own-broken", "testid=board.watcherRun.own-broken" ] \x -> elem x f `shouldEqual` true
  it "a timed-out run's page says Timed out and keeps what it printed before it stopped" do
    let f = facts (ownPage true) (Just "own-slow") none
    for' [ "text=Timed out", "text=What it printed before it stopped", "text=started", "text=A run that takes longer than 30 seconds is stopped and shown as timed out." ] \x -> elem x f `shouldEqual` true
  it "Delete asks first, saying what is lost; the red answer only then" do
    let f = facts (ownPage true) (Just "own-ready") { form: Nothing, deleting: Just "own-ready" }
    for' [ "testid=board.ownDelete.cancel", "testid=board.ownDelete.confirm", "text=Delete watcher" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.ownDelete.confirm" (facts (ownPage true) (Just "own-ready") none) `shouldEqual` false
  it "the form: Add a watcher with name, command, how often and time limit; its check and its body" do
    let f = facts (ownPage true) Nothing { form: Just ownFormNew, deleting: Nothing }
    for' [ "testid=board.ownForm", "testid=board.ownForm.name", "testid=board.ownForm.command", "testid=board.ownForm.every", "testid=board.ownForm.limit", "testid=board.ownForm.save", "text=Add watcher", "href=https://github.com/joshcough/roundhouse/blob/main/docs/own-watchers.md" ] \x -> elem x f `shouldEqual` true
    ownFormCheck ownFormNew `shouldEqual` Just "Give the watcher a name."
    ownFormCheck (ownFormSet "name" "Ready" ownFormNew) `shouldEqual` Just "Type the command it runs."
    let ok = ownFormSet "limit" "30" (ownFormSet "every" "300" (ownFormSet "command" " node x.mjs " (ownFormSet "name" "Ready" ownFormNew)))
    ownFormCheck ok `shouldEqual` Nothing
    stringify (ownFormBody ok) `shouldEqual` """{"name":"Ready","command":"node x.mjs","everySec":300,"timeoutSec":30}"""
  it "the app's board: no Add, no Edit or Delete, says where to change them; the switch is there" do
    let l = facts (ownPage false) Nothing none
    elem "testid=board.ownAdd" l `shouldEqual` false
    elem "text=Watchers of your own are added and changed on the Mac's own board. Here you can switch one on or off." l `shouldEqual` true
    let d = facts (ownPage false) (Just "own-ready") none
    for' [ "testid=board.ownEdit.own-ready", "testid=board.ownDeleteAsk.own-ready", "testid=board.watcherRun.own-ready" ] \x -> elem x d `shouldEqual` false
    for' [ "testid=board.watcherToggle.own-ready", "text=To change its command, open Settings on the Mac's own board. You can switch it on or off here." ] \x -> elem x d `shouldEqual` true
  where
  facts p open ui = htmlFacts (HH.div_ (watchersBody p Nothing open { text: "", error: Nothing } ui now))
  for' xs f = void (traverse f xs)
