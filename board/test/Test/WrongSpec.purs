-- | "This is wrong" on a Work row (docs/plans/2026-12-11-work-reconcile.md): which rows offer it, the one POST it makes
-- | (the raw id, an empty body), and the bridge's reason on a finished row decoding into its line.
module Test.WrongSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (reportWrong, stopOrphan)
import Bridge.Types.Agent (decodeAgent)
import Component.AgentsHelpers (icon, jobStatus, stoppable, wrongable)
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
  -- to-do #832 (msg #943): jobs queued on the test slot read as Stuck; a wait loop that could never end sat for 6 hours
  it "a job queued on a lock says what it waits for and who holds it, never 'stuck'" do
    case parse """{"id": "bjob2", "label": "Run the UI tests", "state": "running", "worker": "job", "startedAt": 0, "lock": {"name": "test slot", "by": "Other app gate", "since": 240000}, "show": {"group": "working", "kind": "waiting", "tone": "grey", "line": "Waiting for test slot · held by Other app gate · {last}", "step": false}}""" >>= decodeAgent of
      Nothing -> fail "the row does not decode"
      Just a -> do
        jobStatus 1440000.0 a `shouldEqual` "waiting for test slot · held by Other app gate · 20m"
        stoppable a `shouldEqual` false
  it "Stop is offered on a job the bridge flags orphaned or stuck (to-do #958: it serves \"stop\"), and posts {stop: true} once" do
    let
      rowAct id kind acts = parse ("""{"id": """ <> show id <> """, "label": "Waiting for another job", "state": "running", "worker": "job", "startedAt": 0, "actions": """ <> acts <> """, "show": {"group": "look", "kind": """ <> show kind <> """, "tone": "orange", "line": "x", "step": false}}""") >>= decodeAgent
      rowOf id kind = rowAct id kind "[]"
    map (map stoppable) [ rowOf "bjob3" "orphaned", rowAct "bjob3" "stalled" """["stop", "seen"]""", rowAct "bjob3" "long" """["stop", "seen"]""", rowAct "bjob3" "stalled" """["seen"]""", rowOf "a/b" "orphaned", rowAct "a/b" "stalled" """["stop"]""" ] `shouldEqual` [ Just true, Just true, Just true, Just false, Just false, Just false ]
    map (map (jobStatus 21600000.0)) [ rowOf "bjob3" "orphaned", rowOf "bjob3" "stalled" ] `shouldEqual` [ Just "orphaned · 6h 00m", Just "stuck · running 6h 00m" ]
    icon "orphaned" `shouldEqual` "⚠"
    let w = snd (runMock (world []) (stopOrphan "bjob3"))
    w.calls `shouldEqual` [ "POST ../v1/agents/bjob3/wrong" ]
    map stringify w.posted `shouldEqual` [ "{\"stop\":true}" ]
