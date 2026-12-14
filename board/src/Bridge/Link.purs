-- | The browser board's link to another bridge (to-do #351; Bridge/Link.js, docs/phone-approvals.md "A browser board").
-- | install sets up the browser's shell (Settings' profiles, kept in IndexedDB) and, while a remote profile is live, the
-- | stand-in for the app's nrBridge handler, so the board then runs the app's own path (NativeM). Nothing in the app.
module Bridge.Link
  ( install
  ) where

import Prelude

import Effect (Effect)

-- | Before the board draws: in the app (its own handlers) it does nothing.
foreign import install :: Effect Unit
