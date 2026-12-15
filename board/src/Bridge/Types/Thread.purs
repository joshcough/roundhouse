-- | GET /v1/board/thread (bridge/board.mjs boardThread): his messages and the AI's notes for the board's app, by time.
-- | `{unchanged: true, rev}` when the window is the same as the `since` rev. Both carry `build` (#2019): the board build
-- | the bridge serves now ("" from a bridge without one).
module Bridge.Types.Thread where

import Prelude

import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)

import Bridge.Types.Image (Image, images)
import Data.Argonaut.Core (Json)
import Data.Maybe (Maybe(..))
import Utils.Json (Many, Obj, arr, boolOr, field, int, intOr, many, num, obj, str, strOr)

-- | A row's quote (#1448; the board's reply #2013): what it answers or asks about, as the bridge stored it (replyRef):
-- | kind "msg" (his message), "note" (Claude's), "todo" (a To-do row, id its number, snippet its title from the store) or
-- | "agent" (a Work row; `work` its kind: agent, job or service) or "change" (an MR; `ref` its !n). The bridge fills
-- | the snippet.
-- | who: the words the strip names, as the bridge stored them (bridge/served.mjs replyWho; to-do #179); "" from an older bridge.
type Quote = { kind :: String, id :: Int, snippet :: String, work :: String, ref :: String, who :: String }

quoteOf :: Obj -> Maybe Quote
quoteOf o = do
  q <- field o "replyTo" >>= obj
  pure { kind: strOr "note" q "kind", id: intOr 0 q "id", snippet: strOr "" q "snippet", work: strOr "" q "work", ref: strOr "" q "ref", who: strOr "" q "who" }

data ThreadRow
  = Msg { id :: Int, t :: Number, text :: String, device :: Maybe String, receivedAt :: Maybe Number, deliveredAt :: Maybe Number, readAt :: Maybe Number, reaction :: Maybe String, replyTo :: Maybe Quote, origin :: Maybe String }
  | Note { id :: Int, t :: Number, from :: String, text :: String, routine :: Boolean, reaction :: Maybe String, images :: Array Image, replyTo :: Maybe Quote }

derive instance Eq ThreadRow
derive instance Generic ThreadRow _
instance Show ThreadRow where
  show = genericShow

type Thread = { rev :: String, unchanged :: Boolean, rows :: Many ThreadRow, more :: Boolean, build :: String }

decodeRow :: Json -> Maybe ThreadRow
decodeRow j = do
  o <- obj j
  id <- int o "id"
  t <- num o "t"
  case str o "kind" of
    Just "msg" -> pure $ Msg { id, t, text: strOr "" o "text", device: str o "device", receivedAt: num o "receivedAt", deliveredAt: num o "deliveredAt", readAt: num o "readAt", reaction: str o "reaction", replyTo: quoteOf o, origin: str o "origin" }
    Just "note" -> pure $ Note { id, t, from: strOr "terminal" o "from", text: strOr "" o "text", routine: boolOr false o "routine", reaction: str o "reaction", images: images o "images", replyTo: quoteOf o }
    _ -> Nothing

decodeThread :: Json -> Maybe Thread
decodeThread j = do
  o <- obj j
  pure { rev: strOr "" o "rev", unchanged: boolOr false o "unchanged", rows: many decodeRow (arr o "rows"), more: boolOr false o "more", build: strOr "" o "build" }

rowT :: ThreadRow -> Number
rowT = case _ of
  Msg m -> m.t
  Note n -> n.t

rowKey :: ThreadRow -> String
rowKey = case _ of
  Msg m -> "m" <> show m.id
  Note n -> "n" <> show n.id
