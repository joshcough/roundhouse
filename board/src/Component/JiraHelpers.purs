-- | The Jira lane's pure logic (docs/plans/2026-12-10-jira.md): when the lane is offered, when to poll, which lists the
-- | chip row shows, a list's count words, the filter, and the by-status groups of a "group": "status" list.
module Component.JiraHelpers
  ( JiraState
  , noJira
  , jiraAvailable
  , availableLanes
  , jiraDue
  , jiraPath
  , applyPage
  , listChips
  , pickedLists
  , countText
  , errorWords
  , matchesRow
  , filterRows
  , catRank
  , StatusGroup
  , statusGroups
  , safeLink
  , Issue
  , issues
  , JiraGroups
  , jiraGroups
  , issueTone
  , sampleLists
  ) where

import Prelude

import Bridge.Types.Jira (JiraList, JiraPage, JiraRow)
import Component.Lanes (Lane(..), lanes)
import Data.Array (any, elem, filter, foldl, head, length, nub, sortBy)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains, toLower)
import Data.String.CodeUnits as SCU

-- | What the board keeps of GET /v1/jira: loaded once an answer came; at: when it was last asked.
type JiraState =
  { configured :: Boolean
  , loaded :: Boolean
  , last :: Int
  , checkedAt :: Maybe Number
  , host :: Maybe String
  , lists :: Array JiraList
  , at :: Number
  }

noJira :: JiraState
noJira = { configured: false, loaded: false, last: 0, checkedAt: Nothing, host: Nothing, lists: [], at: 0.0 }

-- | The Jira lane (its chip and its pane) only when the bridge says it has Jira data.
jiraAvailable :: JiraState -> Boolean
jiraAvailable j = j.configured

