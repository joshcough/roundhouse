-- | The Speak button, its line and the words of an empty box (step 4 of docs/plans/2026-12-11-native-shell.md): one for the
-- | message box and the screenshot window (to-do #3292), so both look, say and do the same. Whose words the app's are:
-- | Component.ChatHelpers.DictIn; what a tap does: Component.Board (startSpeak).
module Component.Speak
  ( Speak
  , button
  , line
  , hint
  ) where

import Prelude

import Bridge.NativeHelpers (maxDraft)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ChatHelpers (DictIn)
import Component.View (testId)
import Component.VoiceReply (micIcon)
import Data.String.CodeUnits (length)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | place: where the words go. on: the app listens for it. starting (to-do #2728): asked to, and it keeps no sound yet.
-- | sending: a Send waits for the last words. handsFree: that is on, so its button is the Stop. next: the one thing to tap
-- | now. words: what the box holds. note: the app's line about it; refining: the last words are still being settled.
type Speak =
  { place :: DictIn
  , name :: String
  , on :: Boolean
  , starting :: Boolean
  , refining :: Boolean
  , sending :: Boolean
  , handsFree :: Boolean
  , next :: Boolean
  , words :: String
  , note :: String
  }

-- | to-do #3256 UI review: disabled while hands-free is on, never gone: the button beside it stays put.
button :: forall w. Speak -> HH.HTML w Action
button p =
  HH.button
    [ cls [ "speak", clsIf p.on "on", clsIf p.next "next" ]
    , HP.type_ HP.ButtonButton
    , HE.onClick \_ -> MicToggle p.place
    , HP.disabled (p.starting || p.sending || p.handsFree || (not p.on && length p.words > maxDraft)) -- P3-R3: past the start's cap nothing would match; C3-2: not while a send waits
    , HP.title (if p.on then "Stop dictation" else if p.handsFree then "Hands-free is on" else if p.starting then "The microphone is coming on" else "Dictate a message")
    , HP.attr (HH.AttrName "aria-label") word -- the name is the word shown
    , HP.attr (HH.AttrName "aria-pressed") (if p.on then "true" else "false")
    , HP.attr (HH.AttrName "data-mic-stop") (if p.on then "1" else "0") -- to-do #3256: the page's Stop (Bridge/Native.js stopSeen)
    , testId (p.name <> ".speak")
    ]
    [ micIcon, HH.text word ]
  where
  -- to-do #2728: "Wait…" until the app really keeps the sound: a word said before that is lost
  word = if p.on then "Stop" else if p.starting then "Wait…" else "Speak"

-- | What the app says of it: why it does not listen, or that the last words are being settled.
line :: forall w. Speak -> HH.HTML w Action
line p =
  if p.note /= "" || p.refining then
    HH.div [ cls [ "dict-note", "dim", "small" ], testId (p.name <> ".dictation.note"), HP.attr (HH.AttrName "role") "status" ]
      [ HH.text (if p.note /= "" then p.note else "refining…") ]
  else HH.text ""

-- | The words of the empty box; `idle`: its own, with the microphone off.
hint :: String -> Speak -> String
hint idle p = if p.on then "Listening… speak now" else if p.starting then "Getting the microphone ready…" else idle
