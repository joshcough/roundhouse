-- | Lanes (#2008, docs/plans/2026-12-09-lanes-layout.md): the board's one row of up to four lanes in a saved order,
-- | each one hidden, widened or moved by him. Pure: no DOM. The same rules, numbers and test table
-- | (tests/fixtures/lanes-layout.json) as the app's Lanes.swift. How many fit is decided from the WINDOW's width with
-- | fixed thresholds and a 20 px hysteresis, never from anything the layout itself changes, so it cannot feed back.
module Component.Lanes
  ( Lane(..)
  , lanes
  , allLanes
  , jiraShown
  , extras
  , shownOnce
  , laneSlug
  , laneName
  , parseLane
  , minimum
  , Layout
  , defaultLayout
  , capacity
  , shownLanes
  , onScreen
  , room
  , widths
  , Ctx
  , dragTo
  , dragAmong
  , showLane
  , hide
  , move
  , Dir(..)
  , wide
  , wideTarget
  , resetWidth
  , graphLanes
  , graphOn
  , setGraph
  , encode
  , decode
  , migrate
  , keyStep
  , tabsOffOf
  , canHideTab
  , hideTab
  , showTab
  , canonLanes
  ) where

import Prelude

import Data.Argonaut.Core (fromArray, fromNumber, fromObject, fromString, jsonNull, stringify, toArray, toObject, toString)
import Data.Argonaut.Core as J
import Data.Int (toNumber)
import Data.Array (all, drop, elem, filter, find, findIndex, foldl, index, insertAt, length, mapMaybe, mapWithIndex, nub, null, sortWith, take, updateAt, (!!))
import Data.Int as Int
import Data.Generic.Rep (class Generic)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isNothing, maybe)
import Data.Number (isFinite)
import Data.Number as Number
import Data.Show.Generic (genericShow)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Prelude as P
import Utils.Json (parse)

-- | LJira (docs/plans/2026-12-10-jira.md) and LPlan (docs/plans/2026-12-16-stories.md section 9) are the web board's
-- | extra lanes: not in the shared table (`lanes`), and in a layout only once he has shown them (a chip puts one at the
-- | end of the order). Jira is on a bridge only when it has Jira data; Plan on every bridge (it says what to set up).
data Lane = LChat | LAgents | LTodos | LMrs | LJira | LPlan

derive instance Eq Lane
derive instance Ord Lane
derive instance Generic Lane _
instance Show Lane where
  show = genericShow

-- | The lanes in their default order (also the order `hidden` is listed in).
lanes :: Array Lane
lanes = [ LChat, LAgents, LTodos, LMrs ]

-- | Every lane the web board knows: the four, then Plan and Jira.
allLanes :: Array Lane
allLanes = lanes <> extras

-- | The web board's own lanes, each saved under its own key (`plan`, `jira`) so the four keep the shared shape.
extras :: Array Lane
extras = [ LPlan, LJira ]

-- | An extra lane has been shown at least once (it is in the order); until then it is a chip only.
shownOnce :: Lane -> Layout -> Boolean
shownOnce lane l = elem lane l.order

jiraShown :: Layout -> Boolean
jiraShown = shownOnce LJira

laneSlug :: Lane -> String
laneSlug = case _ of
  LChat -> "chat"
  LAgents -> "agents"
  LTodos -> "todos"
  LMrs -> "mrs"
  LJira -> "jira"
  LPlan -> "plan"

laneName :: Lane -> String
laneName = case _ of
  LChat -> "Chat"
  LAgents -> "Work"
  LTodos -> "To do"
  LMrs -> "MRs"
  LJira -> "Jira"
  LPlan -> "Plan"

parseLane :: String -> Maybe Lane
parseLane s = find (\l -> laneSlug l == s) allLanes

minimum :: Lane -> Number
minimum = case _ of
  LChat -> 320.0
  _ -> 280.0

chatDefault :: Number
chatDefault = 400.0

-- | ← → on a focused grip moves it this far.
keyStep :: Number
keyStep = 24.0

-- | His saved layout (device-local). `widths` holds only the lanes he dragged; `last` is the lane most recently
-- | brought on screen (it takes the last place when not everything fits).
type Layout =
  { order :: Array Lane
  , hidden :: Array Lane
  , widths :: Map Lane Number
  , last :: Maybe Lane
  , graph :: Array Lane -- #2026: the lanes drawn as a graph instead of a list (To do, MRs); none: all lists
  }

defaultLayout :: Layout
defaultLayout = { order: lanes, hidden: [], widths: M.empty, last: Nothing, graph: [] }

