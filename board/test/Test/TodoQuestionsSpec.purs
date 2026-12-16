-- | Questions in the To do lane (docs/plans/2026-12-11-todo-questions.md): a "question" row decodes with its card and
-- | options, has its own tag and From chip, is not a Quick row, and is counted under For you.
module Test.TodoQuestionsSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo, isCardQuestion, isExternal)
import Component.TodosHelpers (Src(..), Tab(..), followUpLine, parseSrc, passes, optionsClickable, pickTarget, optionLabel, isRecommended, recommendedChip, questionStatus, questionStatusClass, questionTimes, readyCount, srcId, tagClass, tagOf)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (catMaybes, filter)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

row :: String -> Maybe Todo
row s = hush (jsonParser s) >>= decodeTodo

rows :: Array Todo
rows = catMaybes
  [ row """{"id": 1, "title": "Sign in", "kind": "for-you"}"""
  , row """{"id": 2, "title": "Which branch?", "kind": "for-you", "source": "question", "ext": "question:ask:card-aaaaaa", "ask": "card-aaaaaa", "options": ["main", "release"], "app": "chat"}"""
  , row """{"id": 3, "title": "ship it?", "kind": "for-you", "source": "question", "ext": "question:note:7:0", "note": 7}"""
  , row """{"id": 4, "title": "Fix login", "kind": "for-you", "source": "issue", "ext": "issue:github:o/r#12", "repo": "o/r"}"""
  ]

ids :: Array Todo -> Array Int
ids = map _.id

