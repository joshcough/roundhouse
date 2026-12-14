-- | The Work view's Watchers line (to-do #480, docs/plans/2026-12-15-watchers.md): GET /v1/watchers decodes; each job
-- | shows its label, last run and next due; a late one (missed two runs) and a failing one say so in their own tone; a
-- | state from a newer bridge is drawn as unknown; no watchers, no line.
module Test.WatchersSpec where

import Prelude

import Bridge.Types.Watcher (Watcher, decodeWatchers)
import Component.AgentsPanel (watchersLine)
import Component.WatchersHelpers (watcherBit, watchersDue)
import Data.Array (elem, find)
import Data.Maybe (Maybe(..), fromMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (parse)

now :: Number
now = 1800000000000.0

minute :: Number
minute = 60000.0

-- | As bridge/watchers.mjs watchersView serves it (newest beat first).
page :: Array Watcher
page = fromMaybe [] $ decodeWatchers <$> parse
  """{"watchers": [
    {"id": "live-merge", "label": "Live merger", "at": 1799999880000, "everySec": 120, "nextAt": 1800000000000, "state": "error", "error": "roundhouse: gh pr view: HTTP 502", "okAt": 1799999640000},
    {"id": "ci-watch", "label": "CI failures", "at": 1799999820000, "everySec": 300, "nextAt": 1800000120000, "state": "ok"},
    {"id": "todo-sources", "label": "To-do sources", "at": 1799997600000, "everySec": 300, "nextAt": 1799997900000, "state": "late"},
    {"id": "next", "label": "From a newer bridge", "at": 1799999940000, "everySec": 60, "nextAt": 1800000000000, "state": "paused"},
    {"label": "no id: left out", "at": 1, "nextAt": 2}
  ]}"""

spec :: Spec Unit
spec = describe "the Watchers line (to-do #480)" do
  it "decodes the served page; an entry without an id is left out" do
    map _.id page `shouldEqual` [ "live-merge", "ci-watch", "todo-sources", "next" ]
    map _.state page `shouldEqual` [ "error", "ok", "late", "paused" ]
  it "an ok watcher: label, last run, next due" do
    map (watcherBit now) (find' "ci-watch") `shouldEqual` Just { tone: "ok", text: "CI failures · ran 3m ago · next in 2m", title: "CI failures: ok. Last run 3m ago; next in 2m." }
  it "a late watcher (missed two runs) says late and when it was due" do
    map (watcherBit now) (find' "todo-sources") `shouldEqual` Just { tone: "late", text: "To-do sources · late: ran 40m ago", title: "To-do sources: late (missed two runs). Last run 40m ago; it was due 35m ago." }
  it "a failing watcher shows its error" do
    map (watcherBit now) (find' "live-merge") `shouldEqual` Just { tone: "error", text: "Live merger · failing: roundhouse: gh pr view: HTTP 502", title: "Live merger: the last run failed (2m ago): roundhouse: gh pr view: HTTP 502" }
  it "a state this board does not know is unknown, never ok" do
    map (\w -> (watcherBit now w).tone) (find' "next") `shouldEqual` Just "unknown"
  it "the line names each watcher under its test id; none: no line" do
    let f = htmlFacts (watchersLine now page)
    elem "testid=ai.agents.watchers" f `shouldEqual` true
    elem "text=Watchers" f `shouldEqual` true
    elem "testid=ai.agents.watcher.todo-sources" f `shouldEqual` true
    elem "text=To-do sources · late: ran 40m ago" f `shouldEqual` true
    elem "text=Live merger · failing: roundhouse: gh pr view: HTTP 502" f `shouldEqual` true
    htmlFacts (watchersLine now []) `shouldEqual` [ "text=" ]
  it "asked at once, then once a minute" do
    watchersDue Nothing now `shouldEqual` true
    watchersDue (Just (now - 30000.0)) now `shouldEqual` false
    watchersDue (Just (now - minute)) now `shouldEqual` true
  where
  find' id = find (\w -> w.id == id) page