-- | #2026: the lanes that have a graph mode: To do (the to-do graph), MRs (the stack graph) and Plan (story #177: what
-- | blocks what). Agents is flat: none.
graphLanes :: Array Lane
graphLanes = [ LTodos, LMrs, LPlan, LJira ] -- LJira: story #363

graphOn :: Lane -> Layout -> Boolean
graphOn lane l = elem lane l.graph

-- | A lane's graph / list switch; a lane with no graph mode stays a list.
setGraph :: Lane -> Boolean -> Layout -> Layout
setGraph lane on l
  | on && elem lane graphLanes = l { graph = canon (nub (l.graph <> [ lane ])) }
  | otherwise = l { graph = filter (_ /= lane) l.graph }

-- | How many lanes fit the window: 4 from 1240, 3 from 940, 2 from 640 going up; going down a count holds until the
-- | width falls below 1220 / 920 / 620. `previous` is the last answer (Nothing at launch: the going-up column).
capacity :: Maybe Int -> Number -> Int
capacity previous w = case previous of
  Just p | up < p -> down p
  _ -> up
  where
  up = if w >= 1240.0 then 4 else if w >= 940.0 then 3 else if w >= 640.0 then 2 else 1
  down n = if n > 1 && w < downAt n then down (n - 1) else n
  downAt n = if n >= 4 then 1220.0 else if n == 3 then 920.0 else 620.0

-- | His order without the hidden lanes and the ones this bridge does not have.
shownLanes :: Layout -> Array Lane -> Array Lane
shownLanes l available = filter (\x -> not (elem x l.hidden) && elem x available) l.order

-- | The lanes on screen, left to right: all shown ones when they fit; else the first (capacity − 1) plus `last` (when
-- | it is shown and not already there) or the next one in order. Never empty: with nothing shown, the first available.
onScreen :: Layout -> Int -> Array Lane -> Array Lane
onScreen l cap available =
  let
    shown = shownLanes l available
    first = take (cap - 1) shown
  in
    if length shown == 0 then take 1 (filter (\x -> elem x available) l.order)
    else if length shown <= cap then shown
    else case l.last of
      Just x | elem x shown && not (elem x first) -> first <> [ x ]
      _ -> first <> take 1 (drop (cap - 1) shown)

-- | The room the lanes share: the window less one grip between each two.
room :: Number -> Number -> Int -> Number
room w grip n = w - grip * toNumber (P.max 0 (n - 1))

-- | Each on-screen lane's width (whole numbers; the last takes the rest, so they sum to the room exactly). A lane's
-- | own width is its dragged one, else Chat's 400, else an equal share; then left to right each is held between its
-- | minimum and what leaves the lanes after it their minimums. Holding never writes the saved width.
widths :: Layout -> Number -> Array Lane -> Array Number
widths l r on =
  let
    n = length on
    front = take (n - 1) on
    own x = case M.lookup x l.widths of
      Just w -> Just w
      Nothing -> if x == LChat then Just chatDefault else Nothing
    fixed = sum (mapMaybe own front)
    free = length (filter (isNothing <<< own) front) + 1
    share = Number.round (P.max 0.0 (r - fixed) / toNumber free)
    step acc (Tuple i x) =
      let
        after = sum (map minimum (drop (i + 1) on))
        hi = r - acc.placed - after
        w = P.max (minimum x) (P.min hi (fromMaybe share (own x)))
      in
        { placed: acc.placed + w, out: acc.out <> [ w ] }
    done = foldl step { placed: 0.0, out: [] } (mapWithIndex Tuple front)
  in
    if n == 0 then [] else done.out <> [ r - done.placed ]

-- | What a drag needs to know: the window, the previous capacity, the lanes this bridge has, the grip's width.
type Ctx = { width :: Number, previous :: Maybe Int, available :: Array Lane, grip :: Number }

-- | A drag of the grip right of `lane` to give it the width `to`: saved rounded and held between its minimum and what
-- | leaves the lanes after it their minimums. The last lane on screen (no grip) and a lane off screen: unchanged.
dragTo :: Ctx -> Lane -> Number -> Layout -> Layout
dragTo c lane to l =
  let
    on = onScreen l (capacity c.previous c.width) c.available
  in
    dragAmong (room c.width c.grip (length on)) on lane to l

