-- | To-do #2726: what of the chat's unread messages was really on screen, and the place the log is held at so it never
-- | scrolls past them (Utils/Unread.js).
module Utils.Unread
  ( aimed
  , bindUnread
  , clearFloor
  , floorRead
  , inMiddleOf
  , justPut
  , placeOf
  , setFloor
  , skipping
  , stillThere
  , steady
  , touched
  , watchUnread
  ) where

import Prelude

import Effect (Effect)

-- | Once: `userScrolling`, and what to do with the page ids of messages that were on screen.
foreign import watchUnread :: Effect Boolean -> (Array String -> Effect Unit) -> Effect Unit

-- | The page ids of the unread messages, in order (none: nothing is watched).
foreign import bindUnread :: Array String -> Effect Unit

-- | The log follows its end, but never past the first of these that is drawn (Utils/Dom.js reads it).
foreign import setFloor :: Array String -> Effect Unit
foreign import clearFloor :: Effect Unit

-- | Everything under the floor is read: it holds until he touches the page, or for a while (a picture that lands late).
foreign import floorRead :: Effect Unit

-- | The log was put at unread messages and he has not touched the page since.
foreign import stillThere :: Effect Boolean

-- | The same, and it was put there a moment ago (10 s): the place may still be put right.
foreign import justPut :: Effect Boolean

-- | To-do #3816: where the message with this page id is from what he sees: "here", "above" or "below". `started`: he has
-- | read some of the pile, so the next one just under what he sees is "here" too.
foreign import placeOf :: String -> Boolean -> Effect String

-- | "Go to the end": being at the end no longer means all of it was seen, until he goes back to the first unread one.
foreign import skipping :: Boolean -> Effect Unit

-- | The log was just put somewhere by a button of his: the scroll event of it is not his scroll (it passed nothing).
foreign import aimed :: Effect Unit

-- | He has touched the page (a press, a wheel, a key) since it opened.
foreign import touched :: Effect Boolean

-- | He is in the middle of a message taller than the screen, and the message with this page id is the next one.
foreign import inMiddleOf :: String -> Effect Boolean

-- | Run a change to what is drawn with the first message on screen kept exactly where it is.
foreign import steady :: Effect (Effect Unit)
