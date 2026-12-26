-- | Story #569: the Processes list on the Work tab, from the bridge's plain records: what hangs or was left over is said
-- | first, whose job it is and whether that job is finished, the place in line, Stop with its question, and a job's own
-- | line that says its test waits.
module Test.ProcessesSpec where

import Prelude

import Bridge.Types.Process (Processes, decodeProcesses)
import Component.ProcessesList (View, bit, headline, lineFor, section, shownProcesses, stoppedText, trouble)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, null, take)
import Data.Either (hush)
import Data.Maybe (Maybe(..), fromMaybe)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

now :: Number
now = 1798260000000.0

read :: String -> Processes
read s = fromMaybe { at: 0.0, cleans: false, list: [] } (hush (jsonParser s) >>= decodeProcesses)

-- a finished job's hung test under its runner, a running job's quiet one, a calm one, two in line, one with no record
some :: Processes
some = read
  """{"at": 1798260000000, "cleans": true, "processes": [
  {"id": "w1", "known": true, "kind": "test", "state": "running", "cmd": "light.sh node walk.mjs", "startedAt": 1798255020000, "job": {"id": "a1", "label": "Pictures", "finished": true, "finishedAt": 1798259760000}, "sure": "sure"},
  {"id": "calm", "known": true, "kind": "test", "state": "running", "cmd": "node --test /x/y/tests/a.test.mjs", "startedAt": 1798259760000, "job": {"id": "b2", "label": "Chat box", "todos": [7], "finished": false}, "by": "worktree", "sure": "likely"},
  {"id": "wait2", "known": true, "kind": "test", "state": "waiting", "cmd": "npm test", "place": 2, "askedAt": 1798259880000, "job": {"main": true}, "sure": "sure"},
  {"id": "wait1", "known": true, "kind": "test", "state": "waiting", "cmd": "npm run build", "place": 1, "askedAt": 1798259640000, "job": {"id": "b2", "label": "Chat box", "finished": false}, "sure": "sure"},
  {"id": "quiet", "known": true, "kind": "test", "state": "running", "cmd": "sleep 1", "startedAt": 1798258800000, "quietSince": 1798258980000, "quiet": true, "job": {"id": "c3", "label": "Search", "story": "me/repo#5", "finished": false}, "sure": "sure"},
  {"id": "hung", "known": true, "kind": "test", "state": "running", "cmd": "node /r/wt/x/walk.mjs", "parent": "w1", "slot": "small.1", "startedAt": 1798255020000, "quietSince": 1798255080000, "quiet": true, "job": {"id": "a1", "label": "Pictures", "finished": true, "finishedAt": 1798259760000}, "sure": "sure", "stopAt": 1798260060000},
  {"id": "slot.1", "known": false, "kind": "test", "state": "running", "cmd": "make x", "startedAt": 1798259940000, "job": null}]}"""

view :: View
view = { now, more: false, filter: "", stopAsk: Nothing, sending: [], note: Nothing }

facts :: View -> Processes -> Array String
facts v ps = htmlFacts (HH.div_ (section v ps))

spec :: Spec Unit
spec = describe "Processes on the Work tab (story #569)" do
  it "what was left over first, then the quiet one, the running ones and the line in order; a runner is not said twice" do
    map _.id (shownProcesses some) `shouldEqual` [ "hung", "quiet", "calm", "slot.1", "wait1", "wait2" ]
    trouble (shownProcesses some) `shouldEqual` true
    headline (shownProcesses some) `shouldEqual` "1 left over · 1 quiet"
  it "says when nothing hangs, and when nothing runs" do
    let calm = some { list = [ { id: "a", known: true, kind: "test", state: "running", cmd: "x", place: Nothing, askedAt: Nothing, startedAt: Just now, quietSince: Nothing, quiet: false, parent: Nothing, job: Nothing, sure: "", stopAt: Nothing } ] }
    headline (shownProcesses calm) `shouldEqual` "1 running · nothing hangs"
    headline [] `shouldEqual` "nothing is running"
    null (section view (some { list = [] })) `shouldEqual` true
  it "each row's words" do
    map (bit true now) (shownProcesses some) `shouldEqual`
      [ { title: "node walk.mjs", tone: "bad", status: "Left over · running 1h 23m", about: "Pictures", ref: "", note: "Its job finished 4m ago. Stops by itself in 1m." }
      , { title: "sleep 1", tone: "warn", status: "Quiet for 17m", about: "Search", ref: "Story repo#5", note: "No output, no activity: probably stuck." }
      , { title: "node --test a.test.mjs", tone: "ok", status: "Running 4m", about: "Chat box", ref: "To-do #7", note: "By its folder." }
      , { title: "make x", tone: "ok", status: "Running 1m", about: "Job not known", ref: "", note: "" }
      , { title: "npm run build", tone: "wait", status: "1st in line · waiting 6m", about: "Chat box", ref: "", note: "" }
      , { title: "npm test", tone: "wait", status: "2nd in line · waiting 2m", about: "Claude's main session", ref: "", note: "" }
      ]
  it "with the cleanup off, nothing promises to stop by itself" do
    map (\p -> (bit false now p).note) (take 1 (shownProcesses some)) `shouldEqual` [ "Its job finished 4m ago." ]
  it "Stop on what has a record only; it asks first; what came of it is said when the row is gone" do
    let f = facts view some
    elem "testid=ai.agents.stop.process:hung" f `shouldEqual` true
    elem "testid=ai.agents.stop.process:slot.1" f `shouldEqual` false
    elem "testid=ai.agents.stop.process:calm" f `shouldEqual` false -- folded while something hangs
    elem "testid=ai.agents.stop.process:calm" (facts (view { more = true }) some) `shouldEqual` true
    let asked = facts (view { stopAsk = Just "process:hung" }) some
    elem "testid=ai.agents.stop.confirm.process:hung" asked `shouldEqual` true
    elem "testid=ai.agents.stop.process:hung" asked `shouldEqual` false
    elem "testid=ai.agents.processes.note" (facts (view { note = Just { id: "process:hung", text: "Stopped." } }) (some { list = [] })) `shouldEqual` true
  it "a job's line says that its test waits, its place and how long; nobody else's does" do
    map _.text (lineFor now (Just some) "b2") `shouldEqual` Just "1st in line"
    map _.spoken (lineFor now (Just some) "b2") `shouldEqual` Just "In line for a test: 1st · waiting 6m"
    map _.text (lineFor now (Just some) "c3") `shouldEqual` Just "Test quiet 17m" -- the worst first
    stoppedText (Just some) "hung" `shouldEqual` "Stopped: Pictures · node walk.mjs"
    lineFor now (Just some) "zz" `shouldEqual` Nothing
    lineFor now Nothing "b2" `shouldEqual` Nothing
