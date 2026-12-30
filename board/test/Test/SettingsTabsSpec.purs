-- | Settings' tabs (to-do #761, msg #900: "too much crammed into one … look at how we do it in other apps with tabs"):
-- | a row of tabs under the title, each section on one tab and only the open tab's sections drawn, Text size on General,
-- | Add-ons and Watchers each on their own, a tab with nothing on this device left out, the saved key reading back, and
-- | the gear's dot repeated on the tab that holds what it is about.
module Test.SettingsTabsSpec where

import Prelude

import Bridge.Types.Shell (browserShell)
import Component.Settings (Attention(..), sections, sheet, tabAttention)
import Component.SettingsTab (Tab(..), all, current, fromKey, key, label, prefKey, sectionTab, shown)
import Data.Array (elem, filter, length)
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), contains)
import Data.Traversable (for_)
import Test.PhoneSpec (settingsFacts)
import Test.ShellSpec (appShell, view)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

spec :: Spec Unit
spec = describe "Settings: tabs (to-do #761)" do
  let
    browser t = (view browserShell false) { tab = t }
    app t = (view appShell true) { tab = t }
    facts = settingsFacts <<< sheet
    sectionsDrawn f = filter (contains (Pattern "testid=board.settings.")) f

  it "seven tabs in order, with their words; the saved key reads back and anything else is no choice" do
    all `shouldEqual` [ General, Connection, Notifications, Watchers, Tokens, Addons, Advanced ]
    map label all `shouldEqual` [ "General", "Connection", "Notifications", "Watchers", "Tokens", "Add-ons", "Advanced" ]
    for_ all \t -> fromKey (key t) `shouldEqual` Just t
    fromKey "" `shouldEqual` Nothing
    fromKey "bridge" `shouldEqual` Nothing
    prefKey `shouldEqual` "settingsTab"

  it "every section has its tab: Text size and dictation on General, profiles and devices on Connection, the bridge on Advanced" do
    map (\s -> { id: s.id, tab: sectionTab s.id }) (sections (app General)) `shouldEqual`
      [ { id: "display", tab: General }
      , { id: "messagebox", tab: General }
      , { id: "origins", tab: General }
      , { id: "tabs", tab: General }
      , { id: "history", tab: General }
      , { id: "transcript", tab: General }
      , { id: "connection", tab: Connection }
      , { id: "notifications", tab: Notifications }
      , { id: "phone", tab: Connection }
      , { id: "dictation", tab: General }
      , { id: "watchers", tab: Watchers }
      , { id: "tokens", tab: Tokens }
      , { id: "addons", tab: Addons }
      , { id: "bridge", tab: Advanced }
      ]

  it "a browser draws six tabs (no Notifications: it has no section there); the app draws all seven" do
    shown (map _.id (sections (browser General))) `shouldEqual` [ General, Connection, Watchers, Tokens, Addons, Advanced ]
    shown (map _.id (sections (app General))) `shouldEqual` all
    let f = facts (browser General)
    elem "testid=board.settingsTabs" f `shouldEqual` true
    for_ [ General, Connection, Watchers, Tokens, Addons, Advanced ] \t -> elem ("testid=board.settingsTab." <> key t) f `shouldEqual` true
    elem "testid=board.settingsTab.notifications" f `shouldEqual` false
    elem "testid=board.settingsTab.notifications" (facts (app General)) `shouldEqual` true
    for_ [ "General", "Connection", "Watchers", "Tokens", "Add-ons", "Advanced" ] \w -> elem ("text=" <> w) f `shouldEqual` true

  it "to-do #920: the row is marked with its count of tabs (board.css lays 6 and 7 out as even rows when they do not fit), inside a bar of its own" do
    elem "class=settings-tabs tabs-6" (facts (browser General)) `shouldEqual` true
    elem "class=settings-tabs tabs-7" (facts (app General)) `shouldEqual` true
    elem "class=settings-tabbar" (facts (app General)) `shouldEqual` true

  it "only the open tab's sections are drawn, and exactly one tab is marked open" do
    sectionsDrawn (facts (browser General)) `shouldEqual` [ "testid=board.settings.display", "testid=board.settings.browser-notify", "testid=board.settings.messagebox", "testid=board.settings.origins", "testid=board.settings.tabs", "testid=board.settings.history", "testid=board.settings.transcript" ]
    sectionsDrawn (facts (browser Connection)) `shouldEqual` [ "testid=board.settings.connection", "testid=board.settings.phone" ]
    sectionsDrawn (facts (browser Watchers)) `shouldEqual` [ "testid=board.settings.watchers" ]
    sectionsDrawn (facts (browser Addons)) `shouldEqual` [ "testid=board.settings.addons" ]
    sectionsDrawn (facts (browser Advanced)) `shouldEqual` [ "testid=board.settings.bridge" ]
    sectionsDrawn (facts (app General)) `shouldEqual` [ "testid=board.settings.display", "testid=board.settings.messagebox", "testid=board.settings.origins", "testid=board.settings.tabs", "testid=board.settings.history", "testid=board.settings.transcript", "testid=board.settings.dictation" ]
    sectionsDrawn (facts (app Notifications)) `shouldEqual` [ "testid=board.settings.notifications" ]
    for_ all \t -> do
      let f = facts (app t)
      length (filter (_ == "class=settings-tab on") f) `shouldEqual` 1
      elem ("testid=board.settingsPage." <> key t) f `shouldEqual` true

  it "Text size is on General and nowhere else; the bridge's switches only on Advanced" do
    elem "testid=board.textSize" (facts (browser General)) `shouldEqual` true
    for_ [ Connection, Watchers, Addons, Advanced ] \t -> elem "testid=board.textSize" (facts (browser t)) `shouldEqual` false
    elem "testid=board.bridgeToggle.phoneRelay" (facts (browser Advanced)) `shouldEqual` true
    for_ [ General, Connection, Watchers, Addons ] \t -> elem "testid=board.bridgeToggle.phoneRelay" (facts (browser t)) `shouldEqual` false

  it "to-do #883: Dictation is a card titled Dictation like Text size's, not a bare heading over loose rows" do
    let f = facts (app General)
    elem "testid=board.dictationCard" f `shouldEqual` true
    length (filter (_ == "class=settings-card") f) `shouldEqual` 1
    length (filter (_ == "class=settings-card-title") f) `shouldEqual` 7 -- Text size, Message box (#527), Apps and devices (story #625), Hidden tabs (to-do #1007), Chat history (story #213), Save transcript (story #152), Dictation
    elem "text=Dictation" f `shouldEqual` true
    elem "testid=board.prefToggle.dictationWhere.mac" f `shouldEqual` true
    -- the section draws no h3 of its own: its only "Dictation" is the card's title
    length (filter (_ == "text=Dictation") f) `shouldEqual` 1
    elem "testid=board.dictationCard" (facts (browser General)) `shouldEqual` false

  it "story #213: General says how much chat history this device keeps (Counting… until it is read), in a browser and the app" do
    for_ [ browser General, app General ] \v -> do
      let f = facts v
      elem "testid=board.history" f `shouldEqual` true
      elem "text=Chat history on this device" f `shouldEqual` true
      elem "text=Counting…" f `shouldEqual` true
    let line = "12,345 messages kept (8.3 MB). Keeps up to 20,000 messages or 50 MB; after that the oldest are removed."
    elem ("text=" <> line) (facts ((browser General) { history = line })) `shouldEqual` true
    elem "testid=board.history" (facts (browser Connection)) `shouldEqual` false

  it "story #152: General has Save transcript, its line of this device's last save, Saving… while it runs, and what the press did" do
    for_ [ browser General, app General ] \v -> do
      let f = facts v
      elem "testid=board.transcript" f `shouldEqual` true
      elem "text=Save transcript" f `shouldEqual` true
      elem "testid=board.transcriptSave" f `shouldEqual` true
      elem "text=Checking…" f `shouldEqual` true
      elem "testid=board.transcriptNote" f `shouldEqual` false
    let
      line = "Not saved from this device yet: the first save holds the whole conversation."
      at t = (browser General) { transcript = t }
      busy = facts (at { busy: true, line, saved: false, note: Nothing })
      saved = facts (at { busy: false, line, saved: true, note: Just { text: "Saved 12 messages.", warn: false } })
      refused = facts (at { busy: false, line, saved: false, note: Just { text: "Not saved: the bridge is not answering", warn: true } })
    elem ("text=" <> line) busy `shouldEqual` true
    elem "text=Saving…" busy `shouldEqual` true
    elem "text=Saved 12 messages." saved `shouldEqual` true
    elem "class=settings-fact" saved `shouldEqual` true
    elem "testid=board.transcriptWhole" saved `shouldEqual` true -- once this device saved: the whole conversation again
    elem "testid=board.transcriptWhole" busy `shouldEqual` false
    elem "class=settings-warn" refused `shouldEqual` true
    elem "testid=board.transcript" (facts (browser Connection)) `shouldEqual` false

  it "a kept tab this device does not draw (Notifications, in a browser) opens the first tab instead" do
    current (map _.id (sections (browser Notifications))) Notifications `shouldEqual` General
    current (map _.id (sections (app Notifications))) Notifications `shouldEqual` Notifications
    sectionsDrawn (facts (browser Notifications)) `shouldEqual` [ "testid=board.settings.display", "testid=board.settings.browser-notify", "testid=board.settings.messagebox", "testid=board.settings.origins", "testid=board.settings.tabs", "testid=board.settings.history", "testid=board.settings.transcript" ]

  it "the gear's dot is repeated on its tab: a refused pairing on Connection, a refused bridge setting on Advanced" do
    let refusedPair = (browser General) { phoneError = Just "the relay did not answer" }
    tabAttention refusedPair Connection `shouldEqual` Just Problem
    tabAttention refusedPair Advanced `shouldEqual` Nothing
    elem "testid=board.settingsTabDot.connection.problem" (facts refusedPair) `shouldEqual` true
    let refusedSave = (browser General) { bridgeError = Just "pinned" }
    tabAttention refusedSave Advanced `shouldEqual` Just Problem
    tabAttention refusedSave Connection `shouldEqual` Nothing
    elem "testid=board.settingsTabDot.advanced.problem" (facts refusedSave) `shouldEqual` true
    length (filter (contains (Pattern "testid=board.settingsTabDot")) (facts (browser General))) `shouldEqual` 0
