-- | Story #512, phase 1 (docs/plans/2026-12-24-screenshot-to-chat.md): he presses the iPhone's or iPad's own screenshot
-- | buttons on any screen of the app; the app's picture of that screen goes into Chat's tray with the place it shows, and
-- | one short line says so where Chat is not on screen. The pure half: the place's name, what is never taken, the line.
module Component.CaptureHelpers
  ( Look
  , Place
  , placeOf
  , Secrets
  , secretShown
  , Line
  , lineMs
  , Verdict
  , verdict
  ) where

import Prelude

import Component.ShotHelpers (maxShots)
import Data.Array (length)
import Data.Maybe (Maybe(..))
import Data.String (joinWith, trim)

-- | What is on screen: a sheet over the lanes by its name, else the lanes in screen order.
type Look = { sheet :: Maybe String, lanes :: Array String }

-- | Where a screenshot is from: short, under its tile ("Plan", "Work, To do", "4 lanes"), and whole, for its label.
type Place = { short :: String, whole :: String }

placeOf :: Look -> Place
placeOf l = case l.sheet of
  Just s -> { short: s, whole: s }
  Nothing -> case length l.lanes of
    0 -> { short: "Roundhouse", whole: "Roundhouse" }
    n | n <= 2 -> let all = joinWith ", " l.lanes in { short: all, whole: all }
    n -> { short: show n <> " lanes", whole: joinWith ", " l.lanes }

-- | What could give a key away on the screen he pictured. settings: Settings is open (the codes and the profile's
-- | fields are drawn only there); qr: this Mac's pairing QR code and text; code: the code to type at the other Mac;
-- | pairing, token: what is typed in a profile's fields; askToken: what is typed where the board asks for its token.
type Secrets = { settings :: Boolean, qr :: Boolean, code :: Boolean, pairing :: String, token :: String, askToken :: String }

-- | What is showing, in words; Nothing when the screenshot may be taken.
secretShown :: Secrets -> Maybe String
secretShown s
  | s.settings && (s.qr || s.code || trim s.pairing /= "") = Just "a pairing code"
  | (s.settings && trim s.token /= "") || trim s.askToken /= "" = Just "a token"
  | otherwise = Nothing

-- | The line about a screenshot: its words, and whether a tap on it goes to Chat.
type Line = { text :: String, go :: Boolean }

-- | How long the line stays.
lineMs :: Number
lineMs = 6000.0

-- | take: the picture goes into the tray. full: Chat says that no more fit. line: what is said over the screen (nothing
-- | when Chat's tray is in front of him, unless the picture was left out).
type Verdict = { take :: Boolean, full :: Boolean, line :: Maybe Line }

verdict :: { secret :: Maybe String, room :: Int, chatSeen :: Boolean } -> Verdict
verdict v = case v.secret of
  Just what -> { take: false, full: false, line: Just { text: "Screenshot not added: " <> what <> " is showing", go: false } }
  Nothing ->
    let
      full = v.room <= 0
      words = if full then "Screenshot not added: Chat has " <> show maxShots <> " already" else "Screenshot is in Chat"
    in
      { take: not full, full, line: if v.chatSeen then Nothing else Just { text: words, go: true } }
