-- | docs/plans/2026-12-10-jira.md: the board's Jira lane: the fixture decodes, a status list groups in category order,
-- | the chips and counts, the lane offered only with Jira data, a layout that never showed Jira saved exactly as before,
-- | Jira's place and state round trip under its own key, and Jira-tagged To do rows.
module Test.JiraSpec where

import Prelude

import Bridge.Types.Jira (decodeJiraPage)
import Bridge.Types.Todo (decodeTodo)
import Component.BoardHelpers (Pane(..), boardView)
import Component.JiraHelpers (applyPage, availableLanes, countText, errorWords, filterRows, jiraDue, jiraPath, listChips, noJira, pickedLists, safeLink, statusGroups)
import Component.Lanes (Dir(..), Lane(..), allLanes, decode, defaultLayout, encode, hide, jiraShown, lanes, move, onScreen, showLane)
import Component.TodosHelpers (Src(..), passes, tagClass, tagOf)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (index, length)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Tuple (Tuple(..))
import Effect.Class (liftEffect)
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)

spec :: Spec Unit
spec = describe "Jira (the lane, its lists, the To do tag)" do
  it "decodes the fixture: lists, rows, total, error, group" do
    text <- liftEffect (readTextFile UTF8 "test/fixtures/jira.json")
    case hush (jsonParser text) >>= decodeJiraPage of
      Nothing -> fail "the fixture did not decode"
      Just p -> do
        p.configured `shouldEqual` true
        p.last `shouldEqual` 4
        p.host `shouldEqual` Just "acme.atlassian.net"
        map _.name p.lists `shouldEqual` [ "Assigned to me", "Ready stories", "Sprint", "Blocked" ]
        map _.group p.lists `shouldEqual` [ false, false, true, false ]
        map (length <<< _.rows) p.lists `shouldEqual` [ 2, 2, 4, 0 ]
        map _.error p.lists `shouldEqual` [ Nothing, Nothing, Nothing, Just "HTTP 400: Field 'status' value Blocked does not exist" ]
        map countText p.lists `shouldEqual` [ "2", "2 of 57", "4", "0" ]
        let sprint = fromMaybe [] (_.rows <$> pickedLists (Just "Sprint") p.lists `index0` 0)
        map (\g -> Tuple g.status (length g.rows)) (statusGroups sprint) `shouldEqual` [ Tuple "To Do" 1, Tuple "In Progress" 1, Tuple "In Review" 1, Tuple "Done" 1 ]
        map _.key (filterRows "sam" sprint) `shouldEqual` [ "ABC-33" ]
        map _.key (filterRows "abc-4" sprint) `shouldEqual` [ "ABC-40" ]
        map _.key (filterRows "in progress" sprint) `shouldEqual` [ "ABC-12" ]
        listChips p.lists `shouldEqual` [ Nothing, Just "Assigned to me", Just "Ready stories", Just "Sprint", Just "Blocked" ]
        length (pickedLists Nothing p.lists) `shouldEqual` 4
        length (pickedLists (Just "Gone") p.lists) `shouldEqual` 4
        -- the unchanged answer keeps the lists; a configured:false answer drops them
        let st = applyPage 10.0 p noJira
        st.configured `shouldEqual` true
        jiraPath st `shouldEqual` "../v1/jira?since=4"
        (applyPage 20.0 (p { unchanged = true, lists = [] }) st).lists `shouldEqual` st.lists
        (applyPage 20.0 (p { configured = false, lists = [] }) st).configured `shouldEqual` false
  it "groups by category (new, indeterminate, done, unknown), then by first appearance" do
    let r k s c = { key: k, summary: "", status: s, cat: c, assignee: Nothing, kind: Nothing, url: Nothing }
    let rows = [ r "A-1" "Done" "done", r "A-2" "Review" "indeterminate", r "A-3" "Odd" "", r "A-4" "Doing" "indeterminate", r "A-5" "Backlog" "new", r "A-6" "Review" "indeterminate" ]
    map (\g -> Tuple g.status (map _.key g.rows)) (statusGroups rows) `shouldEqual`
      [ Tuple "Backlog" [ "A-5" ], Tuple "Review" [ "A-2", "A-6" ], Tuple "Doing" [ "A-4" ], Tuple "Done" [ "A-1" ], Tuple "Odd" [ "A-3" ] ]
    countText { name: "x", jql: "", group: false, rows: [ r "A-1" "x" "" ], total: Nothing, more: true, error: Nothing, at: Nothing } `shouldEqual` "1+"
  it "to-do #960: a list's failed fetch in plain words, never the raw HTTP text" do
    map errorWords
      [ "HTTP 400: Field 'status' value Blocked does not exist"
      , "HTTP 401: Unauthorized"
      , "Jira did not accept the login (AUTHENTICATED_FAILED)"
      , "HTTP 404: no such board"
      , "HTTP 429: slow down"
      , "HTTP 503: <html>"
      , "no answer in 30 s"
      , "Jira's answer is not JSON (a sign-in page?)"
      , "something else"
      ]
      `shouldEqual`
        [ "Jira did not accept this list's search"
        , "Jira did not accept the sign-in"
        , "Jira did not accept the sign-in"
        , "Jira did not find what this list searches"
        , "Jira's rate limit was reached"
        , "Jira had a problem on its side"
        , "Jira did not answer in time"
        , "Jira answered with a sign-in page"
        , "the last check failed"
        ]
  it "draws a link only for http(s)" do
    safeLink (Just "https://acme.atlassian.net/browse/A-1") `shouldEqual` Just "https://acme.atlassian.net/browse/A-1"
    safeLink (Just "javascript:alert(1)") `shouldEqual` Nothing
    safeLink Nothing `shouldEqual` Nothing
  it "offers the lane on every bridge (story #177: a sample until Jira is connected); polls every round with it, every 5 minutes without" do
    availableLanes true noJira `shouldEqual` allLanes
    availableLanes true (noJira { configured = true }) `shouldEqual` allLanes
    jiraDue noJira 0.0 `shouldEqual` false
    jiraDue noJira 300000.0 `shouldEqual` true
    jiraDue (noJira { at = 100000.0 }) 200000.0 `shouldEqual` false
    jiraDue (noJira { configured = true, at = 100000.0 }) 101000.0 `shouldEqual` true
    jiraPath noJira `shouldEqual` "../v1/jira"
  it "starts as a chip: a layout that never showed Jira is saved exactly as before" do
    encode defaultLayout `shouldEqual` """{"v":1,"order":["chat","agents","todos","mrs"],"hidden":[],"widths":{},"last":null}"""
    let saved = """{"v":1,"order":["agents","chat","todos","mrs"],"hidden":["chat"],"widths":{"agents":300},"last":"todos"}"""
    encode (decode (Just saved)) `shouldEqual` saved
    jiraShown (decode (Just saved)) `shouldEqual` false
    -- hiding a Jira never shown changes nothing; the four on screen stay
    encode (hide allLanes LJira defaultLayout) `shouldEqual` encode defaultLayout
    onScreen defaultLayout 4 allLanes `shouldEqual` lanes
  it "a chip shows Jira at the end (the last place with 5 shown); its state round trips under its own key" do
    let l = showLane LJira defaultLayout
    l.order `shouldEqual` (lanes <> [ LJira ])
    onScreen l 4 allLanes `shouldEqual` [ LChat, LAgents, LTodos, LJira ]
    onScreen l 4 lanes `shouldEqual` lanes -- the bridge lost its Jira: the four again
    let l2 = (hide allLanes LJira l) { widths = M.fromFoldable [ Tuple LJira 420.0, Tuple LChat 500.0 ] }
    let text = encode l2
    text `shouldEqual` """{"v":1,"order":["chat","agents","todos","mrs"],"hidden":[],"widths":{"chat":500},"last":null,"jira":{"at":4,"hidden":true,"width":420,"last":true}}"""
    decode (Just text) `shouldEqual'` l2
    let moved = l { order = [ LChat, LJira, LAgents, LTodos, LMrs ], last = Just LJira }
    decode (Just (encode moved)) `shouldEqual'` moved
    -- the four keys keep the shared shape: no "jira" in order, hidden, widths or last
    encode moved `shouldEqual` """{"v":1,"order":["chat","agents","todos","mrs"],"hidden":[],"widths":{},"last":null,"jira":{"at":1,"hidden":false,"last":true}}"""
    -- all five hidden: none; the four hidden with Jira shown: kept
    (decode (Just """{"v":1,"order":["chat","agents","todos","mrs"],"hidden":["chat","agents","todos","mrs"],"widths":{},"last":null,"jira":{"at":4,"hidden":true}}""")).hidden `shouldEqual` []
    (decode (Just """{"v":1,"order":["chat","agents","todos","mrs"],"hidden":["chat","agents","todos","mrs"],"widths":{},"last":null,"jira":{"at":4,"hidden":false}}""")).hidden `shouldEqual` lanes
    (boardView { layout: moved, cap: 4, width: 1500.0 }).panes `shouldEqual` [ Chat, Jira, Agents, Todos ]
  it "a move skips a lane the bridge does not have (a saved Jira lane on a bridge without Jira)" do
    let l = defaultLayout { order = [ LChat, LAgents, LTodos, LJira, LMrs ] }
    (move lanes MoveRight LTodos l).order `shouldEqual` [ LChat, LAgents, LMrs, LJira, LTodos ]
    (move lanes MoveLeft LMrs l).order `shouldEqual` [ LChat, LAgents, LMrs, LJira, LTodos ]
    (move allLanes MoveRight LTodos l).order `shouldEqual` [ LChat, LAgents, LJira, LTodos, LMrs ]
    -- nothing available past it: unchanged
    (move lanes MoveRight LMrs (defaultLayout { order = [ LChat, LAgents, LTodos, LMrs, LJira ] })).order `shouldEqual` [ LChat, LAgents, LTodos, LMrs, LJira ]
  it "a Jira ticket's To do row is tagged Jira and stays under Issues" do
    let row s = hush (jsonParser s) >>= decodeTodo
    let jira = row """{"id": 7, "title": "Rate limiter", "source": "issue", "ext": "issue:jira:acme.atlassian.net/ABC-12", "repo": "acme.atlassian.net", "url": "https://acme.atlassian.net/browse/ABC-12"}"""
    let gh = row """{"id": 8, "title": "x", "source": "issue", "ext": "issue:github:o/r#12", "repo": "o/r"}"""
    (_.ext <$> jira) `shouldEqual` Just (Just "issue:jira:acme.atlassian.net/ABC-12")
    (tagOf <$> jira) `shouldEqual` Just "Jira"
    (tagClass <$> jira) `shouldEqual` Just "src-jira"
    (tagOf <$> gh) `shouldEqual` Just "Issue"
    (tagClass <$> gh) `shouldEqual` Just "src-issue"
    (passes { from: Issues, repo: Nothing, change: Nothing } <$> jira) `shouldEqual` Just true
  where
  index0 xs i = index xs i
  shouldEqual' a b = when (encode a /= encode b) (fail ("got  " <> encode a <> "\nwant " <> encode b))
