-- | Every route the board reads, as a real bridge answered it (board/tools/fixtures.mjs), decodes with nothing skipped.
module Test.FixturesSpec where

import Prelude

import Bridge.Types.Agent (decodeAgentsPage)
import Bridge.Types.Change (decodeChangesPage)
import Bridge.Types.Graph (decodeGraph)
import Bridge.Types.Status (decodeStatus)
import Bridge.Types.Thread (ThreadRow(..), decodeThread)
import Bridge.Types.Todo (decodeTodosPage)
import Data.Argonaut.Core (Json, jsonNull)
import Component.ChangesHelpers (fixErrorCleared, fixErrorFor, fixSendOk, groupHeader, groups, hiddenText, keptText, notSetUp, sourceLine, split, staleMs)
import Data.Tuple (Tuple(..))
import Component.ChatHelpers (noteImages)
import Data.Array (filter, find, length)
import Data.Maybe (Maybe(..), isJust)
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Utils.Json (parse)

load :: String -> Aff Json
load name = do
  t <- liftEffect (readTextFile UTF8 ("test/fixtures/" <> name <> ".json"))
  case parse t of
    Just j -> pure j
    Nothing -> fail (name <> ".json is not JSON") *> pure jsonNull

spec :: Spec Unit
spec = describe "fixtures from a real bridge" do
  it "agents" do
    j <- load "agents"
    case decodeAgentsPage j of
      Just p -> do
        length p.agents.items `shouldEqual` 5
        p.agents.skipped `shouldEqual` 0
        let w1 = find (\a -> a.id == "w1") p.agents.items
        let w3 = find (\a -> a.id == "w3") p.agents.items
        (map (\a -> map _.fromMain a.messages) w1) `shouldEqual` Just [ true, false ]
        (map (\a -> a.brief) w1) `shouldEqual` Just "Build and sign the Piano app for the store."
        (map (\a -> length a.images) w3) `shouldEqual` Just 1
        (isJust (w3 >>= _.report)) `shouldEqual` true
      Nothing -> fail "agents did not decode"
  it "todos" do
    j <- load "todos"
    case decodeTodosPage j of
      Just p -> do
        length p.todos.items `shouldEqual` 13
        p.todos.skipped `shouldEqual` 0
        isJust p.changes `shouldEqual` true
        -- #1999: where each row came from; #2000: its links (the branch's change linked by the bridge)
        let row n = find (\t -> t.id == n) p.todos.items
        (row 2 >>= _.from <#> \f -> [ f.agent, f.label, f.repo, f.branch, f.worktree ]) `shouldEqual` Just [ Just "w1", Just "Piano store build", Just "piano-app", Just "store-build", Just "/Users/me/work/wt/piano-store" ]
        (row 2 >>= _.from <#> _.commits) `shouldEqual` Just [ "4f2a9c1" ]
        (row 1 >>= _.from >>= _.msg) `shouldEqual` Just 1890
        (row 5 >>= _.from >>= _.change) `shouldEqual` Just "shop-api!41"
        (row 9 <#> \t -> [ t.noDetail, isJust t.detail ]) `shouldEqual` Just [ true, false ]
        (row 1 >>= _.detail <#> \d -> d /= "") `shouldEqual` Just true
        (row 10 <#> _.closesOnChanges) `shouldEqual` Just [ "shop-api!43" ] -- #2026: the MR graph's closes-on arrow
        -- docs/plans/2026-12-11-todo-questions.md: the seeded question card is a To do row with its options
        (row 11 <#> \t -> [ t.source, t.kind ]) `shouldEqual` Just [ "question", "for-you" ]
        ((row 11 >>= _.ask) /= Nothing) `shouldEqual` true
        (row 11 <#> \t -> t.options /= []) `shouldEqual` Just true
        -- docs/plans/2026-12-11-question-expiry.md: a note question with its expiry and default; one Claude closed itself
        (row 12 <#> \t -> [ t.qDefault, t.outcome ]) `shouldEqual` Just [ Just "tomorrow morning", Nothing ]
        ((row 12 >>= _.expiresAt) /= Nothing) `shouldEqual` true
        ((row 11 >>= _.expiresAt) /= Nothing) `shouldEqual` true
        (row 13 <#> \t -> [ t.outcome, t.doneNote ]) `shouldEqual` Just [ Just "decided by Claude", Just "Claude decided: kept one icon; the dark one can follow" ]
      Nothing -> fail "todos did not decode"
  it "changes" do
    j <- load "changes"
    case decodeChangesPage j of
      Just p -> do
        length p.changes.items `shouldEqual` 8
        p.changes.skipped `shouldEqual` 0
        -- #1997: every served row has a role; his own first, then the one to review, then the watched one
        map (\c -> c.id <> ":" <> c.role) p.changes.items `shouldEqual` [ "shop-api!41:mine", "shop-api!42:mine", "shop-api!43:mine", "old-tool!3:mine", "lib-core#7:review", "infra#5:watch", "shop-api!38:mine", "shop-api!39:mine" ]
        map (\g -> g.role <> ":" <> show (length g.rows)) (groups (split p.changes.items).live) `shouldEqual` [ "mine:4", "review:1", "watch:1" ]
        -- #1998: the seed ignores old-tool: !2 was swept (counted), !3 is kept by the coordinator's pin
        p.hidden `shouldEqual` { repo: 1, age: 0 }
        hiddenText p.hidden `shouldEqual` Just "1 not shown: 1 ignored"
        hiddenText { repo: 2, age: 1 } `shouldEqual` Just "3 not shown: 2 ignored, 1 old"
        hiddenText { repo: 0, age: 0 } `shouldEqual` Nothing
        -- #2021: where the rows come from: the forge from their links, how many repos, when the poll last wrote; none ever: not set up
        let t = 1796954153952.0
        (sourceLine (Just t) (t + 120000.0) p.changes.items).text `shouldEqual` "git.example · 4 repos · checked 2m ago"
        (sourceLine (Just t) (t + staleMs + 1000.0) p.changes.items).stale `shouldEqual` true
        (sourceLine (Just t) (t + 5000.0) (map (\c -> c { url = Just ("https://github.com/example-org/" <> c.id) }) p.changes.items)).text `shouldEqual` "GitHub · 4 repos · checked 5 s ago"
        (sourceLine (Just t) (t + 5000.0) [ ]).text `shouldEqual` "checked 5 s ago"
        sourceLine Nothing t p.changes.items `shouldEqual` { text: notSetUp, setUp: false, stale: false }
        map (keptText p.changes.items) (find (\c -> c.id == "old-tool!3") p.changes.items) `shouldEqual` Just (Just "kept: pinned")
        map (keptText p.changes.items) (find (\c -> c.id == "shop-api!41") p.changes.items) `shouldEqual` Just Nothing
        map (groupHeader p.reviewName) [ "mine", "review", "watch" ] `shouldEqual` [ Nothing, Just "To review", Just "Watching" ]
        groupHeader (Just "Asked of me") "review" `shouldEqual` Just "Asked of me"
        -- #2006: "Fix it": the id and the reason only, his own live rows only
        map (\c -> Tuple c.id (c.fix)) p.changes.items `shouldEqual`
          [ Tuple "shop-api!41" (Just "Fix change shop-api!41: 2 new comments")
          , Tuple "shop-api!42" (Just "Fix change shop-api!42: pipeline failed")
          , Tuple "shop-api!43" Nothing
          , Tuple "old-tool!3" Nothing
          , Tuple "lib-core#7" Nothing
          , Tuple "infra#5" Nothing
          , Tuple "shop-api!38" Nothing
          , Tuple "shop-api!39" Nothing
          ]
        -- code review of #2006: Send counts once, for the row whose question is open and that is not already sending
        map (\t -> fixSendOk t.asking t.sending "shop-api!41")
          [ { asking: Just "shop-api!41", sending: [] }
          , { asking: Nothing, sending: [] }
          , { asking: Just "shop-api!42", sending: [] }
          , { asking: Just "shop-api!41", sending: [ "shop-api!41" ] }
          , { asking: Just "shop-api!41", sending: [ "shop-api!42" ] }
          ]
          `shouldEqual` [ true, false, false, false, true ]
        -- should-fix 5 (#2006 review): "not sent" shows on the row that failed only; asking or sending on another row keeps it
        let err = Just { id: "shop-api!42", text: "the bridge is not answering" }
        map (fixErrorFor err) [ "shop-api!41", "shop-api!42" ] `shouldEqual` [ Nothing, Just "the bridge is not answering" ]
        fixErrorCleared "shop-api!41" err `shouldEqual` err
        fixErrorCleared "shop-api!42" err `shouldEqual` Nothing
        (map _.author (find (\c -> c.id == "lib-core#7") p.changes.items)) `shouldEqual` Just (Just "dana")
      Nothing -> fail "changes did not decode"
  it "graph" do
    j <- load "graph"
    case decodeGraph j of
      Just g -> length g.nodes `shouldEqual` 13 -- 12 + the seeded note question (question-expiry)
      Nothing -> fail "graph did not decode"
  it "status: the seeded question card decodes with its options" do
    j <- load "status"
    case decodeStatus j of
      Just st -> do
        map _.id st.cards `shouldEqual` [ "seed-question-1" ]
        map (map (map _.label <<< _.options) <<< _.questions) st.cards `shouldEqual` [ [ [ "Moon", "Keys" ] ] ]
        st.holds `shouldEqual` []
      Nothing -> fail "status did not decode"
  it "thread: the board's own message carries device board" do
    j <- load "thread"
    case decodeThread j of
      Just th -> do
        length th.rows.items `shouldEqual` 6 -- + the note with the questions (question-expiry)
        th.rows.skipped `shouldEqual` 0
        length (filter fromBoard th.rows.items) `shouldEqual` 1
        length (noteImages th.rows.items) `shouldEqual` 1
      Nothing -> fail "thread did not decode"
  where
  fromBoard = case _ of
    Msg m -> m.device == Just "board"
    _ -> false
