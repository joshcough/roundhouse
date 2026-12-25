-- | Story #512, phase 2 (docs/plans/2026-12-24-screenshot-to-chat.md): a camera button at the right end of the tab row.
-- | One tap takes a picture of the screen and opens this sheet (the picture, where it is from, a note), a second sends it
-- | to Chat. What is drawn; the decisions are Component.CaptureHelpers', the sending Component.Board's.
module Component.Capture
  ( button
  , pictureId
  , sheet
  , line
  ) where

import Prelude

import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.CaptureHelpers (Cap, LineAct(..), SendLine, noteFits, tapRefusal)
import Component.ChatHelpers (maxChars)
import Component.View (testId)
import Data.Maybe (Maybe(..), fromMaybe, isJust)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

-- | A camera in a viewfinder's corners. While a capture is open or on its way it is shown disabled, and says why.
button :: forall w. Maybe Cap -> HH.HTML w Action
button cap =
  HH.button
    [ HP.id "capture-btn", cls [ "capture-btn" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureTap, HP.disabled (isJust why), testId "board.capture", HP.title words, HP.attr (HH.AttrName "aria-label") words ]
    [ SE.svg [ SA.viewBox 0.0 0.0 24.0 24.0, SA.width 24.0, SA.height 24.0, HP.attr (HH.AttrName "aria-hidden") "true" ]
        [ stroke "M3 7.5V5a2 2 0 0 1 2-2h2.5M16.5 3H19a2 2 0 0 1 2 2v2.5M21 16.5V19a2 2 0 0 1-2 2h-2.5M7.5 21H5a2 2 0 0 1-2-2v-2.5"
        , stroke "M7 9.8h1.9l1-1.6h4.2l1 1.6H17a1 1 0 0 1 1 1v4.4a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4.4a1 1 0 0 1 1-1z"
        , SE.circle [ SA.cx 12.0, SA.cy 12.8, SA.r 1.7, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5 ]
        ]
    ]
  where
  why = tapRefusal cap
  words = fromMaybe "Send a screenshot to Claude" why
  stroke d = SE.path [ HP.attr (HH.AttrName "d") d, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5, HP.attr (HH.AttrName "stroke-linecap") "round", HP.attr (HH.AttrName "stroke-linejoin") "round" ]

-- | The capture's name among the board's pictures (the full-screen viewer).
pictureId :: String
pictureId = "capture"

sheet :: forall w. Cap -> HH.HTML w Action
sheet c =
  HH.div [ cls [ "sheet", "capture-sheet" ], HP.id "capture-sheet", testId "board.captureSheet", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-labelledby") "capture-title" ]
    [ HH.div [ cls [ "sheet-backdrop" ], HE.onClick \_ -> CaptureCancel, testId "board.capture.backdrop" ] []
    , HH.div [ cls [ "sheet-body" ] ]
        [ HH.h2 [ HP.id "capture-title", HP.tabIndex (-1) ] [ HH.text "Send this screen to Claude" ]
        , HH.button [ cls [ "capture-pic" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ViewImage pictureId "Screenshot to send", HP.title "Open full screen", HP.attr (HH.AttrName "aria-label") "The screenshot: open full screen", testId "board.capture.picture" ]
            [ HH.img [ HP.src c.shot.url, HP.alt "The screenshot" ] ]
        , HH.p [ cls [ "dim", "capture-from" ], testId "board.capture.from" ] [ HH.text ("From: " <> c.place) ]
        , HH.textarea [ cls [ "capture-note" ], HP.id "capture-note", HP.rows 2, HP.value c.note, HP.placeholder "Add a note (optional)", HP.attr (HH.AttrName "aria-label") "Add a note (optional)", HE.onValueInput CaptureNote, HE.onKeyDown CaptureKey, testId "board.capture.note" ]
        , case problem of
            Just p -> HH.p [ cls [ "send-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.capture.error" ] [ HH.text p ]
            Nothing -> HH.text ""
        , HH.div [ cls [ "sheet-actions" ] ]
            [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureCancel, testId "board.capture.cancel" ] [ HH.text "Cancel" ]
            , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled (isJust problem), HE.onClick \_ -> CaptureSend, testId "board.capture.send" ] [ HH.text "Send" ]
            ]
        ]
    ]
  where
  over = noteFits maxChars c
  problem = case c.shot.error of
    Just e -> Just ("This picture cannot be sent: " <> e)
    Nothing | over > 0 -> Just ("Too long to send: take out " <> show over <> (if over == 1 then " character" else " characters"))
    Nothing -> Nothing

-- | What became of the last one, over any screen where no button lies (Utils.Quiet), with what he can do about it.
line :: forall w. SendLine -> HH.HTML w Action
line l =
  HH.div [ cls [ "shot-said", "capture-line", clsIf l.bad "bad" ], HP.id "capture-line", testId "board.captureLine" ]
    [ HH.span [ HP.attr (HH.AttrName "role") "status", testId "board.captureLine.text" ] [ HH.text l.text ]
    , if l.discard then HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureDiscard, HP.title "Let this screenshot go: it is not sent", testId "board.captureLine.discard" ] [ HH.text "Discard" ] else HH.text ""
    , case l.act of
        Just a -> HH.button [ cls [ if l.bad then "send" else "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> if a == OpenChat then CaptureChat else CaptureRetry, testId "board.captureLine.act" ] [ HH.text (show a) ]
        Nothing -> HH.text ""
    ]
