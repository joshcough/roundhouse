-- | The header's one status light (it was three: a Claude dot by the title, a bridge dot at the right, and a Claude dot
-- | over Chat). One dot by the title, from the bridge's health and Claude's state together:
-- |   green  the bridge answers and Claude is listening (no words, the tooltip says so)
-- |   gold   the bridge answers, Claude is busy
-- |   amber  the bridge answers, Claude is not listening or not running
-- |   dim    "Reconnecting…": polls failing for less than a minute after a good one (#141: a restart is only a gap)
-- |   red    the bridge is not answering (3 failed polls in a row, a minute after the last good one), or it answers but refuses this board: a missing or
-- |          old key (browser), a wrong or missing token (browser: the form; app: its Settings), every request refused.
-- |          Each says which, so a wrong key is never "not answering" (iPad, 2026-12-11).
-- |   grey   the first poll has not come back yet ("Updating…" when the rows shown are the ones kept from last time)
module Component.ConnHelpers
  ( Conn
  , ConnIn
  , connState
  , connWordsShown
  , chatWarning
  , chatWarningOf
  , dotOf
  , offline
  , RoadIn
  , roadWord
  , relayLine
  , relayTried
  , roadFix
  , vpnHost
  , hostOf
  , liveRoad
  ) where

import Prelude

import Bridge.Types.Status (aiTextOf)
import Component.BoardHelpers (Problem(..))
import Component.Reconnect (reconnecting)
import Data.Array (all, any, elem, length, null)
import Data.Array as Data.Array
import Data.Int as Int
import Data.Maybe (Maybe(..), fromMaybe, isNothing)
import Data.String (Pattern(..), split, stripPrefix, stripSuffix, toLower, trim)
import Utils.Time (secondsAgo)

-- | problem: what stops the board (BoardHelpers.Problem); keyStale: the last answer said this page's key is old (the
-- | key really changed, e.g. --rotate-board-key: the bar offers Reload; #132: never a reload by itself); native: the app's board (no key, its token in Settings).
type ConnIn = { failures :: Int, lastOk :: Number, now :: Number, aiState :: Maybe String, problem :: Maybe Problem, keyStale :: Boolean, native :: Boolean, down :: Boolean, kept :: Boolean }

-- | cls: the dot's class (ok, ai-busy, ai-deaf, bad, or "" for grey); label: the short words beside it ("" when
-- | green); tip: the tooltip, saying both halves.
type Conn = { cls :: String, label :: String, tip :: String }

