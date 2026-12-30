-- | Settings > Tokens (story #194): the bridge's GET /v1/tokens (board/test/fixtures/tokens.json, the report of the
-- | made-up transcripts in tests/helpers/token-fixture.mjs) decodes; the tab shows the cost Roundhouse adds first, the
-- | work done anyway apart, each of the four parts with its items, a switch beside each part that can be turned off,
-- | each switch saying what turning it off loses, and the method; the app's board shows the switches read-only.
module Test.TokensSpec where

import Prelude

import Bridge.Types.Shell (browserShell)
import Bridge.Types.Tokens (TokensPage, decodePace, decodeTokensPage, moneyFine, moneyText, pctText, tokensText)
import Component.Settings (SettingsView, sheet)
import Component.SettingsTab (Tab(..))
import Component.WatchersSettings (gitlabHostIdle)
import Data.Array (concatMap, elem, filter, length, take)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), isJust, maybe)
import Data.String (Pattern(..), contains)
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.PhoneSpec (settingsFacts)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

view :: Boolean -> Maybe TokensPage -> SettingsView
view native tokens = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: Nothing, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native, now: 1765850400000.0, shell: browserShell, profileForm: Nothing, removing: Nothing, watchers: Nothing, watchersError: Nothing, codeHost: Nothing, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, gitlabHost: gitlabHostIdle, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, ownUi: { form: Nothing, deleting: Nothing }, tokens, tokensError: Nothing, paceDraft: { used: Nothing, reset: Nothing, error: Nothing }, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab: Tokens, liveRoad: "", origins: { devices: [], apps: [], edit: Nothing, error: Nothing }, hiddenTabs: [], tabsError: Nothing, shownTabs: [], history: "", transcript: { busy: false, line: "", saved: false, note: Nothing }, messageBox: { on: true, works: true }, installs: Nothing }

page :: Aff (Maybe TokensPage)
page = liftEffect (readTextFile UTF8 "test/fixtures/tokens.json") <#> \t -> parse t >>= decodeTokensPage

has :: String -> Array String -> Boolean
has = elem

