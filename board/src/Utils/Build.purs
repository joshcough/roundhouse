module Utils.Build
  ( buildStamp
  ) where

-- | The build this page is (16 hex characters), or "" when it was never stamped.
foreign import buildStamp :: String
