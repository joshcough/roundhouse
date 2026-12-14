-- | Settings > Watchers (docs/plans/2026-12-15-watchers.md phase 4, to-do #483): the watchers the bridge runs itself
-- | (CI failures; issues and plans), each with its on / off switch, how often it runs, how its last pass went and Run
-- | now. CI failures also has its GitHub line (who `gh` is signed in as), the owners that login can see as tick boxes,
-- | which branches, and whether a row carries the failed log's first lines. Everything comes from GET
-- | /v1/watchers?settings=1 and goes back as POST /v1/watchers/<id> {one setting} (the Mac's keyed board only: on the
-- | app's board it is read-only, `editable` false).
module Component.WatchersSettings
  ( watchersBody
  , ownerChoices
  , ciPatch
  ) where

import Prelude

import Bridge.Types.Watcher (CiSettings, IssuesSettings, Watcher, WatchersPage)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Component.WatchersHelpers (everyChoices, everyText, watcherBit)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromNumber, fromObject, fromString)
import Data.Array (elem, filter, find, nub, null, sort)
import Data.Maybe (Maybe(..), maybe)
import Data.Number as Number
import Data.String (joinWith)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | The owners to offer as tick boxes: the ones `gh` can see first, then any in the settings it no longer lists.
ownerChoices :: Maybe CiSettings -> Array String -> Array String
ownerChoices ci seen = nub (seen <> sort (maybe [] _.owners ci))

-- | One change for POST /v1/watchers/<id>: {key: value}.
ciPatch :: String -> Json -> Json
ciPatch k v = fromObject (O.fromFoldable [ Tuple k v ])

-- | The section's body: the page (Nothing: not read yet, or an older bridge), a refused change's words, and now.
watchersBody :: forall w. Maybe WatchersPage -> Maybe String -> Number -> Array (HH.HTML w Action)
watchersBody page err now = case page of
  Nothing -> [ HH.p [ cls [ "dim" ], testId "board.watchersNone" ] [ HH.text "Reading the watchers…" ] ] <> errLine
  Just p ->
    [ HH.p [ cls [ "dim" ] ] [ HH.text "Watchers run on this Mac, with no AI, and turn what happens elsewhere into To do rows. They only read; they never change anything on GitHub." ] ]
      <> maybe [] (\b -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert" ] [ HH.text b ] ]) p.bad
      <> errLine
      <> maybe [] (\c -> ciBlock p c (find (\w -> w.id == "ci") p.watchers)) p.ci
      <> maybe [] (\c -> issuesBlock p c (find (\w -> w.id == "issues") p.watchers)) p.issues
      <> (if p.editable then [] else [ HH.p [ cls [ "dim" ], testId "board.watchersReadOnly" ] [ HH.text "Turn watchers on or off on the Mac's own board." ] ])
  where
  errLine = maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.watchersError" ] [ HH.text e ] ]) err

  head :: WatchersPage -> String -> String -> Boolean -> Number -> Maybe Watcher -> Array (HH.HTML w Action)
  head p id label on every w =
    [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
        [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet id (ciPatch "on" (fromBoolean b))), testId ("board.watcherToggle." <> id) ]
        , HH.span [ cls [ "bridge-label" ] ] [ HH.text label ]
        ]
    , HH.div [ cls [ "watcher-status" ], testId ("board.watcherStatus." <> id), HP.attr (HH.AttrName "role") "status" ]
        [ maybe (HH.text "") (\x -> let b = watcherBit now x in HH.span [ cls [ "watcher", "watcher-" <> b.tone ], HP.title b.title ] [ HH.span [ cls [ "watcher-dot" ] ] [], HH.text b.text ]) w ]
    , HH.div [ cls [ "settings-actions" ] ]
        [ HH.label [ cls [ "watcher-every" ] ]
            [ HH.span [ cls [ "dim" ] ] [ HH.text "Every " ]
            , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet id (ciPatch "everySec" (fromNumber (maybe every identity (Number.fromString s))))), testId ("board.watcherEvery." <> id) ]
                (map (\s -> HH.option [ HP.value (show s), HP.selected (s == every) ] [ HH.text (everyText s) ]) (nub (everyChoices <> (if elem every everyChoices then [] else [ every ]))))
            ]
        , if p.editable then HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherRun id, HP.disabled (maybe false (\x -> x.state == "running") w), testId ("board.watcherRun." <> id) ] [ HH.text "Run now" ]
          else HH.text ""
        ]
    ]

  ciBlock :: WatchersPage -> CiSettings -> Maybe Watcher -> Array (HH.HTML w Action)
  ciBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.ci" ]
        ( head p "ci" "CI failures (GitHub Actions)" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "A red workflow on any branch becomes one For Claude row; it updates on a repeat and ticks itself when the workflow is green again." ] ]
            <> ghLine
            <> owners
            <>
              [ HH.label [ cls [ "watcher-every" ] ]
                  [ HH.span [ cls [ "dim" ] ] [ HH.text "Branches " ]
                  , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet "ci" (ciPatch "branches" (fromString s))), testId "board.watcherBranches" ]
                      [ HH.option [ HP.value "all", HP.selected (c.branches /= "default") ] [ HH.text "All branches" ]
                      , HH.option [ HP.value "default", HP.selected (c.branches == "default") ] [ HH.text "Default branch only" ]
                      ]
                  ]
              , HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                  [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked c.errorLines, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "ci" (ciPatch "errorLines" (fromBoolean b))), testId "board.watcherErrorLines" ]
                  , HH.span [ cls [ "bridge-label" ] ] [ HH.text "Put the failed log's first lines in the row" ]
                  ]
              , HH.div [ cls [ "dim", "bridge-note" ] ] [ HH.text (if c.errorLines then "Up to 12 lines; token-shaped text is masked. Off: the row has the run's link only." else "The row has the run's link only.") ]
              ]
            <> (if null c.repos then [] else [ HH.p [ cls [ "dim" ] ] [ HH.text ("Also watched: " <> joinWith ", " c.repos) ] ])
            <> (if null c.exclude then [] else [ HH.p [ cls [ "dim" ] ] [ HH.text ("Left out: " <> joinWith ", " c.exclude) ] ])
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "With this on, you can turn off GitHub's Actions emails (GitHub: Settings, Notifications)." ] ]
        )
    ]
    where
    ghLine = case p.gh of
      Just g | Just l <- g.login -> [ HH.p [ cls [ "settings-line" ], testId "board.watcherGh" ] [ HH.text ("Signed in to GitHub as " <> l <> " (gh).") ] ]
      Just g -> [ HH.p [ cls [ "settings-warn" ], testId "board.watcherGh" ] [ HH.text ("Run `gh auth login` in a terminal: " <> maybe "gh is not signed in" identity g.error <> ".") ] ]
      Nothing -> []
    seen = maybe [] _.owners p.gh
    choices = ownerChoices (Just c) seen
    owners =
      if null choices then [ HH.p [ cls [ "dim" ] ] [ HH.text "No GitHub owners to offer yet (sign in with gh)." ] ]
      else
        [ HH.div [ cls [ "watcher-owners" ], testId "board.watcherOwners", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Watch the repos of" ]
            ( [ HH.span [ cls [ "dim" ] ] [ HH.text "Watch every repo of:" ] ]
                <> map owner choices
            )
        ]
    owner o =
      let
        on = elem o c.owners
        next b = if b then nub (c.owners <> [ o ]) else filter (_ /= o) c.owners
      in
        HH.label [ cls [ "bridge-row", "bridge-bool" ], testId ("board.watcherOwner." <> o) ]
          [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "ci" (ciPatch "owners" (fromArray (map fromString (next b))))) ]
          , HH.span [ cls [ "bridge-label" ] ] [ HH.text (o <> if elem o seen then "" else " (gh does not list it)") ]
          ]

  issuesBlock :: WatchersPage -> IssuesSettings -> Maybe Watcher -> Array (HH.HTML w Action)
  issuesBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.issues" ]
        ( head p "issues" "Issues and plans" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text ("Issues assigned to you, `- [ ]` lines of plan files and Jira lists become To do rows. Sources: " <> sources <> ". They are set in the \"issues\" part of watchers.json in the bridge's state folder (docs/setup.md).") ] ]
        )
    ]
    where
    sources =
      let
        bits = filter (_ /= "")
          [ if c.github > 0 then show c.github <> " GitHub repo" <> s c.github else ""
          , if c.gitlab > 0 then show c.gitlab <> " GitLab project" <> s c.gitlab else ""
          , if c.plans > 0 then show c.plans <> " plan repo" <> s c.plans else ""
          , if c.jira then "Jira" else ""
          ]
      in
        if null bits then "none yet" else joinWith ", " bits
    s n = if n == 1 then "" else "s"
