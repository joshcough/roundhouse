-- | Story #512 (docs/plans/2026-12-24-screenshot-to-chat.md): a camera button at the right end of the tab row, beside the
-- | Close of each full-screen sheet and on the problem page. One tap takes a picture of the screen and opens this sheet (the picture, where it is from, a note), a second sends it
-- | to Chat. What is drawn; the decisions are Component.CaptureHelpers', the sending Component.Board's.
module Component.Capture
  ( Camera
  , button
  , barButton
  , beside
  , pictureId
  , sheet
  , line
  ) where

import Prelude

import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.CaptureHelpers (Cap, Got(..), LineAct(..), SendLine, Why(..), aboutShown, noteFits, whyWords)
import Component.ChatHelpers (maxChars)
import Component.Speak (Speak)
import Component.Speak as Speak
import Component.View (testId)
import Data.Foldable (elem)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Web.Event.Event (EventType(..))

-- | why: it can take no picture now (CaptureHelpers.tapRefusal); joins: its picture goes into the message he is writing
-- | (CaptureHelpers.joins). No Camera at all: nothing here takes or sends one.
type Camera = { why :: Maybe String, joins :: Boolean }

-- | The tab row's.
barButton :: forall w. Camera -> HH.HTML w Action
barButton = button ""

-- | The button and a sheet's Close, side by side; Close alone without a camera (an older app: as it always was).
beside :: forall w. Maybe Camera -> String -> HH.HTML w Action -> HH.HTML w Action
beside camera place close = case camera of
  Just c -> HH.div [ cls [ "close-pair" ] ] [ button place c, close ]
  Nothing -> close

-- | A camera in a viewfinder's corners. While a capture is open or on its way it is shown disabled, and says why. place:
-- | the sheet it is in ("" for the tab row): several can be on the page at once, one over the other.
button :: forall w. String -> Camera -> HH.HTML w Action
button place { why, joins } =
  HH.button
    [ HP.id btnId, cls [ "capture-btn" ], HP.type_ HP.ButtonButton, HE.handler (EventType "mousedown") KeepBoxFocus, HE.onClick \_ -> CaptureTap btnId, HP.disabled (isJust why), testId ("board.capture" <> (if place == "" then "" else "." <> place)), HP.title words, HP.attr (HH.AttrName "aria-label") words ]
    [ SE.svg [ SA.viewBox 0.0 0.0 24.0 24.0, SA.width 24.0, SA.height 24.0, HP.attr (HH.AttrName "aria-hidden") "true" ]
        [ stroke "M3 7.5V5a2 2 0 0 1 2-2h2.5M16.5 3H19a2 2 0 0 1 2 2v2.5M21 16.5V19a2 2 0 0 1-2 2h-2.5M7.5 21H5a2 2 0 0 1-2-2v-2.5"
        , stroke "M7 9.8h1.9l1-1.6h4.2l1 1.6H17a1 1 0 0 1 1 1v4.4a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-4.4a1 1 0 0 1 1-1z"
        , SE.circle [ SA.cx 12.0, SA.cy 12.8, SA.r 1.7, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5 ]
        ]
    , if elem place [ "", "settings", "changes", "graph", "problem" ] then HH.span [ cls [ "capture-word" ] ] [ HH.text "Screenshot" ] else HH.text "" -- a wide window has room to say it
    ]
  where
  btnId = "capture-btn" <> (if place == "" then "" else "-" <> place)
  words = fromMaybe (if joins then "Add a screenshot to your message" else "Send a screenshot to Claude") why
  stroke d = SE.path [ HP.attr (HH.AttrName "d") d, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.5, HP.attr (HH.AttrName "stroke-linecap") "round", HP.attr (HH.AttrName "stroke-linejoin") "round" ]

-- | The capture's name among the board's pictures (the full-screen viewer).
pictureId :: String
pictureId = "capture"

