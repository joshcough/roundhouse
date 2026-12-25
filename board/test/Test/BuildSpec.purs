-- | #2019 / #132: the new-version decision (Component.BuildHelpers.decideBuild: a bar, never a reload by itself), what
-- | his Reload keeps (Kept through sessionStorage's text), and the request bound that keeps the poll loop from freezing
-- | on one fetch that never answers (Bridge.Api.bounded).
module Test.BuildSpec where

import Prelude

import Bridge.Api (ApiError(..), bounded)
import Component.BuildHelpers (BuildVerdict(..), Kept, barText, decideBuild, installRequest, knownBuild, parseKept, showKept)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..))
import Data.Time.Duration (Milliseconds(..))
import Effect.Aff (delay, never)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

a :: String
a = "93b7099eddb6c57d"

b :: String
b = "0123456789abcdef"

base :: { bundled :: Boolean, mine :: String, served :: String }
base = { bundled: false, mine: a, served: b }

kept :: Kept
kept = { draft: "half a reply\nwith two lines \"quoted\" ✓", replying: Just { kind: "note", id: 412, ref: "#132", snippet: "Fixed the flash?" }, tab: "chat", chatFromBottom: Just 640.0, replyComment: true }

spec :: Spec Unit
spec = do
  describe "a new build (#2019, #132: never a reload by itself)" do
    it "the same build, or a side that does not know its build, is current" do
      decideBuild base { served = a } `shouldEqual` Current
      decideBuild base { served = "" } `shouldEqual` Current
      decideBuild base { mine = "" } `shouldEqual` Current
      decideBuild base { mine = "________________" } `shouldEqual` Current
      decideBuild base { served = "<html>" } `shouldEqual` Current
    it "a different build only shows the bar (there is no verdict that reloads)" do
      decideBuild base `shouldEqual` ShowBar
    it "the app's bundled board says it differs, or nothing" do
      decideBuild base { bundled = true } `shouldEqual` AppBehind
      decideBuild base { bundled = true, served = a } `shouldEqual` Current
      decideBuild base { bundled = true, served = "" } `shouldEqual` Current
    it "a stamp is 16 lower-case hex characters" do
      knownBuild a `shouldEqual` true
      knownBuild "93B7099EDDB6C57D" `shouldEqual` false
      knownBuild "93b7099eddb6c57" `shouldEqual` false
  describe "the app-behind notice's tap asks Claude to install (#1541)" do
    it "the message names the device; a second tap within five minutes sends nothing" do
      installRequest { last: 0.0, now: 1000.0, device: "iPad" } `shouldEqual` Just "Install the latest Roundhouse on my iPad"
      installRequest { last: 0.0, now: 1000.0, device: "iPhone" } `shouldEqual` Just "Install the latest Roundhouse on my iPhone"
      installRequest { last: 0.0, now: 1000.0, device: "Mac" } `shouldEqual` Just "Install the latest Roundhouse on my Mac"
      installRequest { last: 0.0, now: 1000.0, device: "" } `shouldEqual` Just "Install the latest Roundhouse"
      installRequest { last: 1000.0, now: 200000.0, device: "iPad" } `shouldEqual` Nothing
      installRequest { last: 1000.0, now: 301001.0, device: "iPad" } `shouldEqual` Just "Install the latest Roundhouse on my iPad"
  describe "the bar at the top (#132)" do
    it "a new build: 'A new version is available' with Reload" do
      barText { keyStale: false, newBuild: true, native: false } `shouldEqual` Just "A new version is available"
    it "a restarted bridge (old key) says so instead of reloading" do
      barText { keyStale: true, newBuild: false, native: false } `shouldEqual` Just "The bridge restarted. Reload to reconnect (your text is kept)"
      barText { keyStale: true, newBuild: true, native: false } `shouldEqual` Just "The bridge restarted. Reload to reconnect (your text is kept)"
    it "nothing to say, or the app's board: no bar" do
      barText { keyStale: false, newBuild: false, native: false } `shouldEqual` Nothing
      barText { keyStale: true, newBuild: true, native: true } `shouldEqual` Nothing
  describe "what his Reload keeps (#132)" do
    it "the composer text, the reply, the tab and the chat's place round-trip" do
      parseKept (showKept kept) `shouldEqual` Just kept
    it "at the bottom and no reply round-trips too" do
      let k = kept { replying = Nothing, chatFromBottom = Nothing, draft = "" }
      parseKept (showKept k) `shouldEqual` Just k
    it "anything unreadable restores nothing; an odd field is left out" do
      parseKept "" `shouldEqual` Nothing
      parseKept "nope" `shouldEqual` Nothing
      parseKept "{\"draft\":\"x\",\"chatFromBottom\":-5,\"replying\":{\"kind\":\"msg\"}}" `shouldEqual` Just { draft: "x", replying: Nothing, tab: "", chatFromBottom: Nothing, replyComment: false }
  describe "a request that never answers (stale data after a restart)" do
    it "ends as Unreachable after its bound, so the poll loop goes on" do
      r <- bounded 30.0 (never :: _ (Either ApiError Int))
      r `shouldEqual` Left Unreachable
    it "an answer inside the bound is kept" do
      r <- bounded 1000.0 (delay (Milliseconds 5.0) $> Right 7)
      r `shouldEqual` Right 7
