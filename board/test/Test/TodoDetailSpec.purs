-- | A to-do's detail on the board (#1999, #2000): the kind words, the change link, the detail's command lines, and the
-- | Reply send (replyTo {kind: "todo", id}).
module Test.TodoDetailSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (sendAbout)
import Bridge.Types.Todo (Todo, decodeTodo, shortSha)
import Component.TodosHelpers (changeLink, detailLines, kindName)
import Data.Argonaut.Core (fromObject, stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Either (Either(..), hush)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

spec :: Spec Unit
spec = describe "to-do detail (#1999)" do
  it "decodes from and noDetail; only an http(s) link is kept" do
    let t = row """{"id": 3, "title": "T", "kind": "for-claude", "noDetail": true, "from": {"app": "chat", "msg": 1999, "url": "javascript:x", "commits": ["abcdef1234"], "files": ["a.mjs"]}}"""
    (t <#> _.noDetail) `shouldEqual` Just true
    (t >>= _.from >>= _.msg) `shouldEqual` Just 1999
    (t >>= _.from >>= _.url) `shouldEqual` Nothing
    (t >>= _.from <#> _.files) `shouldEqual` Just [ "a.mjs" ]
    (t <#> kindName) `shouldEqual` Just "For Claude"
    shortSha "abcdef1234" `shouldEqual` "abcdef1"
    (row """{"id": 1, "title": "Old"}""" <#> _.from) `shouldEqual` Just Nothing
  it "decodes the parts (to-do #283): why, steps in order, doneWhen; empty ones dropped" do
    let t = row """{"id": 4, "title": "T", "detail": "Why: w", "why": "w `x`", "steps": ["one", "", "two"], "doneWhen": "d"}"""
    (t <#> \r -> [ show r.why, show r.steps, show r.doneWhen ]) `shouldEqual` Just [ show (Just "w `x`"), show [ "one", "two" ], show (Just "d") ]
    (row """{"id": 5, "title": "Old", "detail": "x", "why": ""}""" <#> \r -> [ show r.why, show r.steps ]) `shouldEqual` Just [ show (Nothing :: Maybe String), show ([] :: Array String) ]
  it "links the stored change, with the Changes pane's ref and title when it has the row" do
    let t = row """{"id": 1, "title": "T", "from": {"change": "shop-api!41"}}"""
    (t >>= changeLink false []) `shouldEqual` Just { id: "shop-api!41", label: "shop-api!41", gone: false }
    (row """{"id": 2, "title": "T", "from": {"branch": "x"}}""" >>= changeLink false []) `shouldEqual` Nothing
  it "a stored change the loaded Changes pane no longer holds (pruned) is gone, not a chip" do
    let t = row """{"id": 1, "title": "T", "from": {"change": "shop-api!41"}}"""
    (t >>= changeLink true [] <#> _.gone) `shouldEqual` Just true
    (t >>= changeLink false [] <#> _.gone) `shouldEqual` Just false
  it "cuts a detail into words and command lines" do
    detailLines "Why: x\nSteps:\n$ nr-install piano\n```\nmake a\n```\nthen tap Allow" `shouldEqual`
      [ { words: "Why: x\nSteps:", command: false }, { words: "nr-install piano", command: true }, { words: "make a", command: true }, { words: "then tap Allow", command: false } ]
  it "Reply on a to-do posts the text and replyTo {kind: todo, id}" do
    let Tuple _ w = runMock (world [ Tuple "terminal" (Right (fromObject O.empty)) ]) (sendAbout "what is this?" 9)
    w.calls `shouldEqual` [ "POST ../v1/terminal" ]
    map stringify w.posted `shouldEqual` [ """{"text":"what is this?","replyTo":{"kind":"todo","id":9}}""" ]
  it "#2012 closes-on decodes to words; doneNote is kept; an older row has neither" do
    let t = row """{"id": 4, "title": "T", "closesOn": [{"change": "org/repo#3", "label": "#3", "when": "merged"}, {"change": "x!1", "when": "closed"}, {"change": "y!2", "when": "ended"}, {"agent": "w9", "label": "Scroll fix"}, {"label": "a newer kind"}, 7]}"""
    (t <#> _.closesOn) `shouldEqual` Just [ "change org/repo#3 merged", "change x!1 closed unmerged", "change y!2 ends", "agent \"Scroll fix\" done", "a newer kind" ]
    (row """{"id": 5, "title": "T", "done": true, "doneBy": "auto", "doneNote": "closed by change org/repo#3 merged"}""" >>= _.doneNote) `shouldEqual` Just "closed by change org/repo#3 merged"
    (row """{"id": 1, "title": "Old"}""" <#> \x -> Tuple x.closesOn x.doneNote) `shouldEqual` Just (Tuple [] Nothing)
