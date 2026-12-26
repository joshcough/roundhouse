-- | Settings' one interface to where the board runs (to-do #352): the profiles (which bridge, and how), this device's
-- | own switches, and whether a Bridge change can be signed here. Two backings, one shape:
-- |
-- | - In the app's bundled board the app keeps them (Keychain, the relay pairing, Face ID): the page sends `nrNative`
-- |   messages (profileMessage, prefMessage, adminMessage) and the app answers with an `nr-native` event of kind
-- |   `shell` (decodeShellEvent), or `admin` after a signed Bridge change (decodeAdminEvent).
-- | - In a browser, Bridge/Link.js answers the same messages with the same event (to-do #351): This Mac plus the other
-- |   bridges it paired with (through the relay, or by direct address), each added by pasting the pairing text (`paste`).
-- |   Where that cannot run (no WebCrypto or IndexedDB) there is one profile, the page's own bridge (browserShell).
module Bridge.Types.Shell
  ( Profile
  , Pref
  , Shell
  , AdminResult
  , browserShell
  , decodeShellEvent
  , decodeAdminEvent
  , liveProfile
  , unpaired
  , chipName
  , helloMessage
  , profileMessage
  , profilePushMessage
  , profileRoadMessage
  , roads
  , prefMessage
  , textSizeMessage
  , adminMessage
  , closedMessage
  , maxName
  , maxUrl
  , maxToken
  , maxPairing
  , validPairing
  , validUrl
  ) where

import Prelude

import Control.Alt ((<|>))
import Data.Argonaut.Core (Json, fromBoolean, fromNumber, fromObject, fromString, jsonNull, toNumber, toObject)
import Data.Int (fromNumber, toNumber) as Int
import Data.Array (find, length, mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe, isNothing)
import Data.String (Pattern(..), indexOf, stripPrefix, take, trim)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (arr, bool, boolOr, str, strOr)
import Utils.TextSize (TextSize, fromNativeStep, nativeStep)

-- | One bridge the board can talk to. kind: "this" (the page's own bridge, a browser), "direct" (an address) or
-- | "relay" (through the phone relay). summary: how it is reached, in his words ("Relay · ntfy.sh"). push: this profile's
-- | notifications on this device (to-do #329), only from an app that keeps them (Nothing: no switch to show). road: the
-- | app's road for it (to-do #477: "auto", "direct" or "relay"; "" from a browser, which has none to choose). relay: the
-- | host of the relay it is paired through ("" when it has no relay pairing, or from an app that does not say).
-- | demo: the app's demo profile (made-up rows, no Mac).
type Profile = { id :: String, name :: String, kind :: String, summary :: String, url :: String, hasToken :: Boolean, paired :: Boolean, push :: Maybe Boolean, road :: String, relay :: String, demo :: Boolean }

-- | One of this device's own switches (the app's: notifications, dictation), with its one grey line and, when the
-- | system has something to say, a status line ("Off in iPhone Settings").
-- | `kind`: "switch" (an app that says nothing: a switch); or, for Dictation's one choice (to-do #836), "note" (a line of
-- | words, its label) and "choice" (one option: exactly one of a run of them is on, and a tap picks it). `warn`: a
-- | choice that cannot do what it says right now (its line says why), in the warning colour while it is picked. "button"
-- | (to-do #3255): one thing to do; `status` is the button's word, and a tap sends the key.
type Pref = { key :: String, label :: String, help :: String, on :: Boolean, status :: String, kind :: String, warn :: Boolean }

-- | app: the app keeps the profiles (it can add, switch and pair). admin: a Bridge change can be signed here (Face ID).
-- | note: the shell's last words (a test's answer, an error). paste: a profile is paired by pasting the pairing text (a
-- | browser) rather than by the camera (the app). demo: the app's demo mode (made-up rows from a stub bridge inside the
-- | app, for someone with no Mac yet): "offered", "live" (the live profile is the demo), or "" (none: a browser, an old app).
-- | textSize: this device's Text size (to-do #760): the one saved in this page, or the app's own when it keeps one
-- | (Nothing: never chosen, so Default).
-- | alone: the page has no bridge of its own (the Android app, story #250): no This Mac, maybe no profile yet, and the
-- | words say "this device", not "this browser". scan: the shell can read the pairing QR code with the camera, so Pair
-- | with no pasted text scans it. pairing: a pairing is waiting (Add profile waits); code: the 8 characters to type at the
-- | Mac meanwhile; failed: the note is why the last try did not pair (the sheet stays open and shows it).
type Shell = { app :: Boolean, profiles :: Array Profile, active :: String, prefs :: Array Pref, admin :: Boolean, note :: String, paste :: Boolean, demo :: String, textSize :: Maybe TextSize, alone :: Boolean, scan :: Boolean, pairing :: Boolean, code :: String, failed :: Boolean, resume :: Maybe { name :: String, url :: String, pairing :: String } }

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
  , profiles: [ { id: "this", name: "This Mac", kind: "this", summary: "The bridge that served this page", url: "", hasToken: false, paired: false, push: Nothing, road: "", relay: "", demo: false } ]
  , active: "this"
  , prefs: []
  , admin: false
  , note: ""
  , paste: false
  , demo: ""
  , textSize: Nothing
  , alone: false
  , scan: false
  , pairing: false
  , code: ""
  , failed: false
  , resume: Nothing
  }

