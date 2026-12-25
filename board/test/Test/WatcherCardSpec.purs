-- | A watcher's card (to-do #710): GET /v1/watchers/<id> decodes; the card says what it watches, when it runs next and
-- | what it will check, Run now on the Mac's board only, the CI watcher's failures with whether a worker is on each, and
-- | its passes newest first with each action's to-do (a link when the board holds it) and its link out. The passes are a
-- | table of one-line rows (msg #890): the newest open, the rest folded, a failed or notable one marked.
module Test.WatcherCardSpec where

import Prelude

import Bridge.Types.Watcher (WatcherCard, decodeWatcherCard)
import Component.WatcherCard (didTone, elapsedText, limitText, outputNote, passHead, passMark, passStatus, passSummary, runHint, runStatusText, sheet, workText)
import Data.Array (elem, length)
import Bridge.Types.Watcher (WatcherPass)
import Component.Action (Action)
import Data.Foldable (traverse_)
import Data.Maybe (Maybe(..))
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

foreign import openFolds :: forall w. HH.HTML w Action -> Array Boolean

now :: Number
now = 1800000000000.0

-- | An ok pass that did these (each a `did`), with `more` left out.
pass :: Array String -> Int -> WatcherPass
pass dids more = { at: now, startedAt: Nothing, ok: true, checked: Nothing, found: Nothing, actions: map (\did -> { did, text: "x", todo: Nothing, url: Nothing }) dids, more, error: Nothing, interrupted: false, output: Nothing, cut: false, timedOut: false }

ciCard :: Boolean -> Maybe WatcherCard
ciCard editable = parse body >>= decodeWatcherCard
  where
  body =
    """{"watcher": {"id": "ci", "label": "CI failures", "at": 1799999820000, "everySec": 300, "nextAt": 1800000120000, "state": "ok", "by": "bridge", "on": true},
    "about": "GitHub Actions runs that fail become For Claude to-dos", "next": "the repos of me, every branch",
    "passes": [
      {"at": 1799999820000, "startedAt": 1799999815000, "ok": true, "checked": "4 repos watched, 2 read (60 runs)", "found": "2 workflows red in me/app",
       "actions": [{"did": "filed", "text": "CI failed: me/app CI on main", "todo": 41, "url": "https://github.com/me/app/actions/runs/1"}, {"did": "ticked", "text": "CI failed: me/web lint on b", "todo": 9}], "more": 3},
      {"at": 1799999520000, "ok": false, "error": "gh: HTTP 401"},
      {"at": 1799999220000, "ok": false, "interrupted": true}],
    "open": [41, 42],
    "todos": {"41": {"id": 41, "title": "CI failed: me/app CI on main", "done": false, "kind": "for-claude", "url": "https://github.com/me/app/actions/runs/1", "work": {"agent": "w1", "label": "Fix app CI", "state": "running"}},
              "42": {"id": 42, "title": "CI failed: me/app deploy on main", "done": false, "kind": "for-claude"},
              "9": {"id": 9, "title": "CI failed: me/web lint on b", "done": true, "kind": "for-claude"}},
    "editable": """ <> (if editable then "true" else "false") <> "}"

spec :: Spec Unit
spec = describe "a watcher's card (to-do #710)" do
  it "decodes the card: its passes newest first, the to-dos it names, the open ones" do
    map (\c -> { passes: length c.passes, open: c.open, todos: map _.id c.todos, about: c.about }) (ciCard true) `shouldEqual` Just { passes: 3, open: [ 41, 42 ], todos: [ 9, 41, 42 ], about: "GitHub Actions runs that fail become For Claude to-dos" }
    map (\c -> map _.ok c.passes) (ciCard true) `shouldEqual` Just [ true, false, false ]
  it "thin bridge M8: the card's words are made here from its served settings (views/watchers.mjs); none served: an outside job's own words" do
    let
      card s = parse s >>= decodeWatcherCard <#> \c -> { about: c.about, next: c.next }
      w id = "{\"watcher\": {\"id\": \"" <> id <> "\", \"label\": \"x\", \"everySec\": 300, \"nextAt\": 1800000120000, \"state\": \"ok\", \"by\": \"bridge\", \"on\": true}, \"passes\": [], \"open\": [], \"todos\": {}"
    card (w "ci" <> """, "settings": {"on": true, "owners": ["me", "org"], "repos": ["x/y"], "branches": "default", "exclude": []}}""") `shouldEqual`
      Just { about: "GitHub Actions runs that fail become For Claude to-dos; each ticks itself when its workflow is green again", next: "the repos of me, org and x/y, default branch only: the runs of repos pushed in the last day, with a red run, or not read for an hour" }
    (card (w "issues" <> """, "settings": {"on": true, "sources": {"github": 1, "gitlab": 0, "plans": 2, "jira": true}}}""") <#> _.next) `shouldEqual` Just "1 GitHub repo, 2 plans folders, Jira"
    (card (w "live-merge" <> "}") <#> _.next) `shouldEqual` Just "every branch recorded in live: its PR's state and checks"
    (card (w "nightly-x" <> "}") <#> _.about) `shouldEqual` Just "A job outside the bridge that reports each of its passes here"
  it "says whether a worker is on a failure" do
    workText "ci" Nothing `shouldEqual` "No agent on it yet"
    workText "ci" (Just { agent: "w1", label: "Fix app CI", state: Just "running", st: Nothing }) `shouldEqual` "Agent on it: Fix app CI (running)"
    workText "ci" (Just { agent: "w1", label: "Fix app CI", state: Just "failed", st: Nothing }) `shouldEqual` "Agent Fix app CI ended: failed"
    didTone "filed" `shouldEqual` "warn"
    didTone "merged" `shouldEqual` "ok"
  it "a pass's head: its time, how long ago, how long it took" do
    passHead 0.0 now { at: now - 120000.0, startedAt: Just (now - 125000.0), ok: true, checked: Nothing, found: Nothing, actions: [], more: 0, error: Nothing, interrupted: false, output: Nothing, cut: false, timedOut: false } `shouldEqual` "7:58 AM · 2m ago · took 5 s"
  it "draws it: what it watches, next run and check, Run now, the failures with who is on them, each pass's words and links" do
    let f = facts true
    for' [ "testid=board.watcherCard", "text=GitHub Actions runs that fail become For Claude to-dos", "text=the repos of me, every branch", "testid=board.watcherCard.run", "text=Failures now",
      "text=Agent on it: Fix app CI (running)", "text=No agent on it yet", "text=4 repos watched, 2 read (60 runs)", "text=2 workflows red in me/app", "text=gh: HTTP 401", "text=Interrupted", "text=and 3 more",
      "testid=board.watcherCard.todo.41", "text=#41" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.watcherCard.todo.9" f `shouldEqual` false -- not on this board: named, not linked
  it "a pass in one line: what it did counted by kind, its error, or nothing new" do
    passSummary (pass [] 0) `shouldEqual` "nothing new"
    passSummary (pass [ "new", "updated", "new", "closed", "new" ] 0) `shouldEqual` "3 new, 1 updated, 1 closed"
    passSummary (pass [ "filed", "ticked" ] 3) `shouldEqual` "1 filed, 1 ticked, +3 more"
    passSummary ((pass [] 0) { ok = false, error = Just "gh: HTTP 401" }) `shouldEqual` "gh: HTTP 401"
    passSummary ((pass [] 0) { ok = false }) `shouldEqual` "failed"
    passSummary ((pass [] 0) { ok = false, interrupted = true }) `shouldEqual` "stopped by a bridge restart"
    map (\x -> (passStatus x).words) [ pass [] 0, (pass [] 0) { ok = false }, (pass [] 0) { ok = false, interrupted = true } ] `shouldEqual` [ "OK", "Failed", "Interrupted" ]
  it "a row is marked when the pass failed (red) or did something that wants a look (amber); a routine one is not" do
    passMark (pass [] 0) `shouldEqual` Nothing
    passMark (pass [ "new", "updated", "merged", "ticked" ] 0) `shouldEqual` Nothing
    passMark (pass [ "ticked", "filed" ] 0) `shouldEqual` Just "warn"
    passMark (pass [ "reopened" ] 0) `shouldEqual` Just "warn"
    passMark ((pass [] 0) { ok = false, interrupted = true }) `shouldEqual` Just "warn"
    passMark ((pass [] 0) { ok = false, error = Just "gh: HTTP 401" }) `shouldEqual` Just "bad"
    passMark ((pass [ "filed" ] 0) { ok = false }) `shouldEqual` Just "bad"
  it "the passes are a table: a row each with its one line, the newest open and the rest folded, the marked ones marked" do
    let f = facts true
    openFolds (HH.div_ [ sheet Nothing (props (ciCard true) Nothing) ]) `shouldEqual` [ true, false, false ]
    for' [ "testid=board.watcherCard.pass.0", "testid=board.watcherCard.passRow.1", "testid=board.watcherCard.passRow.2", "text=Status", "text=Result", "text=1 filed, 1 ticked, +3 more", "text=stopped by a bridge restart", "text=7:57 AM · 3m ago", "text=5 s",
      "testid=board.watcherCard.passMark.0", "testid=board.watcherCard.passMark.1", "testid=board.watcherCard.passMark.2" ] \x -> elem x f `shouldEqual` true
    -- a card whose passes all went fine and did nothing notable: no mark on any row
    let quiet = htmlFacts (HH.div_ [ sheet Nothing (props (map (\c -> c { passes = [ pass [ "new", "updated" ] 0, (pass [] 0) { at = now - 300000.0 } ] }) (ciCard true)) Nothing) ])
    elem "text=1 new, 1 updated" quiet `shouldEqual` true
    elem "text=nothing new" quiet `shouldEqual` true
    elem "testid=board.watcherCard.passMark.0" quiet `shouldEqual` false
    elem "testid=board.watcherCard.passMark.1" quiet `shouldEqual` false
  it "the app's board: no Run now" do
    let f = facts false
    elem "testid=board.watcherCard.run" f `shouldEqual` false
    elem "text=Run now is on the Mac's board." f `shouldEqual` true
  it "story #197: while a pass runs, its time and output so far, and a status where Run now was (never a button)" do
    let
      running = map (\c -> c { watcher = c.watcher { state = "running" }, limitSec = Just 600.0, live = Just { startedAt: now - 102000.0, elapsedMs: 100000.0, limitSec: 600.0, output: "reading me/app\ngh: token [redacted]\n", cut: true } }) (ciCard true)
      f = htmlFacts (HH.div_ [ sheet Nothing ((props running Nothing) { now = now + 2000.0 }) ])
    for' [ "testid=board.watcherCard.running", "text=Running now", "text=for 1 min 42 s · stopped if it runs past 10 min", "testid=board.watcherCard.live", "text=Output so far", "text=Earlier lines are not shown; these are the newest." ] \x -> elem x f `shouldEqual` true
    elem "testid=board.watcherCard.run" f `shouldEqual` false
    -- nothing printed yet; the app's board shows the run too (read only)
    let quiet = htmlFacts (HH.div_ [ sheet Nothing (props (map (\c -> c { editable = false, watcher = c.watcher { state = "running" }, live = Just { startedAt: now, elapsedMs: 3000.0, limitSec: 120.0, output: "", cut: false } }) (ciCard false)) Nothing) ])
    for' [ "text=Nothing printed yet.", "text=for 3 s · stopped if it runs past 2 min", "testid=board.watcherCard.running" ] \x -> elem x quiet `shouldEqual` true
  it "story #197: idle, Run now says what it does; a kept run shows its output; a run past its limit reads Stopped" do
    let
      idle = htmlFacts (HH.div_ [ sheet Nothing (props (map (\c -> c { limitSec = Just 600.0, passes = [ (pass [] 0) { output = Just "all green\n" }, (pass [] 0) { at = now - 60000.0 } ] }) (ciCard true)) Nothing) ])
    for' [ "testid=board.watcherCard.run", "text=Runs once now, without waiting for the next run. A run is stopped if it goes past 10 min.", "testid=board.watcherCard.output.0", "text=all green\n", "testid=board.watcherCard.noOutput.1" ] \x -> elem x idle `shouldEqual` true
    runHint Nothing `shouldEqual` "Runs once now, without waiting for the next run."
    outputNote 5 6 `shouldEqual` "Output is kept for the newest 5 runs only."
    let stopped = (pass [] 0) { ok = false, timedOut = true, error = Just "ran past its 10 min time limit and was stopped" }
    (passStatus stopped).words `shouldEqual` "Timed out"
    passSummary stopped `shouldEqual` "ran past its time limit and was stopped"
    passMark stopped `shouldEqual` Just "bad"
    map elapsedText [ 0.0, 42999.0, 65000.0, 3725000.0 ] `shouldEqual` [ "0 s", "42 s", "1 min 05 s", "1 h 02 min" ]
    map limitText [ 45.0, 600.0 ] `shouldEqual` [ "45 s", "10 min" ]
    runStatusText Nothing Nothing `shouldEqual` ""
  it "while it loads, or when the bridge is older" do
    elem "text=Reading…" (htmlFacts (sheet Nothing (props Nothing Nothing))) `shouldEqual` true
    elem "text=this bridge is older" (htmlFacts (sheet Nothing (props Nothing (Just "this bridge is older")))) `shouldEqual` true
  where
  props card error = { id: "ci", label: "CI failures", card, error, now, tz: 0.0, known: [ 41, 42 ], loadedAt: now }
  facts editable = htmlFacts (HH.div_ [ sheet Nothing (props (ciCard editable) Nothing) ])
  for' xs g = traverse_ g xs
