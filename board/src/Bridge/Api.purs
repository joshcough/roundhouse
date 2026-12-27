-- | The bridge's routes as the board calls them (the shape of his `publicGet url decode`). Paths are relative to the
-- | page (/board/ -> ../v1/...). Every request carries the board key (rule 4 of the plan), and the bridge's token when
-- | it wants one (review R1). An answer is the parsed JSON or an ApiError the shell turns into words.
module Bridge.Api
  ( Env
  , ApiError(..)
  , errorText
  , isNotApproved
  , browserOnline
  , answerOf
  , forgetToken
  , bounded
  , pageAnswers
  , getRaw
  , postRaw
  , postBytes
  , getBlobUrl
  , revokeBlobUrl
  ) where

import Prelude

import Data.Argonaut.Core (Json, stringify)
import Data.ArrayBuffer.Types (ArrayBuffer)
import Data.Either (Either(..))
import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains)
import Effect (Effect)
import Control.Alt ((<|>))
import Data.Time.Duration (Milliseconds(..))
import Effect.Aff (Aff, attempt, delay, parallel, sequential)
import Effect.Aff.Compat (EffectFnAff, fromEffectFnAff)
import Effect.Class (liftEffect)
import Effect.Ref (Ref)
import Effect.Ref as Ref
import Fetch (Method(..), fetch)
import Utils.Json (field, obj, parse, str)
import Utils.Prefs as Prefs
import Utils.PicCache as PicCache

type Env = { key :: String, token :: Ref String }

-- | To-do #2270: does the browser think it is on a network (an upload that failed offline says "no connection").
foreign import browserOnline :: Effect Boolean

foreign import xhrPostImpl :: { url :: String, headers :: Array (Array String), body :: ArrayBuffer, idleMs :: Number, answerMs :: Number } -> (Number -> Effect Unit) -> EffectFnAff { status :: Int, text :: String }

