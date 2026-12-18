-- | Story #178 (docs/plans/2026-12-16-review-todos.md): a new comment by someone else on one of his changes is a Reviews
-- | to-do. The counts decode (counts.reviews, counts.reviewsBy), the PRs/MRs lane chip's red count and its words, the
-- | Reviews From chip and tag, how a review row ends, and the change row's "comments to answer" chip.
module Test.ReviewTodosSpec where

import Prelude

import Bridge.Types.Change (decodeChange)
import Bridge.Types.Todo (Todo, decodeTodo, decodeTodosPage, isExternal)
import Component.ChangesPanel as ChangesPanel
import Component.TodosHelpers (Src(..), endedChip, noFilter, parseSrc, passes, reviewsBadge, srcId, srcName, srcs, tagOf)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, elem, filter)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Foreign.Object as FO
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (facts, htmlFacts)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

open :: Maybe Todo
open = row """{"id": 31, "title": "alice on app#5: Can we rename this?", "kind": "for-you", "source": "review", "ext": "review:github:app#5:c1", "repo": "me/app", "url": "https://github.com/me/app/pull/5#discussion_r1", "change": "app#5", "tag": "Review", "actions": ["done"]}"""

answered :: Maybe Todo
answered = row """{"id": 32, "title": "bob on app#5: Ship it?", "kind": "for-you", "source": "review", "ext": "review:github:app#5:c2", "repo": "me/app", "done": true, "doneBy": "source"}"""

handled :: Maybe Todo
handled = row """{"id": 33, "title": "carol on app#5: Nit", "kind": "for-you", "source": "review", "ext": "review:github:app#5:c3", "repo": "me/app", "done": true, "doneBy": "dismissed"}"""

