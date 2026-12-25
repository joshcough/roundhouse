-- | To-do lanes (docs/plans/2026-12-15-lanes-and-counts.md, part 1): a row sits in the lane of whoever has the next move.
-- | The bridge decides (`tab`, `turn`, `yourStep`, `moves`); the board draws: tabs named "Needs you" and "Claude's work"
-- | with a caption each, a Claude row in his lane as "Your step 1 of 3" with the step as the headline, its answers one tap
-- | away, what Claude does next and "Back to Claude"; an owner mark on every row.
module Test.TodoTurnSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, stepAt)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), moveText, noFilter, ownerOf, tabCaption, tabName, tabOf, tabs)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, head)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Traversable (traverse)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

row :: String -> Array Todo
row s = fromMaybe [] (pure <$> (hush (jsonParser s) >>= decodeTodo))

-- | A for-claude row whose first step is his, as todosView serves it.
his :: Array Todo
his = row """{"id": 450, "title": "Install the note model", "kind": "for-claude", "created": 1, "done": false, "tab": "forYou", "turn": "you", "turnAt": 1, "why": "about 3 GB", "steps": ["Do you use the note model on this Mac?", "Run the installer", "Prove one take"], "stepTicks": true, "stepState": [{"done": false, "tell": true, "who": "user", "options": ["Yes", "No"]}, {"done": false, "tell": false}, {"done": false, "tell": false}], "yourStep": {"n": 1, "of": 3, "text": "Do you use the note model on this Mac?", "options": ["Yes", "No"], "then": ["Run the installer", "Prove one take"], "back": true}}"""

-- | The same row after his pick: Claude's move, the move kept.
answered :: Array Todo
answered = row """{"id": 450, "title": "Install the note model", "kind": "for-claude", "created": 1, "done": false, "tab": "forClaude", "turn": "claude", "turnAt": 5, "steps": ["Do you use the note model on this Mac?", "Run the installer"], "stepTicks": true, "stepState": [{"done": true, "tell": true, "who": "user", "options": ["Yes", "No"], "value": "Yes", "by": "user"}, {"done": false, "tell": false, "who": "claude", "back": true}], "moves": [{"to": "claude", "at": 5, "by": "user", "step": 1}]}"""

-- | His own row with a value to enter, and one with a plain step of his.
valued :: Array Todo
valued = row """{"id": 7, "title": "Name the disk", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "turn": "you", "steps": ["Which disk?"], "stepTicks": true, "stepState": [{"done": false, "tell": true, "who": "user", "input": "Disk name"}], "yourStep": {"n": 1, "of": 1, "text": "Which disk?", "input": "Disk name"}}"""

plain :: Array Todo
plain = row """{"id": 8, "title": "Plug it in", "kind": "for-claude", "created": 1, "done": false, "tab": "forYou", "turn": "you", "steps": ["Plug in the iPad", "Install the build"], "stepTicks": true, "stepState": [{"done": false, "tell": true, "who": "user"}, {"done": false, "tell": false}], "yourStep": {"n": 1, "of": 2, "text": "Plug in the iPad", "then": ["Install the build"], "back": true}}"""

old :: Array Todo
old = row """{"id": 3, "title": "Sign in to Xcode", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "detail": "d"}"""

facts :: Tab -> Array Todo -> Array Int -> Array String
facts tab todos open = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos, tab, folded: false, filter: "", now: 0.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held: [], groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