connState :: ConnIn -> Conn
connState c
  | not c.down, Just r <- refused c = { cls: "bad", label: r.label, tip: r.tip }
  | reconnecting { failures: c.failures, lastOk: c.lastOk, now: c.now, keyStale: c.keyStale, native: c.native } =
      { cls: "reconnecting", label: "Reconnecting…", tip: "The bridge stopped answering (a restart?): trying again; nothing on this page is lost" }
  | c.failures >= 3 =
      { cls: "bad"
      , label: "Mac not answering" <> (if c.lastOk > 0.0 then " (data from " <> secondsAgo (c.now - c.lastOk) <> ")" else "")
      , tip: "Your Mac is not answering"
      }
  -- to-do #766: the rows on screen are the ones this device kept; the bridge is being asked for what changed since
  | c.lastOk <= 0.0 && c.kept = { cls: "", label: "Updating…", tip: "Showing what this device kept from last time; asking the bridge for what changed" }
  | c.lastOk <= 0.0 = { cls: "", label: "Connecting…", tip: "Connecting to the bridge" }
  | otherwise =
      let
        checked = " · checked " <> secondsAgo (c.now - c.lastOk)
        -- the words: views/words.mjs aiText (thin bridge M5; none known yet: offline's); the dot's colour from the state
        t = aiTextOf (fromMaybe "offline" c.aiState)
      in
        { cls: dotOf c.aiState, label: t.label, tip: t.tip <> checked }

-- | The bridge is not answering at all (connState's red "Mac not answering"): not a refusal, not the first minute's
-- | "Reconnecting…".
offline :: ConnIn -> Boolean
offline c =
  (c.down || isNothing (refused c))
    && not (reconnecting { failures: c.failures, lastOk: c.lastOk, now: c.now, keyStale: c.keyStale, native: c.native })
    && c.failures >= 3

-- | msg #750: the header's connection label beside the dot, in one word or two. road: the road in use ("relay", else
-- | the address; the app says which, BridgeRoad), host: the address's host.
type RoadIn = { offline :: Boolean, road :: String, host :: String }

roadWord :: RoadIn -> String
roadWord r
  | r.road == "demo" = "Demo" -- the app's demo mode (its in-app stub bridge, made-up rows): never mistaken for a Mac
  | r.offline = "Offline"
  | r.road == "relay" = "Relay"
  | vpnHost r.host = "Direct · VPN"
  | otherwise = "Direct"

-- | To-do #2328 ("I wonder why I'm on the relay now"): why the app is on the relay, in his words, for the connection
-- | popover's first line and the chip's tooltip; "" when it is not on the relay or the app did not say why (a browser,
-- | an older app). why / net: the app's `road` event (BoardSettings.road).
relayLine :: { road :: String, why :: String, net :: String } -> String
relayLine r
  | r.road /= "relay" = ""
  | r.why == "chosen" = "Relay: you picked Relay only in Settings"
  | r.why == "noAddress" = "Relay: no address for this Mac yet"
  | r.why == "noAnswer" = "On the relay: the Mac's own address doesn't answer on " <> netWords r.net
  | otherwise = ""

netWords :: String -> String
netWords = case _ of
  "wifi" -> "this Wi-Fi"
  "cellular" -> "mobile data"
  _ -> "this network"

-- | To-do #2328: when the app last tried the Mac's address, for the same popover ("" when it is not trying: not the
-- | relay, Relay only, or no try known). tried: epoch ms (0 never); now: the board's clock.
relayTried :: { road :: String, why :: String, tried :: Number, now :: Number } -> String
relayTried r
  | r.road /= "relay" || r.why /= "noAnswer" = ""
  | r.tried <= 0.0 = ""
  | otherwise = "Last tried Direct " <> secondsAgo (r.now - r.tried) <> ". Trying again by itself."

-- | To-do #4034: the relay cannot be used, in plain words, for the connection popover, with the one button that mends it
-- | (`fix` of the app's `road` event, BridgeChat RoadTrouble; the native pages say the same, SetUpError). Address only is
-- | a choice: said only while nothing answers. Nothing: there is nothing to say (or a browser, or an older app).
roadFix :: { offline :: Boolean, fix :: String } -> Maybe { title :: String, text :: String, button :: String, key :: String }
roadFix r = case r.fix of
  "locked" -> Just { title: "Away from home: not ready", text: "This device could not open its saved connection to your Mac, which it needs away from home. That can happen when the app starts while the device is locked. Try again. If this stays, restart this device. Your settings are not changed.", button: "Try again", key: r.fix }
  "unpaired" -> Just { title: "Away from home: not connected", text: "Away from home the app can't reach your Mac: this device is no longer paired with it. When you are at your Mac, open Roundhouse on it, press \"Pair a device\", then scan the code it shows.", button: "Scan the code", key: r.fix }
  "addressOnly" | r.offline -> Just { title: "Offline: Address only is chosen", text: "Away from home the app can't reach your Mac by its address. Press \"Use Automatic\": it then works at home and away. At home now? Then check that your Mac is on and awake.", button: "Use Automatic", key: r.fix }
  _ -> Nothing

-- | The road and host for the label: the app's (its `road` event) when it sent one, else from the live profile (a
-- | browser's: a relay profile is the relay, an address profile its address, "this" the page's own host).
liveRoad :: Maybe { road :: String, host :: String } -> Maybe { kind :: String, url :: String } -> String -> { road :: String, host :: String }
liveRoad app prof pageHost = case app, prof of
  Just r, _ -> r
  _, Just p | p.kind == "relay" -> { road: "relay", host: "" }
  _, Just p | p.kind == "direct" -> { road: "direct", host: hostOf p.url }
  _, _ -> { road: "direct", host: pageHost }

