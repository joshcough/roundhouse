-- | Story #363 (docs/plans/2026-12-21-jira-graph.md): the Jira tab's graph. The tickets the tab shows (its list chip and
-- | filter box) are boxes; their blocks links (the poll's `links`: blocks, blockedBy) are arrows, drawn by GraphPanel
-- | as the Plan view's story graph is: from the ticket that blocks to the one that waits. A linked ticket the tab does
-- | not show is a dimmed box (its words come from the link). Each box is a link to the ticket in Jira and names the
-- | live work on it (agents and to-dos carrying its key).
-- | To-do #1907 (msgs #1833-#1838): stories only, direct links only. An epic (or any ticket a shown story names as its
-- | parent) is no box and has no arrow; an arrow a longer chain of arrows already implies is not drawn (directLinks).
-- | Story #428 (docs/plans/2026-12-21-jira-epics.md): each box names its epic (its parent; a sub-task its story's), and
-- | the graph lists the epics, so GraphPanel draws a frame per epic (Graph.Framed) and a chip per epic over it.
module Component.JiraGraph
  ( JiraBox
  , TicketGraph
  , EpicGroup
  , noEpic
  , linkedGroup
  , epicName
  , focusEpic
  , epicLead
  , EpicReady
  , ReadyItem
  , epicReady
  , waitsFit
  , ticketGraph
  , openRanks
  , directLinks
  , graphNote
  , jiraNone
  , readyLead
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
import Data.Array as A
import Data.Array (any, concatMap, elem, filter, find, foldl, length, mapWithIndex, nubByEq, snoc, uncons)
import Data.Array.NonEmpty as NEA
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String as S
import Data.String.Regex (Regex, match, replace)
import Data.String.Regex.Flags (ignoreCase, multiline, noFlags)
import Data.String.Regex.Unsafe (unsafeRegex)
import Data.Tuple (Tuple(..), snd)

-- | What GraphPanel draws on a Jira box besides its node: the ticket's link, its status category (done boxes fade),
-- | whether the tab shows it (outside: only a link names it) and its live work, one short line each. ready (to-do
-- | #1928): a story the tab shows, not done, that no open ticket blocks: start it now (a green outline; "Ready" for
-- | its status while Jira calls it new).
-- | epic (story #428): its frame's key; waits: one line per open blocker in another frame ("Waits on SDPC-43 · Organizations").
type JiraBox = { id :: String, url :: Maybe String, cat :: String, outside :: Boolean, work :: Array String, ready :: Boolean, epic :: String, waits :: Array String }

-- | To-do #2046: how many characters a box's "Waits on" line holds (GraphPanel draws it smaller than a title line).
waitsFit :: Int
waitsFit = 30

-- | Story #428 (review): an epic's stories free to start, by title, over the graph: start (not started), going (in
-- | progress, nothing open blocks it).
type ReadyItem = { key :: String, title :: String, url :: Maybe String }
type EpicReady = { name :: String, start :: Array ReadyItem, going :: Array ReadyItem }

-- | Story #428: a frame of the graph. key: the epic's key, noEpic ("") for stories with no epic, linkedGroup for the
-- | tickets only a link names. name: the title up to its first " — " (the chip's word). ready / open: its boxes
-- | free to start and not started (review: an unblocked one in progress is not counted as ready) / not done. note: what the frame leaves out (an epic picked: the other frames show only what links
-- | to it).
type EpicGroup = { key :: String, title :: String, name :: String, url :: Maybe String, ready :: Int, open :: Int, note :: Maybe String }

noEpic :: String
noEpic = ""

linkedGroup :: String
linkedGroup = "~linked"

-- | "Person — PPP-70" is "Person"; a title with no " — " is itself.
epicName :: String -> String
epicName t = case S.indexOf (S.Pattern " — ") t of
  Just i | i > 0 -> S.take i t
  _ -> t

-- | parents: the epics and parents left out (keys, in the order first met); implied: how many blocks links a longer
-- | chain already implies (not drawn). ranks (to-do #1928): each box's row, 0 at the top; hiddenDone: how many done
-- | tickets were left out (Show done off).
type TicketGraph = { graph :: Graph, dim :: Array String, jira :: Array JiraBox, parents :: Array String, implied :: Int, ranks :: Map String Int, hiddenDone :: Int, epics :: Array EpicGroup }

-- | A ticket's page in Jira from the bridge's host (https; http only for a loopback host, the tests' fake Jira).
ticketUrl :: Maybe String -> String -> Maybe String
ticketUrl host key = host <#> \h -> (if S.take 9 h == "127.0.0.1" || S.take 9 h == "localhost" then "http://" else "https://") <> h <> "/browse/" <> key

-- | The graph of the shown issues. showDone (to-do #1928): false leaves out every done ticket (a shown story or a
-- | linked one) and its links, so the transitive reduction runs on what is drawn. workOf: the live work on a key
-- | (jiraWork).
ticketGraph :: Boolean -> Maybe String -> Array Issue -> (String -> Array String) -> TicketGraph
ticketGraph showDone host shown' workOf =
  let
    -- #1907: the parents a shown ticket names (a sub-task's parent is a story, so it stays), and every epic
    parentKeys = foldl (\acc k -> if elem k acc then acc else snoc acc k) []
      (concatMap (\i -> if isSubTask i.row.kind then [] else map _.key (filter (\l -> l.rel == "parent") i.row.links)) shown')
    isParent k = elem k parentKeys
    stories = filter (\i -> not (isParentKind i.row.kind) && not (isParent i.row.key)) shown'
    parents = parentKeys <> filter (\k -> not (elem k parentKeys)) (map _.row.key (filter (\i -> isParentKind i.row.kind) shown'))
    -- #1928: a ticket is done by its own row when the tab shows it, else by what a link says of it
    isDoneKey k = case find (\i -> i.row.key == k) stories of
      Just i -> i.row.cat == "done"
      Nothing -> any (\i -> any (\l -> l.key == k && l.cat == "done") i.row.links) stories
    keep k = showDone || not (isDoneKey k)
    -- #428: a story's epic is its parent; a sub-task goes with its story's epic (when a list holds the story)
    parentOf i = map _.key (find (\l -> l.rel == "parent") i.row.links)
    epicOf i =
      if isSubTask i.row.kind then fromMaybe noEpic (parentOf i >>= \p -> find (\x -> x.row.key == p) shown' >>= \x -> if isSubTask x.row.kind then Nothing else parentOf x)
      else fromMaybe noEpic (parentOf i)
    epicTitle k = case find (\x -> x.row.key == k) shown' of
      Just x -> x.row.summary
      Nothing -> fromMaybe k (find (\l -> l.rel == "parent" && l.key == k) (concatMap _.row.links shown') <#> _.summary)
    shown = filter (\i -> keep i.row.key) stories
    keys = map _.row.key shown
    isShown k = elem k keys
    -- every blocks link of every shown story, as {from, to} (the blocker first); none to an epic, a parent or a
    -- hidden done ticket
    linksOf i = map (\l -> { l, from: if l.rel == "blockedBy" then l.key else i.row.key, to: if l.rel == "blockedBy" then i.row.key else l.key }) (filter (\l -> l.rel /= "parent" && not (elem l.key parents) && keep l.key) i.row.links)
    all = concatMap linksOf shown
    -- one arrow a pair, then only the direct ones
    arrows = nubByEq (\a b -> a.from == b.from && a.to == b.to) all
    direct = directLinks arrows
    -- the linked tickets the tab does not show, once each, in the order first named
    outside = foldl (\acc a -> if isShown a.l.key || any (\x -> x.key == a.l.key) acc then acc else snoc acc a.l) [] all
    catOf k = case find (\i -> i.row.key == k) shown of
      Just i -> i.row.cat
      Nothing -> maybe "" _.cat (find (\l -> l.key == k) outside)
    -- #1928: in a row, not started first, then in progress, then done (the top row packs in this order)
    orderOf c = if c == "new" then 0 else if c == "done" then 2 else 1
    rowNode i = node i.row.key i.row.summary i.row.status (orderOf i.row.cat)
    linkNode (l :: JiraLink) = node l.key l.summary l.status (orderOf l.cat)
    edge a = { from: a.from, to: a.to, done: catOf a.from == "done", problem: false } :: Edge
    allKeys = keys <> map _.key outside
    ranks = openRanks (\k -> catOf k == "done") allKeys arrows
    hasOpenBlocker k = any (\a -> a.to == k && catOf a.from /= "done") arrows
    boxes0 = map (\i -> { id: i.row.key, url: safeLink i.row.url, cat: i.row.cat, outside: false, work: workOf i.row.key, ready: i.row.cat /= "done" && not (hasOpenBlocker i.row.key), epic: epicOf i, waits: [] :: Array String }) shown
      <> map (\l -> { id: l.key, url: ticketUrl host l.key, cat: l.cat, outside: true, work: workOf l.key, ready: false, epic: linkedGroup, waits: [] }) outside
    -- review: a box names its open blockers in other frames (the blue arrows are hard to trace)
    epicOfBox k = maybe noEpic _.epic (find (\b -> b.id == k) boxes0)
    -- review 2, to-do #2046: every open blocker in another frame, by its epic's name (once each), or by its key when it
    -- has no epic or is not listed. No arrow is drawn between frames, so this line is the link. "Also" when a blocker
    -- in its own frame waits too (its arrow is drawn), as long as the words fit the line (waitsFit)
    -- the words for a blocker: its epic's name; its key and why when it has no frame of its own (short: the key alone)
    groupWord k a = if k == noEpic then { long: a <> " (no epic)", short: a } else if k == linkedGroup then { long: a <> " (not listed)", short: a } else let nm = epicName (epicTitle k) in { long: nm, short: nm }
    openIn b = filter (\a -> a.to == b.id && catOf a.from /= "done") arrows
    waitsOf b =
      let
        across = nubByEq (\x y -> x.long == y.long) (map (\a -> groupWord (epicOfBox a.from) a.from) (filter (\a -> epicOfBox a.from /= b.epic) (openIn b)))
        also = any (\a -> epicOfBox a.from == b.epic) (openIn b)
        budget = if length across > 1 then waitsFit - 3 else waitsFit
        -- the first line: the longest words that fit ("Also" only then); the rest are in the box's label
        lead w = fromMaybe ("Waits on " <> w.short) (find (\t -> S.length t <= budget) ((if also then [ "Also waits on " <> w.long ] else []) <> [ "Waits on " <> w.long, "Waits on " <> w.short ]))
        -- review (#2046): two or more frames named on one line when it fits, so a touch screen (no tooltip) sees them all
        joined = (if also then "Also waits on " else "Waits on ") <> S.joinWith ", " (map _.long across)
      in
        if length across > 1 && S.length joined <= waitsFit then [ joined ] else mapWithIndex (\i w -> if i == 0 then lead w else "Waits on " <> w.long) across
    boxes = map (\b -> b { waits = waitsOf b }) boxes0
    -- #428: the epics in the order first met, then the stories with no epic, then the linked tickets
    epicKeys = foldl (\acc b -> if b.epic == noEpic || b.epic == linkedGroup || elem b.epic acc then acc else snoc acc b.epic) [] boxes
    group k title url =
      let
        bs = filter (\b -> b.epic == k) boxes
      in
        { key: k, title, name: epicName title, url, ready: length (filter (\b -> b.ready && b.cat == "new") bs), open: length (filter (\b -> b.cat /= "done" && not b.outside) bs), note: Nothing }
    epics = map (\k -> group k (epicTitle k) (ticketUrl host k)) epicKeys
      <> (if any (\b -> b.epic == noEpic) boxes then [ group noEpic "No epic" Nothing ] else [])
      <> (if any (\b -> b.epic == linkedGroup) boxes then [ group linkedGroup "Linked, not in these lists" Nothing ] else [])
    hidden = foldl (\acc k -> if elem k acc then acc else snoc acc k) []
      (map _.row.key (filter (\i -> not (keep i.row.key)) stories) <> concatMap (\i -> map _.key (filter (\l -> l.rel /= "parent" && not (elem l.key parents) && not (keep l.key)) i.row.links)) stories)
  in
    { graph: { last: 0, days: 0, nodes: map rowNode shown <> map linkNode outside, edges: map edge direct }
    , dim: map _.key outside
    , jira: boxes
    , parents
    , implied: length arrows - length direct
    , ranks
    , hiddenDone: if showDone then 0 else length hidden
    , epics
    }
  where
  node :: String -> String -> String -> Int -> Node
  node key summary status o = { id: key, type: "jira", todo: Nothing, kind: Nothing, title: Just summary, status: Just status, order: Just o, agent: Nothing, change: Nothing, label: Just key, problem: Nothing, unseen: false }

-- | To-do #1928: each box's row. An open ticket no open ticket blocks is in row 0, whatever else; a blocked one is one
-- | row under the longest chain of open blockers above it (a done blocker blocks nothing). Done tickets (Show done on)
-- | go in rows under every open one, by their own chains among done tickets. A loop is cut where it closes; a ticket
-- | with an open blocker is never in row 0.
openRanks :: forall r. (String -> Boolean) -> Array String -> Array { from :: String, to :: String | r } -> Map String Int
openRanks isDone keys arrows =
  let
    open = filter (not <<< isDone) keys
    done = filter isDone keys
    openEdges = filter (\a -> not (isDone a.from) && not (isDone a.to)) arrows
    doneEdges = filter (\a -> isDone a.from && isDone a.to) arrows
    openDepth = longest open openEdges
    blocked k = any (\a -> a.to == k) openEdges
    openRank k = if blocked k then max 1 (fromMaybe 0 (M.lookup k openDepth)) else 0
    top = foldl (\m k -> max m (openRank k)) (-1) open
    doneDepth = longest done doneEdges
  in
    M.fromFoldable (map (\k -> Tuple k (openRank k)) open <> map (\k -> Tuple k (top + 1 + fromMaybe 0 (M.lookup k doneDepth))) done)

-- | The longest path to each key from a key nothing points at (0 for those), along `edges`; a loop is cut where it
-- | closes (the ticket being looked at is skipped).
longest :: forall r. Array String -> Array { from :: String, to :: String | r } -> Map String Int
longest keys edges = (foldl (\st k -> snd (depth k st)) { memo: M.empty, visiting: [] } keys).memo
  where
  preds k = map _.from (filter (\e -> e.to == k) edges)
  depth :: String -> { memo :: Map String Int, visiting :: Array String } -> Tuple Int { memo :: Map String Int, visiting :: Array String }
  depth k st = case M.lookup k st.memo of
    Just d -> Tuple d st
    Nothing
      | elem k st.visiting -> Tuple (-1) st
      | otherwise ->
          let
            Tuple d st2 = foldl (\(Tuple d0 s) q -> let Tuple x s' = depth q s in Tuple (if x >= 0 then max d0 (x + 1) else d0) s') (Tuple 0 (st { visiting = snoc st.visiting k })) (preds k)
          in
            Tuple d (st2 { visiting = filter (_ /= k) st2.visiting, memo = M.insert k d st2.memo })

-- | #1907: what the graph leaves out, one line over it (Nothing: nothing left out).
graphNote :: TicketGraph -> Maybe String
graphNote tg =
  let
    imp = if tg.implied == 0 then [] else [ (if tg.implied == 1 then "1 link" else show tg.implied <> " links") <> " not drawn: a longer chain of arrows already shows " <> (if tg.implied == 1 then "it." else "them.") ]
    done = if tg.hiddenDone == 0 then [] else [ (if tg.hiddenDone == 1 then "1 done ticket" else show tg.hiddenDone <> " done tickets") <> " hidden." ]
    all = done <> imp
  in
    if A.null all then Nothing else Just (S.joinWith " " all)

-- | To-do #1928: the line drawn instead of an empty graph: every story done (and hidden), or none to draw at all.
jiraNone :: TicketGraph -> String
jiraNone tg = if tg.hiddenDone > 0 then "Nothing open. Show done to see finished work." else "No stories to draw."

-- | Story #428: one epic picked (its key; noEpic for the stories with no epic): its stories, and the boxes in other
-- | frames that block them or wait on them, with only those arrows. Its frame comes first; the others say they show
-- | only what links to it. A key the graph has no frame for: the whole graph.
focusEpic :: String -> TicketGraph -> TicketGraph
focusEpic k tg = case find (\e -> e.key == k) tg.epics of
  Nothing -> tg
  Just picked ->
    let
      mine = map _.id (filter (\b -> b.epic == k) tg.jira)
      edges = filter (\e -> elem e.from mine || elem e.to mine) tg.graph.edges
      keepIds = mine <> concatMap (\e -> [ e.from, e.to ]) edges
      keepIt id = elem id keepIds
      others = filter (\e -> e.key /= k && any (\b -> b.epic == e.key && keepIt b.id) tg.jira) tg.epics
    in
      tg
        { graph = tg.graph { nodes = filter (\n -> keepIt n.id) tg.graph.nodes, edges = edges }
        , dim = filter keepIt tg.dim
        , jira = filter (\b -> keepIt b.id) tg.jira
        , epics = [ picked ] <> map (\e -> e { note = Just ("only what links to " <> picked.name) }) others
        }

-- | Story #428: the line over the graph with one epic picked: its stories free to start (Nothing: no such epic).
epicLead :: String -> TicketGraph -> Maybe String
epicLead k tg = epicReady k tg <#> \r ->
  let
    part w xs = if A.null xs then [] else [ w <> S.joinWith ", " (map _.key xs) <> "." ]
    ws = part ("Ready to start in " <> r.name <> ": ") r.start <> part "In progress, nothing blocks it: " r.going
  in
    if A.null ws then "Nothing in " <> r.name <> " is ready to start: each open story waits on another." else S.joinWith " " ws

-- | Story #428 (review): one epic's stories free to start, with their titles and links (Nothing: no such frame).
epicReady :: String -> TicketGraph -> Maybe EpicReady
epicReady k tg = find (\e -> e.key == k) tg.epics <#> \e ->
  let
    ready = filter (\b -> b.ready && b.epic == k) tg.jira
    item b = { key: b.id, title: fromMaybe b.id (find (\n -> n.id == b.id) tg.graph.nodes >>= _.title), url: b.url }
  in
    { name: e.name, start: map item (filter (\b -> b.cat == "new") ready), going: map item (filter (\b -> b.cat /= "new") ready) }

-- | #1928: the stories free to start, named over the graph (a phone shows one or two boxes of the top row): not
-- | started first, then in progress.
readyLine :: TicketGraph -> Array String
readyLine tg =
  let
    ready = filter _.ready tg.jira
    keys c = map _.id (filter (\b -> (b.cat == "new") == c) ready)
    part w ks = if A.null ks then [] else [ w <> S.joinWith ", " ks <> "." ]
  in
    part "Free to start: " (keys true) <> part "Unblocked, in progress: " (keys false)

-- | #1928: the line naming the stories free to start, over the key in plain text (Nothing: none).
readyLead :: TicketGraph -> Maybe String
readyLead tg = let ws = readyLine tg in if A.null ws then Nothing else Just (S.joinWith " " ws)

-- | #1907: what the boxes and arrows mean (over the graph in the lane and in the Wide sheet).
jiraKey :: String
jiraKey = "Each frame is an epic: its title, key and how many stories are ready to start. Green: nothing open blocks it (\"Ready\": not started yet). Arrow: blocker to the story that waits, inside one epic. \"Waits on\" a name: a blocker in that other epic (a key when it has no epic or is not in these lists); \"Also waits on\": it waits on a story in its own epic too (the arrow); \"+2\": two more, all named when you point at the box. Dashed box: linked, not in these lists. Faded: done. Tap a box to open it in Jira."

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
