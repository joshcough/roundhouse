-- | The Idle rule (docs/plans/2026-12-15-lanes-and-counts.md, "Idle"): a row that is Claude's move with no worker, no
-- | wait and no date is idle after its time. The bridge decides (`idle`, `counts.idle`, `stale`); the board draws an
-- | orange chip with the bridge's words, an Idle group at the top of Claude's tab, "· 1 idle" on the tab, and on a
-- | "Still want these?" row one line per listed row with Do it now / Not before / Drop.
module Test.TodoIdleSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, decodeTodosPage)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), isIdle, noFilter, rowsOf)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, elem, findIndex)
import Data.Either (hush)
import Data.Map as M
import Foreign.Object as FO
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

rows :: Array String -> Array Todo
rows = catMaybes <<< map (\s -> hush (jsonParser s) >>= decodeTodo)

fresh :: String
fresh = """{"id": 9, "title": "Fresh", "kind": "for-claude", "created": 9, "done": false, "tab": "forClaude", "turn": "claude", "detail": "d"}"""

idle :: String
idle = """{"id": 450, "title": "Install the note model", "kind": "for-claude", "created": 1, "done": false, "tab": "forClaude", "turn": "claude", "priority": "low", "detail": "d", "idle": {"since": 1, "why": "no worker, no wait", "text": "Idle 5 d · no worker, no wait"}}"""

still :: String
still = """{"id": 12, "title": "Still want these? 2 rows have sat with Claude over a week", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "turn": "you", "detail": "d", "stale": [{"id": 450, "title": "Install the note model", "text": "Idle 9 d · no worker, no wait"}, {"id": 645, "title": "Refresh the README"}]}"""

facts :: Tab -> Array Todo -> Maybe Int -> Array String
facts tab todos n = factsOpen tab todos n []

-- | to-do #1272: a row's lists show when it is opened
factsOpen :: Tab -> Array Todo -> Maybe Int -> Array Int -> Array String
factsOpen tab todos n open = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos, tab, folded: false, filter: "", now: 0.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, counts: n <#> \i -> { forYou: 1, forClaude: 2, open: 0, catchUp: 0, idle: i, reviews: 0, reviewsBy: FO.empty }, scope: Nothing, images: M.empty, zoomed: [], stories: M.empty, dropAsk: Nothing, groupFolds: [] }

has :: Array String -> Array String -> Array { x :: String, has :: Boolean }
has f = map \x -> { x, has: elem x f }

yes :: Array String -> Array { x :: String, has :: Boolean }
yes = map \x -> { x, has: true }

spec :: Spec Unit
spec = describe "to-do idle: Claude's rows nobody is on" do
  it "decodes idle's words, the stale list and counts.idle; an older bridge serves none" do
    map _.idle (rows [ idle, fresh ]) `shouldEqual` [ Just "Idle 5 d · no worker, no wait", Nothing ]
    map isIdle (rows [ idle, fresh ]) `shouldEqual` [ true, false ]
    map (\t -> map (\s -> { id: s.id, text: s.text }) t.stale) (rows [ still ]) `shouldEqual` [ [ { id: 450, text: "Idle 9 d · no worker, no wait" }, { id: 645, text: "" } ] ]
    (hush (jsonParser """{"last": 1, "todos": [], "counts": {"forYou": 1, "forClaude": 2, "open": 0, "catchUp": 0, "idle": 3}}""") >>= decodeTodosPage >>= _.counts <#> _.idle) `shouldEqual` Just 3
    (hush (jsonParser """{"last": 1, "todos": [], "counts": {"forYou": 1, "forClaude": 2, "open": 0, "catchUp": 0}}""") >>= decodeTodosPage >>= _.counts <#> _.idle) `shouldEqual` Just 0
  it "Claude's tab: idle rows first under an Idle header, the chip with the bridge's words, and the tab says how many" do
    map _.id (rowsOf ForClaude "" (rows [ fresh, idle ])).ready `shouldEqual` [ 450, 9 ]
    let f = facts ForClaude (rows [ fresh, idle ]) (Just 1)
    has f [ "testid=ai.todos.idle", "text=Idle 1", "testid=ai.todos.idle.450", "text=Idle 5 d · no worker, no wait", "text=Ready 1", "text=Claude's work 2 · 1 idle" ] `shouldEqual` yes [ "testid=ai.todos.idle", "text=Idle 1", "testid=ai.todos.idle.450", "text=Idle 5 d · no worker, no wait", "text=Ready 1", "text=Claude's work 2 · 1 idle" ]
    (compare <$> findIndex (_ == "testid=ai.todos.row.450") f <*> findIndex (_ == "testid=ai.todos.row.9") f) `shouldEqual` Just LT
    elem "testid=ai.todos.idle.9" f `shouldEqual` false
  it "nothing idle: no header, no chip, the tab's number alone" do
    let f = facts ForClaude (rows [ fresh ]) (Just 0)
    has f [ "testid=ai.todos.idle", "text=Ready 1" ] `shouldEqual` [ { x: "testid=ai.todos.idle", has: false }, { x: "text=Ready 1", has: false } ]
    elem "text=Claude's work 2" f `shouldEqual` true
  it "Still want these: each listed row with its words and Do it now, Not before and Drop" do
    let
      f = factsOpen ForYou (rows [ still ]) (Just 2) [ 12 ]
      want = [ "testid=ai.todos.stale.12", "testid=ai.todos.stale.12.450", "testid=ai.todos.stale.12.645", "text=Install the note model", "text= · Idle 9 d · no worker, no wait", "testid=ai.todos.stale.now.450", "testid=ai.todos.stale.when.645", "testid=ai.todos.stale.drop.645", "text=Do it now", "text=Not before…", "text=Drop" ]
    has f want `shouldEqual` yes want
    elem "testid=ai.todos.stale.12" (facts ForYou (rows [ still ]) (Just 2)) `shouldEqual` false -- to-do #1272: closed, the row is its head only