spec :: Spec Unit
spec = describe "review to-dos (story #178)" do
  it "AC3: the red count is the bridge's counts.reviews, with words; none at 0 or from an older bridge" do
    let page s = hush (jsonParser s) >>= decodeTodosPage >>= _.counts
    let two = page """{"last": 3, "todos": [], "counts": {"forYou": 0, "reviews": 2, "reviewsBy": {"app#5": 2, "bad": "x"}}}"""
    reviewsBadge two `shouldEqual` Just { n: 2, words: "2 review comments to answer" }
    (two >>= \c -> FO.lookup "app#5" c.reviewsBy) `shouldEqual` Just 2
    (two >>= \c -> FO.lookup "bad" c.reviewsBy) `shouldEqual` Nothing
    reviewsBadge (page """{"last": 3, "todos": [], "counts": {"forYou": 0, "reviews": 1}}""") `shouldEqual` Just { n: 1, words: "1 review comment to answer" }
    reviewsBadge (page """{"last": 3, "todos": [], "counts": {"forYou": 0, "reviews": 0}}""") `shouldEqual` Nothing
    reviewsBadge (page """{"last": 3, "todos": [], "counts": {"forYou": 0}}""") `shouldEqual` Nothing
    reviewsBadge Nothing `shouldEqual` Nothing
  it "AC2: a review row is its own source: the Reviews chip, the Review tag, a link; it ends Answered or Handled" do
    (open <#> _.source) `shouldEqual` Just "review"
    (open <#> isExternal) `shouldEqual` Just true
    (open <#> tagOf) `shouldEqual` Just "Review"
    (open >>= _.url) `shouldEqual` Just "https://github.com/me/app/pull/5#discussion_r1"
    elem Reviews srcs `shouldEqual` true
    srcName Reviews `shouldEqual` "Reviews"
    parseSrc (srcId Reviews) `shouldEqual` Just Reviews
    map _.id (filter (passes noFilter { from = Reviews }) (catMaybes [ open, row """{"id": 1, "title": "Sign in", "kind": "for-you"}""" ])) `shouldEqual` [ 31 ]
    (answered >>= endedChip) `shouldEqual` Just "Answered"
    (handled >>= endedChip) `shouldEqual` Just "Handled"
    let drawn = facts (catMaybes [ open ]) []
    elem "testid=ai.todos.comment.31" drawn `shouldEqual` true
    elem "href=https://github.com/me/app/pull/5#discussion_r1" drawn `shouldEqual` true
    elem "text=Open comment ↗" drawn `shouldEqual` true
  it "AC3: a change with open review rows shows its comments to answer, a button to them; none without" do
    let c = hush (jsonParser """{"id": "app#5", "title": "Add a thing", "state": "open", "url": "https://github.com/me/app/pull/5", "role": "mine"}""") >>= decodeChange
    let facts by = htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "No merge requests tracked.", changes: catMaybes [ c ], checkedAt: Nothing, now: 0.0, filter: "", showEnded: true, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: by, handledBy: FO.empty, diffDrafts: FO.empty })
    let with = facts (FO.singleton "app#5" 2)
    elem "testid=ai.changes.reviews.app#5" with `shouldEqual` true
    elem "text=2 comments to answer" with `shouldEqual` true
    elem "testid=ai.changes.reviews.app#5" (facts FO.empty) `shouldEqual` false
    elem "text=1 comment to answer" (facts (FO.singleton "app#5" 1)) `shouldEqual` true
  it "to-do #1037: a change whose comments are all ticked still has a button to them (handled)" do
    let c = hush (jsonParser """{"id": "app#5", "title": "Add a thing", "state": "open", "url": "https://github.com/me/app/pull/5", "role": "mine"}""") >>= decodeChange
    let factsH h = htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "No merge requests tracked.", changes: catMaybes [ c ], checkedAt: Nothing, now: 0.0, filter: "", showEnded: true, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: FO.empty, handledBy: h, diffDrafts: FO.empty })
    elem "testid=ai.changes.handled.app#5" (factsH (FO.singleton "app#5" 3)) `shouldEqual` true
    elem "text=3 comments handled · see them" (factsH (FO.singleton "app#5" 3)) `shouldEqual` true
    elem "text=1 comment handled · see them" (factsH (FO.singleton "app#5" 1)) `shouldEqual` true
    elem "testid=ai.changes.handled.app#5" (factsH FO.empty) `shouldEqual` false
  it "to-do #989: a change's comments chip opens only that change's reviews; its extra 'comments open' chip and an empty agent caption are not drawn" do
    let other = row """{"id": 34, "title": "dee on app#6: Rename?", "kind": "for-you", "source": "review", "ext": "review:github:app#6:c9", "repo": "me/app", "tag": "Review", "change": "app#6"}"""
    map _.id (filter (passes noFilter { from = Reviews, change = Just "app#5" }) (catMaybes [ open, other ])) `shouldEqual` [ 31 ]
    map _.id (filter (passes noFilter { from = Reviews }) (catMaybes [ open, other ])) `shouldEqual` [ 31, 34 ]
    let c = hush (jsonParser """{"id": "app#5", "title": "Add a thing", "state": "open", "url": "https://gitlab.com/me/app/-/merge_requests/5", "role": "mine", "look": ["comments"], "agentLabel": "  "}""") >>= decodeChange
    let facts by = htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "No merge requests tracked.", changes: catMaybes [ c ], checkedAt: Nothing, now: 0.0, filter: "", showEnded: true, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: by, handledBy: FO.empty, diffDrafts: FO.empty })
    elem "text=comments open" (facts FO.empty) `shouldEqual` true
    elem "text=comments open" (facts (FO.singleton "app#5" 2)) `shouldEqual` false
    elem "testid=ai.changes.look" (facts (FO.singleton "app#5" 2)) `shouldEqual` false
    let c2 = hush (jsonParser """{"id": "app#5", "title": "Add a thing", "state": "open", "role": "mine", "look": ["comments"], "comments": {"open": 1, "total": 1}}""") >>= decodeChange
    elem "text=comments open" (htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "", changes: catMaybes [ c2 ], checkedAt: Nothing, now: 0.0, filter: "", showEnded: true, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: FO.empty, handledBy: FO.empty, diffDrafts: FO.empty })) `shouldEqual` false
    elem "text=agent:   " (facts FO.empty) `shouldEqual` false
  it "to-do #1037: failed checks and conflicts are said once (the facts line), in plain words" do
    let cf = hush (jsonParser """{"id": "app#5", "title": "Add a thing", "state": "open", "role": "mine", "pipeline": "failed", "conflicts": true, "look": ["pipeline", "conflicts"], "approvals": {"have": 1, "need": 2}, "comments": {"open": 2, "total": 5}}""") >>= decodeChange
    let factsF by = htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "No merge requests tracked.", changes: catMaybes [ cf ], checkedAt: Nothing, now: 0.0, filter: "", showEnded: true, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: by, handledBy: FO.empty, diffDrafts: FO.empty })
    elem "text=checks failed" (factsF FO.empty) `shouldEqual` true
    elem "text=conflicts" (factsF FO.empty) `shouldEqual` true
    elem "text=1 of 2 approved" (factsF FO.empty) `shouldEqual` true
    elem "text=2 of 5 comments open" (factsF FO.empty) `shouldEqual` true
    elem "testid=ai.changes.look" (factsF FO.empty) `shouldEqual` false
