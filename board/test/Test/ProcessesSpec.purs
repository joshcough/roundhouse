-- | Story #569, to-do #3347: the Processes list on the Work tab, from the bridge's plain records: one slim line a job, in
-- | plain words; red only for what outlived its job, orange only for what is quiet; Reply and Stop on the opened line; and
-- | a job's own line that says its test waits.
module Test.ProcessesSpec where

import Prelude

import Bridge.Types.Process (Processes, decodeProcesses)
import Bridge.Types.Story (Story, decodeStory)
import Bridge.Types.Todo (Todo)
import Component.ChatHelpers (replyBody, replyChip)
import Component.ProcessesList (Line, View, headline, jobName, lineFor, lineTitle, openKey, openReplies, processLines, replyFor, ofWork, section, sentence, stillOf, stopIds, stopKey, stoppedText, summary, toneOf, within)
import Data.Argonaut.Core (stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, filter, find, mapMaybe, null)
import Data.Either (hush)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), contains)
import Data.Foldable (any)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

now :: Number
now = 1798260000000.0

read :: String -> Processes
read s = fromMaybe { at: 0.0, cleans: false, list: [] } (hush (jsonParser s) >>= decodeProcesses)

-- a1: finished 23 minutes ago, its test is still there under its runner; a2: finished 3 minutes ago; b1: a UI test with its
-- simulator and its wait; b2: a quiet test (its wait is not); b3: two in line; the main session's script; one with no record
some :: Processes
some = read
  """{"at": 1798260000000, "cleans": true, "processes": [
  {"id": "w1", "known": true, "kind": "test", "state": "running", "cmd": "light.sh node --test x.test.mjs", "startedAt": 1798255020000, "job": {"id": "a1", "label": "Pictures", "finished": true, "finishedAt": 1798258620000}, "stopAt": 1798258920000},
  {"id": "hung", "known": true, "kind": "test", "state": "running", "cmd": "node --test /r/x.test.mjs", "parent": "w1", "startedAt": 1798255020000, "quietSince": 1798255080000, "quiet": true, "job": {"id": "a1", "label": "Pictures", "finished": true, "finishedAt": 1798258620000}, "stopAt": 1798258920000},
  {"id": "soon", "known": true, "kind": "test", "state": "running", "cmd": "npm run build", "startedAt": 1798259400000, "job": {"id": "a2", "label": "Icons", "finished": true, "finishedAt": 1798259820000}, "stopAt": 1798260120000},
  {"id": "ui", "known": true, "kind": "test", "state": "running", "cmd": "/r/tools/test.sh one Export", "startedAt": 1798257780000, "cpuAt": 1798259970000, "last": "Test started", "job": {"id": "b1", "label": "Export builder", "story": "me/repo#5"}},
  {"id": "sim-1", "known": true, "kind": "simulator", "state": "running", "cmd": "simulator 1", "parent": "ui", "startedAt": 1798257900000, "job": {"id": "b1", "label": "Export builder", "story": "me/repo#5"}},
  {"id": "wait", "known": true, "kind": "test", "state": "running", "cmd": "/r/tools/waitui.sh", "quiet": true, "quietSince": 1798257900000, "startedAt": 1798257770000, "job": {"id": "b1", "label": "Export builder", "story": "me/repo#5"}},
  {"id": "quiet", "known": true, "kind": "test", "state": "running", "cmd": "npm test", "startedAt": 1798258800000, "quietSince": 1798258980000, "quiet": true, "job": {"id": "b2", "label": "Search", "todos": [7]}},
  {"id": "line2", "known": true, "kind": "test", "state": "waiting", "cmd": "npm run build", "place": 2, "askedAt": 1798259880000, "job": {"id": "b3", "label": "Chat box"}},
  {"id": "line1", "known": true, "kind": "test", "state": "waiting", "cmd": "npm test", "place": 1, "askedAt": 1798259640000, "job": {"id": "b3", "label": "Chat box"}},
  {"id": "main", "known": true, "kind": "test", "state": "running", "cmd": "zsh /tmp/tidy.sh", "startedAt": 1798259940000, "job": {"main": true}},
  {"id": "slot.1", "known": false, "kind": "test", "state": "running", "cmd": "sh -c until grep -q \"BUILD\" b.output && x", "startedAt": 1798259940000, "job": null}]}"""

world :: { stories :: Array Story, todos :: Array Todo }
world = { stories: [], todos: [] }

view :: View
view = { now, told: [], folds: [], open: [], filter: "", stopAsk: Nothing, sending: [], note: Nothing, stories: [], todos: [] }

facts :: View -> Processes -> Array String
facts v ps = htmlFacts (HH.div_ (section v ps))

says :: String -> Array String -> Boolean
says w = any (contains (Pattern w))

lines :: Array Line
lines = processLines some

line :: String -> (Line -> String) -> String
line k f = maybe "no line" f (find (\l -> l.key == k) lines)

