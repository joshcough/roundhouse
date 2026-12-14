-- | Settings' one interface to where the board runs (to-do #352): the profiles (which bridge, and how), this device's
-- | own switches, and whether a Bridge change can be signed here. Two backings, one shape:
-- |
-- | - In the app's bundled board the app keeps them (Keychain, the relay pairing, Face ID): the page sends `nrNative`
-- |   messages (profileMessage, prefMessage, adminMessage) and the app answers with an `nr-native` event of kind
-- |   `shell` (decodeShellEvent), or `admin` after a signed Bridge change (decodeAdminEvent).
-- | - In a browser there is one profile, the bridge that served the page (browserShell).
module Bridge.Types.Shell
  ( Profile
  , Pref
  , Shell
  , AdminResult
  , browserShell
  , decodeShellEvent
  , decodeAdminEvent
  , liveProfile
  , chipName
  , helloMessage
  , profileMessage
  , prefMessage
  , adminMessage
  , closedMessage
  , maxName
  , maxUrl
  , maxToken
  , validUrl
  ) where

import Prelude

import Control.Alt ((<|>))
import Data.Argonaut.Core (Json, fromBoolean, fromNumber, fromObject, fromString, jsonNull, toObject)
import Data.Array (find, length, mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), indexOf, stripPrefix, take, trim)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (arr, boolOr, str, strOr)

-- | One bridge the board can talk to. kind: "this" (the page's own bridge, a browser), "direct" (an address) or
-- | "relay" (through the phone relay). summary: how it is reached, in his words ("Relay · ntfy.sh").
type Profile = { id :: String, name :: String, kind :: String, summary :: String, url :: String, hasToken :: Boolean, paired :: Boolean }

-- | One of this device's own switches (the app's: notifications, dictation), with its one grey line and, when the
-- | system has something to say, a status line ("Off in iPhone Settings").
type Pref = { key :: String, label :: String, help :: String, on :: Boolean, status :: String }

-- | app: the app keeps the profiles (it can add, switch and pair). admin: a Bridge change can be signed here (Face ID).
-- | note: the shell's last words (a test's answer, an error).
type Shell = { app :: Boolean, profiles :: Array Profile, active :: String, prefs :: Array Pref, admin :: Boolean, note :: String }

-- | After a signed Bridge change: its refusal's words (Nothing: done), and whether the bridge is restarting.
type AdminResult = { error :: Maybe String, restarting :: Boolean }

maxName :: Int
maxName = 40

maxUrl :: Int
maxUrl = 300

maxToken :: Int
maxToken = 300

-- | A browser's board: the bridge that served it, nothing to add or switch.
browserShell :: Shell
browserShell =
  { app: false
  , profiles: [ { id: "this", name: "This Mac", kind: "this", summary: "The bridge that served this page", url: "", hasToken: false, paired: false } ]
  , active: "this"
  , prefs: []
  , admin: false
  , note: ""
  }

decodeShellEvent :: Json -> Maybe Shell
decodeShellEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "shell" then Nothing
  else do
    let profiles = mapMaybe profile (arr o "profiles")
    active <- str o "active"
    if length profiles == 0 then Nothing
    else Just { app: true, profiles, active, prefs: mapMaybe pref (arr o "prefs"), admin: boolOr false o "admin", note: strOr "" o "note" }
  where
  profile p = do
    q <- toObject p
    id <- str q "id"
    name <- str q "name"
    let kind = strOr "direct" q "kind"
    pure { id, name, kind: if kind == "relay" then "relay" else "direct", summary: strOr "" q "summary", url: strOr "" q "url", hasToken: boolOr false q "hasToken", paired: boolOr false q "paired" }
  pref p = do
    q <- toObject p
    key <- str q "key"
    label <- str q "label"
    pure { key, label, help: strOr "" q "help", on: boolOr false q "on", status: strOr "" q "status" }

decodeAdminEvent :: Json -> Maybe AdminResult
decodeAdminEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "admin" then Nothing
  else Just { error: case str o "error" of
      Just e | e /= "" -> Just e
      _ -> Nothing
    , restarting: boolOr false o "restarting" }

liveProfile :: Shell -> Maybe Profile
liveProfile sh = find (\p -> p.id == sh.active) sh.profiles

-- | The header's chip: the live profile's name, only when there is more than one to choose from.
chipName :: Shell -> Maybe String
chipName sh = if length sh.profiles > 1 then _.name <$> liveProfile sh else Nothing

-- | An address the app can use: http(s), a host, no spaces.
validUrl :: String -> Boolean
validUrl u0 =
  let
    u = trim u0
    rest = fromMaybe "" (stripPrefix (Pattern "https://") u <|> stripPrefix (Pattern "http://") u)
  in
    rest /= "" && indexOf (Pattern " ") u == Nothing && take 1 rest /= "/" && take 1 rest /= ":"

msg :: String -> Array (Tuple String Json) -> Json
msg op rest = fromObject (O.fromFoldable ([ Tuple "v" (fromNumber 1.0), Tuple "op" (fromString op) ] <> rest))

-- | {v: 1, op: "shell", action: "hello"}: the page is up; the app answers with its `shell` event.
helloMessage :: Json
helloMessage = msg "shell" [ Tuple "action" (fromString "hello") ]

-- | {v: 1, op: "profile", action, …}: switch | addDirect | addRelay | pair | edit | remove | test. Every text is cut to
-- | its limit here, and checked again in the app.
profileMessage :: String -> { id :: String, name :: String, url :: String, token :: Maybe String } -> Json
profileMessage action f = msg "profile"
  ( [ Tuple "action" (fromString action)
    , Tuple "id" (fromString f.id)
    , Tuple "name" (fromString (take maxName (trim f.name)))
    , Tuple "url" (fromString (take maxUrl (trim f.url)))
    ]
      <> case f.token of
        Just t -> [ Tuple "token" (fromString (take maxToken (trim t))) ]
        Nothing -> []
  )

-- | {v: 1, op: "pref", key, on}: one of this device's switches.
prefMessage :: String -> Boolean -> Json
prefMessage key on = msg "pref" [ Tuple "key" (fromString key), Tuple "on" (fromBoolean on) ]

-- | {v: 1, op: "admin", action: set | restart | forget, key?, value?, id?}: a Bridge change the app signs (Face ID).
adminMessage :: String -> { key :: String, value :: Maybe Json, id :: String } -> Json
adminMessage action a = msg "admin" ([ Tuple "action" (fromString action) ] <> case action of
  "set" -> [ Tuple "key" (fromString a.key), Tuple "value" (fromMaybe jsonNull a.value) ]
  "forget" -> [ Tuple "id" (fromString a.id) ]
  _ -> [])

-- | {v: 1, op: "settingsClosed"}: Settings closed (a host that shows only Settings closes its sheet).
closedMessage :: Json
closedMessage = msg "settingsClosed" []