-- | The lanes this bridge has: the four, Plan (with no stories it says what to set up) and Jira (always, story
-- | #177: a sample until Jira is connected).
-- | plan: the bridge's code host can fill the Plan lane (to-do #974: not on a GitLab bridge, where stories do not work).
availableLanes :: Boolean -> JiraState -> Array Lane
availableLanes plan _ = lanes <> (if plan then [ LPlan ] else []) <> [ LJira ]

-- | A poll round asks for Jira every round while the bridge has it (cheap: ?since), else every 5 minutes.
jiraDue :: JiraState -> Number -> Boolean
jiraDue j now = j.configured || now - j.at >= 300000.0

-- | ?since only once a configured answer came (a bridge without Jira always answers in full).
jiraPath :: JiraState -> String
jiraPath j = "../v1/jira" <> (if j.configured && j.loaded then "?since=" <> show j.last else "")

applyPage :: Number -> JiraPage -> JiraState -> JiraState
applyPage now p j
  | p.unchanged = j { at = now, loaded = true, checkedAt = if p.checkedAt == Nothing then j.checkedAt else p.checkedAt }
  | not p.configured = noJira { at = now, loaded = true }
  | otherwise = { configured: true, loaded: true, last: p.last, checkedAt: p.checkedAt, host: p.host, lists: p.lists, at: now }

-- | The chip row: All (Nothing) then each list's name.
listChips :: Array JiraList -> Array (Maybe String)
listChips ls = [ Nothing ] <> map Just (nub (map _.name ls))

-- | The lists drawn: all, or the picked one (a saved pick the bridge no longer has: all).
pickedLists :: Maybe String -> Array JiraList -> Array JiraList
pickedLists pick ls = case pick of
  Just n | elem n (map _.name ls) -> filter (\l -> l.name == n) ls
  _ -> ls

-- | "2", "2 of 57" (Jira said how many), "50+" (there are more).
countText :: JiraList -> String
countText l =
  let
    n = length l.rows
  in
    case l.total of
      Just t | t > n -> show n <> " of " <> show t
      _ -> if l.more then show n <> "+" else show n

matchesRow :: String -> JiraRow -> Boolean
matchesRow q r = q == "" || contains (Pattern (toLower q)) (toLower (r.key <> " " <> r.summary <> " " <> fromMaybe "" r.assignee <> " " <> r.status))

filterRows :: String -> Array JiraRow -> Array JiraRow
filterRows q = filter (matchesRow q)

-- | To Do, In Progress, Done order (Jira's status categories), then an unknown one.
catRank :: String -> Int
catRank = case _ of
  "new" -> 0
  "indeterminate" -> 1
  "done" -> 2
  _ -> 3

type StatusGroup = { status :: String, cat :: String, rows :: Array JiraRow }

-- | A "group": "status" list's groups: ordered by category, then by first appearance (the sort is stable).
statusGroups :: Array JiraRow -> Array StatusGroup
statusGroups rows =
  let
    names = nub (map _.status rows)
    groupOf s =
      let
        rs = filter (\r -> r.status == s) rows
      in
        { status: s, cat: fromMaybe "" (_.cat <$> head rs), rows: rs }
  in
    sortBy (\a b -> compare (catRank a.cat) (catRank b.cat)) (map groupOf names)

-- | A link is drawn only for an http(s) url.
safeLink :: Maybe String -> Maybe String
safeLink = case _ of
  Just u | SCU.take 8 u == "https://" || SCU.take 7 u == "http://" -> Just u
  _ -> Nothing

-- ---- story #177 AC4: the Jira lane in the Plan lane's shape (Component.PlanList)

-- | One issue on the lane: its row and every list it is in (an issue in two lists is drawn once, the first list's row).
type Issue = { row :: JiraRow, lists :: Array String }

issues :: Array JiraList -> Array Issue
issues ls = foldl add [] ls
  where
  add acc l = foldl (\a r -> if any (\i -> i.row.key == r.key) a then map (\i -> if i.row.key == r.key && not (elem l.name i.lists) then i { lists = i.lists <> [ l.name ] } else i) a else a <> [ { row: r, lists: [ l.name ] } ]) acc l.rows

-- | The Plan lane's groups by Jira's status category, each in the lists' order (the JQL's: Jira's ranking): Up next (To
-- | Do and an unknown category), In progress, Done.
type JiraGroups = { upNext :: Array Issue, inProgress :: Array Issue, done :: Array Issue }

jiraGroups :: Array Issue -> JiraGroups
jiraGroups xs =
  { upNext: filter (\i -> i.row.cat /= "indeterminate" && i.row.cat /= "done") xs
  , inProgress: filter (\i -> i.row.cat == "indeterminate") xs
  , done: filter (\i -> i.row.cat == "done") xs
  }

-- | The state word of an issue: its status, toned by its category (the colour never stands alone).
issueTone :: String -> String
issueTone = case _ of
  "new" -> "ok"
  "indeterminate" -> "running"
  "done" -> "done"
  _ -> "off"

-- | What is shown while Jira is not connected: made-up issues (no url, so nothing links out).
sampleLists :: Array JiraList
sampleLists =
  [ { name: "Sample", jql: "", group: false, total: Nothing, more: false, error: Nothing, at: Nothing
    , rows:
        [ r "DEMO-12" "Checkout shows the delivery date before payment" "In Progress" "indeterminate" (Just "Sam Rivera") "Story"
        , r "DEMO-15" "Search keeps the last filters after a restart" "In Review" "indeterminate" (Just "Ana Kim") "Story"
        , r "DEMO-18" "Export the order list as a spreadsheet" "To Do" "new" Nothing "Story"
        , r "DEMO-21" "The receipt email lists every item's tax" "To Do" "new" (Just "Sam Rivera") "Task"
        , r "DEMO-23" "Login fails when the password has a space at the end" "To Do" "new" Nothing "Bug"
        , r "DEMO-9" "A saved cart survives signing out" "Done" "done" (Just "Ana Kim") "Story"
        , r "DEMO-7" "Prices show in the shopper's currency" "Done" "done" (Just "Lee Chen") "Story"
        ]
    }
  ]
  where
  r key summary status cat assignee kind = { key, summary, status, cat, assignee, kind: Just kind, url: Nothing, links: [] }

-- | To-do #960: a list's failed fetch (tools/todo-sources-poll.mjs: "HTTP <status>: <Jira's first message>", "no answer in
-- | 30 s", ...) in plain words for its line; the raw text stays in the line's hover.
errorWords :: String -> String
errorWords raw = words
  where
  has p = contains (Pattern p) raw
  words
    | has "HTTP 401" || has "HTTP 403" || has "did not accept the login" || has "did not say who" = "Jira did not accept the sign-in"
    | has "HTTP 400" = "Jira did not accept this list's search"
    | has "HTTP 404" = "Jira did not find what this list searches"
    | has "HTTP 429" = "Jira's rate limit was reached"
    | has "HTTP 5" = "Jira had a problem on its side"
    | has "no answer" = "Jira did not answer in time"
    | has "not JSON" = "Jira answered with a sign-in page"
    | otherwise = "the last check failed"
