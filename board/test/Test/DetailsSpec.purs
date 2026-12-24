-- | To-do #2666: the proof in a note or a to-do folds under Details. Every case of tests/fixtures/parity/details-fold.json,
-- | which the app's DetailsFoldTests reads too; tests/details-fold.test.mjs says what each one is for.
module Test.DetailsSpec where

import Prelude

import Component.TodosHelpers (withoutTitle)
import Data.Array (length, mapMaybe)
import Data.Foldable (for_)
import Data.Maybe (fromMaybe)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Details (foldNote, foldTodo)
import Utils.Json (arr, obj, parse, str)

spec :: Spec Unit
spec = describe "proof folds under Details" do
  it "notes and to-dos: every shared case" do
    text <- liftEffect (readTextFile UTF8 "../tests/fixtures/parity/details-fold.json")
    let doc = fromMaybe O.empty (parse text >>= obj)
    let cases k = mapMaybe obj (arr doc k)
    (length (cases "notes") > 5) `shouldEqual` true
    (length (cases "todos") > 3) `shouldEqual` true
    for_ (cases "notes") \c -> foldNote (s c "text") `shouldEqual` { shown: s c "shown", details: s c "details" }
    for_ (cases "todos") \c -> foldTodo (s c "text") `shouldEqual` { shown: s c "shown", details: s c "details" }
  it "an opened to-do does not say its title again" do
    withoutTitle "kim on lib-core#9: Is the table so?" "Is the table so?\nIn lib-core#9: Cache" `shouldEqual` "In lib-core#9: Cache"
    withoutTitle "Which icon?" "Which icon?\n\n- Moon" `shouldEqual` "- Moon"
    withoutTitle "Which icon?" "Which icon? Pick one" `shouldEqual` "Which icon? Pick one"
    withoutTitle "Which icon?" "" `shouldEqual` ""
  where
  s c k = fromMaybe "" (str c k)
