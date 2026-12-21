-- | The MRs panel's pure logic: link safety, the indent class, the "Merged and closed" split, the words on a row.
module Component.ChangesHelpers
  ( safeUrl
  , indentClass
  , split
  , lookText
  , approvalsText
  , groups
  , groupHeader
  , hiddenText
  , visible
  , endedHidden
  , endedHiddenText
  , keptText
  , fixSendOk
  , FixError
  , fixErrorFor
  , fixErrorCleared
  , Source
  , sourceLine
  , notSetUp
  , staleMs
  ) where

import Prelude

import Bridge.Types.Change (Change, Hidden, isLive)
import Data.Array (elem, filter, find, foldl, head, length, mapMaybe, nub, null, snoc)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains, joinWith, stripPrefix, take, toLower, trim)
import Data.String as S
import Utils.Time (secondsAgo)

-- | #2021 ("I'm surprised we don't have settings for this"): where the MRs come from, at the top of the panel and in the
-- | ? sheet. The bridge holds no forge login and never asks the forge: a poll on this Mac writes the rows. So the line
-- | names what the rows say (the forge from their links, how many repos) and when the poll last wrote; with no write
-- | ever, it says nothing fills the panel and how to start the poll. stale: no write for 40 min (the poll writes every
-- | 5 to 15 min, 30 at most while the forge fails), shown in warn.
type Source = { text :: String, setUp :: Boolean, stale :: Boolean }

notSetUp :: String
notSetUp = "Not set up: nothing writes here yet. Turn on Settings > Watchers > Changes (GitHub or GitLab)."

staleMs :: Number
staleMs = 40.0 * 60.0 * 1000.0

sourceLine :: Maybe Number -> Number -> Array Change -> Source
sourceLine checkedAt now cs = case checkedAt of
  Nothing -> { text: notSetUp, setUp: false, stale: false }
  Just t ->
    let
      forges = nub (mapMaybe (\c -> forgeOf =<< c.url) cs)
      repos = length (nub (map repoOf cs))
      parts = (if null forges then [] else [ joinWith " and " forges ])
        <> (if repos > 0 then [ show repos <> (if repos == 1 then " repo" else " repos") ] else [])
        <> [ "checked " <> secondsAgo (now - t) ]
      late = now - t > staleMs
    in
      { text: joinWith " · " parts <> (if late then ": late, is the poll running?" else ""), setUp: true, stale: late }
  where
  repoOf c = toLower (fromMaybe (fromMaybe c.id (head (S.split (Pattern "#") (fromMaybe c.id (head (S.split (Pattern "!") c.id)))))) c.repo)

-- | The forge a link points at: GitHub, GitLab (any host with gitlab in its name), else the host itself.
forgeOf :: String -> Maybe String
forgeOf u = do
  rest <- case stripPrefix (Pattern "https://") (toLower (trim u)), stripPrefix (Pattern "http://") (toLower (trim u)) of
    Just r, _ -> Just r
    _, Just r -> Just r
    _, _ -> Nothing
  let host = fromMaybe rest (head (S.split (Pattern "/") rest))
  if host == "" then Nothing
  else if host == "github.com" || host == "www.github.com" then Just "GitHub"
  else if contains (Pattern "gitlab") host then Just "GitLab"
  else Just (take 60 host)

-- | Code review of #2006: a Send counts only for the row whose question is open and that has no send on its way, so a
-- | second click (a double click, or Fix it and Send again while the first POST waits) never sends twice.
fixSendOk :: Maybe String -> Array String -> String -> Boolean
fixSendOk asking sending id = asking == Just id && not (elem id sending)

