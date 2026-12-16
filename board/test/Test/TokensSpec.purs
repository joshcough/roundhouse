-- | Settings > Tokens (story #194): the bridge's GET /v1/tokens (board/test/fixtures/tokens.json, the report of the
-- | made-up transcripts in tests/helpers/token-fixture.mjs) decodes; the tab shows the cost Roundhouse adds first, the
-- | work done anyway apart, each of the six parts with its items, a switch beside each part that can be turned off,
-- | each switch saying what turning it off loses, and the method; the app's board shows the switches read-only.
module Test.TokensSpec where

import Prelude

import Bridge.Types.Shell (browserShell)
import Bridge.Types.Tokens (TokensPage, decodeTokensPage, moneyFine, moneyText, pctText, tokensText)
import Component.Settings (SettingsView, sheet)
import Component.SettingsTab (Tab(..))
import Component.WatchersSettings (gitlabHostIdle)
import Data.Array (elem, filter, length)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), isJust)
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
view native tokens = { phone: Nothing, phoneQr: Nothing, phoneError: Nothing, open: true, bridge: Nothing, bridgeError: Nothing, bridgeUrl: Nothing, restarting: false, native, now: 1765850400000.0, shell: browserShell, profileForm: Nothing, removing: Nothing, watchers: Nothing, watchersError: Nothing, codeHost: Nothing, codeHostError: Nothing, codeHostNote: Nothing, codeHostAsk: Nothing, gitlabHost: gitlabHostIdle, watcher: Nothing, storyRepoDraft: { text: "", error: Nothing }, tokens, tokensError: Nothing, addons: Nothing, addonsError: Nothing, addonLog: Nothing, addonRemoving: Nothing, tab: Tokens, liveRoad: "", hiddenTabs: [], tabsError: Nothing, shownTabs: [] }

page :: Aff (Maybe TokensPage)
page = liftEffect (readTextFile UTF8 "test/fixtures/tokens.json") <#> \t -> parse t >>= decodeTokensPage

has :: String -> Array String -> Boolean
has = elem

spec :: Spec Unit
spec = describe "Settings, Tokens (story #194)" do
  it "the bridge's report decodes: six parts with items, overhead and baseline, the method, eight switches" do
    p <- page
    case p >>= _.report of
      Just r -> do
        map _.id r.parts `shouldEqual` [ "main", "workers", "reviewers", "watchers", "hooks", "skills" ]
        (r.overhead.week.usd > 0.0 && r.baseline.week.usd > 0.0) `shouldEqual` true
        (length r.measured > 0 && length r.estimated > 0) `shouldEqual` true
        length (filter (\pt -> length pt.items > 0) r.parts) `shouldEqual` 6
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
    for_ [ "main", "workers", "reviewers", "watchers", "hooks", "skills" ] \pid -> has ("testid=board.tokensPart." <> pid) f `shouldEqual` true
    for_ [ "watchers.ready", "workers.build", "reviewers.rounds", "skills.skill:coordinator" ] \i -> has ("testid=board.tokensItem." <> i) f `shouldEqual` true
    has "testid=board.tokensMethod" f `shouldEqual` true
    has "text=How this is counted" f `shouldEqual` true
    (length (filter (contains (Pattern " wakes this week, ")) f) > 0) `shouldEqual` true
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
    for_ [ "main", "hooks", "skills" ] \pid -> has ("testid=board.tokensNoSwitch." <> pid) f `shouldEqual` true
    has "testid=board.tokensLegend" f `shouldEqual` true
  it "the app's board shows them read-only and says where to change them" do
    p <- page
    has "testid=board.tokensReadOnly" (settingsFacts (sheet (view true p))) `shouldEqual` true
  it "before the first count: the switches, and what is happening" do
    p <- page
    let f = settingsFacts (sheet (view false (p <#> _ { report = Nothing })))
    has "testid=board.tokensEmpty" f `shouldEqual` true
    has "testid=board.tokenSwitchToggle.uiReview" f `shouldEqual` true
    isJust p `shouldEqual` true
  it "numbers in short words" do
    moneyText 3.651 `shouldEqual` "$3.65"
    moneyText 0.0123 `shouldEqual` "$0.01"
    moneyFine 0.0123 `shouldEqual` "$0.012"
    moneyText 0.004 `shouldEqual` "<$0.01"
    tokensText 2345678.0 `shouldEqual` "2.3M"
    tokensText 34567.0 `shouldEqual` "35k"
    pctText 0.004 `shouldEqual` "<1%"
    pctText 0.56 `shouldEqual` "56%"
