-- | Story #247: a Catch up row is served `recorded` (bridge/decisions.mjs decisionServed): where its entry in a repo's
-- | docs/decisions.md went, in the bridge's words, and the PR once there is one. The board shows the text as it comes.
module Test.TodoRecordedSpec where

import Prelude

import Bridge.Types.Todo (Todo, Recorded, decodeTodo)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

rec :: String -> Maybe Recorded
rec s = (parse s >>= decodeTodo :: Maybe Todo) >>= _.recorded

spec :: Spec Unit
spec = describe "a Catch up row's decisions-file line (story #247)" do
  it "decodes the bridge's words and the PR link" do
    rec """{"id": 1, "title": "a", "done": true, "catchUp": "yours", "recorded": {"repo": "o/a", "state": "pr", "text": "Decision logged in o/a (docs/decisions.md, PR #41)", "url": "https://github.com/o/a/pull/41"}}"""
      `shouldEqual` Just { text: "Decision logged in o/a (docs/decisions.md, PR #41)", state: "pr", url: Just "https://github.com/o/a/pull/41" }
    rec """{"id": 2, "title": "b", "done": true, "catchUp": "yours", "recorded": {"state": "pending", "text": "Decision will be logged in Roundhouse (docs/decisions.md, next daily PR)"}}"""
      `shouldEqual` Just { text: "Decision will be logged in Roundhouse (docs/decisions.md, next daily PR)", state: "pending", url: Nothing }
  it "none from an older bridge, an empty text, or a link that is not a web address" do
    rec """{"id": 3, "title": "c", "done": true}""" `shouldEqual` Nothing
    rec """{"id": 4, "title": "d", "recorded": {"text": ""}}""" `shouldEqual` Nothing
    (rec """{"id": 5, "title": "e", "recorded": {"text": "x", "url": "javascript:alert(1)"}}""" >>= _.url) `shouldEqual` Nothing
