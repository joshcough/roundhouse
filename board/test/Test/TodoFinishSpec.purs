-- | Finishing a to-do (to-do #2475): a row his own tick moves out of the tab on screen (the last step closes it, the
-- | next step is Claude's, its own box) is held where it was, saying where it goes, with an Undo, until he has moved on:
-- | while the pointer or the keyboard is on the list it stays; 5 s after, it goes. The real page: board/tools/finish.mjs.
module Test.TodoFinishSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Refs (noRefs)
import Component.TodosHelpers (Held, Tab(..), heldLines, holdMs, holdOf, holdRows, holdsTick, noFilter, tabOf)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, elem, filter, find)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

steps :: String
steps = """"steps": ["Open the page", "Pick the slot", "Pay"], "stepTicks": true, "actions": ["done", "delete"]"""

-- Needs you: #1, #2 (two of three steps ticked), #3; Done already holds #9
open2 :: Maybe Todo
open2 = row ("""{"id": 2, "title": "Renew the booking", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "stepState": [{"done": true, "tell": false}, {"done": true, "tell": false}, {"done": false, "tell": false}], """ <> steps <> "}")

-- the bridge's row after the last tick: done, on Done, served after the open rows
done2 :: Maybe Todo
done2 = row ("""{"id": 2, "title": "Renew the booking", "kind": "for-you", "created": 1, "done": true, "tab": "done", "stepState": [{"done": true, "tell": false}, {"done": true, "tell": false}, {"done": true, "tell": false}], """ <> steps <> "}")

-- the bridge's row when the step he ticked hands it to Claude
claude2 :: Maybe Todo
claude2 = row ("""{"id": 2, "title": "Renew the booking", "kind": "for-you", "created": 1, "done": false, "tab": "forClaude", """ <> steps <> "}")

other :: Int -> String -> Maybe Todo
other id tab = row ("""{"id": """ <> show id <> """, "title": "Row """ <> show id <> """", "kind": "for-you", "created": 1, "done": """ <> (if tab == "done" then "true" else "false") <> """, "tab": """" <> tab <> """", "actions": ["done"]}""")

before :: Array Todo
before = catMaybes [ other 1 "forYou", open2, other 3 "forYou", other 9 "done" ]

-- the poll after the tick: #2 has moved behind the open rows
after :: Maybe Todo -> Array Todo
after t = catMaybes [ other 1 "forYou", other 3 "forYou", t, other 9 "done" ]

hold :: Array Held
hold = catMaybes [ open2 <#> \t -> holdOf 1000.0 (Just 3) t before ]

ids :: Tab -> Array Todo -> Array Int
ids tab ts = map _.id (filter (\t -> tabOf t == tab) ts)

facts :: Array Todo -> Array { id :: Int, text :: String, touch :: String } -> Array Int -> Array String
facts todos held open = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos, tab: ForYou, folded: false, filter: "", now: 0.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held, groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

spec :: Spec Unit
spec = describe "finishing a to-do: the card stays until he has moved on (to-do #2475)" do
  it "the hold remembers the tab the row was in, the rows after it, the step he ticked and that it was open" do
    map (\h -> { id: h.id, from: h.from == ForYou, after: h.after, step: h.step, wasDone: h.wasDone }) hold `shouldEqual` [ { id: 2, from: true, after: [ 3, 9 ], step: Just 3, wasDone: false } ]
  it "the last tick closed it: the row is still in Needs you, between the rows it was between, and not yet on Done" do
    let drawn = holdRows hold (after done2)
    ids ForYou drawn `shouldEqual` [ 1, 2, 3 ]
    ids Done drawn `shouldEqual` [ 9 ]
    map _.done (find (\t -> t.id == 2) drawn) `shouldEqual` Just true
  it "without a hold the same list has lost it from Needs you (what he saw before)" do
    ids ForYou (after done2) `shouldEqual` [ 1, 3 ]
  it "the row after it has gone too: it keeps its place before the next row that is still there, or goes last" do
    ids ForYou (holdRows hold (catMaybes [ other 1 "forYou", done2, other 9 "done" ])) `shouldEqual` [ 1, 2 ]
    map _.id (holdRows hold (catMaybes [ other 1 "forYou", done2 ])) `shouldEqual` [ 1, 2 ]
  it "the card says what happened and where it goes; a row handed to Claude says so" do
    heldLines hold (after done2) `shouldEqual` [ { id: 2, text: "Done. It stays here until you leave this list, then moves to Done.", touch: "Done. It moves to Done a few seconds after your last touch on this list." } ]
    map _.text (heldLines hold (after claude2)) `shouldEqual` [ "Claude's move now. It stays here until you leave this list, then moves to Claude's work." ]
    ids ForYou (holdRows hold (after claude2)) `shouldEqual` [ 1, 2, 3 ]
  it "Undo put it back (the row is in its tab again): the bridge's list as it is, and no line" do
    map _.id (holdRows hold before) `shouldEqual` [ 1, 2, 3, 9 ]
    heldLines hold before `shouldEqual` []
  it "it stays while the pointer or the keyboard is on the list, however long; each second starts the 5 s again" do
    let r = holdsTick true 60000.0 hold
    map _.id r.go `shouldEqual` []
    map _.at r.stay `shouldEqual` [ 60000.0 ]
  it "the list let go: it stays until 5 s after, then goes" do
    map _.id (holdsTick false (1000.0 + holdMs - 1.0) hold).go `shouldEqual` []
    map _.id (holdsTick false (1000.0 + holdMs - 1.0) hold).stay `shouldEqual` [ 2 ]
    map _.id (holdsTick false (1000.0 + holdMs) hold).go `shouldEqual` [ 2 ]
    holdMs `shouldEqual` 5000.0
  it "the held card: its line and Undo under the step boxes, every step ticked, the steps chip kept" do
    let f = facts (holdRows hold (after done2)) (heldLines hold (after done2)) [ 2 ]
    elem "testid=ai.todos.row.2" f `shouldEqual` true
    elem "testid=ai.todos.finished.2" f `shouldEqual` true
    elem "testid=ai.todos.finished.undo.2" f `shouldEqual` true
    elem "text=Done. It stays here until you leave this list, then moves to Done." f `shouldEqual` true
    elem "text=Done. It moves to Done a few seconds after your last touch on this list." f `shouldEqual` true
    elem "text=Undo" f `shouldEqual` true
    elem "text=3/3 steps" f `shouldEqual` true
    elem "testid=ai.todos.steptick.2.3" f `shouldEqual` true
  it "a closed held card keeps its height: no line (its Undo is the toast's); Needs you's number has dropped already; a done row that is not held has no line" do
    let closed = facts (holdRows hold (after done2)) (heldLines hold (after done2)) []
    elem "testid=ai.todos.row.2" closed `shouldEqual` true
    elem "testid=ai.todos.finished.2" closed `shouldEqual` false
    elem "text=Needs you 2" closed `shouldEqual` true
    elem "text=Needs you 3" (facts before [] []) `shouldEqual` true
    elem "testid=ai.todos.finished.2" (facts (holdRows hold (after done2)) [] [ 2 ]) `shouldEqual` false
