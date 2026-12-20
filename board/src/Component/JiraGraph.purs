-- | Story #363 (docs/plans/2026-12-21-jira-graph.md): the Jira tab's graph. The tickets the tab shows (its list chip and
-- | filter box) are boxes; their links (the poll's `links`: blocks, blockedBy, parent) are arrows, drawn by GraphPanel
-- | as the Plan view's story graph is: from the ticket that blocks to the one that waits, and dashed from a ticket to its
-- | parent or epic. A linked ticket the tab does not show is a dimmed box (its words come from the link). Each box is a
-- | link to the ticket in Jira and names the live work on it (agents and to-dos carrying its key).
module Component.JiraGraph
  ( JiraBox
  , TicketGraph
  , ticketGraph
  , ticketUrl
  , jiraWork
  , namesKey
  ) where

import Prelude

import Bridge.Types.Agent (Agent)
import Bridge.Types.Graph (Edge, Graph, Node)
import Bridge.Types.Jira (JiraLink)
import Bridge.Types.Todo (Todo)
import Component.JiraHelpers (Issue, safeLink)
import Data.Array (any, concatMap, elem, filter, find, foldl, nubByEq, snoc)
import Data.Maybe (Maybe(..), maybe)
import Data.String as S

-- | What GraphPanel draws on a Jira box besides its node: the ticket's link, its status category (done boxes fade),
-- | whether the tab shows it (outside: only a link names it) and its live work, one short line each.
type JiraBox = { id :: String, url :: Maybe String, cat :: String, outside :: Boolean, work :: Array String }

type TicketGraph = { graph :: Graph, dim :: Array String, dashed :: Array String, jira :: Array JiraBox }

-- | A ticket's page in Jira from the bridge's host (https; http only for a loopback host, the tests' fake Jira).
ticketUrl :: Maybe String -> String -> Maybe String
ticketUrl host key = host <#> \h -> (if S.take 9 h == "127.0.0.1" || S.take 9 h == "localhost" then "http://" else "https://") <> h <> "/browse/" <> key

-- | The graph of the shown issues. workOf: the live work on a key (jiraWork).
ticketGraph :: Maybe String -> Array Issue -> (String -> Array String) -> TicketGraph
ticketGraph host shown workOf =
  let
    keys = map _.row.key shown
    isShown k = elem k keys
    -- every link of every shown ticket, as {from, to, kind} (blocks: the blocker first)
    linksOf i = map (\l -> { l, from: if l.rel == "blockedBy" then l.key else i.row.key, to: if l.rel == "blockedBy" then i.row.key else l.key, kind: if l.rel == "parent" then "parent" else "blocks" }) i.row.links
    all = concatMap linksOf shown
    -- one arrow a pair (a blocks link wins over a parent one between the same two)
    arrows = nubByEq (\a b -> a.from == b.from && a.to == b.to) (filter (\a -> a.kind == "blocks") all <> filter (\a -> a.kind == "parent") all)
    -- the linked tickets the tab does not show, once each, in the order first named
    outside = foldl (\acc a -> if isShown a.l.key || any (\x -> x.key == a.l.key) acc then acc else snoc acc a.l) [] all
    catOf k = case find (\i -> i.row.key == k) shown of
      Just i -> i.row.cat
      Nothing -> maybe "" _.cat (find (\l -> l.key == k) outside)
    rowNode i = node i.row.key i.row.summary i.row.status
    linkNode (l :: JiraLink) = node l.key l.summary l.status
    edge a = { from: a.from, to: a.to, done: catOf a.from == "done", problem: false } :: Edge
  in
    { graph: { last: 0, days: 0, nodes: map rowNode shown <> map linkNode outside, edges: map edge arrows }
    , dim: map _.key outside
    , dashed: map (\a -> a.from <> " " <> a.to) (filter (\a -> a.kind == "parent") arrows)
    , jira: map (\i -> { id: i.row.key, url: safeLink i.row.url, cat: i.row.cat, outside: false, work: workOf i.row.key }) shown
        <> map (\l -> { id: l.key, url: ticketUrl host l.key, cat: l.cat, outside: true, work: workOf l.key }) outside
    }
  where
  node :: String -> String -> String -> Node
  node key summary status = { id: key, type: "jira", todo: Nothing, kind: Nothing, title: Just summary, status: Just status, order: Nothing, agent: Nothing, change: Nothing, label: Just key, problem: Nothing, unseen: false }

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
