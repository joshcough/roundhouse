-- | GET /v1/stories `work` (story #399): what Claude will do next, and after that, in words (views/work-order.mjs).
module Bridge.Types.WorkOrder
  ( WorkRow
  , WorkOrder
  , workOrderOf
  ) where

import Data.Argonaut.Core (Json)

-- | One row. kind: agent | todo | story; n: its place ("1", "2", …; "" in Later); ref: a story to open ("": none);
-- | todo: a to-do id (0: none); tag: "Worker" | "To-do #12" | "Story repo#3"; prio, state, about: words ("": none);
-- | level: a to-do's priority, "high" | "normal" | "low" ("" on other rows; to-do #2496: a drag across priorities).
type WorkRow = { key :: String, kind :: String, n :: String, title :: String, tag :: String, ref :: String, todo :: Int, prio :: String, level :: String, state :: String, about :: String, waits :: Array String } -- waits: one line each, what it waits on and until when

-- | has: the bridge served a work order (an older one does not).
type WorkOrder = { has :: Boolean, running :: Array WorkRow, next :: Array WorkRow, later :: Array WorkRow }

foreign import workOrderOf :: Json -> Number -> WorkOrder
