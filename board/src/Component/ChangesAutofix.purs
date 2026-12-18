-- | Auto-fix (story #327, bridge/autofix.mjs) in the MRs panel: a "Filters" line (drawn in the list and in the graph,
-- | whenever the panel is loaded) that opens an "Auto-fix" section with one switch per repo of his own open changes
-- | (plus the repos that are on), and the chip on a row while a fix is queued or running, or auto-fix gave up. The
-- | switch goes to POST /v1/changes/autofix from the Mac's own board; on the app's board it is shown, disabled, with
-- | where it is changed. The bridge decides everything: the board only draws what GET /v1/changes serves.
module Component.ChangesAutofix
  ( Props
  , filtersLine
  , chip
  , repos
  , chipText
  ) where

import Prelude

import Bridge.Types.Change (Autofix, Change, AutofixRow)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (elem, mapMaybe, nub, null, sort)
import Data.String.Common (joinWith)
import Data.Maybe (Maybe(..), maybe)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | top: the served list (Nothing: an older bridge, or nothing of his yet); open: the section is shown; editable: the
-- | Mac's own board (the app's board shows the switches disabled); sending: repos whose switch is on its way; error: the
-- | last refusal, by repo.
type Props = { top :: Maybe Autofix, open :: Boolean, editable :: Boolean, sending :: Array String, error :: Maybe { repo :: String, text :: String } }

-- | The repos to list: those of his own live changes, then those that are on, once each, sorted.
repos :: Maybe Autofix -> Array Change -> Array String
repos top cs = sort (nub (mapMaybe _.autofixRepo cs <> maybe [] _.repos top))

filtersLine :: forall w. Props -> Array Change -> HH.HTML w Action
filtersLine p cs = case p.top of
  Nothing -> HH.text ""
  Just top ->
    let
      on = top.repos
      rs = repos p.top cs
      summary = if null on then "off for every repo" else "on for " <> joinWith ", " on
    in
      HH.div [ cls [ "autofix-filters" ], testId "ai.changes.filtersLine" ]
        ( [ HH.div [ cls [ "hidden-line", "dim" ] ]
              [ HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AutofixOpen (not p.open), HP.attr (HH.AttrName "aria-expanded") (if p.open then "true" else "false"), testId "ai.changes.filters" ] [ HH.text (if p.open then "Hide auto-fix" else "Auto-fix") ]
              , HH.text (": " <> summary)
              ]
          ]
            <> (if p.open then [ section top rs ] else [])
        )
  where
  section top rs =
    HH.div [ cls [ "autofix-section" ], testId "ai.changes.autofix" ]
      ( [ HH.h3 [ cls [ "group" ] ] [ HH.text "Auto-fix" ]
        , HH.p [ cls [ "autofix-about" ] ] [ HH.text ("On: when the checks of one of your own PRs fail, or a reviewer leaves a new comment on it, Claude gets a to-do to fix it by itself, and starts on it without asking. Each fix uses Claude's tokens. At most " <> show top.max <> " fix to-dos a PR, ever; after that you get a to-do saying auto-fix gave up. It only acts on what happens after you turn it on: a PR already failing is left to Fix it. Off: fixes not started yet are dropped. Nothing is merged, and PRs you review or watch are never touched.") ]
        ]
          <> (if null rs then [ HH.p [ cls [ "dim" ], testId "ai.changes.autofix.none" ] [ HH.text "No open PRs of yours yet." ] ] else map (row top) rs)
          <> (if p.editable then [] else [ HH.p [ cls [ "dim", "bridge-note" ], testId "ai.changes.autofix.readOnly" ] [ HH.text "Changed on the Mac's board, or ask Claude." ] ])
      )
  row top r =
    let
      isOn = elem r top.repos
      busy = elem r p.sending
    in
      HH.label [ cls [ "bridge-row", "bridge-bool", "autofix-row" ], testId ("ai.changes.autofix." <> r) ]
        ( [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked isOn, HP.disabled (not p.editable || busy), HE.onChecked (AutofixSet r), testId ("ai.changes.autofix.toggle." <> r) ]
          , HH.span [ cls [ "bridge-label", "mono" ] ] [ HH.text r ]
          , HH.span [ cls [ "dim", "bridge-note" ] ] [ HH.text (if busy then "Saving..." else if isOn then "On" else "Off") ]
          ]
            <> case p.error of
              Just e | e.repo == r -> [ HH.span [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId ("ai.changes.autofix.error." <> r) ] [ HH.text ("Not saved: " <> e.text) ] ]
              _ -> []
        )

-- | The chip's words: the state always in words (never colour alone).
chipText :: AutofixRow -> String
chipText a = case a.state of
  "running" -> "Auto-fix: Claude is fixing it (to-do #" <> show a.todo <> ", try " <> show a.n <> " of " <> show a.max <> ")"
  "gave-up" -> "Auto-fix gave up after " <> show a.max <> " tries: to-do #" <> show a.todo <> " is yours"
  _ -> "Auto-fix: to-do #" <> show a.todo <> " waits for Claude (try " <> show a.n <> " of " <> show a.max <> ")"

chip :: forall w. Change -> HH.HTML w Action
chip c = case c.autofix of
  Nothing -> HH.text ""
  Just a ->
    HH.div [ cls [ "chips" ] ]
      [ HH.button [ cls ([ "chip", "autofix-chip" ] <> (if a.state == "gave-up" then [ "problem" ] else [])), HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("todo:" <> show a.todo), HP.title ("Open to-do #" <> show a.todo <> " in To do"), testId ("ai.changes.autofix.chip." <> c.id) ] [ HH.text (chipText a) ] ]
