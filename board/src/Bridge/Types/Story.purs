-- | GET /v1/stories (bridge/stories-store.mjs, docs/stories.md): the stories the Stories watcher read, in rank order
-- | (ranked, then unranked oldest first, then the ones closed lately), each with the state the bridge decided and who is
-- | on it. `{configured: false}` before the watcher's first pass; `{last, unchanged: true}` when ?since=last still holds.
-- | A story that is not trusted carries its title only.
module Bridge.Types.Story
  ( Criterion
  , StoryLink
  , StoryPr
  , OnIt
  , Story
  , StoryRepo
  , StoriesPage
  , decodeStory
  , decodeStoriesPage
  ) where

import Prelude

import Data.Argonaut.Core (Json, toNumber, toString)
import Data.Array (mapMaybe)
import Data.Int as Int
import Data.Maybe (Maybe(..))
import Data.String.CodeUnits as SCU
import Utils.Json (arr, boolOr, field, int, num, obj, str, strOr, strs)

-- | One acceptance criterion: its id (AC2; Nothing: typed with no id), its words, ticked, dropped.
type Criterion = { id :: Maybe String, text :: String, done :: Boolean, dropped :: Boolean }

-- | A blocker or a story it blocks: owner/repo#12, open or closed, its title (only when it is a trusted story).
type StoryLink = { ref :: String, open :: Boolean, title :: Maybe String }

-- | A pull request that closes it (part: one whose text says "Part of" it). state: open, closed or merged.
type StoryPr = { number :: Int, url :: String, state :: String, branch :: String, part :: Boolean }

