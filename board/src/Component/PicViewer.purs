-- | To-do #2299: a chat picture full screen, as iMessage: over the chat on a dark backdrop (nothing behind it moves),
-- | Close at the top left and Save at the top right. Pinch, double-tap, pan and the swipes are Utils/PicViewer.js's.
-- | To-do #3253: the pictures it was shown with (its message's, its to-do's, the message box's) are a swipe, an arrow key
-- | or a side button away, in their order; "2 of 4" says where he is. One alone has none of that.
-- | To-do #3412: Zoom out, Zoom in and Whole picture; Utils/PicViewer.js does them (data-pic-zoom) and greys them.
module Component.PicViewer
  ( Viewer
  , Pic
  , Extra
  , render
  , renderWith
  , shown
  ) where

import Prelude

import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ImagesHelpers (imageLoading)
import Component.View (testId)
import Data.Array (index, length, mapWithIndex)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), isJust, maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE

-- | A picture's id and the words that name it.
type Pic = { id :: String, label :: String }

-- | The pictures, which one is shown, a Save under way, and what the last Save said.
type Viewer = { set :: Array Pic, at :: Int, saving :: Boolean, note :: Maybe String }

shown :: Viewer -> Maybe Pic
shown v = index v.set v.at

hidden :: forall r i. HP.IProp r i
hidden = HP.attr (HH.AttrName "aria-hidden") "true"

-- | Story #592: the viewer opened from the chat's pictures: how many there are in all (more than are loaded yet), and
-- | under the picture who sent it, when, its words, and Show in chat (jumping: on its way there; gone: its file is).
type Extra = { total :: Int, who :: String, at :: String, words :: String, gone :: Boolean, jumping :: Boolean }

render :: forall w. Map String String -> Viewer -> HH.HTML w Action
render urls v = renderWith urls v Nothing

