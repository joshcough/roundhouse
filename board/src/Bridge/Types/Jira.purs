-- | GET /v1/jira (bridge/jira.mjs, docs/plans/2026-12-10-jira.md): his Jira lists as the poll last fetched them.
-- | `{configured: false}` when the bridge has no Jira data (the lane is not offered), `{last, unchanged: true}` when
-- | nothing moved since `?since=last`.
module Bridge.Types.Jira
  ( JiraRow
  , JiraLink
  , JiraList
  , JiraPage
  , decodeJiraRow
  , decodeJiraList
  , decodeJiraPage
  ) where

import Prelude

import Bridge.Types.Todo (isWeb)
import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe(..))
import Utils.Json (arr, boolOr, int, intOr, num, obj, str, strOr)

-- | One ticket. cat is Jira's status category: new, indeterminate, done or "" (unknown). url: only an http(s) link.
type JiraRow =
  { key :: String
  , summary :: String
  , status :: String
  , cat :: String
  , assignee :: Maybe String
  , kind :: Maybe String -- the issue type (Story, Bug, Task)
  , url :: Maybe String
  , links :: Array JiraLink -- story #363: its blocks links and parent, for the Jira tab's graph ([] from an older poll)
  }

-- | rel: blocks (this ticket blocks key), blockedBy (key blocks this one) or parent (key is its parent or epic). The
-- | other ticket's summary, status and category, as the link named them (it may be in no list).
type JiraLink = { key :: String, rel :: String, summary :: String, status :: String, cat :: String }

-- | One list: a name and its JQL; `group` draws it grouped by status. total: how many Jira has (when it said); more:
-- | there are more than these rows. error: the last fetch failed (the rows are the last good ones).
type JiraList =
  { name :: String
  , jql :: String
  , group :: Boolean
  , rows :: Array JiraRow
  , total :: Maybe Int
  , more :: Boolean
  , error :: Maybe String
  , at :: Maybe Number
  }

type JiraPage =
  { configured :: Boolean
  , last :: Int
  , unchanged :: Boolean
  , checkedAt :: Maybe Number
  , host :: Maybe String
  , lists :: Array JiraList
  }

decodeJiraRow :: Json -> Maybe JiraRow
decodeJiraRow j = do
  o <- obj j
  key <- str o "key"
  pure
    { key
    , summary: strOr "" o "summary"
    , status: strOr "" o "status"
    , cat: case str o "cat" of
        Just "new" -> "new"
        Just "indeterminate" -> "indeterminate"
        Just "done" -> "done"
        _ -> ""
    , assignee: nonEmpty (str o "assignee")
    , kind: nonEmpty (str o "type")
    , url: str o "url" >>= \u -> if isWeb u then Just u else Nothing
    , links: mapMaybe decodeLink (arr o "links")
    }
  where
  decodeLink l = do
    x <- obj l
    k <- str x "key"
    rel <- str x "rel"
    if rel == "blocks" || rel == "blockedBy" || rel == "parent" then Just { key: k, rel, summary: strOr k x "summary", status: strOr "" x "status", cat: catWord (str x "cat") } else Nothing
  catWord = case _ of
    Just "new" -> "new"
    Just "indeterminate" -> "indeterminate"
    Just "done" -> "done"
    _ -> ""

decodeJiraList :: Json -> Maybe JiraList
decodeJiraList j = do
  o <- obj j
  name <- str o "name"
  pure
    { name
    , jql: strOr "" o "jql"
    , group: str o "group" == Just "status"
    , rows: mapMaybe decodeJiraRow (arr o "rows")
    , total: int o "total"
    , more: boolOr false o "more"
    , error: nonEmpty (str o "error")
    , at: num o "at"
    }

decodeJiraPage :: Json -> Maybe JiraPage
decodeJiraPage j = do
  o <- obj j
  let unchanged = boolOr false o "unchanged"
  pure
    { configured: boolOr false o "configured"
    , last: intOr 0 o "last"
    , unchanged
    , checkedAt: num o "checkedAt"
    , host: nonEmpty (str o "host")
    , lists: mapMaybe decodeJiraList (arr o "lists")
    }

nonEmpty :: Maybe String -> Maybe String
nonEmpty = case _ of
  Just "" -> Nothing
  v -> v
