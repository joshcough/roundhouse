-- | #159: the board's row links (#row-agent-<id>, #row-ask-<id>, #row-todo-<id>, #row-change-<id>).
module Test.RowLinkSpec where

import Prelude

import Component.RowLink (Kind(..), kindOf, parseRowHash, resolve)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

known :: { agents :: Array String, asks :: Array String, todos :: Array Int, changes :: Array String }
known = { agents: [ "w!1", "plain" ], asks: [ "c7" ], todos: [ 58, 159 ], changes: [ "gitlab:x!69" ] }

spec :: Spec Unit
spec = describe "Row links (#159)" do
  it "reads the row an address names, with or without the #" do
    parseRowHash "#row-agent-w_1" `shouldEqual` Just "row-agent-w_1"
    parseRowHash "row-ask-c7" `shouldEqual` Just "row-ask-c7"
    parseRowHash "row-todo-58" `shouldEqual` Just "row-todo-58"
    parseRowHash "row-change-gitlab-x_69" `shouldEqual` Just "row-change-gitlab-x_69"
  it "leaves lane routes and other addresses alone" do
    parseRowHash "" `shouldEqual` Nothing
    parseRowHash "/todos" `shouldEqual` Nothing
    parseRowHash "#/agents" `shouldEqual` Nothing
    parseRowHash "row-agent-" `shouldEqual` Nothing
    parseRowHash "row-lane-3" `shouldEqual` Nothing
  it "knows the kind" do
    kindOf "row-agent-x" `shouldEqual` Just KAgent
    kindOf "row-ask-x" `shouldEqual` Just KAsk
    kindOf "row-todo-1" `shouldEqual` Just KTodo
    kindOf "row-change-x" `shouldEqual` Just KChange
    kindOf "todo-1" `shouldEqual` Nothing
  it "finds the row by its element id (a ! in an id is _ in the address)" do
    resolve known "row-agent-w_1" `shouldEqual` Just "agent:w!1"
    resolve known "row-agent-plain" `shouldEqual` Just "agent:plain"
    resolve known "row-ask-c7" `shouldEqual` Just "ask:c7"
    resolve known "row-todo-159" `shouldEqual` Just "todo:159"
    resolve known "row-change-gitlab-x_69" `shouldEqual` Just "change:gitlab:x!69"
  it "answers Nothing for a row the board does not hold" do
    resolve known "row-agent-gone" `shouldEqual` Nothing
    resolve known "row-todo-5" `shouldEqual` Nothing
    resolve known "row-ask-w_1" `shouldEqual` Nothing
