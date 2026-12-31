-- | #2010: what the header's connection chip ("Direct", "Relay") means, in one tap. The chip opened Settings at once and
-- | its words were only on a hover title (no hover on a phone), so "Direct" was never explained. Now a tap opens a small
-- | panel under it: what the word means for this device, the live state line (connected, Claude's state, when checked),
-- | and a link to Settings > Connection. Pure: the words come in.
module Component.ConnPopover
  ( popover
  , explain
  ) where

import Prelude

import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Maybe (Maybe, maybe)
import Data.String (Pattern(..), contains)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | The chip's word (ConnHelpers.roadWord) in a sentence. host: the bridge's address host for a direct road ("" when
-- | unknown).
explain :: { word :: String, host :: String } -> String
explain r
  | r.word == "Demo" = "The app's demo: made-up rows, with no Mac behind them."
  | r.word == "Offline" = "The bridge on your Mac is not answering. What you send waits on this device and goes by itself once it answers."
  | r.word == "Relay" = "This device reaches your Mac through the relay, a small server in between, so it works from anywhere. What crosses it is sealed end to end: the relay cannot read it."
  | contains (Pattern "VPN") r.word = "This device talks to the bridge on your Mac" <> hostPart r.host <> " over your VPN, with no relay in between."
  | otherwise = "This device talks straight to the bridge on your Mac" <> hostPart r.host <> ", with no relay in between. It works on the Mac's own network or a VPN."

hostPart :: String -> String
hostPart h = if h == "" then "" else " (" <> h <> ")"

-- | open: shown; word: the chip's word; host: as explain; state: the connection's state line (ConnHelpers.connState tip);
-- | profile: the live profile's name when there are several (Shell.chipName). To-do #2328: why: on the relay, why
-- | (ConnHelpers.relayLine, the panel's first line in place of the bare word; "" none); tried: when the app last tried
-- | the Mac's address (ConnHelpers.relayTried; "" none). To-do #4034: fix: the relay cannot be used, why, and the one
-- | button that mends it (ConnHelpers.roadFix), in place of what the word means.
popover :: forall w. { open :: Boolean, word :: String, host :: String, state :: String, profile :: Maybe String, why :: String, tried :: String, fix :: Maybe { title :: String, text :: String, button :: String, key :: String } } -> HH.HTML w Action
popover p
  | not p.open = HH.text ""
  | otherwise =
      HH.div
        [ cls [ "plan-pop", "conn-pop" ], HP.id "conn-popover", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("Connection: " <> p.word), testId "board.connPopover" ]
        [ HH.div [ cls [ "conn-pop-word" ], testId "board.connPopover.word" ] [ HH.text (maybe (if p.why == "" then p.word else p.why) _.title p.fix) ]
        , HH.p [ cls [ "conn-pop-text" ], testId "board.connPopover.text" ] [ HH.text (maybe (explain { word: p.word, host: p.host }) _.text p.fix) ]
        , maybe (HH.text "") (\f -> HH.button [ cls [ "send", "conn-pop-fix" ], HP.type_ HP.ButtonButton, HP.id "conn-fix-btn", HE.onClick \_ -> ConnFix f.key, testId "board.connPopover.fix" ] [ HH.text f.button ]) p.fix
        , if p.tried == "" then HH.text "" else HH.p [ cls [ "conn-pop-state" ], testId "board.connPopover.tried" ] [ HH.text p.tried ]
        , HH.p [ cls [ "conn-pop-state" ], testId "board.connPopover.state" ] [ HH.text p.state ]
        -- a phone has no room for the profile chip beside it (board.css): its name is here
        , maybe (HH.text "") (\n -> HH.p [ cls [ "conn-pop-state" ], testId "board.connPopover.profile" ] [ HH.text ("Profile in use: " <> n) ]) p.profile
        , HH.div [ cls [ "plan-pop-foot" ] ]
            [ HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HP.id "conn-settings-link", HE.onClick \_ -> ConnPopSettings, testId "board.connPopover.settings" ] [ HH.text "Connection settings" ] ]
        ]
