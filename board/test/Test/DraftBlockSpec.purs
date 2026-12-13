-- | Draft blocks (a message for him to pass on): the ```draft to=<who> fence parses to a Draft, its Copy text is exactly
-- | the lines between the fences, plain fences stay code with the same Copy, and a to-do detail keeps a draft whole.
module Test.DraftBlockSpec where

import Prelude

import Component.TodosHelpers (detailLines)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Markdown (Block(..), Inline(..), copyText, draftInfo, parse, proseLike)

spec :: Spec Unit
spec = describe "draft blocks" do
  it "the fence's info string: draft, draft to=<who>, quotes off; anything else is not a draft" do
    draftInfo "```draft" `shouldEqual` Just Nothing
    draftInfo "```draft to=Sam" `shouldEqual` Just (Just "Sam")
    draftInfo "  ```Draft  to=\"Sam Lee\"  " `shouldEqual` Just (Just "Sam Lee")
    draftInfo "```draft to=" `shouldEqual` Just Nothing
    draftInfo "```drafts" `shouldEqual` Nothing
    draftInfo "```" `shouldEqual` Nothing
    draftInfo "```js" `shouldEqual` Nothing
    draftInfo "draft to=Sam" `shouldEqual` Nothing
  it "a note with a draft: words, the draft (who, its exact lines), words" do
    parse "Send this to Sam:\n\n```draft to=Sam\nHi Sam,\n\nthe build is **green** again.\n- the user\n```\nThat's all." `shouldEqual`
      [ Para [ Plain "Send this to Sam:" ]
      , Draft (Just "Sam") "Hi Sam,\n\nthe build is **green** again.\n- the user"
      , Para [ Plain "That's all." ]
      ]
  it "Copy is exactly the lines between the fences: no fence, no Markdown added or taken off" do
    let blocks = parse "```draft\n  Hi *there*,\nsee `x`.\n```"
    map copyText blocks `shouldEqual` [ Just "  Hi *there*,\nsee `x`." ]
  it "a plain fence (with or without a language) is code, with the same Copy" do
    parse "```\nnpm test\n```" `shouldEqual` [ CodeBlock "npm test" ]
    parse "```sh\nnpm test\nnpm run build\n```" `shouldEqual` [ CodeBlock "npm test\nnpm run build" ]
    map copyText (parse "```sh\nnpm test\nnpm run build\n```") `shouldEqual` [ Just "npm test\nnpm run build" ]
    map copyText (parse "words") `shouldEqual` [ Nothing ]
  it "a plain fence that reads as prose (#152: a message fenced without draft) is a draft card; code stays code" do
    let msg = "From the other Claude: the coordinator skill (section 3, \"done\") adds a --kind result to-do for every finished worker but never closes it. The user reads an open row as something to do, and asked twice what to do with them."
    parse ("If you want this Claude to fix it:\n\n```\n" <> msg <> "\n```") `shouldEqual` [ Para [ Plain "If you want this Claude to fix it:" ], Draft Nothing msg ]
    map copyText (parse ("```text\n" <> msg <> "\n```")) `shouldEqual` [ Just msg ]
    proseLike "Hi Sam, the build is green again.\n\nThanks for waiting on it." `shouldEqual` true
    proseLike "nr-install piano --build 41" `shouldEqual` false
    proseLike "node ~/dev/x/tools/bridge.mjs --todo-add \"Close result rows\" --kind for-claude --detail \"Why: they read as tasks\"" `shouldEqual` false
    proseLike "gh pr create --title \"Fix the build\" --body \"It was red all day\"" `shouldEqual` false
    proseLike "~/bin/update-bridges.sh then wait for both of them to restart" `shouldEqual` false
    proseLike "npm ci\nnpm test\nnpm run build" `shouldEqual` false
    proseLike "if (a == b) { return the whole thing to the caller }" `shouldEqual` false
    proseLike "const x = await fetch(url, opts);\nreturn the value that we got back here;" `shouldEqual` false
    proseLike "  indented lines are code, however many words they hold" `shouldEqual` false
    proseLike "$ git push origin my-branch and then wait a while" `shouldEqual` false
    -- a language on the fence is code whatever the text
    parse ("```js\n" <> msg <> "\n```") `shouldEqual` [ CodeBlock msg ]
  it "an unclosed draft runs to the end" do
    parse "```draft to=Sam\nHi" `shouldEqual` [ Draft (Just "Sam") "Hi" ]
  it "a to-do detail keeps a draft whole (Markdown draws the card); other fences stay command lines" do
    detailLines "Handoff:\n```draft to=Sam\nHi Sam\nline 2\n```\n```\nmake a\n```\nthen tap Allow" `shouldEqual`
      [ { words: "Handoff:", command: false }
      , { words: "```draft to=Sam\nHi Sam\nline 2\n```", command: false }
      , { words: "make a", command: true }
      , { words: "then tap Allow", command: false }
      ]
    map (parse <<< _.words) (detailLines "```draft\nHi\n```") `shouldEqual` [ [ Draft Nothing "Hi" ] ]
