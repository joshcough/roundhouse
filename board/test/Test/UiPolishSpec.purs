-- | To-dos #2198 and #2204: small fixes from the Fable reviews of the top bar (PR #462), the waiting rows (PR #464) and the
-- | job parts (PR #469). One tap switches the top bar's popovers (opening one closes the rest); the ? sheet says the lane's
-- | own word (PRs or MRs) and agents; "?" has a name; the plan popover has a key for its tick and colours; a closed
-- | waiting row's line is in pieces (one per wait) so the board can count what a cut line hides; the Blocked header's
-- | note keeps its space under a finger.
module Test.UiPolishSpec where

import Prelude

import Bridge.Types.PlanUsage (decodePlanUsage)
import Component.Board (closePopovers, header, initialState)
import Component.PlanPopover (legend, rows)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (all, elem, filter)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Data.Tuple (fst, snd)
import Effect.Class (liftEffect)
import Effect.Ref as Ref
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoBlockedWhySpec as Why
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Keys (keyList)

-- 2026-12-21 12:00 UTC
now :: Number
now = 1797854400000.0

-- the week half gone and 70% used (ahead of the time: amber), the 5-hour window at 20%
warnJson :: String
warnJson = "{\"windows\":[{\"key\":\"seven_day\",\"label\":\"This week\",\"used\":70,\"resetsAt\":" <> show (now + 3.5 * 86400000.0) <> "},{\"key\":\"five_hour\",\"label\":\"5-hour\",\"used\":20,\"resetsAt\":" <> show (now + 2.5 * 3600000.0) <> "}]}"

spec :: Spec Unit
spec = describe "UI polish from the reviews (to-dos #2198, #2204)" do
  it "opening a popover closes the others: the plan, the connection, the notices, the Claude menu and its confirm" do
    ref <- liftEffect (Ref.new "")
    let
      st = (initialState { key: "k", token: ref, native: false }) { planPop = true, connPop = true, noticesOpen = true, sessionMenu = true, sessionAsk = Just "clear" }
      c = closePopovers st
    [ c.planPop, c.connPop, c.noticesOpen, c.sessionMenu ] `shouldEqual` [ false, false, false, false ]
    c.sessionAsk `shouldEqual` Nothing
  it "the ? sheet says the changes lane's own word and agents, never workers" do
    let
      words many = map (\t -> fst t <> " " <> snd t) (keyList many)
      prs = words "PRs"
    filter (contains (Pattern "MRs")) prs `shouldEqual` []
    filter (contains (Pattern "worker")) prs `shouldEqual` []
    elem "1 2 3 show Work, To do, PRs (a lane with no room takes the last place)" prs `shouldEqual` true
    elem "/ search chat, to-dos, agents and PRs (the magnifier in the header too)" prs `shouldEqual` true
    filter (contains (Pattern "PRs")) (words "MRs") `shouldEqual` []
  it "the header's ? says whether its sheet is open" do
    ref <- liftEffect (Ref.new "")
    let
      s0 = initialState { key: "k", token: ref, native: false }
      closed = htmlFacts (header s0)
      opened = htmlFacts (header s0 { keysOpen = true })
    elem "testid=board.keys" closed `shouldEqual` true
    elem "aria-expanded=true" closed `shouldEqual` false
    elem "aria-expanded=true" opened `shouldEqual` true
  it "the plan popover's key: the tick, amber when a window is used ahead of its time, red only when one is at 90%" do
    let p = hush (jsonParser warnJson) >>= decodePlanUsage
    map (\u -> map _.key (legend (rows 0.0 now u))) p `shouldEqual` Just [ "used", "tick", "warn" ]
    map (\u -> map _.text (legend (rows 0.0 now u))) p `shouldEqual` Just [ "used", "time gone", "used faster than time passes" ]
    legend [] `shouldEqual` []
  it "a closed waiting row's line is one piece per wait, joined the whole line; the Blocked note keeps its space" do
    let f = Why.facts [] []
    elem "text=Waits on #20 Ship the fix" f `shouldEqual` true
    elem "text=, #22 Write the release note" f `shouldEqual` true
    elem "text=\x00a0· each waits on other work" f `shouldEqual` true
    all (\s -> not (contains (Pattern "text= · each") s)) f `shouldEqual` true
