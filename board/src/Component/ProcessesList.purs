-- | The Processes list on the Work tab (story #569): every test, build, server and simulator our scripts started, whose job
-- | it is, whether that job is finished, and what waits in line. What hangs or was left over comes first and says so; then
-- | the whole section stands above the jobs. Stop asks in the row first, as every Stop on this tab does.
module Component.ProcessesList
  ( Bit
  , bit
  , shownProcesses
  , headline
  , trouble
  , lineFor
  , shortCmd
  , stopKey
  , stopKeyOf
  , moreKey
  , stoppedText
  , processesDue
  , View
  , section
  ) where

import Prelude

import Bridge.Types.Process (Process, Processes)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (any, catMaybes, elem, filter, find, last, length, null, sortWith)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), contains, joinWith, split, stripPrefix, toLower)
import Data.String as S
import Data.Tuple (Tuple(..))
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (span)

-- | One row's words. tone: "bad" (left over, or still there after its test), "warn" (quiet), "ok" (running), "wait".
type Bit = { title :: String, status :: String, tone :: String, about :: String, ref :: String, note :: String }

-- | One row a thing: what only wraps another recorded one (the runner around a test) is not said twice.
shownProcesses :: Processes -> Array Process
shownProcesses ps = sortWith order (filter (\p -> not (any (\x -> x.parent == Just p.id) ps.list)) ps.list)
  where
  order p = Tuple (rank p) (Tuple (fromMaybe 0 p.place) (fromMaybe 0.0 p.startedAt))
  rank p = case (toneOf p) of
    "bad" -> 0
    "warn" -> 1
    "ok" -> 2
    _ -> 3

toneOf :: Process -> String
toneOf p
  | maybe false _.finished p.job = "bad"
  | p.quiet || p.state == "left" = "warn"
  | p.state == "waiting" = "wait"
  | otherwise = "ok"

-- | The command without the folders its words name.
shortCmd :: String -> String
shortCmd c = joinWith " " (map word (filter (_ /= "") (split (Pattern " ") c)))
  where
  word w = if S.take 1 w == "/" then fromMaybe w (last (filter (_ /= "") (split (Pattern "/") w))) else w

waited :: Number -> Process -> String
waited now p = maybe "" (\_ -> "waiting " <> since now p.askedAt) p.askedAt

nth :: Int -> String
nth n = show n <>
  ( if n `mod` 100 >= 11 && n `mod` 100 <= 13 then "th"
    else case n `mod` 10 of
      1 -> "st"
      2 -> "nd"
      3 -> "rd"
      _ -> "th"
  )

since :: Number -> Maybe Number -> String
since now = maybe "" (\t -> span (max 0.0 (now - t)))

bit :: Boolean -> Number -> Process -> Bit
bit cleans now p =
  { title:
      ( case p.kind of
          "server" -> "Server: "
          "simulator" -> "Simulator"
          _ -> ""
      ) <> (if p.kind == "simulator" then "" else shortCmd p.cmd)
  , tone: toneOf p
  , status: case toneOf p of
      "bad" -> joinWith " · " (filter (_ /= "") [ "Left over", maybe "" (\_ -> "running " <> since now p.startedAt) p.startedAt ])
      "warn" | p.quiet -> "Quiet for " <> since now p.quietSince
      "warn" -> "Left by a test that ended"
      "wait" -> joinWith " · " (filter (_ /= "") [ maybe "Waiting" (\n -> nth n <> " in line") p.place, waited now p ])
      _ -> "Running " <> since now p.startedAt
  , about: case p.job of
      Nothing -> "Job not known"
      Just j | j.main -> "Claude's main session"
      Just j -> j.label
  -- the story or to-do the job is for, as its own page numbers it
  , ref: case p.job of
      Just j | Just st <- j.story -> "Story " <> fromMaybe st (last (split (Pattern "/") st))
      Just j | Just n <- j.todo -> "To-do #" <> show n
      _ -> ""
  , note: joinWith " "
      ( filter (_ /= "")
          [ case p.job of
              Just j | j.finished -> "Its job finished" <> maybe "" (\t -> " " <> since now (Just t) <> " ago") j.finishedAt <> "."
              Just j | not j.main && p.sure == "likely" -> "By its folder."
              _ -> ""
          , case p.stopAt of
              Just _ | not cleans -> ""
              Just t | t > now -> "Stops by itself in " <> span (t - now) <> "."
              Just _ -> "Stops by itself at the next check."
              _ -> ""
          , if p.quiet && toneOf p == "warn" then "No output, no activity: probably stuck." else ""
          ]
      )
  }

