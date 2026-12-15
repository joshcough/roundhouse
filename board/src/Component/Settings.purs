-- | The board's Settings (msgs #456 / #458): a gear in the header, left of ?, opens Settings as a full-window page over
-- | the panes (msg #495, to-do #327: the side sheet was too narrow); Close or Esc goes back to the panes as they were
-- | (they stay mounted underneath). Under the title a row of tabs (to-do #761, Component.SettingsTab): General,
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
-- | Profiles (to-do #352, first): which bridge this board talks to and how (Bridge.Types.Shell). In the app: every
-- | profile it keeps, Use to switch (the app reloads the board on that bridge), Edit, Delete, and Add profile: "Relay
-- | (scan QR)" (the app's camera pairs it) or "Direct address". In a browser: This Mac, the bridge that served the page.
-- | This device (the app only): its own switches (notifications, dictation), drawn from what the app sends. In the app
-- | a Bridge change or a Forget goes to the app, which signs it with Face ID (Shell.admin: only with a relay pairing).
-- |
-- | Devices (docs/phone-approvals.md; "device", not "phone", msg #496: he pairs iPads too): the relay's one line, each
-- | paired device on its own row (name, code, when the bridge last heard from it, its own Forget; to-do #341), Pair a
-- | device / Pair another device, the pairing QR code while one is open, and a refusal's words. On the app's bundled
-- | board the bridge sends no `phone`: the rows come from the Bridge settings' list, read-only (the app forgets one in
-- | its own Settings, with Face ID). With the bridge's setting off (no `phone` in its status) the
-- | section says so and offers nothing.
module Component.Settings
  ( SettingsView
  , Qr
  , ProfileForm
  , Section
  , Attention(..)
  , attention
  , sections
  , profileChip
  , gearButton
  , usageGauge
  , usageOf
  , sheet
  , tabAttention
  , textSizeRow
  ) where

import Prelude

import Bridge.Types.BridgeSettings (BridgeSettings, Setting, restartLine, secondsChoices, secondsText, settingGroups, settingNote)
import Bridge.Types.Phone (Device, Phone, Usage, gaugeShown, meterPct, meterText, pctText, phoneLine, qrRuns, usagePeak, usageSource, usageWarning)
import Bridge.Types.Watcher (WatchersPage)
import Component.WatchersSettings (watchersBody)
import Bridge.Types.Addon (AddonsPage)
import Component.AddonsSettings (addonsBody)
import Bridge.Types.Shell (Pref, Profile, Shell, chipName, maxName, maxPairing, maxToken, maxUrl, roads, validPairing, validUrl)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.SettingsTab (Tab(..))
import Component.SettingsTab as Tab
import Component.View (testId)
import Data.Array (concatMap, elem, filter, find, length, null, (..))
import Data.Int (toNumber)
import Data.Int (fromString) as Int
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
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

-- | Profiles' open form. mode: "choose" (which kind to add), "direct", "relay" (adding one), "edit" (profile `id`).
-- | token: Nothing until he types one (an edit then keeps the saved token). pairing: the pasted pairing text (a browser).
type ProfileForm = { mode :: String, id :: String, name :: String, url :: String, token :: Maybe String, pairing :: String }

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
  , watcher :: Maybe String -- Settings > Watchers: the watcher whose own page is open (Nothing: the list; to-do #838)
  , addons :: Maybe AddonsPage
  , addonsError :: Maybe String
  , addonLog :: Maybe String
  , addonRemoving :: Maybe String
  , tab :: Tab -- the tab that is open (to-do #761)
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
sections v =
  [ displaySection v, connectionSection v ]
    <> (if v.shell.app && (length notifPrefs > 0 || length pushes > 0) then [ notificationsSection v ] else [])
    <> [ phoneSection v ]
    <> (if v.shell.app && length otherPrefs > 0 then [ prefsSection "dictation" "Dictation" otherPrefs ] else [])
    <> [ watchersSection v, addonsSection v, bridgeSection v ]
  where
  notifPrefs = filter (\p -> elem p.key notificationKeys) v.shell.prefs
  otherPrefs = filter (\p -> not (elem p.key notificationKeys)) v.shell.prefs
  pushes = filter (isJust <<< _.push) v.shell.profiles

-- | This device's switches that are about notifications (the rest are dictation's).
notificationKeys :: Array String
notificationKeys = [ "notifications", "agentNotices" ]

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

-- | The full-window page (msg #495): its head (Settings, Close), the tabs (to-do #761) and the open tab's sections in
-- | one column (to-do #838: one bounded column on every tab, so a wide window has no split hairline and no empty half).
-- | The tabs are one row of plain words, the open one underlined in gold (the style guide's selected tab); on a phone
-- | or at a large Text size the row scrolls sideways instead of wrapping. A section whose title would only repeat its
-- | tab's name has none.
sheet :: forall w. SettingsView -> HH.HTML w Action
sheet v =
  HH.div [ cls [ "settings" ], testId "board.settings", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-label") "Settings" ]
    [ HH.div [ cls [ "settings-panel" ] ]
        [ HH.div [ cls [ "settings-head" ], HP.id "settings-top" ]
            [ HH.h2_ [ HH.text "Settings" ]
            , HH.button [ HP.id "settings-close", cls [ "chip", "settings-close" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleSettings, testId "board.settingsClose", HP.attr (HH.AttrName "aria-label") "Close settings" ] [ HH.text "Close" ]
            ]
        , HH.div [ cls [ "settings-tabs" ], testId "board.settingsTabs", HP.attr (HH.AttrName "role") "tablist", HP.attr (HH.AttrName "aria-label") "Settings" ] (map tabButton (Tab.shown ids))
        , HH.div [ cls [ "settings-sections" ], HP.id "settings-page", testId ("board.settingsPage." <> Tab.key open), HP.attr (HH.AttrName "role") "tabpanel", HP.attr (HH.AttrName "aria-labelledby") (tabId open) ]
            (map section (filter (\sc -> Tab.sectionTab sc.id == open) secs))
        ]
    ]
  where
  secs = sections v
  ids = map _.id secs
  open = Tab.current ids v.tab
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
      [ HH.text (Tab.label t)
      , maybe (HH.text "") (\at -> HH.span [ cls [ "gear-dot", "tab-dot", show at ], testId ("board.settingsTabDot." <> Tab.key t <> "." <> show at) ] []) (tabAttention v t)
      ]
  section sc = HH.section [ cls [ "settings-section" ], testId ("board.settings." <> sc.id) ] ((if sc.title == "" then [] else [ HH.h3_ [ HH.text sc.title ] ]) <> sc.body)

-- | Display (General's first section): Text size, in a card.
displaySection :: forall w. SettingsView -> Section w
displaySection v = { id: "display", title: "", body: [ textSizeRow (fromMaybe Default v.shell.textSize) ] }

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

phoneSection :: forall w. SettingsView -> Section w
phoneSection v = { id: "phone", title: "Devices", body }
  where
  body = case v.phone, v.bridge of
    Nothing, Just b | v.native && length b.devices > 0 ->
      [ HH.p [ cls [ "settings-line" ], testId "board.phoneLine" ] [ HH.text (if length b.devices == 1 then "1 device is paired." else show (length b.devices) <> " devices are paired. Claude's requests go to each; the first answer counts.") ] ]
        <> map (deviceRow v.shell.admin) b.devices
        <> [ HH.p [ cls [ "dim" ] ] [ HH.text (if v.shell.admin then "Forget asks for Face ID." else if v.shell.paste then "A browser forgets nothing: Forget a device on that Mac's own board." else "Forget a device on the Mac's board, or pair this device through the relay (Connection) to do it here.") ] ]
        <> maybe [] usageView b.usage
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
          [ HH.code [ cls [ "settings-pairtext-code" ] ] [ HH.text t ]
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
      HH.div [ cls [ "phone-qr" ] ]
        [ SE.svg [ SA.viewBox 0.0 0.0 n n, SA.width 240.0, SA.height 240.0, testId "board.phoneQr" ]
            ( [ SE.rect [ SA.x 0.0, SA.y 0.0, SA.width n, SA.height n, SA.fill (SA.Named "white") ] ]
                <> map (\r -> SE.rect [ SA.x (toNumber (r.x + 4)), SA.y (toNumber (r.y + 4)), SA.width (toNumber r.w), SA.height 1.0, SA.fill (SA.Named "black") ]) (qrRuns rows)
            )
        ]

-- | Connection (was Profiles): each Mac this device can reach and how. The live one carries its road (Automatic, Address
-- | only, Relay only) and, when it is paired but has no address of its own, a plain "Add this Mac's address" (to-do #544:
-- | at home the app can skip the relay).
connectionSection :: forall w. SettingsView -> Section w
connectionSection v = { id: "connection", title: "Connection", body }
  where
  sh = v.shell
  body =
    map row sh.profiles
      <> (if sh.note == "" then [] else [ HH.p [ cls [ "settings-line", "dim" ], testId "board.profileNote", HP.attr (HH.AttrName "role") "status" ] [ HH.text sh.note ] ])
      <> case v.profileForm of
        Just f | f.mode /= "edit" -> addForm f
        _ ->
          if sh.app then [ HH.div [ cls [ "settings-actions" ] ] ([ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "choose" "", testId "board.profileAdd" ] [ HH.text "Add profile" ] ] <> demoButton) ] <> demoNote
          else [ HH.p [ cls [ "dim" ], testId "board.profileBrowser" ] [ HH.text "This browser shows the bridge that served it. Add other bridges (through the relay, or by address) in the Roundhouse app on your iPhone, iPad or Mac." ] ]

  row :: Profile -> HH.HTML w Action
  row p =
    let
      live = p.id == sh.active
      editing = case v.profileForm of
        Just f | f.mode == "edit" && f.id == p.id -> Just f
        _ -> Nothing
    in
      HH.div [ cls [ "settings-profile", clsIf live "live" ], testId ("board.profile." <> p.name), HP.attr (HH.AttrName "aria-current") (if live then "true" else "false") ]
        ( [ HH.div [ cls [ "settings-profile-head" ] ]
              [ HH.span [ cls [ "settings-profile-name" ] ] [ HH.text p.name ]
              , HH.span [ cls [ "dim" ] ] [ HH.text ((if live then "Live · " else "") <> p.summary) ]
              ]
          , if not sh.app then HH.text ""
            else HH.div [ cls [ "settings-actions" ] ]
              ( (if live then [] else [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileUse p.id, testId "board.profileUse", HP.attr (HH.AttrName "aria-label") ("Use " <> p.name) ] [ HH.text "Use" ] ])
                  <> (if live then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileTest, testId "board.profileTest" ] [ HH.text "Test" ] ] else [])
                  <> (if p.kind == "this" then [] else [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "edit" p.id, testId "board.profileEdit", HP.attr (HH.AttrName "aria-label") ("Edit " <> p.name) ] [ HH.text "Edit" ] ])
                  <> (if live || p.kind == "this" then [] else removeButtons p)
              )
          ]
            <> (if live && roadShown p then roadPicker p else [])
            <> (if live && addressMissing p && editing == Nothing then addAddress p else [])
            <> maybe [] (editForm p) editing
        )
  -- the app's demo (made-up rows from a stub bridge inside the app): a way in, and when it is live, the way out
  demoButton = if sh.demo == "offered" then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileDemo, testId "board.profileDemo" ] [ HH.text "Try the demo" ] ] else []
  demoNote = if sh.demo == "live" then [ HH.p [ cls [ "dim" ], testId "board.profileDemoNote" ] [ HH.text "This is the demo: made-up rows from this device, no Mac. To leave it, press Use on another profile, or Add profile to connect your Mac." ] ] else []
  -- the app's own profiles, paired through the relay: the road is his to choose (a browser has none)
  roadShown p = sh.app && not sh.paste && p.kind /= "this" && p.paired && p.road /= ""
  addressMissing p = roadShown p && p.url == ""
  roadPicker p =
    [ HH.div [ cls [ "settings-road" ], testId "board.profileRoad", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Road" ]
        ( [ HH.span [ cls [ "dim" ] ] [ HH.text "Road" ] ]
            <> map (\r -> HH.button [ cls [ "chip", clsIf (r.key == p.road) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRoad p.id r.key, HP.attr (HH.AttrName "aria-pressed") (if r.key == p.road then "true" else "false"), testId ("board.profileRoad." <> r.key) ] [ HH.text r.label ]) roads
        )
    , HH.p [ cls [ "dim", "bridge-note" ], testId "board.profileRoadNote" ] [ HH.text (roadNote p) ]
    ]
  roadNote p = case p.road of
    "auto" -> if p.url == "" then "Automatic: this Mac's address when it answers, else the relay. Add the address below so it can skip the relay at home." else "Automatic: " <> p.url <> " when it answers (at home), else the relay."
    "direct" -> "Address only: never the relay. Away from home nothing answers."
    _ -> "Relay only: every call goes through the relay, even at home."
  addAddress p =
    [ HH.div [ cls [ "settings-actions" ] ] [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "edit" p.id, testId "board.profileAddAddress" ] [ HH.text "Add this Mac's address" ] ]
    , HH.p [ cls [ "dim", "bridge-note" ] ] [ HH.text "On the same Wi-Fi as the Mac the app can talk to it directly, faster than the relay." ]
    ]
  removeButtons p =
    if v.removing == Just p.id then
      [ HH.button [ cls [ "chip", "danger" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemove p.id, testId "board.profileRemoveConfirm" ] [ HH.text ("Delete " <> p.name) ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemoveAsk "", testId "board.profileRemoveKeep" ] [ HH.text "Keep" ]
      ]
    else [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemoveAsk p.id, testId "board.profileRemove", HP.attr (HH.AttrName "aria-label") ("Delete " <> p.name) ] [ HH.text "Delete" ] ]
  field id label value placeholder kind mx onInput =
    HH.label [ cls [ "settings-field" ] ]
      [ HH.span [ cls [ "dim" ] ] [ HH.text label ]
      , HH.input
          [ HP.id id
          , HP.type_ kind
          , HP.value value
          , HP.placeholder placeholder
          , HP.attr (HH.AttrName "maxlength") (show mx)
          , HP.attr (HH.AttrName "autocapitalize") "off"
          , HP.attr (HH.AttrName "autocorrect") "off"
          , HP.spellcheck false
          , HE.onValueInput onInput
          , testId ("board." <> id)
          ]
      ]
  nameField f ph = field "profileName" "Name" f.name ph HP.InputText maxName (ProfileField "name")
  urlField f = field "profileUrl" "Address" f.url "https://your-mac.tailnet.ts.net:8787" HP.InputUrl maxUrl (ProfileField "url")
  lanField f = field "profileUrl" "This Mac's address (optional)" f.url "http://192.168.1.20:8788" HP.InputUrl maxUrl (ProfileField "url")
  tokenField f had = field "profileToken" "Token" (fromMaybe "" f.token) (if had then "Saved (type to change)" else "Optional") HP.InputPassword maxToken (ProfileField "token")
  pairingField f = field "profilePairing" "Pairing text" f.pairing "rhpair1:…" HP.InputText maxPairing (ProfileField "pairing")
  pasteHelp = HH.p [ cls [ "dim" ] ] [ HH.text "On that Mac's board: Settings, Connection, Pair a device, Copy. Paste it here, then type the code this page shows into the dialog on that Mac. This browser can read the board and chat there; it never approves anything." ]
  buttons save label =
    HH.div [ cls [ "settings-actions" ] ]
      [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileSave, HP.disabled (not save), testId "board.profileSave" ] [ HH.text label ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileCancel, testId "board.profileCancel" ] [ HH.text "Cancel" ]
      ]
  addForm f | sh.paste = case f.mode of -- a browser (to-do #351): paired by pasting the pairing text
    "direct" -> [ HH.div [ cls [ "settings-form" ], testId "board.profileForm" ] [ nameField f "Home", urlField f, pairingField f, pasteHelp, HH.p [ cls [ "dim" ] ] [ HH.text "That bridge must have device approvals and the app over the relay on (its Settings, Advanced)." ], buttons (validUrl f.url && validPairing f.pairing) "Pair" ] ]
    "relay" -> [ HH.div [ cls [ "settings-form" ], testId "board.profileForm" ] [ nameField f "Work", pairingField f, pasteHelp, buttons (validPairing f.pairing) "Pair" ] ]
    _ ->
      [ HH.div [ cls [ "settings-actions" ], testId "board.profileChoose" ]
          [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "relay" "", testId "board.profileAddRelay" ] [ HH.text "Relay (paste its code)" ]
          , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "direct" "", testId "board.profileAddDirect" ] [ HH.text "Direct address" ]
          , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileCancel, testId "board.profileCancel" ] [ HH.text "Cancel" ]
          ]
      , HH.p [ cls [ "dim" ] ] [ HH.text "Relay: through that Mac's relay, end-to-end encrypted. Direct: an address this computer can reach (Tailscale, your network, or another port on this Mac)." ]
      ]
  addForm f = case f.mode of
    "direct" -> [ HH.div [ cls [ "settings-form" ], testId "board.profileForm" ] [ nameField f "Home", urlField f, tokenField f false, buttons (validUrl f.url) "Add and use" ] ]
    "relay" ->
      [ HH.div [ cls [ "settings-form" ], testId "board.profileForm" ]
          [ nameField f "Work"
          , HH.p [ cls [ "dim" ] ] [ HH.text "Then press \"Pair a device\" in Settings, Connection on that Mac's board and scan its code with this device's camera. Your other profiles keep their pairings." ]
          , buttons true "Add and scan"
          ]
      ]
    _ ->
      [ HH.div [ cls [ "settings-actions" ], testId "board.profileChoose" ]
          [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "relay" "", testId "board.profileAddRelay" ] [ HH.text "Relay (scan QR)" ]
          , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "direct" "", testId "board.profileAddDirect" ] [ HH.text "Direct address" ]
          , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileCancel, testId "board.profileCancel" ] [ HH.text "Cancel" ]
          ]
      , HH.p [ cls [ "dim" ] ] [ HH.text "Relay: a Mac this device cannot reach on its own, end-to-end encrypted. Direct: an address this device can reach (Tailscale, your network)." ]
      ]
  editForm _ f | sh.paste = [ HH.div [ cls [ "settings-form" ], testId "board.profileForm" ] [ nameField f f.name, buttons (f.name /= "") "Save" ] ]
  -- to-do #544: a relay profile takes an address too (its Mac on this network), so Automatic can skip the relay
  editForm p f =
    [ HH.div [ cls [ "settings-form" ], testId "board.profileForm" ]
        ( [ nameField f p.name ]
            <> (if p.kind == "relay" then [ lanField f, HH.p [ cls [ "dim" ] ] [ HH.text (lanHelp p) ] ] else [ urlField f ])
            <> [ tokenField f p.hasToken ]
            <> [ buttons (if p.kind == "relay" then f.url == "" || validUrl f.url else validUrl f.url) "Save" ]
            <> (if p.kind == "relay" || p.paired then [ HH.div [ cls [ "settings-actions" ] ] [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfilePair p.id, testId "board.profilePair" ] [ HH.text (if p.paired then "Pair again (scan QR)" else "Pair (scan QR)") ] ] ] else [])
        )
    ]
  lanHelp p = "On the Mac: its Wi-Fi address and the bridge's port, like http://192.168.1.20:8788. The token is the bridge's, if it has one."
    <> (if p.road == "relay" then " Saving an address sets Road to Automatic: the address at home, the relay elsewhere." else "")

-- | Notifications (the app only), in two cards (to-do #838): "What to notify" holds this device's own switches (the
-- | app's words; a switch's status from the system is marked "Status:" so it is not read as help), and "From which
-- | Macs" holds one switch per profile (to-do #329: every profile's bridge keeps notifying this device, each push
-- | marked with the profile's name). While the app's own Notifications switch is off, the Macs card says so.
notificationsSection :: forall w. SettingsView -> Section w
notificationsSection v = { id: "notifications", title: "", body }
  where
  prefs = filter (\p -> elem p.key notificationKeys) v.shell.prefs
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

-- | A section of this device's own switches (the app only), as the app sends them.
prefsSection :: forall w. String -> String -> Array Pref -> Section w
prefsSection id title ps = { id, title, body: map prefRow ps }

-- | One of this device's rows as the app sends it: a switch with its grey line and the system's status when it has one,
-- | or a line of words, or one option of a choice (Pref's `kind`).
prefRow :: forall w. Pref -> HH.HTML w Action
prefRow p = case p.kind of
  "note" -> HH.div [ cls [ "bridge-setting", "bridge-lead" ], testId ("board.pref." <> p.key) ] [ HH.text p.label ]
  "choice" -> prefChoice p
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

-- | Watchers (to-do #483, Component.WatchersSettings): the bridge's own watchers, on or off, their settings and Run now.
watchersSection :: forall w. SettingsView -> Section w
watchersSection v = { id: "watchers", title: "", body: watchersBody v.watchers v.watchersError v.watcher v.now }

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
                , HH.p [ cls [ "settings-more-line" ] ] [ HH.text "These are set when the bridge starts, on the Mac (docs/setup.md)." ]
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
                , HH.select
                    [ HP.disabled (locked b s)
                    , HE.onValueChange \t -> BridgeSeconds s.key (fromMaybe s.seconds (Int.fromString t))
                    , testId ("board.bridgeSeconds." <> s.key)
                    ]
                    (map (\n -> HH.option [ HP.value (show n), HP.selected (n == s.seconds) ] [ HH.text (secondsText n) ]) (secondsChoices s))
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
