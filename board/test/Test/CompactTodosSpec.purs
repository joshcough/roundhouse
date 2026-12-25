-- | To-do #1272 ("Some of these to-dos are nasty. They can't be shrunk down to one line or even two lines"): a closed
-- | to-do row is its head only: the title (clamped to 2 lines by board.css), the meta on one line with a "+N" slot
-- | (filled by Utils/RowFit.js) and the #n. Its answers, waits, times, "closes when" and the detail show only when it is
-- | opened; a click on the title opens and closes it, and the title says which (aria-expanded).
module Test.CompactTodosSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), noFilter)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, filter)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains)
import Data.Traversable (traverse)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

row :: String -> Array Todo
row s = fromMaybe [] (pure <$> (hush (jsonParser s) >>= decodeTodo))

-- | The live shape of a nasty row: a 190-character title, four waits, a story, a recent unblock, closes-on, a follow-up.
nasty :: Array Todo
nasty = row """{"id": 1249, "title": "Left from Changelog fragments for piano-app: Defaults I picked: - A fragment counts only when it is added or modified (--diff-filter=d), so the release fold's deletions don't count. - A", "kind": "for-claude", "created": 1, "done": false, "tab": "forClaude", "turn": "claude", "readyAt": 0, "detail": "The whole report, 900 characters of it.", "chips": [{"kind": "todo", "id": "773", "text": "#773 Sign the build", "role": "waits"}, {"kind": "todo", "id": "1061", "text": "#1061 Install the iPad app", "role": "waits"}, {"kind": "agent", "id": "w1", "text": "agent Piano store build", "role": "waits"}, {"kind": "todo", "id": "1257", "text": "#1257 The next one", "role": "unblocks"}], "closesOn": [{"change": "shop-api!41"}]}"""

-- | A question with its answers one tap away when opened.
question :: Array Todo
question = row """{"id": 12, "title": "Submit it for review tonight?", "kind": "open", "source": "question", "created": 1, "done": false, "tab": "forYou", "turn": "you", "options": ["tonight", "tomorrow morning"]}"""

facts :: Tab -> Array Todo -> Array Int -> Array String
facts tab todos open = htmlFacts $ TodosPanel.render
  { refs: noRefs, todos, tab, folded: false, filter: "", now: 1000.0, cursor: Nothing, flash: Nothing, loaded: true, ticking: [], stepDrafts: M.empty, open
  , changes: [], changesLoaded: false, tz: 0.0, src: noFilter, oneTap: [], pick: Nothing, picking: [], pickError: Nothing, scope: Nothing, images: M.empty, stories: M.empty, dropAsk: Nothing, held: [], groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR" }

spec :: Spec Unit
spec = describe "compact to-do rows (to-do #1272)" do
  it "closed: the title, its chips, the +N slot and the number; no detail, waits, times or closes-on" do
    let f = facts ForClaude nasty []
    for' [ "testid=ai.todos.row.1249", "testid=ai.todos.open.1249", "aria-expanded=false", "testid=ai.todos.more.1249", "text=#1249", "testid=ai.todos.chip.1249.0", "testid=ai.todos.chip.1249.3" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    for' [ "testid=ai.todos.info.1249", "testid=ai.todos.closes.1249", "testid=ai.todos.ready.1249", "testid=ai.todos.detail.1249", "aria-expanded=true" ] \x -> { x, has: elem x f } `shouldEqual` { x, has: false }
  it "opened: everything, and no +N (every chip shows)" do
    let f = facts ForClaude nasty [ 1249 ]
    for' [ "aria-expanded=true", "testid=ai.todos.info.1249", "testid=ai.todos.closes.1249", "testid=ai.todos.ready.1249", "text=The whole report, 900 characters of it." ] \x -> { x, has: elem x f } `shouldEqual` { x, has: true }
    elem "testid=ai.todos.more.1249" f `shouldEqual` false
  it "the whole title is in the row either way (the clamp is drawing only: a screen reader reads all of it)" do
    let long = "text=Left from Changelog fragments for piano-app: Defaults I picked: - A fragment counts only when it is added or modified (--diff-filter=d), so the release fold's deletions don't count. - A"
    elem long (facts ForClaude nasty []) `shouldEqual` true
    elem long (facts ForClaude nasty [ 1249 ]) `shouldEqual` true
  it "a question's answers show when it is opened; closed, the row is its head" do
    let closed = facts ForYou question []
    filter (contains (Pattern "ai.todos.option")) closed `shouldEqual` []
    elem "testid=ai.todos.options.12" (facts ForYou question [ 12 ]) `shouldEqual` true
    elem "testid=ai.todos.option.12.0" (facts ForYou question [ 12 ]) `shouldEqual` true
  where
  for' xs f = void (traverse f xs)