-- | The heading's words: what is wrong first, else that nothing is.
headline :: Array Process -> String
headline ps
  | null ps = "nothing is running"
  | trouble ps = counts (filter (\p -> elem (toneOf p) [ "bad", "warn" ]) ps)
  | otherwise = counts ps <> " · nothing hangs"

counts :: Array Process -> String
counts ps = joinWith " · " (catMaybes [ count "bad" "left over", count "warn" "quiet", count "ok" "running", count "wait" "waiting" ])
  where
  count t w = let n = length (filter (\p -> toneOf p == t) ps) in if n == 0 then Nothing else Just (show n <> " " <> w)

trouble :: Array Process -> Boolean
trouble = any (\p -> elem (toneOf p) [ "bad", "warn" ])

-- | On a job's own line, in few words (a phone's line has room for no more): a test of it went quiet ("Test quiet 19m"),
-- | else its test waits in line ("2nd in line"), the one furthest ahead. `spoken` is the whole sentence.
lineFor :: Number -> Maybe Processes -> String -> Maybe { text :: String, spoken :: String, tone :: String }
lineFor now ps id = case find (\x -> x.quiet && mine x) (maybe [] shownProcesses ps) of
  Just q -> Just { text: "Test quiet " <> since now q.quietSince, spoken: "Test quiet for " <> since now q.quietSince, tone: "orange" }
  Nothing -> (\p -> { text: maybe "In line to test" (\n -> nth n <> " in line") p.place, spoken: inLine now p, tone: "grey" }) <$> find waits (maybe [] shownProcesses ps)
  where
  mine x = maybe false (\j -> j.id == id) x.job
  waits x = x.state == "waiting" && mine x

-- | What came of a Stop, by name: its row is gone by then.
stoppedText :: Maybe Processes -> String -> String
stoppedText ps id = maybe "Stopped." (\p -> let b = bit false 0.0 p in "Stopped: " <> b.about <> " · " <> b.title) (find (\p -> p.id == id) (maybe [] _.list ps))

inLine :: Number -> Process -> String
inLine now p = "In line for a test: " <> joinWith " · " (filter (_ /= "") [ maybe "" nth p.place, waited now p ])

-- | A process in the Work tab's one open Stop question (State.stopAsk), beside the rows' ids.
stopKey :: String -> String
stopKey id = "process:" <> id

stopKeyOf :: String -> Maybe String
stopKeyOf = stripPrefix (Pattern "process:")

-- | How often the board asks: the list moves in minutes.
processesDue :: Maybe Number -> Number -> Boolean
processesDue at now = maybe true (\t -> now - t >= 15000.0) at

-- | Beside the watcher groups' folds (a device's): in it, the calm rows show under the troubled ones too.
moreKey :: String
moreKey = "processes-more"

-- | `more`: moreKey is in that list. While something hangs the section stands above the jobs, so only what is wrong shows
-- | there and the rest is one line; else every row shows.
type View = { now :: Number, more :: Boolean, filter :: String, stopAsk :: Maybe String, sending :: Array String, note :: Maybe { id :: String, text :: String } }

