-- | "This is wrong" on a Work row (docs/plans/2026-12-11-work-reconcile.md): which rows offer it, the one POST it makes
-- | (the raw id, an empty body), and the bridge's reason on a finished row decoding into its line.
module Test.WrongSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (reportWrong)
import Bridge.Types.Agent (decodeAgent)
import Component.AgentsHelpers (jobStatus, wrongable)
import Data.Argonaut.Core (stringify)
import Data.Maybe (Maybe(..))
import Data.Tuple (snd)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

spec :: Spec Unit
spec = describe "This is wrong (work reconcile)" do
  it "offered only on ids the bridge's route takes as they are" do
    let
      ok id = case parse ("""{"id": """ <> show id <> """, "label": "x"}""") >>= decodeAgent of
        Just a -> wrongable a
        Nothing -> false
    map ok [ "bjob1", "agent-a1.b:2", "a_b" ] `shouldEqual` [ true, true, true ]
    map ok [ ".", "..", "a/b", "a b", "a%2Fb", "é" ] `shouldEqual` [ false, false, false, false, false, false ]
  it "posts once to ../v1/agents/<raw id>/wrong with an empty body" do
    let w = snd (runMock (world []) (reportWrong "agent-a1:b"))
    w.calls `shouldEqual` [ "POST ../v1/agents/agent-a1:b/wrong" ]
    map stringify w.posted `shouldEqual` [ "{}" ]
  it "a finished row's line carries the bridge's reason" do
    case parse """{"id": "bjob1", "label": "Run sleep", "state": "stopped", "worker": "job", "ended": "process gone", "show": {"group": "finished", "kind": "stopped", "tone": "grey", "line": "Stopped · ended: process gone · {when}", "step": true}}""" >>= decodeAgent of
      Nothing -> fail "the row does not decode"
      Just a -> do
        a.show.line `shouldEqual` "Stopped · ended: process gone · {when}"
        jobStatus 0.0 a `shouldEqual` "stopped · process gone" -- the closed job row says why too
