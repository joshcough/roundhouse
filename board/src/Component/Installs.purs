-- | New versions (to-do #3300): when a new version of an app goes on a device. `card` is Settings > General's: right away
-- | (the default), a button, or only when he says so; a pause that ends by itself; an exception per app and device behind
-- | More. `section` is the Work tab's one line under the stories, drawn only while something waits; a tap opens the list,
-- | by device, with Install. The bridge keeps the choice and what waits (Bridge.Types.Installs); the words are here.
module Component.Installs
  ( card
  , section
  , headline
  , tabCount
  , untilText
  , nextMorning
  , installable
  , openKey
  ) where

import Prelude

import Bridge.Types.Installs (Change(..), Installs, Ready, When(..), allWhen, whenKey)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.Icons (foldChev)
import Component.View (testId)
import Data.Array (all, concatMap, elem, filter, find, length, nub, nubByEq, null, sortWith)
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), isJust, maybe)
import Data.String (toLower)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (ago, clock, dayText, local)

-- | How long a version he tapped Install on is drawn as asked for; not on by then, its Install comes back.
askedMs :: Number
askedMs = 600000.0

going :: Number -> Ready -> Boolean
going now r = maybe false (\t -> now - t < askedMs) r.goAt

-- | What Install all installs: all that waits, less what Claude was just told to install.
installable :: Number -> Installs -> Array Ready
installable now i = filter (not <<< going now) i.ready

-- | "3:10 PM", "8:00 AM tomorrow", "Dec 29, 8:00 AM".
untilText :: Number -> Number -> Number -> String
untilText tz now t
  | (local tz t).day == (local tz now).day = clock tz t
  | (local tz t).day == (local tz now).day + 1 = clock tz t <> " tomorrow"
  | otherwise = dayText tz now t <> ", " <> clock tz t

-- | The next morning, 8:00: tomorrow's, or today's while it is still night (before 5:00).
nextMorning :: Number -> Number -> Number
nextMorning tz now = let l = local tz now in toNumber (if l.hours < 5 then l.day else l.day + 1) * 86400000.0 + 8.0 * 3600000.0 + tz * 60000.0

versions :: Int -> String
versions n = show n <> " new version" <> (if n == 1 then "" else "s")

-- | The line's words. quiet: nothing asks for a tap (all wait for his word, a pause holds them, or Claude is on them).
headline :: Number -> Number -> Installs -> { text :: String, note :: String, quiet :: Boolean }
headline tz now i = case installable now i of
  [] -> { text: "Asked Claude to install " <> versions (length i.ready), note: "", quiet: true }
  rs | Just p <- i.pause -> { text: versions (length rs) <> " ready", note: "Installs are paused" <> maybe "" (\t -> " until " <> untilText tz now t) p.until, quiet: true }
  rs | all (\r -> r.when == WhenISay) rs -> { text: versions (length rs) <> " ready", note: "Waiting until you say so", quiet: true }
  rs -> { text: versions (length rs) <> " ready", note: "", quiet: false }

-- | The number on the Work tab: what is ready where he chose a button. Never for what waits for his word, nor in a pause.
tabCount :: Number -> Installs -> Int
tabCount now i = if isJust i.pause then 0 else length (filter (\r -> r.when /= WhenISay) (installable now i))

-- | Beside the watcher groups' folds (a device's).
openKey :: String
openKey = "installs-open"

type View = { now :: Number, tz :: Number, folds :: Array String, error :: Maybe String }

