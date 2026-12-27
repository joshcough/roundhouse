-- | #527: the message box draws the looks the board's Markdown draws (but for a star inside a word): Utils.MessageText's pieces against
-- | Utils.Markdown's tree, text by text. (The rules themselves: tests/board-message-text.test.mjs.)
module Test.MessageTextSpec (spec) where

import Prelude

import Data.Array (concatMap)
import Data.Foldable (for_)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Markdown (Block(..), Inline(..), Item(..), parse)
import Utils.MessageText (Node(..), Row(..), pieces, sent, typed)

-- the looks of a drawn message, in order, by name
drawn :: String -> Array String
drawn = concatMap block <<< parse
  where
  block = case _ of
    Para xs -> concatMap inl xs
    Heading _ xs -> concatMap inl xs
    CodeBlock _ -> [ "block" ]
    Draft _ _ -> [ "block" ]
    Bullets xs -> concatMap (\x -> [ "bullet" ] <> concatMap inl x) xs
    Nest xs -> concatMap item xs
    Numbered xs -> concatMap (\x -> [ "number" ] <> concatMap inl x) xs
    Quote xs -> concatMap inl xs
    Rule -> []
  item (Item xs kids) = [ "bullet" ] <> concatMap inl xs <> concatMap item kids
  inl = case _ of
    Code _ -> [ "code" ]
    Strong xs -> [ "strong" ] <> concatMap inl xs
    Em xs -> [ "em" ] <> concatMap inl xs
    _ -> []

spec :: Spec Unit
spec = describe "the message box's looks (#527)" do
  it "are the looks the chat draws" do
    for_ texts \t -> { t, looks: map _.look (pieces t) } `shouldEqual` { t, looks: drawn t }
  it "are the looks of the message once sent, every character of it kept" do
    for_ texts \t -> typed (sent t) `shouldEqual` t
    sent "**a** b\n  - `c`" `shouldEqual`
      [ Words [ Look "strong" "**" [ Text "a" ], Text " b\n" ], Lines [ { bullet: true, nest: 1, mark: "  - ", words: [ Look "code" "`" [ Text "c" ] ], end: "" } ] ]
    sent "```js\nx\n```\n" `shouldEqual` [ Block { info: "js", open: "```js", body: "x", close: "```", end: "\n" } ]
  where
  texts =
    [ "**bold** and *italic* and `code`"
    , "**bold with *italic* inside** and `**not bold**`"
    , "***both***"
    , "2 * 3 * 4, **half, `half"
    , "words\n- one\n- two **b**\n  - three\n    - four\nwords"
    , "1. one\n2) two *it*\n10. ten"
    , "* star\n+ plus"
    , "---\n* * *\n***"
    , "```\n**x**\n- y\n```\nafter `c`"
    , "```js\nlet a = 1;\n\n\nb();\n```\n```\nsecond\n```"
    , "```draft to=Sam\nHi Sam.\n```"
    , "> quote *this*\n# head **line**"
    , "see https://a.b/x*y*z and [t](https://a.b/x*y*z) *ok*"
    , "👍🏽 **日本** `é`"
    , ""
    ]