-- | Who is on it (the bridge's join): an agent row or a to-do. id: the agent's id, or the to-do's number as text. An
-- | agent also says where its work is (story #177): its repo folder, branch, worktree path and change (a Changes row id).
type OnIt = { kind :: String, id :: String, label :: String, state :: String, repo :: Maybe String, branch :: Maybe String, worktree :: Maybe String, change :: Maybe String }

type Story =
  { ref :: String
  , title :: String
  , url :: String
  , open :: Boolean
  , reason :: String -- completed | not_planned (closed only)
  , trusted :: Boolean
  , rank :: Maybe Int
  , createdAt :: String
  , closedAt :: String
  , why :: String
  , criteria :: Array Criterion
  , notes :: String
  , other :: Array { heading :: String, text :: String }
  , flags :: Array String
  , format :: Boolean
  , cut :: Boolean
  , blockedBy :: Array StoryLink
  , blocks :: Array StoryLink
  , prs :: Array StoryPr
  , on :: Array OnIt
  , state :: String -- not-trusted | done | dropped | blocked | doing | ready (served)
  , worked :: Boolean -- blocked, and someone is on it anyway
  , waitsOnOwner :: Boolean -- marked waits-on-owner (stories.mjs wait-owner): never Claude's work until he says go
  }

-- | A repo the watcher reads; error: its last read failed (its stories are the ones it had before).
type StoryRepo = { repo :: String, private :: Boolean, error :: Maybe String, at :: Maybe Number }

type StoriesPage =
  { configured :: Boolean
  , unchanged :: Boolean
  , last :: String
  , checkedAt :: Maybe Number
  , repos :: Array StoryRepo
  , order :: Maybe { ref :: String, url :: String }
  , orderError :: Maybe String
  , stories :: Array Story
  , errors :: Array String
  , next :: Maybe String
  , more :: Boolean
  , error :: Maybe String -- stories.json does not parse (the bridge says so)
  , work :: Maybe Json -- story #399: the work order (Bridge.Types.WorkOrder makes its words); Nothing from an older bridge
  }

decodeLink :: Json -> Maybe StoryLink
decodeLink j = do
  o <- obj j
  ref <- str o "ref"
  pure { ref, open: boolOr false o "open", title: nonEmpty (str o "title") }

decodePr :: Json -> Maybe StoryPr
decodePr j = do
  o <- obj j
  number <- int o "number"
  url <- web (str o "url")
  pure { number, url, state: strOr "" o "state", branch: strOr "" o "branch", part: boolOr false o "part" }

decodeOn :: Json -> Maybe OnIt
decodeOn j = do
  o <- obj j
  kind <- str o "kind"
  -- a to-do's id is a number, an agent's a string
  id <- field o "id" >>= \v -> case toString v of
    Just s -> Just s
    Nothing -> show <$> (toNumber v >>= Int.fromNumber)
  pure { kind, id, label: strOr id o "label", state: strOr "" o "state", repo: nonEmpty (str o "repo"), branch: nonEmpty (str o "branch"), worktree: nonEmpty (str o "worktree"), change: nonEmpty (str o "change") }

decodeCriterion :: Json -> Maybe Criterion
decodeCriterion j = do
  o <- obj j
  pure { id: nonEmpty (str o "id"), text: strOr "" o "text", done: boolOr false o "done", dropped: boolOr false o "dropped" }

decodeStory :: Json -> Maybe Story
decodeStory j = do
  o <- obj j
  ref <- str o "ref"
  title <- str o "title"
  pure
    { ref
    , title
    , url: maybeWeb (str o "url")
    , open: boolOr false o "open"
    , reason: strOr "" o "reason"
    , trusted: boolOr false o "trusted"
    , rank: int o "rank"
    , createdAt: strOr "" o "createdAt"
    , closedAt: strOr "" o "closedAt"
    , why: strOr "" o "why"
    , criteria: mapMaybe decodeCriterion (arr o "criteria")
    , notes: strOr "" o "notes"
    , other: mapMaybe (\x -> obj x <#> \c -> { heading: strOr "" c "heading", text: strOr "" c "text" }) (arr o "other")
    , flags: strs o "flags"
    , format: boolOr false o "format"
    , cut: boolOr false o "cut"
    , blockedBy: mapMaybe decodeLink (arr o "blockedBy")
    , blocks: mapMaybe decodeLink (arr o "blocks")
    , prs: mapMaybe decodePr (arr o "prs")
    , on: mapMaybe decodeOn (arr o "on")
    , state: strOr "" o "state"
    , worked: boolOr false o "worked"
    , waitsOnOwner: boolOr false o "waitsOnOwner"
    }

decodeStoriesPage :: Json -> Maybe StoriesPage
decodeStoriesPage j = do
  o <- obj j
  pure
    { configured: boolOr false o "configured"
    , unchanged: boolOr false o "unchanged"
    , last: case field o "last" of
        Just v | Just s <- toString v -> s
        Just v | Just n <- toNumber v -> show n
        _ -> ""
    , checkedAt: num o "checkedAt"
    , repos: mapMaybe (\x -> obj x >>= \r -> str r "repo" <#> \repo -> { repo, private: boolOr false r "private", error: nonEmpty (str r "error"), at: num r "at" }) (arr o "repos")
    , order: field o "order" >>= obj >>= \x -> do
        ref <- str x "ref"
        url <- web (str x "url")
        pure { ref, url }
    , orderError: nonEmpty (str o "orderError")
    , stories: mapMaybe decodeStory (arr o "stories")
    , errors: strs o "errors"
    , next: nonEmpty (str o "next")
    , more: boolOr false o "more"
    , error: nonEmpty (str o "error")
    , work: field o "work"
    }

nonEmpty :: Maybe String -> Maybe String
nonEmpty = case _ of
  Just s | s /= "" -> Just s
  _ -> Nothing

-- | Only an https link is ever drawn as one.
web :: Maybe String -> Maybe String
web = case _ of
  Just u | SCU.take 8 u == "https://" -> Just u
  _ -> Nothing

maybeWeb :: Maybe String -> String
maybeWeb u = case web u of
  Just x -> x
  Nothing -> ""
