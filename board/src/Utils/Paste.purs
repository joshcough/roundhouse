-- | #1493, #1509: whether the board may take a paste in the chat box (Paste.js). Only a clipboard of files and nothing
-- | else; any words on it are the browser's to paste into the box.
module Utils.Paste (filesOnly) where

import Effect (Effect)
import Web.Event.Event (Event)

foreign import filesOnly :: Event -> Effect Boolean
