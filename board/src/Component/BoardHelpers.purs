-- | The board shell's pure logic: which requests a poll round makes (plan D5), which panes the lanes put on screen
-- | (Component.Lanes decides from the window's width; #2008), and the routes in the URL hash.
module Component.BoardHelpers
  ( Pane(..)
  , panes
  , paneName
  , changeWords
  , questionsLine
  , questionsParts
  , paneSlug
  , parsePane
  , Route
  , parseRoute
  , Poll(..)
  , PollState
  , nextPolls
  , lanePane
  , paneLane
  , grip
  , View
  , ViewIn
  , boardView
  , ChatKey(..)
  , chatKey
  , tabAfterHide
  , gripDrag
  , dragSlop
  , pastSlop
  , Problem(..)
  , startProblem
  , tokenProblem
  , problemNotice
  ) where

import Prelude

import Data.Generic.Rep (class Generic)
import Data.Show.Generic (genericShow)

import Component.Reconnect (retryDelay)
import Component.Lanes (Lane(..), Layout, allLanes, dragAmong, onScreen, room, widths)
import Data.Array (elem, head, length, take)
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Number (abs)
import Data.String (toLower)

data Pane = Agents | Todos | Changes | Chat | Jira | Plan

derive instance Eq Pane
derive instance Generic Pane _
instance Show Pane where
  show = genericShow

derive instance Ord Pane

panes :: Array Pane
panes = [ Agents, Todos, Changes ]

paneName :: Pane -> String
paneName = case _ of
  Agents -> "Work"
  Todos -> "To do"
  Changes -> "MRs"
  Chat -> "Chat"
  Jira -> "Jira"
  Plan -> "Plan"

-- | To-do #974: the words for a change on this bridge (the MRs lane's title, a reply chip's "MR 12"). A GitLab bridge
-- | says MR / MRs, a GitHub one PR / PRs. The coordinator's own words (--changes-names) are kept unless they are one
-- | host's word on the other host's bridge. host: the code host's id (Nothing: an older bridge, which says MRs).
-- | The header's "1 question for you: answer in Chat": n open question cards; chatOn: Chat is on screen, its card with
-- | it, so the line would only point at what is already there (to-do #2017). Nothing: no line.
questionsLine :: Int -> Boolean -> Maybe String
questionsLine n chatOn = (\p -> p.short <> p.rest) <$> questionsParts n chatOn

-- | The same line in two parts: "1 question" and " for you: answer in Chat". A phone's header shows the first part only
-- | (to-do #2306: the whole sentence was cut to "1 question fo…" at 320 px).
questionsParts :: Int -> Boolean -> Maybe { short :: String, rest :: String }
questionsParts n chatOn
  | n <= 0 || chatOn = Nothing
  | n == 1 = Just { short: "1 question", rest: " for you: answer in Chat" }
  | otherwise = Just { short: show n <> " questions", rest: " for you: answer in Chat" }

changeWords :: Maybe String -> Maybe { one :: String, many :: String } -> { one :: String, many :: String }
changeWords host names = case host, names of
  Just _, Just n | not (forgeWord n.one || forgeWord n.many) -> n
  Just "gitlab", _ -> { one: "MR", many: "MRs" }
  Just "github", _ -> { one: "PR", many: "PRs" }
  _, Just n -> n
  _, Nothing -> { one: "MR", many: paneName Changes }
  where
  forgeWord w = elem (toLower w) [ "mr", "mrs", "pr", "prs", "merge request", "merge requests", "pull request", "pull requests" ]

paneSlug :: Pane -> String
paneSlug = case _ of
  Agents -> "agents"
  Todos -> "todos"
  Changes -> "mrs"
  Chat -> "chat"
  Jira -> "jira"
  Plan -> "plan"

parsePane :: String -> Maybe Pane
parsePane s = case s of
  "agents" -> Just Agents
  "todos" -> Just Todos
  "mrs" -> Just Changes
  "chat" -> Just Chat
  "jira" -> Just Jira
  "plan" -> Just Plan
  _ -> Nothing

-- | A hash route: a lane, and whether it asks for that lane's graph. #2026: the Graph is no longer a tab; the old
-- | `#/graph` (bookmarks, links in notes) opens the To do lane in graph mode.
type Route = { pane :: Pane, graph :: Boolean }

parseRoute :: String -> Maybe Route
parseRoute = case _ of
  "graph" -> Just { pane: Todos, graph: true }
  s -> (\p -> { pane: p, graph: false }) <$> parsePane s

data Poll = PollAgents | PollAgentsAll | PollTodos | PollStatus | PollThread | PollChanges | PollGraph | PollJira | PollStories | PollWatchers | PollProcesses

derive instance Eq Poll
derive instance Generic Poll _
instance Show Poll where
  show = genericShow

type PollState =
  { visible :: Boolean
  , failures :: Int
  , lastRound :: Number
  , agentsAllAt :: Number
  , todosLast :: Int
  , changesHint :: Maybe Int
  , changesSeen :: Maybe Int
  , changesAt :: Number
  , graphOn :: Boolean
  , graphLast :: Maybe Int
  }

-- | Every 3 s while the page is visible (10 s after three failed rounds; nothing while hidden): agents (the whole list
-- | every 30 s, else what changed), to-dos, status and the thread; changes when the to-do answer's hint moved or every
-- | 30 s; the to-do graph only while the To do lane is on screen in graph mode and the to-dos moved since it was drawn
-- | (the MR graph is drawn from the changes and to-dos already polled).
nextPolls :: PollState -> Number -> Array Poll
nextPolls s now
  | not s.visible = []
  | now - s.lastRound < retryDelay s.failures = [] -- #141: 3 s; after a failed round 1, 2, 4, 8, then 10 s (Component.Reconnect)
  | otherwise =
      [ if now - s.agentsAllAt >= 30000.0 then PollAgentsAll else PollAgents, PollTodos, PollStatus, PollThread ]
        <> (if s.changesHint /= s.changesSeen || now - s.changesAt >= 30000.0 then [ PollChanges ] else [])
        <> (if s.graphOn && s.graphLast /= Just s.todosLast then [ PollGraph ] else [])

-- | A lane's pane and back.
lanePane :: Lane -> Pane
lanePane = case _ of
  LChat -> Chat
  LAgents -> Agents
  LTodos -> Todos
  LMrs -> Changes
  LJira -> Jira
  LPlan -> Plan

paneLane :: Pane -> Maybe Lane
paneLane = case _ of
  Chat -> Just LChat
  Agents -> Just LAgents
  Todos -> Just LTodos
  Changes -> Just LMrs
  Jira -> Just LJira
  Plan -> Just LPlan

-- | The one grip between two lanes, in px (the web's 1 px line; the app states 12 pt).
grip :: Number
grip = 1.0

-- | What the panes row draws: the panes on screen left to right, each one's width (the last takes the rest), and
-- | the lanes that have a grip on their right. (#2026: a graph is drawn inside its own lane, so the lanes are the view.)
type View = { panes :: Array Pane, widths :: Array Number, grips :: Array Lane, lanes :: Array Lane }

-- | What a view is drawn from: his layout, how many lanes fit, and the window's width. The lanes in the layout's order
-- | are the ones this bridge has: the board leaves Jira out of it while the bridge has no Jira data (Lanes.allLanes).
type ViewIn = { layout :: Layout, cap :: Int, width :: Number }

boardView :: ViewIn -> View
boardView v =
  let
    ls = onScreen v.layout v.cap allLanes
    ws = widths v.layout (room v.width grip (length ls)) ls
  in
    { panes: map lanePane ls
    , widths: ws
    , grips: take (length ls - 1) ls
    , lanes: ls
    }

-- | `c` (#2021): Chat shown but waiting behind its chip (not on screen) comes on screen, as a tap on the chip does;
-- | on screen it is hidden; hidden it is shown.
data ChatKey = BringChat | HideChat | ShowChat

derive instance Eq ChatKey
derive instance Generic ChatKey _
instance Show ChatKey where
  show = genericShow

chatKey :: { shown :: Boolean, on :: Boolean } -> ChatKey
chatKey c
  | c.shown && not c.on = BringChat
  | c.shown = HideChat
  | otherwise = ShowChat

-- | The tab (and so the hash) after a hide or a route (#2021): a lane he has hidden never holds it; it goes to the
-- | first lane on screen. Shown lanes keep it.
tabAfterHide :: ViewIn -> Pane -> Pane
tabAfterHide v p = case paneLane p of
  Just l | elem l v.layout.hidden -> fromMaybe Agents (head (boardView v).panes)
  _ -> p

-- | A grip drag in what is drawn (#2021): the lanes view.
gripDrag :: ViewIn -> Lane -> Number -> Layout
gripDrag v lane to =
  let
    ls = (boardView v).lanes
  in
    dragAmong (room v.width grip (length ls)) ls lane to v.layout

-- | A pointer on a grip that moves less than this is a click, not a drag (#2021: 1 px of jitter saved a width).
dragSlop :: Number
dragSlop = 3.0

pastSlop :: Number -> Number -> Boolean
pastSlop from x = abs (x - from) >= dragSlop

-- | What stops the board drawing its lanes. NoKey: a browser page that came without its key. NeedToken: the browser's
-- | token form. AppToken: the app's bundled board got a 401; the token is the app's (Settings), never the page's, so a
-- | plain notice and no form (docs/plans/2026-12-11-native-shell.md, step 2). Refusing: every request refused.
data Problem = NoKey | NeedToken | AppToken | Refusing

derive instance Eq Problem
derive instance Generic Problem _
instance Show Problem where
  show = genericShow

-- | At start: in the app there is no key, and none is needed.
startProblem :: { key :: String, native :: Boolean } -> Maybe Problem
startProblem i = if not i.native && i.key == "" then Just NoKey else Nothing

-- | A 401: the browser asks for the token; the app's board says where it is set.
tokenProblem :: Boolean -> Problem
tokenProblem native = if native then AppToken else NeedToken

-- | The notice a problem draws (title, body); Nothing for NeedToken, which draws the token form.
problemNotice :: Boolean -> Problem -> Maybe { title :: String, body :: String }
problemNotice native = case _ of
  NoKey -> Just { title: "Open the board on the Mac that runs the bridge.", body: "This page came without its key: the bridge gives it only to a browser on its own Mac." }
  NeedToken -> Nothing
  AppToken -> Just { title: "This bridge wants its token: set it in the app's Settings.", body: "The board shows again once the token is right." }
  Refusing
    | native -> Just { title: "The bridge refuses this app's board.", body: "Every request from the board was refused. The native window is in Settings." }
    | otherwise -> Just { title: "This browser does not send what the bridge checks: use Brave or Chrome.", body: "Every request from this page was refused." }
