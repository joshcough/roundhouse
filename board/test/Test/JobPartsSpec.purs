-- | Story #460 (AC2, AC4): a job in parts on the board. The served parts decode into their words (views/parts.mjs): done
-- | ticked with its PR, the running one with its worker, parked shown as parked; the card stays under Working while a
-- | part is open, even with no agent on it (between parts), and leaves when every open part is parked.
module Test.JobPartsSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.AgentsHelpers (partCards)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (mapMaybe)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

job :: String -> String
job parts = """{"id": 7, "title": "Job", "kind": "for-claude", "parts": """ <> parts <> "}"

five :: String
five = """[{"n": 1, "title": "Store", "change": "o/r#1", "url": "https://github.com/o/r/pull/1", "done": true, "doneNote": "PR #1 merged"},
  {"n": 2, "title": "CLI", "change": "o/r#2", "url": "https://github.com/o/r/pull/2", "done": true},
  {"n": 3, "title": "Card", "agent": "w3", "label": "Board card", "st": "running"},
  {"n": 4, "title": "Skill line"},
  {"n": 5, "title": "Sub-issues", "parked": true}]"""

spec :: Spec Unit
spec = describe "a job in parts (story #460)" do
  it "words each part: done with its PR, running with its worker, waiting, parked" do
    let jp = row (job five) <#> _.jobParts
    (jp <#> _.summary) `shouldEqual` Just "2 of 5 done · 1 running · 1 parked"
    (jp <#> map _.state <<< _.parts) `shouldEqual` Just [ "done", "done", "running", "waiting", "parked" ]
    (jp <#> map _.word <<< _.parts) `shouldEqual` Just [ "Done", "Done", "Running", "Not started", "Parked" ]
    (jp <#> map _.pr <<< _.parts) `shouldEqual` Just [ "PR #1", "PR #2", "", "", "" ]
    (jp <#> map _.worker <<< _.parts) `shouldEqual` Just [ "", "", "Board card", "", "" ]
    (jp <#> _.working) `shouldEqual` Just true
  it "a row with no parts has none and is no Working card" do
    let jp = row """{"id": 1, "title": "T"}""" <#> _.jobParts
    (jp <#> _.summary) `shouldEqual` Just ""
    (jp <#> _.working) `shouldEqual` Just false
  it "between parts (none running) it stays under Working; not started, or the rest parked, it does not" do
    let between = row (job """[{"n": 1, "title": "a", "done": true}, {"n": 2, "title": "b"}]""")
    (between <#> _.jobParts.working) `shouldEqual` Just true
    (row (job """[{"n": 1, "title": "a"}, {"n": 2, "title": "b"}]""") <#> _.jobParts.working) `shouldEqual` Just false
    (row (job """[{"n": 1, "title": "a", "done": true}, {"n": 2, "title": "b", "parked": true}]""") <#> _.jobParts.working) `shouldEqual` Just false
    (row """{"id": 7, "title": "Job", "done": true, "parts": [{"n": 1, "title": "a", "done": true}, {"n": 2, "title": "b"}]}""" <#> _.jobParts.working) `shouldEqual` Just false
  it "partCards: one card per job under way, keyed as its agents' card; one already drawn is not added" do
    let todos = mapMaybe row [ job five, """{"id": 8, "title": "Plain"}""", """{"id": 9, "title": "S", "story": "o/r#460", "parts": [{"n": 1, "title": "a", "done": true}, {"n": 2, "title": "b"}]}""" ]
    map _.key (partCards todos []) `shouldEqual` [ "todo:7", "story:o/r#460" ]
    map _.key (partCards todos [ "todo:7" ]) `shouldEqual` [ "story:o/r#460" ]
    map _.todos (partCards todos []) `shouldEqual` [ [ 7 ], [ 9 ] ]
