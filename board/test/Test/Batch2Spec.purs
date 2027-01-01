-- | Batch 2's pure parts: the Markdown subset (text only, http(s) links only), question cards (picks by index, Roundhouse's
-- | body with byIndex), the writes' paths and bodies (never a delete, never a permission card), picture ids, the x key.
module Test.Batch2Spec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (answerCard, compactSession, decideCard, tickTodo)
import Component.ChatPanel (cardTextOf, holdCmd, holdHead, holdLine, holdWhat, holdWhy)
import Bridge.Types.Image (decodeImage, imagePath, validImageId)
import Bridge.Types.Status (QuestionCard, approvalsOffText, decodeStatus)
import Component.CardsHelpers (answerBody, answers, answersOnTap, complete, emptyPick, openOther, toggle, typeOther)
import Data.Argonaut.Core (Json, fromObject, stringify)
import Data.Either (Either(..))
import Data.Map as M
import Data.Maybe (Maybe(..), isJust)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)
import Utils.Keys (KeyAction(..), keyToAction)
import Utils.Markdown (Block(..), Inline(..), Item(..), inline, parse, safeLink) as MD

card :: Array { question :: String, multi :: Boolean } -> QuestionCard
card qs = { id: "question-0001", app: "chat", waitUntil: Nothing, questions: map (\q -> { question: q.question, header: "", multi: q.multi, options: [ { label: "A", description: "" }, { label: "B", description: "" } ] }) qs }

json :: String -> Json
json s = case parse s of
  Just j -> j
  Nothing -> fromObject O.empty