-- | dragTo among given lanes sharing the room `r` (#2021: the Graph tab's [Chat, Graph], the Graph standing in Agents'
-- | place, so the grip beside Chat is held by the Graph's room, not by the lanes view's).
dragAmong :: Number -> Array Lane -> Lane -> Number -> Layout -> Layout
dragAmong r on lane to l =
  let
    ws = widths l r on
  in
    case findIndex (_ == lane) on of
      Just i | i < length on - 1 ->
        let
          placed = sum (take i ws)
          after = sum (map minimum (drop (i + 1) on))
          w = P.max (minimum lane) (P.min (r - placed - after) (Number.round to))
        in
          l { widths = M.insert lane w l.widths }
      _ -> l

-- | Show a lane: un-hidden, and it becomes `last` (so it takes the last place when not all fit). A chip only shows.
showLane :: Lane -> Layout -> Layout
showLane lane l = l { hidden = filter (_ /= lane) l.hidden, last = Just lane, order = if elem lane extras && not (shownOnce lane l) then l.order <> [ lane ] else l.order }

-- | Hide a lane; refused for the only shown one (something is always on screen).
hide :: Array Lane -> Lane -> Layout -> Layout
hide available lane l =
  let
    shown = shownLanes l available
  in
    if elem lane l.hidden || (elem lane extras && not (shownOnce lane l)) || (length shown <= 1 && elem lane shown) then l
    else l { hidden = canon (l.hidden <> [ lane ]) }

data Dir = MoveLeft | MoveRight

derive instance Eq Dir

-- | Move a lane past the nearest shown lane on that side (hidden lanes, and a lane this bridge does not have, such as a
-- | saved Jira lane on a bridge without Jira, keep their places); none there: unchanged.
move :: Array Lane -> Dir -> Lane -> Layout -> Layout
move available d lane l = fromMaybe l do
  i <- findIndex (_ == lane) l.order
  let step = if d == MoveLeft then -1 else 1
  j <- next (i + step) step
  a <- l.order !! i
  b <- l.order !! j
  o1 <- updateAt i b l.order
  o2 <- updateAt j a o1
  pure (l { order = o2 })
  where
  next j step = case index l.order j of
    Nothing -> Nothing
    Just x -> if elem x l.hidden || not (elem x available) then next (j + step) step else Just j

-- | The one-tap Wide: Chat at 45% of the window (at most 720).
wideTarget :: Number -> Number
wideTarget win = P.min 720.0 (Number.round (win * 0.45))

-- | Wide on Chat: its width becomes the target; when it is already at least that wide, its saved width is forgotten.
wide :: Number -> Layout -> Layout
wide win l =
  if fromMaybe chatDefault (M.lookup LChat l.widths) >= wideTarget win then l { widths = M.delete LChat l.widths }
  else l { widths = M.insert LChat (wideTarget win) l.widths }

resetWidth :: Lane -> Layout -> Layout
resetWidth lane l = l { widths = M.delete lane l.widths }

