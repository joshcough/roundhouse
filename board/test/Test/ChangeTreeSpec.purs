-- | Thin bridge M4: the board makes the Changes tree itself (views/changes.mjs by FFI, Bridge/Types/Change.js) from the
-- | served rows, in whatever order they come and whatever tree fields they carry; it must equal the bridge's served
-- | tree (tests/contract/served.json `changeTree`, made by the bridge's changesView).
module Test.ChangeTreeSpec where

import Prelude

import Bridge.Types.Change (decodeChangesPage)
import Data.Argonaut.Core (Json, fromArray, fromNumber, fromObject, fromString, jsonNull)
import Data.Array (drop, foldl, length, mapMaybe, reverse, take)
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.Tuple (Tuple(..))
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Foreign.Object as FO
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (arr, field, int, obj, parse, str, strs)

load :: Aff Json
load = do
  t <- liftEffect (readTextFile UTF8 "../tests/contract/served.json")
  case parse t of
    Just j -> pure j
    Nothing -> fail "served.json is not JSON" *> pure jsonNull

at :: Json -> Array String -> Json
at = foldl (\j k -> fromMaybe jsonNull (obj j >>= \o -> field o k))

-- | A page with its rows rearranged, each row's served tree fields wrong (the board must not read them).
rework :: (Array Json -> Array Json) -> Json -> Json
rework f j = maybe j (\o -> fromObject (FO.insert "changes" (fromArray (f (map lie (arr o "changes")))) o)) (obj j)
  where
  lie r = maybe r (\x -> fromObject (foldl (\o (Tuple k v) -> FO.insert k v o) x wrong)) (obj r)
  wrong = [ Tuple "depth" (fromNumber 5.0), Tuple "kids" (fromArray [ fromString "w#10" ]), Tuple "look" (fromArray [ fromString "conflicts" ]), Tuple "orphan" (fromString "w#98"), Tuple "retarget" (fromObject (FO.singleton "to" (fromString "nowhere"))), Tuple "then" (fromString "nowhere") ]

type Want = { id :: String, depth :: Int, kids :: Array String, orphan :: Maybe String, retarget :: Maybe String, look :: Array String }

spec :: Spec Unit
spec = describe "thin bridge M4: the Changes tree is the board's (views/changes.mjs)" do
  it "in any order, with the served tree fields wrong or gone, the board draws the bridge's tree and order" do
    j <- load
    let
      want = mapMaybe (\x -> obj x >>= \o -> (\id -> { id, depth: fromMaybe 0 (int o "depth"), kids: strs o "kids", orphan: str o "orphan", retarget: str o "retarget", look: strs o "look" }) <$> str o "id") (arr (fromMaybe FO.empty (obj (at j [ "changeTree" ]))) "expect")
      n = length want
    (n > 10) `shouldEqual` true
    for_ [ identity, reverse, \xs -> drop 7 xs <> take 7 xs, \xs -> drop 3 xs <> take 3 xs ] \shuffle ->
      case decodeChangesPage (rework shuffle (at j [ "changeTree", "served" ])) of
        Nothing -> fail "the changes page did not decode"
        Just p -> map (\c -> { id: c.id, depth: c.depth, kids: c.kids, orphan: c.orphan, retarget: map (fromMaybe "") c.retarget, look: c.look } :: Want) p.changes.items `shouldEqual` want