section :: forall w. View -> Processes -> Array (HH.HTML w Action)
section v ps =
  if null all || (v.filter /= "" && null rows) then said
  else
    [ HH.h3 [ cls [ "group", "process-head" ], testId "ai.agents.group.processes" ]
        [ HH.text "Processes"
        , HH.text " "
        , HH.span [ cls [ "process-line", clsIf (trouble all) "trouble", clsIf (not (any (\p -> toneOf p == "bad") all)) "quiet" ], testId "ai.agents.processes.line" ] [ HH.text (headline all) ]
        ]
    ] <> said <> map row first <> moreLine <> (if folding && not v.more then [] else map row rest)
  where
  all = shownProcesses ps
  rows = filter match all
  folding = trouble rows && v.filter == ""
  bad p = elem (toneOf p) [ "bad", "warn" ]
  first = if folding then filter bad rows else rows
  rest = if folding then filter (not <<< bad) rows else []
  moreLine =
    if null rest then []
    else [ HH.button [ cls [ "more", "process-more" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FoldWatcherGroup moreKey, HP.attr (HH.AttrName "aria-expanded") (if v.more then "true" else "false"), testId "ai.agents.processes.more" ] [ HH.text (if v.more then "Hide the " <> show (length rest) <> " that run well" else "Show " <> show (length rest) <> " more: " <> counts rest) ] ]
  match p = v.filter == "" || contains (Pattern (toLower v.filter)) (toLower (p.cmd <> " " <> maybe "" _.label p.job))
  -- what came of a Stop: its row is gone by then, so it is said under the heading
  said = case v.note of
    Just n | isJust (stopKeyOf n.id) -> [ HH.div [ cls [ "row", "process-said", "dim" ], HP.attr (HH.AttrName "role") "status", testId "ai.agents.processes.note" ] [ HH.text n.text ] ]
    _ -> []
  row p =
    let
      b = bit ps.cleans v.now p
      key = stopKey p.id
      asking = v.stopAsk == Just key
      busy = elem key v.sending
      tid = "ai.agents.process." <> p.id
    in
      HH.div [ cls [ "row", "agent", "process-row", "process-" <> b.tone ], HP.title p.cmd, testId tid ]
        ( [ HH.div [ cls [ "process-main" ] ]
              [ HH.span [ cls [ "watcher-dot" ], HP.attr (HH.AttrName "aria-hidden") "true" ] []
              , HH.div [ cls [ "process-text" ] ]
                  [ HH.div [ cls [ "process-top" ] ]
                      [ HH.span [ cls [ "process-about" ], testId (tid <> ".job") ] ([ HH.text b.about ] <> if b.ref == "" then [] else [ HH.span [ cls [ "process-ref" ] ] [ HH.text (" " <> b.ref) ] ])
                      , HH.span [ cls [ "process-status" ], testId (tid <> ".status") ] [ HH.text b.status ]
                      ]
                  , HH.div [ cls [ "process-cmd" ] ] [ HH.text b.title ]
                  , if b.note == "" then HH.text "" else HH.div [ cls [ "process-note" ], testId (tid <> ".note") ] [ HH.text b.note ]
                  ]
              , if not p.known || asking then HH.text ""
                else HH.button [ cls [ "chip", "process-stop" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> StopAsk key, testId ("ai.agents.stop." <> key), HP.title "Stop it (asks first)", HP.attr (HH.AttrName "aria-label") ("Stop " <> b.title <> " of " <> b.about) ] [ HH.text (if busy then "Stopping..." else "Stop") ]
              ]
          ]
            <>
              if not asking then []
              else
                [ HH.div [ cls [ "fix-ask" ], HP.attr (HH.AttrName "role") "alert", testId ("ai.agents.stop.ask." <> key) ]
                    [ HH.div [] [ HH.text (question p) ]
                    , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StopCancel, testId ("ai.agents.stop.cancel." <> key) ] [ HH.text "Cancel" ]
                    , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> StopSend key, testId ("ai.agents.stop.confirm." <> key) ] [ HH.text "Stop it" ]
                    ]
                ]
        )
  question p = case p.job of
    Just j | j.finished -> "Stop it? Its job is finished; nothing waits for it."
    _ | p.state == "waiting" -> "Take it out of the line? The job that asked for it is still at work."
    Just _ -> "Stop it? The job that started it is still at work and loses this run."
    Nothing -> "Stop it? It is not known which job started it."
