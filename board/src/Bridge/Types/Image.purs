-- | A stored picture's reference ({id, w, h}) as notes and agent rows carry it. The id is checked here with the bridge's
-- | own syntax (IMAGE_ID), so a path built from it can only ever be ../v1/images/img_…; an odd id drops the picture. A
-- | to-do made from his message carries that message's pictures too, by their file names (to-do #3877; ../v1/shots/…).
module Bridge.Types.Image
  ( Image
  , decodeImage
  , images
  , imagePath
  , validImageId
  , validShotName
  , shotImage
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Data.String.Regex (Regex, regex, test)
import Data.String.Regex.Flags (noFlags)
import Utils.Json (Obj, arr, intOr, obj, str)

type Image = { id :: String, w :: Int, h :: Int }

validImageId :: String -> Boolean
validImageId s = case hush (regex "^img_[a-z0-9]{6,40}$" noFlags) of
  Just re -> test re s
  Nothing -> false

decodeImage :: Json -> Maybe Image
decodeImage j = do
  o <- obj j
  id <- str o "id"
  if validImageId id || validShotName id then pure { id, w: clampDim (intOr 0 o "w"), h: clampDim (intOr 0 o "h") } else Nothing
  where
  clampDim n = if n > 0 && n <= 20000 then n else 0

images :: Obj -> String -> Array Image
images o k = mapMaybe decodeImage (arr o k)

-- | Where a picture's bytes are: the AI's (../v1/images/img_…) or one he sent (../v1/shots/<name>, the bridge's own file
-- | names only, docs/plans/2026-12-11-board-send-pictures.md). Anything else is never fetched.
imagePath :: Image -> Maybe String
imagePath i
  | validImageId i.id = Just ("../v1/images/" <> i.id)
  | validShotName i.id = Just ("../v1/shots/" <> i.id)
  | otherwise = Nothing

-- | A file name in the form POST /v1/shot makes (bridge/board.mjs BOARD_ID_ROUTES).
validShotName :: String -> Boolean
validShotName s = case shotNameRe of
  Just re -> test re s
  Nothing -> false

shotNameRe :: Maybe Regex
shotNameRe = hush (regex "^\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-\\d{3}Z(-[1-9]\\d?)?\\.(png|jpg)$" noFlags)

-- | A picture he sent, by its file name (no size known: drawn at its own).
shotImage :: String -> Image
shotImage name = { id: name, w: 0, h: 0 }
