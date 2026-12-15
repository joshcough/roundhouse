-- | A watcher's card (to-do #710): GET /v1/watchers/<id> decodes; the card says what it watches, when it runs next and
-- | what it will check, Run now on the Mac's board only, the CI watcher's failures with whether a worker is on each, and
-- | its passes newest first with each action's to-do (a link when the board holds it) and its link out.
module Test.WatcherCardSpec where

import Prelude

import Bridge.Types.Watcher (WatcherCard, decodeWatcherCard)
import Component.WatcherCard (didTone, passHead, sheet, workText)
import Data.Array (elem, length)
import Data.Foldable (traverse_)
import Data.Maybe (Maybe(..))
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

now :: Number
now = 1800000000000.0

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
  it "says whether a worker is on a failure" do
    workText "ci" Nothing `shouldEqual` "No agent on it yet"
    workText "ci" (Just { agent: "w1", label: "Fix app CI", state: Just "running", st: Nothing }) `shouldEqual` "Agent on it: Fix app CI (running)"
    workText "ci" (Just { agent: "w1", label: "Fix app CI", state: Just "failed", st: Nothing }) `shouldEqual` "Agent Fix app CI ended: failed"
    didTone "filed" `shouldEqual` "warn"
    didTone "merged" `shouldEqual` "ok"
  it "a pass's head: its time, how long ago, how long it took" do
    passHead 0.0 now { at: now - 120000.0, startedAt: Just (now - 125000.0), ok: true, checked: Nothing, found: Nothing, actions: [], more: 0, error: Nothing, interrupted: false } `shouldEqual` "7:58 AM · 2m ago · took 5 s"
  it "draws it: what it watches, next run and check, Run now, the failures with who is on them, each pass's words and links" do
    let f = facts true
    for' [ "testid=board.watcherCard", "text=GitHub Actions runs that fail become For Claude to-dos", "text=the repos of me, every branch", "testid=board.watcherCard.run", "text=Failures now",
      "text=Agent on it: Fix app CI (running)", "text=No agent on it yet", "text=4 repos watched, 2 read (60 runs)", "text=2 workflows red in me/app", "text=gh: HTTP 401", "text=Interrupted", "text=and 3 more",
      "testid=board.watcherCard.todo.41", "text=#41" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.watcherCard.todo.9" f `shouldEqual` false -- not on this board: named, not linked
  it "the app's board: no Run now" do
    let f = facts false
    elem "testid=board.watcherCard.run" f `shouldEqual` false
    elem "text=Run now is on the Mac's board." f `shouldEqual` true
  it "while it loads, or when the bridge is older" do
    elem "text=Reading…" (htmlFacts (sheet (props Nothing Nothing))) `shouldEqual` true
    elem "text=this bridge is older" (htmlFacts (sheet (props Nothing (Just "this bridge is older")))) `shouldEqual` true
  where
  props card error = { id: "ci", label: "CI failures", card, error, now, tz: 0.0, known: [ 41, 42 ] }
  facts editable = htmlFacts (HH.div_ [ sheet (props (ciCard editable) Nothing) ])
  for' xs g = traverse_ g xs
