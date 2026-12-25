-- | Settings > Tokens (story #194, Bridge.Types.Tokens): where this Mac's Claude tokens went over the last 7 days, the
-- | cost Roundhouse adds on top of plain Claude Code first (the best estimate with its low and high ends), then the four
-- | sources of it, then each part (main session, workers, reviewers, watchers) with its costliest items and, beside it, the switches that cut it, each
-- | saying what turning it off gives up. The method closes the page. Everything comes from GET /v1/tokens; a switch
-- | goes back as POST /v1/tokens/switches (the work check as its watcher's switch); on the app's board it is read-only.
module Component.TokensSettings
  ( tokensBody
  ) where

import Prelude

import Bridge.Types.PlanUsage (PaceSays, PlanUsage, PlanWindow, dollarsText, leftPct, nbLabel, usedPct, windowPace)
import Bridge.Types.Tokens (Pace, TokenItem, TokenPart, TokenReport, TokenSource, TokenSwitch, TokensPage, moneyFine, moneyText, pctText, tokensText)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Argonaut.Core (fromBoolean, fromNumber, fromObject)
import Data.Array (concatMap, drop, filter, length, null, take)
import Data.Foldable (sum)
import Data.Int (round, toNumber)
import Data.String (joinWith)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.Number (fromString) as Number
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Web.UIEvent.MouseEvent as ME
import Utils.Time (ago, span)

-- | editable: this board may change the switches (the Mac's own); now: the board's clock (for "counted 3 min ago").
-- | draft: the plan-pace reading as he types it (Nothing: the saved value).
tokensBody :: forall w. Boolean -> Number -> Maybe TokensPage -> Maybe String -> PaceDraft -> Array (HH.HTML w Action)
tokensBody editable now page err draft = tokensPage editable now page draft (maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.tokensError" ] [ HH.text e ] ]) err)

type PaceDraft = { used :: Maybe String, reset :: Maybe String, error :: Maybe String }

-- | Plan pace (story #191): the switch (off by default), then, when on, the pace line with its suggested worker limit,
-- | the facts under it and the reading he types from Claude's usage page (percent used, reset time). On the app's board
-- | it is read-only like the switches.
paceCard :: forall w. Boolean -> String -> PaceDraft -> Pace -> HH.HTML w Action
paceCard editable coordFile draft p =
  HH.div [ cls [ "settings-card", "tokens-pace" ], testId "board.tokensPace" ]
    ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Plan pace" ]
      , HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
          [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked p.on, HP.disabled (not editable || byFile), HE.onChecked (\v -> PaceSet (fromObject (O.singleton "on" (fromBoolean v)))), testId "board.tokensPaceToggle" ]
          , HH.span [ cls [ "bridge-label" ] ] [ HH.text "Pace workers by my plan" ]
          , HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text ("On: when your plan is being used faster than it refills, Claude runs fewer workers at once. Off: always up to " <> show p.base <> " at once.") ]
          ]
      ]
        <> (if byFile then [ HH.p [ cls [ "dim", "settings-note" ], testId "board.tokensPaceByFile" ] [ HH.text ("This switch is locked: " <> coordFile <> " sets it (the line \"- pace by plan: " <> (if p.on then "on" else "off") <> "\" under ## Limits). Change that line to turn it " <> (if p.on then "off" else "on") <> ".") ] ] else [])
        <>
          if not p.on then errorLine
          else
            [ HH.p [ cls [ "tokens-pace-line", "pace-" <> statusClass ], HP.attr (HH.AttrName "role") "status", testId "board.tokensPaceLine" ] [ HH.text p.line ]
            , HH.ul [ cls [ "tokens-pace-facts", "dim" ], testId "board.tokensPaceFacts" ] (map (\f -> HH.li_ [ HH.text f ]) p.facts)
            ]
              <> (if p.source == "auto" then [] else typedForm)
              <> errorLine
    )
  where
  byFile = p.set == "coordinator"
  typedForm =
            [ HH.div [ cls [ "tokens-pace-form" ], testId "board.tokensPaceForm" ]
                [ HH.label [ cls [ "settings-field" ], HP.for "pace-used" ]
                    [ HH.span_ [ HH.text "Used so far this week (%)" ]
                    , HH.input [ HP.id "pace-used", HP.type_ HP.InputNumber, HP.value usedText, HP.placeholder "e.g. 40", HP.disabled (not editable), HP.attr (HH.AttrName "min") "0", HP.attr (HH.AttrName "max") "100", HP.attr (HH.AttrName "step") "any", HP.attr (HH.AttrName "inputmode") "decimal", HE.onValueInput (PaceField "used"), testId "board.tokensPaceUsed" ]
                    ]
                , HH.label [ cls [ "settings-field" ], HP.for "pace-reset" ]
                    [ HH.span_ [ HH.text "Resets" ]
                    , HH.input [ HP.id "pace-reset", HP.type_ HP.InputDatetimeLocal, HP.value resetText, HP.disabled (not editable), HE.onValueInput (PaceField "reset"), testId "board.tokensPaceReset" ]
                    ]
                ]
            , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "With no weekly figure from Claude Code (see Plan usage), enter it by hand: both are on Claude's usage page. A newer figure from Claude Code takes over by itself." ]
            , HH.div [ cls [ "settings-actions" ] ]
                [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled (not editable || usedText == "" || resetText == "" || unchanged), HE.onClick \_ -> PaceSave, testId "board.tokensPaceSave" ] [ HH.text "Save reading" ] ]
            ]
  usedText = fromMaybe (maybe "" numText p.used) draft.used
  resetText = fromMaybe p.resetField draft.reset
  -- a saved reading with nothing typed since: Save reading waits for a change (it is shown, disabled)
  unchanged = p.used /= Nothing && draft.used == Nothing && draft.reset == Nothing
  errorLine = maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.tokensPaceError" ] [ HH.text e ] ]) draft.error
  numText n = let r = round n in if toNumber r == n then show r else show n
  statusClass =
    if p.tone /= "" then p.tone
    else case p.status of
      "on track" -> "ok"
      "behind" -> "ok"
      "ahead" -> "warn" -- an older bridge's
      "spent" -> "warn" -- used up with no weekly figure (the 5-hour window or a spend limit alone)
      _ -> "none"