-- | Should-fix 5 (#2006 review): a failed Send's reason belongs to the row that failed, never every fixable row.
type FixError = { id :: String, text :: String }

fixErrorFor :: Maybe FixError -> String -> Maybe String
fixErrorFor err id = case err of
  Just e | e.id == id -> Just e.text
  _ -> Nothing

-- | Asking again on a row, or that row's send going through, clears only that row's reason.
fixErrorCleared :: String -> Maybe FixError -> Maybe FixError
fixErrorCleared id err = case err of
  Just e | e.id == id -> Nothing
  _ -> err

-- | Only an absolute http: or https: link is a link (never javascript:, data: or a relative path).
safeUrl :: Maybe String -> Maybe String
safeUrl = case _ of
  Just u ->
    let
      l = toLower (trim u)
    in
      case stripPrefix (Pattern "https://") l, stripPrefix (Pattern "http://") l of
        Just rest, _ | rest /= "" -> Just (trim u)
        _, Just rest | rest /= "" -> Just (trim u)
        _, _ -> Nothing
  Nothing -> Nothing

-- | No inline style (the page's CSP): the indent is one of a few classes.
indentClass :: Int -> String
indentClass d = "indent-" <> show (max 0 (min 6 d))

-- | The one filter both views of the Changes panel use (list and graph): the typed text over title, ref and id, and
-- | (story #246) merged and closed changes only while Show merged is on (board.changesShowEnded, off by default). The
-- | board keeps every change it was sent: a to-do waiting on a merged change still sees it. The bridge's own ignored /
-- | old filters already cut the list it sends (see hiddenText).
visible :: String -> Boolean -> Array Change -> Array Change
visible q showEnded = filter (\c -> (showEnded || isLive c) && matches q c)

-- | Story #246: how many merged or closed changes the text filter lets through that Show merged (off) keeps out.
endedHidden :: String -> Boolean -> Array Change -> Int
endedHidden q showEnded cs = if showEnded then 0 else length (filter (\c -> not (isLive c) && matches q c) cs)

-- | "3 merged or closed hidden", or Nothing with none hidden.
endedHiddenText :: Int -> Maybe String
endedHiddenText n = if n <= 0 then Nothing else Just (show n <> " merged or closed hidden")

matches :: String -> Change -> Boolean
matches q c = q == "" || contains (Pattern (toLower q)) (toLower (c.title <> " " <> c.ref <> " " <> c.id))

-- | The live rows in tree order, then the merged and closed ones.
split :: Array Change -> { live :: Array Change, ended :: Array Change }
split cs = { live: filter isLive cs, ended: filter (not <<< isLive) cs }

-- | #1997: the live rows grouped by their tree's root role (a row of depth > 0 stays with its root), in the order mine,
-- | review, watch; empty groups left out. The tree (views/changes.mjs, thin bridge M4) puts the roots grouped already; this only cuts the list.
groups :: Array Change -> Array { role :: String, rows :: Array Change }
groups cs = filter (\g -> not (null g.rows)) [ pick "mine", pick "review", pick "watch", pick "unknown" ]
  where
  tagged = (foldl step { role: "mine", out: [] } cs).out
  step acc c =
    let
      r = if c.depth == 0 then (if c.role == "review" || c.role == "watch" || c.role == "mine" then c.role else "unknown") else acc.role
    in
      { role: r, out: snoc acc.out { role: r, c } }
  pick r = { role: r, rows: map _.c (filter (\x -> x.role == r) tagged) }

-- | The header over a group: none for his own, the coordinator's review words (default "To review"), "Watching".
groupHeader :: Maybe String -> String -> Maybe String
groupHeader reviewName = case _ of
  "review" -> Just (fromMaybe "To review" reviewName)
  "watch" -> Just "Watching"
  "unknown" -> Just "Unknown role" -- a role this board does not know (or none sent): nobody's, so no Fix it
  _ -> Nothing

lookText :: String -> String
lookText = case _ of
  "comments" -> "comments open"
  "pipeline" -> "pipeline failed"
  "conflicts" -> "conflicts"
  "retarget" -> "retarget"
  "parent-closed" -> "parent closed"
  other -> other

approvalsText :: { have :: Int, need :: Maybe Int } -> String
approvalsText a = case a.need of
  Just n -> show a.have <> " of " <> show n <> " approved" -- to-do #1037: plain words
  Nothing -> show a.have <> " approved"

-- | #1998: the panel's last line while the filters keep some out: "3 not shown: 2 ignored, 1 old". The board only shows it
-- | (QF8: the filters are edited in Roundhouse's Settings or the CLI).
hiddenText :: Hidden -> Maybe String
hiddenText h
  | h.repo + h.age <= 0 = Nothing
  | otherwise = Just (show (h.repo + h.age) <> " not shown: " <> joinWith ", " (filter (_ /= "") [ if h.repo > 0 then show h.repo <> " ignored" else "", if h.age > 0 then show h.age <> " old" else "" ]))

-- | The grey tag on a row a filter matches that a pin keeps.
keptText :: Array Change -> Change -> Maybe String
keptText all c = case c.pin of
  Just "wait" -> Just "kept: a to-do waits on it"
  Just "agent" -> Just "kept: an agent is on it"
  Just "keep" -> Just "kept: pinned"
  Just "stack" -> Just "kept: part of a stack"
  Just "kids" -> Just ("kept: " <> fromMaybe "a change" (head c.kids >>= \k -> _.ref <$> find (\x -> x.id == k) all) <> " targets it")
  Just _ -> Just "kept"
  Nothing -> Nothing
