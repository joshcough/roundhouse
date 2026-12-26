-- | When a new version of an app goes on a device (to-do #3300, bridge/installs.mjs): the choice, its exceptions, a pause
-- | and what waits. Read on GET /v1/watchers (`installs`; an older bridge sends none), changed with POST /v1/installs.
-- | Plain records: Component.Installs words them.
module Bridge.Types.Installs
  ( When(..)
  , Installs
  , Ready
  , Change(..)
  , whenKey
  , allWhen
  , decodeInstalls
  , encodeChange
  , told
  ) where

import Prelude

import Data.Argonaut.Core (Json, fromArray, fromNumber, fromObject, fromString, jsonNull)
import Data.Array (elem, find, mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (arr, field, num, obj, str, strOr)

data When = RightAway | Button | WhenISay

derive instance Eq When

instance Show When where
  show = whenKey

allWhen :: Array When
allWhen = [ RightAway, Button, WhenISay ]

whenKey :: When -> String
whenKey = case _ of
  RightAway -> "now"
  Button -> "button"
  WhenISay -> "ask"

readWhen :: String -> Maybe When
readWhen k = find (\w -> whenKey w == k) allWhen

-- | goAt: since when Claude has been told to install it.
type Ready = { id :: String, app :: String, device :: String, version :: String, at :: Number, goAt :: Maybe Number, when :: When }

type Installs =
  { when :: When
  , except :: Array { app :: String, device :: String, when :: When }
  , pause :: Maybe { until :: Maybe Number, why :: String } -- until Nothing: no end
  , known :: Array { app :: String, device :: String }
  , ready :: Array Ready
  }

decodeInstalls :: Json -> Maybe Installs
decodeInstalls j = do
  o <- obj j >>= \p -> field p "installs" >>= obj
  when_ <- str o "when" >>= readWhen
  pure
    { when: when_
    , except: mapMaybe (\x -> obj x >>= \e -> { app: _, device: _, when: _ } <$> str e "app" <*> str e "device" <*> (str e "when" >>= readWhen)) (arr o "except")
    , pause: field o "pause" >>= obj <#> \p -> { until: num p "until", why: strOr "" p "why" }
    , known: mapMaybe (\x -> obj x >>= \e -> { app: _, device: _ } <$> str e "app" <*> str e "device") (arr o "known")
    , ready: mapMaybe (\x -> obj x >>= ready when_) (arr o "ready")
    }
  where
  ready w o = do
    id <- str o "id"
    app <- str o "app"
    device <- str o "device"
    pure { id, app, device, version: strOr "" o "version", at: fromMaybe 0.0 (num o "at"), goAt: num o "goAt", when: fromMaybe w (str o "when" >>= readWhen) }

-- | What a tap changes: the choice, one app's on one device (Nothing: as the choice again), a pause until a time
-- | (0: over), or Install on what waits (the ids).
data Change = Choose When | ChooseFor { app :: String, device :: String } (Maybe When) | PauseUntil Number | InstallThese (Array String)

derive instance Eq Change

encodeChange :: Change -> Json
encodeChange = fromObject <<< O.fromFoldable <<< case _ of
  Choose w -> [ Tuple "when" (fromString (whenKey w)) ]
  ChooseFor x w -> [ Tuple "app" (fromString x.app), Tuple "device" (fromString x.device), Tuple "when" (maybe jsonNull (fromString <<< whenKey) w) ]
  PauseUntil t -> [ Tuple "pauseUntil" (fromNumber t) ]
  InstallThese ids -> [ Tuple "install" (fromArray (map fromString ids)) ]

-- | Drawn at once on a tap on Install, before the bridge answers: a second tap asks for nothing twice.
told :: Number -> Array String -> Installs -> Installs
told now ids i = i { ready = map (\r -> if elem r.id ids then r { goAt = Just now } else r) i.ready }
