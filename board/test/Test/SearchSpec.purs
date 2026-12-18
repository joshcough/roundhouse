-- | Story #326 (AC5): the board's result list. The answer a real bridge served (board/test/fixtures/search.json, written
-- | by board/tools/fixtures.mjs from the seeded bridge) decodes; the list is the groups in the bridge's order, each
-- | heading then its hits, numbered across the whole list; the marked words; the route's query as the relay takes it;
-- | the keys.
module Test.SearchSpec where

import Prelude

import Component.Search (Answer, Hit, ListRow(..), decodeSearch, groupTitle, hitKeys, listOf, moveSel, pathMax, queryPath, inTitle, resultsLine, segments, titleSegments)
import Data.Argonaut.Core (jsonNull)
import Data.Array (head, length, mapMaybe, replicate)
import Data.Maybe (Maybe(..))
import Data.String (joinWith, toLower)
import Data.String.CodeUnits as CU
import Data.String.Regex (test)
import Data.String.Regex.Flags (noFlags)
import Data.String.Regex.Unsafe (unsafeRegex)
import Data.Tuple (Tuple(..))
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)
import Utils.Keys (KeyAction(..), keyToAction)

hit :: String -> String -> String -> Array (Tuple Int Int) -> Hit
hit key field text marks = { key, t: 1.0, title: "T", sub: "", field, text, marks }

answer :: Answer
answer =
  { groups:
      [ { kind: "chat", total: 143, hits: [ hit "note:9" "text" "a" [], hit "msg:2" "text" "b" [] ] }
      , { kind: "todos", total: 1, hits: [ hit "todo:4" "title" "c" [] ] }
      ]
  }

