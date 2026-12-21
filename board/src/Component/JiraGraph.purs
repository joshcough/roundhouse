-- | Story #363 (docs/plans/2026-12-21-jira-graph.md): the Jira tab's graph. The tickets the tab shows (its list chip and
-- | filter box) are boxes; their blocks links (the poll's `links`: blocks, blockedBy) are arrows, drawn by GraphPanel
-- | as the Plan view's story graph is: from the ticket that blocks to the one that waits. A linked ticket the tab does
-- | not show is a dimmed box (its words come from the link). Each box is a link to the ticket in Jira and names the
-- | live work on it (agents and to-dos carrying its key).
-- | To-do #1907 (Josh #1833-#1838): stories only, direct links only. An epic (or any ticket a shown story names as its
-- | parent) is no box and has no arrow; an arrow a longer chain of arrows already implies is not drawn (directLinks).
module Component.JiraGraph
  ( JiraBox
  , TicketGraph
  , ticketGraph
  , directLinks
  , graphNote
  , jiraKey
  , isParentKind
  , ticketUrl
  , jiraWork
  , namesKey
  , leadingKey
  , briefTicket
  , agentJiraKey
  , todoJiraKey
  , jiraExtHost
  , dropLeadingKey
  ) where

import Prelude

import Bridge.Types.Agent (Agent)
import Bridge.Types.Graph (Edge, Graph, Node)
import Bridge.Types.Jira (JiraLink)
import Bridge.Types.Todo (Todo)
import Component.JiraHelpers (Issue, safeLink)
import Control.Alt ((<|>))
import Data.Array (any, concatMap, elem, filter, find, foldl, length, nubByEq, snoc, uncons)
import Data.Array.NonEmpty as NEA
import Data.Maybe (Maybe(..), maybe)
import Data.String as S
import Data.String.Regex (Regex, match, replace)
import Data.String.Regex.Flags (ignoreCase, multiline, noFlags)
import Data.String.Regex.Unsafe (unsafeRegex)

-- | What GraphPanel draws on a Jira box besides its node: the ticket's link, its status category (done boxes fade),
-- | whether the tab shows it (outside: only a link names it) and its live work, one short line each.
type JiraBox = { id :: String, url :: Maybe String, cat :: String, outside :: Boolean, work :: Array String }

-- | parents: the epics and parents left out (keys, in the order first met); implied: how many blocks links a longer
-- | chain already implies (not drawn).
type TicketGraph = { graph :: Graph, dim :: Array String, jira :: Array JiraBox, parents :: Array String, implied :: Int }