decodeShellEvent :: Json -> Maybe Shell
decodeShellEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "shell" then Nothing
  else do
    let profiles = mapMaybe profile (arr o "profiles")
    active <- str o "active"
    let alone = boolOr false o "alone"
    -- a shell with no bridge of its own may have no profile yet (the Android app before its first pairing)
    if length profiles == 0 && not alone then Nothing
    else Just { app: true, profiles, active, prefs: mapMaybe pref (arr o "prefs"), admin: boolOr false o "admin", note: strOr "" o "note", paste: boolOr false o "paste", demo: demoOf (strOr "" o "demo"), textSize: O.lookup "textSize" o >>= toNumber >>= Int.fromNumber >>= fromNativeStep, alone, scan: alone && boolOr false o "scan", pairing: boolOr false o "pairing", code: strOr "" o "code", failed: boolOr false o "failed", resume: O.lookup "resume" o >>= toObject <#> \r -> { name: strOr "" r "name", url: strOr "" r "url", pairing: strOr "" r "pairing" } }
  where
  profile p = do
    q <- toObject p
    id <- str q "id"
    name <- str q "name"
    let kind = strOr "direct" q "kind"
    pure { id, name, kind: if kind == "relay" || kind == "this" then kind else "direct", summary: strOr "" q "summary", url: strOr "" q "url", hasToken: boolOr false q "hasToken", paired: boolOr false q "paired", push: bool q "push", road: roadOf (strOr "" q "road"), relay: strOr "" q "relay", demo: boolOr false q "demo" }
  demoOf d = if d == "offered" || d == "live" then d else ""
  roadOf r = if r == "auto" || r == "direct" || r == "relay" then r else ""
  pref p = do
    q <- toObject p
    key <- str q "key"
    label <- str q "label"
    let kind = strOr "switch" q "kind"
    pure { key, label, help: strOr "" q "help", on: boolOr false q "on", status: strOr "" q "status", kind: if kind == "note" || kind == "choice" || kind == "button" then kind else "switch", warn: boolOr false q "warn" }

decodeAdminEvent :: Json -> Maybe AdminResult
decodeAdminEvent j = do
  o <- toObject j
  k <- str o "kind"
  if k /= "admin" then Nothing
  else Just
    { error: case str o "error" of
        Just e | e /= "" -> Just e
        _ -> Nothing
    , restarting: boolOr false o "restarting"
    }

-- | Story #250: a device with no bridge of its own (the Android app) that is paired with no Mac yet. It has nothing to
-- | show but Settings, Connection, so Settings stays open on it until a profile is in use.
unpaired :: Shell -> Boolean
unpaired sh = sh.alone && isNothing (liveProfile sh)

liveProfile :: Shell -> Maybe Profile
liveProfile sh = find (\p -> p.id == sh.active) sh.profiles

-- | The header's chip: the live profile's name, only when there is more than one to choose from. None in the app's demo:
-- | the connection label beside the dot already says Demo (ConnHelpers.roadWord), and two chips said it twice.
chipName :: Shell -> Maybe String
chipName sh = if length sh.profiles > 1 && sh.demo /= "live" then _.name <$> liveProfile sh else Nothing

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

-- | {v: 1, op: "profile", action, …}: switch | addDirect | addRelay | pair | edit | remove | test | demo (start the demo). Every text is cut to
-- | its limit here, and checked again in the app. pairing: the pasted pairing text (a browser's addRelay / addDirect).
-- | To-do #837: the app's addRelay takes an address and token too (a profile with both from the start), and an edit's
-- | empty address takes a paired profile's address away.
profileMessage :: String -> { id :: String, name :: String, url :: String, token :: Maybe String, pairing :: String } -> Json
profileMessage action f = msg "profile"
  ( [ Tuple "action" (fromString action)
    , Tuple "id" (fromString f.id)
    , Tuple "name" (fromString (take maxName (trim f.name)))
    , Tuple "url" (fromString (take maxUrl (trim f.url)))
    ]
      <> case f.token of
        Just t -> [ Tuple "token" (fromString (take maxToken (trim t))) ]
        Nothing -> []
      <> (if trim f.pairing == "" then [] else [ Tuple "pairing" (fromString (take maxPairing (trim f.pairing))) ])
  )

-- | {v: 1, op: "profile", action: "push", id, on}: that profile's notifications on this device (to-do #329).
profilePushMessage :: String -> Boolean -> Json
profilePushMessage id on = msg "profile" [ Tuple "action" (fromString "push"), Tuple "id" (fromString id), Tuple "on" (fromBoolean on) ]

-- | {v: 1, op: "profile", action: "road", id, road}: the road that profile takes (to-do #544): auto | direct | relay.
profileRoadMessage :: String -> String -> Json
profileRoadMessage id road = msg "profile" [ Tuple "action" (fromString "road"), Tuple "id" (fromString id), Tuple "road" (fromString road) ]

-- | The three roads, in his words (BridgeChat RoadMode.label).
roads :: Array { key :: String, label :: String }
roads = [ { key: "auto", label: "Automatic" }, { key: "direct", label: "Address only" }, { key: "relay", label: "Relay only" } ]

-- | The pairing text's limit: rhpair1:, two 43-character keys and a relay address of at most 100 characters.
maxPairing :: Int
maxPairing = 300

-- | A pasted pairing text that could be one (the browser's shell checks it in full).
validPairing :: String -> Boolean
validPairing t = case stripPrefix (Pattern "rhpair1:") (trim t) of
  Just rest -> rest /= "" && indexOf (Pattern " ") rest == Nothing
  Nothing -> false

-- | {v: 1, op: "pref", key, on}: one of this device's switches.
prefMessage :: String -> Boolean -> Json
prefMessage key on = msg "pref" [ Tuple "key" (fromString key), Tuple "on" (fromBoolean on) ]

-- | {v: 1, op: "textSize", step}: this device's Text size, as the app's own step (to-do #760); the app keeps it.
textSizeMessage :: TextSize -> Json
textSizeMessage t = msg "textSize" [ Tuple "step" (fromNumber (Int.toNumber (nativeStep t))) ]

-- | {v: 1, op: "admin", action: set | restart | forget, key?, value?, id?}: a Bridge change the app signs (Face ID).
adminMessage :: String -> { key :: String, value :: Maybe Json, id :: String } -> Json
adminMessage action a = msg "admin"
  ( [ Tuple "action" (fromString action) ] <> case action of
      "set" -> [ Tuple "key" (fromString a.key), Tuple "value" (fromMaybe jsonNull a.value) ]
      "forget" -> [ Tuple "id" (fromString a.id) ]
      _ -> []
  )

-- | {v: 1, op: "settingsClosed"}: Settings closed (a host that shows only Settings closes its sheet).
closedMessage :: Json
closedMessage = msg "settingsClosed" []
