-- | #2026: the MR graph from the changes and to-dos (tests/fixtures/mr-graph.json), the lanes' list / graph mode kept in
-- | board.lanes (an old pref loads as lists), the old #/graph route, and `g`.
module Test.MrGraphSpec where

import Prelude

import Bridge.Types.Change (decodeChange, decodeChangesPage)
import Bridge.Types.Todo (decodeTodo, decodeTodosPage)
import Component.BoardHelpers (Pane(..), parseRoute)
import Component.Lanes (Lane(..), decode, encode, graphOn, setGraph)
import Component.Lanes as Lanes
import Component.ChangesHelpers (split, visible)
import Component.GraphPanel (mrBox)
import Component.MrGraph (mentionKey, mentions, mrGraph, namesRef)
import Data.Argonaut.Parser (jsonParser)
import Data.Either (hush)
import Data.Argonaut.Core (Json, toArray, toBoolean, toObject, toString)
import Data.Array (find, length, mapMaybe, (!!))
import Data.Foldable (for_)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Effect.Class (liftEffect)
import Foreign.Object as O
import Graph.Layout as L
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (arr, field, obj, parse, str, strs)
import Utils.Keys (KeyAction(..), keyToAction)

spec :: Spec Unit
spec = describe "MR graph and lane graph mode (#2026)" do
  it "builds every shared fixture case: boxes, arrows, second lines, problems, the lone grid" do
    text <- liftEffect (readTextFile UTF8 "../tests/fixtures/mr-graph.json")
    let cases = mapMaybe obj (arr (fromMaybe O.empty (parse text >>= obj)) "cases")
    length cases `shouldEqual` 4
    for_ cases \c -> do
      let name = fromMaybe "?" (str c "name")
      let g = mrGraph (mapMaybe decodeChange (arr c "changes")) (mapMaybe decodeTodo (arr c "todos"))
      let want = fromMaybe O.empty (field c "expect" >>= obj)
      Tuple name (map _.id g.nodes) `shouldEqual` Tuple name (strs want "nodes")
      Tuple name (map (\e -> Tuple (Tuple e.from e.to) e.problem) g.edges) `shouldEqual` Tuple name (mapMaybe edgeOf (arr want "edges"))
      for_ (O.toUnfoldable (fromMaybe O.empty (field want "sub" >>= toObject)) :: Array (Tuple String Json)) \(Tuple id v) ->
        Tuple (name <> " " <> id) ((find (\n -> n.id == id) g.nodes) >>= _.status) `shouldEqual` Tuple (name <> " " <> id) (toString v)
      for_ (O.toUnfoldable (fromMaybe O.empty (field want "problem" >>= toObject)) :: Array (Tuple String Json)) \(Tuple id v) ->
        Tuple (name <> " " <> id) ((find (\n -> n.id == id) g.nodes) >>= _.problem) `shouldEqual` Tuple (name <> " " <> id) (toString v)
      Tuple name (L.make g 3 0.0).lone `shouldEqual` Tuple name (strs want "lone")
  it "from what a real bridge serves (board/test/fixtures): the seeded stack !41 → !42 → !43 and its to-dos" do
    ct <- liftEffect (readTextFile UTF8 "test/fixtures/changes.json")
    tt <- liftEffect (readTextFile UTF8 "test/fixtures/todos.json")
    let cs = fromMaybe [] (parse ct >>= decodeChangesPage <#> _.changes.items)
    let ts = fromMaybe [] (parse tt >>= decodeTodosPage <#> _.todos.items)
    map (\e -> e.from <> " " <> e.to) (mrGraph cs ts).edges `shouldEqual` [ "c:shop-api!41 c:shop-api!42", "c:shop-api!42 c:shop-api!43", "c:shop-api!43 t10", "c:shop-api!41 t5" ]
  it "his case: to-dos waiting on !69 that name !71 and !38 are To do boxes, each dashed to the MR it names" do
    let cs = mapMaybe (\n -> js ("{\"id\":\"r!" <> n <> "\",\"title\":\"MR " <> n <> "\",\"state\":\"open\",\"ref\":\"!" <> n <> "\",\"repo\":\"r\",\"depth\":0}") >>= decodeChange) [ "69", "38", "68", "71", "72" ]
    let td id title = js ("{\"id\":" <> show id <> ",\"title\":\"" <> title <> "\",\"kind\":\"for-claude\",\"waits\":[{\"change\":\"r!69\"}]}") >>= decodeTodo
    let ts = mapMaybe identity [ td 5 "Should Sam review !71's changes", td 8 "!71: rebase on dev", td 48 "!38: resolve the dev merge conflicts", td 9 "Ship !69 then tell him" ]
    let g = mrGraph cs ts
    -- the solid waits from !69, then each dashed mention; no mention of !69 (already a wait)
    map (\e -> e.from <> " " <> e.to) g.edges `shouldEqual` [ "c:r!69 t5", "c:r!69 t8", "c:r!69 t48", "c:r!69 t9", "c:r!71 t5", "c:r!71 t8", "c:r!38 t48" ]
    map mentionKey (mentions cs ts) `shouldEqual` [ "c:r!71 t5", "c:r!71 t8", "c:r!38 t48" ]
    -- the named MRs join the drawing; only the MRs nothing waits on or names stay in the Other MRs grid
    (L.make g 3 0.0).lone `shouldEqual` [ "c:r!68", "c:r!72" ]
    -- MR boxes and to-do boxes are drawn apart in the MR graph, alike in the to-do graph
    map (\n -> Tuple n.id (mrBox true n)) g.nodes `shouldEqual`
      [ Tuple "c:r!69" "mr-change", Tuple "c:r!38" "mr-change", Tuple "c:r!68" "mr-change", Tuple "c:r!71" "mr-change", Tuple "c:r!72" "mr-change", Tuple "t5" "mr-todo", Tuple "t8" "mr-todo", Tuple "t48" "mr-todo", Tuple "t9" "mr-todo" ]
    map (mrBox false) g.nodes `shouldEqual` map (const "") g.nodes
  it "a mention is a whole ref; one two repos share goes by the to-do's repo; a source change link counts" do
    namesRef "!71" "!71: rebase" `shouldEqual` true
    namesRef "!71" "review !71's diff" `shouldEqual` true
    namesRef "!71" "see !710" `shouldEqual` false
    namesRef "!71" "a!71 b" `shouldEqual` false
    namesRef "!71" "!710 then !71" `shouldEqual` true
    let c repo n = js ("{\"id\":\"" <> repo <> "!" <> n <> "\",\"title\":\"x\",\"state\":\"open\",\"ref\":\"!" <> n <> "\",\"repo\":\"" <> repo <> "\",\"depth\":0}") >>= decodeChange
    let cs = mapMaybe identity [ c "a" "1", c "a" "7", c "b" "7", c "b" "3", c "a" "9" ]
    let t id extra = js ("{\"id\":" <> show id <> ",\"title\":\"fix !7 later\",\"waits\":[{\"change\":\"a!1\"}]" <> extra <> "}") >>= decodeTodo
    -- !7 in two repos: no repo, no edge; repo b: b's !7; a source change link (b!3) adds its own
    map mentionKey (mentions cs (mapMaybe identity [ t 1 "" ])) `shouldEqual` []
    map mentionKey (mentions cs (mapMaybe identity [ t 2 ",\"repo\":\"b\"" ])) `shouldEqual` [ "c:b!7 t2" ]
    map mentionKey (mentions cs (mapMaybe identity [ t 3 ",\"from\":{\"repo\":\"a\",\"change\":\"b!3\"}" ])) `shouldEqual` [ "c:a!7 t3", "c:b!3 t3" ]
    -- a to-do that is not drawn (no wait on a live MR) gets no mention
    map mentionKey (mentions cs (mapMaybe (\j -> js j >>= decodeTodo) [ "{\"id\":4,\"title\":\"!9 soon\"}" ])) `shouldEqual` []
  it "a lane's graph mode is saved in board.lanes; an old pref (no graph key) loads every lane as a list" do
    let old = decode (Just """{"v":1,"order":["chat","agents","todos","mrs"],"hidden":["chat"],"widths":{},"last":null}""")
    old.graph `shouldEqual` []
    graphOn LTodos old `shouldEqual` false
    let l = setGraph LMrs true (setGraph LTodos true old)
    (decode (Just (encode l))).graph `shouldEqual` [ LTodos, LMrs ]
    -- all lists: saved exactly as before (no graph key)
    encode (setGraph LTodos false (setGraph LTodos true old)) `shouldEqual` encode old
    -- Agents and Chat have no graph; unknown or duplicate names are dropped
    (setGraph LAgents true old).graph `shouldEqual` []
    (decode (Just """{"v":1,"order":[],"hidden":[],"widths":{},"last":null,"graph":["agents","mrs","nope","mrs"]}""")).graph `shouldEqual` [ LMrs ]
    (decode (Just """{"v":1,"order":[],"hidden":[],"widths":{},"last":null,"graph":"todos"}""")).graph `shouldEqual` []
    Lanes.defaultLayout.graph `shouldEqual` []
  it "the old #/graph opens the To do lane in graph mode; the lanes' routes are unchanged" do
    parseRoute "graph" `shouldEqual` Just { pane: Todos, graph: true }
    parseRoute "todos" `shouldEqual` Just { pane: Todos, graph: false }
    parseRoute "mrs" `shouldEqual` Just { pane: Changes, graph: false }
    parseRoute "nope" `shouldEqual` Nothing
  it "g switches a lane between list and graph (no Graph tab key)" do
    keyToAction { key: "g", inText: false, mod: false } `shouldEqual` Just GraphKey
    keyToAction { key: "g", inText: true, mod: false } `shouldEqual` Nothing
  it "#149: the list and the graph draw the same changes, merged and closed included, with their state chip" do
    let ch n st title = js ("{\"id\":\"r!" <> n <> "\",\"title\":\"" <> title <> "\",\"state\":\"" <> st <> "\",\"ref\":\"!" <> n <> "\",\"repo\":\"r\",\"depth\":0}") >>= decodeChange
    let cs = mapMaybe identity [ ch "1" "open" "Open one", ch "2" "draft" "Draft two", ch "3" "merged" "Merged three", ch "4" "closed" "Closed four" ]
    let listIds q = (\x -> map _.id (x.live <> x.ended)) (split (visible q true cs))
    let graphIds q = map (\n -> fromMaybe "" n.change) (mrGraph (visible q true cs) []).nodes
    graphIds "" `shouldEqual` listIds ""
    graphIds "" `shouldEqual` [ "r!1", "r!2", "r!3", "r!4" ]
    graphIds "four" `shouldEqual` listIds "four"
    graphIds "four" `shouldEqual` [ "r!4" ]
    map (\n -> n.status) (mrGraph cs []).nodes `shouldEqual` [ Just "!1", Just "!2 · draft", Just "!3 · merged", Just "!4 · closed" ]
  where
  js = hush <<< jsonParser
  edgeOf j = do
    xs <- toArray j
    from <- xs !! 0 >>= toString
    to <- xs !! 1 >>= toString
    p <- xs !! 2 >>= toBoolean
    pure (Tuple (Tuple from to) p)