-- | The saved shape: { v: 1, order, hidden, widths, last }, and `graph` (#2026) only when a lane is in graph mode, so
-- | an all-lists layout is saved exactly as before. Jira and Plan live only under their own keys, `jira` and `plan`:
-- | {at, hidden, width?, last?} (at: its place in the order), written once he has shown it: the four lanes' keys keep
-- | the shared shape.
encode :: Layout -> String
encode l = stringify $ fromObject $ O.fromFoldable $
  [ Tuple "v" (fromNumber 1.0)
  , Tuple "order" (fromArray (map (fromString <<< laneSlug) (core l.order)))
  , Tuple "hidden" (fromArray (map (fromString <<< laneSlug) (core l.hidden)))
  , Tuple "widths" (fromObject (O.fromFoldable (map (\(Tuple k v) -> Tuple (laneSlug k) (fromNumber v)) (filter (\(Tuple k _) -> not (elem k extras)) (M.toUnfoldable l.widths :: Array (Tuple Lane Number))))))
  , Tuple "last" (maybe' jsonNull (fromString <<< laneSlug) (if maybe false (\x -> elem x extras) l.last then Nothing else l.last))
  ]
    <> (if null l.graph then [] else [ Tuple "graph" (fromArray (map (fromString <<< laneSlug) l.graph)) ])
    <> mapMaybe extra extras
  where
  maybe' d f = case _ of
    Just x -> f x
    Nothing -> d
  extra x = findIndex (_ == x) l.order <#> \at ->
    Tuple (laneSlug x) (fromObject (O.fromFoldable ([ Tuple "at" (fromNumber (toNumber at)), Tuple "hidden" (J.fromBoolean (elem x l.hidden)) ] <> maybe [] (\w -> [ Tuple "width" (fromNumber w) ]) (M.lookup x l.widths) <> (if l.last == Just x then [ Tuple "last" (J.fromBoolean true) ] else []))))

-- | Read a saved layout. Not JSON, not an object or not v 1: the default. Unknown lanes are dropped, a duplicate kept
-- | once, missing lanes appended in default order; every lane in the order hidden: none (with Jira and Plan too); widths only positive finite numbers. `graph`
-- | (#2026): only lanes that have a graph mode; a layout saved before it has none, so every lane loads as a list.
decode :: Maybe String -> Layout
decode text = fromMaybe defaultLayout do
  t <- text
  j <- parse t
  o <- toObject j
  v <- O.lookup "v" o >>= J.toNumber
  if v /= 1.0 then Nothing else pure unit
  let
    names k = core (mapMaybe (\x -> toString x >>= parseLane) (fromMaybe [] (O.lookup k o >>= toArray)))
    given = nub (names "order")
    order4 = given <> filter (\x -> not (elem x given)) lanes
    saved x = O.lookup (laneSlug x) o >>= toObject
    -- the extras saved, each with its place: put in from the lowest place up, so each lands where it was
    placed = sortWith _.at (mapMaybe (\x -> saved x <#> \e -> { lane: x, at: fromMaybe 1000 (O.lookup "at" e >>= J.toNumber >>= Int.fromNumber), e }) extras)
    order = foldl (\acc x -> fromMaybe (acc <> [ x.lane ]) (insertAt (P.max 0 (P.min (length acc) x.at)) x.lane acc)) order4 placed
    flag x k = (saved x >>= O.lookup k >>= J.toBoolean) == Just true
    hidden0 = canon (names "hidden" <> filter (\x -> flag x "hidden") extras)
    hidden = if all (\x -> elem x hidden0) order then [] else hidden0
    ws = fromMaybe O.empty (O.lookup "widths" o >>= toObject)
    okWidth n = if isFinite n && n > 0.0 then Just (Number.round n) else Nothing
    widthOf x = O.lookup (laneSlug x) ws >>= J.toNumber >>= okWidth
    widthsM = M.fromFoldable (mapMaybe (\x -> Tuple x <$> widthOf x) lanes <> mapMaybe (\x -> Tuple x <$> (saved x >>= O.lookup "width" >>= J.toNumber >>= okWidth)) extras)
    last = case find (\x -> flag x "last") extras of
      Just x -> Just x
      Nothing -> O.lookup "last" o >>= toString >>= parseLane >>= \x -> if elem x extras then Nothing else Just x
    graph = filter (\x -> elem x graphLanes) (canon (mapMaybe (\x -> toString x >>= parseLane) (fromMaybe [] (O.lookup "graph" o >>= toArray)))) -- not `core`: Plan has a graph
  pure { order, hidden, widths: widthsM, last, graph }

-- | A browser that has no `board.lanes` yet: Chat hidden unless the old `board.chat` was "1" (Q8).
migrate :: Maybe String -> Layout
migrate chat = defaultLayout { hidden = if chat == Just "1" then [] else [ LChat ] }

-- ---------------------------------------------------------------- hidden tabs (to-do #1007)

-- | Lanes in the board's own order, each once.
canonLanes :: Array Lane -> Array Lane
canonLanes = canon

-- | The tabs he hid on this bridge ("Hide this tab", saved on the bridge so every device leaves them out), from the
-- | slugs it serves; an unknown slug is dropped.
tabsOffOf :: Array String -> Array Lane
tabsOffOf = canon <<< mapMaybe parseLane

-- | A lane's tab may be hidden while it is on the lane bar and is not the last one there (`here`: the tabs the bar has).
canHideTab :: Array Lane -> Lane -> Boolean
canHideTab here lane = elem lane here && length here > 1

-- | The hidden tabs after "Hide this tab" on `lane`; refused (unchanged) for the last tab on the bar.
hideTab :: Array Lane -> Lane -> Array Lane -> Array Lane
hideTab here lane off = if canHideTab here lane then canon (nub (off <> [ lane ])) else off

-- | The hidden tabs after Settings' Show on `lane`.
showTab :: Lane -> Array Lane -> Array Lane
showTab lane = filter (_ /= lane)

-- ---------------------------------------------------------------- helpers

canon :: Array Lane -> Array Lane
canon xs = filter (\x -> elem x xs) allLanes

-- | The four lanes of a list (Jira and Plan are saved under their own keys).
core :: Array Lane -> Array Lane
core = filter (\x -> not (elem x extras))

sum :: Array Number -> Number
sum = foldl (+) 0.0

