module Utils.Meta
  ( metaContent
  , showFailure
  , nativeShell
  ) where

import Prelude

import Effect (Effect)

foreign import metaContent :: String -> Effect String
foreign import showFailure :: String -> Effect Unit

-- | The Mac app's window (app/App/Sources/MacShell.swift sets window.nrNativeShell before the board starts).
foreign import nativeShell :: Effect Boolean
