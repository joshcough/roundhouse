-- | A JSON object in a message is folded as data; prose with braces is left alone; a quote never shows raw JSON.
module Test.DataFoldSpec where

import Prelude

import Component.ChatHelpers (short)
import Data.Array (length)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.DataFold (Seg(..), quoteText, segments)

real :: String
real = """{"id":"aeb25e715244d8ef1","state":"stopped","stateBy":"auto","ended":"parent finished","parent":"ab815adbffc86099c","lastAt":1797049670169} (prompt, ask, quietAt: absent). Context: its parent..."""

spec :: Spec Unit
spec = describe "data fold" do
  it "folds the real peer message: data first, the words after" do
    case segments real of
      [ Data d, Words w ] -> do
        d.summary `shouldEqual` "data: id, state, stateBy…"
        w `shouldEqual` " (prompt, ask, quietAt: absent). Context: its parent..."
      other -> show other `shouldEqual` "Data then Words"
  it "folds a whole body, and data between words" do
    length (segments """{"a":1,"b":[1,2]}""") `shouldEqual` 1
    case segments """see {"a":1} and {"b":2} ok""" of
      [ Words _, Data _, Words _, Data _, Words _ ] -> pure unit
      other -> show other `shouldEqual` "five parts"
  it "pretty-prints when opened" do
    case segments """{"a":1}""" of
      [ Data d ] -> d.pretty `shouldEqual` "{\n  \"a\": 1\n}"
      other -> show other `shouldEqual` "one Data"
  it "leaves braces in prose alone" do
    segments "use {x} here" `shouldEqual` [ Words "use {x} here" ]
    segments "see [1] and {not json: yes} and {}" `shouldEqual` [ Words "see [1] and {not json: yes} and {}" ]
    segments "plain" `shouldEqual` [ Words "plain" ]
  it "does not fold inside a code fence" do
    segments "```\n{\"a\":1}\n```" `shouldEqual` [ Words "```\n{\"a\":1}\n```" ]
  it "a quote of data says (data) and the plain words, never JSON" do
    quoteText real `shouldEqual` "(data) (prompt, ask, quietAt: absent). Context: its parent..."
    quoteText """{"id":"aeb25e715244d8ef1","state":"sto""" `shouldEqual` "(data)"
    quoteText "use {x} here" `shouldEqual` "use {x} here"
    short real `shouldEqual` "(data) (prompt, ask, quietAt: absent). Context: its parent..."
