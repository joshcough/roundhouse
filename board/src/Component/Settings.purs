-- | The board's Settings (msgs #456 / #458): a gear in the header, left of ?, opens Settings as a full-window page over
-- | the panes (msg #495, to-do #327: the side sheet was too narrow); Close or Esc goes back to the panes as they were
-- | (they stay mounted underneath). Under the title a row of tabs (to-do #761, Component.SettingsTab; to-do #920: it wraps
-- | into two rows where it does not fit, never cut or scrolled sideways): General,
-- | Connection, Notifications, Watchers, Add-ons, Advanced; one tab's sections show at a time, side by side when the
-- | window is wide, one column on a phone; the tab open last comes back. Each section is one entry of `sections` (a
-- | title and its body) and sits on the tab SettingsTab.sectionTab names, so a new one is one more entry there and one
-- | more field in SettingsView. The gear carries a small dot when something wants him: amber while a device
-- | pairing is waiting or the relay has used 80% of the free daily requests, red when the last Pair / Forget was refused
-- | or the relay is at 95%.
-- |
-- | Bridge (to-do #290, bridge/settings.mjs): the relay's switches and address and Mac-confirm, each with one grey line
-- | of what it does (the bridge's words, #312), and "Restart needed" only while a saved change waits; the rest of the
-- | bridge's settings and where each value comes from, read-only; Restart bridge. On the app's bundled
-- | board the same, read-only: the app changes them itself, signed with Face ID.
-- |
-- | Profiles (to-do #352, first; to-do #837, Component.ConnectionSettings): which bridge this board talks to and how
-- | (Bridge.Types.Shell). In the app: a card for every profile it keeps, with its address and its relay, Use to switch
-- | (the app reloads the board on that bridge), Edit, Delete, and Add profile: one sheet with both. In a browser: This
-- | Mac, the bridge that served the page.
-- | This device (the app only): its own switches (notifications, dictation), drawn from what the app sends. In the app
-- | a Bridge change or a Forget goes to the app, which signs it with Face ID (Shell.admin: only with a relay pairing).
-- |
-- | This Mac's devices (docs/phone-approvals.md; "device", not "phone", msg #496: he pairs iPads too): the relay's one line, each
-- | paired device on its own row (name, code, when the bridge last heard from it, its own Forget; to-do #341), Pair a
-- | device / Pair another device, the pairing QR code while one is open, and a refusal's words. On the app's bundled
-- | board the bridge sends no `phone`: the rows come from the Bridge settings' list, read-only (the app forgets one in
-- | its own Settings, with Face ID). With the bridge's setting off (no `phone` in its status) the
-- | section says so and offers nothing.
module Component.Settings
  ( SettingsView
  , Qr
  , Section
  , Attention(..)
  , attention
  , sections
  , profileChip
  , gearButton
  , usageGauge
  , usageOf
  , sheet
  , sheetWith
  , openTab
  , tabAttention
  , textSizeRow
  ) where

import Prelude

import Bridge.Types.BridgeSettings (BridgeSettings, Setting, restartLine, secondsChoices, secondsText, settingGroups, settingNote)
import Bridge.Types.Phone (Device, Phone, Usage, gaugeShown, meterPct, meterText, pctText, phoneLine, qrRuns, usagePeak, usageSource, usageWarning)
import Bridge.Types.Watcher (WatchersPage)
import Component.Origins (OriginsView)
import Component.Notices (askApproval)
import Component.Menu as Menu
import Component.WatchersSettings (GitlabHostField, OwnUi, glabWords, hostLogin, watcherNameOn, watchersBody)
import Web.UIEvent.KeyboardEvent as KE
import Bridge.Types.CodeHost (CodeHost)
import Bridge.Types.Installs (Installs)
import Component.Installs as InstallsView
import Data.String (Pattern(..), joinWith, split, stripPrefix)
import Data.Foldable (intercalate)
import Bridge.Types.Addon (AddonsPage)
import Component.AddonsSettings (addonsBody)
import Bridge.Types.Tokens (TokensPage)
import Component.TokensSettings (tokensBody)
import Bridge.Types.Shell (Pref, Shell, chipName, liveProfile, unpaired)
import Component.ConnectionSettings (ProfileForm, connectionBody)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.Capture (Camera, beside)
import Component.SettingsTab (Tab(..))
import Component.Lanes (Lane, laneSlug)
import Component.SettingsTab as Tab
import Component.View (secret, testId)
import Data.Array (concatMap, elem, filter, find, length, null, (..))
import Data.Int (toNumber)
import Data.Int (fromString) as Int
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Utils.Time (ago)
import Utils.TextSize (TextSize(..))
import Utils.TextSize as TextSize
import Data.Number (cos, pi, sin)
import Data.String.CodeUnits as SCU
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Web.UIEvent.MouseEvent as ME
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

type Qr = { rows :: Array String, expiresAt :: Number, text :: String }

-- | What Settings draws from the board's state: the status's `phone` (Nothing: phone approvals are off), the open
-- | pairing code, the last refusal's words, and whether the sheet is open.
-- | Bridge: GET /v1/bridge/settings's answer (Nothing: not read yet, or an older bridge), a refusal's words, the relay
-- | address being typed, Restart pressed and not back yet, and whether this is the app's bundled board (read-only).
type SettingsView =
  { phone :: Maybe Phone
  , phoneQr :: Maybe Qr
  , phoneError :: Maybe String
  , open :: Boolean
  , bridge :: Maybe BridgeSettings
  , bridgeError :: Maybe String
  , bridgeUrl :: Maybe String
  , restarting :: Boolean
  , native :: Boolean
  , now :: Number
  , shell :: Shell
  , profileForm :: Maybe ProfileForm
  , removing :: Maybe String
  , watchers :: Maybe WatchersPage
  , watchersError :: Maybe String
  , codeHost :: Maybe CodeHost -- story #175 (Nothing: not read yet, or an older bridge: no section)
  , codeHostError :: Maybe String
  , codeHostNote :: Maybe String
  , codeHostAsk :: Maybe String -- the host tapped, asked about before it is changed
  , gitlabHost :: GitlabHostField -- to-do #1069, #998, #1000: the GitLab host field, Save and check's result
  , watcher :: Maybe String -- Settings > Watchers: the watcher whose own page is open (Nothing: the list; to-do #838)
  , storyRepoDraft :: { text :: String, error :: Maybe String } -- Settings > Watchers > Stories: the repo being typed, and why Add refused it (story #149)
  , ownUi :: OwnUi -- story #432: your own watchers' form and Delete question
  , tokens :: Maybe TokensPage -- Settings > Tokens (story #194)
  , tokensError :: Maybe String
  , paceDraft :: { used :: Maybe String, reset :: Maybe String, error :: Maybe String } -- Settings > Tokens > Plan pace: the reading as he types it (Nothing: the saved value; story #191)
  , addons :: Maybe AddonsPage
  , addonsError :: Maybe String
  , addonLog :: Maybe String
  , addonRemoving :: Maybe String
  , tab :: Tab -- the tab that is open (to-do #761)
  , liveRoad :: String -- the road the live profile is on now (the app's `road` event): direct | relay | demo | ""
  , hiddenTabs :: Array { lane :: Lane, name :: String } -- to-do #1007: the tabs hidden on this bridge (a lane's ⋯ "Hide this tab")
  , origins :: OriginsView -- story #625: the devices and apps his messages came from
  , tabsError :: Maybe String -- why the last Hide or Show was refused
  , shownTabs :: Array { lane :: Lane, name :: String } -- the tabs on the lane bar now (Hide a tab, here too: a phone draws no ⋯)
  , history :: String -- story #213: how much chat history this device keeps, and the bound ("": not read yet)
  , transcript :: { busy :: Boolean, line :: String, saved :: Boolean, note :: Maybe { text :: String, warn :: Boolean } } -- story #152: Save transcript
  , installs :: Maybe { list :: Installs, error :: Maybe String, tz :: Number } -- to-do #3300 (Nothing: an older bridge: no card)
  , messageBox :: { on :: Boolean, works :: Boolean } -- #527: formatting as he types in the message box; whether this page can
  }

-- | One section of the sheet: its id (data-testid "board.settings.<id>"), title and body.
type Section w = { id :: String, title :: String, body :: Array (HH.HTML w Action) }

data Attention = Waiting | Problem | BudgetLow | BudgetOut

derive instance Eq Attention

instance Show Attention where
  show = case _ of
    Waiting -> "waiting"
    Problem -> "problem"
    BudgetLow -> "budget-low"
    BudgetOut -> "budget-out"

-- | What the gear's dot says: a refusal first, the relay at 95% of the free day, a pairing waiting (its code on screen,
-- | or the bridge waiting for a scan or the typed code), the relay at 80%; nothing otherwise.
attention :: SettingsView -> Maybe Attention
attention v =
  let
    level = maybe "ok" _.level (usageOf v)
    pairingWaits = case v.phone of
      Just p -> isJust v.phoneQr || maybe false (\pg -> pg.state == "waiting" || pg.state == "confirm") p.pairing
      Nothing -> false
  in
    if isJust v.phoneError || isJust v.bridgeError then Just Problem
    else if level == "error" then Just BudgetOut
    else if pairingWaits then Just Waiting
    else if level == "warn" then Just BudgetLow
    else Nothing

-- | The same dot on the tab that holds what the gear's dot is about (to-do #761): a refused pairing or Forget, a pairing
-- | waiting and the relay's budget are on Connection (Devices); a refused bridge setting is on Advanced.
tabAttention :: SettingsView -> Tab -> Maybe Attention
tabAttention v = case _ of
  Connection -> attention v { bridgeError = Nothing }
  Advanced -> if isJust v.bridgeError then Just Problem else Nothing
  _ -> Nothing

-- | To-do #544 (Settings had grown long): Connection first (which Mac, its address, its relay pairing and its road), then
-- | Notifications, Devices, Dictation (the app's own switches), Watchers, Add-ons, and Advanced (the bridge's settings) last.
-- | To-do #761: Display (Text size) leads, and each section is drawn on its tab (SettingsTab.sectionTab).
sections :: forall w. SettingsView -> Array (Section w)
sections v | unpaired v.shell = [ connectionSection v ] -- story #250: no Mac yet, so nothing else to set or show
sections v =
  [ displaySection v ]
    -- #2010: a browser's notifications switch, on General under Text size (review: it was below the fold): the page
    -- alone (no shell), or its own Link shell (it pastes the pairing text and has a This Mac); never an app (its
    -- Notifications tab holds its own)
    <> (if not v.shell.app || (v.shell.paste && not v.shell.alone) then [ browserNotifySection ] else [])
    <> maybe [] (\i -> [ { id: "installs", title: "", body: [ InstallsView.card { now: v.now, tz: i.tz, error: i.error } i.list ] } ]) v.installs -- to-do #3300
    <> [ messageBoxSection v, originsSection v, tabsSection v, historySection v, transcriptSection v ]
    <> (if isJust v.codeHost || isJust v.codeHostError then [ codeHostSection v ] else [])
    <> [ connectionSection v ]
    <> (if v.shell.app && (length notifPrefs > 0 || length pushes > 0) then [ notificationsSection v ] else [])
    <> [ phoneSection v ]
    <> (if v.shell.app && length otherPrefs > 0 then [ dictationSection otherPrefs ] else [])
    <> [ watchersSection v, tokensSection v, addonsSection v, bridgeSection v ]
  where
  notifPrefs = filter (\p -> elem p.key notificationKeys) v.shell.prefs
  otherPrefs = filter (\p -> not (elem p.key notificationKeys) && not (isShareKey p.key)) v.shell.prefs
  pushes = filter (isJust <<< _.push) v.shell.profiles

-- | This device's switches that are about notifications and the Lock Screen (story #325); the rest are dictation's.
notificationKeys :: Array String
notificationKeys = [ "notifications", "agentNotices" ] <> lockScreenKeys

-- | The app's switch that shares its Macs with the person's other apps, and the question it asks (drawn under Profiles).
isShareKey :: String -> Boolean
isShareKey k = k == "shareMacs" || isJust (stripPrefix (Pattern "shareMacs.") k)

-- | Story #325: the Live Activity and the names switch (the app sends them on an iPhone with the widgets), in their own card.
lockScreenKeys :: Array String
lockScreenKeys = [ "liveActivity", "lockScreenDetails" ]

-- | The header's profile chip (to-do #352): the live profile's name when there is more than one; it opens Settings.
profileChip :: forall w. SettingsView -> HH.HTML w Action
profileChip v = case chipName v.shell of
  Just n -> HH.button [ cls [ "chip", "profile-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SettingsShow Connection, testId "board.profileChip", HP.title "Profile: switch in Settings", HP.attr (HH.AttrName "aria-label") ("Profile " <> n <> ". Switch in Settings") ] [ HH.text n ]
  Nothing -> HH.text ""

-- | Today's count against Cloudflare's free day (to-do #359): the Mac's board reads it in the status's phone, the app's
-- | bundled board in the bridge settings (the bridge sends it no phone).
usageOf :: SettingsView -> Maybe Usage
usageOf v = case v.phone >>= _.usage of
  Just u -> Just u
  Nothing -> v.bridge >>= _.usage

-- | The header's small gauge (to-do #359), left of the gear, once the day is half used: a bar and its percent, amber
-- | from 80% and red from 95% like the warnings; it opens Settings, where the meter is.
usageGauge :: forall w. SettingsView -> HH.HTML w Action
usageGauge v = case usageOf v of
  Just u | gaugeShown u ->
    let
      p = usagePeak u
      tip = "Relay: " <> pctText p <> "% of today's free Cloudflare requests used"
    in
      HH.button
        [ cls [ "relay-gauge", u.level ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SettingsShow Connection, testId "board.relayGauge", HP.title tip, HP.attr (HH.AttrName "aria-label") tip ]
        [ bar "relay-gauge-bar" 36.0 p, HH.span [ cls [ "relay-gauge-pct" ] ] [ HH.text (pctText p <> "%") ] ]
  _ -> HH.text ""

-- | A meter bar drawn in SVG (the CSP allows no inline style, so no width: style): a track and its fill, pct of 100.
bar :: forall w i. String -> Number -> Number -> HH.HTML w i
bar c w pct =
  SE.svg [ SA.class_ (HH.ClassName c), SA.viewBox 0.0 0.0 100.0 6.0, SA.width w, SA.height 6.0, SA.preserveAspectRatio Nothing SA.Slice, HP.attr (HH.AttrName "aria-hidden") "true" ]
    [ SE.rect [ SA.class_ (HH.ClassName "usage-track"), SA.x 0.0, SA.y 0.0, SA.width 100.0, SA.height 6.0 ]
    , SE.rect [ SA.class_ (HH.ClassName "usage-fill"), SA.x 0.0, SA.y 0.0, SA.width pct, SA.height 6.0 ]
    ]

gearButton :: forall w. SettingsView -> HH.HTML w Action
gearButton v =
  let
    a = attention v
    tip = "Settings" <> case a of
      Just Problem -> " (a device request was refused)"
      Just Waiting -> " (a device pairing is waiting)"
      Just BudgetLow -> " (the relay has used 80% of today's free requests)"
      Just BudgetOut -> " (the relay has used 95% of today's free requests)"
      Nothing -> ""
  in
    HH.button
      [ cls [ "help-btn", "gear-btn", clsIf v.open "open" ]
      , HP.id "settings-btn"
      , HP.type_ HP.ButtonButton
      , HE.onClick \_ -> ToggleSettings
      , testId "board.settingsBtn"
      , HP.title tip
      , HP.attr (HH.AttrName "aria-label") tip
      , HP.attr (HH.AttrName "aria-haspopup") "dialog"
      , HP.attr (HH.AttrName "aria-expanded") (if v.open then "true" else "false")
      ]
      [ gear
      , maybe (HH.text "") (\at -> HH.span [ cls [ "gear-dot", show at ], testId ("board.settingsDot." <> show at) ] []) a
      ]
  where
  gear =
    SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 16.0, SA.height 16.0, HP.attr (HH.AttrName "aria-hidden") "true" ]
      ( [ SE.circle [ SA.cx 8.0, SA.cy 8.0, SA.r 4.6, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6 ]
        , SE.circle [ SA.cx 8.0, SA.cy 8.0, SA.r 1.7, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.4 ]
        ]
          <> map tooth (0 .. 7)
      )
  tooth i =
    let
      t = toNumber i * pi / 4.0
    in
      SE.line [ SA.x1 (8.0 + 4.6 * cos t), SA.y1 (8.0 + 4.6 * sin t), SA.x2 (8.0 + 6.8 * cos t), SA.y2 (8.0 + 6.8 * sin t), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 2.2 ]

-- | The tab drawn: the one picked last, while this device has it.
openTab :: SettingsView -> Tab
openTab v = Tab.current (map _.id (sections v)) v.tab

-- | The full-window page (msg #495): its head (Settings, Close), the tabs (to-do #761) and the open tab's sections in
-- | one column (to-do #838: one bounded column on every tab, so a wide window has no split hairline and no empty half).
-- | The tabs are one row of plain words, the open one underlined in gold (the style guide's selected tab); on a phone
-- | or at a large Text size the row scrolls sideways instead of wrapping. A section whose title would only repeat its
-- | tab's name has none.
sheet :: forall w. SettingsView -> HH.HTML w Action
sheet = sheetWith Nothing

-- | The same with the camera button beside its Close (story #512, phase 5).
sheetWith :: forall w. Maybe Camera -> SettingsView -> HH.HTML w Action
sheetWith camera v =
  HH.div [ cls [ "settings" ], testId "board.settings", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-label") "Settings" ]
    [ HH.div [ cls [ "settings-panel" ] ]
        [ HH.div [ HP.id "settings-top" ] [] -- where a page starts: the head under it stays in view (to-do #3383)
        , HH.div [ cls [ "settings-head" ] ]
            [ HH.h2_ [ HH.text "Settings" ]
            , if unpaired v.shell then HH.text "" else beside camera "settings" $ HH.button [ HP.id "settings-close", cls [ "chip", "settings-close" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleSettings, testId "board.settingsClose", HP.attr (HH.AttrName "aria-label") "Close settings" ] [ HH.text "Close" ]
            ]
        , HH.div [ cls [ "settings-tabbar" ] ]
            [ HH.div [ cls [ "settings-tabs", "tabs-" <> show (length tabs) ], testId "board.settingsTabs", HP.attr (HH.AttrName "role") "tablist", HP.attr (HH.AttrName "aria-label") "Settings" ] (map tabButton tabs) ]
        , HH.div [ cls [ "settings-sections" ], HP.id "settings-page", testId ("board.settingsPage." <> Tab.key open), HP.attr (HH.AttrName "role") "tabpanel", HP.attr (HH.AttrName "aria-labelledby") (tabId open) ]
            (map section (filter (\sc -> Tab.sectionTab sc.id == open) secs))
        ]
    ]
  where
  secs = sections v
  tabs = Tab.shown (map _.id secs)
  open = openTab v
  tabId t = "settings-tab-" <> Tab.key t
  tabButton t =
    HH.button
      [ cls [ "settings-tab", clsIf (t == open) "on" ]
      , HP.id (tabId t)
      , HP.type_ HP.ButtonButton
      , HE.onClick \_ -> SettingsTabPick t
      , testId ("board.settingsTab." <> Tab.key t)
      , HP.attr (HH.AttrName "role") "tab"
      , HP.attr (HH.AttrName "aria-selected") (if t == open then "true" else "false")
      , HP.attr (HH.AttrName "aria-controls") "settings-page"
      ]
      [ HH.span [ cls [ "settings-tab-label" ] ]
          [ HH.text (Tab.label t)
          , maybe (HH.text "") (\at -> HH.span [ cls [ "gear-dot", "tab-dot", show at ], testId ("board.settingsTabDot." <> Tab.key t <> "." <> show at) ] []) (tabAttention v t)
          ]
      ]
  section sc = HH.section [ cls [ "settings-section", "settings-section-" <> sc.id ], testId ("board.settings." <> sc.id) ] ((if sc.title == "" then [] else [ HH.h3_ [ HH.text sc.title ] ]) <> sc.body)

-- | Display (General's first section): Text size, in a card.
displaySection :: forall w. SettingsView -> Section w
displaySection v = { id: "display", title: "", body: [ textSizeRow (fromMaybe Default v.shell.textSize) ] }

-- | #527: Message box (General, under Text size): formatting as he types, or the plain text box. Kept on this device.
messageBoxSection :: forall w. SettingsView -> Section w
messageBoxSection v =
  { id: "messagebox"
  , title: ""
  , body:
      [ HH.div [ cls [ "settings-card", "settings-messagebox" ], testId "board.messageBox" ]
          [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Message box" ]
          , HH.div [ cls [ "bridge-setting" ] ]
              [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                  [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked v.messageBox.on, HE.onChecked RichBoxSet, testId "board.messageBox.rich" ]
                  , HH.span [ cls [ "bridge-label" ] ] [ HH.text "Show formatting as you type" ]
                  , HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text "Code, bold, italic and lists take their look in the box. What is sent is the same either way." ]
                  ]
              , if v.messageBox.on && not v.messageBox.works then HH.div [ cls [ "bridge-note", "pref-status" ], testId "board.messageBox.status" ] [ HH.text "Not working on this page, so the plain box is used. Opening the board again tries it again." ] else HH.text ""
              ]
          ]
      ]
  }

-- | Story #213: Chat history (General, under Hidden tabs): how many messages and notes this device keeps and their
-- | size, with the bound (Utils/History.js sizeLine). Read each time Settings opens.
historySection :: forall w. SettingsView -> Section w
historySection v =
  { id: "history"
  , title: ""
  , body:
      [ HH.div [ cls [ "settings-card", "settings-history" ], testId "board.history" ]
          [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Chat history on this device" ]
          , HH.p [ cls [ "settings-fact" ], testId "board.historyLine" ] [ HH.text (if v.history == "" then "Counting…" else v.history) ]
          , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "You can read these with no connection. Show older, at the top of Chat, loads earlier messages." ]
          ]
      ]
  }

-- | Story #152: Save transcript (General, under Chat history): the conversation as a Markdown file, shared or
-- | downloaded; each save holds only what came after this device's last one (Utils.Transcript keeps the mark).
transcriptSection :: forall w. SettingsView -> Section w
transcriptSection v =
  { id: "transcript"
  , title: ""
  , body:
      [ HH.div [ cls [ "settings-card", "settings-transcript" ], testId "board.transcript" ]
          ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Save transcript" ]
            , HH.p [ cls [ "settings-fact" ] ] [ HH.text "Your messages and Claude's replies, as a Markdown file you can share or keep. Each save holds only what is new since this device's last save." ]
            , HH.p [ cls [ "dim", "settings-note" ], testId "board.transcriptLine" ] [ HH.text (if v.transcript.line == "" then "Checking…" else v.transcript.line) ]
            , HH.div [ cls [ "settings-actions" ] ]
                ( [ HH.button
                      [ cls [ "send" ]
                      , HP.type_ HP.ButtonButton
                      , HE.onClick \_ -> SaveTranscript false
                      , HP.disabled v.transcript.busy
                      , testId "board.transcriptSave"
                      ]
                      [ HH.text (if v.transcript.busy then "Saving…" else "Save transcript") ]
                  ]
                    <> (if v.transcript.saved then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SaveTranscript true, HP.disabled v.transcript.busy, testId "board.transcriptWhole" ] [ HH.text "Save whole conversation" ] ] else [])
                )
            ]
              <> maybe []
                ( \n -> [ HH.p [ cls [ if n.warn then "settings-warn" else "settings-fact" ], testId "board.transcriptNote", HP.attr (HH.AttrName "role") (if n.warn then "alert" else "status") ] ([ HH.text n.text ] <> askApproval "board.transcriptNote.approve" n.text) ]
                )
                v.transcript.note
          )
      ]
  }

-- | Story #625: Apps and devices (General): each device his messages came from, with a name of his own for it, and each
-- | other app, whether its messages are in this chat too. Set for the whole bridge, on every device.
originsSection :: forall w. SettingsView -> Section w
originsSection v =
  { id: "origins"
  , title: ""
  , body:
      [ HH.div [ cls [ "settings-card", "settings-origins" ], HP.id "settings-origins", testId "board.origins" ]
          ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Apps and devices" ] ]
              <> ( if null o.devices && null o.apps then [ HH.p [ cls [ "settings-fact" ], testId "board.origins.none" ] [ HH.text "The devices you write from are listed here once their first message is in the chat." ] ]
                  else []
                )
              <> (if null o.devices then [] else [ HH.h5 [ cls [ "origins-kind" ] ] [ HH.text "Devices" ] ] <> map device o.devices)
              <> (if null o.apps then [] else [ HH.h5 [ cls [ "origins-kind" ] ] [ HH.text "Other apps" ] ] <> map app o.apps)
              <> [ HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "Changed here, it changes on all your devices." ] ]
               <> (if isNothing o.edit then problem else [])
          )
      ]
  }
  where
  o = v.origins
  problem = maybe [] (\e -> [ HH.p [ cls [ "settings-warn" ], testId "board.origins.error", HP.attr (HH.AttrName "role") "alert" ] ([ HH.text ("Not changed: " <> e) ] <> askApproval "board.origins.error.approve" e) ]) o.error
  device d = case o.edit of
    Just e | e.key == d.key ->
      HH.div [ cls [ "settings-device" ], testId ("board.origins.device." <> d.key) ]
        ([ HH.label [ cls [ "origin-label" ], HP.for ("origin-name-" <> d.key) ] [ HH.text ("Name for " <> d.name) ]
        , HH.input [ cls [ "settings-input", "origin-name" ], HP.id ("origin-name-" <> d.key), HP.value e.text, HP.placeholder (if d.own == "" then d.name else d.own), HE.onKeyDown (\k -> if KE.key k == "Enter" then NameSave else NameDevice (Just { key: d.key, text: e.text })), HP.attr (HH.AttrName "maxlength") "40", HP.autocomplete HP.AutocompleteOff, HE.onValueInput \t -> NameDevice (Just { key: d.key, text: t }), testId "board.origins.name" ]
        , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled e.busy, HE.onClick \_ -> NameSave, testId "board.origins.save" ] [ HH.text (if e.busy then "Saving…" else "Save name") ]
        , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> NameDevice Nothing, testId "board.origins.cancel" ] [ HH.text "Cancel" ]
        , HH.p [ cls [ "dim", "settings-note", "origin-hint" ] ] [ HH.text "Empty: the device's own name." ]
        ] <> problem)
    _ ->
      HH.div [ cls [ "settings-device" ], testId ("board.origins.device." <> d.key) ]
        [ HH.span [ cls [ "settings-device-name" ] ] [ HH.text d.name ]
        , if d.own == "" then HH.text "" else HH.span [ cls [ "dim" ] ] [ HH.text d.own ]
        , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> NameDevice (Just { key: d.key, text: d.name }), HP.attr (HH.AttrName "aria-label") ("Rename " <> d.name), testId ("board.origins.rename." <> d.key) ] [ HH.text "Rename" ]
        ]
  app a =
    HH.label [ cls [ "bridge-row", "bridge-bool" ], testId ("board.origins.app." <> a.name) ]
      [ HH.span [ cls [ "bridge-label" ] ] [ HH.text ("Show " <> a.name <> " messages in this chat") ]
      , HH.input [ HP.type_ HP.InputCheckbox, HP.checked a.here, HE.onChecked (AppHere a.name) ]
      , HH.span [ cls [ "bridge-note", "dim" ] ] [ HH.text (if a.here then "Off: they and Claude's answers stay in " <> a.name <> "." else "They and Claude's answers are only in " <> a.name <> ".") ]
      ]

-- | To-do #1007: Hidden tabs (General, under Text size): each tab hidden from a lane's ⋯ with Show, which puts it back
-- | on the lane bar and on screen. Set for the whole bridge, on every device.
tabsSection :: forall w. SettingsView -> Section w
tabsSection v =
  { id: "tabs"
  , title: ""
  , body:
      [ HH.div [ cls [ "settings-card", "settings-hiddentabs" ], testId "board.hiddenTabs" ]
          ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Hidden tabs" ] ]
              <>
                ( if null v.hiddenTabs then [ HH.p [ cls [ "settings-fact" ], testId "board.hiddenTabsNone" ] [ HH.text "None. Hide a tab you never use below, or with Hide this tab in its ⋯ menu." ] ]
                  else map row v.hiddenTabs
                )
              <> hideRow
              <> [ HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "Hidden on every device that uses this bridge." ] ]
              <> maybe [] (\e -> [ HH.p [ cls [ "settings-warn" ], testId "board.hiddenTabsError", HP.attr (HH.AttrName "role") "alert" ] ([ HH.text ("Not changed: " <> e) ] <> askApproval "board.hiddenTabsError.approve" e) ]) v.tabsError
          )
      ]
  }
  where
  -- to-do #1007, UI review: a phone draws no ⋯ on its lane, so the tabs on the bar can be hidden here too; the last stays
  last = length v.shownTabs <= 1
  hideRow =
    if null v.shownTabs then []
    else
      [ HH.div [ cls [ "settings-device", "settings-hidetabs" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Hide a tab", testId "board.hideTabs" ]
          ( [ HH.span [ cls [ "settings-device-name" ] ] [ HH.text "Hide a tab:" ] ]
              <> map (\t -> HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> HideTab t.lane, HP.disabled last, testId ("board.hideTabHere." <> laneSlug t.lane), HP.attr (HH.AttrName "aria-label") ("Hide the " <> t.name <> " tab") ] [ HH.text t.name ]) v.shownTabs
              <> (if last then [ HH.span [ cls [ "dim" ] ] [ HH.text "The last tab stays." ] ] else [])
          )
      ]
  row t =
    HH.div [ cls [ "settings-device" ], testId ("board.hiddenTab." <> laneSlug t.lane) ]
      [ HH.span [ cls [ "settings-device-name" ] ] [ HH.text t.name ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ShowTab t.lane, testId ("board.showTab." <> laneSlug t.lane), HP.attr (HH.AttrName "aria-label") ("Show the " <> t.name <> " tab") ] [ HH.text "Show" ]
      ]

-- | Text size (to-do #760, msg #899), the first thing on General (the first tab): one connected control of five
-- | steps, each an "A" of its own size, so it never wraps and stays one row at any size (to-do #838); the chosen step is
-- | filled and named in words under it. A press applies at once (every panel's text grows) and is kept on this device.
textSizeRow :: forall w. TextSize -> HH.HTML w Action
textSizeRow now =
  HH.div [ cls [ "settings-card", "settings-textsize" ], testId "board.textSize" ]
    [ HH.h4 [ cls [ "settings-card-title" ], HP.id "textsize-label" ] [ HH.text "Text size" ]
    , HH.div [ cls [ "settings-seg" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-labelledby") "textsize-label" ] (map choice TextSize.all)
    , HH.p [ cls [ "settings-textsize-now" ], testId "board.textSizeNow", HP.attr (HH.AttrName "role") "status" ] [ HH.text ("Now: " <> TextSize.label now <> ".") ]
    , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "Changes the text everywhere on this device, as soon as you pick a size." ]
    ]
  where
  choice t =
    HH.button
      [ cls [ "settings-seg-btn", "ts-" <> TextSize.key t, clsIf (t == now) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> TextSizePick t, HP.attr (HH.AttrName "aria-pressed") (if t == now then "true" else "false"), HP.attr (HH.AttrName "aria-label") (TextSize.label t), HP.title (TextSize.label t), testId ("board.textSize." <> TextSize.key t) ]
      [ HH.text "A" ]

-- | To-do #837 (msg #949: "it says three devices paired. Do I need to know that on the settings for my iPad?"): on the
-- | Mac's own board this is where a device is paired, so it stays open under the profiles. On another device (the app,
-- | a browser on another bridge) the Mac's list is folded into one line that opens, and the relay's meter stays in view
-- | only once it has a warning.
phoneSection :: forall w. SettingsView -> Section w
phoneSection v = { id: "phone", title: if folded then "Devices paired with " <> maybe "the Mac" _.name (liveProfile v.shell) else "This Mac's devices", body }
  where
  -- another device looking at the Mac's list (the app, a browser on another bridge)
  folded = isNothing v.phone && v.native
  body = case v.phone, v.bridge of
    Nothing, Just b | v.native && length b.devices > 0 ->
      [ HH.details [ cls [ "settings-devices" ], testId "board.phoneDevices" ]
          ( [ HH.summary [ testId "board.phoneLine" ] [ HH.text (if length b.devices == 1 then "1 device is paired" else show (length b.devices) <> " devices are paired") ] ]
              <> map (deviceRow v.shell.admin) b.devices
              <> [ HH.p [ cls [ "dim" ] ] [ HH.text (if v.shell.admin then "Forget asks for Face ID." else if v.shell.paste then "A browser forgets nothing: Forget a device on that Mac's own board." else "Forget a device on the Mac's board, or pair this device through the relay (Edit, above) to do it here.") ] ]
              <> (if maybe false warned b.usage then [] else maybe [] usageView b.usage)
          )
      ]
        <> (if maybe false warned b.usage then maybe [] usageView b.usage else [])
    Nothing, _ -> [ HH.p [ cls [ "dim" ], testId "board.phoneOff" ] [ HH.text "Your iPhone or iPad can't reach this Mac yet. To use one, turn on \"Approve Claude's requests from your iPhone or iPad\" under Advanced." ] ]
    Just p, _ ->
      [ HH.p [ cls [ "settings-line" ], testId "board.phoneLine", HP.attr (HH.AttrName "role") "status" ] [ HH.text (phoneLine p) ] ]
        <> map (deviceRow true) p.devices
        <>
          [ HH.div [ cls [ "settings-actions" ] ]
              [ case v.phoneQr of
                  Just _ -> HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PhoneHideQr, testId "board.phoneHide" ] [ HH.text "Hide code" ]
                  Nothing -> HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PhonePair, testId "board.phonePair" ] [ HH.text (if length p.devices > 0 then "Pair another device" else "Pair a device") ]
              ]
          ]
        <> maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.phoneError" ] [ HH.text e ] ]) v.phoneError
        <> maybe [] usageView p.usage
        <> case v.phoneQr of
          Just q | maybe true (\pg -> pg.state == "waiting") p.pairing -> [ qrView q.rows ] <> pairText q.text
          _ -> []

  warned u = u.level == "warn" || u.level == "error"

  -- one paired device: its name and code, when the bridge last heard from it, and (on the Mac's board) its own Forget
  deviceRow :: Boolean -> Device -> HH.HTML w Action
  deviceRow forget d =
    HH.div [ cls [ "settings-device" ], testId "board.device" ]
      [ HH.span [ cls [ "settings-device-name" ] ] [ HH.text (d.name <> (if d.code == "" then "" else " (code " <> d.code <> ")") <> deviceKind d) ]
      , HH.span [ cls [ "dim" ], testId "board.deviceSeen" ] [ HH.text (seenText d.lastSeenAt) ]
      , if forget then HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PhoneForget d.id, testId "board.phoneForget", HP.attr (HH.AttrName "aria-label") ("Forget " <> d.name) ] [ HH.text "Forget" ]
        else HH.text ""
      ]
  -- a browser board (to-do #351): it reads and chats, never approves
  deviceKind d = if d.kind == "browser" then (if d.via == "local" then " · browser, by address" else " · browser") else ""
  -- the code as text, for a browser board on another computer or port (to-do #351): copied, pasted there
  pairText t =
    if t == "" then []
    else
      [ HH.div [ cls [ "settings-pairtext" ], testId "board.phonePairText" ]
          [ HH.code [ cls [ "settings-pairtext-code" ], secret ] [ HH.text t ]
          , HH.button [ cls [ "chip", "copy-btn" ], HP.type_ HP.ButtonButton, HE.onClick \e -> CopyText t (ME.toEvent e), testId "board.phonePairCopy", HP.attr (HH.AttrName "aria-label") "Copy the pairing text" ]
              [ HH.span [ cls [ "copy-label" ] ] [ HH.text "Copy" ], HH.span [ cls [ "copy-done" ], HP.attr (HH.AttrName "aria-live") "polite" ] [ HH.text "Copied" ], HH.span [ cls [ "copy-fail" ] ] [ HH.text "Select and copy" ] ]
          ]
      , HH.p [ cls [ "dim" ] ] [ HH.text "A browser board on another computer or port: Copy, then paste it in that board's Settings, Connection, Add profile." ]
      ]
  seenText at = if at <= 0.0 || v.now <= 0.0 then "" else "last seen " <> ago (max 0.0 (v.now - at))
  -- the meter (to-do #359): "24,680 of 100,000 today" over its bar, the Durable Objects' own when Cloudflare sent it,
  -- whose count it is, and the warning at 80% / 95%
  usageView u =
    [ HH.div [ cls [ "relay-usage", u.level ], testId "board.phoneUsage" ]
        ( meterRow "Relay requests" u.today u.limit "board.usage.workers"
            <> maybe [] (\d -> meterRow "Durable Objects" d u.limit "board.usage.durableObjects") u.durableObjects
            <> [ HH.p [ cls [ "dim", "relay-usage-source" ], testId ("board.usage.source." <> u.source) ] [ HH.text (usageSource u) ] ]
        )
    ]
      <> maybe [] (\w -> [ HH.p [ cls [ if u.level == "error" then "settings-error" else "settings-warn" ], HP.attr (HH.AttrName "role") "alert", testId ("board.phoneUsage." <> u.level) ] [ HH.text w ] ]) (usageWarning u)
  meterRow label n limit tid =
    [ HH.div [ cls [ "relay-usage-row", rowLevel (meterPct n limit) ], testId tid, HP.attr (HH.AttrName "role") "meter", HP.attr (HH.AttrName "aria-label") label, HP.attr (HH.AttrName "aria-valuemin") "0", HP.attr (HH.AttrName "aria-valuemax") (show limit), HP.attr (HH.AttrName "aria-valuenow") (show n) ]
        [ HH.div [ cls [ "relay-usage-head" ] ] [ HH.span_ [ HH.text label ], HH.span [ cls [ "relay-usage-num" ] ] [ HH.text (meterText n limit) ] ]
        , bar "relay-usage-bar" 240.0 (meterPct n limit)
        ]
    ]
  -- each bar its own colour: the Durable Objects' 3% stays green while the Worker requests' 82% is amber
  rowLevel p = if p >= 95.0 then "error" else if p >= 80.0 then "warn" else "ok"
  qrView rows =
    let
      n = toNumber (length rows + 8)
    in
      HH.div [ cls [ "phone-qr" ], secret ]
        [ SE.svg [ SA.viewBox 0.0 0.0 n n, SA.width 240.0, SA.height 240.0, testId "board.phoneQr" ]
            ( [ SE.rect [ SA.x 0.0, SA.y 0.0, SA.width n, SA.height n, SA.fill (SA.Named "white") ] ]
                <> map (\r -> SE.rect [ SA.x (toNumber (r.x + 4)), SA.y (toNumber (r.y + 4)), SA.width (toNumber r.w), SA.height 1.0, SA.fill (SA.Named "black") ]) (qrRuns rows)
            )
        ]

-- | Connection's profiles (Component.ConnectionSettings, to-do #837): a card for each Mac this device can reach, with
-- | its address and its relay, and the one sheet that adds or edits one.
connectionSection :: forall w. SettingsView -> Section w
connectionSection v = { id: "connection", title: "Profiles", body: connectionBody { shell: v.shell, form: v.profileForm, removing: v.removing, liveRoad: v.liveRoad } <> shareCard }
  where
  prefs = filter (\p -> isShareKey p.key) v.shell.prefs
  shareCard = if null prefs || unpaired v.shell then [] else [ HH.div [ cls [ "settings-card", "share-card" ], testId "board.shareCard" ] (map row prefs) ]
  -- the question reads as one, in the text colour (a note's grey line is a caption)
  row p = if p.kind == "note" then HH.p [ cls [ "settings-fact" ], testId ("board.pref." <> p.key), HP.attr (HH.AttrName "role") "status" ] [ HH.text p.label ] else prefRow p

-- | Notifications (the app only), in two cards (to-do #838): "What to notify" holds this device's own switches (the
-- | app's words; a switch's status from the system is marked "Status:" so it is not read as help), and "From which
-- | Macs" holds one switch per profile (to-do #329: every profile's bridge keeps notifying this device, each push
-- | marked with the profile's name). While the app's own Notifications switch is off, the Macs card says so.
notificationsSection :: forall w. SettingsView -> Section w
notificationsSection v = { id: "notifications", title: "", body }
  where
  prefs = filter (\p -> elem p.key notificationKeys && not (elem p.key lockScreenKeys)) v.shell.prefs
  lockPrefs = filter (\p -> elem p.key lockScreenKeys) v.shell.prefs
  pushes = filter (isJust <<< _.push) v.shell.profiles
  muted = maybe false (not <<< _.on) (find (\p -> p.key == "notifications") prefs)
  body =
    [ HH.p [ cls [ "settings-intro" ] ] [ HH.text "Choose what you are told about here, and from which Macs." ] ]
      <>
        ( if null prefs then []
          else
            [ HH.div [ cls [ "settings-card" ], testId "board.notifyKinds" ]
                ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "What to notify" ] ]
                    <> (if length prefs > 1 then [ HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "Two kinds: the first is sent by your Mac, the second is made here by the app itself. Use either or both." ] ] else [])
                    <> map prefRow prefs
                )
            ]
        )
      <>
        ( if null lockPrefs then []
          else
            [ HH.div [ cls [ "settings-card" ], testId "board.lockScreen" ]
                ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Lock Screen" ] ]
                    <> map prefRow lockPrefs
                )
            ]
        )
      <>
        ( if null pushes then []
          else
            [ HH.div [ cls [ "settings-card", clsIf muted "gated" ], testId "board.notifyMacs" ]
                ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "From which Macs" ] ]
                    <> [ HH.p [ cls [ if muted then "settings-warn" else "dim", "settings-note" ], testId "board.notifyMacsNote" ] [ HH.text (if muted then "Paused: nothing sent by a Mac arrives while \"Notifications\" above is off. Your choices here are kept." else "Only the Macs switched on here send their notes and questions.") ] ]
                    <> concatMap (\p -> maybe [] (pushSwitch p) p.push) pushes
                )
            ]
        )
  pushSwitch p on =
    [ HH.div [ cls [ "bridge-setting" ] ]
        [ HH.label [ cls [ "bridge-row", "bridge-bool" ], testId ("board.profilePush." <> p.name) ]
            [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HE.onChecked (ProfilePush p.id), testId "board.profilePushToggle", HP.attr (HH.AttrName "aria-label") ("Notifications from " <> p.name) ]
            , HH.span [ cls [ "bridge-label" ] ] [ HH.text p.name ]
            , HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text (if on then "On: shown with the name \"" <> p.name <> "\"." else "Off: nothing from " <> p.name <> ".") ]
            ]
        ]
    ]

-- | Dictation (the app only, on General under Text size): this device's own switches as the app sends them, in one
-- | card titled Dictation like Text size's (to-do #883), not a bare heading over loose rows.
dictationSection :: forall w. Array Pref -> Section w
dictationSection ps =
  { id: "dictation"
  , title: ""
  , body: [ HH.div [ cls [ "settings-card" ], testId "board.dictationCard" ] ([ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Dictation" ] ] <> rows) ]
  }
  where
  -- story #240 review: one outcome left (no Mac option) is the card's main line, in the text colour like Chat history's,
  -- not a dim caption
  rows = choice <> map (\p -> HH.p [ cls [ "dim", "settings-note", "settings-timing" ], testId ("board.pref." <> p.key) ] [ HH.text p.label ]) timing <> map prefRow buttons
  choice = case where_ of
    [ p ] | p.kind == "note" -> [ HH.p [ cls [ "settings-fact" ], testId ("board.pref." <> p.key) ] [ HH.text p.label ] ]
    _ -> map prefRow where_
  -- story #281: the app's line about the last dictation (what it measured) is the card's caption, after the choice and
  -- set apart from it by a hairline (UI review: under the last option's grey line it read as part of that option)
  timing = filter (\p -> p.key == "dictationTiming") ps
  where_ = filter (\p -> p.key /= "dictationTiming" && p.kind /= "button") ps
  buttons = filter (\p -> p.kind == "button") ps

-- | One of this device's rows as the app sends it: a switch with its grey line and the system's status when it has one,
-- | or a line of words, or one option of a choice (Pref's `kind`).
prefRow :: forall w. Pref -> HH.HTML w Action
prefRow p = case p.kind of
  "note" -> HH.p [ cls [ "dim", "settings-note" ], testId ("board.pref." <> p.key) ] [ HH.text p.label ] -- a card's caption (to-do #883)
  "choice" -> prefChoice p
  "button" -> prefButton p
  _ -> prefSwitch p

-- | One option of a choice (to-do #836: where dictation's voice goes). The whole block, words and all, is the thing to
-- | tap; the picked option's line is in the text colour, the others' grey, so the screen says what happens now.
prefChoice :: forall w. Pref -> HH.HTML w Action
prefChoice p =
  HH.div [ cls ([ "bridge-setting", "bridge-choice" ] <> (if p.on then [ "bridge-picked" ] else []) <> (if p.warn then [ "bridge-warn" ] else [])), testId ("board.pref." <> p.key) ]
    [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
        [ HH.input [ HP.type_ HP.InputRadio, HP.name "board-pref-choice", HP.checked p.on, HE.onChecked (PrefToggle p.key), testId ("board.prefToggle." <> p.key) ]
        , HH.span [ cls [ "bridge-label" ] ] [ HH.text p.label ]
        , if p.help == "" then HH.text "" else HH.span [ cls [ "bridge-choice-note" ], testId ("board.prefHelp." <> p.key) ] [ HH.text p.help ]
        ]
    ]

-- | To-do #3255: one thing to do (copy hands-free's log), its grey line under the name.
prefButton :: forall w. Pref -> HH.HTML w Action
prefButton p =
  HH.div [ cls [ "bridge-setting", "pref-do" ], testId ("board.pref." <> p.key) ]
    [ HH.div [ cls [ "pref-do-words" ] ]
        [ HH.div [ cls [ "bridge-label" ] ] [ HH.text p.label ]
        , HH.div [ cls [ "dim", "bridge-note" ] ] [ HH.text p.help ]
        ]
    , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PrefToggle p.key true, HP.attr (HH.AttrName "aria-label") (p.status <> ": " <> p.label), testId ("board.prefDo." <> p.key) ] [ HH.text p.status ]
    ]

prefSwitch :: forall w. Pref -> HH.HTML w Action
prefSwitch p =
  HH.div [ cls [ "bridge-setting" ], testId ("board.pref." <> p.key) ]
    [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
        [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked p.on, HE.onChecked (PrefToggle p.key), testId ("board.prefToggle." <> p.key) ]
        , HH.span [ cls [ "bridge-label" ] ] [ HH.text p.label ]
        , if p.help == "" then HH.text "" else HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text p.help ]
        ]
    , if p.status == "" then HH.text "" else HH.div [ cls [ "bridge-note", "pref-status" ], testId ("board.prefStatus." <> p.key) ] [ HH.span [ cls [ "pref-status-word" ] ] [ HH.text "Status: " ], HH.text p.status ]
    ]

-- | Code host (story #175), on General under Text size: GitHub or GitLab, one connected two-step control like Text size's
-- | (the Mac's board), or the host in words (the app's board, read-only). Under it what it decides, the host's sign-in
-- | line (from the Watchers page), what the last change did, and a refusal's words.
codeHostSection :: forall w. SettingsView -> Section w
codeHostSection v = { id: "codehost", title: "", body: [ HH.div [ cls [ "settings-card", "settings-codehost" ], testId "board.codeHost" ] (head <> body <> note <> err) ] }
  where
  head = [ HH.h4 [ cls [ "settings-card-title" ], HP.id "codehost-label" ] [ HH.text "Code host" ] ]
  body = case v.codeHost of
    Nothing -> []
    Just c ->
      [ HH.p [ cls [ "settings-fact" ] ] [ HH.text "Where this bridge's repos live. It is set for the whole bridge, on every device." ] ]
        <>
          ( if c.editable then
              [ HH.div [ cls [ "settings-seg", "settings-seg-2" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-labelledby") "codehost-label", testId "board.codeHostChoices" ] (map (choice c) c.hosts) ]
            else []
          )
        <> ask c
        <>
          [ HH.p [ cls [ "settings-codehost-now" ], testId "board.codeHostNow", HP.attr (HH.AttrName "role") "status" ] [ HH.text ("This bridge's code host: " <> c.label <> ".") ]
          , HH.p [ cls [ "settings-fact" ] ] [ HH.text ("Only the watchers and add-ons that work with " <> c.label <> " are offered.") ]
          ]
        <> login
        <> gitlabHostField c
        <> (if c.editable then [] else [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostReadOnly" ] [ HH.text "To change it, open Settings on the Mac's own board." ] ])
        <> (if null c.stopped then [] else [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostStopped" ] [ HH.text ("Not running while the code host is " <> c.label <> ": " <> joinWith ", " c.stopped <> ". " <> otherBack c <> ".") ] ])
        <> maybe [] (\b -> [ HH.p [ cls [ "settings-warn" ] ] [ HH.text b ] ]) c.bad
        <> maybe [] (\b -> [ HH.p [ cls [ "settings-warn" ] ] [ HH.text b ] ]) c.watchersBad
  otherBack c = case filter (\h -> h.id /= c.host) c.hosts of
    [ h ] -> "They come back with " <> h.label
    _ -> "They come back with the other host"
  -- a tap on the other host asks first (UI review): what it hides, what it turns on, Switch or Cancel
  choice c h =
    HH.button
      [ cls [ "settings-seg-btn", "settings-seg-word", clsIf (h.id == c.host) "on", clsIf (h.id /= c.host && v.codeHostAsk == Just h.id) "asked" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> if h.id == c.host then CodeHostAsk Nothing else CodeHostAsk (Just h.id), HP.attr (HH.AttrName "aria-pressed") (if h.id == c.host then "true" else "false"), testId ("board.codeHost." <> h.id) ]
      [ HH.text h.label ]
  ask c = case v.codeHostAsk >>= \id -> find (\h -> h.id == id) c.hosts of
    Just h | h.id /= c.host ->
      let
        p = find (\x -> x.id == h.id) c.preview
        hides = maybe [] _.hides p
        on = maybe [] _.turnsOn p
        shows = maybe [] _.shows p
        restores = maybe [] _.restores p
      in
        [ HH.div [ cls [ "settings-confirm" ], testId "board.codeHostConfirm", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("Switch to " <> h.label) ]
            ( [ HH.p [ cls [ "settings-codehost-now" ] ] [ HH.text ("Switch this bridge to " <> h.label <> "?") ] ]
                <> (if null hides then [] else [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostConfirmHides" ] [ HH.text ("Not shown or run on " <> h.label <> ": " <> joinWith ", " hides <> ". Their settings are kept.") ] ])
                <> (if null shows then [] else [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostConfirmShows" ] [ HH.text ("Back on " <> h.label <> ", as you left them: " <> joinWith ", " shows <> ".") ] ])
                <> (if null on then [] else [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostConfirmOn" ] [ HH.text ("Turned on: " <> joinWith ", " (map (watcherNameOn h.id) on) <> ". Switching back turns it off again.") ] ])
                <> (if null restores then [] else [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostConfirmRestores" ] [ HH.text ("Put back as they were: " <> joinWith ", " (map (\r -> watcherNameOn h.id r.id <> (if r.on then " on" else " off")) restores) <> ".") ] ])
                <>
                  [ HH.div [ cls [ "settings-confirm-row" ] ]
                      [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CodeHostAsk Nothing, testId "board.codeHostCancel" ] [ HH.text "Cancel" ]
                      , HH.button [ cls [ "send" ], HP.id "codehost-confirm", HP.type_ HP.ButtonButton, HE.onClick \_ -> CodeHostSet h.id, testId "board.codeHostSwitch" ] [ HH.text ("Switch to " <> h.label) ]
                      ]
                  ]
            )
        ]
    _ -> []
  -- the sign-in line the Watchers page carries, when it is for this host
  -- to-do #1069: GitLab says the host it asked and glab's own reason (never only "not signed in"), and hints for a
  -- launch agent that lacks what a terminal has
  login = case v.watchers of
    Just p | Just c <- v.codeHost, (hostLogin p).id == c.host -> case (hostLogin p).line of
      Just g | Just l <- g.login -> [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostLogin" ] [ HH.text ("Signed in to " <> c.label <> maybe "" (" at " <> _) g.host <> " as " <> l <> (if g.from == Just "only" then ", the one host glab is signed in to." else ".")) ] ]
      -- UI review 1: the cause first; the commands that fix it, each on its own line, breaking only between words;
      -- what to do then; glab's own words and where it looked last, dim
      -- UI review (#1000): right after Save and check, its result line says the failure; only the commands stay here
      Just g | c.host == "gitlab", isJust g.why, isJust v.gitlabHost.result ->
        (if null g.fix then [] else [ HH.p [ cls [ "settings-fact" ] ] [ HH.text (if null g.signedIn then "In a terminal on the Mac, run:" else "To sign in to " <> fromMaybe "that host" g.host <> ", run in a terminal on the Mac:") ] ] <> map cmd g.fix)
          <> map (\h -> HH.p [ cls [ "settings-said" ], testId "board.codeHostHint" ] [ HH.text h ]) g.hints
      Just g | c.host == "gitlab", isJust g.why ->
        [ HH.p [ cls [ "settings-warn" ], testId "board.codeHostLogin", HP.attr (HH.AttrName "role") "status" ] [ HH.text (fromMaybe "glab is not signed in" g.error <> (if g.why == Just "pick" then ". Type the one this bridge uses under GitLab host." else if null g.signedIn then "." else ": check the GitLab host below.")) ] ]
          <> (if null g.fix then [] else [ HH.p [ cls [ "settings-fact" ] ] [ HH.text (if null g.signedIn then "In a terminal on the Mac, run:" else "Or, to sign in to " <> fromMaybe "that host" g.host <> ", run in a terminal on the Mac:") ] ] <> map cmd g.fix)
          <> (if c.editable then [ HH.p [ cls [ "settings-fact" ], testId "board.codeHostThen" ] [ HH.text "Then press Save and check." ] ] else [])
          <> maybe [] (\s -> [ HH.p [ cls [ "settings-said" ], testId "board.codeHostSaid" ] [ HH.text ("glab said: " <> s) ] ]) g.said
          <> maybe [] (\d -> [ HH.p [ cls [ "settings-said" ] ] [ HH.text d ] ]) g.detail
          <> map (\h -> HH.p [ cls [ "settings-said" ], testId "board.codeHostHint" ] [ HH.text h ]) g.hints
      Just g | c.host == "gitlab" -> [ HH.p [ cls [ "settings-warn" ], testId "board.codeHostLogin" ] [ HH.text (glabWords g) ] ]
      Just _ -> [ HH.p [ cls [ "settings-warn" ], testId "board.codeHostLogin" ] [ HH.text (c.label <> " is not signed in on the Mac. In a terminal there, run: " <> (hostLogin p).cli <> " auth login") ] ]
      Nothing -> []
    _ -> []
  cmd t = HH.code [ cls [ "settings-cmd" ], testId "board.codeHostFix" ] (intercalate [ HH.text " " ] (map (\w -> [ HH.span [ cls [ "settings-cmd-word" ] ] [ HH.text w ] ]) (split (Pattern " ") t)))
  -- to-do #1069: where this bridge's GitLab lives (the Changes watcher's gitlabHost; "" = glab's own default), typed
  -- and checked here on the Mac's board; shown in words elsewhere
  gitlabSaved = maybe "" _.gitlabHost (v.watchers >>= _.changes)
  gitlabText = fromMaybe gitlabSaved v.gitlabHost.text
  -- to-do #998: signed in with no host set, the host glab found shows in words, with a small "Use a different host"
  -- that shows the field; the field shows by itself only when the sign-in fails, several hosts are signed in, or a
  -- host is saved (to-do #1000: then the saved host is its value). Never focused by itself.
  glabLine = v.watchers >>= \p -> if (hostLogin p).id == "gitlab" then (hostLogin p).line else Nothing
  picking = maybe false (\g -> g.why == Just "pick") glabLine
  foundHost = if gitlabSaved == "" then glabLine >>= \g -> g.login *> g.host else Nothing
  result = case v.gitlabHost.result of
    Just r | not v.gitlabHost.checking -> [ HH.p [ cls [ if r.ok then "settings-codehost-done" else "settings-warn", "settings-gitlab-result" ], HP.id "gitlab-host-result", HP.tabIndex (-1), HP.attr (HH.AttrName "role") "status", testId "board.gitlabHostResult" ] [ HH.text r.text ] ]
    _ -> []
  gitlabHostField c
    | c.host /= "gitlab" = []
    | not c.editable = [ HH.p [ cls [ "settings-fact" ], testId "board.gitlabHostNow" ] [ HH.text ("GitLab host: " <> (if gitlabSaved == "" then fromMaybe "the host glab is signed in to" foundHost else gitlabSaved) <> ".") ] ]
    | Just h <- foundHost, not v.gitlabHost.open, isNothing v.gitlabHost.text =
        [ HH.div [ cls [ "settings-add" ], testId "board.gitlabHost" ]
            ( [ HH.p [ cls [ "settings-fact" ], testId "board.gitlabHostNow" ] [ HH.text ("GitLab host: " <> h <> ".") ]
              , HH.button [ cls [ "linkish", "settings-gitlab-other" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> GitlabHostOpen, testId "board.gitlabHostOther" ] [ HH.text "Use a different host" ]
              ]
                <> result
            )
        ]
    | otherwise =
        [ HH.div [ cls [ "settings-add" ], testId "board.gitlabHost" ]
            ( [ HH.label [ cls [ "settings-add-label" ], HP.for "gitlab-host" ] [ HH.text "GitLab host" ]
              , HH.div [ cls [ "settings-add-row", "settings-add-wrap" ] ]
                  [ HH.input
                      [ HP.id "gitlab-host"
                      , cls [ "settings-input" ]
                      , HP.type_ HP.InputText
                      , HP.value gitlabText
                      , HP.placeholder "gitlab.example.com"
                      , HP.attr (HH.AttrName "autocomplete") "off"
                      , HP.attr (HH.AttrName "autocapitalize") "off"
                      , HP.attr (HH.AttrName "spellcheck") "false"
                      , HP.attr (HH.AttrName "inputmode") "url"
                      , HE.onValueInput GitlabHostInput
                      , HE.onKeyDown (\k -> if KE.key k == "Enter" then GitlabHostCheck else GitlabHostInput gitlabText)
                      , HP.attr (HH.AttrName "aria-describedby") "gitlab-host-note"
                      , HP.attr (HH.AttrName "aria-invalid") (if isJust v.gitlabHost.error then "true" else "false")
                      , testId "board.gitlabHostInput"
                      ]
                  , HH.button [ cls [ "chip", "settings-add-btn" ], HP.type_ HP.ButtonButton, HP.disabled v.gitlabHost.checking, HE.onClick \_ -> GitlabHostCheck, testId "board.gitlabHostCheck" ] [ HH.text (if v.gitlabHost.checking then "Checking…" else "Save and check") ]
                  ]
              ]
                <> result
                <>
                  [ case v.gitlabHost.error of
                      Just e -> HH.p [ cls [ "settings-warn", "settings-add-error" ], HP.id "gitlab-host-note", HP.attr (HH.AttrName "role") "alert", testId "board.gitlabHostError" ] [ HH.text e ]
                      Nothing -> HH.div [ cls [ "dim", "bridge-note" ], HP.id "gitlab-host-note" ] [ HH.text (if picking then "glab is signed in to more than one host: type the one this bridge uses. glab is GitLab's command-line tool on the Mac; this bridge uses its sign-in." else "Where your GitLab lives, like gitlab.example.com. Leave it empty to use the host glab is signed in to. glab is GitLab's command-line tool on the Mac; this bridge uses its sign-in.") ]
                  ]
            )
        ]
  note = maybe [] (\t -> [ HH.p [ cls [ "settings-codehost-now", "settings-codehost-done" ], testId "board.codeHostNote", HP.attr (HH.AttrName "role") "status" ] [ HH.text t ] ]) v.codeHostNote
  err = maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.codeHostError" ] [ HH.text e ] ]) v.codeHostError

-- | Watchers (to-do #483, Component.WatchersSettings): the bridge's own watchers, on or off, their settings and Run now.
watchersSection :: forall w. SettingsView -> Section w
watchersSection v = { id: "watchers", title: "", body: watchersBody v.watchers v.watchersError v.watcher v.storyRepoDraft v.ownUi v.now }

-- | Tokens (story #194, Component.TokensSettings): where the tokens went and the switches that cut them; read-only in
-- | the app (its board cannot send them).
tokensSection :: forall w. SettingsView -> Section w
tokensSection v = { id: "tokens", title: "", body: tokensBody (not v.native) v.now v.tokens v.tokensError v.paceDraft }

-- | Add-ons (to-do #733, Component.AddonsSettings): the bridge's optional features, installed or not, and their settings.
addonsSection :: forall w. SettingsView -> Section w
addonsSection v = { id: "addons", title: "", body: addonsBody v.addons v.addonsError v.addonLog v.addonRemoving }

-- | Advanced: the bridge's own settings in cards by what they are about (to-do #838; BridgeSettings.settingGroups), then
-- | the Bridge card: whether a restart is needed, what one does, Restart bridge (only where the bridge can restart
-- | itself; else what to do on the Mac), and the read-only rest behind a fold.
bridgeSection :: forall w. SettingsView -> Section w
bridgeSection v = { id: "bridge", title: "", body }
  where
  body = case v.bridge of
    Nothing ->
      [ HH.p [ cls [ "dim" ], testId "board.bridgeNone" ] [ HH.text (if v.restarting then "Restarting… the board reconnects by itself." else "Reading the bridge's settings…") ] ]
        <> err
    Just b ->
      [ HH.p [ cls [ "settings-intro" ] ] [ HH.text "Settings of the bridge: the small server on your Mac that this board talks to." ] ]
        <> map (\g -> HH.div [ cls [ "settings-card" ], testId ("board.bridgeGroup." <> g.id) ] ([ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text g.title ] ] <> map (setting b) g.settings)) (settingGroups b.settings)
        <> err
        <>
          [ HH.div [ cls [ "settings-card" ], testId "board.bridgeGroup.bridge" ]
              ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Restart" ]
                , HH.p [ cls [ if b.restartNeeded && not v.restarting then "bridge-pending" else "settings-fact" ], testId "board.bridgeRestartLine", HP.attr (HH.AttrName "role") "status" ] [ HH.text (restartLine b v.restarting) ]
                ]
                  <>
                    ( if not canChange then []
                      else if b.supervised then
                        [ HH.div [ cls [ "settings-actions" ] ]
                            [ HH.button [ cls [ if b.restartNeeded then "send" else "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> BridgeRestart, HP.disabled v.restarting, testId "board.bridgeRestart" ] [ HH.text "Restart bridge" ] ]
                        , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "A restart takes a few seconds; the board reconnects by itself." ]
                        ]
                      else [ HH.p [ cls [ "dim", "settings-note" ], testId "board.bridgeByHand" ] [ HH.text "This bridge was started by hand, so it cannot restart itself: stop it and start it again on the Mac." ] ]
                    )
                  <> (if v.native then [ HH.p [ cls [ "dim", "settings-note" ], testId "board.bridgeNative" ] [ HH.text (if canChange then "Each change asks for Face ID." else if v.shell.paste then "A browser changes none of these: change them on that Mac's own board." else "To change these here, pair this device with the Mac through the relay (Connection); or change them on the Mac's board.") ] ] else [])
              )
          , HH.details [ cls [ "settings-more", "bridge-more" ], testId "board.bridgeMore" ]
              ( [ HH.summary_ [ HH.text "Other bridge settings (read-only)" ]
                , HH.p [ cls [ "settings-more-line" ] ] [ HH.text "These are set when the bridge starts, on the Mac." ]
                ]
                  <> map (\r -> HH.div [ cls [ "bridge-ro" ] ] [ HH.span [ cls [ "dim" ] ] [ HH.text (r.label <> ": ") ], HH.text r.value ]) b.readOnly
                  <> [ HH.p [ cls [ "settings-more-line" ] ] [ HH.text "Where each setting above comes from:" ] ]
                  <> map (\s -> HH.div [ cls [ "bridge-ro" ], testId ("board.bridgeFrom." <> s.key) ] [ HH.span [ cls [ "dim" ] ] [ HH.text (s.label <> ": ") ], HH.text s.from ]) b.settings
                  <> (if b.precedence == "" then [] else [ HH.p [ cls [ "settings-more-line" ] ] [ HH.text ("Where a value comes from, first match: " <> b.precedence <> ".") ] ])
              )
          ]
  err = maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.bridgeError" ] [ HH.text e ] ]) v.bridgeError
  canChange = not v.native || v.shell.admin
  -- a switch that needs another one on first (the whole app through the relay needs device approvals) is not offered
  -- until that one is on; turning it off is always possible
  needs b s = if s.key == "phoneRelayBoard" && not s.on then find (\x -> x.key == "phoneRelay" && not x.on) b.settings else Nothing
  locked b s = not canChange || s.pinned || v.restarting || isJust (needs b s)

  setting :: BridgeSettings -> Setting -> HH.HTML w Action
  setting b s =
    let
      url = fromMaybe s.raw v.bridgeUrl
      help = if s.help == "" then HH.text "" else HH.span [ cls [ "dim", "bridge-note" ], testId ("board.bridgeHelp." <> s.key) ] [ HH.text s.help ]
    in
      HH.div [ cls [ "bridge-setting" ], testId ("board.bridge." <> s.key) ]
        [ case s.kind of
            "bool" ->
              HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked s.on, HP.disabled (locked b s), HE.onChecked (BridgeToggle s.key), testId ("board.bridgeToggle." <> s.key) ]
                , HH.span [ cls [ "bridge-label" ] ] [ HH.text s.label ]
                , help -- inside the label: a tap anywhere on the row, its help line too, flips the switch
                ]
            "seconds" ->
              -- to-do #517: a few choices, the saved value among them even when it is not one of them
              HH.label [ cls [ "settings-pick" ] ]
                [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text s.label ]
                , Menu.pick (Menu.saying s.label (show s.seconds) ("board.bridgeSeconds." <> s.key)) { off = locked b s } (\t -> BridgeSeconds s.key (fromMaybe s.seconds (Int.fromString t)))
                    (map (\n -> Menu.row (show n) (secondsText n)) (secondsChoices s))
                ]
            _ ->
              HH.div [ cls [ "bridge-row", "bridge-url" ] ]
                [ HH.label [ HP.for "bridge-url" ] [ HH.text s.label ]
                , -- a textarea, so the whole address shows at any width (msg #495: it was cut off); it wraps, never scrolls
                  HH.textarea
                    [ HP.id "bridge-url"
                    , HP.value url
                    , HP.rows (max 1 ((SCU.length url + 37) / 38)) -- where field-sizing is missing; board.css sizes it to fit
                    , HP.placeholder "https://…"
                    , HP.disabled (locked b s)
                    , HE.onValueInput BridgeUrlInput
                    , HP.attr (HH.AttrName "inputmode") "url"
                    , HP.attr (HH.AttrName "autocapitalize") "off"
                    , HP.attr (HH.AttrName "autocorrect") "off"
                    , HP.spellcheck false
                    , testId "board.bridgeUrl"
                    ]
                , if isJust v.bridgeUrl && not (locked b s) then HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> BridgeUrlSave, testId "board.bridgeUrlSave" ] [ HH.text "Save" ] else HH.text ""
                , if url == "" && s.text /= "" then HH.div [ cls [ "settings-fact", "bridge-url-now" ], testId "board.bridgeUrlNow" ] [ HH.text ("In use now: " <> s.text <> " (the default).") ] else HH.text ""
                ]
        , if s.kind == "bool" then HH.text "" else help
        , case needs b s of
            Just x -> HH.div [ cls [ "bridge-note", "settings-needs" ], testId ("board.bridgeNeeds." <> s.key) ] [ HH.text ("Turn on \"" <> x.label <> "\" first.") ]
            Nothing -> HH.text ""
        , case settingNote s of
            "" -> HH.text ""
            n -> HH.div [ cls [ "bridge-note", if s.pending then "bridge-pending" else "dim" ], testId ("board.bridgeNote." <> s.key) ] [ HH.text n ]
        ]

-- | #2010: a browser's notifications switch. static/notify.js's chip sat under the message box on a phone, in the way;
-- | it now lives in Settings > General (notify.js moves its chip into the slot while this card is drawn; on a wide screen it also stays
-- | at the foot of the page). A browser that cannot show notifications leaves the slot empty and the card says so.
browserNotifySection :: forall w. Section w
browserNotifySection =
  { id: "browser-notify"
  , title: ""
  , body:
      [ HH.div [ cls [ "settings-card" ], testId "board.browserNotify" ]
          [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Notifications in this browser" ]
          , HH.p [ cls [ "settings-fact" ] ] [ HH.text "A notification when an agent finishes or Claude needs you, while this page is open. Off, the Mac shows its own." ]
          , HH.div [ cls [ "settings-actions", "notify-slot" ], HP.id "nr-notify-slot", testId "board.browserNotify.slot" ] []
          ]
      ]
  }
