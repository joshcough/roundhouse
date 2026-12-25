-- | A to-do's steps as checkboxes (to-do #295): a row with stepTicks draws a box per step (ticked ones checked), a
-- | "tells Claude" mark on a tell step, an input step's field (its box disabled until the field has a value; a ticked one
-- | shows the value), and "2/4 steps" on the row. A row without stepTicks (a result) keeps the plain numbered list.
module Test.TodoStepsSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, stepAt, stepsProgress)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), noFilter)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, filter, head, length)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

row :: String -> Array Todo
row s = fromMaybe [] (pure <$> (hush (jsonParser s) >>= decodeTodo))

checks :: Array Todo
checks = row """{"id": 280, "title": "Set up the store", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "steps": ["Open the site", "Make the account", "Copy its name", "Sign out"], "stepTicks": true, "stepState": [{"done": true, "tell": false, "by": "user", "at": 5}, {"done": true, "tell": true, "by": "claude", "at": 6}, {"done": false, "tell": true, "input": "Account username"}, {"done": false, "tell": false}]}"""

valued :: Array Todo
valued = row """{"id": 281, "title": "T", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "steps": ["Copy its name"], "stepTicks": true, "stepState": [{"done": true, "tell": true, "input": "Account username", "value": "sam_k", "by": "user"}]}"""

result :: Array Todo
result = row """{"id": 9, "title": "Found it", "kind": "result", "created": 1, "done": false, "tab": "forYou", "steps": ["a", "b"], "stepState": [{"done": false, "tell": false}, {"done": false, "tell": false}]}"""

facts :: Array Todo -> Array Int -> M.Map String String -> Array String
facts todos open drafts = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos, tab: ForYou, folded: false, filter: "", now: 0.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: drafts, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held: [], groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

spec :: Spec Unit
spec = describe "a to-do's step checkboxes (to-do #295)" do
  it "decodes each step's state; an older bridge's row reads every step unticked" do
    let t = head checks
    map stepsProgress t `shouldEqual` Just (Just "2/4")
    map (\r -> (stepAt r 2).input) t `shouldEqual` Just (Just "Account username")
    map (\r -> (stepAt r 9).done) t `shouldEqual` Just false
  it "the row says how many steps are ticked; open, each step has a box, a tell mark and an input step's field" do
    let f = facts checks [ 280 ] M.empty
    elem "text=2/4 steps" f `shouldEqual` true
    elem "testid=ai.todos.steptick.280.1" f `shouldEqual` true
    elem "testid=ai.todos.steptick.280.4" f `shouldEqual` true
    elem "testid=ai.todos.steptell.280.2" f `shouldEqual` true
    elem "testid=ai.todos.steptell.280.1" f `shouldEqual` false
    elem "testid=ai.todos.stepinput.280.3" f `shouldEqual` true
    length (filter (_ == "text=☑") f) `shouldEqual` 2
  it "a ticked input step shows its value instead of the field" do
    let f = facts valued [ 281 ] M.empty
    elem "testid=ai.todos.stepvalue.281.1" f `shouldEqual` true
    elem "text=sam_k" f `shouldEqual` true
    elem "testid=ai.todos.stepinput.281.1" f `shouldEqual` false
  it "a result row keeps the plain numbered list: no boxes, no chip" do
    let f = facts result [ 9 ] M.empty
    filter (contains (Pattern "steptick")) f `shouldEqual` []
    filter (contains (Pattern "stepsdone")) f `shouldEqual` []
    elem "testid=ai.todos.steps.9" f `shouldEqual` true