tokensPage :: forall w. Boolean -> Number -> Maybe TokensPage -> PaceDraft -> Array (HH.HTML w Action) -> Array (HH.HTML w Action)
tokensPage editable now page draft errLine = case page of
  Nothing -> [ HH.p [ cls [ "dim" ], testId "board.tokensNone" ] [ HH.text "Reading the token report…" ] ] <> errLine
  Just p ->
    [ planCard now p.plan p.planCommand p.planSettings ]
      <> maybe [] (\pc -> [ paceCard editable p.coordFile draft pc ]) p.pace
      <> [ HH.p [ cls [ "settings-intro" ] ] [ HH.text "Where this Mac's Claude tokens went in the last 7 days, and how much of that Roundhouse adds on top of plain Claude Code. Each switch turns off a part you may not want to pay for; it applies to the next job, with no restart." ] ]
      <> errLine
      <> case p.report of
        Just r -> [ legend, headline p r, sources r ] <> map (partCard p r) r.parts <> [ method p r ]
        Nothing ->
          [ HH.div [ cls [ "settings-card" ], testId "board.tokensEmpty" ]
              [ HH.p [ cls [ "settings-fact" ], HP.attr (HH.AttrName "role") "status" ]
                  [ HH.text (if p.from == "none" then "No transcripts known for this Mac's Claude yet. They are found when Claude Code starts with this bridge running; then the count takes a minute." else "Counting this Mac's Claude transcripts… The first count takes a minute or two.") ]
              ]
          ]
            <> map (\pid -> HH.div [ cls [ "settings-card" ], testId ("board.tokenSwitches." <> pid) ] ([ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text (partName pid) ] ] <> map (switchRow' "") (forPart pid))) partsWithSwitches
      <> (if editable then [] else [ HH.p [ cls [ "settings-intro" ], testId "board.tokensReadOnly" ] [ HH.text "To change a switch, open Settings on the Mac's own board." ] ])
    where
    legend = HH.p [ cls [ "dim", "settings-note" ], testId "board.tokensLegend" ] [ HH.text "\"Added\" marks what Roundhouse adds beyond plain Claude Code. Each call's tokens and cost are measured; how they split into the rows below is estimated (see How this is counted, at the end)." ]
    perDayOf r x = if r.daysUsed > 0 then x / toNumber r.daysUsed else x
    forPart pid = filter (\s -> s.part == pid) p.switches
    partsWithSwitches = filter (\pid -> not (null (forPart pid))) [ "main", "workers", "reviewers", "watchers" ]
    partName = case _ of
      "workers" -> "Workers"
      "reviewers" -> "Reviewers"
      "watchers" -> "Watchers"
      "main" -> "Main session"
      x -> x

    -- the cost Roundhouse adds, then the rest, then when it was counted
    headline :: TokensPage -> TokenReport -> HH.HTML w Action
    headline pg r =
      HH.div [ cls [ "settings-card", "tokens-headline" ], testId "board.tokensHeadline" ]
        [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Added by Roundhouse" ]
        , HH.p [ cls [ "tokens-big" ], testId "board.tokensOverhead" ]
            [ HH.text "about "
            , HH.span [ cls [ "tokens-money" ] ] [ HH.text (moneyText r.overhead.perDay.usd <> "/day") ]
            ]
        , HH.p [ cls [ "settings-fact" ], testId "board.tokensRange" ] [ HH.text ("(low " <> moneyText r.overhead.range.low.usd <> " to high " <> moneyText r.overhead.range.high.usd <> ")") ]
        , HH.p [ cls [ "settings-fact" ] ] [ HH.text (tokensText r.overhead.perDay.tokens <> " tokens a day, " <> moneyText r.overhead.week.usd <> " this week, " <> pctText r.overhead.costShare <> " of all Claude cost here. Which calls count as added is a judgement: low counts the least, high the most, and the figure above is the best guess.") ]
        , HH.p [ cls [ "settings-fact" ], testId "board.tokensBaseline" ] [ HH.text ("Everything else, the work you would do anyway (coding agents, all reviews): " <> moneyText r.baseline.perDay.usd <> " a day, " <> tokensText r.baseline.perDay.tokens <> " tokens.") ]
        , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text ("A day is the average of the " <> show r.daysUsed <> " day" <> (if r.daysUsed == 1 then "" else "s") <> " of the last " <> show r.days <> " that had use. Dollars at list prices.") ]
        , HH.div [ cls [ "settings-actions", "tokens-recount" ] ]
            [ HH.span [ cls [ "dim" ], HP.attr (HH.AttrName "role") "status", testId "board.tokensCounted" ] [ HH.text (if pg.scanning then "Counting again…" else "Counted " <> ago (now - r.at)) ]
            , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled pg.scanning, HE.onClick \_ -> TokensLoad true, testId "board.tokensRecount" ] [ HH.text "Count again" ]
            ]
        ]

    -- the four sources of the added cost, in plain words
    sources :: TokenReport -> HH.HTML w Action
    sources r =
      let
        sr = r.sources
        row key label detail src = sourceRow r key label detail src
      in
        HH.div [ cls [ "settings-card", "tokens-sources" ], testId "board.tokensSources" ]
          [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Where the added cost comes from" ]
          , HH.ul [ cls [ "tokens-items" ], HP.attr (HH.AttrName "aria-label") "Sources of the added cost, a day" ]
              [ row "coordinator" "The main session and its watcher wakes" ("Answering you " <> moneyText sr.answering.perDay.usd <> " a day; relaying, waiting and watcher wakes " <> moneyText sr.relay.perDay.usd <> " a day. The best guess counts all of it.") sr.coordinator
              , row "bridgeOnly" "Calls that only ran bridge commands" (show sr.bridgeOnlyCalls <> " calls this week in workers and reviewers: step ticks and receipts.") sr.bridgeOnly
              , row "rebuilds" "Caches rebuilt after a pause" ("After a pause of 5 minutes or more, " <> show sr.rebuildCalls <> " calls this week: after going idle " <> moneyText sr.rebuildIdle.perDay.usd <> " a day, after a slow command or wait " <> moneyText sr.rebuildWait.perDay.usd <> " a day. The best guess counts only the first.") sr.rebuilds
              , row "extraHelpers" "Helpers a worker started" "The best guess counts half of it. The switch Workers may start helpers cuts it." sr.extraHelpers
              ]
          , HH.p [ cls [ "dim", "settings-note" ], testId "board.tokensSourcesNote" ] [ HH.text "These four rows, in full, add up to the high figure above. The best guess leaves out the cache rebuilds after a slow command or wait and half of the helpers; the low figure also leaves out the main session's answering and all of the helpers. The main session's answering counts as added because it runs through Roundhouse's relay." ]
          ]

    sourceRow :: TokenReport -> String -> String -> String -> TokenSource -> HH.HTML w Action
    sourceRow _ key label detail src =
      HH.li [ cls [ "tokens-item" ], testId ("board.tokensSource." <> key) ]
        [ HH.div [ cls [ "tokens-item-top" ] ]
            [ HH.span [ cls [ "tokens-item-label" ] ] [ HH.text label ]
            , HH.span [ cls [ "tokens-item-cost" ] ] [ HH.text (moneyText src.perDay.usd <> " a day") ]
            ]
        , HH.div [ cls [ "tokens-item-facts", "dim" ] ] [ HH.text (tokensText src.perDay.tokens <> " tokens a day · " <> pctText src.costShare <> " of all Claude cost") ]
        , HH.div [ cls [ "tokens-item-facts", "dim" ] ] [ HH.text detail ]
        ]

    partCard :: TokensPage -> TokenReport -> TokenPart -> HH.HTML w Action
    partCard pg r part =
      let
        sw = filter (\s -> s.part == part.id) pg.switches
        shown = take 6 part.items
        rest = drop 6 part.items
      in
        HH.div [ cls [ "settings-card", "tokens-part" ], testId ("board.tokensPart." <> part.id) ]
          ( [ HH.div [ cls [ "tokens-part-head" ] ]
                [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text part.label ]
                , HH.span [ cls [ "tokens-part-cost" ] ] [ HH.text (moneyText part.perDay.usd <> " a day") ]
                ]
            , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text part.help ]
            , HH.p [ cls [ "settings-fact" ] ]
                [ HH.text (tokensText part.perDay.tokens <> " tokens a day · " <> pctText part.costShare <> " of all Claude cost" <> (if part.overhead.usd > 0.0 then " · added by Roundhouse: " <> moneyText (perDayOf r part.overhead.usd) <> " a day" else "") <> maybe "" (\f -> " · of the part's cost, " <> moneyText (perDayOf r f) <> " a day ran on Fable") part.fable) ]
            , HH.p [ cls [ "tokens-items-title" ] ] [ HH.span_ [ HH.text "Costliest first" ], HH.span_ [ HH.text "A day" ] ]
            , HH.ul [ cls [ "tokens-items" ], HP.attr (HH.AttrName "aria-label") (part.label <> ": costliest first, a day") ] (map itemRow shown)
            ]
              <> (if null rest then [] else [ HH.details [ cls [ "settings-more" ] ] [ HH.summary_ [ HH.text (show (length rest) <> " more") ], HH.ul [ cls [ "tokens-items" ] ] (map itemRow rest) ] ])
              <> (if null sw then (if part.overhead.usd > 0.0 then [ HH.p [ cls [ "dim", "settings-note", "tokens-no-switch" ], testId ("board.tokensNoSwitch." <> part.id) ] [ HH.text "No switch for this part: it is how Roundhouse itself runs. It shrinks when the parts above do less." ] ] else []) else [ HH.h5 [ cls [ "tokens-switches-title" ] ] [ HH.text "Switches" ] ] <> map (switchRow r part) sw)
          )

    itemRow :: TokenItem -> HH.HTML w Action
    itemRow i =
      HH.li [ cls [ "tokens-item", clsIf i.overhead "added" ], testId ("board.tokensItem." <> i.id) ]
        [ HH.div [ cls [ "tokens-item-top" ] ]
            [ HH.span [ cls [ "tokens-item-label" ] ] [ HH.text i.label ]
            , HH.span [ cls [ "tokens-item-cost" ] ] [ HH.text (if i.perDay.usd < 0.01 && i.week.tokens > 0.0 then "<$0.01" else moneyText i.perDay.usd) ]
            ]
        , HH.div [ cls [ "tokens-item-facts", "dim" ] ]
            ( [ HH.text (tokensText i.perDay.tokens <> " tokens a day · " <> (if i.costShare <= 0.0 && i.week.tokens > 0.0 then "<1%" else pctText i.costShare) <> " of all Claude cost" <> wakeText i) ]
                <> (if i.overhead then [ HH.span [ cls [ "tokens-added" ] ] [ HH.text "added" ] ] else [])
            )
        ]
    wakeText i = case i.wakes of
      Just n -> " · " <> show (round n) <> " wake" <> (if n == 1.0 then "" else "s") <> " this week" <> maybe "" (\c -> ", " <> moneyFine c.usd <> " each") i.perWake
      Nothing -> ""

    -- what a switch cuts: the rows that name it, or (Fable for reviewers) the reviewers' cost on Fable
    cutsText :: TokenReport -> TokenPart -> TokenSwitch -> String
    cutsText r part s =
      let
        rows = filter (\i -> i.switch == Just s.key) (concatMap _.items r.parts)
        usd = sum (map (_.perDay >>> _.usd) rows)
      in
        if s.key == "fableReviewers" then maybe "" (\f -> "Moves " <> moneyText (perDayOf r f) <> " a day of reviews from Fable to Opus prices: you save part of that, not all. ") part.fable
        else if null rows then ""
        else "Cuts: " <> joinWith ", " (map _.label rows) <> ", " <> (if usd < 0.01 then "<$0.01" else moneyText usd) <> " a day. "

    switchRow :: TokenReport -> TokenPart -> TokenSwitch -> HH.HTML w Action
    switchRow r part s = switchRow' (cutsText r part s) s

    switchRow' :: String -> TokenSwitch -> HH.HTML w Action
    switchRow' cuts s =
      HH.div [ cls [ "bridge-setting", "tokens-switch" ], testId ("board.tokenSwitch." <> s.key) ]
        [ if s.kind == "choice" then
            HH.label [ cls [ "settings-pick" ] ]
              [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text s.label ]
              , HH.select [ HP.disabled (not editable), HE.onValueChange \t -> TokenSwitchSet s.key (fromNumber (fromMaybe s.value (Number.fromString t))), testId ("board.tokenSwitchPick." <> s.key) ]
                  (map (\c -> HH.option [ HP.value (show c.value), HP.selected (c.value == s.value) ] [ HH.text c.text ]) s.choices)
              , HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text (cuts <> "A limit: " <> s.loses) ]
              ]
          else
            HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
              [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked s.on, HP.disabled (not editable), HE.onChecked (toggle s), testId ("board.tokenSwitchToggle." <> s.key) ]
              , HH.span [ cls [ "bridge-label" ] ] [ HH.text s.label ]
              , HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text (cuts <> "Off: " <> s.loses) ]
              ]
        ]
    toggle s on = case s.watcher of
      Just w -> WatcherSet w (fromObject (O.fromFoldable [ Tuple "on" (fromBoolean on) ]))
      Nothing -> TokenSwitchSet s.key (fromBoolean on)

    method :: TokensPage -> TokenReport -> HH.HTML w Action
    method pg r =
      HH.details [ cls [ "settings-more", "tokens-method" ], testId "board.tokensMethod" ]
        ( [ HH.summary_ [ HH.text "How this is counted" ]
          , HH.p [ cls [ "settings-more-line" ] ] [ HH.text ("From this Mac's own Claude Code transcripts" <> (if pg.dir == "" then "" else " (" <> pg.dir <> ")") <> ", counts only: no text of them leaves this page's numbers. Nothing from your account or another profile is read.") ]
          , HH.p [ cls [ "settings-more-line" ] ] [ HH.text "Measured:" ]
          , HH.ul_ (map (\t -> HH.li_ [ HH.text t ]) r.measured)
          , HH.p [ cls [ "settings-more-line" ] ] [ HH.text "Estimated:" ]
          , HH.ul_ (map (\t -> HH.li_ [ HH.text t ]) r.estimated)
          , HH.p [ cls [ "settings-more-line" ] ] [ HH.text "\"Added\" marks what Roundhouse adds beyond plain Claude Code; the rest is work you would do anyway." ]
          ]
        )

