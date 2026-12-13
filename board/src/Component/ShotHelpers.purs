-- | His pictures in a message (docs/plans/2026-12-11-board-send-pictures.md): the apps' convention (web/attach.js,
-- | BridgeChat ShotText). Each picture is uploaded with POST /v1/shot (a file on the Mac Claude can Read) and rides in the
-- | text as one "\n(screenshot: <path>)" line; a message of pictures alone is "(screenshot only)" and the lines. The
-- | watcher prints the text as is, so the AI gets each path. A bubble draws the lines as thumbnails.
module Component.ShotHelpers
  ( maxShots
  , Shot
  , shotLine
  , outgoing
  , shotPaths
  , shotWords
  , shotName

  , room
  , uploading
  , ready
  , canSendWith
  , tooMany
  ) where

import Prelude

import Data.Array (filter, length, mapMaybe, null)
import Data.Foldable (foldMap)
import Data.Array.NonEmpty as NEA
import Data.Either (hush)
import Data.Maybe (Maybe(..), isJust, isNothing)
import Data.String (Pattern(..), drop, lastIndexOf, length, take, trim) as S
import Data.String.CodeUnits as CU
import Data.String.Regex (Regex, match, regex, replace, test)
import Data.String.Regex.Flags (global)
import Bridge.Types.Image (validShotName)

-- | At most this many in one message (ShotText.max, AI_SHOT_MAX).
maxShots :: Int
maxShots = 4

-- | A picture in the tray over the box: its preview (a blob: URL of the file he gave), and once uploaded its path on the
-- | Mac; an upload that failed keeps its reason (Send waits until he takes it off).
type Shot = { n :: Int, url :: String, path :: Maybe String, error :: Maybe String }

shotLine :: String -> String
shotLine p = "(screenshot: " <> p <> ")"

-- | What Send sends: his words, then each picture's line (ShotText.outgoing).
outgoing :: String -> Array String -> String
outgoing text paths
  | null paths = text
  | otherwise = (if text == "" then "(screenshot only)" else text) <> foldMap (\p -> "\n" <> shotLine p) paths

lineRe :: Maybe Regex
lineRe = hush (regex "\\n\\(screenshot: [^)\\n]*\\)" global)

-- | The paths a message's lines carry, in order (ShotText.paths).
shotPaths :: String -> Array String
shotPaths s = case lineRe >>= \re -> match re s of
  Just ms -> mapMaybe (map (\l -> S.take (S.length l - 15) (S.drop 14 l))) (NEA.toArray ms)
  Nothing -> []

-- | A bubble's words: the lines out (the thumbnails show them); "(screenshot only)" is no words at all.
shotWords :: String -> String
shotWords s = case lineRe of
  Just re | test re s ->
    let
      head = S.trim (replace re "" s)
    in
      if head == "(screenshot only)" then "" else head
  _ -> s

-- | The file name of a path, when it is one the bridge made.
shotName :: String -> Maybe String
shotName p =
  let
    n = case S.lastIndexOf (S.Pattern "/") p of
      Just i -> S.drop (i + 1) p
      Nothing -> p
  in
    if validShotName n then Just n else Nothing

-- | How many more fit in this message.
room :: Array Shot -> Int
room shots = max 0 (maxShots - length shots)

uploading :: Array Shot -> Boolean
uploading = not <<< null <<< filter (\s -> isNothing s.path && isNothing s.error)

ready :: Array Shot -> Array String
ready = mapMaybe _.path

-- | Send may send: nothing on its way, no failed picture still in the tray, and words or a picture.
canSendWith :: { draft :: String, sending :: Boolean, shots :: Array Shot, maxChars :: Int } -> Boolean
canSendWith c =
  not c.sending && not (uploading c.shots) && null (filter (isJust <<< _.error) c.shots)
    && (S.trim c.draft /= "" || not (null (ready c.shots)))
    && CU.length (outgoing (S.trim c.draft) (ready c.shots)) <= c.maxChars -- UTF-16 units, as the bridge counts (to-do #195)

-- | The note when he gave more than fit: "only 4 pictures in one message".
tooMany :: Int -> String
tooMany kept = if kept <= 0 then "A message takes at most " <> show maxShots <> " pictures." else "Only " <> show kept <> " more fit: a message takes at most " <> show maxShots <> " pictures."
