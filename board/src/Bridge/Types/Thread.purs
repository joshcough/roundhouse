-- | GET /v1/board/thread (bridge/board.mjs boardThread): his messages and the AI's notes for the board's app, by time.
-- | `{unchanged: true, rev}` when the window is the same as the `since` rev. Both carry `build` (#2019): the board build
-- | the bridge serves now ("" from a bridge without one).
module Bridge.Types.Thread where

import Prelude

import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)

import Bridge.Types.Image (Image, images)
import Data.Argonaut.Core (Json)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.Int as Int
import Data.String (Pattern(..), split)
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

-- | Story #625: the app and the device a message of his names (bridge/board.mjs fromView): "" for what it does not say.
-- | own: sent from this conversation's own app. An older bridge or an older message with no name: Nothing.
type From = { app :: String, version :: String, device :: String, own :: Boolean }

fromOf :: Obj -> Maybe From
fromOf o = do
  f <- field o "from" >>= obj
  pure { app: strOr "" f "app", version: strOr "" f "version", device: strOr "" f "device", own: boolOr false f "own" }

data ThreadRow
  = Msg { id :: Int, t :: Number, text :: String, device :: Maybe String, receivedAt :: Maybe Number, deliveredAt :: Maybe Number, readAt :: Maybe Number, reaction :: Maybe String, replyTo :: Maybe Quote, origin :: Maybe String, from :: Maybe From, starred :: Boolean, noReply :: Boolean }
  | Note { id :: Int, t :: Number, from :: String, text :: String, routine :: Boolean, reaction :: Maybe String, images :: Array Image, replyTo :: Maybe Quote, starred :: Boolean }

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
    Just "msg" -> pure $ Msg { id, t, text: maybe (strOr "" o "text") askTextOf (str o "ask"), device: str o "device", receivedAt: num o "receivedAt", deliveredAt: num o "deliveredAt", readAt: num o "readAt", reaction: str o "reaction", replyTo: quoteOf o, origin: str o "origin", from: fromOf o, starred: boolOr false o "starred", noReply: boolOr false o "noReply" }
    Just "note" -> pure $ Note { id, t, from: strOr "terminal" o "from", text: strOr "" o "text", routine: boolOr false o "routine", reaction: str o "reaction", images: images o "images", replyTo: quoteOf o, starred: boolOr false o "starred" }
    _ -> Nothing

decodeThread :: Json -> Maybe Thread
decodeThread j = do
  o <- obj j
  pure { rev: strOr "" o "rev", unchanged: boolOr false o "unchanged", rows: many decodeRow (arr o "rows"), more: boolOr false o "more", build: strOr "" o "build" }

rowT :: ThreadRow -> Number
rowT = case _ of
  Msg m -> m.t
  Note n -> n.t

-- | Thin bridge M9: the thread's order is views/thread.mjs threadOrder (time, then kind, then id), the one the bridge
-- | cuts its window and pages by.
foreign import threadOrderImpl :: { t :: Number, kind :: String, id :: Int } -> { t :: Number, kind :: String, id :: Int } -> Number

-- | Thin bridge M9: an Ask row's words (his ❓ on a Work row, served with `ask`: "job" or "agent") are made here, by
-- | views/thread.mjs askText; an older bridge's row has no `ask` and its served text is used as it is.
foreign import askTextOf :: String -> String

rowOrder :: ThreadRow -> ThreadRow -> Ordering
rowOrder a b = compare (threadOrderImpl (orderKey a) (orderKey b)) 0.0
  where
  orderKey = case _ of
    Msg m -> { t: m.t, kind: "msg", id: m.id }
    Note n -> { t: n.t, kind: "note", id: n.id }

rowKey :: ThreadRow -> String
rowKey = case _ of
  Msg m -> "m" <> show m.id
  Note n -> "n" <> show n.id

-- | Story #212: a row's star key, as the bridge names it ("msg:<id>" his, "note:<id>" Claude's) and as the board's DOM ids
-- | use it (View.domId).
starKey :: ThreadRow -> String
starKey = case _ of
  Msg m -> "msg:" <> show m.id
  Note n -> "note:" <> show n.id

rowStarred :: ThreadRow -> Boolean
rowStarred = case _ of
  Msg m -> m.starred
  Note n -> n.starred

-- | GET /v1/board/stars (bridge/stars.mjs starsView): one starred message, newest message first. kind "msg" (his) or
-- | "note" (Claude's); t its time; text its first words; gone: the bridge no longer holds it (the words were kept).
type Star = { kind :: String, id :: Int, t :: Number, from :: String, text :: String, gone :: Boolean }

decodeStars :: Json -> Maybe (Array Star)
decodeStars j = do
  o <- obj j
  pure (many decodeStar (arr o "stars")).items
  where
  decodeStar x = do
    o <- obj x
    kind <- str o "kind"
    id <- int o "id"
    pure { kind, id, t: fromMaybe 0.0 (num o "t"), from: strOr "" o "from", text: strOr "" o "text", gone: boolOr false o "gone" }

-- | A star key's parts ("note:12" → note, 12); Nothing for anything else.
starParts :: String -> Maybe { kind :: String, id :: Int }
starParts key = case split (Pattern ":") key of
  [ k, n ] | k == "msg" || k == "note" -> (\id -> { kind: k, id }) <$> Int.fromString n
  _ -> Nothing
