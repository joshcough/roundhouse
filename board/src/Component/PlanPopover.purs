-- | The plan usage popover (msg #1854): a tap on the header's plan chip opens a small panel under it with one row per
-- | window the bridge sent (this week, the 5-hour window, a per-model week such as "This week, Fable", a spend limit):
-- | a thin bar of the percent used, a tick for how much of the window's time has gone, and when it resets. Then when
-- | the reading was taken, and a link to Settings > Tokens. Pure: the clock comes in.
module Component.PlanPopover
  ( popover
  , rows
  , legend
  , PlanRow
  , updatedText
  , pacingNow
  , pauseText
  , pauseStep
  , pinHours
  , hoursText
  , PacingIn
  , FinishDraft
  , finishShown
  , finishStart
  , finishMs
  , finishProblem
  ) where

import Prelude

import Bridge.Types.PlanUsage (Pacing, PlanUsage, countsTo, dayClock, dollarsOf, nbLabel, paceTone, resetText, restartWords, usedPct, windowLenMs, windowPace, windowReset)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (any, elemIndex, filter, find, index, sortWith)
import Data.Foldable (maximum)
import Data.Int (fromString, round, toNumber)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), split)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Utils.Time (ago, local, monthDay)

type PlanRow = { key :: String, name :: String, used :: Number, pct :: String, elapsed :: Maybe Number, resets :: String, extra :: String, tone :: String, word :: String, line :: String }

-- | The rows, in a fixed order: the week, the 5-hour window, any per-model week, the spend limit.
rows :: Number -> Number -> PlanUsage -> Array PlanRow
rows tz now p = map row (sortWith rank p.windows)
  where
  rank w = case w.key of
    "seven_day" -> 0
    "five_hour" -> 1
    "spend_limit" -> 3
    _ -> 2
  row w =
    let
      says = windowPace now p.pacing w
    in
      { key: w.key
      , name: nbLabel w.label
      , used: w.used
      , pct: usedPct w
      , elapsed: elapsed w
      , resets: "resets " <> windowReset tz now w
      , extra: dollarsOf w
      , tone: says.tone
      , word: says.word
      , line: says.line
      }
  -- how much of the window's time has gone (0..1); a spend limit with no known period has no tick
  elapsed w = case windowLenMs w of
    Just len -> let to = countsTo now p.pacing w in Just (max 0.0 (min 1.0 (1.0 - (to - now) / (len - (w.resetsAt - to)))))
    Nothing -> Nothing

-- | To-do #2198: the popover's key, only for what its bars show: the blue fill (used), the tick (some window has a time), amber (some window
-- | is over pace, or used up or paused) and red (far over pace). Each colour with its words: the class and the text.
legend :: Array PlanRow -> Array { key :: String, text :: String }
legend rs =
  (if any (\r -> r.tone == "") rs then [ { key: "used", text: "used" } ] else [])
    <> (if any (\r -> r.elapsed /= Nothing) rs then [ { key: "tick", text: "time gone" } ] else [])
    <> (if any (\r -> r.tone == "warn") rs then [ { key: "warn", text: warnWord } ] else [])
    <> (if any (\r -> r.tone == "bad") rs then [ { key: "bad", text: "far over pace" } ] else [])
  where
  warnWord = if any (\r -> r.tone == "warn" && r.word == "over pace") rs then "over pace" else maybe "over pace" _.word (find (\r -> r.tone == "warn") rs)

-- | "Updated 3m ago" from the newest reading; "" when none says when.
updatedText :: Number -> PlanUsage -> String
updatedText now p =
  let
    at = case p.at of
      Just a -> Just a
      Nothing -> maximum (filter (_ > 0.0) (map _.at p.windows))
  in
    case at of
      Just a -> "Updated " <> ago (max 0.0 (now - a))
      Nothing -> ""

-- | To-do #1952: what the Pacing section needs besides the rules: whether this board may change them (every board since
-- | to-do #2489: the bridge refuses an unpaired one, and its refusal shows as the error) and
-- | the bridge's refusal of the last step.
-- | Story #505: draft: the pin being set (its count and hours), Nothing while closed.
type PacingIn = { editable :: Boolean, error :: Maybe String, draft :: Maybe { count :: Int, hours :: Int }, finish :: Maybe FinishDraft }