spec :: Spec Unit
spec = describe "Processes on the Work tab (story #569)" do
  it "one line a job: what is wrong first, then what runs, then the line; the runner is not said twice" do
    map _.key lines `shouldEqual` [ "job:a1", "job:b2", "job:b1", "job:a2", "one:main", "one:slot.1", "job:b3" ]
    stopIds (Just some) "job:b1" `shouldEqual` [ "ui", "wait", "sim-1" ]
    stopIds (Just some) "job:a1" `shouldEqual` [ "hung" ]
    stopIds (Just some) "one:slot.1" `shouldEqual` [] -- no record: it cannot be stopped from here
  it "each line in plain words" do
    map lineTitle lines `shouldEqual` [ "Test", "Test", "Test on a simulator", "Build", "Script tidy.sh", "Waiting for a build", "Test, 1st in line, 1 more" ]
    lineTitle' [ "xcodebuild -scheme A build" ] `shouldEqual` "Build of the app"
    lineTitle' [ "xcodebuild test -only-testing:AUITests/B" ] `shouldEqual` "Test on a simulator"
    lineTitle' [ "node /r/tools/walk.mjs" ] `shouldEqual` "Test in a browser"
    lineTitle' [ "npm test", "npm run latest" ] `shouldEqual` "Test and the script npm"
    lineTitle' [ "npm test", "node --test a" ] `shouldEqual` "2 tests"
    lineTitle' [ "/x/warm-up/tools/wait-ci.sh" ] `shouldEqual` "Waiting for a result"
  it "a simulator on its own: its own name and the agent that uses it, not the story's title" do
    let
      w = world { stories = mapMaybe (\s -> hush (jsonParser s) >>= decodeStory) [ """{"ref": "me/repo#5", "title": "Export a song"}""" ] }
      alone name = processLines (some { list = map (_ { name = name }) (filter (\p -> p.id == "sim-1") some.list) })
      said name = map (\l -> (replyFor w l).snippet) (alone name)
    map _.title w.stories `shouldEqual` [ "Export a song" ]
    said "Test iPad" `shouldEqual` [ "Simulator Test iPad, for Export builder" ]
    said "" `shouldEqual` [ "Simulator, for Export builder" ]
    line "job:b1" (\l -> (replyFor w l).snippet) `shouldEqual` "Test on a simulator, for Export a song"
  it "red only for what outlived its job and its time, orange only for what went quiet (never a wait)" do
    map (toneOf true now) lines `shouldEqual` [ "red", "orange", "run", "end", "run", "wait", "wait" ]
    map _.text (headline true now lines) `shouldEqual` [ "1 left over", "1 quiet", "3 running", "2 waiting" ]
    map (toneOf false now) (mapMaybe (\k -> find (\l -> l.key == k) lines) [ "job:a2" ]) `shouldEqual` [ "end" ] -- its time is not over yet, whoever cleans
  it "how it stands, in a sentence" do
    line "job:a1" (sentence true now) `shouldEqual` "Its job finished 23m ago and nothing needs it any more. It should have been stopped by now: tap Stop."
    line "job:a2" (sentence true now) `shouldEqual` "Its job finished 3m ago. It is stopped by itself in 2m, unless that job goes on."
    line "job:b2" (sentence true now) `shouldEqual` "Nothing has come from it for 17m, so it is probably stuck. Claude is told; it is not stopped by itself."
    line "job:b1" (sentence true now) `shouldEqual` "Running for 37m. It is busy now."
    line "job:b3" (sentence true now) `shouldEqual` "It has not started: only a few run on this Mac at once. It is the next one. It has waited 6m."
  it "the list is one shut line at every width that says how many and what is wrong; it opens only when he opens it (#3380)" do
    let shut = facts view some
    map (\x -> elem x shut) [ "text=Processes", "text=7", "text=1 left over", "text=1 quiet", "aria-expanded=false" ] `shouldEqual` [ true, true, true, true, true ]
    any (\k -> elem ("testid=ai.agents.process." <> k) shut) (map _.key lines) `shouldEqual` false
    let open = facts (view { folds = [ openKey ] }) some
    map (\k -> elem ("testid=ai.agents.process." <> k) open) (map _.key lines) `shouldEqual` map (const true) lines -- all of them, also a story's
    elem "testid=ai.agents.process.job:b1" (facts (view { filter = "export" }) some) `shouldEqual` true
    null (section view (some { list = [] })) `shouldEqual` true
    -- a quiet test that its story's line says is not said a second time; what is left over always is
    map _.text (summary now [ "b2", "a1" ] some).wrong `shouldEqual` [ "1 left over" ]
    (summary now [] some).all `shouldEqual` "1 left over, 1 quiet, 3 running, 2 waiting"
  it "an opened story lists its own, also those of an agent that finished; none: one quiet line in their place (#3380)" do
    let mine x = map _.key (filter (ofWork x) lines)
    mine { ids: [ "b2" ], story: Nothing, todos: [] } `shouldEqual` [ "job:b2" ]
    mine { ids: [], story: Just "Me/Repo#5", todos: [] } `shouldEqual` [ "job:b1" ]
    mine { ids: [], story: Nothing, todos: [ 7 ] } `shouldEqual` [ "job:b2" ]
    let own v x = htmlFacts (HH.div_ (within v some { place: "ticket:t", named: false } (ofWork x)))
    let f = own (view { open = [ "more:process:job:b1@ticket:t" ] }) { ids: [ "b1" ], story: Nothing, todos: [] }
    map (\x -> elem ("testid=ai.agents." <> x) f) [ "process.job:b1@ticket:t.reply", "process.job:b1@ticket:t.reply.voice", "stop.process:job:b1@ticket:t", "processes.none.ticket:t" ] `shouldEqual` [ true, true, true, false ]
    stopIds (Just some) "job:b1@ticket:t" `shouldEqual` [ "ui", "wait", "sim-1" ]
    elem "testid=ai.agents.processes.none.ticket:t" (own view { ids: [ "nobody" ], story: Nothing, todos: [] }) `shouldEqual` true
    -- opened in its story, it is not opened in the list, and what came of a Stop is said where he pressed it
    elem "testid=ai.agents.process.job:b1.opened" (facts (view { folds = [ openKey ], open = [ "more:process:job:b1@ticket:t" ] }) some) `shouldEqual` false
    let said = view { note = Just { id: "process:job:b1@ticket:t", text: "Stopped." } }
    map (elem "text=Stopped.") [ own said { ids: [ "b1" ], story: Nothing, todos: [] }, facts said some ] `shouldEqual` [ true, false ]
  it "a job that just finished counts what still runs of it, then that it is left over (#3380)" do
    map (stillOf now (Just some)) [ "a2", "a1", "b1" ] `shouldEqual` [ { still: 1, left: 0 }, { still: 0, left: 1 }, { still: 0, left: 0 } ]
  it "opened: the state, the last output, Reply with the microphone, and Stop, which asks first and stops all of it" do
    let open = [ "more:process:job:b1", "more:process:one:slot.1" ]
    let f = facts (view { folds = [ openKey ], open = open }) some
    elem "testid=ai.agents.process.job:b1.last" f `shouldEqual` true
    elem "testid=ai.agents.process.job:b1.reply" f `shouldEqual` true
    elem "testid=ai.agents.process.job:b1.reply.voice" f `shouldEqual` true
    elem "testid=ai.agents.stop.process:job:b1" f `shouldEqual` true
    elem "testid=ai.agents.process.one:slot.1.reply" f `shouldEqual` true -- he can ask about what cannot be stopped
    elem "testid=ai.agents.stop.process:one:slot.1" f `shouldEqual` false
    let asked = facts (view { folds = [ openKey ], open = open, stopAsk = Just "process:job:b1" }) some
    elem "testid=ai.agents.stop.confirm.process:job:b1" asked `shouldEqual` true
    elem "testid=ai.agents.stop.process:job:b1" asked `shouldEqual` true -- it keeps its place, so Reply does not move under the finger
    says "Stop all 3" asked `shouldEqual` true
    elem "testid=ai.agents.processes.note" (facts (view { note = Just { id: "process:job:b1", text: "Stopped." } }) (some { list = [] })) `shouldEqual` true
    stoppedText world (Just some) "job:b1" `shouldEqual` "Stopped: Test on a simulator, for Export builder"
  it "a reply names it: the chip, and what is sent" do
    let r = line "job:b1" (\l -> stringify (replyBody (replyFor world l)))
    r `shouldEqual` """{"kind":"process","process":"ui","snippet":"Test on a simulator, for Export builder"}"""
    line "job:b1" (\l -> fromMaybe "" (replyChip { todos: [], agents: [], changes: [], one: "MR" } (replyFor world l))) `shouldEqual` "Re: Test on a simulator, for Export builder"
    line "one:slot.1" (\l -> (replyFor world l).snippet) `shouldEqual` "Waiting for a build, not known for what"
    map (_.reply.ref) (openReplies world [ "more:process:job:b1" ] (Just some)) `shouldEqual` [ "ui" ]
    line "job:b1" (\l -> stopKey l.key) `shouldEqual` "process:job:b1"
    line "job:b2" (\l -> (jobName world l).ref) `shouldEqual` "To-do #7"
  it "a job's line says that its test waits, its place and how long; nobody else's does" do
    map _.text (lineFor now (Just some) "b3") `shouldEqual` Just "1st in line"
    map _.spoken (lineFor now (Just some) "b3") `shouldEqual` Just "In line for a test: 1st · waiting 6m"
    map _.text (lineFor now (Just some) "b2") `shouldEqual` Just "Test quiet 17m"
    lineFor now (Just some) "b1" `shouldEqual` Nothing -- its wait is quiet by nature
    lineFor now Nothing "b2" `shouldEqual` Nothing
  where
  lineTitle' cmds = case processLines (some { list = map (\c -> (blank { id = c, cmd = c })) cmds }) of
    [ l ] -> lineTitle l
    _ -> "not one line"
  blank = fromMaybe { id: "", known: true, kind: "test", state: "running", cmd: "", name: "", place: Nothing, askedAt: Nothing, startedAt: Just now, outAt: Nothing, cpuAt: Nothing, last: "", quietSince: Nothing, quiet: false, parent: Nothing, job: Nothing, sure: "", stopAt: Nothing } (find (\p -> p.id == "ui") some.list)
