-- | A link to one row: the board address ends in `#row-agent-<id>`, `#row-ask-<id>`, `#row-todo-<id>` or
-- | `#row-change-<id>` (the row's element id, Component.View.domId; a notification click opens one, bridge/notify.mjs).
-- | This module only reads the address and finds the row; Board.purs switches to its lane and tab, scrolls and flashes.
module Component.RowLink
  ( Known
  , Kind(..)
  , parseRowHash
  , kindOf
  , resolve
  ) where

import Prelude

import Component.View (domId)
import Data.Array (find)
import Data.Int as Int
import Data.Generic.Rep (class Generic)
import Data.Maybe (Maybe(..))
import Data.Show.Generic (genericShow)
import Data.String (Pattern(..), stripPrefix)

-- | What the board holds now: the ids of its agent rows, open question and permission cards, to-dos and merge requests.
type Known = { agents :: Array String, asks :: Array String, todos :: Array Int, changes :: Array String }

data Kind = KAgent | KAsk | KTodo | KChange

derive instance Eq Kind
derive instance Generic Kind _
instance Show Kind where
  show = genericShow

kinds :: Array { prefix :: String, kind :: Kind }
kinds =
  [ { prefix: "row-agent-", kind: KAgent }
  , { prefix: "row-ask-", kind: KAsk }
  , { prefix: "row-todo-", kind: KTodo }
  , { prefix: "row-change-", kind: KChange }
  ]

-- | The row an address names ("#row-agent-w_1" or "row-agent-w_1": the element id), or Nothing for any other address
-- | (a lane route like "/todos", an empty one, a kind that has no rows).
parseRowHash :: String -> Maybe String
parseRowHash raw =
  let
    h = case stripPrefix (Pattern "#") raw of
      Just r -> r
      Nothing -> raw
  in
    kindOf h *> Just h

kindOf :: String -> Maybe Kind
kindOf h = _.kind <$> find (\k -> startsWith k.prefix h) kinds
  where
  startsWith p s = case stripPrefix (Pattern p) s of
    Just rest -> rest /= ""
    Nothing -> false

-- | The row's key as Board.jump takes it ("agent:w!1", "ask:c7", "todo:58", "change:gitlab:x!69"), when the board holds
-- | a row with that element id. Nothing: not on the board (yet, or any more).
resolve :: Known -> String -> Maybe String
resolve k h = find (\key -> domId key == h) keys
  where
  keys = map ("agent:" <> _) k.agents <> map ("ask:" <> _) k.asks <> map (\n -> "todo:" <> Int.toStringAs Int.decimal n) k.todos <> map ("change:" <> _) k.changes