-- | To-do #3388: the finish time being picked: the day (days since 1970 in his zone) and the time field's own "HH:MM"
-- | ("" while it is half typed).
type FinishDraft = { day :: Int, time :: String }

-- | Is "Finish by" in the window: a paced bridge with a week to finish (none on an older bridge).
finishShown :: Pacing -> Boolean
finishShown p = p.mode /= "off" && isJust p.weekEnd

-- | Where the picker starts: the time already set, else 9:00 AM on the day the week ends, else an hour before the end
-- | (the end a minute off, when even that has passed).
finishStart :: Number -> Number -> Number -> Maybe Number -> FinishDraft
finishStart tz now weekEnd set = case set of
  Just at -> draftOf at
  Nothing | ok nine -> { day: end.day, time: "09:00" }
  Nothing -> draftOf (if weekEnd - 3600000.0 > now then weekEnd - 3600000.0 else weekEnd - 60000.0)
  where
  end = local tz weekEnd
  nine = fromMaybe 0.0 (finishMs tz { day: end.day, time: "09:00" })
  ok at = at > now && at < weekEnd
  draftOf at = let l = local tz at in { day: l.day, time: two l.hours <> ":" <> two l.minutes }
  two n = (if n < 10 then "0" else "") <> show n

-- | The picked day and time as ms; Nothing while the time is not whole.
finishMs :: Number -> FinishDraft -> Maybe Number
finishMs tz d = case map fromString (split (Pattern ":") d.time) of
  [ Just h, Just m ] -> Just ((toNumber (d.day * 24 + h) * 60.0 + toNumber m + tz) * 60000.0)
  _ -> Nothing

-- | Why the picked time cannot be set; Nothing when it can.
finishProblem :: Number -> Number -> Number -> FinishDraft -> Maybe String
finishProblem tz now weekEnd d = case finishMs tz d of
  Nothing -> Just "Pick a time."
  Just at
    | at <= now -> Just "That time has passed. Pick a later one."
    | at >= weekEnd -> Just ("Pick a time before the week ends, " <> dayClock tz now weekEnd <> ".")
    | otherwise -> Nothing

-- | The lengths a pin can run, in hours (the bridge takes up to a week).
pinHours :: Array Int
pinHours = [ 1, 2, 4, 8, 12, 24, 48, 72, 168 ]

-- | "4 hours", "1 day", "1 week".
hoursText :: Int -> String
hoursText h
  | h == 168 = "1 week"
  | h >= 24 && h `mod` 24 == 0 = let d = h / 24 in show d <> (if d == 1 then " day" else " days")
  | otherwise = show h <> (if h == 1 then " hour" else " hours")

-- | "95%", or "Never" at 100 (the rules never pause; a used-up plan still stops work).
pauseText :: Int -> String
pauseText n = if n >= 100 then "Never" else show n <> "%"

-- | The pause's next number up or down (to-do #3734): one by one from 90 to 100, round fives below. Past an end it
-- | answers a number out of range (45, 101), so that button is off.
pauseStep :: Boolean -> Int -> Int
pauseStep up n
  | up = if n >= 90 then n + 1 else (n / 5 + 1) * 5
  | otherwise = if n > 90 then n - 1 else (n - 1) / 5 * 5

-- | Story #505: which mode is in force and why, in one line, the same words for the week in every mode (under, on or
-- | over pace, by the rule that colours the bars: paceTone):
-- | "Auto: under pace (38% used, 52% of the week gone) → up to 2 of 3 workers at once",
-- | "Pinned: up to 2 workers until today 6:30 PM, then Auto", "Paused: 96% of the week used (pause at 95%) → no new workers".
pacingNow :: Number -> Number -> Pacing -> String
pacingNow tz now p = let l = pacingLine tz now p in l.before <> l.word <> l.after

