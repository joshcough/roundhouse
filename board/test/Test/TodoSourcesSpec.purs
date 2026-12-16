-- | The To do lane's sources (docs/plans/2026-12-10-todo-sources.md): the source fields decode (an older row is a quick
-- | one), the From chips and repo menu filter the rows, and the tabs' counts follow the filter.
module Test.TodoSourcesSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, isExternal)
import Component.TodosHelpers (Src(..), Tab(..), endedChip, fileName, noFilter, parseSrc, passes, readyCount, reposOf, srcId, tagOf)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, filter)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

rows :: Array Todo
rows = catMaybes
  [ row """{"id": 1, "title": "Sign in", "kind": "for-you"}"""
  , row """{"id": 2, "title": "Quick in cb", "kind": "for-claude", "from": {"repo": "bridge"}}"""
  , row """{"id": 3, "title": "Fix login", "kind": "for-you", "source": "issue", "ext": "issue:github:o/r#12", "repo": "o/r", "url": "https://github.com/o/r/issues/12"}"""
  , row """{"id": 4, "title": "Bad link", "kind": "for-you", "source": "issue", "repo": "o/r", "url": "javascript:x"}"""
  , row """{"id": 5, "title": "Decide (for Claude)", "kind": "for-claude", "source": "plan", "repo": "bridge", "path": "docs/plans/2026-12-10-multi-tab-board.md", "line": 42}"""
  ]

ids :: Array Todo -> Array Int
ids = map _.id

spec :: Spec Unit
spec = describe "to-do sources" do
  it "decodes source, repo, url (http only), path and line; an older row is quick, an unknown one unknown" do
    map _.source rows `shouldEqual` [ "quick", "quick", "issue", "issue", "plan" ]
    map isExternal rows `shouldEqual` [ false, false, true, true, true ]
    map _.url rows `shouldEqual` [ Nothing, Nothing, Just "https://github.com/o/r/issues/12", Nothing, Nothing ]
    map tagOf rows `shouldEqual` [ "Quick", "Quick", "Issue", "Issue", "Plan" ]
    map fileName rows `shouldEqual` [ Nothing, Nothing, Nothing, Nothing, Just "2026-12-10-multi-tab-board.md:42" ]
    -- a source this board does not know (a newer bridge) is "unknown", never quick (convention audit B1)
    (row """{"id": 9, "title": "x", "source": "newer"}""" <#> _.source) `shouldEqual` Just "unknown"
  it "the From chips pick one source" do
    ids (filter (passes noFilter) rows) `shouldEqual` [ 1, 2, 3, 4, 5 ]
    ids (filter (passes { from: Quick, repo: Nothing, change: Nothing }) rows) `shouldEqual` [ 1, 2 ]
    ids (filter (passes { from: Issues, repo: Nothing, change: Nothing }) rows) `shouldEqual` [ 3, 4 ]
    ids (filter (passes { from: Plans, repo: Nothing, change: Nothing }) rows) `shouldEqual` [ 5 ]
  it "the repo menu lists every repo a row names, and keeps a quick row whose from names it" do
    reposOf rows `shouldEqual` [ "bridge", "o/r" ]
    ids (filter (passes { from: AllSrc, repo: Just "bridge", change: Nothing }) rows) `shouldEqual` [ 2, 5 ]
    ids (filter (passes { from: Plans, repo: Just "o/r", change: Nothing }) rows) `shouldEqual` []
  it "the tabs' counts follow the filter" do
    let f x = filter (passes x) rows
    readyCount ForYou (f noFilter) `shouldEqual` 3
    readyCount ForYou (f { from: Issues, repo: Nothing, change: Nothing }) `shouldEqual` 2
    readyCount ForClaude (f { from: Plans, repo: Nothing, change: Nothing }) `shouldEqual` 1
    readyCount ForClaude (f { from: Quick, repo: Just "o/r", change: Nothing }) `shouldEqual` 0
  it "a ci row (a workflow red on main) is external, tagged CI, and reads CI green when its source ticks it" do
    let ci = row """{"id": 6, "title": "CI red: o/r tests", "kind": "for-claude", "source": "ci", "ext": "ci:github:o/r:42", "repo": "o/r", "url": "https://github.com/o/r/actions/runs/1"}"""
    (ci <#> _.source) `shouldEqual` Just "ci"
    (ci <#> isExternal) `shouldEqual` Just true
    (ci <#> tagOf) `shouldEqual` Just "CI"
    (row """{"id": 7, "title": "CI red: o/r tests", "kind": "for-claude", "source": "ci", "repo": "o/r", "done": true, "doneBy": "source"}""" >>= endedChip) `shouldEqual` Just "CI green"
  it "the saved From value reads back" do
    map (parseSrc <<< srcId) [ AllSrc, Quick, Issues, Plans ] `shouldEqual` map Just [ AllSrc, Quick, Issues, Plans ]
    parseSrc "junk" `shouldEqual` Nothing
