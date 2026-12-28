-- | The header's notices (to-do #309): every error and warning in one place. The bridge's (GET /v1/status `notices`:
-- | Claude not running or not listening, approvals off, the relay's free day running out) and the board's own (a newer
-- | board to reload, this app's board behind the bridge's, a refused Settings request) are one list: the header shows the
-- | first as one line (its button beside it) and "+n"; a tap opens the whole list under the header.
module Component.Notices
  ( NoticesIn
  , allNotices
  , line
  , list
  , sign
  , askApproval
  ) where

import Prelude

import Bridge.Api (isNotApproved)
import Bridge.Types.Notice (Notice, noticeLine, sortNotices)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.BuildHelpers (barText)
import Component.View (testId)
import Data.Array (null)
import Data.String (joinWith)
import Data.Maybe (Maybe(..), maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Utils.Time (ago)

-- | served: the status's notices. keyStale / newBuild / native: the reload line's (BuildHelpers.barText). appBehind: this
-- | app's bundled board differs from the bridge's and he has not hidden that. phoneError / bridgeError: a refused request
-- | from Settings.
type NoticesIn =
  { served :: Array Notice
  , keyStale :: Boolean
  , newBuild :: Boolean
  , native :: Boolean
  , appBehind :: Boolean
  , phoneError :: Maybe String
  , bridgeError :: Maybe String
  }

-- | The bridge's and the board's, errors first.
allNotices :: NoticesIn -> Array Notice
allNotices n = sortNotices (n.served <> own)
  where
  own =
    maybe [] (\e -> [ mk "device-refused" "error" ("A device request was refused: " <> e) settings ]) n.phoneError
      <> maybe [] (\e -> [ mk "bridge-settings" "error" ("Bridge settings: " <> e) settings ]) n.bridgeError
      <> case barText { keyStale: n.keyStale, newBuild: n.newBuild, native: n.native } of
        Just t -> [ mk (if n.keyStale then "bridge-restarted" else "new-build") (if n.keyStale then "error" else "info") t (Just { kind: "reload", label: "Reload" }) ]
        Nothing -> []
      <> (if n.appBehind then [ mk "app-behind" "info" "This app's board is a different version from the bridge's: a new app build brings it up to date" (Just { kind: "hide", label: "Hide" }) ] else [])
  settings = Just { kind: "settings", label: "Settings" }
  mk id level text action = { id, level, text, since: 0.0, action }

-- | The header's line (inside its status row): the first notice's sign and words (a tap opens the list), "+n" when there
-- | are more, and the first one's button.
line :: forall w. { notices :: Array Notice, open :: Boolean } -> HH.HTML w Action
line p = case noticeLine p.notices of
  Nothing -> HH.text ""
  Just { first, more } | first.id == "app-behind" ->
    -- a small "Install update" chip (its tap asks Claude to install) with a x to hide it; the long explanation is its
    -- tooltip and label. Further notices stay one tap away behind "+n".
    HH.span [ cls [ "notice-line", "install-chip", first.level ], testId "board.notices", HP.attr (HH.AttrName "data-ids") (joinWith " " (map _.id (sortNotices p.notices))) ]
      ( [ HH.button
            [ cls [ "chip", "install-update" ]
            , HP.type_ HP.ButtonButton
            , HE.onClick \_ -> UpdateSheet true
            , testId "board.notices.open"
            , HP.title first.text
            , HP.attr (HH.AttrName "aria-label") ("Install update. " <> first.text)
            ]
            [ HH.text "Install update" ]
        , HH.button
            [ cls [ "chip", "install-hide" ]
            , HP.type_ HP.ButtonButton
            , HE.onClick \_ -> NoticeAct "hide"
            , testId "board.notices.action"
            , HP.title "Hide this"
            , HP.attr (HH.AttrName "aria-label") "Hide the update notice"
            ]
            [ HH.text "×" ]
        ]
          <> (if more > 0 then [ HH.button [ cls [ "chip", "install-more" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleNotices, testId "board.notices.more", HP.attr (HH.AttrName "aria-expanded") (if p.open then "true" else "false"), HP.attr (HH.AttrName "aria-controls") "notices-list", HP.title ("All " <> show (more + 1) <> " notices") ] [ HH.text ("+" <> show more) ] ] else [])
      )
  Just { first, more } ->
    HH.span [ cls [ "notice-line", first.level ], testId "board.notices", HP.attr (HH.AttrName "data-ids") (joinWith " " (map _.id (sortNotices p.notices))) ]
      ( [ HH.button
            [ cls [ "notice-open" ]
            , HP.type_ HP.ButtonButton
            , HE.onClick \_ -> if first.id == "app-behind" then NoticeAct "install" else ToggleNotices
            , testId "board.notices.open"
            , HP.attr (HH.AttrName "aria-expanded") (if p.open then "true" else "false")
            , HP.attr (HH.AttrName "aria-controls") "notices-list"
            , HP.title (if first.id == "app-behind" then "Ask Claude to install the latest app" else if more > 0 then "All " <> show (more + 1) <> " notices" else first.text)
            ]
            ( [ sign first.level
              , HH.span [ cls ([ "notice-text" ] <> (if first.id == "app-behind" then [ "tappable" ] else [])), testId "board.notices.text" ] [ HH.text first.text ]
              ]
                <> (if more > 0 then [ HH.span [ cls [ "notice-more" ], testId "board.notices.more" ] [ HH.text ("+" <> show more) ] ] else [])
            )
        ]
          <> maybe [] (\a -> [ actionButton "board.notices.action" a ]) first.action
      )

-- | The open list, under the header: every notice with its sign, words, how long ago and its button.
list :: forall w. { notices :: Array Notice, open :: Boolean, now :: Number } -> HH.HTML w Action
list p =
  if not p.open || null p.notices then HH.text ""
  else
    HH.div [ cls [ "notices-list" ], HP.id "notices-list", testId "board.noticesList", HP.attr (HH.AttrName "role") "region", HP.attr (HH.AttrName "aria-label") "Notices" ]
      (map item p.notices)
  where
  item n =
    HH.div [ cls [ "notice-item", n.level ], testId ("board.notice." <> n.id) ]
      ( [ sign n.level
        , HH.div [ cls [ "notice-body" ] ]
            ( [ HH.span_ [ HH.text n.text ] ]
                <> (if n.since > 0.0 then [ HH.span [ cls [ "notice-since" ] ] [ HH.text (ago (p.now - n.since)) ] ] else [])
            )
        ]
          <> maybe [] (\a -> [ actionButton ("board.notice." <> n.id <> "." <> a.kind) a ]) n.action
      )

actionButton :: forall w. String -> { kind :: String, label :: String } -> HH.HTML w Action
actionButton id a = HH.button [ cls [ "lane-btn", "notice-act" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> NoticeAct a.kind, testId id ] [ HH.text a.label ]

-- | To-do #3653: the button beside a refusal's words, when what was refused needs this device's approval.
askApproval :: forall w. String -> String -> Array (HH.HTML w Action)
askApproval id text
  | isNotApproved text = [ HH.text ".", HH.button [ cls [ "linkish", "ask-approval" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> NoticeAct "approve", testId id ] [ HH.text "Ask for approval" ] ]
  | otherwise = []

-- | The level's sign (a state colour never carries meaning alone): a circle with "!" (error), a triangle with "!"
-- | (warning), a circle with "i" (info); the word is for a screen reader.
sign :: forall w i. String -> HH.HTML w i
sign level =
  HH.span [ cls [ "notice-sign" ], HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") (word level) ]
    [ SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, HP.attr (HH.AttrName "aria-hidden") "true" ]
        ( ( case level of
              "warning" -> [ SE.path [ SA.d [ SA.m SA.Abs 8.0 1.8, SA.l SA.Abs 15.0 14.2, SA.l SA.Abs 1.0 14.2, SA.z ], SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5 ] ]
              _ -> [ SE.circle [ SA.cx 8.0, SA.cy 8.0, SA.r 6.6, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5 ] ]
          )
            <> case level of
              "info" ->
                [ SE.line [ SA.x1 8.0, SA.y1 7.2, SA.x2 8.0, SA.y2 11.4, SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6 ]
                , SE.circle [ SA.cx 8.0, SA.cy 4.9, SA.r 0.95, SA.fill (SA.Named "currentColor") ]
                ]
              "warning" ->
                [ SE.line [ SA.x1 8.0, SA.y1 6.0, SA.x2 8.0, SA.y2 9.8, SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6 ]
                , SE.circle [ SA.cx 8.0, SA.cy 12.0, SA.r 0.95, SA.fill (SA.Named "currentColor") ]
                ]
              _ ->
                [ SE.line [ SA.x1 8.0, SA.y1 4.4, SA.x2 8.0, SA.y2 8.8, SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6 ]
                , SE.circle [ SA.cx 8.0, SA.cy 11.2, SA.r 0.95, SA.fill (SA.Named "currentColor") ]
                ]
        )
    ]
  where
  word = case _ of
    "error" -> "Error"
    "warning" -> "Warning"
    _ -> "Note"