spec :: Spec Unit
spec = do
  describe "Markdown (safe subset)" do
    it "inline: code, strong, em, links; markers without a partner stay text" do
      MD.inline "a `b` **c** *d* e" `shouldEqual` [ MD.Plain "a ", MD.Code "b", MD.Plain " ", MD.Strong [ MD.Plain "c" ], MD.Plain " ", MD.Em [ MD.Plain "d" ], MD.Plain " e" ]
      MD.inline "2 * 3 * 4 and **open" `shouldEqual` [ MD.Plain "2 * 3 * 4 and **open" ]
      MD.inline "see [the notes](https://x.example/n)." `shouldEqual` [ MD.Plain "see ", MD.Link "https://x.example/n" [ MD.Plain "the notes" ], MD.Plain "." ]
      MD.inline "bare https://x.example/a?b=1, ok" `shouldEqual` [ MD.Plain "bare ", MD.Link "https://x.example/a?b=1" [ MD.Plain "https://x.example/a?b=1" ], MD.Plain ", ok" ]
    it "a link is only http(s): javascript:, data:, relative and spaced addresses stay literal text" do
      MD.inline "[x](javascript:alert(1))" `shouldEqual` [ MD.Plain "[x](javascript:alert(1))" ]
      MD.inline "[x](data:text/html,hi)" `shouldEqual` [ MD.Plain "[x](data:text/html,hi)" ]
      MD.inline "[x](/v1/todos)" `shouldEqual` [ MD.Plain "[x](/v1/todos)" ]
      MD.inline "javascript:alert(1)" `shouldEqual` [ MD.Plain "javascript:alert(1)" ]
      MD.safeLink "https://a.example/x\"onmouseover" `shouldEqual` Nothing
      MD.safeLink "HTTPS://a.example" `shouldEqual` Just "HTTPS://a.example"
      MD.safeLink "https://" `shouldEqual` Nothing
    it "HTML stays text: <b> and <script> are the characters they are" do
      MD.inline "<b>x</b> <script>alert(1)</script>" `shouldEqual` [ MD.Plain "<b>x</b> <script>alert(1)</script>" ]
    it "blocks: headings, lists, quotes, fenced code, rules; single line breaks kept" do
      MD.parse "# Title\nline one\nline two\n\n- a\n- **b**\n1. x\n2) y\n> said\n```\n<i>raw</i> *not em*\n```\n---" `shouldEqual`
        [ MD.Heading 1 [ MD.Plain "Title" ]
        , MD.Para [ MD.Plain "line one", MD.Break, MD.Plain "line two" ]
        , MD.Bullets [ [ MD.Plain "a" ], [ MD.Strong [ MD.Plain "b" ] ] ]
        , MD.Numbered [ [ MD.Plain "x" ], [ MD.Plain "y" ] ]
        , MD.Quote [ MD.Plain "said" ]
        , MD.CodeBlock "<i>raw</i> *not em*"
        , MD.Rule
        ]
    it "a note in the organized layout: bold labels, nested bullets (2-space indent), full links" do
      MD.parse "Done.\n- **What's in it:** two rules\n  - sub **one**\n  - sub two\n- **Proved by:** https://x.example/pr/1\n- **Not done:** none" `shouldEqual`
        [ MD.Para [ MD.Plain "Done." ]
        , MD.Nest
            [ MD.Item [ MD.Strong [ MD.Plain "What's in it:" ], MD.Plain " two rules" ]
                [ MD.Item [ MD.Plain "sub ", MD.Strong [ MD.Plain "one" ] ] [], MD.Item [ MD.Plain "sub two" ] [] ]
            , MD.Item [ MD.Strong [ MD.Plain "Proved by:" ], MD.Plain " ", MD.Link "https://x.example/pr/1" [ MD.Plain "https://x.example/pr/1" ] ] []
            , MD.Item [ MD.Strong [ MD.Plain "Not done:" ], MD.Plain " none" ] []
            ]
        ]
    it "an unclosed fence runs to the end; #hashtag is not a heading" do
      MD.parse "```\ncode" `shouldEqual` [ MD.CodeBlock "code" ]
      MD.parse "#1983 done" `shouldEqual` [ MD.Para [ MD.Plain "#1983 done" ] ]
  describe "question cards" do
    it "one single-choice question answers on the tap; several or a multi-select do not" do
      answersOnTap (card [ { question: "Q", multi: false } ]) `shouldEqual` true
      answersOnTap (card [ { question: "Q", multi: true } ]) `shouldEqual` false
      answersOnTap (card [ { question: "Q", multi: false }, { question: "R", multi: false } ]) `shouldEqual` false
    it "picks by index; a multi-select toggles; complete only when every question has an answer" do
      let c = card [ { question: "Same?", multi: false }, { question: "Same?", multi: true } ]
      let p1 = toggle c 0 "B" emptyPick
      complete c p1 `shouldEqual` false
      let p2 = toggle c 1 "A" (toggle c 1 "B" p1)
      M.toUnfoldable (answers c p2) `shouldEqual` [ Tuple 0 [ "B" ], Tuple 1 [ "A", "B" ] ]
      complete c p2 `shouldEqual` true
      M.toUnfoldable (answers c (toggle c 1 "A" p2)) `shouldEqual` [ Tuple 0 [ "B" ], Tuple 1 [ "B" ] ]
    it "Other… replaces a single choice with the typed words" do
      let c = card [ { question: "Q", multi: false } ]
      let p = typeOther c 0 "  my own  " (openOther c 0 (toggle c 0 "A" emptyPick))
      M.toUnfoldable (answers c p) `shouldEqual` [ Tuple 0 [ "my own" ] ]
    it "Roundhouse's body: answers by words (first of a repeated question), byIndex one per question, null for none, no app" do
      let c = card [ { question: "Same?", multi: false }, { question: "Same?", multi: true }, { question: "Third", multi: false } ]
      stringify (answerBody c (M.fromFoldable [ Tuple 0 [ "A" ], Tuple 1 [ "A", "B" ] ]))
        `shouldEqual` """{"answers":{"Same?":"A"},"byIndex":["A",["A","B"],null]}"""
  describe "the batch-2 writes" do
    it "a tick posts {action: done} / {action: undo} to the row's action path, never anything else" do
      let Tuple _ w = runMock (world [ Tuple "action" (Right (fromObject O.empty)) ]) (tickTodo 7 true *> tickTodo 7 false)
      w.calls `shouldEqual` [ "POST ../v1/todos/7/action", "POST ../v1/todos/7/action" ]
      map stringify w.posted `shouldEqual` [ """{"action":"done"}""", """{"action":"undo"}""" ]
    it "an answer posts Roundhouse's body to the card's path" do
      let c = card [ { question: "Q", multi: false } ]
      let Tuple _ w = runMock (world [ Tuple "asks" (Right (fromObject O.empty)) ]) (answerCard c (M.fromFoldable [ Tuple 0 [ "B" ] ]))
      w.calls `shouldEqual` [ "POST ../v1/asks/question-0001" ]
      map stringify w.posted `shouldEqual` [ """{"answers":{"Q":"B"},"byIndex":["B"]}""" ]
    it "only question cards are answerable; permission and plan cards are holds (no options, no answer)" do
      let st = decodeStatus (json """{"aiState":"live","asks":[{"id":"perm-00001","kind":"permission","tool":"Bash","summary":"rm","what":"Delete files"},{"id":"plan-00001","kind":"permission","tool":"ExitPlanMode","summary":"plan","what":"Approve the plan"}],"cards":[{"id":"q-0000001","kind":"question","questions":[{"question":"Q","options":[{"label":"A"}]}]},{"id":"odd-00001","kind":"permission","questions":[{"question":"Q","options":[{"label":"Allow"}]}]},{"id":"bad-00001","kind":"question","questions":[{"question":"Q","options":[]}]}]}""")
      map (map _.id <<< _.cards) st `shouldEqual` Just [ "q-0000001" ]
      map (map _.tool <<< _.holds) st `shouldEqual` Just [ "Bash", "ExitPlanMode" ]
      map _.macConfirm st `shouldEqual` Just false
  describe "Claude isn't listening (to-do #277)" do
    it "the notice is the bridge's watcher.notice while notListening, and nothing otherwise or from an older bridge" do
      let on = decodeStatus (json """{"aiState":"deaf","watcher":{"alive":false,"notListening":true,"notice":"Claude isn't listening: no watcher has run since 9:41 PM."}}""")
      map _.listenNotice on `shouldEqual` Just (Just "Claude isn't listening: no watcher has run since 9:41 PM.")
      map _.listenNotice (decodeStatus (json """{"aiState":"live","watcher":{"alive":true,"notListening":false,"notice":null}}""")) `shouldEqual` Just Nothing
      map _.listenNotice (decodeStatus (json """{"aiState":"deaf","watcher":{"notListening":false,"notice":"stale words"}}""")) `shouldEqual` Just Nothing
      map _.listenNotice (decodeStatus (json """{"aiState":"live"}""")) `shouldEqual` Just Nothing
  describe "Compact (to-do #516)" do
    it "the status's compact: ready and the reason; no field (no tmux, the app's board, an older bridge) is no button" do
      map _.compact (decodeStatus (json """{"aiState":"live","compact":{"ready":false,"why":"1 worker is still running."}}""")) `shouldEqual` Just (Just { ready: false, why: "1 worker is still running.", noteMax: 0 })
      map _.compact (decodeStatus (json """{"aiState":"live","compact":{"ready":true,"why":"","noteMax":500}}""")) `shouldEqual` Just (Just { ready: true, why: "", noteMax: 500 })
      map _.compact (decodeStatus (json """{"aiState":"live"}""")) `shouldEqual` Just Nothing
    it "it posts {} to ../v1/session/compact, and his note as instructions when there is one (to-do #2064)" do
      let sent note = let Tuple _ w = runMock (world [ Tuple "session/compact" (Right (fromObject O.empty)) ]) (compactSession note) in Tuple w.calls (map stringify w.posted)
      sent "" `shouldEqual` Tuple [ "POST ../v1/session/compact" ] [ "{}" ]
      sent " \n " `shouldEqual` Tuple [ "POST ../v1/session/compact" ] [ "{}" ]
      sent "keep the plan" `shouldEqual` Tuple [ "POST ../v1/session/compact" ] [ """{"instructions":"keep the plan"}""" ]
  describe "board approvals (--mac-confirm)" do
    it "the status says approvals on/off and whether a refusal has no card because of it; the banner says how to fix it" do
      let off = decodeStatus (json """{"aiState":"live","approvals":"off","approvalsOffRefusal":true}""")
      map (\x -> [ x.approvals, show x.approvalsOffRefusal ]) off `shouldEqual` Just [ "off", "true" ]
      map (\x -> [ x.approvals, show x.approvalsOffRefusal ]) (decodeStatus (json """{"aiState":"live"}""")) `shouldEqual` Just [ "on", "false" ]
      approvalsOffText `shouldEqual` "Approvals are off on this bridge, so refused commands can't be allowed from here. Fix: run ~/bin/update-bridges.sh"
    it "the status says macConfirm only when the bridge does; the holds stay the permission / blocked cards" do
      let st = decodeStatus (json """{"aiState":"live","macConfirm":true,"asks":[{"id":"perm-00001","kind":"permission","tool":"Bash","summary":"rm","what":"Delete files"},{"id":"blk-000001","kind":"blocked","tool":"Bash","summary":"x","what":"Run it"}]}""")
      map _.macConfirm st `shouldEqual` Just true
      map (map _.kind <<< _.holds) st `shouldEqual` Just [ "permission", "blocked" ]
    it "Allow and Deny post exactly {decision} to the card's path, nothing else" do
      let Tuple _ w = runMock (world [ Tuple "asks" (Right (fromObject O.empty)) ]) (decideCard "perm-00001" true *> decideCard "perm-00001" false)
      w.calls `shouldEqual` [ "POST ../v1/asks/perm-00001", "POST ../v1/asks/perm-00001" ]
      map stringify w.posted `shouldEqual` [ """{"decision":"allow"}""", """{"decision":"deny"}""" ]
    it "an approval card leads with its plain words, then the command, then the reason" do
      let st = decodeStatus (json """{"aiState":"live","asks":[{"id":"a","kind":"blocked","tool":"Bash","what":"Close merge request !68 on GitLab","summary":"glab api -X PUT x | node -e y","reason":"writes to a shared remote"}]}""")
      map (map holdWhat <<< _.holds) st `shouldEqual` Just [ "Close merge request !68 on GitLab" ]
      map (map holdCmd <<< _.holds) st `shouldEqual` Just [ "glab api -X PUT x | node -e y" ]
      map (map holdWhy <<< _.holds) st `shouldEqual` Just [ "Blocked because: writes to a shared remote" ]
      holdWhat { id: "a", kind: "permission", tool: "Bash", summary: "ls", worker: "", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Run a shell command"
      holdWhat { id: "a", kind: "permission", tool: "WebFetch", summary: "x", worker: "", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Use WebFetch"
    it "an ask without `what` does not decode into a card (the bridge always stores it)" do
      map (map _.id <<< _.holds) (decodeStatus (json """{"aiState":"live","asks":[{"id":"a","kind":"blocked","tool":"Bash","summary":"ls"}]}""")) `shouldEqual` Just []
    it "the card draws from one CardText: words, command, reason" do
      let st = decodeStatus (json """{"aiState":"live","asks":[{"id":"a","kind":"blocked","tool":"Bash","what":"Close merge request !68 on GitLab","summary":"glab api x","reason":"shared remote"}]}""")
      map (map cardTextOf <<< _.holds) st `shouldEqual` Just [ { what: "Close merge request !68 on GitLab", command: "glab api x", why: "Blocked because: shared remote" } ]
    it "the card's head names what it asks" do
      holdHead { id: "a", kind: "permission", tool: "Bash", summary: "", worker: "", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Claude asks to use Bash"
      holdHead { id: "a", kind: "blocked", tool: "Bash", summary: "", worker: "", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Auto mode blocked this"
      holdHead { id: "a", kind: "permission", tool: "ExitPlanMode", summary: "", worker: "", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Claude asks you to approve its plan"
    it "a worker's card names the worker; its command shows whole, as the main session's" do
      let st = decodeStatus (json """{"aiState":"live","asks":[{"id":"perm-00002","kind":"permission","tool":"Bash","summary":"GH_TOKEN=abc gh api /x","what":"Call GitHub","worker":"Fix the build"}]}""")
      map (map holdHead <<< _.holds) st `shouldEqual` Just [ "Agent \"Fix the build\" asks to use Bash" ]
      map (map holdLine <<< _.holds) st `shouldEqual` Just [ "Bash: GH_TOKEN=abc gh api /x" ]
      holdHead { id: "a", kind: "blocked", tool: "Bash", summary: "", worker: "Fix", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Auto mode blocked agent \"Fix\""
      holdLine { id: "a", kind: "permission", tool: "Bash", summary: "ls", worker: "", reason: "", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Bash: ls"
    it "a worker's refusal card: named by the worker, the command whole with the classifier's reason, and asks to retry" do
      let st = decodeStatus (json """{"aiState":"live","macConfirm":true,"asks":[{"id":"blk-000002","kind":"blocked","retry":true,"tool":"Bash","summary":"git push --force origin main","what":"Force-push main","reason":"[Destructive]","worker":"Fix the build"}]}""")
      map (map holdHead <<< _.holds) st `shouldEqual` Just [ "Agent \"Fix the build\" was refused" ]
      map (map holdLine <<< _.holds) st `shouldEqual` Just [ "Bash: git push --force origin main — [Destructive]. Let it retry?" ]
      holdLine { id: "a", kind: "blocked", tool: "Bash", summary: "x", worker: "", reason: "r", retry: false, what: "", head: Nothing, allow: Nothing, deny: Nothing, phone: Nothing } `shouldEqual` "Bash: x"
  describe "pictures" do
    it "only the bridge's id syntax becomes a path" do
      validImageId "img_abc123" `shouldEqual` true
      validImageId "../inbox" `shouldEqual` false
      validImageId "img_ABC123" `shouldEqual` false
      (decodeImage (json """{"id":"img_abc123","w":40,"h":30}""") >>= imagePath) `shouldEqual` Just "../v1/images/img_abc123"
      isJust (decodeImage (json """{"id":"img_x/../../v1/terminal","w":1,"h":1}""")) `shouldEqual` false
  describe "keys" do
    it "x ticks the to-do under the cursor; never inside a text box" do
      keyToAction { key: "x", inText: false, mod: false } `shouldEqual` Just TickKey
      keyToAction { key: "x", inText: true, mod: false } `shouldEqual` Nothing
