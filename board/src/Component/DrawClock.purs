-- | To-do #3954 (the phone got hot): the clock the board is DRAWN with. The board looks at the time every second, and each
-- | look drew the whole page again, though its times read "under 1m", "42m" or "3:04 PM" and change once a minute. So the
-- | drawing gets a clock that stands still between steps: every second only while something on screen counts seconds
-- | (Board.countsSeconds), every 10 s otherwise, once a minute while the page is not on the screen. What the board DOES
-- | (asking the bridge, sending, a toast going) keeps the true clock.
module Component.DrawClock (Pace(..), drawnNow, drawnLastOk) where

import Prelude

import Data.Number (floor)

data Pace = EverySecond | Calm | Away

derive instance Eq Pace

stepMs :: Pace -> Number
stepMs = case _ of
  EverySecond -> 0.0
  Calm -> 10000.0
  Away -> 60000.0

-- | The time to draw with: the last step at or before `now`.
drawnNow :: Pace -> Number -> Number
drawnNow pace now = let step = stepMs pace in if step <= 0.0 then now else step * floor (now / step)

-- | The last good answer's time as drawn: while rounds are coming in it is the drawn clock's own (a new one every 3 s is
-- | nothing to draw), else as it is.
drawnLastOk :: Pace -> Number -> Number -> Number
drawnLastOk pace now lastOk = if pace == EverySecond || lastOk <= 0.0 then lastOk else drawnNow pace now