-- | The same line in three pieces, so its pace word can take the bar's colour (tone "": no colour).
pacingLine :: Number -> Number -> Pacing -> { before :: String, word :: String, tone :: String, after :: String }
pacingLine tz now p = case p.rule of
  "paused" -> plain $ "Paused: " <> maybe "" (\u -> show (round u) <> "% of the week used ") p.usedNow <> "(pause at " <> show p.pauseAt <> "%) → no new workers"
  "off" -> plain $ "Not paced on this bridge → up to " <> workers p.limit <> " at once"
  "pin" -> plain $ "Pinned: " <> upTo p.limit <> maybe "" (\x -> " until " <> resetText tz now x.until) p.pin <> ", then Auto"
  "auto" -> { before: "Auto: ", word: maybe "no weekly reading yet, so the most" _.word pace, tone: maybe "" _.tone pace, after: weekTail <> " → " <> (if p.limit <= 0 then "no new workers" else "up to " <> show p.limit <> " of " <> workers p.max <> " at once") }
  -- the bridge asked the same rule: "ahead" is over pace
  r ->
    let
      word = if r == "ahead" then "over pace" else if map _.word pace == Just "used up" then "used up" else "not over pace"
      tone = if word == "not over pace" then "" else maybe "warn" (\x -> if x.tone == "" then "warn" else x.tone) pace
    in
      { before: "Manual: ", word, tone, after: weekTail <> " → " <> upTo p.limit <> (if p.limit > 0 then " at once" else "") }
  where
  plain t = { before: t, word: "", tone: "", after: "" }
  workers n = show n <> (if n == 1 then " worker" else " workers")
  upTo n = if n <= 0 then "no new workers" else "up to " <> workers n
  pace = case p.usedNow, p.evenNow of
    Just u, Just e -> let t = paceTone u e in Just (if t.tone /= "" && round u >= 100 then t { word = "used up" } else t)
    _, _ -> Nothing
  weekTail = case p.usedNow, p.evenNow of
    Just u, Just e -> " (" <> show (round u) <> "% used, " <> show (round e) <> gone
    _, _ -> ""
  gone = if isJust p.finishBy then "% of the time to finish gone)" else if isJust p.restarted then "% of the time since the reset gone)" else "% of the week gone)"