-- | real: the browser's own picture can be had in place of the drawn one (CaptureHelpers.realOffered). speak (to-do #3292):
-- | the message box's own Speak, for the note; Nothing: the app does not listen here. leaving: he closes it with words in
-- | it, and is asked first.
sheet :: forall w. { real :: Boolean, speak :: Maybe Speak, leaving :: Boolean } -> Cap -> HH.HTML w Action
sheet v c =
  HH.div [ cls [ "sheet", "capture-sheet" ], HP.id "capture-sheet", testId "board.captureSheet", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-labelledby") "capture-title" ]
    [ HH.div [ cls [ "sheet-backdrop" ], HE.onClick \_ -> CaptureCancel, testId "board.capture.backdrop" ] []
    , HH.div [ cls [ "sheet-body" ] ]
        [ HH.h2 [ HP.id "capture-title", HP.tabIndex (-1) ] [ HH.text (if c.got == ThisPage then "Send this screen to Claude" else "Send a picture to Claude") ]
        , case c.why of
            Just y -> HH.div [ cls [ "capture-none" ], testId "board.capture.none" ]
              [ HH.p [ HP.id "capture-why" ] [ HH.text (whyWords y) ]
              , HH.div [ cls [ "capture-none-acts" ] ]
                  ( (if y == CannotHere then [] else [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureAskAgain, testId "board.capture.askAgain" ] [ HH.text "Ask the browser again" ] ])
                      <> [ choose "send" "Choose a picture" ]
                  )
              ]
            Nothing -> HH.button [ cls [ "capture-pic" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ViewImage [ { id: pictureId, label: "Screenshot to send" } ] 0, HP.title "Open full screen", HP.attr (HH.AttrName "aria-label") "The screenshot: open full screen", testId "board.capture.picture" ]
              [ HH.img [ HP.src c.shot.url, HP.alt "The screenshot" ] ]
        , case c.hint of
            Just h -> HH.p [ cls [ "capture-hint", clsIf (c.got /= ThisPage) "warn" ], HP.attr (HH.AttrName "role") "status", testId "board.capture.hint" ] [ HH.text h ]
            Nothing -> HH.text ""
        , if isJust c.why then HH.text "" else HH.div [ cls [ "capture-facts" ] ]
            [ HH.p [ cls [ "dim", "capture-from" ], testId "board.capture.from" ] [ HH.text ("From: " <> c.place) ]
            , if c.got == Chosen then choose "chip" "Choose another"
              else if v.real && c.got == ThisPage then HH.button [ cls [ "chip", "capture-real" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureAskAgain, HP.title "Not as you see it? The browser can take one; it asks you first", testId "board.capture.real" ] [ HH.text "Use the browser's picture" ]
              else HH.text ""
            ]
        , case c.about of
            Just a -> HH.div [ cls [ "about", "capture-about" ], testId "board.capture.about" ]
              [ HH.span [ cls [ "about-text" ], HP.title (aboutShown a.chip) ] [ HH.text (aboutShown a.chip) ]
              , HH.button [ cls [ "about-clear" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureAboutOff, HP.title "Send it without tying it to this row", HP.attr (HH.AttrName "aria-label") "Not about this row: take it off", testId "board.capture.aboutOff" ] [ HH.text "×" ]
              ]
            Nothing -> HH.text ""
        , HH.textarea [ cls [ "capture-note" ], HP.id "capture-note", HP.rows 2, HP.value c.note, HP.placeholder (maybe idle (Speak.hint idle) v.speak), HP.readOnly (maybe false (\p -> p.on || p.starting) v.speak), HP.attr (HH.AttrName "aria-label") idle, HE.onValueInput CaptureNote, HE.onKeyDown CaptureKey, testId "board.capture.note" ]
        , case problem of
            Just p -> HH.p [ cls [ "send-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.capture.error" ] [ HH.text p ]
            Nothing -> HH.text ""
        , maybe (HH.text "") Speak.line v.speak
        , if v.leaving then HH.div [ cls [ "capture-leaving" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-labelledby") "capture-leaving", testId "board.capture.leaving" ]
            [ HH.p [ HP.id "capture-leaving" ] [ HH.text "Your note is not sent yet. Throw it away with the screenshot?" ]
            , HH.div [ cls [ "sheet-actions" ] ]
                [ HH.button [ cls [ "chip" ], HP.id "capture-keep", HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureKeep, testId "board.capture.keep" ] [ HH.text "Keep it" ]
                , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureThrow, testId "board.capture.throw" ] [ HH.text "Throw it away" ]
                ]
            ]
          else HH.div [ cls [ "sheet-actions" ] ]
            [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureCancel, testId "board.capture.cancel" ] [ HH.text "Cancel" ]
            , maybe (HH.text "") Speak.button v.speak
            , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled (isJust problem || isJust c.why), HP.title (if isJust c.why then "Choose a picture first" else ""), HE.onClick \_ -> CaptureSend, testId "board.capture.send" ] [ HH.text "Send" ]
            ]
        ]
    ]
  where
  choose kind words = HH.label [ cls [ kind, "capture-choose" ], testId "board.capture.choose" ]
    [ HH.text words
    , HH.input [ HP.type_ HP.InputFile, HP.attr (HH.AttrName "accept") "image/*", HE.handler (EventType "change") CapturePicked, HP.attr (HH.AttrName "aria-label") words, HP.id "capture-file", testId "board.capture.file" ]
    ]
  idle = "Add a note (optional)"
  over = noteFits maxChars c
  problem = case c.shot.error of
    Just e -> Just ("This picture cannot be sent: " <> e)
    Nothing | over > 0 -> Just ("Too long to send: take out " <> show over <> (if over == 1 then " character" else " characters"))
    Nothing -> Nothing

-- | What became of the last one, at the foot of any screen (Utils.Quiet), with what he can do about it.
line :: forall w. SendLine -> HH.HTML w Action
line l =
  HH.div [ cls [ "capture-line", clsIf l.bad "bad" ], HP.id "capture-line", testId "board.captureLine" ]
    [ HH.span [ HP.attr (HH.AttrName "role") "status", testId "board.captureLine.text" ] [ HH.text l.text ]
    , if l.discard then HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureDiscard, HP.title "Let this screenshot go: it is not sent", testId "board.captureLine.discard" ] [ HH.text "Discard" ] else HH.text ""
    , case l.act of
        Just a -> HH.button [ cls [ if l.bad then "send" else "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> if a == OpenChat then CaptureChat else CaptureRetry, testId "board.captureLine.act" ] [ HH.text (show a) ]
        Nothing -> HH.text ""
    ]
