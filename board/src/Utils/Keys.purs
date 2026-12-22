-- | The board's keys as a pure function. No single letter acts while a text box has the focus (only Esc does).
module Utils.Keys
  ( KeyAction(..)
  , keyToAction
  , keyList
  ) where

import Prelude

import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)

import Component.BoardHelpers (Pane(..))
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))

data KeyAction
  = ShowPane Pane
  | KeyChat
  | GraphKey
  | Compose
  | Down
  | Up
  | OpenRow
  | TickKey
  | ReplyKey
  | Escape
  | Filter
  | Search
  | CycleKind
  | Refresh
  | Help

derive instance Eq KeyAction
derive instance Generic KeyAction _
instance Show KeyAction where
  show = genericShow

keyToAction :: { key :: String, inText :: Boolean, mod :: Boolean } -> Maybe KeyAction
keyToAction k
  | k.mod = Nothing
  | k.key == "Escape" = Just Escape
  | k.inText = Nothing
  | otherwise = case k.key of
      "1" -> Just (ShowPane Agents)
      "2" -> Just (ShowPane Todos)
      "3" -> Just (ShowPane Changes)
      "g" -> Just GraphKey
      "c" -> Just KeyChat
      "m" -> Just Compose
      "j" -> Just Down
      "ArrowDown" -> Just Down
      "k" -> Just Up
      "ArrowUp" -> Just Up
      "Enter" -> Just OpenRow
      "x" -> Just TickKey
      "q" -> Just ReplyKey
      "/" -> Just Search -- story #326: search everything
      "F" -> Just Filter -- Shift+f: filter this panel (/ was its key before search)
      "f" -> Just CycleKind
      "r" -> Just Refresh
      "?" -> Just Help
      _ -> Nothing

-- | The ? sheet's lines. `many`: this bridge's word for its changes lane ("PRs" or "MRs", to-do #2198: the sheet says
-- | what the lane bar says).
keyList :: String -> Array (Tuple String String)
keyList many =
  [ Tuple "1 2 3" ("show Work, To do, " <> many <> " (a lane with no room takes the last place)")
  , Tuple "g" ("graph or list: the lane under the cursor (To do: what waits on what; " <> many <> ": the stacks), else To do")
  , Tuple "c" "show or hide Chat"
  , Tuple "×" "hide that lane (its chip in the lane bar brings it back)"
  , Tuple "List  Graph" ("on the To do and " <> many <> " titles: draw that lane as a list or as a graph (Wide: the graph over the board)")
  , Tuple "⋯" "on a lane's title: move it left or right, or back to its default width"
  , Tuple "← →" "on a focused line between lanes: move it 24 px (drag it with a finger or the mouse; double-click: default)"
  , Tuple "m" "write a message (shows Chat)"
  , Tuple "j k ↓ ↑" "move the row cursor"
  , Tuple "Enter" "open an agent row or a to-do (its detail, where it came from)"
  , Tuple "x" "mark the to-do under the cursor done or not done"
  , Tuple "q" "reply: to the to-do under the cursor, else to Claude's last note (Reply under a bubble does any message)"
  , Tuple "⋯" "under a note (hover, or a long press on a touch screen): react ❤️ 👍 👎 ‼️ ❓; the same one again takes it off"
  , Tuple "Esc" "close; leave the message box"
  , Tuple "/" ("search chat, to-dos, agents and " <> many <> " (the magnifier in the header too)")
  , Tuple "F" "filter this panel (Shift+f)"
  , Tuple "f" "next To do tab"
  , Tuple "r" "refresh now"
  , Tuple "?" "this list (Reset layout is at its foot)"
  , Tuple "drag" "a panel's title onto another panel's edge moves it; a line between panels resizes (⋯ → Move to by keyboard)"
  ]
