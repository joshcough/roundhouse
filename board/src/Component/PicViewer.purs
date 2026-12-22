-- | To-do #2299: a chat picture full screen, as iMessage: over the chat on a dark backdrop (nothing behind it moves),
-- | Close at the top left and Save at the top right. Pinch, double-tap, pan and swipe down are Utils/PicViewer.js's.
module Component.PicViewer
  ( Viewer
  , render
  ) where

import Prelude

import CSS.Class (cls)
import Component.Action (Action(..))
import Component.ImagesHelpers (imageLoading)
import Component.View (testId)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..))
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | The picture open (its id and the words that name it), a Save under way, and what the last Save said.
type Viewer = { id :: String, label :: String, saving :: Boolean, note :: Maybe String }

render :: forall w. Map String String -> Viewer -> HH.HTML w Action
render urls v =
  HH.div [ cls [ "pic-viewer" ], HP.id "pic-viewer", testId "board.picViewer", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-label") v.label ]
    [ HH.div [ cls [ "pic-viewer-bar" ] ]
        [ HH.button [ cls [ "chip", "pic-viewer-close" ], HP.type_ HP.ButtonButton, HP.id "pic-viewer-close", HE.onClick \_ -> PicViewerClose, testId "board.picViewer.close" ] [ HH.text "Close" ]
        , case url of
            Just _ -> HH.button [ cls [ "send", "pic-viewer-save" ], HP.type_ HP.ButtonButton, HP.disabled v.saving, HE.onClick \_ -> PicViewerSave, testId "board.picViewer.save", HP.title "Save this picture (share it from a phone or tablet)" ] [ HH.text (if v.saving then "Saving…" else "Save") ]
            Nothing -> HH.text ""
        ]
    , case v.note of
        Just n -> HH.p [ cls [ "pic-viewer-note" ], HP.attr (HH.AttrName "role") "status", testId "board.picViewer.note" ] [ HH.text n ]
        Nothing -> HH.text ""
    , HH.div [ cls [ "pic-viewer-stage" ], testId "board.picViewer.stage" ]
        [ case url of
            Just u -> HH.img [ cls [ "pic-viewer-img" ], HP.src u, HP.alt v.label, HP.draggable false, testId "board.picViewer.img" ]
            Nothing -> HH.p [ cls [ "pic-viewer-missing" ] ] [ HH.text (if M.lookup v.id urls == Just imageLoading then "Loading picture…" else "Picture not available") ]
        ]
    ]
  where
  url = case M.lookup v.id urls of
    Just u | u /= "" && u /= imageLoading -> Just u
    _ -> Nothing