popover :: forall w. Number -> Number -> Boolean -> PacingIn -> Maybe PlanUsage -> HH.HTML w Action
popover tz now open pin = case _ of
  Just p | open ->
    HH.div
      [ cls [ "plan-pop" ], HP.id "plan-popover", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Plan usage", testId "board.planPopover" ]
      ( maybe [] finishView p.pacing
          <> map line (rows tz now p)
          <> legendView (legend (rows tz now p))
          <> pacingView p.pacing
          <> [ HH.div [ cls [ "plan-pop-foot" ] ]
                 [ HH.span [ cls [ "plan-pop-updated" ], testId "board.planPopover.updated" ] [ HH.text (updatedText now p) ]
                 , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HP.id "plan-settings-link", HE.onClick \_ -> PlanPopSettings, testId "board.planPopover.settings" ] [ HH.text "Usage settings" ]
                 ]
             ]
      )
  _ -> HH.text ""
  where
  -- to-do #3388: "Finish by", first in the window: the time the week's pace runs to, his own or the week's end. Set, it
  -- says where the use stands against it, and the real reset stays as the smaller line
  finishView pc = case pc.weekEnd of
    Just end | finishShown pc ->
      [ HH.div [ cls [ "plan-finish" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Finish by", testId "board.planPopover.finish" ]
          ( case pin.finish of
              Just d | pin.editable -> finishHead pc end <> finishPick end d
              _ | isJust pc.finishBy -> finishHead pc end <>
                [ HH.div [ cls [ "plan-pace-actions" ] ] [ finishBtn "clear" "Back to the week's end" PacingFinishClear, change pc end ] ]
              _ -> [ HH.div [ cls [ "plan-pace-row" ] ] (finishHead pc end <> [ change pc end ]) ]
          )
      ]
    _ -> []
  finishHead pc end = case pc.finishBy of
    Just at ->
      [ HH.div [ cls [ "plan-pace-label" ], HP.attr (HH.AttrName "aria-live") "polite", testId "board.planPopover.finish.now" ]
          ( [ HH.span [ cls [ "plan-finish-by" ] ] [ HH.text ("Finish by " <> dayClock tz now at) ] ]
              <> finishPace pc
              <> [ HH.span [ cls [ "plan-pop-sub" ] ] [ HH.text ("The week itself ends " <> dayClock tz now end <> "." <> (if pc.pauseAt < 100 then " An even pace reaches 100% at your time. New work still pauses at " <> show pc.pauseAt <> "%." else "")) ] ]
          )
      ]
    Nothing ->
      [ HH.div [ cls [ "plan-pace-label" ], testId "board.planPopover.finish.now" ]
          [ HH.span_ [ HH.text "Finish by" ], HH.span [ cls [ "plan-pop-sub" ] ] [ HH.text ((if isJust pin.finish then "Now: " else "") <> dayClock tz now end <> ", when the week ends") ] ]
      ]
  finishPace pc = case pc.usedNow, pc.evenNow of
    Just u, Just e ->
      let
        t = paceTone u e
      in
        [ HH.span_ [ HH.text (show (round u) <> "% used, " <> show (round e) <> "% would be even · "), HH.span [ cls [ if t.tone == "" then "" else "plan-pop-" <> t.tone ] ] [ HH.text (if round u >= 100 then "used up" else t.word) ] ] ]
    _, _ -> []
  change pc end =
    HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.id "plan-finish-change", HP.disabled (not pin.editable), HP.attr (HH.AttrName "aria-label") "Change the finish time", HE.onClick \_ -> PacingFinishDraft (Just (finishStart tz now end pc.finishBy)), testId "board.planPopover.finish.change" ] [ HH.text "Change" ]
  finishBtn key word act = HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (not pin.editable), HE.onClick \_ -> act, testId ("board.planPopover.finish." <> key) ] [ HH.text word ]
  finishPick end d =
    let
      problem = finishProblem tz now end d
      noon = (toNumber d.day * 1440.0 + 720.0 + tz) * 60000.0
      dayWord = if d.day == (local tz now).day then "Today" else fromMaybe "" (index weekdays ((d.day + 4) `mod` 7))
    in
      [ HH.div [ cls [ "plan-pace-row" ], testId "board.planPopover.finish.day" ]
          [ HH.div [ cls [ "plan-pace-label" ] ] [ HH.span [ HP.id "pace-finishDay-label" ] [ HH.text "Day" ], HH.span [ cls [ "plan-pop-sub" ] ] [ HH.text (monthDay tz noon) ] ]
          , HH.div [ cls [ "plan-pace-step" ] ]
              [ dayBtn "\x2212" "Earlier day" (d.day - 1) (d.day > (local tz now).day)
              , HH.span [ cls [ "plan-pace-val", "plan-finish-day" ], HP.attr (HH.AttrName "aria-live") "polite", testId "board.planPopover.finish.day.value" ] [ HH.text dayWord ]
              , dayBtn "+" "Later day" (d.day + 1) (d.day < (local tz (end - 1.0)).day)
              ]
          ]
      , HH.label [ cls [ "plan-pace-row" ], HP.for "plan-finish-time" ]
          [ HH.span [ cls [ "plan-pace-label" ] ] [ HH.text "Time" ]
          , HH.input [ cls [ "plan-finish-time" ], HP.id "plan-finish-time", HP.type_ HP.InputTime, HP.value d.time, HE.onValueInput \v -> PacingFinishDraft (Just d { time = v }), HE.onKeyDown (PacingFinishKey (isJust problem)), testId "board.planPopover.finish.time" ]
          ]
      , HH.div [ cls ([ "plan-pop-sub" ] <> (if isJust problem then [ "plan-pop-warn" ] else [])), HP.attr (HH.AttrName "aria-live") "polite", testId "board.planPopover.finish.note" ] [ HH.text (fromMaybe ("The week's use is paced to " <> maybe "" (dayClock tz now) (finishMs tz d) <> ". After it, the week's end counts again.") problem) ]
      ]
        <> maybe [] (\e -> [ HH.div [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert" ] [ HH.text e ] ]) pin.error
        <>
          [ HH.div [ cls [ "plan-pace-actions" ] ]
              [ finishBtn "cancel" "Cancel" (PacingFinishDraft Nothing)
              , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled (isJust problem), HE.onClick \_ -> PacingFinishSave, testId "board.planPopover.finish.save" ] [ HH.text "Set finish time" ]
              ]
          ]
    where
    dayBtn glyph word day ok = HH.button [ cls [ "chip", "plan-pace-btn" ], HP.type_ HP.ButtonButton, HP.disabled (not ok), HP.attr (HH.AttrName "aria-label") word, HE.onClick \_ -> PacingFinishDraft (Just d { day = day }), testId ("board.planPopover.finish.day." <> (if glyph == "+" then "more" else "less")) ] [ HH.text glyph ]
  weekdays = [ "Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday" ]
  -- to-do #1952, story #505: the mode switch (Auto, Manual, Pin), the one line of why, then the mode's own steppers and
  -- the pause; live on the app's board too (to-do #2489: the bridge takes it from a paired device)
  pacingView = case _ of
    Nothing -> []
    Just pc ->
      [ HH.div [ cls [ "plan-pace" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-labelledby") "plan-pace-title", testId "board.planPopover.pacing" ]
          ( [ HH.div [ cls [ "plan-pace-title" ], HP.id "plan-pace-title" ] [ HH.text "Pacing" ]
            , HH.div [ cls [ "plan-pace-now" ], HP.attr (HH.AttrName "aria-live") "polite", testId "board.planPopover.pacingNow" ] (nowLine pc)
            ]
              <> restart pc
              <> [ modes pc ]
              <> body pc
              <> (if pin.editable then [] else [ HH.div [ cls [ "plan-pop-sub" ], testId "board.planPopover.pacingReadOnly" ] [ HH.text "To change these, open this board on the Mac." ] ])
              <> maybe [] (\e -> [ HH.div [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.planPopover.pacingError" ] [ HH.text e ] ]) (if isJust pin.finish then Nothing else pin.error)
          )
      ]
  nowLine pc =
    let
      l = pacingLine tz now pc
    in
      if l.tone == "" then [ HH.text (pacingNow tz now pc) ] else [ HH.text l.before, HH.span [ cls [ "plan-pop-" <> l.tone ] ] [ HH.text l.word ], HH.text l.after ]
  -- the week's use was reset partway: one line, with Undo while only a tap here says so. Else, from half the week used,
  -- the button that says it (the new figure can come up to 10 minutes late)
  restart pc = case pc.restarted of
    Just r ->
      [ HH.div [ cls [ "plan-pop-sub", "plan-pace-reset" ], testId "board.planPopover.pacing.restarted" ]
          ([ HH.span_ [ HH.text (restartWords tz now (fromMaybe 0.0 pc.usedNow) r) ] ] <> (if r.byHand then [ resetBtn "Undo" "undoReset" false ] else []))
      ]
    Nothing | fromMaybe 0.0 pc.usedNow >= 50.0 -> [ HH.div [ cls [ "plan-pace-reset" ] ] [ resetBtn "I reset it now" "reset" true ] ]
    Nothing -> []
  resetBtn word key on =
    HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (not pin.editable), HE.onClick \_ -> PacingReset on, testId ("board.planPopover.pacing." <> key) ] [ HH.text word ]
  modes pc =
    HH.div [ cls [ "settings-seg", "plan-pace-modes" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Pacing mode", testId "board.planPopover.pacing.modes" ]
      [ modeBtn "auto" "Auto" (pc.mode == "auto") (PacingMode "auto")
      , modeBtn "manual" "Manual" (pc.mode == "manual") (PacingMode "manual")
      , modeBtn "pin" "Pin" (pc.mode == "pin") (PacingPinDraft (Just { count: if pc.mode == "pin" then pc.limit else max 1 pc.limit, hours: pinLeft pc }))
      ]
  -- to-do #2489 (review): while the pin is being set, Pin is outlined (the fill stays on the mode in force)
  modeBtn key word on act =
    HH.button
      [ cls ([ "settings-seg-btn", "settings-seg-word" ] <> (if on then [ "on" ] else []) <> (if key == "pin" && not on && pin.editable && isJust pin.draft then [ "asked" ] else []))
      , HP.type_ HP.ButtonButton
      , HP.disabled (not pin.editable)
      , HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false")
      , HE.onClick \_ -> act
      , testId ("board.planPopover.pacing.mode." <> key)
      ]
      [ HH.text word ]
  body pc = case pin.draft of
    Just d | pin.editable -> pinDraft pc d
    _ -> case pc.mode of
      "off" -> [ hint "board.planPopover.pacing.offHint" "Pick Auto to follow the week's use, Manual for fixed counts, or Pin to hold one count for a few hours." ]
      "auto" ->
        [ stepper "max" "Most workers" "All when well under pace, about half on pace, 1 when over pace." (show pc.max) pc.max 1 9 1
        , pause pc
        ]
      "pin" ->
        [ hint "board.planPopover.pacing.pinHint" "Tap Auto or Manual to end the pin now, or Pin to change it. The pause below still applies."
        , pause pc
        ]
      _ ->
        [ stepper "onPace" "Most workers when not over pace" "While this week's bar is not orange or red." (show pc.onPace) pc.onPace 1 9 1
        , stepper "ahead" "Most workers when over pace" "While this week's bar is orange or red. 0 means none." (show pc.ahead) pc.ahead 0 9 1
        , pause pc
        ]
  pause pc = stepperTo "pauseAt" "Pause new work when this week reaches" "Running workers finish. Starts again at the reset." (pauseText pc.pauseAt) (pauseStep false pc.pauseAt) (pauseStep true pc.pauseAt) 50 100
  hint key t = HH.div [ cls [ "plan-pop-sub" ], testId key ] [ HH.text t ]
  -- the pin being set: how many and for how long, then Pin (primary) or Cancel
  -- a pin in force: the draft starts at the step that covers what is left of it (a week-long pin is never cut short unseen)
  pinLeft pc = case pc.pin of
    Just x | pc.mode == "pin" -> fromMaybe 168 (find (\h -> toNumber h * 3600000.0 >= x.until - now) pinHours)
    _ -> 4
  pinDraft pc d =
    let
      at = fromMaybe 0 (elemIndex d.hours pinHours)
      hoursAt i = fromMaybe d.hours (index pinHours i)
      until = now + toNumber d.hours * 3600000.0
    in
      [ HH.div [ cls [ "plan-pop-sub" ], testId "board.planPopover.pacing.pinNotYet" ] [ HH.text (if pc.mode == "pin" then "Changing the pin: the current one stays until you save." else "Not pinned yet: pick how many and how long, then Pin.") ]
      , draftStep "pinCount" "Workers" "0: no new workers until the pin ends." (show d.count) (d.count > 0) (d.count < 9) (d { count = d.count - 1 }) (d { count = d.count + 1 })
      , draftStep "pinHours" "How long" ("Until " <> resetText tz now until <> ", then Auto.") (hoursText d.hours) (at > 0) (at < 8) (d { hours = hoursAt (at - 1) }) (d { hours = hoursAt (at + 1) })
      , HH.div [ cls [ "plan-pace-actions" ] ]
          [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PacingPinDraft Nothing, testId "board.planPopover.pacing.pinCancel" ] [ HH.text "Cancel" ]
          , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PacingPinSave, testId "board.planPopover.pacing.pinSave" ] [ HH.text (if d.count == 0 then "Pause new workers" else "Pin " <> (if d.count == 1 then "1 worker" else show d.count <> " workers")) ]
          ]
      ]
  draftStep key label hint' shown canLess canMore less more =
    HH.div [ cls [ "plan-pace-row" ], testId ("board.planPopover.pacing." <> key) ]
      [ HH.div [ cls [ "plan-pace-label" ] ]
          [ HH.span [ HP.id ("pace-" <> key <> "-label") ] [ HH.text label ], HH.span [ cls [ "plan-pop-sub" ] ] [ HH.text hint' ] ]
      , HH.div [ cls [ "plan-pace-step" ] ]
          [ draftBtn key label "\x2212" "Less" (PacingPinDraft (Just less)) canLess
          , HH.span [ cls [ "plan-pace-val" ], HP.attr (HH.AttrName "aria-labelledby") ("pace-" <> key <> "-label"), testId ("board.planPopover.pacing." <> key <> ".value") ] [ HH.text shown ]
          , draftBtn key label "+" "More" (PacingPinDraft (Just more)) canMore
          ]
      ]
  draftBtn key label glyph word act ok =
    HH.button
      [ cls [ "chip", "plan-pace-btn" ], HP.type_ HP.ButtonButton, HP.disabled (not ok), HP.attr (HH.AttrName "aria-label") (word <> ": " <> label)
      , HE.onClick \_ -> act, testId ("board.planPopover.pacing." <> key <> "." <> (if glyph == "+" then "more" else "less"))
      ]
      [ HH.text glyph ]
  stepper key label hint shown v lo hi by = stepperTo key label hint shown (v - by) (v + by) lo hi
  stepperTo key label hint shown down up lo hi =
    HH.div [ cls [ "plan-pace-row" ], testId ("board.planPopover.pacing." <> key) ]
      [ HH.div [ cls [ "plan-pace-label" ] ]
          ( [ HH.span [ HP.id ("pace-" <> key <> "-label") ] [ HH.text label ] ]
              <> (if hint == "" then [] else [ HH.span [ cls [ "plan-pop-sub" ] ] [ HH.text hint ] ])
          )
      , HH.div [ cls [ "plan-pace-step" ] ]
          [ stepBtn key label "\x2212" "Less" down (pin.editable && down >= lo)
          , HH.span [ cls [ "plan-pace-val" ], HP.attr (HH.AttrName "aria-labelledby") ("pace-" <> key <> "-label"), testId ("board.planPopover.pacing." <> key <> ".value") ] [ HH.text shown ]
          , stepBtn key label "+" "More" up (pin.editable && up <= hi)
          ]
      ]
  stepBtn key label glyph word n ok =
    HH.button
      [ cls [ "chip", "plan-pace-btn" ]
      , HP.type_ HP.ButtonButton
      , HP.disabled (not ok)
      , HP.attr (HH.AttrName "aria-label") (word <> ": " <> label)
      , HE.onClick \_ -> PacingStep key n
      , testId ("board.planPopover.pacing." <> key <> "." <> (if glyph == "+" then "more" else "less"))
      ]
      [ HH.text glyph ]
  legendView = case _ of
    [] -> []
    ls -> [ HH.div [ cls [ "plan-pop-legend" ], testId "board.planPopover.legend" ] (map (\l -> HH.span [ cls [ "lg" ] ] [ HH.span [ cls [ "lg-swatch", "lg-" <> l.key ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.text l.text ]) ls) ]
  line r =
    HH.div [ cls [ "plan-pop-row", "plan-pop-" <> r.key ], testId ("board.planPopover.row." <> r.key) ]
      [ HH.div [ cls [ "plan-pop-head" ] ]
          [ HH.span [ cls [ "plan-pop-name" ] ] [ HH.text r.name ]
          , HH.span [ cls [ "plan-pop-pct", if r.tone == "" then "" else "plan-pop-" <> r.tone ] ] [ HH.text (r.pct <> " used") ]
          ]
      , bar r
      , HH.div [ cls [ "plan-pop-sub" ] ]
          ( [ HH.text ((if r.extra == "" then "" else r.extra <> " · ") <> r.resets) ]
              <> (if r.line == "" then [] else [ HH.text " · ", if r.tone == "" then HH.text r.line else HH.span [ cls [ "plan-pop-" <> r.tone ] ] [ HH.text r.line ] ])
          )
      ]
  -- an SVG, not a style attribute: the board's CSP allows no inline style
  bar r =
    SE.svg [ SA.viewBox 0.0 0.0 100.0 6.0, HP.attr (HH.AttrName "preserveAspectRatio") "none", SA.classes [ HH.ClassName "plan-pop-bar" ], HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") (r.pct <> " used" <> maybeTime r.elapsed), HP.attr (HH.AttrName "focusable") "false" ]
      ( [ SE.rect [ SA.x 0.0, SA.y 0.0, SA.width 100.0, SA.height 6.0, SA.classes [ HH.ClassName "plan-pop-track" ] ]
        , SE.rect [ SA.x 0.0, SA.y 0.0, SA.width (clamp r.used), SA.height 6.0, SA.classes [ HH.ClassName "plan-pop-fill", HH.ClassName (if r.tone == "" then "plan-pop-ok" else "plan-pop-" <> r.tone) ] ]
        ]
          <> map (\e -> SE.rect [ SA.x (clamp (e * 100.0) - 0.5), SA.y 0.0, SA.width 1.0, SA.height 6.0, SA.classes [ HH.ClassName "plan-pop-tick" ] ]) (mayArr r.elapsed)
      )
  clamp n = max 0.0 (min 100.0 n)
  mayArr = case _ of
    Just e -> [ e ]
    Nothing -> []
  maybeTime = case _ of
    Just e -> ", " <> show (roundTo e) <> "% of the time gone"
    Nothing -> ""
  roundTo e = round (e * 100.0)
