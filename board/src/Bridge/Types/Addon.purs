-- | GET /v1/addons (bridge/addons.mjs, bridge/addon-jobs.mjs, docs/add-ons.md): the bridge's add-ons (optional
-- | features with their own code, download and settings), each with its state (the bridge decides it: ready,
-- | not-installed, installing, update, off, error), what is on disk, the running job, the last job's result, its
-- | settings and the actions this caller may start. `editable` is false on the app's board (read-only there).
module Bridge.Types.Addon
  ( Addon
  , AddonAsset
  , AddonJob
  , AddonLast
  , AddonSetting
  , AddonValue(..)
  , AddonsPage
  , decodeAddonsPage
  , valueJson
  ) where

import Prelude

import Control.Alt ((<|>))
import Data.Argonaut.Core (Json, fromBoolean, fromNumber, fromString, toBoolean, toNumber, toString)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (arr, boolOr, field, num, obj, str, strOr, strs)

-- | A setting's value: a switch, a number (seconds, or a choice among numbers) or a word (a choice among words).
data AddonValue = VBool Boolean | VNum Number | VStr String

derive instance Eq AddonValue

instance Show AddonValue where
  show = case _ of
    VBool b -> "(VBool " <> show b <> ")"
    VNum n -> "(VNum " <> show n <> ")"
    VStr s -> "(VStr " <> show s <> ")"

decodeValue :: Json -> Maybe AddonValue
decodeValue j = (VBool <$> toBoolean j) <|> (VNum <$> toNumber j) <|> (VStr <$> toString j)

valueJson :: AddonValue -> Json
valueJson = case _ of
  VBool b -> fromBoolean b
  VNum n -> fromNumber n
  VStr s -> fromString s

type AddonAsset = { id :: String, label :: String, present :: Boolean, bytes :: Number, linked :: Boolean }

type AddonJob = { action :: String, step :: String, pct :: Maybe Number }

type AddonLast = { action :: String, status :: String, error :: Maybe String, log :: Array String }

type AddonSetting = { key :: String, label :: String, help :: String, kind :: String, choices :: Array AddonValue, value :: AddonValue, locked :: Boolean }

type Addon =
  { id :: String
  , name :: String
  , about :: String
  , version :: String
  , source :: String -- builtin | path
  , state :: String -- ready | not-installed | installing | update | off | error (served)
  , on :: Boolean
  , download :: Maybe { bytes :: Number, words :: String }
  , assets :: Array AddonAsset
  , bytes :: Number -- measured on disk
  , freeBytes :: Maybe Number
  , job :: Maybe AddonJob
  , last :: Maybe AddonLast
  , settings :: Array AddonSetting
  , actions :: Array String -- what this caller may start now: install | update | check | uninstall | cancel
  , error :: Maybe String
  }

type AddonsPage = { editable :: Boolean, addons :: Array Addon }

decodeAddon :: Json -> Maybe Addon
decodeAddon j = do
  o <- obj j
  id <- str o "id"
  state <- str o "state"
  pure
    { id
    , name: strOr id o "name"
    , about: strOr "" o "about"
    , version: strOr "" o "version"
    , source: strOr "builtin" o "source"
    , state
    , on: boolOr true o "on"
    , download: do
        d <- field o "download" >>= obj
        bytes <- num d "bytes"
        pure { bytes, words: strOr "" d "words" }
    , assets: mapMaybe asset (arr o "assets")
    , bytes: fromMaybe 0.0 (num o "bytes")
    , freeBytes: num o "freeBytes"
    , job: do
        b <- field o "job" >>= obj
        action <- str b "action"
        pure { action, step: strOr "" b "step", pct: num b "pct" }
    , last: do
        l <- field o "last" >>= obj
        action <- str l "action"
        status <- str l "status"
        pure { action, status, error: str l "error", log: strs l "log" }
    , settings: mapMaybe setting (arr o "settings")
    , actions: strs o "actions"
    , error: str o "error"
    }
  where
  asset a = do
    x <- obj a
    aid <- str x "id"
    pure { id: aid, label: strOr aid x "label", present: boolOr false x "present", bytes: fromMaybe 0.0 (num x "bytes"), linked: boolOr false x "linked" }
  setting s = do
    x <- obj s
    key <- str x "key"
    value <- field x "value" >>= decodeValue
    pure { key, label: strOr key x "label", help: strOr "" x "help", kind: strOr "" x "type", choices: mapMaybe decodeValue (arr x "choices"), value, locked: boolOr false x "locked" }

-- | Nothing: not the page (no `addons` list). An add-on without an id or a state is left out.
decodeAddonsPage :: Json -> Maybe AddonsPage
decodeAddonsPage j = do
  o <- obj j
  _ <- field o "addons"
  pure { editable: boolOr false o "editable", addons: mapMaybe decodeAddon (arr o "addons") }
