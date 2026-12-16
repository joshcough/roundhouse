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
  , matchesRow
  , filterRows
  , catRank
  , StatusGroup
  , statusGroups
  , safeLink
  , JiraTab
  , jiraTab
  ) where

import Prelude

import Bridge.Types.Jira (JiraList, JiraPage, JiraRow)
import Component.BoardHelpers (Pane(..))
import Component.Lanes (Lane(..), lanes)
import Data.Array (elem, filter, head, length, nub, sortBy)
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

-- | The lanes this bridge has: the four, Plan (always: with no stories it says what to set up), Jira when it has Jira.
availableLanes :: JiraState -> Array Lane
availableLanes j = lanes <> [ LPlan ] <> (if jiraAvailable j then [ LJira ] else [])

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

-- | The tab after a Jira answer. A #/jira asked for before the bridge had Jira (pending) is selected once it has; a
-- | bridge that answered without Jira ends the wait. The tab on Jira while the bridge has none goes to the first lane
-- | on screen (and the hash with it). select: bring the Jira lane on screen as its chip does.
type JiraTab = { tab :: Pane, pending :: Boolean, select :: Boolean }

jiraTab :: { available :: Boolean, loaded :: Boolean, pending :: Boolean, tab :: Pane, first :: Pane } -> JiraTab
jiraTab x
  | x.available && x.pending = { tab: Jira, pending: false, select: true }
  | x.available = { tab: x.tab, pending: false, select: false }
  | x.tab == Jira = { tab: x.first, pending: x.pending && not x.loaded, select: false }
  | otherwise = { tab: x.tab, pending: x.pending && not x.loaded, select: false }
