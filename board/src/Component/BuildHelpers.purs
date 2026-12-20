-- | #2019 / #132: is this page the board the bridge serves now? The page knows its own build (Utils.Build, stamped in
-- | by the build); every thread poll says the bridge's (GET /v1/board/thread "build", read from bridge/board/SOURCE at
-- | serve time). When they differ a bar at the top says so and offers Reload; the page NEVER reloads by itself (the user
-- | #132: a self-reload flashed the screen and took the reply he was writing). The same bar offers the reload when the
-- | bridge's key really changed (--rotate-board-key: this page's calls are refused until he reloads). A plain restart
-- | keeps the key (#141): the board just reconnects, with no bar (Component.Reconnect).
-- |
-- | His Reload keeps what is his: the composer text, the reply he was writing, the tab and the chat's scroll position
-- | go into sessionStorage (board.kept) just before it, and come back once after it (`Kept`, `showKept`, `parseKept`).
module Component.BuildHelpers
  ( BuildCheck
  , BuildVerdict(..)
  , Kept
  , barText
  , decideBuild
  , installDevice
  , installRequest
  , knownBuild
  , parseKept
  , showKept
  ) where

import Prelude

import Component.ChatHelpers (Reply)
import Data.Argonaut.Core (Json, fromBoolean, fromNumber, fromObject, fromString, jsonNull, stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (all, elem)
import Data.Either (hush)
import Data.Generic.Rep (class Generic)
import Data.Int as Int
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Number (isFinite)
import Data.Show.Generic (genericShow)
import Data.String.CodeUnits (length, toCharArray)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Utils.Json (Obj, boolOr, field, num, obj, str)

data BuildVerdict
  = Current -- the same build, or one side does not know its build (a bridge or a page from before #2019)
  | ShowBar -- a different build: "A new version is available · Reload"; everything else keeps working
  | AppBehind -- the app's bundled board differs from the bridge's: a reload cannot fetch it, so a bar says why the board
    -- may look odd (only a new app build brings the newer board)

derive instance Eq BuildVerdict
derive instance Generic BuildVerdict _
instance Show BuildVerdict where
  show = genericShow

-- | Only what decides the bar. Nothing here can make the page reload: there is no verdict that does.
type BuildCheck =
  { bundled :: Boolean -- the app's bundled board (step 2 of the native shell): a reload cannot fetch a newer one
  , mine :: String -- this page's build
  , served :: String -- the bridge's, from the last thread poll
  }

-- | 16 lower-case hex characters: a stamp; anything else (an unstamped spec build, an old bridge) is unknown.
knownBuild :: String -> Boolean
knownBuild s = length s == 16 && all (\c -> elem c (toCharArray "0123456789abcdef")) (toCharArray s)

decideBuild :: BuildCheck -> BuildVerdict
decideBuild c =
  if not (knownBuild c.mine) || not (knownBuild c.served) || c.mine == c.served then Current
  else if c.bundled then AppBehind
  else ShowBar

-- | The bar's words: a restarted bridge (this page's key is old) or a new build; Nothing: no bar.
barText :: { keyStale :: Boolean, newBuild :: Boolean, native :: Boolean } -> Maybe String
barText b
  | b.native = Nothing -- the app's board has no key and cannot fetch a newer board (AppBehind has its own bar)
  | b.keyStale = Just "The bridge restarted. Reload to reconnect (your text is kept)"
  | b.newBuild = Just "A new version is available"
  | otherwise = Nothing

-- | What his Reload keeps (sessionStorage board.kept, read once after the reload): the composer text, the reply chip,
-- | the tab (its slug), and the chat's distance from its bottom in pixels (Nothing: it was at the bottom).
type Kept =
  { draft :: String
  , replying :: Maybe Reply
  , tab :: String
  , chatFromBottom :: Maybe Number
  , replyComment :: Boolean -- story #361: he unticked "This answers the question"
  }

showKept :: Kept -> String
showKept k = stringify $ fromObject $ O.fromFoldable
  [ Tuple "v" (fromNumber 1.0)
  , Tuple "draft" (fromString k.draft)
  , Tuple "tab" (fromString k.tab)
  , Tuple "replying" (maybe' replyJson k.replying)
  , Tuple "chatFromBottom" (maybe' fromNumber k.chatFromBottom)
  , Tuple "replyComment" (fromBoolean k.replyComment)
  ]
  where
  maybe' :: forall a. (a -> Json) -> Maybe a -> Json
  maybe' f = case _ of
    Just a -> f a
    Nothing -> jsonNull
  replyJson r = fromObject $ O.fromFoldable
    [ Tuple "kind" (fromString r.kind), Tuple "id" (fromNumber (Int.toNumber r.id)), Tuple "ref" (fromString r.ref), Tuple "snippet" (fromString r.snippet) ]

-- | Tolerant: anything unreadable is Nothing (nothing restored); an odd field is left out, never a failed restore.
parseKept :: String -> Maybe Kept
parseKept s = do
  o <- hush (jsonParser s) >>= obj
  pure
    { draft: fromMaybe "" (str o "draft")
    , tab: fromMaybe "" (str o "tab")
    , replying: field o "replying" >>= obj >>= replyOf
    , chatFromBottom: case num o "chatFromBottom" of
        Just n | isFinite n && n >= 0.0 -> Just n
        _ -> Nothing
    , replyComment: boolOr false o "replyComment"
    }
  where
  replyOf :: Obj -> Maybe Reply
  replyOf r = do
    kind <- str r "kind"
    id <- num r "id" >>= Int.fromNumber
    pure { kind, id, ref: fromMaybe "" (str r "ref"), snippet: fromMaybe "" (str r "snippet") }

-- | The device's name as the board knows it: the Mac app's window, else a touch screen as wide as an iPad's.
installDevice :: { mac :: Boolean, width :: Number } -> String
installDevice d
  | d.mac = "Mac app"
  | d.width >= 700.0 = "iPad"
  | otherwise = "iPhone"

-- | A tap on the "board differs" notice asks Claude to install the latest app: the message to send, or Nothing when one
-- | went in the last five minutes (`last` 0 = never). One ask is enough; a second tap does not repeat it.
installRequest :: { last :: Number, now :: Number, device :: String } -> Maybe String
installRequest r
  | r.last > 0.0 && r.now - r.last < 300000.0 = Nothing
  | otherwise = Just ("Install the latest app on " <> r.device)
