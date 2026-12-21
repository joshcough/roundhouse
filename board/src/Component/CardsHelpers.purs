-- | A question card's pure logic (the twin of BridgeChat's QuestionCardView / BridgeClient.answer): what is picked per
-- | question (by index, never by the words: two questions may read the same), the typed "Other…" answers, when the card
-- | is complete, whether one tap answers it, and the body Roundhouse sends ({answers, byIndex}).
module Component.CardsHelpers
  ( Pick
  , emptyPick
  , answersOnTap
  , toggle
  , openOther
  , typeOther
  , answers
  , complete
  , answerBody
  , answeredText
  , armMs
  , armCards
  , armed
  ) where

import Prelude

import Bridge.Types.Status (QuestionCard)
import Data.Argonaut.Core (Json, fromArray, fromObject, fromString, jsonNull)
import Data.Array (delete, elem, filter, length, mapMaybe, mapWithIndex, snoc)
import Data.Array as A
import Data.Foldable (foldl)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Set (Set)
import Data.Set as Set
import Data.String (joinWith, trim)
import Data.Tuple (Tuple(..))
import Foreign.Object as O

type Pick = { picked :: Map Int (Array String), other :: Map Int String, otherOpen :: Set Int }

emptyPick :: Pick
emptyPick = { picked: M.empty, other: M.empty, otherOpen: Set.empty }

-- | One single-choice question: a tap on an option is the answer (no Send).
answersOnTap :: QuestionCard -> Boolean
answersOnTap c = case c.questions of
  [ q ] -> not q.multi
  _ -> false

-- | A tap on an option: a multi-select toggles it; one choice replaces the pick (and closes a typed answer).
toggle :: QuestionCard -> Int -> String -> Pick -> Pick
toggle c qi label p = case A.index c.questions qi of
  Just q | q.multi ->
    let
      cur = fromMaybe [] (M.lookup qi p.picked)
    in
      p { picked = M.insert qi (if elem label cur then delete label cur else snoc cur label) p.picked }
  Just _ -> p { picked = M.insert qi [ label ] p.picked, otherOpen = Set.delete qi p.otherOpen }
  Nothing -> p

openOther :: QuestionCard -> Int -> Pick -> Pick
openOther c qi p =
  let
    multi = fromMaybe false ((_.multi) <$> A.index c.questions qi)
  in
    p { otherOpen = Set.insert qi p.otherOpen, picked = if multi then p.picked else M.delete qi p.picked }

typeOther :: QuestionCard -> Int -> String -> Pick -> Pick
typeOther c qi t p =
  let
    multi = fromMaybe false ((_.multi) <$> A.index c.questions qi)
  in
    p { other = M.insert qi t p.other, picked = if not multi && trim t /= "" then M.delete qi p.picked else p.picked }

-- | Question index -> the labels picked, in option order, then the typed text.
answers :: QuestionCard -> Pick -> Map Int (Array String)
answers c p = foldl add M.empty (mapWithIndex Tuple c.questions)
  where
  add m (Tuple i q) =
    let
      chosen = filter (\l -> elem l (fromMaybe [] (M.lookup i p.picked))) (map _.label q.options)
      typed = if Set.member i p.otherOpen then trim (fromMaybe "" (M.lookup i p.other)) else ""
      v = if typed == "" then chosen else snoc chosen typed
    in
      if v == [] then m else M.insert i v m

complete :: QuestionCard -> Pick -> Boolean
complete c p = M.size (answers c p) == length c.questions

-- | Roundhouse's body (BridgeClient.answer(card, byIndex:)): `answers` keyed by the words (the first question with them, for
-- | an older bridge) and `byIndex`, one entry per question (null when none). One label is a string, several an array.
-- | No app: the bridge sets the board's.
answerBody :: QuestionCard -> Map Int (Array String) -> Json
answerBody c a =
  fromObject
    ( O.fromFoldable
        [ Tuple "answers" (fromObject (foldl byText O.empty (mapWithIndex Tuple c.questions)))
        , Tuple "byIndex" (fromArray (mapWithIndex (\i _ -> one (fromMaybe [] (M.lookup i a))) c.questions))
        ]
    )
  where
  one = case _ of
    [] -> jsonNull
    [ v ] -> fromString v
    vs -> fromArray (map fromString vs)
  byText o (Tuple i q) = case M.lookup i a of
    Just v | v /= [] && not (O.member q.question o) -> O.insert q.question (one v) o
    _ -> o

-- | A one-tap card answers on the first click, so a card that appears under the pointer (a poll draws it just as he
-- | clicks something that was there) must not take that click: it ignores clicks for its first `armMs` on screen.
armMs :: Number
armMs = 400.0

-- | When each open card was first drawn: new ids get `now`, ids no longer open are dropped, the rest keep their time.
armCards :: Number -> Array String -> Map String Number -> Map String Number
armCards now ids m = foldl (\acc id -> M.insert id (fromMaybe now (M.lookup id m)) acc) M.empty ids

-- | Does the card take a click at `now`? An id never drawn is not armed.
armed :: Number -> Map String Number -> String -> Boolean
armed now m id = case M.lookup id m of
  Just at -> now - at >= armMs
  Nothing -> false

-- | #2005: the words of the bridge's note for this answer (server.mjs cardAnswered: "Answered: <question> → <answer>",
-- | several joined by "; "), so the log can show the line before that note comes.
answeredText :: QuestionCard -> Map Int (Array String) -> String
answeredText c a = "Answered: " <> joinWith "; " (mapMaybe one (mapWithIndex Tuple c.questions))
  where
  one (Tuple i q) = M.lookup i a <#> \vs -> q.question <> " \x2192 " <> joinWith "," vs
