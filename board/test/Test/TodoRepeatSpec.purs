-- | Recurring to-dos (story #324): a recurring row shows a "repeats" chip with its next time (or "paused", "due since"),
-- | has no tick box while it is not due, and its opened detail has Pause or Resume and Delete… (which asks first, the
-- | style guide's Destructive button only as the confirming answer). A finished run is a done row with a plain mark and
-- | a "Run n · <time>" chip that jumps to the recurring row.
module Test.TodoRepeatSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (repeatTodo)
import Bridge.Types.Todo (Todo, canTick, decodeTodo, repeatWords, runWords)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), chipsOf, noFilter)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Core (fromObject, stringify)
import Data.Array (any, elem)
import Data.String (Pattern(..), contains)
import Data.Either (Either(..))
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

todo :: String -> Maybe Todo
todo s = parse s >>= decodeTodo

armed :: Maybe Todo
armed = todo """{"id": 31, "title": "Look at last night's CI", "kind": "for-claude", "detail": "d", "tab": "forClaude", "blocked": true, "notBefore": 5000, "repeat": {"text": "daily 07:00", "next": 5000, "runs": 2}, "waits": [{"notBefore": 5000, "label": "next Dec 19 07:00"}], "chips": [{"kind": "repeat", "id": "31", "role": "repeats", "text": "daily 07:00 · next Dec 19 07:00", "tone": "plain"}], "actions": ["delete", "foryou", "later", "pause", "drop"]}"""

paused :: Maybe Todo
paused = todo """{"id": 33, "title": "Weekly deps", "kind": "for-you", "detail": "d", "tab": "forYou", "blocked": true, "notBefore": 9000, "repeat": {"text": "mon 09:00", "paused": true, "runs": 0}, "chips": [{"kind": "repeat", "id": "33", "role": "repeats", "text": "mon 09:00 · paused", "tone": "plain"}], "actions": ["delete", "later", "resume", "drop"]}"""

due :: Maybe Todo
due = todo """{"id": 32, "title": "Morning summary", "kind": "for-claude", "detail": "d", "tab": "forClaude", "repeat": {"text": "24h", "due": 900, "runs": 1}, "chips": [{"kind": "repeat", "id": "32", "role": "repeats", "text": "24h · due since Dec 18 07:00", "tone": "plain"}], "actions": ["done", "delete", "foryou", "later", "pause", "drop"]}"""

run :: Maybe Todo
run = todo """{"id": 34, "title": "Look at last night's CI", "kind": "for-claude", "done": true, "doneAt": 900, "doneNote": "Run 2 of #31 · daily 07:00 · Dec 13 07:12", "tab": "done", "runOf": {"todo": 31, "n": 2, "text": "Run 2 · Dec 13 07:12"}, "actions": ["delete"]}"""

facts :: Tab -> Maybe Todo -> Array Int -> Maybe Int -> Array String
facts tab t open dropAsk = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos: fromMaybe [] (pure <$> t), tab, folded: false, filter: "", now: 1000.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk, held: [], groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

spec :: Spec Unit
spec = describe "recurring to-dos (story #324)" do
  it "decodes the schedule and a run's link; an ordinary row has neither" do
    map (map _.text <<< _.repeat) armed `shouldEqual` Just (Just "daily 07:00")
    map (map _.paused <<< _.repeat) paused `shouldEqual` Just (Just true)
    map (map _.text <<< _.runOf) run `shouldEqual` Just (Just "Run 2 · Dec 13 07:12")
    map (\t -> map _.role (chipsOf 1800000000000.0 t)) armed `shouldEqual` Just [ "repeats" ]
  it "the repeats chip says the schedule and its next time (or paused), with the word repeats" do
    let f = facts ForClaude armed [] Nothing
    elem ("text=" <> repeatWords "daily 07:00" 5000.0 0.0 false 1000.0) f `shouldEqual` true -- #2167: the next time in the device's zone, not the served words
    elem "text=repeats " f `shouldEqual` true
    elem "text=waits on " f `shouldEqual` false
    elem "text=mon 09:00 · paused" (facts ForYou paused [] Nothing) `shouldEqual` true
  it "closed: Repeats · next on its own line (Paused in its place), in Comes back later, never Blocked (UI review)" do
    let f = facts ForClaude armed [] Nothing
    any (contains (Pattern "text=Repeats · next ")) f `shouldEqual` true
    elem "testid=ai.todos.repeats.31" f `shouldEqual` true
    elem "testid=ai.todos.repeats.31" (facts ForClaude armed [ 31 ] Nothing) `shouldEqual` false
    elem "testid=ai.todos.waiting" f `shouldEqual` true
    elem "testid=ai.todos.blocked" f `shouldEqual` false
    elem "text=Paused" (facts ForYou paused [] Nothing) `shouldEqual` true
    elem "text=Repeats · due now" (facts ForClaude due [] Nothing) `shouldEqual` true
  it "not due: a disabled box (no tick); due: the usual tick box" do
    map canTick armed `shouldEqual` Just false
    map canTick due `shouldEqual` Just true
    elem "testid=ai.todos.done.31" (facts ForClaude armed [] Nothing) `shouldEqual` true
    elem "text=?" (facts ForClaude armed [] Nothing) `shouldEqual` false
  it "opened: Pause on a running schedule, Resume on a paused one, and Delete… that asks first" do
    let f = facts ForClaude armed [ 31 ] Nothing
    elem "testid=ai.todos.info.pause.31" f `shouldEqual` true
    elem "testid=ai.todos.info.resume.31" f `shouldEqual` false
    elem "testid=ai.todos.info.drop-ask.31" f `shouldEqual` true
    elem "testid=ai.todos.drop.confirm.31" f `shouldEqual` false
    elem "testid=ai.todos.info.repeat.31" f `shouldEqual` true
    let pf = facts ForYou paused [ 33 ] Nothing
    elem "testid=ai.todos.info.resume.33" pf `shouldEqual` true
    elem "testid=ai.todos.info.pause.33" pf `shouldEqual` false
    let ask = facts ForClaude armed [ 31 ] (Just 31)
    elem "testid=ai.todos.drop.ask.31" ask `shouldEqual` true
    elem "testid=ai.todos.drop.cancel.31" ask `shouldEqual` true
    elem "testid=ai.todos.drop.confirm.31" ask `shouldEqual` true
    elem "testid=ai.todos.info.drop-ask.31" ask `shouldEqual` false
  it "a finished run: a plain mark and its Run n · time on a line of its own closed; opened, the chip to its row" do
    let f = facts Done run [] Nothing
    elem "testid=ai.todos.runmark.34" f `shouldEqual` true
    elem "testid=ai.todos.runline.34" f `shouldEqual` true
    elem "testid=ai.todos.runof.34" f `shouldEqual` false
    elem ("text=" <> runWords 2 900.0 1000.0) f `shouldEqual` true -- #2167: at its doneAt, in the device's zone
    let o = facts Done run [ 34 ] Nothing
    elem "testid=ai.todos.runof.34" o `shouldEqual` true
    elem "testid=ai.todos.runline.34" o `shouldEqual` false
  it "Pause, Resume and Delete post exactly {action: pause | resume | drop}" do
    let Tuple _ w = runMock (world [ Tuple "action" (Right (fromObject O.empty)) ]) (repeatTodo 31 "pause" *> repeatTodo 31 "resume" *> repeatTodo 31 "drop")
    map stringify w.posted `shouldEqual` [ """{"action":"pause"}""", """{"action":"resume"}""", """{"action":"drop"}""" ]