spec :: Spec Unit
spec = describe "search (story #326)" do
  it "decodes the answer a real bridge served: groups in its order, hits newest first, marks on the matched word" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/search.json")
    case parse t >>= decodeSearch of
      Nothing -> fail "search.json did not decode"
      Just a -> do
        map _.kind a.groups `shouldEqual` [ "chat", "todos", "workers" ]
        map (\g -> Tuple g.total (length g.hits)) a.groups `shouldEqual` [ Tuple 3 3, Tuple 6 6, Tuple 2 2 ]
        let marked = mapMaybe (\h -> map (\(Tuple s n) -> toLower (CU.slice s (s + n) h.text)) (head h.marks)) (a.groups >>= _.hits)
        marked `shouldEqual` replicate 11 "build"
        hitKeys a `shouldEqual` [ "note:4", "note:3", "note:1", "todo:13", "todo:12", "todo:4", "todo:3", "todo:2", "todo:1", "agent:w2", "agent:w1" ]
  it "a bad answer is nothing; a group with no hits is left out" do
    decodeSearch jsonNull `shouldEqual` Nothing
    (parse "{\"groups\":[{\"kind\":\"chat\",\"total\":0,\"hits\":[]}]}" >>= decodeSearch) `shouldEqual` Just { groups: [] }
  it "the list: each group's heading then its hits, numbered across the list; a cut group says how many of how many" do
    listOf "PRs" answer `shouldEqual`
      [ Heading "chat" "Chat \x00b7 2 of 143", Item 0 (hit "note:9" "text" "a" []), Item 1 (hit "msg:2" "text" "b" [])
      , Heading "todos" "To do \x00b7 1", Item 2 (hit "todo:4" "title" "c" [])
      ]
    map (groupTitle "PRs") answer.groups `shouldEqual` [ "Chat \x00b7 2 of 143", "To do \x00b7 1" ]
    hitKeys answer `shouldEqual` [ "note:9", "msg:2", "todo:4" ]
    resultsLine (Just answer) `shouldEqual` "144 results: the newest 20 of each kind. Add a word to narrow it."
    resultsLine (Just { groups: [ { kind: "todos", total: 1, hits: [ hit "todo:4" "title" "c" [] ] } ] }) `shouldEqual` "1 result"
  it "Up and Down stay on the list" do
    [ moveSel 3 1 0, moveSel 3 1 2, moveSel 3 (-1) 0, moveSel 0 1 0 ] `shouldEqual` [ 1, 2, 0, 0 ]
  it "the marked runs: at the start, in the middle, at the end, side by side, past the end" do
    let s xs = map (\x -> (if x.hit then "[" else "") <> x.text <> (if x.hit then "]" else "")) xs
    joinWith "" (s (segments "build the build" [ Tuple 0 5, Tuple 10 5 ])) `shouldEqual` "[build] the [build]"
    joinWith "" (s (segments "a piano b" [ Tuple 2 5 ])) `shouldEqual` "a [piano] b"
    joinWith "" (s (segments "abcd" [ Tuple 0 2, Tuple 2 2 ])) `shouldEqual` "[ab][cd]"
    joinWith "" (s (segments "abc" [ Tuple 1 9 ])) `shouldEqual` "a[bc]"
    joinWith "" (s (segments "abc" [ Tuple 2 1, Tuple 0 1 ])) `shouldEqual` "ab[c]"
  it "a hit on its own name marks the name (a to-do's number sits inside its title)" do
    let s xs = joinWith "" (map (\x -> (if x.hit then "[" else "") <> x.text <> (if x.hit then "]" else "")) xs)
    s (titleSegments { key: "todo:8", t: 1.0, title: "#8 Fix it", sub: "", field: "id", text: "#8", marks: [ Tuple 0 2 ] }) `shouldEqual` "[#8] Fix it"
    s (titleSegments { key: "todo:8", t: 1.0, title: "#8 Fix it", sub: "", field: "title", text: "Fix it", marks: [ Tuple 0 3 ] }) `shouldEqual` "#8 [Fix] it"
    s (titleSegments { key: "agent:w1", t: 1.0, title: "Piano", sub: "", field: "brief", text: "piano build", marks: [ Tuple 0 5 ] }) `shouldEqual` "Piano"
    -- code review 2: a name-field snippet that is not in the title (cut, or an MR's id) leaves the title plain and the snippet shows
    s (titleSegments { key: "change:x", t: 1.0, title: "Fix relay", sub: "", field: "changeId", text: "github:o/r#1", marks: [ Tuple 7 8 ] }) `shouldEqual` "Fix relay"
    inTitle { key: "todo:9", t: 1.0, title: "#9 Short", sub: "", field: "title", text: "\x2026a long cut name", marks: [] } `shouldEqual` Nothing
    inTitle { key: "todo:8", t: 1.0, title: "#8 Fix it", sub: "", field: "title", text: "Fix it", marks: [] } `shouldEqual` Just 3
  it "the query as the app and the relay take it (review 1): ! ' ( ) * escaped, the path at most 1000 characters" do
    queryPath "!41 don't (x)* café" `shouldEqual` "../v1/board/search?q=%2141%20don%27t%20%28x%29%2A%20caf%C3%A9"
    let rule = unsafeRegex "^[A-Za-z0-9._~%&=+:,-]*$" noFlags
    test rule (CU.drop (CU.length "../v1/board/search?") (queryPath "a!'()* b/?#&=\"<>")) `shouldEqual` true
    let long = queryPath (joinWith "" (replicate 400 "é"))
    (CU.length long <= pathMax) `shouldEqual` true
    (CU.length long > pathMax - 10) `shouldEqual` true
  it "keys: / opens search, Shift+f filters, neither while typing" do
    keyToAction { key: "/", inText: false, mod: false } `shouldEqual` Just Search
    keyToAction { key: "F", inText: false, mod: false } `shouldEqual` Just Filter
    keyToAction { key: "/", inText: true, mod: false } `shouldEqual` Nothing
    keyToAction { key: "Escape", inText: true, mod: false } `shouldEqual` Just Escape