section :: forall w. View -> Installs -> Array (HH.HTML w Action)
section v i
  | null i.ready = []
  | otherwise =
      [ HH.div [ cls [ "bg-jobs", "installs", clsIf open "open", clsIf h.quiet "quiet" ], testId "ai.agents.installs", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "New versions" ]
          ( [ HH.button
                [ cls [ "bg-jobs-toggle" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FoldWatcherGroup openKey, HP.attr (HH.AttrName "aria-expanded") (if open then "true" else "false"), testId "ai.agents.installs.toggle" ]
                [ foldChev (not open)
                , HH.span [ cls [ "installs-head" ] ]
                    ( [ HH.span [ cls [ "bg-jobs-name" ] ] [ HH.text h.text ] ]
                        <> (if h.note == "" then [] else [ HH.span [ cls [ "installs-note" ], testId "ai.agents.installs.note" ] [ HH.text h.note ] ])
                    )
                ]
            ]
              <> maybe [] (\e -> [ HH.p [ cls [ "settings-warn" ], HP.attr (HH.AttrName "role") "alert", testId "ai.agents.installs.error" ] [ HH.text ("Not sent: " <> e) ] ]) v.error
              <> (if open then list else [])
          )
      ]
      where
      h = headline v.tz v.now i
      open = elem openKey v.folds
      can = installable v.now i
      list = concatMap device (nub (map _.device (sortWith (toLower <<< _.device) i.ready))) <> foot
      paused = isJust i.pause
      hint = HH.p [ cls [ "installs-hint" ] ] [ HH.text ((if paused then "You can still install one during the pause. " else "") <> "An app that is open closes when its new version goes on.") ]
      foot = [ hint ] <>
        if length can < 2 && not paused then []
        else
          [ HH.div [ cls [ "installs-foot" ] ]
              ( (if length can < 2 then [] else [ HH.button [ cls [ if paused then "chip" else "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> InstallsSet (InstallThese (map _.id can)), testId "ai.agents.installs.all" ] [ HH.text ("Install all " <> show (length can)) ] ])
                  <> (if isJust i.pause then [ endPause "ai.agents.installs.endPause" ] else [])
              )
          ]
      device d = [ HH.h4 [ cls [ "installs-device" ] ] [ HH.text d ] ] <> map row (sortWith (toLower <<< _.app) (filter (\r -> r.device == d) i.ready))
      row r =
        let
          busy = going v.now r
          since = case r.goAt of
            Just t | busy -> "Asked Claude " <> ago (v.now - t)
            Just t -> "Asked " <> ago (v.now - t) <> ", not on yet"
            Nothing -> "Ready " <> ago (v.now - r.at)
        in
          HH.div [ cls [ "installs-row" ], testId ("ai.agents.install." <> r.id) ]
            [ HH.div [ cls [ "installs-what" ] ]
                [ HH.div [ cls [ "installs-app" ] ] [ HH.text r.app, HH.text " ", HH.span [ cls [ "installs-version" ] ] [ HH.text r.version ] ]
                , HH.div [ cls [ "installs-since" ] ] [ HH.text since ]
                ]
            , HH.button
                [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled busy, HE.onClick \_ -> InstallsSet (InstallThese [ r.id ]), HP.attr (HH.AttrName "aria-label") ((if busy then "Asked: " else "Install ") <> r.app <> " " <> r.version <> " on " <> r.device), testId ("ai.agents.install." <> r.id <> ".go") ]
                [ HH.text (if busy then "Asked" else "Install") ]
            ]

endPause :: forall w. String -> HH.HTML w Action
endPause tid = HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> InstallsSet (PauseUntil 0.0), testId tid ] [ HH.text "End the pause" ]

label :: When -> String
label = case _ of
  RightAway -> "Right away"
  Button -> "Show me a button"
  WhenISay -> "Only when I say so"

help :: When -> String
help = case _ of
  RightAway -> "Claude installs it as soon as it is ready. The app closes on that device if it is open."
  Button -> "The Work tab shows a number and, under the stories, a line with what is ready. You press Install."
  WhenISay -> "No number and no reminder. It waits on the Work tab, under the stories, until you tell Claude in the chat or press Install there."

card :: forall w. { now :: Number, tz :: Number, error :: Maybe String } -> Installs -> HH.HTML w Action
card v i =
  HH.div [ cls [ "settings-card", "settings-installs" ], testId "board.installs" ]
    ( [ HH.h4 [ cls [ "settings-card-title" ], HP.id "installs-label" ] [ HH.text "New versions" ]
      , HH.p [ cls [ "settings-fact" ] ] [ HH.text "What happens when Claude has built a new version of one of your apps:" ]
      , HH.div [ HP.attr (HH.AttrName "role") "radiogroup", HP.attr (HH.AttrName "aria-labelledby") "installs-label" ] (map choice allWhen)
      , HH.p [ cls [ "settings-fact", "installs-waiting" ], HP.attr (HH.AttrName "role") "status", testId "board.installs.waiting" ]
          [ HH.text
              ( case length (installable v.now i) of
                  0 -> "No new version waits now."
                  k -> versions k <> (if k == 1 then " waits" else " wait") <> " now, on the Work tab" <> (if i.when == RightAway && not (isJust i.pause) then ". Press Install there: this choice is for the next ones." else ".")
              )
          ]
      ]
        <> pause
        <> maybe [] (\e -> [ HH.p [ cls [ "settings-warn" ], HP.attr (HH.AttrName "role") "alert", testId "board.installs.error" ] [ HH.text ("Not changed: " <> e) ] ]) v.error
        <> [ more ]
    )
  where
  choice w =
    HH.div [ cls [ "bridge-setting", "bridge-choice", clsIf (i.when == w) "bridge-picked" ], testId ("board.installs." <> whenKey w) ]
      [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
          [ HH.input [ HP.type_ HP.InputRadio, HP.name "board-installs", HP.checked (i.when == w), HE.onChecked \_ -> InstallsSet (Choose w), testId ("board.installs." <> whenKey w <> ".pick") ]
          , HH.span [ cls [ "bridge-label" ] ] [ HH.text (label w) ]
          , HH.span [ cls [ "bridge-choice-note" ] ] [ HH.text (help w) ]
          ]
      ]
  morning = nextMorning v.tz v.now
  pause =
    [ HH.div [ cls [ "installs-pause" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Pause installs", HP.attr (HH.AttrName "aria-live") "polite", testId "board.installs.pause" ]
        ( case i.pause of
            Just p ->
              [ HH.p [ cls [ "settings-fact" ] ]
                  [ HH.text
                      ( "Installs are paused" <> maybe ", with no end set" (\t -> " until " <> untilText v.tz v.now t) p.until <> (if p.why == "" then "" else " (" <> p.why <> ")") <> "." <>
                          ( case i.when of
                              RightAway -> " New versions built during the pause go on by themselves after it."
                              Button -> " The Work tab shows no number during the pause."
                              WhenISay -> ""
                          )
                      )
                  ]
              , HH.div [ cls [ "settings-actions" ] ] [ endPause "board.installs.endPause" ]
              ]
            Nothing ->
              [ HH.p [ cls [ "settings-fact" ] ] [ HH.text "Pause all installs. New versions wait until the pause is over." ]
              , HH.div [ cls [ "settings-actions" ] ]
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> InstallsSet (PauseUntil (v.now + 3600000.0)), testId "board.installs.pauseHour" ] [ HH.text "For an hour" ]
                  , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> InstallsSet (PauseUntil morning), testId "board.installs.pauseMorning" ] [ HH.text ("Until " <> untilText v.tz v.now morning) ]
                  ]
              ]
        )
    ]
  pairs = sortWith (\x -> toLower (x.app <> " " <> x.device)) (nubByEq (\a b -> is a b) (map (\e -> { app: e.app, device: e.device }) i.except <> i.known))
  is a b = toLower a.app == toLower b.app && toLower a.device == toLower b.device
  more =
    HH.details [ cls [ "settings-more" ], testId "board.installs.more" ]
      ( [ HH.summary_
            [ HH.text
                ( "More: " <> case i.except of
                    [] -> "one app on one device"
                    [ e ] -> "1 exception, " <> e.app <> " on " <> e.device
                    es -> show (length es) <> " exceptions"
                )
            ]
        ]
          <>
            ( if null pairs then [ HH.p [ cls [ "settings-more-line", "installs-line" ], testId "board.installs.none" ] [ HH.text "An app shows here once Claude has installed it, so you can choose something else for it." ] ]
              else [ HH.p [ cls [ "settings-more-line", "installs-line" ] ] [ HH.text "Choose something else for one app on one device." ] ] <> map one pairs
            )
      )
  one x =
    let
      now' = map _.when (find (is x <<< \e -> { app: e.app, device: e.device }) i.except)
    in
      HH.label [ cls [ "settings-pick" ] ]
        [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text (x.app <> " on " <> x.device) ]
        , HH.select [ HE.onValueChange \k -> InstallsSet (ChooseFor x (find (\w -> whenKey w == k) allWhen)), testId ("board.installs.for." <> x.app <> "." <> x.device) ]
            ( [ HH.option [ HP.value "", HP.selected (now' == Nothing) ] [ HH.text "As chosen above" ] ]
                <> map (\w -> HH.option [ HP.value (whenKey w), HP.selected (now' == Just w) ] [ HH.text (label w) ]) allWhen
            )
        ]
