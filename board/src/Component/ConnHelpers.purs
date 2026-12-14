-- | The header's one status light (it was three: a Claude dot by the title, a bridge dot at the right, and a Claude dot
-- | over Chat). One dot by the title, from the bridge's health and Claude's state together:
-- |   green  the bridge answers and Claude is listening (no words, the tooltip says so)
-- |   gold   the bridge answers, Claude is busy
-- |   amber  the bridge answers, Claude is not listening or not running
-- |   dim    "Reconnecting…": polls failing for less than a minute after a good one (#141: a restart is only a gap)
-- |   red    the bridge is not answering (3 failed polls in a row, a minute after the last good one), or it answers but refuses this board: a missing or
-- |          old key (browser), a wrong or missing token (browser: the form; app: its Settings), every request refused.
-- |          Each says which, so a wrong key is never "not answering" (iPad, 2026-12-11).
-- |   grey   the first poll has not come back yet
module Component.ConnHelpers
  ( Conn
  , ConnIn
  , connState
  , chatWarning
  , chatWarningOf
  , dotOf
  ) where

import Prelude

import Bridge.Types.Status (AiText)
import Component.BoardHelpers (Problem(..))
import Component.Reconnect (reconnecting)
import Data.Maybe (Maybe(..))
import Utils.Time (secondsAgo)

-- | problem: what stops the board (BoardHelpers.Problem); keyStale: the last answer said this page's key is old (the
-- | key really changed, e.g. --rotate-board-key: the bar offers Reload; #132: never a reload by itself); native: the app's board (no key, its token in Settings).
type ConnIn = { failures :: Int, lastOk :: Number, now :: Number, aiState :: Maybe String, aiText :: Maybe AiText, problem :: Maybe Problem, keyStale :: Boolean, native :: Boolean, down :: Boolean }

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
      , label: "Bridge not answering" <> (if c.lastOk > 0.0 then " (data from " <> secondsAgo (c.now - c.lastOk) <> ")" else "")
      , tip: "The bridge on the Mac is not answering"
      }
  | c.lastOk <= 0.0 = { cls: "", label: "Connecting…", tip: "Connecting to the bridge" }
  | otherwise =
      let
        checked = " · checked " <> secondsAgo (c.now - c.lastOk)
      in
        case c.aiState, c.aiText of
          -- the bridge's words (bridge/served.mjs aiText; to-do #179); the dot's colour from the state
          st, Just t -> { cls: dotOf st, label: t.label, tip: t.tip <> checked }
          Just "live", _ -> { cls: "ok", label: "", tip: "Connected · Claude is listening" <> checked }
          Just "busy", _ -> { cls: "ai-busy", label: "Claude busy", tip: "Connected · Claude is busy and will see messages shortly" <> checked }
          Just "deaf", _ -> { cls: "ai-deaf", label: "Claude not listening", tip: "Connected · Claude is not listening right now; it gets messages at its next turn" <> checked }
          Just "offline", _ -> { cls: "ai-deaf", label: "Claude not running", tip: "Connected · Claude is not running on the Mac; messages wait for it" <> checked }
          Nothing, _ -> { cls: "ai-deaf", label: "Claude not running", tip: "Connected · Claude is not running on the Mac; messages wait for it" <> checked }
          _, _ -> { cls: "ai-deaf", label: "Claude: state unknown", tip: "Connected · Claude is not running on the Mac; messages wait for it" <> checked }

-- | The dot's colour for an AI state: green listening, amber busy, red for the rest (a state it does not know included).
dotOf :: Maybe String -> String
dotOf = case _ of
  Just "live" -> "ok"
  Just "busy" -> "ai-busy"
  _ -> "ai-deaf"

-- | The AI state's warning words from the status: the bridge's when it sent them, else chatWarning (the served contract
-- | checks them; to-do #309 moved the line over the chat into the header's notices, as the bridge's ai-offline / ai-deaf).
chatWarningOf :: forall r. Maybe { aiState :: String, aiText :: Maybe AiText | r } -> Maybe String
chatWarningOf = case _ of
  Just { aiText: Just t } -> t.warning
  s -> chatWarning (_.aiState <$> s)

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
  Just "live" -> Nothing
  Just "busy" -> Just "Claude is busy and will see it shortly"
  Just "deaf" -> Just "Claude is not listening right now; it gets your message at its next turn"
  Just "offline" -> Just "Claude is not running on the Mac; your message waits for it"
  Just _ -> Just "Claude's state is unknown"
