-- | What this device can do with a card that asks for permission (to-dos #3071, #4150), so no card in the app offers an
-- | Allow that cannot work, and each says why. The app's sheet says the same in the same words (BridgeChat CardRoad.swift).
module Component.HoldHelpers
  ( Here(..)
  , holdHere
  , whyNot
  , holdsWords
  ) where

import Prelude

import Bridge.NativeHelpers (CardsEvent)
import Bridge.Types.Status (Hold)
import Data.Array (filter, length)
import Data.Maybe (Maybe(..))

-- | CanAnswer: Allow and Deny work here. NotPaired: this device answers no card. TooLong: its text was cut for the phone,
-- | which may deny it, never allow it. TimeOver: the phone's time to answer is over, the Mac still can.
data Here = CanAnswer | NotPaired | TooLong | TimeOver

derive instance Eq Here
instance Show Here where
  show = case _ of
    CanAnswer -> "CanAnswer"
    NotPaired -> "NotPaired"
    TooLong -> "TooLong"
    TimeOver -> "TimeOver"

-- | `phone` counts only where the paired approvals answer (road "paired"): on the bridge's own address Allow is the bridge's.
holdHere :: CardsEvent -> Number -> Hold -> Here
holdHere at now h = case at.road, h.phone of
  "none", _ -> NotPaired
  "paired", Just p
    | now > p.until -> TimeOver
    | p.cut -> TooLong
  _, _ -> CanAnswer

-- | The line on a card this device cannot allow; "" when it can.
whyNot :: String -> Here -> String
whyNot device =
  let
    d = if device == "" then "device" else device
  in
    case _ of
      CanAnswer -> ""
      NotPaired -> "This " <> d <> " isn't paired, so it can't allow this. Answer it on the Mac, or pair this " <> d <> ": on the Mac's board open Settings, Connection, Pair a device. \"Leave it\" only hides this card here."
      TooLong -> "This is too long to read in full on this " <> d <> ", so it can be allowed on the Mac only. \"Leave it\" only hides this card here."
      TimeOver -> "Your time to answer on this " <> d <> " is over. Answer it on the Mac. \"Leave it\" only hides this card here."

-- | The header's words for the open cards: how many can be allowed or denied here, else how many wait for the Mac.
holdsWords :: Array Here -> String
holdsWords all =
  let
    count p = length (filter p all)
    can = count (_ == CanAnswer)
    unpaired = count (_ == NotPaired)
    cards n = show n <> (if n == 1 then " card " else " cards ")
  in
    if can > 0 then cards can <> "to allow or deny"
    else if unpaired > 0 then cards unpaired <> "waiting"
    else cards (count (const true)) <> "for the Mac"
