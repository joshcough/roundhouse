-- | Settings > Watchers (docs/plans/2026-12-15-watchers.md phase 4, to-do #483): the watchers the bridge runs itself
-- | (CI failures; issues and plans), each with its on / off switch, how often it runs, how its last pass went and Run
-- | now. CI failures also has its GitHub line (who `gh` is signed in as), the owners that login can see as tick boxes,
-- | which branches, and whether a row carries the failed log's first lines. The row watchers (to-do #485: Actions minutes,
-- | relay usage, disk space) each have their threshold and the line their last pass left (the note); Worktree cleanup
-- | (to-do #501) its dry run switch, its stuck days and the folders it looks in; Changes (to-do #510) its forge, the
-- | review list, how many days of your merged or closed ones, and the watched repos. Everything comes from GET
-- | /v1/watchers?settings=1 and goes back as POST /v1/watchers/<id> {one setting} (the Mac's keyed board only: on the
-- | app's board it is read-only, `editable` false).
module Component.WatchersSettings
  ( watchersBody
  , ownerChoices
  , ciPatch
  ) where

import Prelude

import Bridge.Types.Watcher (ChangesSettings, CiSettings, DiskSettings, IssuesSettings, MinutesSettings, RelaySettings, Watcher, WatchersPage, WorktreesSettings)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Component.WatchersHelpers (everyChoices, everyText, watcherBit)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromNumber, fromObject, fromString)
import Data.Array (elem, filter, find, nub, null, sort)
import Data.Maybe (Maybe(..), maybe)
import Data.Int as Int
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
    [ HH.p [ cls [ "dim" ] ] [ HH.text "Watchers run on this Mac, with no AI, and turn what happens elsewhere into To do rows. They never change anything on GitHub; only Worktree cleanup changes this Mac (it removes merged worktrees)." ] ]
      <> maybe [] (\b -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert" ] [ HH.text b ] ]) p.bad
      <> errLine
      <> maybe [] (\c -> ciBlock p c (find (\w -> w.id == "ci") p.watchers)) p.ci
      <> maybe [] (\c -> issuesBlock p c (find (\w -> w.id == "issues") p.watchers)) p.issues
      <> maybe [] (\c -> changesBlock p c (find (\w -> w.id == "changes") p.watchers)) p.changes
      <> maybe [] (\c -> minutesBlock p c (find (\w -> w.id == "minutes") p.watchers)) p.minutes
      <> maybe [] (\c -> relayBlock p c (find (\w -> w.id == "relay") p.watchers)) p.relay
      <> maybe [] (\c -> diskBlock p c (find (\w -> w.id == "disk") p.watchers)) p.disk
      <> maybe [] (\c -> worktreesBlock p c (find (\w -> w.id == "worktrees") p.watchers)) p.worktrees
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

  changesBlock :: WatchersPage -> ChangesSettings -> Maybe Watcher -> Array (HH.HTML w Action)
  changesBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.changes" ]
        ( head p "changes" "Changes (pull and merge requests)" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "Fills the Changes panel: your open pull requests in any repo, yours merged or closed lately, the ones where your review is requested, and every open one in the watched repos. It only reads, with the forge CLI's own login." ] ]
            <>
              [ HH.label [ cls [ "watcher-every" ] ]
                  [ HH.span [ cls [ "dim" ] ] [ HH.text "Forge " ]
                  , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet "changes" (ciPatch "forge" (fromString s))), testId "board.watcherSet.changes.forge" ]
                      [ HH.option [ HP.value "github", HP.selected (c.forge /= "gitlab") ] [ HH.text "GitHub (gh)" ]
                      , HH.option [ HP.value "gitlab", HP.selected (c.forge == "gitlab") ] [ HH.text "GitLab (glab)" ]
                      ]
                  ]
              ]
            <> loginLine
            <>
              [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                  [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked c.review, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "changes" (ciPatch "review" (fromBoolean b))), testId "board.watcherSet.changes.review" ]
                  , HH.span [ cls [ "bridge-label" ] ] [ HH.text "List the ones where my review is requested" ]
                  ]
              , pick p "changes" "recentDays" "Merged or closed in the last" c.recentDays [ 0.0, 7.0, 14.0, 30.0 ] (\x -> if x == 0.0 then "(off)" else show (Int.round x) <> " days")
              , HH.p [ cls [ "dim" ], testId "board.watcherChangesWatch" ] [ HH.text ((if null c.watch then "Watched repos: none" else "Watched repos: " <> joinWith ", " c.watch) <> ". Set them as \"watch\" in the \"changes\" part of watchers.json (docs/setup.md).") ]
              ]
        )
    ]
    where
    loginLine =
      if c.forge == "gitlab" then [ HH.p [ cls [ "dim" ], testId "board.watcherChangesLogin" ] [ HH.text ("Uses glab's own login (`glab auth login`)" <> (if c.gitlabHost == "" then "" else " on " <> c.gitlabHost) <> ".") ] ]
      else case p.gh of
        Just g | Just l <- g.login -> [ HH.p [ cls [ "settings-line" ], testId "board.watcherChangesLogin" ] [ HH.text ("Signed in to GitHub as " <> l <> " (gh).") ] ]
        Just g -> [ HH.p [ cls [ "settings-warn" ], testId "board.watcherChangesLogin" ] [ HH.text ("Run `gh auth login` in a terminal: " <> maybe "gh is not signed in" identity g.error <> ".") ] ]
        Nothing -> []

  -- A whole-number setting as a choice list (the bridge checks the range); the current value is always offered.
  pick :: WatchersPage -> String -> String -> String -> Number -> Array Number -> (Number -> String) -> HH.HTML w Action
  pick p id k label v choices txt =
    HH.label [ cls [ "watcher-every" ] ]
      [ HH.span [ cls [ "dim" ] ] [ HH.text (label <> " ") ]
      , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet id (ciPatch k (fromNumber (maybe v identity (Number.fromString s))))), testId ("board.watcherSet." <> id <> "." <> k) ]
          (map (\x -> HH.option [ HP.value (show x), HP.selected (x == v) ] [ HH.text (txt x) ]) (sort (nub (choices <> [ v ]))))
      ]

  pct :: Number -> String
  pct x = show (Int.round x) <> "%"

  noteLine :: String -> Maybe Watcher -> Array (HH.HTML w Action)
  noteLine id w = case w >>= _.note of
    Just n | maybe false _.on w -> [ HH.p [ cls [ "dim" ], testId ("board.watcherNote." <> id) ] [ HH.text n ] ]
    _ -> []

  minutesBlock :: WatchersPage -> MinutesSettings -> Maybe Watcher -> Array (HH.HTML w Action)
  minutesBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.minutes" ]
        ( head p "minutes" "GitHub Actions minutes" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "One For You row per owner when this month's Actions minutes pass the threshold or are used up (GitHub refused to start a run for billing); it ticks itself when back under. Reading billing may need more of gh: the line below says so once, it is never a failure." ] ]
            <> [ pick p "minutes" "threshold" "Warn at" c.threshold [ 50.0, 60.0, 70.0, 80.0, 90.0, 95.0 ] pct ]
            <> [ HH.p [ cls [ "dim" ], testId "board.watcherMinutesOwners" ] [ HH.text (if null c.watched then "No owners yet: tick them under CI failures, or here." else "Watching: " <> joinWith ", " c.watched <> (if null c.owners then " (the CI watcher's owners)" else "")) ] ]
            <> owners
            <>
              [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                  [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked c.pause, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "minutes" (ciPatch "pause" (fromBoolean b))), testId "board.watcherPause.minutes" ]
                  , HH.span [ cls [ "bridge-label" ] ] [ HH.text "Pause CI while the minutes are used up: set the Actions variable CI_PAUSED to true on the owner's private repos (false again when they reset). Jobs with `if: vars.CI_PAUSED != 'true'` are then skipped, not failed." ]
                  ]
              ]
            <> noteLine "minutes" w
        )
    ]
    where
    seen = maybe [] _.owners p.gh
    choices = nub (seen <> sort c.owners)
    owners =
      if null choices then []
      else
        [ HH.div [ cls [ "watcher-owners" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Watch the minutes of" ]
            ( [ HH.span [ cls [ "dim" ] ] [ HH.text "Its own owners (none: the CI watcher's):" ] ]
                <> map owner choices
            )
        ]
    owner o =
      let
        next b = if b then nub (c.owners <> [ o ]) else filter (_ /= o) c.owners
      in
        HH.label [ cls [ "bridge-row", "bridge-bool" ], testId ("board.watcherMinutesOwner." <> o) ]
          [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked (elem o c.owners), HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "minutes" (ciPatch "owners" (fromArray (map fromString (next b))))) ]
          , HH.span [ cls [ "bridge-label" ] ] [ HH.text o ]
          ]

  relayBlock :: WatchersPage -> RelaySettings -> Maybe Watcher -> Array (HH.HTML w Action)
  relayBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.relay" ]
        ( head p "relay" "Relay usage" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "One For You row when the phone relay passes the threshold of today's free requests (100,000 a day; it resets at 00:00 UTC); it ticks itself when the day resets. It uses the count the usage bars show, with no request of its own." ] ]
            <> [ pick p "relay" "threshold" "Warn at" c.threshold [ 50.0, 60.0, 70.0, 80.0, 90.0, 95.0 ] pct ]
            <> noteLine "relay" w
        )
    ]

  diskBlock :: WatchersPage -> DiskSettings -> Maybe Watcher -> Array (HH.HTML w Action)
  diskBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.disk" ]
        ( head p "disk" "Disk space" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "One For You row when the disk that holds the bridge's state is below both thresholds, with the biggest folders Roundhouse keeps (state, logs, worktrees, build folders) as hints; it ticks itself when there is room again. It deletes nothing." ] ]
            <>
              [ pick p "disk" "minFreePct" "Below" c.minFreePct [ 5.0, 10.0, 15.0, 20.0, 25.0 ] pct
              , pick p "disk" "minFreeGB" "and below" c.minFreeGB [ 5.0, 10.0, 20.0, 50.0, 100.0 ] (\x -> show (Int.round x) <> " GB")
              ]
            <> noteLine "disk" w
        )
    ]

  worktreesBlock :: WatchersPage -> WorktreesSettings -> Maybe Watcher -> Array (HH.HTML w Action)
  worktreesBlock p c w =
    [ HH.div [ cls [ "watcher-block" ], testId "board.watcher.worktrees" ]
        ( head p "worktrees" "Worktree cleanup" c.on c.everySec w
            <> [ HH.p [ cls [ "dim" ] ] [ HH.text "Removes a git worktree once its branch is merged (git first, then GitHub's or GitLab's merged or closed request), only when it has no changed or untracked file, no commit that is on no remote, no process working in it and no running agent, with `git worktree remove` (never forced). The main checkout is never touched; a branch goes only when git sees it merged. One For You row when a merged worktree has been kept longer than the days below." ] ]
            <>
              [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                  [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked c.dryRun, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "worktrees" (ciPatch "dryRun" (fromBoolean b))), testId "board.watcherDryRun.worktrees" ]
                  , HH.span [ cls [ "bridge-label" ] ] [ HH.text "Dry run: report what it would remove, remove nothing" ]
                  ]
              , pick p "worktrees" "stuckDays" "Row when kept for" c.stuckDays [ 3.0, 7.0, 14.0, 30.0 ] (\x -> show (Int.round x) <> " days")
              , HH.p [ cls [ "dim" ], testId "board.watcherWorktreesRepos" ] [ HH.text ("Looks in: the repos the live merger knows" <> (if null c.repos then "" else ", " <> joinWith ", " c.repos) <> (if null c.roots then "" else "; repos with worktrees under " <> joinWith ", " c.roots) <> ". More: \"repos\" and \"roots\" in the \"worktrees\" part of watchers.json (docs/setup.md).") ]
              ]
            <> noteLine "worktrees" w
        )
    ]
