-- | To-do #3096: Reply by voice, the microphone beside a Reply ("reply and speak at the same time"). Drawn beside every
-- | Reply and shown by board.css only while the page has the class `voice-reply` (Board sets it where
-- | ChatHelpers.voiceOffered says the app can listen), so no panel has to be told.
module Component.VoiceReply (voiceBtn, voiceRow, micIcon, replyIcon) where

import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ChatHelpers (Reply)
import Component.View (testId)
import Data.Maybe (maybe)
import Data.String (Pattern(..), stripPrefix)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Prelude

-- | Under a message or a note. `on`: the app listens for a reply to this one.
voiceBtn :: forall w. String -> Boolean -> Reply -> HH.HTML w Action
voiceBtn tid on r = button [ "voice-btn", clsIf on "on" ] tid "Reply by voice" r [ HH.span [ cls [ "voice-face" ] ] [ micIcon ] ]

-- | On a row: `aria` is its Reply's own name ("Reply to to-do #3"), so this one says which row too. `more`: its classes.
voiceRow :: forall w. Array String -> String -> String -> Reply -> HH.HTML w Action
voiceRow more tid aria r = button ([ "voice-btn", "voice-row" ] <> more) tid ("Reply by voice" <> maybe "" (" " <> _) (stripPrefix (Pattern "Reply ") aria)) r
  [ HH.span [ cls [ "act-face" ] ] [ micIcon ] ]

button :: forall w. Array String -> String -> String -> Reply -> Array (HH.HTML w Action) -> HH.HTML w Action
button names tid label r = HH.button
  [ cls names, HP.type_ HP.ButtonButton, HE.onClick \_ -> ReplyVoice r, HP.title "Reply by voice: tap, then speak", HP.attr (HH.AttrName "aria-label") label, testId (tid <> ".voice") ]

-- | Reply's arrow, drawn: an iPhone shows the character as a blue emoji, which stood alone where the word has no room.
replyIcon :: forall w i. HH.HTML w i
replyIcon =
  SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, SA.classes [ HH.ClassName "reply-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
    [ SE.path [ HP.attr (HH.AttrName "d") "M6 3 2.5 6.5 6 10M2.5 6.5h7.25a3.25 3.25 0 0 1 0 6.5H7.5", HP.attr (HH.AttrName "fill") "none", HP.attr (HH.AttrName "stroke") "currentColor", HP.attr (HH.AttrName "stroke-width") "1.4", HP.attr (HH.AttrName "stroke-linecap") "round", HP.attr (HH.AttrName "stroke-linejoin") "round" ] ]

-- | The microphone (Speak's own, while it is the next thing to tap: board.css .speak.next).
micIcon :: forall w i. HH.HTML w i
micIcon =
  SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 16.0, SA.height 16.0, SA.classes [ HH.ClassName "mic-icon" ], HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
    [ SE.path [ HP.attr (HH.AttrName "d") "M8 1.5a2.25 2.25 0 0 1 2.25 2.25v4a2.25 2.25 0 0 1-4.5 0v-4A2.25 2.25 0 0 1 8 1.5zM3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2.5M5.5 14.5h5", HP.attr (HH.AttrName "fill") "none", HP.attr (HH.AttrName "stroke") "currentColor", HP.attr (HH.AttrName "stroke-width") "1.4", HP.attr (HH.AttrName "stroke-linecap") "round" ] ]
