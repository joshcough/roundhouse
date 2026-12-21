-- | References in text (2026-12-11: "It's referencing number 58, and I don't even see 58 … make it a link"):
-- | what counts as `#58` / `!69`, message ids, and which become links on this board.
module Test.RefsSpec where

import Prelude

import Component.Refs (RefCtx, Target(..), target)
import Component.Refs as R
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Markdown (Inline(Code, Link), inline)
import Utils.Markdown as M
import Utils.Refs (Piece(..), pieces)

ctx :: RefCtx
ctx =
  { todosLoaded: true
  , changesLoaded: true
  , todo: \n -> if n == 58 then Just "Walk through the plan" else if n == 97 then Just "Approve the refactor calls" else Nothing
  , mr: \n -> if n == 69 then Just { id: "gitlab:x!69", title: "Field level save" } else Nothing
  , hashMsg: false
  }

spec :: Spec Unit
spec = describe "References (#58, !69)" do
  it "cuts the chat note from the screenshot into text and references" do
    pieces "2. #58: the plan walkthrough (#93), on !69's stack." `shouldEqual`
      [ Txt "2. ", Todo 58 "#58", Txt ": the plan walkthrough (", Todo 93 "#93", Txt "), on ", Mr 69 "!69", Txt "'s stack." ]
  it "only a reference standing alone: never inside a word, an entity, a path or a longer number" do
    pieces "a#1 &#58; x/#58 #58a #1234567 !!69 hi!69" `shouldEqual` [ Txt "a#1 &#58; x/#58 #58a #1234567 !!69 hi!69" ]
    pieces "#7" `shouldEqual` [ Todo 7 "#7" ]
  it "a message id is a message, never a to-do" do
    pieces "see msg #78 and message #103, note #5" `shouldEqual`
      [ Txt "see msg ", Msg 78 "#78", Txt " and message ", Msg 103 "#103", Txt ", note ", Msg 5 "#5" ]
  it "a to-do or MR on this board links; one that is not says so; a message id stays plain; before loading, plain" do
    target ctx (Todo 58 "#58") `shouldEqual` ToTodo 58 "Walk through the plan"
    target ctx (Todo 101 "#101") `shouldEqual` Missing "#101"
    target ctx (Mr 69 "!69") `shouldEqual` ToMr "gitlab:x!69" "Field level save"
    target ctx (Mr 70 "!70") `shouldEqual` Missing "!70"
    target ctx (Msg 78 "#78") `shouldEqual` R.Plain
    target (ctx { todosLoaded = false }) (Todo 101 "#101") `shouldEqual` R.Plain
  it "code spans and URLs never carry a reference (they are not plain text)" do
    inline "run `git log #58` at https://x.org/a#58 then #58" `shouldEqual`
      [ M.Plain "run ", Code "git log #58", M.Plain " at ", Link "https://x.org/a#58" [ M.Plain "https://x.org/a#58" ], M.Plain " then #58" ]