spec :: Spec Unit
spec = describe "to-do questions" do
  -- to-do #1052: an answered question never just disappears: its follow-up row stays under Questions, linked both ways
  it "an answered question's follow-up stays under Questions, and the two rows name each other" do
    let
      fu = catMaybes
        [ row """{"id": 20, "title": "Doing: yes", "kind": "for-claude", "tab": "forClaude", "tag": "Follow-up", "followUpOf": {"todo": 3, "title": "ship it?", "answer": "yes", "for": "claude"}}"""
        , row """{"id": 3, "title": "ship it?", "kind": "for-you", "source": "question", "note": 7, "done": true, "outcome": "answered", "followUp": {"todo": 20, "title": "Doing: yes", "answer": "yes", "done": false, "for": "claude"}}"""
        , row """{"id": 4, "title": "ship it?", "kind": "for-you", "source": "question", "note": 7, "done": true, "followUp": {"todo": 21, "title": "Done: no", "answer": "no", "done": true}}"""
        , row """{"id": 1, "title": "Sign in", "kind": "for-you"}"""
        , row """{"id": 22, "title": "Your step: narrow it", "kind": "for-you", "tag": "Follow-up", "followUpOf": {"todo": 5, "title": "Narrow it?", "answer": "narrow it", "for": "you"}}"""
        , row """{"id": 5, "title": "Narrow it?", "kind": "for-you", "source": "question", "done": true, "followUp": {"todo": 22, "title": "Your step: narrow it", "answer": "narrow it", "done": false, "for": "you"}}"""
        , row """{"id": 21, "title": "Done: no", "kind": "for-claude", "done": true, "tag": "Follow-up", "followUpOf": {"todo": 4, "title": "ship it?", "answer": "no"}}"""
        ]
    ids (filter (passes { from: Questions, repo: Nothing, change: Nothing }) fu) `shouldEqual` [ 20, 3, 4, 22, 5, 21 ]
    ids (filter (passes { from: Quick, repo: Nothing, change: Nothing }) fu) `shouldEqual` [ 20, 1, 22, 21 ]
    map tagOf fu `shouldEqual` [ "Follow-up", "Question", "Question", "Quick", "Follow-up", "Question", "Follow-up" ]
    map tagClass fu `shouldEqual` [ "src-question", "src-question", "src-question", "src-quick", "src-question", "src-question", "src-question" ]
    map followUpLine fu `shouldEqual`
      [ Just { lead: "Your answer \x201Cyes\x201D to", link: "#3 ship it?", target: 3, done: false, hint: "Closes when Claude's work lands, or by hand." }
      , Just { lead: "Claude is doing:", link: "#20 yes", target: 20, done: false, hint: "" }
      , Just { lead: "Done:", link: "#21 no", target: 21, done: true, hint: "" }
      , Nothing
      , Just { lead: "Your answer \x201Cnarrow it\x201D to", link: "#5 Narrow it?", target: 5, done: false, hint: "Closes when you tick it." }
      , Just { lead: "Waiting on you:", link: "#22 narrow it", target: 22, done: false, hint: "" }
      , Just { lead: "Finished. Your answer \x201Cno\x201D to", link: "#4 ship it?", target: 4, done: true, hint: "" }
      ]
  it "decodes a question row: its card and options; a card row has no tick box, a note row keeps one" do
    map _.source rows `shouldEqual` [ "quick", "question", "question", "issue" ]
    map _.ask rows `shouldEqual` [ Nothing, Just "card-aaaaaa", Nothing, Nothing ]
    map _.options rows `shouldEqual` [ [], [ "main", "release" ], [], [] ]
    map isCardQuestion rows `shouldEqual` [ false, true, false, false ]
    map isExternal rows `shouldEqual` [ false, false, false, true ]
    map tagOf rows `shouldEqual` [ "Quick", "Question", "Question", "Issue" ]
    map tagClass rows `shouldEqual` [ "src-quick", "src-question", "src-question", "src-issue" ]
  it "the Questions chip picks them; Quick leaves them out; For you counts them" do
    ids (filter (passes { from: Questions, repo: Nothing, change: Nothing }) rows) `shouldEqual` [ 2, 3 ]
    ids (filter (passes { from: Quick, repo: Nothing, change: Nothing }) rows) `shouldEqual` [ 1 ]
    readyCount ForYou rows `shouldEqual` 4
    readyCount ForYou (filter (passes { from: Questions, repo: Nothing, change: Nothing }) rows) `shouldEqual` 2
    parseSrc (srcId Questions) `shouldEqual` Just Questions
  it "a done question row has a status chip from its outcome; an open one and other rows have none" do
    let
      done = catMaybes
        [ row """{"id": 5, "title": "Which branch?", "kind": "for-you", "source": "question", "ask": "card-aaaaaa", "done": true, "outcome": "answered", "doneNote": "Answered: main"}"""
        , row """{"id": 6, "title": "Which icon?", "kind": "for-you", "source": "question", "ask": "card-bbbbbb", "done": true, "outcome": "timed out", "doneNote": "Timed out, unanswered: Claude went on with its own default"}"""
        , row """{"id": 7, "title": "ok?", "kind": "for-you", "source": "question", "ask": "card-cccccc", "done": true, "outcome": "withdrawn"}"""
        , row """{"id": 8, "title": "ship it?", "kind": "for-you", "source": "question", "note": 7, "done": true}"""
        , row """{"id": 9, "title": "Sign in", "kind": "for-you", "done": true, "outcome": "answered"}"""
        , row """{"id": 10, "title": "Old card", "kind": "for-you", "source": "question", "ask": "card-dddddd", "done": true, "doneNote": "answered"}"""
        ]
    map questionStatus done `shouldEqual` [ Just "Answered", Just "Timed out", Just "Withdrawn", Just "Done", Nothing, Just "Answered" ]
    map _.doneNote done `shouldEqual` [ Just "Answered: main", Just "Timed out, unanswered: Claude went on with its own default", Nothing, Nothing, Nothing, Just "answered" ]
    map questionStatus rows `shouldEqual` [ Nothing, Nothing, Nothing, Nothing ]
  -- docs/plans/2026-12-11-question-expiry.md: times on the row, the default, and "Claude decided"
  it "a question row shows when it was asked and, while open, when it expires and the default" do
    let
      now = 1796983680000.0 -- 10:08 UTC, Dec 11
      q = catMaybes
        [ row """{"id": 11, "title": "Merge now?", "kind": "for-you", "source": "question", "note": 7, "created": 1796977200000, "expiresAt": 1796984400000, "default": "wait"}"""
        , row """{"id": 12, "title": "Ship?", "kind": "for-you", "source": "question", "note": 7, "created": 1796977200000, "expiresAt": 1796984400000}"""
        , row """{"id": 13, "title": "Which branch?", "kind": "for-you", "source": "question", "ask": "card-aaaaaa", "created": 1796977200000, "expiresAt": 1796984400000}"""
        , row """{"id": 14, "title": "Old one", "kind": "for-you", "source": "question", "note": 6, "created": 1796943900000}"""
        , row """{"id": 15, "title": "Merge now?", "kind": "for-you", "source": "question", "note": 7, "created": 1796977200000, "expiresAt": 1796984400000, "default": "wait", "done": true, "outcome": "timed out"}"""
        , row """{"id": 16, "title": "Sign in", "kind": "for-you", "created": 1796977200000}"""
        ]
    map _.qDefault q `shouldEqual` [ Just "wait", Nothing, Nothing, Nothing, Just "wait", Nothing ]
    map (map _.text <<< questionTimes 0.0 now) q `shouldEqual`
      [ Just "asked 8:20 AM · expires 10:20 AM · default: wait"
      , Just "asked 8:20 AM · expires 10:20 AM · default: Claude's pick"
      , Just "asked 8:20 AM · expires 10:20 AM"
      , Just "asked Yesterday 11:05 PM"
      , Just "asked 8:20 AM"
      , Nothing
      ]
    map (map _.tip <<< questionTimes 0.0 now) (catMaybes [ row """{"id": 11, "title": "x", "kind": "for-you", "source": "question", "note": 7, "created": 1796977200000, "expiresAt": 1796984400000}""" ])
      `shouldEqual` [ Just "asked 1h 48m ago · expires in 12m" ]
    map (map _.tip <<< questionTimes 0.0 (1796984400000.0 + 300000.0)) (catMaybes [ row """{"id": 11, "title": "x", "kind": "for-you", "source": "question", "note": 7, "created": 1796977200000, "expiresAt": 1796984400000}""" ])
      `shouldEqual` [ Just "asked 2h 05m ago · expired 5m ago" ]
  it "a question Claude closed itself has the orange 'Claude decided' chip, never 'Answered'" do
    let
      d = catMaybes [ row """{"id": 17, "title": "Which icon?", "kind": "for-you", "source": "question", "note": 7, "done": true, "outcome": "decided by Claude", "doneNote": "Claude decided: went with blue"}""" ]
    map questionStatus d `shouldEqual` [ Just "Claude decided" ]
    map questionStatusClass [ "Claude decided", "Answered", "Done", "Ticked", "Timed out" ] `shouldEqual` [ "q-claude", "q-ok", "q-ok", "q-ok", "q-miss" ]
  it "options are buttons on an open note row with options, and on a card row only when its card answers in one tap; Submit re-checks the row" do
    let
      q = catMaybes
        [ row """{"id": 21, "title": "Merge? Options: now | wait", "kind": "for-you", "source": "question", "note": 7, "options": ["now", "wait"]}"""
        , row """{"id": 22, "title": "Which branch?", "kind": "for-you", "source": "question", "ask": "card-aaaaaa", "options": ["main", "release"]}"""
        , row """{"id": 23, "title": "Ship?", "kind": "for-you", "source": "question", "note": 7}"""
        , row """{"id": 24, "title": "Merge?", "kind": "for-you", "source": "question", "note": 7, "options": ["now", "wait"], "done": true}"""
        , row """{"id": 25, "title": "Sign in", "kind": "for-you", "options": ["a", "b"]}"""
        ]
    map (optionsClickable [ "card-aaaaaa" ]) q `shouldEqual` [ true, true, false, false, false ]
    map (optionsClickable []) q `shouldEqual` [ true, false, false, false, false ]
    map _.id (pickTarget [] q { id: 21, option: "wait" }) `shouldEqual` Just 21
    map _.id (pickTarget [] q { id: 21, option: "later" }) `shouldEqual` Nothing -- not one of its options
    map _.id (pickTarget [] q { id: 24, option: "wait" }) `shouldEqual` Nothing -- answered meanwhile
    map _.id (pickTarget [] q { id: 22, option: "main" }) `shouldEqual` Nothing -- its card is not held (or not one tap)
    map _.id (pickTarget [] q { id: 99, option: "now" }) `shouldEqual` Nothing -- gone
  -- to-do #242: Claude's pick, badged on the option and in the row summary
  it "a question row decodes Claude's recommended option; the badge marks that option and the summary names it" do
    let
      q = catMaybes
        [ row """{"id": 31, "title": "Which fix?", "kind": "for-you", "source": "question", "note": 7, "options": ["refresh token", "retry loop"], "recommended": "refresh token", "default": "retry loop"}"""
        , row """{"id": 32, "title": "Which branch?", "kind": "for-you", "source": "question", "ask": "card-aaaaaa", "options": ["main (Recommended)", "release"], "recommended": "main (Recommended)"}"""
        , row """{"id": 33, "title": "Ship?", "kind": "for-you", "source": "question", "note": 7, "options": ["now", "wait"]}"""
        , row """{"id": 34, "title": "Which fix?", "kind": "for-you", "source": "question", "note": 7, "options": ["a", "b"], "recommended": "a", "done": true}"""
        , row """{"id": 35, "title": "Sign in", "kind": "for-you", "recommended": "x"}"""
        ]
    map _.recommended q `shouldEqual` [ Just "refresh token", Just "main (Recommended)", Nothing, Just "a", Just "x" ]
    map (\t -> filter (isRecommended t) t.options) q `shouldEqual` [ [ "refresh token" ], [ "main (Recommended)" ], [], [ "a" ], [] ]
    map recommendedChip q `shouldEqual` [ Just { text: "Recommended: refresh token", rec: true }, Just { text: "Recommended: main", rec: true }, Nothing, Nothing, Nothing ]
  it "a question with no pick shows Claude's reason where the badge would go; a pick wins; a done row shows neither" do
    let
      q = catMaybes
        [ row """{"id": 41, "title": "Colour?", "kind": "for-you", "source": "question", "note": 7, "options": ["red", "blue"], "noRecommendation": "it is his taste"}"""
        , row """{"id": 42, "title": "Colour?", "kind": "for-you", "source": "question", "note": 7, "options": ["red", "blue"], "recommended": "red", "noRecommendation": "x"}"""
        , row """{"id": 43, "title": "Colour?", "kind": "for-you", "source": "question", "note": 7, "options": ["red", "blue"], "noRecommendation": "taste", "done": true}"""
        ]
    map _.noRecommendation q `shouldEqual` [ Just "it is his taste", Just "x", Just "taste" ]
    map recommendedChip q `shouldEqual` [ Just { text: "No recommendation: it is his taste", rec: false }, Just { text: "Recommended: red", rec: true }, Nothing ]
    map (\t -> filter (isRecommended t) t.options) q `shouldEqual` [ [], [ "red" ], [] ]
  it "an option is drawn without a trailing (recommended) marker, any case; what a tap sends stays the served option" do
    map optionLabel [ "main (Recommended)", "blue (recommended)", "go  (RECOMMENDED)", "plain", "(recommended)", "recommended" ]
      `shouldEqual` [ "main", "blue", "go", "plain", "(recommended)", "recommended" ]
    let q = catMaybes [ row """{"id": 36, "title": "Merge?", "kind": "for-you", "source": "question", "note": 7, "options": ["now", "wait"], "recommended": "now"}""" ]
    map _.id (pickTarget [] q { id: 36, option: "now" }) `shouldEqual` Just 36