spec :: Spec Unit
spec = describe "Settings, Tokens (story #194)" do
  it "the bridge's report decodes: four parts with items, the overhead range, the four sources, baseline, the method, eight switches" do
    p <- page
    case p >>= _.report of
      Just r -> do
        map _.id r.parts `shouldEqual` [ "main", "workers", "reviewers", "watchers" ]
        (r.overhead.range.low.usd < r.overhead.range.best.usd && r.overhead.range.best.usd <= r.overhead.range.high.usd) `shouldEqual` true
        r.overhead.range.best.usd `shouldEqual` r.overhead.perDay.usd
        (r.sources.coordinator.perDay.usd > 0.0 && r.sources.bridgeOnlyCalls > 0 && r.sources.extraHelpers.perDay.usd > 0.0) `shouldEqual` true
        (r.overhead.week.usd > 0.0 && r.baseline.week.usd > 0.0) `shouldEqual` true
        (length r.measured > 0 && length r.estimated > 0) `shouldEqual` true
        length (filter (\pt -> length pt.items > 0) r.parts) `shouldEqual` 4
      Nothing -> fail "tokens.json does not decode"
    (map _.switches p <#> length) `shouldEqual` Just 8
  it "the tab: the cost Roundhouse adds first, the work done anyway apart, every part with its items, the method" do
    p <- page
    let f = settingsFacts (sheet (view false p))
    has "testid=board.settingsTab.tokens" f `shouldEqual` true
    has "testid=board.tokensHeadline" f `shouldEqual` true
    has "testid=board.tokensOverhead" f `shouldEqual` true
    has "testid=board.tokensBaseline" f `shouldEqual` true
    has "text=Added by Roundhouse" f `shouldEqual` true
    for_ [ "main", "workers", "reviewers", "watchers" ] \pid -> has ("testid=board.tokensPart." <> pid) f `shouldEqual` true
    has "testid=board.tokensPart.hooks" f `shouldEqual` false
    has "testid=board.tokensPart.skills" f `shouldEqual` false
    for_ [ "watchers.ready", "workers.build", "reviewers.rounds", "main.answer" ] \i -> has ("testid=board.tokensItem." <> i) f `shouldEqual` true
    has "testid=board.tokensMethod" f `shouldEqual` true
    has "text=How this is counted" f `shouldEqual` true
    (length (filter (contains (Pattern " wakes this week, ")) f) > 0) `shouldEqual` true
  it "the cost Roundhouse adds shows as about $X/day with its low and high, then the four sources in plain words" do
    p <- page
    let f = settingsFacts (sheet (view false p))
    case p >>= _.report of
      Just r -> do
        has ("text=" <> moneyText r.overhead.range.low.usd) f `shouldEqual` false -- the range is one sentence, not a bare figure
        has ("text=(low " <> moneyText r.overhead.range.low.usd <> " to high " <> moneyText r.overhead.range.high.usd <> ")") f `shouldEqual` true
        has ("text=" <> moneyText r.overhead.perDay.usd <> "/day") f `shouldEqual` true
      Nothing -> fail "tokens.json does not decode"
    has "testid=board.tokensRange" f `shouldEqual` true
    has "testid=board.tokensSources" f `shouldEqual` true
    for_ [ "coordinator", "bridgeOnly", "rebuilds", "extraHelpers" ] \k -> has ("testid=board.tokensSource." <> k) f `shouldEqual` true
    (length (filter (contains (Pattern "hooks and briefs")) f) > 0) `shouldEqual` false
  it "AC3: a switch beside each part that can be turned off, each saying what turning it off loses" do
    p <- page
    let f = settingsFacts (sheet (view false p))
    for_ [ "wakeReady", "wakeIdle", "workCheck", "fableReviewers", "planReview", "uiReview", "extraHelpers" ] \k -> has ("testid=board.tokenSwitchToggle." <> k) f `shouldEqual` true
    has "testid=board.tokenSwitchPick.reviewRounds" f `shouldEqual` true
    (length (filter (contains (Pattern "Off: ")) f) >= 7) `shouldEqual` true
    has "testid=board.tokensReadOnly" f `shouldEqual` false
    -- each switch names the rows it cuts and what they cost; a part with added cost and no switch says so
    (length (filter (contains (Pattern "Cuts: Plan reviews, ")) f) > 0) `shouldEqual` true
    (length (filter (contains (Pattern "Cuts: Extra review rounds, ")) f) > 0) `shouldEqual` true
    has "testid=board.tokensNoSwitch.main" f `shouldEqual` true
    has "testid=board.tokensLegend" f `shouldEqual` true
  it "thin bridge M11: the bridge serves ids; the board names parts, items and the method (views/tokens.mjs); a served word still wins" do
    p <- page
    let parts = maybe [] _.parts (p >>= _.report)
    map _.label parts `shouldEqual` [ "Main session", "Workers", "Reviewers", "Watchers" ]
    map _.help (filter (\pt -> pt.id == "reviewers") parts) `shouldEqual` [ "Agents that check a worker's code, plan or screen before it lands." ]
    map _.label (filter (\i -> i.id == "watchers.ready") (concatMap _.items parts)) `shouldEqual` [ "Ready to-dos (TODO READY, QUEUE READY)" ]
    (p >>= _.report <#> \r -> take 1 r.measured) `shouldEqual` Just [ "Tokens of every API call, from the usage Claude Code records in this profile's transcripts (input, cache writes, cache reads, output)." ]
    let f = settingsFacts (sheet (view false p))
    has "text=Main session" f `shouldEqual` true
    has "text=Building" f `shouldEqual` true
    let
      older = parse """{"report": {"total": {}, "overhead": {}, "baseline": {}, "method": {"measured": ["Old words"], "estimated": []}, "parts": [{"id": "main", "label": "Old main", "help": "Old help", "items": [{"id": "main.answer", "label": "Old answering"}, {"id": "main.new"}]}]}}""" >>= decodeTokensPage >>= _.report
      op = older <#> _.parts
    (op <#> map _.label) `shouldEqual` Just [ "Old main" ]
    (op <#> map _.help) `shouldEqual` Just [ "Old help" ]
    (op <#> concatMap (map _.label <<< _.items)) `shouldEqual` Just [ "Old answering", "main.new" ]
    (older <#> _.measured) `shouldEqual` Just [ "Old words" ]
    (older <#> \r -> length r.estimated) `shouldEqual` Just 3
  it "the app's board shows them read-only and says where to change them" do
    p <- page
    has "testid=board.tokensReadOnly" (settingsFacts (sheet (view true p))) `shouldEqual` true
  it "before the first count: the switches, and what is happening" do
    p <- page
    let f = settingsFacts (sheet (view false (p <#> _ { report = Nothing })))
    has "testid=board.tokensEmpty" f `shouldEqual` true
    has "testid=board.tokenSwitchToggle.uiReview" f `shouldEqual` true
    isJust p `shouldEqual` true
  it "plan pace (story #191): on, the pace line with its suggested limit, the facts and the reading's two fields; off, only the switch" do
    p <- page
    (p >>= _.pace <#> _.limit) `shouldEqual` Just (Just 2)
    (p >>= _.pace <#> _.resetField) `shouldEqual` Just "2026-12-19T14:00"
    let f = settingsFacts (sheet (view false p))
    for_ [ "board.tokensPace", "board.tokensPaceToggle", "board.tokensPaceLine", "board.tokensPaceFacts", "board.tokensPaceUsed", "board.tokensPaceReset", "board.tokensPaceSave" ] \k -> has ("testid=" <> k) f `shouldEqual` true
    has "text=Using it faster than an even pace: about 70% used, an even pace is 50% by now. Limit now: 2 workers at once (normally 3)." f `shouldEqual` true
    has "text=Plan pace" f `shouldEqual` true
    let off = settingsFacts (sheet (view false (p <#> \pg -> pg { pace = pg.pace <#> _ { on = false, status = "off" } })))
    has "testid=board.tokensPaceToggle" off `shouldEqual` true
    has "testid=board.tokensPaceLine" off `shouldEqual` false
    has "testid=board.tokensPaceSave" off `shouldEqual` false
    has "testid=board.tokensPace" (settingsFacts (sheet (view false (p <#> _ { pace = Nothing })))) `shouldEqual` false
    let bad = settingsFacts (sheet ((view false p) { paceDraft = { used: Just "150", reset: Nothing, error: Just "Used so far must be a number from 0 to 100." } }))
    has "testid=board.tokensPaceError" bad `shouldEqual` true
    has "text=Used so far must be a number from 0 to 100." bad `shouldEqual` true
    has "testid=board.tokensPaceError" f `shouldEqual` false
  it "plan pace words (thin bridge M10): made here from the served numbers; an older bridge's served words; a status this board does not know" do
    let
      typed = """{"on":true,"status":"ahead","limit":2,"base":3,"at":1765850400000,"line":"","facts":[],"reading":{"used":62,"resetAt":1766152800000,"at":1765814400000},"usedNow":70,"evenNow":50,"since":{"tokens":800000,"usd":8,"pct":8},"resetField":"2026-12-19T14:00","source":"typed","by":null,"window":null}"""
      month = """{"on":true,"status":"on track","limit":1,"base":3,"at":1765850400000,"line":"","facts":[],"reading":null,"usedNow":null,"evenNow":null,"since":null,"resetField":"","source":"auto","by":"spend_limit","window":{"period":"monthly","left":10,"resetsAt":1766714400000}}"""
      byFive = """{"on":true,"status":"ahead","limit":1,"base":3,"at":1765850400000,"line":"","facts":[],"reading":null,"usedNow":62,"evenNow":54,"since":null,"resetField":"","source":"auto","by":"five_hour","window":{"left":19,"resetsAt":1765858620000}}"""
      older = """{"on":true,"status":"ahead","limit":2,"base":3,"line":"Served line.","facts":["Served fact."]}"""
      newer = """{"on":true,"status":"cruising","limit":2,"base":3,"at":1765850400000,"line":"A newer bridge's line.","facts":["Its fact."]}"""
      off = """{"on":false,"status":"off","limit":null,"base":2,"at":1765850400000,"line":"","facts":[]}"""
      words j = parse j >>= decodePace <#> \p -> { line: p.line, facts: p.facts }
    words typed `shouldEqual` Just { line: "Using it faster than an even pace: about 70% used, an even pace is 50% by now. Limit now: 2 workers at once (normally 3).", facts: [ "Your reading: 62% used, entered 10 h ago. Resets in 3 d 12 h.", "Since the reading this Mac used 800k tokens, about 8% more of the plan.", "Use on other computers is not counted here: enter a new reading to catch it up." ] }
    words month `shouldEqual` Just { line: "This month: 10% left, resets in 10d. Limit now: 1 worker at once (normally 3).", facts: [ "From Claude Code's own figures: see Plan usage above." ] }
    words byFive `shouldEqual` Just { line: "Using it faster than an even pace: about 62% used, an even pace is 54% by now. Limit now: 1 worker at once (normally 3), set by the 5-hour limit: 19% left, resets in 2h 17m.", facts: [ "From Claude Code's own figures: see Plan usage above." ] }
    words older `shouldEqual` Just { line: "Served line.", facts: [ "Served fact." ] }
    words newer `shouldEqual` Just { line: "A newer bridge's line.", facts: [ "Its fact." ] }
    words off `shouldEqual` Just { line: "Pacing is off: up to 2 workers at once.", facts: [] }
  it "numbers in short words" do
    moneyText 3.651 `shouldEqual` "$3.65"
    moneyText 0.0123 `shouldEqual` "$0.01"
    moneyFine 0.0123 `shouldEqual` "$0.012"
    moneyText 0.004 `shouldEqual` "<$0.01"
    tokensText 2345678.0 `shouldEqual` "2.3M"
    tokensText 34567.0 `shouldEqual` "35k"
    pctText 0.004 `shouldEqual` "<1%"
    pctText 0.56 `shouldEqual` "56%"
