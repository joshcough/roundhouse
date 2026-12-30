-- | Story #625: what he set about where his messages come from, on GET /v1/watchers (host.origins) and POST
-- | /v1/board/origins' answer: names by device key, and the apps whose messages stay in that app. An older bridge: nothing.
module Bridge.Types.Origins
  ( Origins
  , noOrigins
  , decodeOrigins
  ) where

import Prelude

import Data.Argonaut.Core (toString)
import Data.Array (catMaybes) as A
import Data.Maybe (Maybe, fromMaybe)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (Obj, field, obj, strs)

type Origins = { names :: O.Object String, only :: Array String }

noOrigins :: Origins
noOrigins = { names: O.empty, only: [] }

decodeOrigins :: Obj -> Origins
decodeOrigins h = fromMaybe noOrigins do
  o <- field h "origins" >>= obj :: Maybe Obj
  pure { names: maybeNames (field o "names" >>= obj), only: strs o "only" }
  where
  maybeNames = fromMaybe O.empty <<< map (\o -> O.fromFoldable (A.catMaybes (O.toArrayWithKey (\k v -> Tuple k <$> toString v) o)))
