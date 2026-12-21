-- | Settings' tabs (to-do #761, msg #900: "too much crammed into one"; his other apps' Settings have tabs):
-- | a row of tab chips under the title and one short page per tab. Each section of Component.Settings belongs to one
-- | tab (`sectionTab`); a tab with no section on this device (Notifications in a browser) is not drawn. The tab open
-- | last comes back (localStorage `board.settingsTab`).
module Component.SettingsTab
  ( Tab(..)
  , all
  , key
  , fromKey
  , label
  , sectionTab
  , shown
  , current
  , prefKey
  ) where

import Prelude

import Data.Array (elem, filter, find, head)
import Data.Maybe (Maybe, fromMaybe)

data Tab = General | Connection | Notifications | Watchers | Tokens | Addons | Advanced

derive instance Eq Tab

instance Show Tab where
  show = key

-- | In the order they are drawn.
all :: Array Tab
all = [ General, Connection, Notifications, Watchers, Tokens, Addons, Advanced ]

-- | What is saved, and the tabs' test ids ("board.settingsTab.<key>").
key :: Tab -> String
key = case _ of
  General -> "general"
  Connection -> "connection"
  Notifications -> "notifications"
  Watchers -> "watchers"
  Tokens -> "tokens"
  Addons -> "addons"
  Advanced -> "advanced"

fromKey :: String -> Maybe Tab
fromKey k = find (\t -> key t == k) all

label :: Tab -> String
label = case _ of
  General -> "General"
  Connection -> "Connection"
  Notifications -> "Notifications"
  Watchers -> "Watchers"
  Tokens -> "Tokens"
  Addons -> "Add-ons"
  Advanced -> "Advanced"

-- | Which tab a section (by its id) is on: Text size and the app's dictation switches under General; the profiles and
-- | the paired devices under Connection; the bridge's own settings under Advanced. A section this does not know lands
-- | on General, so a new one is never lost.
sectionTab :: String -> Tab
sectionTab = case _ of
  "connection" -> Connection
  "phone" -> Connection
  "notifications" -> Notifications
  "browser-notify" -> General -- #2010: a browser's own notifications switch (static/notify.js); Notifications stays the app's
  "codehost" -> General
  "watchers" -> Watchers
  "tokens" -> Tokens
  "addons" -> Addons
  "bridge" -> Advanced
  _ -> General

-- | The tabs to draw for these sections (their ids), in `all`'s order.
shown :: Array String -> Array Tab
shown ids = let used = map sectionTab ids in filter (\t -> elem t used) all

-- | The tab that is open: the wanted one when it is drawn, else the first that is.
current :: Array String -> Tab -> Tab
current ids want = let ts = shown ids in if elem want ts then want else fromMaybe General (head ts)

-- | Utils.Prefs' key (localStorage `board.settingsTab`).
prefKey :: String
prefKey = "settingsTab"
