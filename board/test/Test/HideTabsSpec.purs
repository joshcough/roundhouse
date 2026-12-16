-- | To-do #1007: "Hide this tab" in a lane's ⋯ takes a tab off the lane bar on every device of the bridge (served as
-- | host.hiddenTabs on GET /v1/watchers); Settings > General > Hidden tabs lists them, each with Show; the last tab on
-- | the bar is never hidden. To-do #1011: Check now on a watcher's own page reads again until the pass ended.
module Test.HideTabsSpec where

import Prelude

import Bridge.Types.Shell (browserShell)
import Bridge.Types.Watcher (Watcher, decodeBridgeHost, decodeWatchers)
import Component.Lanes (Lane(..), canHideTab, hideTab, showTab, tabsOffOf)
import Component.Settings (sheet)
import Component.SettingsTab (Tab(..))
import Component.WatchersHelpers (pageBehind, passRunning)
import Data.Array (elem)
import Data.Maybe (Maybe(..), fromMaybe)
import Test.PhoneSpec (settingsFacts)
import Test.ShellSpec (view)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

ws :: String -> Number -> Array Watcher
ws state at = fromMaybe [] $ decodeWatchers <$> parse
  ( """{"watchers": [{"id": "work", "label": "Work check", "at": """ <> show at <> """, "everySec": 600, "nextAt": 1800000600000, "state": """ <> show state <> """},
      {"id": "disk", "label": "Disk space", "at": 1799999000000, "everySec": 900, "nextAt": 1800000900000, "state": "ok"}]}"""
  )

spec :: Spec Unit
spec = describe "Hidden tabs (to-do #1007) and Check now's result (to-do #1011)" do
  it "the bridge serves the hidden tabs with its code host; an older bridge: none; an unknown slug is dropped" do
    map _.hiddenTabs (parse """{"host": {"id": "github", "label": "GitHub", "plan": true, "hiddenTabs": ["jira", "plan"]}}""" >>= decodeBridgeHost) `shouldEqual` Just [ "jira", "plan" ]
    map _.hiddenTabs (parse """{"host": {"id": "github", "label": "GitHub", "plan": true}}""" >>= decodeBridgeHost) `shouldEqual` Just []
    tabsOffOf [ "jira", "nope", "chat", "jira" ] `shouldEqual` [ LChat, LJira ]
  it "any tab on the bar may be hidden, never the last; Show puts it back" do
    let here = [ LChat, LAgents, LTodos, LMrs, LPlan, LJira ]
    hideTab here LJira [] `shouldEqual` [ LJira ]
    hideTab here LChat [ LJira ] `shouldEqual` [ LChat, LJira ]
    hideTab here LJira [ LJira ] `shouldEqual` [ LJira ]
    canHideTab [ LTodos ] LTodos `shouldEqual` false
    hideTab [ LTodos ] LTodos [ LChat ] `shouldEqual` [ LChat ]
    canHideTab [ LTodos, LJira ] LPlan `shouldEqual` false -- not on the bar (a GitLab bridge has no Plan)
    showTab LJira [ LChat, LJira ] `shouldEqual` [ LChat ]
  it "Settings > General > Hidden tabs: none yet says how; each hidden tab has Show; the tabs on the bar can be hidden; a refusal is said" do
    let
      v = (view browserShell false) { tab = General }
      none = settingsFacts (sheet v)
      some = settingsFacts (sheet v { hiddenTabs = [ { lane: LJira, name: "Jira" }, { lane: LPlan, name: "Plan" } ], tabsError = Just "at least one tab stays" })
    map (\x -> elem x none) [ "testid=board.hiddenTabs", "text=Hidden tabs", "testid=board.hiddenTabsNone", "testid=board.showTab.jira" ] `shouldEqual` [ true, true, true, false ]
    -- UI review: a phone draws no ⋯ on its lane, so the tabs on the bar can be hidden here too; the last one stays
    let bar = settingsFacts (sheet v { shownTabs = [ { lane: LTodos, name: "To do" }, { lane: LJira, name: "Jira" } ] })
    map (\x -> elem x bar) [ "testid=board.hideTabs", "testid=board.hideTabHere.jira", "testid=board.hideTabHere.todos", "text=The last tab stays." ] `shouldEqual` [ true, true, true, false ]
    let lastOne = settingsFacts (sheet v { shownTabs = [ { lane: LTodos, name: "To do" } ] })
    elem "text=The last tab stays." lastOne `shouldEqual` true
    map (\x -> elem x some) [ "testid=board.hiddenTab.jira", "testid=board.showTab.jira", "testid=board.showTab.plan", "text=Jira", "text=Show", "testid=board.hiddenTabsNone", "text=Not changed: at least one tab stays" ] `shouldEqual` [ true, true, true, true, true, false, true ]
  it "Check now: reads again while the pass runs; a page read before the pass ended is behind the minute's list" do
    passRunning "work" (ws "running" 1799999000000.0) `shouldEqual` true
    passRunning "work" (ws "ok" 1800000000000.0) `shouldEqual` false
    passRunning "gone" (ws "running" 1.0) `shouldEqual` false
    pageBehind (ws "running" 1799999000000.0) (ws "ok" 1800000000000.0) `shouldEqual` true
    pageBehind (ws "ok" 1799999000000.0) (ws "ok" 1800000000000.0) `shouldEqual` true
    pageBehind (ws "ok" 1800000000000.0) (ws "ok" 1800000000000.0) `shouldEqual` false
