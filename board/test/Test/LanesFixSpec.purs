-- | The lanes should-fixes (#2021, from the #2008 lanes review): `c` on Chat waiting behind its chip, the tab leaving a
-- | hidden lane, Wide only when it does something, and the grip's click slop. (#2026: the Graph tab is gone; its grip
-- | case went with it.)
module Test.LanesFixSpec where

import Prelude

import Component.BoardHelpers (ChatKey(..), Pane(..), boardView, chatKey, pastSlop, tabAfterHide)
import Component.Lanes (Lane(..))
import Component.Lanes as Lanes
import Data.Array (elem)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

spec :: Spec Unit
spec = describe "Lanes should-fixes (#2021)" do
  it "c: Chat shown but behind its chip comes on screen; on screen it hides; hidden it shows" do
    chatKey { shown: true, on: false } `shouldEqual` BringChat
    chatKey { shown: true, on: true } `shouldEqual` HideChat
    chatKey { shown: false, on: false } `shouldEqual` ShowChat
    -- a narrow window (2 fit) where Chat is shown but not on screen
    let l = Lanes.defaultLayout { order = [ LAgents, LChat, LTodos, LMrs ], last = Just LTodos }
    let v = boardView { layout: l, cap: 2, width: 700.0 }
    v.panes `shouldEqual` [ Agents, Todos ]
    chatKey { shown: not (elem LChat l.hidden), on: elem Chat v.panes } `shouldEqual` BringChat

  it "a hidden lane never holds the tab: it goes to the first lane on screen (not always Agents)" do
    let l = Lanes.defaultLayout { hidden = [ LChat, LAgents ] }
    let vin = { layout: l, cap: 4, width: 1500.0 }
    tabAfterHide vin Chat `shouldEqual` Todos
    tabAfterHide vin Agents `shouldEqual` Todos
    tabAfterHide vin Changes `shouldEqual` Changes
    let narrow = Lanes.defaultLayout { hidden = [ LChat ], order = [ LChat, LMrs, LAgents, LTodos ] }
    tabAfterHide { layout: narrow, cap: 2, width: 700.0 } Chat `shouldEqual` Changes

  it "a layout saved with Chat wide still draws: the saved width applies, held to what fits" do
    let d = Lanes.defaultLayout
    (boardView { layout: d { widths = M.singleton LChat 585.0 }, cap: 4, width: 1300.0 }).widths `shouldEqual` [ 457.0, 280.0, 280.0, 280.0 ]

  it "a grip moved under 3 px is a click, not a drag" do
    pastSlop 100.0 101.0 `shouldEqual` false
    pastSlop 100.0 102.9 `shouldEqual` false
    pastSlop 100.0 103.0 `shouldEqual` true
    pastSlop 100.0 97.0 `shouldEqual` true