-- | An address's host: "http://100.101.1.2:8788/x" is "100.101.1.2", "[fd7a::1]:8788" keeps its brackets.
hostOf :: String -> String
hostOf u =
  let
    t = trim u
    rest = case split (Pattern "://") t of
      [ _, r ] -> r
      _ -> t
    hostPort = fromMaybe "" (head' (split (Pattern "/") rest))
  in
    case stripPrefix (Pattern "[") hostPort of
      Just v6 -> "[" <> fromMaybe v6 (head' (split (Pattern "]") v6)) <> "]"
      Nothing -> fromMaybe hostPort (head' (split (Pattern ":") hostPort))
  where
  head' :: Array String -> Maybe String
  head' = Data.Array.head

-- | A Tailscale or other VPN address: a *.ts.net name, an IPv4 address in 100.64.0.0/10 (the CGNAT range Tailscale
-- | hands out) or Tailscale's IPv6 prefix fd7a:115c:a1e0::/48.
vpnHost :: String -> Boolean
vpnHost raw =
  let
    h0 = toLower (trim raw)
    h1 = fromMaybe h0 (stripPrefix (Pattern "[") h0 >>= stripSuffix (Pattern "]"))
    h = fromMaybe h1 (stripSuffix (Pattern ".") h1)
    parts = split (Pattern ".") h
    octets = map Int.fromString parts
  in
    isJust' (stripSuffix (Pattern ".ts.net") h)
      || isJust' (stripPrefix (Pattern "fd7a:115c:a1e0:") h)
      || (length parts == 4 && all isJust' octets && case octets of
            [ Just 100, Just b, _, _ ] -> b >= 64 && b <= 127
            _ -> false)
  where
  isJust' :: forall a. Maybe a -> Boolean
  isJust' = not <<< isNothing

-- | The dot's colour for an AI state: green listening, amber busy, red for the rest (a state it does not know included).
dotOf :: Maybe String -> String
dotOf = case _ of
  Just "live" -> "ok"
  Just "busy" -> "ai-busy"
  _ -> "ai-deaf"

-- | The AI state's warning words from the status (the served contract checks them; to-do #309 moved the line over the
-- | chat into the header's notices, as the bridge's ai-offline / ai-deaf).
chatWarningOf :: forall r. Maybe { aiState :: String | r } -> Maybe String
chatWarningOf s = chatWarning (_.aiState <$> s)

-- | The bridge answered but refused this board: the words for what is wrong and how to fix it.
refused :: ConnIn -> Maybe { label :: String, tip :: String }
refused c = case c.problem of
  Just NoKey -> Just { label: "No key: open the board from the Mac's link", tip: "This page came without its key: the bridge gives it only to a browser on its own Mac" }
  Just NeedToken -> Just { label: "Wrong or missing token: enter it below", tip: "The bridge answers but refused this page's token" }
  Just AppToken -> Just { label: "Wrong token: check Settings", tip: "The bridge answers but refused the app's token: set it in the app's Settings" }
  Just Refusing
    | c.native -> Just { label: "Bridge refuses the app", tip: "The bridge answers but refused every request from the app's board" }
    | otherwise -> Just { label: "Bridge refuses this browser", tip: "The bridge answers but refused every request from this page" }
  Nothing
    | c.keyStale && not c.native -> Just { label: "Bridge restarted: tap Reload above", tip: "The bridge answers but this page's key is old (its key was changed): Reload keeps your text and place" }
    | otherwise -> Nothing

-- | The Chat lane's line over the conversation: only a warning, never a dot (the header has the one light). Nothing
-- | when Claude is listening or the state is not known yet.
chatWarning :: Maybe String -> Maybe String
chatWarning = case _ of
  Nothing -> Nothing
  Just st -> (aiTextOf st).warning -- views/words.mjs aiText

-- | #2005: the words beside the dot, unless a notice in the header already says the same about Claude ("Claude not
-- | running" was in the header twice: these words and the bridge's ai-offline notice). `notices`: the notices' ids.
-- | To-do #2291: nor "Connecting…" / "Updating…" (the grey first-round words, cls "") beside a notice that came
-- | first: the header grew twice on open (the words and the notice on two rows, then the words went).
connWordsShown :: Conn -> Array String -> Boolean
connWordsShown c notices = c.label /= "" && not (c.cls == "ai-deaf" && any (\n -> elem n aiNotices) notices) && not (c.cls == "" && not (null notices))
  where
  aiNotices = [ "ai-offline", "ai-deaf", "ai-unknown", "not-listening" ]
