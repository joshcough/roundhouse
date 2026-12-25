-- | #527: the message box that shows formatting as you type (MessageBox.js, a custom element `message-box`). It has a
-- | text box's `value`, `readOnly` and `input` events, so Component.ChatPanel draws it with the same properties.
module Utils.MessageBox
  ( available
  , closeOffer
  , install
  , makeCode
  , offering
  , onByDefault
  , refocus
  ) where

import Prelude

import Effect (Effect)
import Utils.MessageText (Rules, rules)

foreign import installImpl :: Rules -> Effect Unit

-- | Once, before the board draws.
install :: Effect Unit
install = installImpl rules

-- | Whether this page can run it; if not, the plain text box is drawn.
foreign import available :: Effect Boolean

-- | On until he says otherwise: in a browser on a computer that is not a Mac (to-do #3114: dictation apps paste twice
-- | into it there). Off on a touch device and in the app, where the box has not been tried yet with the system's own
-- | dictation and keyboard; Settings turns it on there.
foreign import onByDefault :: Effect Boolean

-- | Whether the box holds a paste that could be a code block (its `box-offer` event says when that changes).
foreign import offering :: Effect Boolean

-- | That paste, made a code block.
foreign import makeCode :: Effect Unit

-- | The offer turned down: the paste stays as it is.
foreign import closeOffer :: Effect Unit

foreign import refocus :: Effect Unit
