-- | Thin bridge M9 (docs/plans/2026-12-22-thin-m9-thread.md): the thread's order and the Ask row's words are made by the
-- | board from views/thread.mjs, the file the bridge serves its window by. (The bridge's side: tests/thread-views.test.mjs.)
module Test.ThreadViewsSpec where

import Prelude

import Bridge.Types.Thread (ThreadRow(..), decodeRow, rowKey)
import Component.ChatHelpers (Item(..), items, mergeRows)
import Data.Array (find, mapMaybe)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)

row :: String -> Maybe ThreadRow
row s = parse s >>= decodeRow

textOf :: Maybe ThreadRow -> String
textOf = case _ of
  Just (Msg m) -> m.text
  Just (Note n) -> n.text
  Nothing -> "(none)"

mineText :: Item -> Maybe String
mineText = case _ of
  Mine m -> Just m.text
  _ -> Nothing

spec :: Spec Unit
spec = describe "the thread made by the board (thin bridge M9)" do
  describe "the order" do
    it "time, then his messages before notes, then id by number (as the bridge cuts its window)" do
      let
        rs = mapMaybe row
          [ """{"kind":"note","id":3,"t":200}"""
          , """{"kind":"msg","id":10,"t":100}"""
          , """{"kind":"note","id":2,"t":100}"""
          , """{"kind":"msg","id":9,"t":100}"""
          , """{"kind":"msg","id":1,"t":50}"""
          ]
      map rowKey (mergeRows [] rs) `shouldEqual` [ "m1", "m9", "m10", "n2", "n3" ]
    it "a fresh window folded into older pages: each row once, the fresh copy wins, still in order" do
      let
        old = mapMaybe row [ """{"kind":"msg","id":1,"t":50,"text":"old"}""", """{"kind":"note","id":2,"t":100}""" ]
        fresh = mapMaybe row [ """{"kind":"msg","id":1,"t":50,"text":"new"}""", """{"kind":"note","id":4,"t":90}""" ]
        merged = mergeRows old fresh
      map rowKey merged `shouldEqual` [ "m1", "n4", "n2" ]
      textOf (find (\r -> rowKey r == "m1") merged) `shouldEqual` "new"
  describe "an Ask row (his ❓ on a Work row)" do
    it "the words come from `ask`, whatever text the bridge sent" do
      textOf (row """{"kind":"msg","id":7,"t":1,"ask":"job","text":"anything"}""") `shouldEqual` "\x2753 What is going on with this job?"
      textOf (row """{"kind":"msg","id":8,"t":1,"ask":"agent","text":""}""") `shouldEqual` "\x2753 What is going on with this agent?"
      textOf (row """{"kind":"msg","id":9,"t":1,"ask":"service","text":""}""") `shouldEqual` "\x2753 What is going on with this agent?"
    it "an older bridge (no `ask`): its text as served" do
      textOf (row """{"kind":"msg","id":7,"t":1,"text":"\u2753 What is going on with this job?"}""") `shouldEqual` "\x2753 What is going on with this job?"
      textOf (row """{"kind":"msg","id":5,"t":1,"text":"hi"}""") `shouldEqual` "hi"
    it "drawn without the ❓, as before" do
      mapMaybe mineText (items 0.0 0.0 (mapMaybe row [ """{"kind":"msg","id":7,"t":1,"ask":"job","text":"x"}""" ])) `shouldEqual` [ "What is going on with this job?" ]