data ApiError
  = Unreachable
  | StaleKey
  | WantsToken
  | Missing
  | Refused String
  | Failed Int String
  -- | A 409 the bridge names already-open (a Mac confirmation is open: answer it first; served.mjs ERROR_CODES_NAMED).
  -- | The board tells it from other 409s by the code, never by searching the message (to-do #195).
  | AlreadyOpen String
  | BadAnswer

derive instance Eq ApiError
derive instance Generic ApiError _
instance Show ApiError where
  show = genericShow

errorText :: ApiError -> String
errorText = case _ of
  Unreachable -> "the bridge is not answering"
  StaleKey -> "this board's key is old: reload the page"
  WantsToken -> "this bridge wants its token"
  Missing -> "this bridge does not have that"
  Refused m -> m
  Failed _ m -> m
  AlreadyOpen m -> m
  BadAnswer -> "the bridge's answer was not understood"

-- | To-do #3653: the bridge's words for a tap from a device that is not approved (bridge/actor.mjs notApprovedText): they
-- | get the "Ask for approval" button wherever they are shown.
isNotApproved :: String -> Boolean
isNotApproved = contains (Pattern "is not approved on your Mac")

-- | A 401 on a keyed request (review R1): the token this browser kept is wrong (or the bridge's changed), so it is
-- | dropped, from memory and from storage, before the form asks again; a wrong token is never sent twice.
forgetToken :: Ref String -> Effect Unit
forgetToken ref = do
  Ref.write "" ref
  Prefs.remove "token"

answer :: { status :: Int, text :: Aff String } -> Aff (Either ApiError Json)
answer r = answerOf r.status <$> r.text

-- | A status and its body as the board words them (pure: the fetch path above and Bridge.Native's relay share it).
answerOf :: Int -> String -> Either ApiError Json
answerOf status body =
  let
    j = parse body
    msg = fromMaybe ("HTTP " <> show status) (j >>= obj >>= \o -> field o "error" >>= obj >>= \e -> str e "message")
    code = j >>= obj >>= \o -> field o "error" >>= obj >>= \e -> str e "code"
  in
    case status of
      200 -> maybe' j
      401 -> Left WantsToken
      403 | code == Just "board-key" -> Left StaleKey
      403 -> Left (Refused msg)
      404 -> Left Missing
      409 | code == Just "already-open" -> Left (AlreadyOpen msg)
      s -> Left (Failed s msg)
  where
  maybe' = case _ of
    Just v -> Right v
    Nothing -> Left BadAnswer

-- | A request that hangs (the Mac slept, the network moved, a bridge restart cut it half way) ends as Unreachable after
-- | this long: the board's poll loop waits for each round, so one fetch that never answered froze every lane on old data.
requestTimeout :: Number
requestTimeout = 20000.0

-- | An upload ends as Unreachable once nothing moved for this long (to-do #2270: no byte sent while it sends); a slow
-- | link that keeps moving is never cut off.
uploadIdle :: Number
uploadIdle = 30000.0

-- | Once every byte is sent, the bridge's answer (it writes the file) comes within this long.
uploadAnswer :: Number
uploadAnswer = 60000.0

-- | To-do #2270: a picture is fetched for up to 2 minutes (a 1.8 MB one takes about 40 s on slow 3G).
imageTimeout :: Number
imageTimeout = 120000.0

bounded :: forall a. Number -> Aff (Either ApiError a) -> Aff (Either ApiError a)
bounded ms a = sequential (parallel a <|> parallel (delay (Milliseconds ms) $> Left Unreachable))

-- | Does the bridge serve the board page right now (200 within 5 s)? Asked just before a self-reload.
pageAnswers :: Aff Boolean
pageAnswers = sequential (parallel probe <|> parallel (delay (Milliseconds 5000.0) $> false))
  where
  probe = attempt (fetch "./" { method: GET }) <#> case _ of
    Right res -> res.status == 200
    Left _ -> false

getRaw :: Env -> String -> Aff (Either ApiError Json)
getRaw env path = bounded requestTimeout do
  token <- liftEffect (Ref.read env.token)
  r <- attempt
    if token == "" then fetch path { method: GET, headers: { "x-board-key": env.key } }
    else fetch path { method: GET, headers: { "x-board-key": env.key, "authorization": "Bearer " <> token } }
  case r of
    Left _ -> pure (Left Unreachable)
    Right res -> answer { status: res.status, text: res.text }

postRaw :: Env -> String -> Json -> Aff (Either ApiError Json)
postRaw env path body = bounded requestTimeout do
  token <- liftEffect (Ref.read env.token)
  r <- attempt
    if token == "" then fetch path { method: POST, body: stringify body, headers: { "x-board-key": env.key, "content-type": "application/json" } }
    else fetch path { method: POST, body: stringify body, headers: { "x-board-key": env.key, "content-type": "application/json", "authorization": "Bearer " <> token } }
  case r of
    Left _ -> pure (Left Unreachable)
    Right res -> answer { status: res.status, text: res.text }

-- | Raw bytes with their content type (POST /v1/shot: his picture, docs/plans/2026-12-11-board-send-pictures.md). To-do
-- | #2270: how much is sent goes to `progress` (0 to 1) as it goes (Api.js, an XMLHttpRequest: fetch cannot tell).
postBytes :: Env -> (Number -> Effect Unit) -> String -> String -> ArrayBuffer -> Aff (Either ApiError Json)
postBytes env progress path mime body = do
  token <- liftEffect (Ref.read env.token)
  let
    headers = [ [ "x-board-key", env.key ], [ "content-type", mime ] ] <> (if token == "" then [] else [ [ "authorization", "Bearer " <> token ] ])
  r <- fromEffectFnAff (xhrPostImpl { url: path, headers, body, idleMs: uploadIdle, answerMs: uploadAnswer } progress)
  pure (if r.status == 0 then Left Unreachable else answerOf r.status r.text)

-- | A picture (GET /v1/images/<id>): an <img src> could not send the key, so the bytes come through fetch with it and the
-- | page draws them from an object URL (the CSP allows blob: for img-src only).
-- | Let a picture's bytes go (the board drops a picture that left the screen): only ever a blob: URL this page made.
revokeBlobUrl :: String -> Effect Unit
revokeBlobUrl = PicCache.revoke

getBlobUrl :: Env -> String -> Aff (Either ApiError String)
getBlobUrl env path = bounded imageTimeout do
  token <- liftEffect (Ref.read env.token)
  r <- attempt
    if token == "" then fetch path { method: GET, headers: { "x-board-key": env.key } }
    else fetch path { method: GET, headers: { "x-board-key": env.key, "authorization": "Bearer " <> token } }
  case r of
    Left _ -> pure (Left Unreachable)
    Right res
      | res.status == 200 -> do
          b <- attempt res.blob
          case b of
            Right blob -> Right <$> liftEffect (PicCache.blobUrl blob)
            Left _ -> pure (Left BadAnswer)
      | otherwise -> answer { status: res.status, text: res.text } <#> case _ of
          Left e -> Left e
          Right _ -> Left BadAnswer