-- | Story #364: how much of the plan is used, as Claude Code itself reports it (its status line, or the bridge's own
-- | turns): each window with what is left and when it resets; a gateway's spend limit with its dollars. With no
-- | reading: how to turn it on (one settings line; nothing is fetched, no login is read).
planCard :: forall w. Number -> Maybe PlanUsage -> String -> String -> HH.HTML w Action
planCard now plan command settingsFile =
  HH.div [ cls [ "settings-card", "tokens-plan" ], testId "board.tokensPlan" ]
    ( [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Plan usage" ] ]
        <> case plan of
          Just pl ->
            [ HH.ul [ cls [ "tokens-plan-windows" ], testId "board.tokensPlanWindows" ] (map (\w -> windowRow (windowPace now pl.pacing w) w) pl.windows)
            , HH.p [ cls [ "dim", "settings-note" ], testId "board.tokensPlanRead" ]
                [ HH.text (maybe "" (\a -> "Read from Claude Code " <> ago (now - a) <> (if pl.old then ": it updates the next time Claude runs on this Mac." else ".")) pl.at <> " Usage on other computers and on claude.ai is included.") ]
            ]
          Nothing ->
            [ HH.p [ cls [ "settings-fact" ], HP.attr (HH.AttrName "role") "status", testId "board.tokensPlanNone" ] [ HH.text ("No reading yet. Claude Code knows how much of your plan is used; Roundhouse can keep a copy each time Claude answers, at no extra cost. To turn it on, add this line to " <> settingsFile <> ", as the first line inside its outer { }, then use Claude once:") ]
            , snippet "board.tokensPlanSetup" "Copy the settings line" ("\"statusLine\": {\"type\": \"command\", \"command\": \"" <> command <> "\"},")
            , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "Already have a status line script? Keep it, and add this line to it, after the line that reads its input into $input:" ]
            , snippet "board.tokensPlanQuiet" "Copy the script line" ("echo \"$input\" | " <> command <> " --quiet")
            , HH.p [ cls [ "dim", "settings-note" ] ] [ HH.text "It shows the 5-hour and weekly limits of a Pro or Max plan, or the spend limit an admin set on a work account. An account with no limits shows nothing here." ]
            ]
    )
  where
  snippet tid label text =
    HH.div [ cls [ "tokens-plan-snippet" ] ]
      [ HH.pre [ cls [ "tokens-plan-setup" ], testId tid ] [ HH.code_ [ HH.text text ] ]
      , HH.button [ cls [ "copy-btn" ], HP.type_ HP.ButtonButton, HP.title label, HP.attr (HH.AttrName "aria-label") label, HE.onClick \e -> CopyText text (ME.toEvent e), testId (tid <> ".copy") ]
          [ HH.span [ cls [ "copy-label" ] ] [ HH.text "Copy" ], HH.span [ cls [ "copy-done" ], HP.attr (HH.AttrName "aria-live") "polite" ] [ HH.text "Copied" ], HH.span [ cls [ "copy-fail" ] ] [ HH.text "Select and copy" ] ]
      ]

  windowRow :: PaceSays -> PlanWindow -> HH.HTML w Action
  windowRow pace w =
    HH.li [ cls [ "tokens-plan-window", clsIf (pace.tone /= "") ("usage-" <> pace.tone) ], testId ("board.tokensPlan." <> w.key) ]
      ( [ HH.span [ cls [ "tokens-plan-label" ] ] [ HH.text (nbLabel w.label) ] ]
          <> (if w.used >= 100.0 then state "Used up:" else if pace.tone == "" then [] else state (if pace.word == "paused" then "New work paused:" else "Over pace:"))
          <>
            [ HH.span [ cls [ "tokens-plan-nums" ] ] [ HH.text (leftPct w <> " left (" <> usedPct w <> " used)" <> (let d = dollarsText w in if d == "" then "" else ", " <> d)) ]
            , HH.span [ cls [ "dim", "tokens-plan-reset" ] ] [ HH.text ("resets in " <> span (w.resetsAt - now)) ]
            ]
      )
  state t = [ HH.span [ cls [ "tokens-plan-state" ] ] [ HH.text t ] ]