renderWith :: forall w. Map String String -> Viewer -> Maybe Extra -> HH.HTML w Action
renderWith urls v extra =
  HH.div [ cls [ "pic-viewer", clsIf (isJust extra) "with-foot" ], HP.id "pic-viewer", HP.tabIndex (-1), testId "board.picViewer", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-label") label ]
    [ HH.div [ cls [ "pic-viewer-bar" ] ]
        [ HH.button [ cls [ "chip", "pic-viewer-close" ], HP.type_ HP.ButtonButton, HP.id "pic-viewer-close", HE.onClick \_ -> PicViewerClose, testId "board.picViewer.close" ] [ HH.text "Close" ]
        , if many then HH.span [ cls [ "pic-viewer-count" ], hidden, testId "board.picViewer.count" ] [ HH.text (show (v.at + 1) <> " of " <> show total) ] else HH.text ""
        , case shown v >>= urlOf of
            Just _ -> HH.div [ cls [ "pic-viewer-zoom" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Zoom" ]
              [ zoom "out" "Zoom out" true (icon "M3 8 H13")
              , zoom "in" "Zoom in" false (icon "M3 8 H13 M8 3 V13")
              , zoom "whole" "Whole picture" true (HH.text "Whole picture")
              ]
            Nothing -> HH.text ""
        , case shown v >>= urlOf of
            Just _ -> HH.button [ cls [ "send", "pic-viewer-save" ], HP.type_ HP.ButtonButton, HP.disabled v.saving, HE.onClick \_ -> PicViewerSave, testId "board.picViewer.save", HP.title "Save this picture (share it from a phone or tablet)" ] [ HH.text (if v.saving then "Saving…" else "Save") ]
            Nothing -> HH.text ""
        ]
    , case v.note of
        Just t -> HH.p [ cls [ "pic-viewer-note" ], HP.attr (HH.AttrName "role") "status", testId "board.picViewer.note" ] [ HH.text t ]
        Nothing -> HH.text ""
    , HH.div [ cls [ "pic-viewer-stage" ], testId "board.picViewer.stage" ]
        [ HH.div [ cls [ "pic-viewer-track" ] ] (mapWithIndex slide v.set) ]
    , case extra of
        Just x -> HH.div [ cls [ "pic-viewer-foot" ], testId "board.picViewer.foot" ]
          [ HH.div [ cls [ "pic-viewer-about" ] ]
              [ HH.div [ cls [ "pic-viewer-who" ] ] [ HH.text (x.who <> ", " <> x.at) ]
              , if x.words == "" then HH.text "" else HH.div [ cls [ "pic-viewer-words" ], testId "board.picViewer.words" ] [ HH.text x.words ]
              ]
          , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled x.jumping, HE.onClick \_ -> PicsShow, HP.title "Go to this message in the chat", testId "board.picViewer.showInChat" ] [ HH.text (if x.jumping then "Loading…" else "Show in chat") ]
          ]
        Nothing -> HH.text ""
    , if many then side (-1) "pic-viewer-prev" "Previous picture" "M10 3.5 L5.5 8 L10 12.5" else HH.text ""
    , if many then side 1 "pic-viewer-next" "Next picture" "M6 3.5 L10.5 8 L6 12.5" else HH.text ""
    , HH.div [ cls [ "sr-only", "pic-viewer-zoom-said" ], HP.attr (HH.AttrName "role") "status" ] [] -- PicViewer.js says how far it is zoomed
    , if many then HH.div [ cls [ "sr-only" ], HP.attr (HH.AttrName "role") "status", testId "board.picViewer.said" ] [ HH.text place ] else HH.text ""
    ]
  where
  n = length v.set
  many = n > 1
  total = maybe n (max n <<< _.total) extra
  name = maybe "" _.label (shown v)
  place = "Picture " <> show (v.at + 1) <> " of " <> show total <> ": " <> name
  label = if many then place else name
  -- every picture has its place on the strip; only the one shown and its two neighbours are drawn (loaded ahead)
  slide i p =
    HH.div ([ cls [ "pic-viewer-slide", clsIf (i == v.at) "cur" ] ] <> if i == v.at then [] else [ hidden ])
      [ if abs (i - v.at) > 1 then HH.text ""
        else case urlOf p of
          Just u -> HH.img ([ cls [ "pic-viewer-img" ], HP.src u, HP.alt p.label, HP.draggable false ] <> if i == v.at then [ testId "board.picViewer.img" ] else [])
          Nothing -> HH.p [ cls [ "pic-viewer-missing" ] ] [ HH.text (if i == v.at && maybe false _.gone extra then "The file of this picture is no longer on the Mac" else if M.lookup p.id urls == Just "" || not (M.member p.id urls) then "Picture not available" else "Loading picture…") ]
      ]
  abs x = if x < 0 then -x else x
  zoom what words off inner =
    HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.attr (HH.AttrName "data-pic-zoom") what, HP.attr (HH.AttrName "aria-disabled") (show off), HP.title words, HP.attr (HH.AttrName "aria-label") words, testId ("board.picViewer.zoom." <> what) ] [ inner ]
  icon path =
    SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 20.0, SA.height 20.0, hidden, HP.attr (HH.AttrName "focusable") "false" ]
      [ SE.path [ HP.attr (HH.AttrName "d") path, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.8, HP.attr (HH.AttrName "stroke-linecap") "round", HP.attr (HH.AttrName "stroke-linejoin") "round" ] ]
  side d id words path
    | isJust (index v.set (v.at + d)) =
        HH.button [ cls [ "pic-viewer-side", id ], HP.type_ HP.ButtonButton, HP.id id, HE.onClick \_ -> PicViewerStep d, HP.title words, HP.attr (HH.AttrName "aria-label") words, testId (if d < 0 then "board.picViewer.prev" else "board.picViewer.next") ]
          [ icon path ]
    | otherwise = HH.text ""
  urlOf p = case M.lookup p.id urls of
    Just u | u /= "" && u /= imageLoading -> Just u
    _ -> Nothing
