-- | Work › Finished's search box (to-do #343) and the device tag on his chat messages (to-do #340).
module Test.FinishedSearchSpec where

import Prelude

import Bridge.Types.Agent (Agent, decodeAgent)
import Bridge.Types.Change (Change, decodeChange)
import Bridge.Types.Thread (decodeRow)
import Component.AgentsHelpers (finishedMatch)
import Component.ChatHelpers (Item(..), items)
import Data.Array (filter, mapMaybe)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

agents :: Array Agent
agents = mapMaybe (\j -> parse j >>= decodeAgent)
  [ """{"id": "w1", "label": "Board bits", "state": "done", "report": "Added the search box", "branch": "board-bits", "worktree": "/tmp/wt/board-bits", "change": "gh:o/r#41"}"""
  , """{"id": "w2", "label": "Relay fix", "state": "done", "report": "Sockets reconnect", "branch": "relay-away", "worktree": "/tmp/wt/relay"}"""
  ]

changes :: Array Change
changes = mapMaybe (\j -> parse j >>= decodeChange) [ """{"id": "gh:o/r#41", "title": "Board bits", "ref": "#41", "state": "open"}""" ]

ids :: String -> Array String
ids q = map _.id (filter (finishedMatch changes q) agents)

spec :: Spec Unit
spec = describe "Finished search and message origin" do
  it "matches title, report, branch, worktree and PR number, any case; empty matches all" do
    ids "" `shouldEqual` [ "w1", "w2" ]
    ids "  " `shouldEqual` [ "w1", "w2" ]
    ids "RELAY" `shouldEqual` [ "w2" ]
    ids "search box" `shouldEqual` [ "w1" ]
    ids "relay-away" `shouldEqual` [ "w2" ]
    ids "/tmp/wt/board" `shouldEqual` [ "w1" ]
    ids "#41" `shouldEqual` [ "w1" ]
    ids "41" `shouldEqual` [ "w1" ]
    ids "nothing like it" `shouldEqual` []
  it "a message's origin reaches its bubble; an older row has none" do
    let
      rows = mapMaybe (\j -> parse j >>= decodeRow)
        [ """{"kind": "msg", "id": 1, "t": 1000, "text": "old"}"""
        , """{"kind": "msg", "id": 2, "t": 2000, "text": "new", "origin": "iPad"}"""
        ]
      origins = mapMaybe (case _ of
        Mine x -> Just x.origin
        _ -> Nothing) (items 0.0 3000.0 rows)
    origins `shouldEqual` [ Nothing, Just "iPad" ]
