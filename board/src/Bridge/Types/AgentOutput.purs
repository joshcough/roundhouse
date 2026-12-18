-- | GET /v1/agents/<id>/output (story #306, bridge/agent-output.mjs): an agent's last few messages and the tools it
-- | used, read by the bridge only when he taps Show output. Each item is the agent's own words (its first 200
-- | characters) or a tool's name with a short summary (a file path, a masked command); never a tool's result. The
-- | bridge masks secrets; the board shows every string as text, never markup.
module Bridge.Types.AgentOutput
  ( OutputItem
  , AgentOutput
  , OutputView(..)
  , decodeAgentOutput
  , isLoading
  , outputFail
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe, take)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (arr, num, obj, str)

type OutputItem =
  { kind :: String -- "text": the agent said it; "tool": a tool it called
  , tool :: String -- the tool's name ("" for text)
  , text :: String -- its words, or the tool's summary ("" when it has none)
  , at :: Number -- when (ms; 0 unknown)
  }

type AgentOutput = { items :: Array OutputItem, readAt :: Number }

-- | What a row's Output section shows: nothing asked yet is no entry at all (the map has no key).
data OutputView
  = OutputLoading (Maybe AgentOutput) -- asked; the last answer stays while a Refresh is on its way
  | OutputShown AgentOutput
  | OutputFailed String (Maybe AgentOutput) -- the plain line, and the last answer if there was one (a failed Refresh keeps it on screen)

derive instance eqOutputView :: Eq OutputView

decodeAgentOutput :: Json -> Maybe AgentOutput
decodeAgentOutput j = do
  o <- obj j
  pure { items: take 20 (mapMaybe item (arr o "items")), readAt: fromMaybe 0.0 (num o "readAt") }
  where
  item x = do
    o <- obj x
    kind <- case str o "kind" of
      Just k | k == "text" || k == "tool" -> Just k
      _ -> Nothing
    pure { kind, tool: fromMaybe "" (str o "tool"), text: fromMaybe "" (str o "text"), at: fromMaybe 0.0 (num o "at") }

-- | The one plain line when the bridge could not read it (no transcript, an unreadable one, the bridge out of reach).
outputFail :: String
outputFail = "Can't read this agent's output."

isLoading :: Maybe OutputView -> Boolean
isLoading = case _ of
  Just (OutputLoading _) -> true
  _ -> false