-- | A ticket's page in Jira from the bridge's host (https; http only for a loopback host, the tests' fake Jira).
ticketUrl :: Maybe String -> String -> Maybe String
ticketUrl host key = host <#> \h -> (if S.take 9 h == "127.0.0.1" || S.take 9 h == "localhost" then "http://" else "https://") <> h <> "/browse/" <> key

-- | The graph of the shown issues. workOf: the live work on a key (jiraWork).
ticketGraph :: Maybe String -> Array Issue -> (String -> Array String) -> TicketGraph
ticketGraph host shown' workOf =
  let
    -- #1907: the parents a shown ticket names (a sub-task's parent is a story, so it stays), and every epic
    parentKeys = foldl (\acc k -> if elem k acc then acc else snoc acc k) []
      (concatMap (\i -> if isSubTask i.row.kind then [] else map _.key (filter (\l -> l.rel == "parent") i.row.links)) shown')
    isParent k = elem k parentKeys
    shown = filter (\i -> not (isParentKind i.row.kind) && not (isParent i.row.key)) shown'
    parents = parentKeys <> filter (\k -> not (elem k parentKeys)) (map _.row.key (filter (\i -> isParentKind i.row.kind) shown'))
    keys = map _.row.key shown
    isShown k = elem k keys
    -- every blocks link of every shown story, as {from, to} (the blocker first); none to an epic or parent
    linksOf i = map (\l -> { l, from: if l.rel == "blockedBy" then l.key else i.row.key, to: if l.rel == "blockedBy" then i.row.key else l.key }) (filter (\l -> l.rel /= "parent" && not (elem l.key parents)) i.row.links)
    all = concatMap linksOf shown
    -- one arrow a pair, then only the direct ones
    arrows = nubByEq (\a b -> a.from == b.from && a.to == b.to) all
    direct = directLinks arrows
    -- the linked tickets the tab does not show, once each, in the order first named
    outside = foldl (\acc a -> if isShown a.l.key || any (\x -> x.key == a.l.key) acc then acc else snoc acc a.l) [] all
    catOf k = case find (\i -> i.row.key == k) shown of
      Just i -> i.row.cat
      Nothing -> maybe "" _.cat (find (\l -> l.key == k) outside)
    rowNode i = node i.row.key i.row.summary i.row.status
    linkNode (l :: JiraLink) = node l.key l.summary l.status
    edge a = { from: a.from, to: a.to, done: catOf a.from == "done", problem: false } :: Edge
  in
    { graph: { last: 0, days: 0, nodes: map rowNode shown <> map linkNode outside, edges: map edge direct }
    , dim: map _.key outside
    , jira: map (\i -> { id: i.row.key, url: safeLink i.row.url, cat: i.row.cat, outside: false, work: workOf i.row.key }) shown
        <> map (\l -> { id: l.key, url: ticketUrl host l.key, cat: l.cat, outside: true, work: workOf l.key }) outside
    , parents
    , implied: length arrows - length direct
    }
  where
  node :: String -> String -> String -> Node
  node key summary status = { id: key, type: "jira", todo: Nothing, kind: Nothing, title: Just summary, status: Just status, order: Nothing, agent: Nothing, change: Nothing, label: Just key, problem: Nothing, unseen: false }

-- | #1907: what the graph leaves out, one line over it (Nothing: nothing left out).
graphNote :: TicketGraph -> Maybe String
graphNote tg =
  let
    n = length tg.parents
    eps = if n == 0 then [] else [ "Stories only: " <> (if n == 1 then "1 epic" else show n <> " epics") <> " not drawn (" <> S.joinWith ", " tg.parents <> ")." ]
    imp = if tg.implied == 0 then [] else [ (if tg.implied == 1 then "1 link" else show tg.implied <> " links") <> " not drawn: a longer chain of arrows already shows " <> (if tg.implied == 1 then "it." else "them.") ]
  in
    if n == 0 && tg.implied == 0 then Nothing else Just (S.joinWith " " (eps <> imp))

-- | #1907: what the boxes and arrows mean (over the graph in the lane and in the Wide sheet).
jiraKey :: String
jiraKey = "Stories only. Arrow: from the story that blocks to the one that waits (direct links only). Dashed box: linked, not in these lists. Faded: done. Tap a box to open it in Jira."

-- | #1907: an issue type above a story (Epic; Initiative, a level above it in Jira's plans). Its tickets are no box.
isParentKind :: Maybe String -> Boolean
isParentKind = maybe false \t -> elem (S.toLower (S.trim t)) [ "epic", "initiative" ]

isSubTask :: Maybe String -> Boolean
isSubTask = maybe false \t -> S.contains (S.Pattern "sub") (S.toLower t)

-- | #1907: the direct links only (a transitive reduction, Done tickets included, as idea-graphs.mjs draws them): a link
-- | from a to c goes when a longer path a → … → c is left. The links are looked at in order and one that goes is gone
-- | before the next is looked at, so in a cycle what reaches what never changes (two links never drop each other).
directLinks :: forall r. Array { from :: String, to :: String | r } -> Array { from :: String, to :: String | r }
directLinks es = foldl step es es
  where
  same e x = x.from == e.from && x.to == e.to
  step kept e =
    let
      rest = filter (not <<< same e) kept
    in
      if length rest < length kept && reaches rest e.from e.to then rest else kept
  -- `to` reached from `from` along `edges` (the link itself already left out, so the path is a longer one)
  reaches edges from to = go [ from ] []
    where
    go stack seen = case uncons stack of
      Nothing -> false
      Just { head, tail }
        | elem head seen -> go tail seen
        | otherwise ->
            let
              next = map _.to (filter (\x -> x.from == head) edges)
            in
              if elem to next then true else go (next <> tail) (snoc seen head)

-- | AC3: the live work that carries a ticket's key. An open to-do: its ext is that ticket (issue:jira:<host>/KEY) or
-- | its title names the key as a whole word. A live agent (running, waiting, queued, paused; not a job): its label or
-- | brief names the key, or one of its to-dos carries it. Agents first, then the to-dos not shown through an agent.
jiraWork :: Array Todo -> Array Agent -> String -> Array String
jiraWork todos agents key =
  let
    todoHas t = not t.done && (maybe false isTicket t.ext || namesKey key t.title)
    isTicket e = S.take 11 e == "issue:jira:" && S.drop (S.length e - S.length key - 1) e == "/" <> key
    mine = filter todoHas todos
    mineIds = map _.id mine
    live a = a.worker == "agent" && elem a.state [ "running", "waiting", "queued", "paused" ]
    agentHas a = namesKey key a.label || namesKey key a.brief || any (\i -> elem i mineIds) a.todos
    ags = filter (\a -> live a && agentHas a) agents
    viaAgent = concatMap _.todos ags
  in
    map (\a -> "Agent: " <> a.label) ags <> map todoWords (filter (\t -> not (elem t.id viaAgent)) mine)
  where
  -- a ticket's own to-do (Assigned to me: its title is the ticket's summary) by its number only
  todoWords t = "To-do #" <> show t.id <> (if maybe false (\e -> S.take 11 e == "issue:jira:") t.ext then "" else ": " <> t.title)

-- | The key as a whole word in a text, any case ("ABC-12" is in "fix abc-12." but not in "ABC-123" or "XABC-12").
namesKey :: String -> String -> Boolean
namesKey key' txt' = go 0
  where
  key = S.toUpper key'
  txt = S.toUpper txt'
  n = S.length key
  isWord c = (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c == "_"
  at i = S.take 1 (S.drop i txt)
  go from = case S.indexOf (S.Pattern key) (S.drop from txt) of
    Nothing -> false
    Just j ->
      let
        i = from + j
      in
        if (i == 0 || not (isWord (at (i - 1)))) && not (isWord (at (i + n))) then true else go (i + 1)

-- | Story #359: the Jira key a title starts with ("PROJ-126 fix", "[PROJ-126] fix", "PROJ-126: fix"), else Nothing.
-- | Uppercase only, a project part of 2+ characters and no "-digit" after it, so "a-1 thing" and "CVE-2026-1234" are
-- | none; a key later in the title is not one (namesKey finds it for the graph; for a card it is too loose). Whatever
-- | this finds, namesKey finds too.
leadingKey :: String -> Maybe String
leadingKey = firstGroup leadingRe

leadingRe :: Regex
leadingRe = unsafeRegex "^\\s*\\[?([A-Z][A-Z0-9_]+-[1-9][0-9]*)(?![A-Za-z0-9_]|-[0-9])" noFlags

-- | A title without the Jira key it starts with (and the "]", ":" or dash after it): a Jira card's title from its to-do.
dropLeadingKey :: String -> String
dropLeadingKey = replace (unsafeRegex "^\\s*\\[?[A-Z][A-Z0-9_]+-[1-9][0-9]*(?![A-Za-z0-9_]|-[0-9])\\]?[\\s:–—-]*" noFlags) ""

-- | Story #359: the first brief line "Ticket: PROJ-126" that holds a key (any case, an optional "- " or "* " before it;
-- | a Jira link ".../browse/PROJ-126" too; "**Ticket:**" in bold too), the key uppercased. "Ticket: none" is no key.
briefTicket :: String -> Maybe String
briefTicket b = S.toUpper <$> firstGroup briefRe b

briefRe :: Regex
briefRe = unsafeRegex "^[ \\t]*(?:[-*][ \\t]+)?(?:\\*\\*)?ticket:(?:\\*\\*)?[ \\t]*(?:<?https?://[^ \\t\\r\\n/]+(?:/[^ \\t\\r\\n/]+)*/browse/|\\[)?([a-z][a-z0-9_]+-[1-9][0-9]*)(?![a-z0-9_]|-[0-9])" (ignoreCase <> multiline)

firstGroup :: Regex -> String -> Maybe String
firstGroup re s = match re s >>= \m -> join (NEA.index m 1)

-- | An agent's own Jira key: its brief's Ticket line, else (only when a Jira host is known: `jira`) the key its label
-- | starts with.
agentJiraKey :: Boolean -> Agent -> Maybe String
agentJiraKey jira a = briefTicket a.brief <|> (if jira then leadingKey a.label else Nothing)

-- | A to-do's Jira key: its ext when it is a Jira ticket's row (issue:jira:<host>/KEY, jiraWork's isTicket), else the
-- | key its title starts with (only when a Jira host is known: `jira`).
todoJiraKey :: Boolean -> Todo -> Maybe String
todoJiraKey jira t = (t.ext >>= extKey) <|> (if jira then leadingKey t.title else Nothing)
  where
  extKey e = case S.lastIndexOf (S.Pattern "/") e of
    Just i | S.take 11 e == "issue:jira:", i > 11 -> let k = S.drop (i + 1) e in if leadingKey k == Just k then Just k else Nothing -- a key's shape only (it goes into a URL)
    _ -> Nothing

-- | The Jira host a Jira ticket's to-do names (issue:jira:<host>/KEY): a link for a card when the poll has no host.
jiraExtHost :: Todo -> Maybe String
jiraExtHost t = t.ext >>= \e -> case S.lastIndexOf (S.Pattern "/") e of
  Just i | S.take 11 e == "issue:jira:", i > 11 -> Just (S.take (i - 11) (S.drop 11 e))
  _ -> Nothing
