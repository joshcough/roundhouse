-- | To-do #2195: a waiting row says why. Closed, one short line under its head ("Waits until Jan 10", "Waits on #12");
-- | opened, first, a line per wait in full (a row with its title, an agent by its label, a change by its title, the date
-- | and time in this device's zone), each row, agent or change a jump. Its wait and date chips leave the meta. A row that
-- | waits on a date only is under Scheduled (its own fold), not Blocked. The why line is never greyed (board.css).
module Test.TodoBlockedWhySpec where

import Prelude

import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), noFilter)
import Component.TodosPanel as TodosPanel
import Data.Array (elem, filter, findIndex, length)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust)
import Data.String (Pattern(..), contains)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

todo :: String -> Array Todo
todo s = fromMaybe [] (pure <$> (parse s >>= decodeTodo))

-- Dec 22 2026 12:00 UTC; Jan 10 2027 is far enough ahead that every zone draws Jan 9 or Jan 10
now :: Number
now = 1797940800000.0

jan10 :: String
jan10 = "1799582400000" -- Jan 10 2027 12:00 UTC

rows :: Array Todo
rows =
  todo ("""{"id": 21, "title": "Renew the domain", "kind": "for-you", "blocked": true, "notBefore": """ <> jan10 <> """, "waits": [{"notBefore": """ <> jan10 <> """, "label": "from MAC WORDS"}], "chips": [{"kind": "time", "id": """" <> jan10 <> """", "role": "from", "text": "from MAC WORDS", "tone": "plain"}]}""")
    <> todo """{"id": 22, "title": "Write the release note", "kind": "for-you", "blocked": true, "waits": [{"todo": 20, "title": "Ship the fix"}], "chips": [{"kind": "todo", "id": "20", "role": "waits", "text": "#20 Ship the fix", "tone": "plain"}]}"""
    <> todo """{"id": 23, "title": "Tell the team", "kind": "for-you", "blocked": true, "waits": [{"todo": 20, "title": "Ship the fix"}, {"todo": 22, "title": "Write the release note"}]}"""
    <> todo """{"id": 24, "title": "Check the build", "kind": "for-you", "blocked": true, "waits": [{"agent": "a1", "label": "build-fix", "problem": "failed"}]}"""
    <> todo """{"id": 25, "title": "Try it on the iPad", "kind": "for-you", "blocked": true, "waits": [{"change": "gh:o/r#462", "label": "#462"}]}"""
    <> todo """{"id": 20, "title": "Ship the fix", "kind": "for-you", "blocks": [22, 23], "chips": [{"kind": "todo", "id": "22", "role": "unblocks", "text": "#22 Write the release note", "tone": "plain"}]}"""

changes :: Array Change
changes = [] -- the change's title comes from GET /v1/changes; without it, the ref

facts :: Array Int -> Array String -> Array String
facts open folds = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos: rows, tab: ForYou, folded: false, filter: "", now, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes, changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held: [], groupFolds: folds, grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

has :: String -> Array String -> Boolean
has s f = elem s f

hasLike :: String -> Array String -> Boolean
hasLike s f = isJust (findIndex (contains (Pattern s)) f)

before :: String -> String -> Array String -> Boolean
before a b f = case findIndex (_ == a) f, findIndex (_ == b) f of
  Just i, Just j -> i < j
  _, _ -> false

spec :: Spec Unit
spec = describe "a waiting row says why (to-do #2195)" do
  it "closed: one short line per row, for a date, one row, two rows, an agent and a change" do
    let f = facts [] []
    hasLike "text=Waits until Jan " f `shouldEqual` true
    has "text=Waits on #20 Ship the fix" f `shouldEqual` true
    has "text=, #22 Write the release note" f `shouldEqual` true -- to-do #2204: a piece per wait (RowFit counts the hidden ones)
    has "text=Waits on agent build-fix (failed)" f `shouldEqual` true
    has "text=Waits on PR #462" f `shouldEqual` true
    map (\n -> has ("testid=ai.todos.waitwhy." <> show n) f) [ 21, 22, 23, 24, 25 ] `shouldEqual` [ true, true, true, true, true ]
    has "testid=ai.todos.waitwhy.20" f `shouldEqual` false -- a ready row says nothing
  it "the wait and date chips leave the meta; the unblocks chip stays" do
    let f = facts [] []
    has "text=waits on " f `shouldEqual` false
    hasLike "MAC WORDS" f `shouldEqual` false
    has "text=unblocks " f `shouldEqual` true
  it "opened: first, a line per wait in full, each row, agent or change a jump" do
    let f = facts [ 21, 23, 24, 25 ] []
    has "text=Waits on #20 Ship the fix" f `shouldEqual` true
    has "text=Waits on #22 Write the release note" f `shouldEqual` true
    has "text=Waits on agent build-fix · failed" f `shouldEqual` true
    has "text=Waits on PR #462" f `shouldEqual` true
    hasLike "text=Waits until Jan " f `shouldEqual` true
    length (filter (contains (Pattern "testid=ai.todos.waitwhy.23.")) f) `shouldEqual` 2
    before "testid=ai.todos.waitwhy.23" "testid=ai.todos.owner.23" f `shouldEqual` true -- UI review: straight under the title, before the badges
    has "text=Waits on #20 Ship the fix, #22 Write the release note" f `shouldEqual` false -- the short line is the closed row's
  it "a row that waits on a date only is under Scheduled, after Blocked; each header folds on its own" do
    let f = facts [] []
    has "text=▾ Blocked 4" f `shouldEqual` true
    has "text=▾ Scheduled 1" f `shouldEqual` true
    has "text=\x00a0· each starts on its date" f `shouldEqual` true
    before "testid=ai.todos.blocked" "testid=ai.todos.scheduled" f `shouldEqual` true
    before "testid=ai.todos.scheduled" "testid=ai.todos.row.21" f `shouldEqual` true
    let g = facts [] [ "~scheduled" ]
    has "text=▸ Scheduled 1" g `shouldEqual` true
    has "testid=ai.todos.row.21" g `shouldEqual` false
    has "testid=ai.todos.row.22" g `shouldEqual` true
    TodosPanel.rowIds (props [ "~scheduled" ]) `shouldEqual` [ "todo:20", "todo:22", "todo:23", "todo:24", "todo:25" ]
  where
  props folds =
    { refs: noRefs, todos: rows, tab: ForYou, folded: false, filter: "", now, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open: []
    , changes, changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held: [], groupFolds: folds, grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }
