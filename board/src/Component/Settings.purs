-- | The board's Settings (msgs #456 / #458): a gear in the header, left of ?, opens a side sheet of sections. Each
-- | section is one entry of `sections` (a title and its body), so a new one (#290: Bridge) is one more entry there and
-- | one more field in SettingsView. The gear carries a small dot when something wants him: amber while a phone
-- | pairing is waiting, red when the last Pair / Forget was refused.
-- |
-- | Phone (docs/phone-approvals.md): the relay's one line, Pair a phone / Pair another phone / Forget phone, the pairing
-- | QR code while one is open, and a refusal's words. With the bridge's setting off (no `phone` in its status) the
-- | section says so and offers nothing.
module Component.Settings
  ( SettingsView
  , Qr
  , Section
  , Attention(..)
  , attention
  , sections
  , gearButton
  , sheet
  ) where

import Prelude

import Bridge.Types.Phone (Phone, phoneLine, qrRuns)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (length, (..))
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), isJust, maybe)
import Data.Number (cos, pi, sin)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

type Qr = { rows :: Array String, expiresAt :: Number }

-- | What Settings draws from the board's state: the status's `phone` (Nothing: phone approvals are off), the open
-- | pairing code, the last refusal's words, and whether the sheet is open.
type SettingsView = { phone :: Maybe Phone, phoneQr :: Maybe Qr, phoneError :: Maybe String, open :: Boolean }

-- | One section of the sheet: its id (data-testid "board.settings.<id>"), title and body.
type Section w = { id :: String, title :: String, body :: Array (HH.HTML w Action) }

data Attention = Waiting | Problem

derive instance Eq Attention

instance Show Attention where
  show = case _ of
    Waiting -> "waiting"
    Problem -> "problem"

-- | What the gear's dot says: a refusal first, then a pairing waiting (its code on screen, or the bridge waiting for a
-- | scan or the typed code); nothing otherwise.
attention :: SettingsView -> Maybe Attention
attention v
  | isJust v.phoneError = Just Problem
  | otherwise = case v.phone of
      Just p | isJust v.phoneQr || maybe false (\pg -> pg.state == "waiting" || pg.state == "confirm") p.pairing -> Just Waiting
      _ -> Nothing

sections :: forall w. SettingsView -> Array (Section w)
sections v = [ phoneSection v ]

gearButton :: forall w. SettingsView -> HH.HTML w Action
gearButton v =
  let
    a = attention v
    tip = "Settings" <> case a of
      Just Problem -> " (a phone request was refused)"
      Just Waiting -> " (a phone pairing is waiting)"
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

-- | The side sheet: a backdrop (a click closes) and the panel, one block per section.
sheet :: forall w. SettingsView -> HH.HTML w Action
sheet v =
  HH.div [ cls [ "settings" ], testId "board.settings" ]
    [ HH.div [ cls [ "settings-backdrop" ], HE.onClick \_ -> ToggleSettings ] []
    , HH.div [ cls [ "settings-panel" ], HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") "Settings" ]
        ( [ HH.div [ cls [ "settings-head" ] ]
              [ HH.h2_ [ HH.text "Settings" ]
              , HH.button [ HP.id "settings-close", cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleSettings, testId "board.settingsClose", HP.attr (HH.AttrName "aria-label") "Close settings" ] [ HH.text "Close" ]
              ]
          ]
            <> map section (sections v)
        )
    ]
  where
  section sc = HH.section [ cls [ "settings-section" ], testId ("board.settings." <> sc.id) ] ([ HH.h3_ [ HH.text sc.title ] ] <> sc.body)

phoneSection :: forall w. SettingsView -> Section w
phoneSection v = { id: "phone", title: "Phone", body }
  where
  body = case v.phone of
    Nothing -> [ HH.p [ cls [ "dim" ], testId "board.phoneOff" ] [ HH.text "Phone approvals are off on this bridge." ] ]
    Just p ->
      [ HH.p [ cls [ "settings-line" ], testId "board.phoneLine", HP.attr (HH.AttrName "role") "status" ] [ HH.text (phoneLine p) ]
      , HH.div [ cls [ "settings-actions" ] ]
          [ case v.phoneQr of
              Just _ -> HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PhoneHideQr, testId "board.phoneHide" ] [ HH.text "Hide code" ]
              Nothing -> HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PhonePair, testId "board.phonePair" ] [ HH.text (if isJust p.paired then "Pair another phone" else "Pair a phone") ]
          , case p.paired of
              Just _ -> HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PhoneForget, testId "board.phoneForget" ] [ HH.text "Forget phone" ]
              Nothing -> HH.text ""
          ]
      ]
        <> maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.phoneError" ] [ HH.text e ] ]) v.phoneError
        <> case v.phoneQr of
          Just q | maybe true (\pg -> pg.state == "waiting") p.pairing -> [ qrView q.rows ]
          _ -> []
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