spec :: Spec Unit
spec = describe "to-do lanes: whose move it is" do
  it "the tabs are Needs you and Claude's work, each with a caption, Later too (story #253); Catch up and Done have none" do
    map tabName tabs `shouldEqual` [ "Needs you", "Claude's work", "Later", "Catch up", "Done" ]
    map tabCaption tabs `shouldEqual` [ Just "Only you can do these. Claude is waiting.", Just "Claude does these. Nothing here needs you.", Just "Parked for now: nobody starts these. Bring back returns a row to its column.", Nothing, Nothing ]
    elem "text=Only you can do these. Claude is waiting." (facts ForYou his []) `shouldEqual` true
    elem "text=Claude does these. Nothing here needs you." (facts ForClaude his []) `shouldEqual` true
    elem "testid=ai.todos.caption" (facts Done his []) `shouldEqual` false
  it "decodes turn, yourStep, a step's owner and choices, and the moves; an older bridge's row has none" do
    map (tabName <<< tabOf) his `shouldEqual` [ "Needs you" ]
    map _.turn his `shouldEqual` [ Just "you" ]
    map (\t -> t.yourStep <#> \y -> { n: y.n, of: y.of, options: y.options, next: y.next, back: y.back }) his `shouldEqual` [ Just { n: 1, of: 3, options: [ "Yes", "No" ], next: [ "Run the installer", "Prove one take" ], back: true } ]
    map (\t -> (stepAt t 0).who) his `shouldEqual` [ Just "user" ]
    map (\t -> map moveText t.moves) answered `shouldEqual` [ [ "You → Claude" ] ]
    map (\t -> { turn: t.turn, step: t.yourStep <#> _.n, moves: map _.to t.moves }) old `shouldEqual` [ { turn: Nothing, step: Nothing, moves: [] } ]
  it "a Claude row in his lane: the tag, the step as the headline, its choices, what Claude does next, Back to Claude" do
    let f = facts ForYou his [ 450 ]
    elem "testid=ai.todos.yourstep.450" (facts ForYou his []) `shouldEqual` false -- to-do #1272: closed, the tag says it; opened, the step
    elem "text=Your step 1 of 3" (facts ForYou his []) `shouldEqual` true
    for' [ "testid=ai.todos.row.450", "text=Your step 1 of 3", "testid=ai.todos.yourstep.text.450", "testid=ai.todos.yourstep.option.450.1.0", "testid=ai.todos.yourstep.option.450.1.1", "text=Yes", "text=No", "text=Then Claude: Run the installer, Prove one take", "text=Not yours?", "testid=ai.todos.yourstep.passback.450", "text=Back to Claude" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    elem "testid=ai.todos.row.450" (facts ForClaude his []) `shouldEqual` false -- never idle in Claude's tab
  it "after his pick the row is in Claude's tab with no step of his; its detail keeps the answer and the move" do
    elem "testid=ai.todos.row.450" (facts ForYou answered []) `shouldEqual` false
    let f = facts ForClaude answered [ 450 ]
    for' [ "testid=ai.todos.row.450", "testid=ai.todos.stepvalue.450.1", "text=Yes", "text=Claude (sent back)", "testid=ai.todos.info.moves.450" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    elem "testid=ai.todos.yourstep.450" f `shouldEqual` false
  it "a step that asks for a value has its field and Send; a plain step of his has one button; his own row has no Back to Claude" do
    let v = facts ForYou valued [ 7 ]
    for' [ "testid=ai.todos.yourstep.input.7.1", "testid=ai.todos.yourstep.send.7.1", "text=Send to Claude" ] \x -> { x, has: elem x v } `shouldEqual` { x, has: true }
    elem "testid=ai.todos.yourstep.passback.7" v `shouldEqual` false
    let q = facts ForYou plain [ 8 ]
    for' [ "testid=ai.todos.yourstep.done.8.1", "text=Done, back to Claude", "testid=ai.todos.yourstep.passback.8" ] \x -> { x, has: elem x q } `shouldEqual` { x, has: true }
  it "every row carries its owner: You (green) or Claude (blue); a Later row none" do
    map (\t -> ownerOf t <#> _.text) (his <> old) `shouldEqual` [ Just "Claude", Just "You" ]
    elem "testid=ai.todos.owner.450" (facts ForYou his []) `shouldEqual` true
    elem "testid=ai.todos.owner.3" (facts ForYou old []) `shouldEqual` true
    (head (row """{"id": 4, "title": "Someday", "kind": "open", "created": 1, "done": false}""") >>= ownerOf <#> _.text) `shouldEqual` Nothing
    elem "testid=ai.todos.yourstep.3" (facts ForYou old []) `shouldEqual` false -- a row from before lanes is drawn as before
  where
  for' xs f = void (traverse f xs)
