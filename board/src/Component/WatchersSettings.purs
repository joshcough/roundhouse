-- | Settings > Watchers (docs/plans/2026-12-15-watchers.md phase 4, to-do #483; a list and a page per watcher: to-do
-- | #838, msg #950 "a simple list of all your watchers, and then you can click into each one of them"). The tab opens
-- | on the list: one row per watcher the bridge runs itself (its name, On / Off / Needs setup / Failing, one line of
-- | how it is doing) under a count ("7 watchers · 3 on · 1 needs a look"). A row opens that watcher's own page: what
-- | it does, its switch, how its last check went, how often it checks and Check now, what it watches and its options;
-- | Back returns to the list. Nothing of another watcher is on a watcher's page.
-- |
-- | Everything comes from GET /v1/watchers?settings=1 and goes back as POST /v1/watchers/<id> {one setting} (the Mac's
-- | keyed board only: on the app's board it is read-only, `editable` false).
module Component.WatchersSettings
  ( watchersBody
  , ownerChoices
  , ciPatch
  , Entry
  , RowState
  , entries
  , rowState
  , rowLine
  , countLine
  , watcherName
  , watcherNameOn
  , codeHostNoteText
  , hostLogin
  , glabWords
  , glabShort
  , GitlabHostField
  , gitlabHostIdle
  , gitlabCheckResult
  , OwnForm
  , OwnUi
  , ownFormNew
  , ownErrOnName
  , ownFormOf
  , ownFormCheck
  , ownFormBody
  , ownFormSet
  , ownEveryChoices
  , ownLimitChoices
  , limitText
  ) where

import Prelude

import Bridge.Types.Watcher (ChangesSettings, CiSettings, DiskSettings, GhLine, IssuesSettings, MinutesSettings, OwnSettings, PlanSettings, ProcessesSettings, RelaySettings, StoriesSettings, Watcher, WatchersPage, WorkSettings, WorktreesSettings)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Component.WatchersHelpers (everyChoices, everyText)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromNumber, fromObject, fromString)
import Data.Array (catMaybes, elem, filter, find, length, nub, null, sort)
import Data.Int as Int
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.Number as Number
import Data.String (Pattern(..), Replacement(..), contains, joinWith, replace, take, trim)
import Data.String.CodeUnits as SCU
import Data.String as String
import Data.String.Common (toUpper)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Web.UIEvent.KeyboardEvent as KE
import Utils.Time (ago, span)

-- | The owners to offer as switches: the ones `gh` can see first, then any in the settings it no longer lists.
ownerChoices :: Maybe CiSettings -> Array String -> Array String
ownerChoices ci seen = nub (seen <> sort (maybe [] _.owners ci))

-- | One change for POST /v1/watchers/<id>: {key: value}.
ciPatch :: String -> Json -> Json
ciPatch k v = fromObject (O.fromFoldable [ Tuple k v ])

-- | One watcher of the list: its id, its name here, whether it is switched on, its served state (Nothing: the bridge
-- | sent its settings but no row), and what it still needs before it can do anything (Nothing: nothing).
-- | host and cli: the bridge's code host and its command (story #175), for the sign-in words. claudeOff: it asks Claude
-- | Code, and this bridge runs without Claude (Plan usage).
-- | command (story #432): a watcher of your own, and the command it runs (Nothing: one of the bridge's own).
type Entry = { id :: String, name :: String, on :: Boolean, watcher :: Maybe Watcher, setup :: Maybe String, host :: String, cli :: String, claudeOff :: Boolean, command :: Maybe String }

-- | Story #432: the form for a watcher of your own (Add a watcher, or Edit on its page); id "": a new one. every and
-- | limit are seconds. error: why Save was refused (the board's check or the bridge's words); saving: Save was pressed.
type OwnForm = { id :: String, name :: String, command :: String, every :: Number, limit :: Number, error :: Maybe String, saving :: Boolean }

-- | The form (Nothing: closed) and the watcher whose Delete is being asked about.
type OwnUi = { form :: Maybe OwnForm, deleting :: Maybe String }

-- | Whether a form problem is about the name (shown under it, and focused) rather than the command.
ownErrOnName :: String -> Boolean
ownErrOnName e = contains (Pattern "name") e || contains (Pattern "called") e

ownFormNew :: OwnForm
ownFormNew = { id: "", name: "", command: "", every: 900.0, limit: 60.0, error: Nothing, saving: false }

ownFormOf :: OwnSettings -> OwnForm
ownFormOf o = { id: o.id, name: o.name, command: o.command, every: o.everySec, limit: o.timeoutSec, error: Nothing, saving: false }

-- | A field as he types it (name | command | every | limit); a new word clears the last refusal.
ownFormSet :: String -> String -> OwnForm -> OwnForm
ownFormSet k v f = case k of
  "name" -> f { name = v, error = Nothing }
  "command" -> f { command = v, error = Nothing }
  "every" -> f { every = fromMaybe f.every (Number.fromString v), error = Nothing }
  "limit" -> f { limit = fromMaybe f.limit (Number.fromString v), error = Nothing }
  _ -> f

-- | The form checked before it goes, in words under it (the bridge checks it again): Nothing when it can be sent.
ownFormCheck :: OwnForm -> Maybe String
ownFormCheck f
  | trim f.name == "" = Just "Give the watcher a name."
  | trim f.command == "" = Just "Type the command it runs."
  | otherwise = Nothing

-- | What Save sends: POST /v1/watchers/own (a new one) or /v1/watchers/<id> (a change).
ownFormBody :: OwnForm -> Json
ownFormBody f = fromObject (O.fromFoldable [ Tuple "name" (fromString (trim f.name)), Tuple "command" (fromString (trim f.command)), Tuple "everySec" (fromNumber f.every), Tuple "timeoutSec" (fromNumber f.limit) ])

-- | How often a watcher of your own may run (the bridge takes 1 minute to 24 hours) and how long a run may take (5 s to
-- | 10 minutes).
ownEveryChoices :: Array Number
ownEveryChoices = [ 60.0, 120.0, 300.0, 900.0, 1800.0, 3600.0, 21600.0, 86400.0 ]

ownLimitChoices :: Array Number
ownLimitChoices = [ 10.0, 30.0, 60.0, 120.0, 300.0, 600.0 ]

limitText :: Number -> String
limitText s
  | s < 60.0 = show (Int.round s) <> " seconds"
  | s == 60.0 = "1 minute"
  | otherwise = show (Int.round (s / 60.0)) <> " minutes"

-- | A row's word and its tone (ok, warn, bad, running, off): the colour never stands alone.
type RowState = { word :: String, tone :: String }

-- | The names the list and each page use (the Work view keeps the bridge's own labels).
watcherName :: String -> String
watcherName = case _ of
  "ci" -> "CI failures"
  "issues" -> "Issues and plans"
  "changes" -> "Pull and merge requests"
  "stories" -> "Stories"
  "minutes" -> "Actions minutes"
  "relay" -> "Relay usage"
  "disk" -> "Disk space"
  "worktrees" -> "Worktree cleanup"
  "processes" -> "Process cleanup"
  "work" -> "Work check"
  "plan" -> "Plan usage"
  other -> other

-- | Story #175: what a code host change did, in one line ("Now GitLab. Turned on: Pull and merge requests.").
-- | host: the new host's id (the watchers' names follow it); restored: what went back as it was (a host tried and left).
codeHostNoteText :: String -> String -> Array String -> Array String -> String
codeHostNoteText host label on restored = "Now " <> label <> "." <> (if null on then "" else " Turned on: " <> joinWith ", " (map (watcherNameOn host) on) <> ".")
  <> (if null restored then "" else " Put back as they were before: " <> joinWith ", " (map (watcherNameOn host) restored) <> ".")

-- | A watcher's name on this code host (UI review: "Pull" is GitHub's word, "Merge" GitLab's).
watcherNameOn :: String -> String -> String
watcherNameOn host id = case host, id of
  "gitlab", "changes" -> "Merge requests"
  "github", "changes" -> "Pull requests"
  _, _ -> watcherName id

-- | The bridge's code host's sign-in line: {label, cli, line} (Nothing: the bridge sent none). An older bridge (no host)
-- | is a GitHub one.
-- | To-do #1069: a GitLab sign-in that failed, in the bridge's own words (the host it asked and glab's first line) and
-- | what to do next. An older bridge's line has no `why`: the old words, with its reason.
glabWords :: GhLine -> String
glabWords g = case g.why of
  Nothing -> "GitLab is not signed in on the Mac (" <> err <> "). In a terminal there, run: glab auth login"
  Just _ -> err <> "." <> (if null g.fix then "" else " In a terminal on the Mac, run: " <> joinWith ", then " g.fix <> ".") <> maybe "" (\s -> " glab said: " <> s) g.said
  where
  err = maybe "glab is not signed in" identity g.error

-- | Settings > Code host's GitLab host field (to-do #1069): the text typed (Nothing: the saved one shows), a refusal,
-- | Save and check pressed, what the last Save and check found (to-do #1000), and "Use a different host" tapped (to-do
-- | #998: signed in with no host set, the host shows in words and the field only on that tap).
type GitlabHostField = { text :: Maybe String, error :: Maybe String, checking :: Boolean, result :: Maybe { ok :: Boolean, text :: String }, open :: Boolean }

gitlabHostIdle :: GitlabHostField
gitlabHostIdle = { text: Nothing, error: Nothing, checking: false, result: Nothing, open: false }

-- | To-do #1000: Save and check always ends with a line: "Saved. Signed in to <host> as <user>." or the plain reason.
gitlabCheckResult :: Maybe GhLine -> { ok :: Boolean, text :: String }
gitlabCheckResult = case _ of
  Just g | Just l <- g.login -> { ok: true, text: "Saved. Signed in to " <> fromMaybe "GitLab" g.host <> " as " <> l <> "." }
  Just g -> { ok: false, text: "Saved, but " <> fromMaybe "glab is not signed in" g.error <> "." <> maybe "" (\s -> " glab said: " <> s) g.said }
  Nothing -> { ok: true, text: "Saved." }

-- | The same, short, for a watcher row that needs it.
glabShort :: GhLine -> String
glabShort g = case g.why of
  Just "missing" -> "glab was not found on the Mac"
  Just "pick" -> "No GitLab host chosen"
  Just "failed" -> "glab could not reach GitLab"
  _ -> "GitLab is not signed in on the Mac"

hostLogin :: WatchersPage -> { id :: String, label :: String, cli :: String, line :: Maybe GhLine }
hostLogin p = case maybe "github" _.id p.host of
  "gitlab" -> { id: "gitlab", label: "GitLab", cli: "glab", line: p.glab }
  _ -> { id: "github", label: "GitHub", cli: "gh", line: p.gh }

-- | What an off watcher would do, in a few words (its row's line while it is off). host: the code host's label.
purpose :: String -> String -> String
purpose host = case _ of
  "ci" | host == "GitLab" -> "A to-do for Claude when a GitLab pipeline fails"
  "ci" -> "A to-do for Claude when a GitHub workflow fails"
  "issues" -> "To-dos from your issues and plan files"
  "changes" | host == "GitLab" -> "Fills the MRs lane"
  "changes" -> "Fills the PRs lane"
  "stories" -> "Reads your stories for the Plan lane"
  "minutes" -> "Warns when GitHub Actions minutes run low"
  "relay" -> "Warns when the relay nears its free daily limit"
  "disk" -> "Warns when the Mac's disk is nearly full"
  "worktrees" -> "Removes merged git worktrees from the Mac"
  "processes" -> "Stops tests that a finished job left running"
  "work" -> "Tells Claude about stuck rows in Work"
  "plan" -> "Keeps the plan usage at the top fresh"
  _ -> ""

-- | The same for a row: on a bridge without Claude, Plan usage says what switching it on does, and what it never does.
purposeOf :: Entry -> String
purposeOf e
  | Just c <- e.command = "Runs " <> take 80 c <> (if String.length c > 80 then "…" else "")
  | e.claudeOff = "Asks Claude Code only for its usage figures. Never runs a model."
  | otherwise = purpose e.host e.id

-- | The watchers the page has settings for, in a fixed order (a row never moves when its state changes).
entries :: WatchersPage -> Array Entry
entries p = catMaybes
  [ p.ci <#> \c -> entry "ci" c.on (if (hostLogin p).id /= "gitlab" && null c.owners && null c.repos then Just "No accounts picked yet" else ghMissing) -- GitLab: your own projects, no list
  , p.issues <#> \c -> entry "issues" c.on (if c.github + c.gitlab + c.plans == 0 && not c.jira then Just "No sources set up yet" else Nothing)
  , p.changes <#> \c -> entry "changes" c.on ghMissing
  , p.stories <#> \c -> entry "stories" c.on (if null c.repos then Just "No repos picked yet" else ghMissing)
  , p.minutes <#> \c -> entry "minutes" c.on (if null c.watched then Just "No accounts picked yet" else ghMissing)
  , p.relay <#> \c -> entry "relay" c.on Nothing
  , p.disk <#> \c -> entry "disk" c.on Nothing
  , p.worktrees <#> \c -> entry "worktrees" c.on Nothing
  , p.processes <#> \c -> entry "processes" c.on Nothing
  , p.work <#> \c -> entry "work" c.on Nothing
  , p.plan <#> \c -> entry "plan" c.on Nothing
  ]
  -- story #432: your own, after the bridge's, in the order you added them
  <> map (\o -> (entry o.id o.on Nothing) { name = o.name, command = Just o.command }) p.own
  where
  entry id on setup = { id, name: watcherNameOn (hostLogin p).id id, on, watcher: find (\w -> w.id == id) p.watchers, setup: if on then setup else Nothing, host: (hostLogin p).label, cli: (hostLogin p).cli, claudeOff: id == "plan" && maybe false _.claudeOff p.plan, command: Nothing }
  ghMissing =
    let
      h = hostLogin p
    in
      case h.line of
        Just g | g.login == Nothing -> Just (if h.id == "gitlab" then glabShort g else h.label <> " is not signed in on the Mac")
        _ -> Nothing

rowState :: Entry -> RowState
rowState e
  | not e.on = { word: "Off", tone: "off" }
  | isJust e.setup = { word: "Needs setup", tone: "warn" }
  | otherwise = case map _.state e.watcher of
      Just "error" -> { word: "Failing", tone: "bad" }
      Just "late" -> { word: "Late", tone: "warn" }
      Just "running" -> { word: if isJust e.command then "Running" else "Checking", tone: "running" }
      _ | idle e -> { word: "Nothing to watch", tone: "off" }
      _ | blind e -> { word: "Can't read", tone: "warn" }
      _ -> { word: "On", tone: "ok" }

-- | On, and its last check found nothing it could watch (relay usage while the relay is off): never a green "On".
idle :: Entry -> Boolean
idle e = e.on && isNothing e.command && maybe false (contains (Pattern "nothing to watch")) (e.watcher >>= _.note)

-- | On, and its last check could not read what it watches for an account (Actions minutes: "not available for me:
-- | …"): it is not watching that, so never a green "On".
blind :: Entry -> Boolean
blind e = e.on && isNothing e.command && maybe false (contains (Pattern "not available for")) (e.watcher >>= _.note)

-- | The same for a list row: the reason alone, short.
failShort :: Entry -> String -> String
failShort e raw
  | isJust e.command = if contains (Pattern "time limit") raw then "The last run " <> raw else "The last run failed: " <> raw
  | contains (Pattern "not signed in") raw = "The Mac's " <> e.host <> " sign-in did not work"
  | contains (Pattern "not installed") raw = "The " <> e.cli <> " tool is not installed on the Mac"
  | contains (Pattern "rate limit") raw = e.host <> "'s rate limit was reached"
  | raw == "" = "The last check failed"
  | otherwise = "The last check failed: " <> raw

-- | A failed check's reason in plain words with what to do next (the scripts' own words name the tool, not the fix).
failWords :: Entry -> String -> String
failWords e raw
  | isJust e.command && contains (Pattern "time limit") raw = "The last run " <> raw <> ". What it printed is under \"Last run\" below. It runs again at the next time."
  | isJust e.command = "The last run failed: " <> (if raw == "" then "no reason given" else raw) <> ". What it printed is under \"Last run\" below. It runs again at the next time; \"Run now\" runs it at once."
  | contains (Pattern "not signed in") raw = "The Mac's " <> e.host <> " sign-in did not work. In a terminal there, run: " <> e.cli <> " auth login"
  | contains (Pattern "not installed") raw = "The " <> e.cli <> " tool is not installed on the Mac. Install it, then in a terminal run: " <> e.cli <> " auth login"
  | contains (Pattern "rate limit") raw = e.host <> "'s rate limit was reached. It tries again at the next check."
  | raw == "" = "The last check failed. It tries again at the next check."
  | otherwise = "The last check failed: " <> raw <> ". It tries again at the next check; \"Check now\" tries at once."

-- | The row's one line: what it would do (off), what it needs (needs setup), why it fails, else the last check's own
-- | words when it left some ("318 GB free (34%)"), else when it last checked and when it will again.
rowLine :: Number -> Entry -> String
rowLine now e
  | not e.on = purposeOf e
  | Just s <- e.setup = s
  | otherwise = case e.watcher of
      Nothing -> "Not checked yet"
      Just w -> case w.state, w.note of
        "error", _ -> take 90 (failShort e (maybe "" identity w.error))
        "ok", Just n | idle e -> upperFirst (replace (Pattern ": nothing to watch") (Replacement "") n)
        "ok", Just n -> upperFirst n
        _, _ | isJust e.command -> ranLine now w
        _, _ -> checkedLine now w

-- | Story #432 (UI review): the same for a watcher of your own, in its own word ("run", never "check").
ranLine :: Number -> Watcher -> String
ranLine now w = case w.state of
  "running" -> "Running now"
  "new" -> "First run " <> next
  _ -> "Ran " <> maybe "never" (\at -> ago (now - at)) w.at <> " · next run " <> next
  where
  next = if w.nextAt > now then "in " <> span (w.nextAt - now) else "due now"

-- | When it last checked and when it will again, in this tab's own word ("check"; the Work view's line says "ran").
checkedLine :: Number -> Watcher -> String
checkedLine now w = case w.state of
  "running" -> "Checking now"
  "new" -> "First check " <> next
  "late" -> "Late: last checked " <> last
  _ -> "Checked " <> last <> " · next " <> next
  where
  last = maybe "never" (\at -> ago (now - at)) w.at
  next = if w.nextAt > now then "in " <> span (w.nextAt - now) else "due now"

upperFirst :: String -> String
upperFirst s = toUpper (SCU.take 1 s) <> SCU.drop 1 s

-- | "7 watchers · 3 on · 1 needs a look": how many there are, how many run, how many want him.
countLine :: Array Entry -> String
countLine es =
  let
    n = length es
    on = length (filter _.on es)
    look = length (filter (\e -> elem (rowState e).tone [ "warn", "bad" ]) es)
  in
    joinWith " · " ([ show n <> (if n == 1 then " watcher" else " watchers"), show on <> " on" ] <> (if look == 0 then [] else [ show look <> (if look == 1 then " needs a look" else " need a look") ]))

-- | The section's body: the page (Nothing: not read yet, or an older bridge), a refused change's words, the watcher
-- | whose page is open (Nothing: the list), the repo being typed on the Stories page, your own watchers' form and Delete
-- | question (story #432), and now.
watchersBody :: forall w. Maybe WatchersPage -> Maybe String -> Maybe String -> { text :: String, error :: Maybe String } -> OwnUi -> Number -> Array (HH.HTML w Action)
watchersBody page err open draft ownUi now = case page of
  Nothing -> [ HH.p [ cls [ "dim" ], testId "board.watchersNone" ] [ HH.text "Reading the watchers…" ] ] <> errLine
  Just p -> case open >>= \id -> find (\e -> e.id == id) (entries p) of
    Just e -> detail p e
    Nothing -> list p
  where
  errLine = maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.watchersError" ] [ HH.text e ] ]) err

  stateChip :: RowState -> HH.HTML w Action
  stateChip st = HH.span [ cls [ "state-word", "tone-" <> st.tone ] ] [ HH.span [ cls [ "state-dot" ] ] [], HH.text st.word ]

  -- ---- the list
  list :: WatchersPage -> Array (HH.HTML w Action)
  list p =
    let
      es = entries p
      builtIn = filter (isNothing <<< _.command) es
    in
      [ HH.p [ cls [ "settings-intro" ] ] [ HH.text "Watchers check things from your Mac and add to-dos when something needs you. No AI is involved." ] ]
        <> maybe [] (\b -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert" ] [ HH.text b ] ]) p.bad
        <> errLine
        <> maybe [] (\h -> [ HH.p [ cls [ "settings-fact", "settings-host-line" ], testId "board.watchersHost" ] [ HH.text ("Code host: " <> h.label <> ". These are the watchers that work with it; the host is set under General.") ] ]) p.host
        <>
          [ HH.p [ cls [ "settings-count" ], testId "board.watchersCount", HP.attr (HH.AttrName "role") "status" ] [ HH.text (countLine es) ]
          , HH.div [ cls [ "settings-card", "settings-list" ], testId "board.watchersList" ] (map row builtIn)
          ]
        <> (if p.editable then [] else [ HH.p [ cls [ "settings-intro" ], testId "board.watchersReadOnly" ] [ HH.text "To change a watcher, open Settings on the Mac's own board." ] ])
        <> ownList p (filter (isJust <<< _.command) es)

  -- story #432: your own watchers, under their own heading: each a row like the bridge's; Add a watcher (the Mac's board)
  ownList :: WatchersPage -> Array Entry -> Array (HH.HTML w Action)
  ownList p owns =
    [ HH.h4 [ cls [ "own-heading" ], HP.id "own-heading" ] [ HH.text "Your own watchers" ] ]
      <> (if null owns then [] else [ HH.div [ cls [ "settings-card", "settings-list" ], testId "board.ownList", HP.attr (HH.AttrName "aria-labelledby") "own-heading" ] (map row owns) ])
      <>
        [ card ""
            ( (if null owns then [ HH.p [ cls [ "settings-about" ], testId "board.ownNone" ] [ HH.text "A watcher of your own runs a command or script you choose, on a schedule. For example, a script that moves tickets that are no longer blocked into Ready for development. If its last line lists to-dos, each one is added for you." ] ] else [])
                <> case ownUi.form of
                  Just f | f.id == "" && p.editable -> [ ownFormView f ]
                  _ | p.editable -> [ HH.button [ cls [ "chip", "own-add" ], HP.id "own-add", HP.type_ HP.ButtonButton, HE.onClick \_ -> OwnFormOpen Nothing, testId "board.ownAdd" ] [ HH.text "Add a watcher" ] ]
                  _ -> [ hint (if null owns then "Watchers of your own are added on the Mac's own board." else "Watchers of your own are added and changed on the Mac's own board. Here you can switch one on or off.") ]
            )
        ]

  -- the form: name, command, how often, time limit; Cancel and Save
  ownFormView :: OwnForm -> HH.HTML w Action
  ownFormView f =
    let
      new = f.id == ""
      enter k = if KE.key k == "Enter" then OwnFormSave else OwnFormField "noop" ""
      field fid label kids = HH.div [ cls [ "settings-field", "own-field" ] ] ([ HH.label [ HP.for fid, cls [ "own-label" ] ] [ HH.text label ] ] <> kids)
      -- UI review: a problem shows under the field it is about (the name's, else the command's)
      errAt onName = case f.error of
        Just e | ownErrOnName e == onName -> [ HH.p [ cls [ "settings-warn", "own-field-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.ownForm.error" ] [ HH.text e ] ]
        _ -> []
      choice fid label k v choices txt =
        HH.label [ cls [ "settings-pick" ] ]
          [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text label ]
          , HH.select [ HP.id fid, HE.onValueChange (OwnFormField k), testId ("board.ownForm." <> k) ]
              (map (\x -> HH.option [ HP.value (show x), HP.selected (x == v) ] [ HH.text (txt x) ]) (sort (nub (choices <> [ v ]))))
          ]
    in
      HH.div [ cls [ "own-form" ], testId "board.ownForm", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") (if new then "Add a watcher" else "Edit this watcher") ]
        ( (if new then [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text "Add a watcher" ] ] else [])
            <>
              [ field "own-name" "Name"
                  ( [ HH.input [ HP.id "own-name", HP.type_ HP.InputText, HP.value f.name, HP.placeholder "Jira: unblocked to Ready", HP.attr (HH.AttrName "maxlength") "60", HE.onValueInput (OwnFormField "name"), HE.onKeyDown enter, testId "board.ownForm.name" ] ] <> errAt true )
              , field "own-command" "Command"
                  ( [ HH.input [ HP.id "own-command", cls [ "own-command-input" ], HP.type_ HP.InputText, HP.value f.command, HP.placeholder "node ~/bin/jira-ready.mjs", HP.attr (HH.AttrName "autocomplete") "off", HP.attr (HH.AttrName "autocapitalize") "off", HP.attr (HH.AttrName "autocorrect") "off", HP.attr (HH.AttrName "spellcheck") "false", HP.attr (HH.AttrName "aria-describedby") "own-command-note", HE.onValueInput (OwnFormField "command"), HE.onKeyDown enter, testId "board.ownForm.command" ]
                  , HH.div [ cls [ "dim", "bridge-note" ], HP.id "own-command-note" ] [ HH.text "Runs as you on this Mac, in your home folder, with no shell: quotes work, but pipes, ; and $VARIABLES do not. Put those in a script and run the script." ]
                  ] <> errAt false
                  )
              , choice "own-every" "Run every" "every" f.every ownEveryChoices everyText
              , choice "own-limit" "Stop a run after" "limit" f.limit ownLimitChoices limitText
              , HH.div [ cls [ "dim", "bridge-note" ] ]
                  [ HH.text "To add to-dos, its last line lists them, for example:"
                  , HH.code [ cls [ "own-example" ] ] [ HH.text "WATCHER-RESULT {\"rows\": [{\"key\": \"DEMO-7\", \"title\": \"DEMO-7 is ready\"}]}" ]
                  , HH.text "A to-do it stops listing is ticked. A script that prints no such line just runs."
                  ]
              , HH.a [ cls [ "chip", "own-doc" ], HP.href "https://github.com/joshcough/roundhouse/blob/main/docs/own-watchers.md", HP.target "_blank", HP.rel "noopener" ] [ HH.text "See an example (opens GitHub)" ]
              ]
            <>
              [ HH.div [ cls [ "settings-actions", "own-actions" ] ]
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> OwnFormCancel, testId "board.ownForm.cancel" ] [ HH.text "Cancel" ]
                  , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HP.disabled f.saving, HE.onClick \_ -> OwnFormSave, testId "board.ownForm.save" ] [ HH.text (if f.saving then "Saving…" else if new then "Add watcher" else "Save changes") ]
                  ]
              ]
        )

  row :: Entry -> HH.HTML w Action
  row e =
    let
      st = rowState e
    in
      HH.button
        [ cls [ "settings-list-row" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherPick (Just e.id), testId ("board.watcherRow." <> e.id), HP.attr (HH.AttrName "aria-label") (e.name <> ": " <> st.word <> ". " <> rowLine now e) ]
        [ HH.span [ cls [ "settings-list-main" ] ]
            ( [ HH.span [ cls [ "settings-list-name" ] ] [ HH.text e.name ] ]
                -- to-do #958: what it does, while it is on too (an off row's line already says it)
                <> (if e.on && purposeOf e /= "" then [ HH.span [ cls [ "settings-list-about" ], testId ("board.watcherAbout." <> e.id) ] [ HH.text (purposeOf e) ] ] else [])
                <> [ HH.span [ cls [ "settings-list-line" ], testId ("board.watcherLine." <> e.id) ] [ HH.text (rowLine now e) ] ]
            )
        , stateChip st
        , HH.span [ cls [ "settings-list-chev" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text "›" ]
        ]

  -- ---- one watcher's page
  detail :: WatchersPage -> Entry -> Array (HH.HTML w Action)
  detail p e =
    [ HH.div [ cls [ "settings-detail" ], testId ("board.watcher." <> e.id) ]
        ( [ HH.button [ cls [ "chip", "settings-back" ], HP.id "watcher-back", HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherPick Nothing, testId "board.watcherBack", HP.attr (HH.AttrName "aria-label") "Back to all watchers" ] [ HH.text "‹ Watchers" ]
          , HH.h3 [ cls [ "settings-detail-title" ] ] [ HH.text e.name ]
          ]
            <> errLine
            <> body
            <> (if p.editable then [] else [ HH.p [ cls [ "settings-intro" ], testId "board.watchersReadOnly" ] [ HH.text (if isJust e.command then "To change its command, open Settings on the Mac's own board. You can switch it on or off here." else "To change this watcher, open Settings on the Mac's own board.") ] ])
        )
    ]
    where
    body = case e.id of
      "ci" -> maybe [] (ciPage p e) p.ci
      "issues" -> maybe [] (issuesPage p e) p.issues
      "changes" -> maybe [] (changesPage p e) p.changes
      "stories" -> maybe [] (storiesPage p e) p.stories
      "minutes" -> maybe [] (minutesPage p e) p.minutes
      "relay" -> maybe [] (relayPage p e) p.relay
      "disk" -> maybe [] (diskPage p e) p.disk
      "worktrees" -> maybe [] (worktreesPage p e) p.worktrees
      "processes" -> maybe [] (processesPage p e) p.processes
      "work" -> maybe [] (workPage p e) p.work
      "plan" -> maybe [] (planPage p e) p.plan
      _ -> maybe [] (ownPage p e) (find (\o -> o.id == e.id) p.own)

  about :: String -> HH.HTML w Action
  about t = HH.p [ cls [ "settings-about" ] ] [ HH.text t ]

  card :: String -> Array (HH.HTML w Action) -> HH.HTML w Action
  card title kids = HH.div [ cls [ "settings-card" ] ] ((if title == "" then [] else [ HH.h4 [ cls [ "settings-card-title" ] ] [ HH.text title ] ]) <> kids)

  fact :: String -> String -> HH.HTML w Action
  fact tid t = HH.p ([ cls [ "settings-fact" ] ] <> (if tid == "" then [] else [ testId tid ])) [ HH.text t ]

  hint :: String -> HH.HTML w Action
  hint t = HH.div [ cls [ "dim", "bridge-note" ] ] [ HH.text t ]

  switch :: WatchersPage -> String -> String -> String -> String -> Boolean -> HH.HTML w Action
  switch p = switchIf p.editable

  -- story #432: your own watcher's switch also works on the app's board (p.ownSwitch)
  switchIf :: Boolean -> String -> String -> String -> String -> Boolean -> HH.HTML w Action
  switchIf can tid id k label on =
    HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
      [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HP.disabled (not can), HE.onChecked (\b -> WatcherSet id (ciPatch k (fromBoolean b))), testId tid ]
      , HH.span [ cls [ "bridge-label" ] ] [ HH.text label ]
      ]

  -- A whole-number setting as a choice list (the bridge checks the range); the current value is always offered.
  pick :: WatchersPage -> String -> String -> String -> Number -> Array Number -> (Number -> String) -> HH.HTML w Action
  pick p id k label v choices txt =
    HH.label [ cls [ "settings-pick" ] ]
      [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text label ]
      , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet id (ciPatch k (fromNumber (maybe v identity (Number.fromString s))))), testId ("board.watcherSet." <> id <> "." <> k) ]
          (map (\x -> HH.option [ HP.value (show x), HP.selected (x == v) ] [ HH.text (txt x) ]) (sort (nub (choices <> [ v ]))))
      ]

  pct :: Number -> String
  pct x = show (Int.round x) <> "%"

  days :: Number -> String
  days x = show (Int.round x) <> (if x == 1.0 then " day" else " days")

  -- The first card of every page: its switch, how it is doing now, how often it checks and Check now.
  top :: WatchersPage -> Entry -> Number -> String -> Array (HH.HTML w Action) -> HH.HTML w Action
  top p e every runLabel facts =
    let
      st = rowState e
      running = maybe false (\x -> x.state == "running") e.watcher
      -- Stories cannot be on with no repos (the bridge refuses it): its switch waits for the first repo
      waits = e.id == "stories" && not e.on && maybe false (\c -> null c.repos) p.stories
      -- UI review (#175, point 7): the switch says what it does; its state is the word beside the dot below
      runWord = "Run this watcher"
      choices = if isJust e.command then ownEveryChoices else everyChoices
    in
      card ""
        ( [ if waits then HH.label [ cls [ "bridge-row", "bridge-bool" ] ] [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked false, HP.disabled true, testId ("board.watcherToggle." <> e.id) ], HH.span [ cls [ "bridge-label" ] ] [ HH.text runWord ] ]
            else switchIf (p.editable || (isJust e.command && p.ownSwitch)) ("board.watcherToggle." <> e.id) e.id "on" runWord e.on
          , HH.div [ cls [ "settings-status" ], testId ("board.watcherStatus." <> e.id), HP.attr (HH.AttrName "role") "status" ]
              [ stateChip st, HH.span [ cls [ "settings-status-line" ] ] [ HH.text (statusLine e) ] ]
          ]
            <> noteLine e
            <> facts
            <>
              [ HH.div [ cls [ "settings-run" ] ]
                  ( [ HH.label [ cls [ "settings-pick" ] ]
                        [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text (if isJust e.command then "Run every" else "Check every") ]
                        , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet e.id (ciPatch "everySec" (fromNumber (maybe every identity (Number.fromString s))))), testId ("board.watcherEvery." <> e.id) ]
                            (map (\s -> HH.option [ HP.value (show s), HP.selected (s == every) ] [ HH.text (everyText s) ]) (nub (choices <> (if elem every choices then [] else [ every ]))))
                        ]
                    ]
                      <>
                        -- story #197 (AC3): while a pass runs, a status where the button was, never a button that looks pressable
                        ( if p.editable && running && isJust e.command then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled true, testId ("board.watcherRunning." <> e.id) ] [ HH.text "Running…" ] ]
                          else if p.editable && running then [ HH.span [ cls [ "watcher-run-state", "watcher-running" ], testId ("board.watcherRunning." <> e.id) ] [ HH.span [ cls [ "watcher-dot" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.text "Running now" ] ]
                          else if p.editable then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherRun e.id, HP.disabled (not e.on), testId ("board.watcherRun." <> e.id) ] [ HH.text runLabel ] ]
                          else []
                        )
                  )
              ]
            <> (if p.editable && not e.on then [ hint ("Switch it on to use \"" <> runLabel <> "\".") ] else [])
            -- story #197 review: what the button does, as on the watcher's sheet
            <> (if p.editable && e.on && not running && not (isJust e.command && map _.state e.watcher == Just "error") then [ hint (if isJust e.command then "\"Run now\" runs it once now, without waiting for its next run." else "\"" <> runLabel <> "\" checks once now, without waiting for the next check.") ] else [])
        )

  -- when it last checked and when it will again; a failing check's own words in full
  statusLine :: Entry -> String
  statusLine e
    | isJust e.command = ownStatus e
    | not e.on = "It checks nothing while it is off."
    | Just x <- e.setup = x <> ". " <> fixHint e <> "."
    | otherwise = case e.watcher of
        Nothing -> "Not checked yet."
        Just w -> case w.state of
          "error" -> failWords e (maybe "" identity w.error)
          _ | blind e && e.id == "plan" -> "Claude Code gave no usage figures. The reason is under \"Last check\" below. It tries again by itself."
          _ | blind e -> "GitHub did not give the numbers for an account, so it is not watched. The reason is under \"Last check\" below; if it names a command, run it in a terminal on the Mac. It tries again by itself."
          _ -> checkedLine now w <> "."

  -- Story #432 (UI review): a watcher of your own: what went wrong, what to do, when it runs again, and the to-do it
  -- added after 3 failed runs in a row
  ownStatus :: Entry -> String
  ownStatus e
    | not e.on = "It does not run while it is off."
    | otherwise = case e.watcher of
        Nothing -> "Not run yet."
        Just w -> case w.state of
          "running" -> "Running now. What it prints shows under \"Last run\" when it ends."
          "error" ->
            let
              raw = maybe "" identity w.error
              again = if w.nextAt > now then " It runs again in " <> span (w.nextAt - now) <> "." else " It runs again soon."
              todo = if w.fails >= 3 then " A to-do was added for you after " <> show w.fails <> " failed runs in a row." else ""
            in
              if contains (Pattern "time limit") raw then "The last run " <> raw <> ". To give it longer, press Edit below and change \"Stop a run after\"." <> again <> todo
              else "The last run failed: " <> (if raw == "" then "no reason given" else raw) <> ". What it printed is under \"Last run\" below. Fix the command or script, then press \"Run now\"." <> again <> todo
          _ -> ranLine now w <> "."

  -- where on this page the missing thing is set
  fixHint :: Entry -> String
  fixHint e
    | e.cli == "glab" && isJust e.setup && e.id /= "issues" = "See Code host under General"
    | e.setup == Just (e.host <> " is not signed in on the Mac") = "In a terminal there, run: " <> e.cli <> " auth login"
    | otherwise = case e.id of
        "issues" -> "See \"Set on the Mac\" below"
        "stories" -> "Add one under \"Repos\" below"
        _ -> "Pick accounts under \"What to watch\" below"

  -- a row watcher's last word ("318 GB free (34%)"), only while it is on and its last check did not fail (an older
  -- check's word beside a failure reads as the failure's reason)
  noteLine :: Entry -> Array (HH.HTML w Action)
  noteLine e = case e.watcher >>= _.note of
    Just n | e.on && isNothing e.command && map _.state e.watcher /= Just "error" -> [ fact ("board.watcherNote." <> e.id) ("Last check: " <> n) ]
    _ -> []

  more :: String -> Array String -> HH.HTML w Action
  more tid lines =
    HH.details [ cls [ "settings-more" ], testId tid ]
      ([ HH.summary_ [ HH.text "Set on the Mac" ] ] <> map (\l -> HH.p [ cls [ "settings-more-line" ] ] [ HH.text l ]) lines)

  ghFact :: WatchersPage -> String -> Array (HH.HTML w Action)
  ghFact p tid =
    let
      h = hostLogin p
    in
      case h.line of
        Just g | Just l <- g.login -> [ fact tid ("Signed in to " <> h.label <> maybe "" (" at " <> _) g.host <> " as " <> l <> ".") ]
        Just g | h.id == "gitlab" -> [ HH.p [ cls [ "settings-warn" ], testId tid ] [ HH.text (glabWords g <> (if g.why == Just "pick" then " Choose it under Code host in General." else "")) ] ]
        Just g -> [ HH.p [ cls [ "settings-warn" ], testId tid ] [ HH.text (h.label <> " is not signed in on the Mac (" <> maybe (h.cli <> " is not signed in") identity g.error <> "). In a terminal there, run: " <> h.cli <> " auth login") ] ]
        Nothing -> []

  ciPage :: WatchersPage -> Entry -> CiSettings -> Array (HH.HTML w Action)
  ciPage p e c =
    [ about (if gitlab then "When a pipeline fails on the default branch of one of your GitLab projects, this adds a to-do for Claude. The to-do clears itself when the pipeline passes again." else "When a GitHub Actions workflow fails, this adds a to-do for Claude. The to-do clears itself when the workflow passes again.")
    , top p e c.everySec "Check now" (ghFact p "board.watcherGh")
    ]
      <> (if gitlab then gitlabWatch else githubWatch)
      <>
        [ card "Options"
            [ switch p "board.watcherErrorLines" "ci" "errorLines" "Include the first lines of the failed log" c.errorLines
            , hint (if c.errorLines then "Up to 12 lines in the to-do; secrets are hidden." else "The to-do has a link to the failed " <> (if gitlab then "pipeline" else "run") <> " only.")
            , hint (if gitlab then "With this watcher on, you can turn off GitLab's own pipeline emails." else "With this watcher on, you can turn off GitHub's own Actions emails.")
            ]
        ]
      <>
        ( if null c.repos && null c.exclude then []
          else
            [ more "board.watcherMore.ci"
                ( (if null c.repos then [] else [ "Also watched: " <> joinWith ", " c.repos <> "." ])
                    <> (if null c.exclude then [] else [ "Left out: " <> joinWith ", " c.exclude <> "." ])
                    <> [ "Single " <> (if gitlab then "projects" else "repos") <> " to add or leave out are not set on this page: ask Claude on the Mac to add one; it knows where they are kept." ]
                )
            ]
        )
    where
    gitlab = (hostLogin p).id == "gitlab"
    -- to-do #974: GitLab watches the default branch of each project he can push to; nothing to pick
    gitlabWatch =
      [ card "What to watch"
          [ fact "board.watcherCiGitlab" "The default branch of each GitLab project you can push to (the 100 most active)."
          , hint "Other branches are not watched on GitLab."
          ]
      ]
    githubWatch =
      [ card "What to watch"
          ( owners
              <>
                [ HH.label [ cls [ "settings-pick" ] ]
                    [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text "Branches" ]
                    , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet "ci" (ciPatch "branches" (fromString s))), testId "board.watcherBranches" ]
                        [ HH.option [ HP.value "all", HP.selected (c.branches /= "default") ] [ HH.text "All branches" ]
                        , HH.option [ HP.value "default", HP.selected (c.branches == "default") ] [ HH.text "Default branch only" ]
                        ]
                    ]
                ]
          )
      ]
    seen = maybe [] _.owners p.gh
    choices = ownerChoices (Just c) seen
    owners =
      if null choices then [ hint "No accounts to offer yet: sign in to GitHub on the Mac first." ]
      else
        [ HH.div [ cls [ "settings-group" ], testId "board.watcherOwners", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Accounts to watch" ]
            ( [ HH.span [ cls [ "settings-group-label" ] ] [ HH.text "Accounts to watch (every repo of each)" ] ]
                <> map owner choices
            )
        , hint "Actions minutes watches the same accounts, and switches on with them, unless you set it yourself."
        ]
    owner o =
      let
        on = elem o c.owners
        next b = if b then nub (c.owners <> [ o ]) else filter (_ /= o) c.owners
      in
        HH.label [ cls [ "bridge-row", "bridge-bool" ], testId ("board.watcherOwner." <> o) ]
          [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HP.disabled (not p.editable), HE.onChecked (\b -> WatcherSet "ci" (ciPatch "owners" (fromArray (map fromString (next b))))) ]
          , HH.span [ cls [ "bridge-label" ] ] [ HH.text (o <> if elem o seen then "" else " (GitHub no longer lists it)") ]
          ]

  issuesPage :: WatchersPage -> Entry -> IssuesSettings -> Array (HH.HTML w Action)
  issuesPage p e c =
    [ about "Adds to-dos from issues assigned to you, unticked lines in plan files, and Jira lists."
    , top p e c.everySec "Check now" (if null bits && e.on then [] else [ fact "board.watcherIssuesSources" (if null bits then "No sources set up yet." else "Sources: " <> joinWith ", " bits <> ".") ])
    , more "board.watcherMore.issues" [ "Sources (repos, plan files, Jira lists) are not set on this page: ask Claude on the Mac to add one; it knows where they are kept." ]
    ]
    where
    bits = filter (_ /= "")
      [ if c.github > 0 then show c.github <> " GitHub repo" <> s c.github else ""
      , if c.gitlab > 0 then show c.gitlab <> " GitLab project" <> s c.gitlab else ""
      , if c.plans > 0 then show c.plans <> " plan repo" <> s c.plans else ""
      , if c.jira then "Jira" else ""
      ]
    s n = if n == 1 then "" else "s"

  changesPage :: WatchersPage -> Entry -> ChangesSettings -> Array (HH.HTML w Action)
  changesPage p e c =
    [ about ("Fills the board's " <> (if c.forge == "gitlab" then "MRs" else "PRs") <> " lane: your open " <> (if c.forge == "gitlab" then "merge requests" else "pull requests") <> ", the ones waiting for your review, and every open one in the " <> repos <> " you watch. It only reads.")
    , top p e c.everySec "Check now" loginLine
    , card "What to show"
        [ serviceLine
        , switch p "board.watcherSet.changes.review" "changes" "review" "Show requests waiting for my review" c.review
        , pick p "changes" "recentDays" "Show my merged or closed ones for" c.recentDays [ 0.0, 7.0, 14.0, 30.0 ] (\x -> if x == 0.0 then "Don't show" else days x)
        , fact "board.watcherChangesWatch" (if null c.watch then "Watched " <> repos <> ": none." else "Watched " <> repos <> ": " <> joinWith ", " c.watch <> ".")
        ]
    , more "board.watcherMore.changes" [ upperFirst repos <> " to watch are not set on this page: ask Claude on the Mac to add one; it knows where they are kept." ]
    ]
    where
    gitlab = c.forge == "gitlab"
    repos = if gitlab then "projects" else "repos" -- to-do #974: GitLab's word
    -- story #175: the service is the bridge's code host (Settings > General); an older bridge still has its own choice
    serviceLine = case p.host of
      Just h -> fact "board.watcherChangesService" ("Code host: " <> h.label <> (if gitlab && c.gitlabHost /= "" then " at " <> c.gitlabHost else "") <> " (set under General).")
      Nothing ->
        HH.label [ cls [ "settings-pick" ] ]
          [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text "Service" ]
          , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\s -> WatcherSet "changes" (ciPatch "forge" (fromString s))), testId "board.watcherSet.changes.forge" ]
              [ HH.option [ HP.value "github", HP.selected (not gitlab) ] [ HH.text "GitHub" ]
              , HH.option [ HP.value "gitlab", HP.selected gitlab ] [ HH.text "GitLab" ]
              ]
          ]
    loginLine = case p.glab of
      Nothing | gitlab -> [ fact "board.watcherChangesLogin" ("Uses the Mac's GitLab sign-in" <> (if c.gitlabHost == "" then "" else " on " <> c.gitlabHost) <> " (in a terminal there: glab auth login).") ]
      _ -> ghFact p "board.watcherChangesLogin"

  -- Story #149: the repos that hold stories (each removable, one added by name), the repo of the order issue, how long
  -- a closed story stays on the Plan lane. It cannot be on with no repos (the bridge refuses it): the switch waits.
  storiesPage :: WatchersPage -> Entry -> StoriesSettings -> Array (HH.HTML w Action)
  storiesPage p e c =
    [ about "Reads your stories (GitHub issues labelled story) and the order issue that ranks them, and shows them on the Plan lane. It changes nothing on GitHub, with one exception: a question you write in a story's comments comes to chat, and Claude's answer is posted under it."
    , top p e c.everySec "Check now" (ghFact p "board.watcherStoriesLogin" <> (if null c.repos && not e.on && p.editable then [ hint "Add a repo under \"Repos\" below before you switch it on." ] else []))
    , card "Repos"
        ( (if null c.repos then [ fact "board.watcherStoriesNone" "No repos yet. Add the repos whose issues are your stories." ] else [ HH.ul [ cls [ "settings-repos" ], testId "board.watcherStoriesRepos" ] (map repoRow c.repos) ])
            <> (if p.editable && lastOne then [ hint "To remove the last repo, switch the watcher off first." ] else [])
            <> (if p.editable then [ addRow ] else [])
        )
    , card "Order"
        [ HH.label [ cls [ "settings-pick" ] ]
            [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text "Order issue in" ]
            , HH.select [ HP.disabled (not p.editable), HE.onValueChange (\v -> WatcherSet "stories" (ciPatch "order" (fromString v))), testId "board.watcherSet.stories.order" ]
                ( [ HH.option [ HP.value "", HP.selected (c.order == "") ] [ HH.text "None yet" ] ]
                    <> map (\r -> HH.option [ HP.value r, HP.selected (r == c.order) ] [ HH.text r ]) (nub (c.repos <> (if c.order == "" then [] else [ c.order ])))
                )
            ]
        , hint "The order issue is one open issue labelled story-order: its body lists the stories, top first. Ask Claude in chat to make it or to re-rank; pick the repo it lives in here."
        , hint (if c.order == "" then "With no order issue, open stories are listed oldest first under \"Not ranked yet\"." else "The stories are ranked by the order issue in " <> c.order <> ".")
        , pick p "stories" "doneDays" "Keep closed stories on the Plan for" c.doneDays [ 7.0, 14.0, 30.0, 60.0, 90.0 ] days
        ]
    , more "board.watcherMore.stories" [ "To write a story, rank the list or close one, ask Claude in chat." ]
    ]
    where
    lastOne = e.on && length c.repos == 1
    -- owner/<wbr>repo: a long name wraps after the slash, not inside a word
    slashed r = case String.indexOf (Pattern "/") r of
      Just i -> [ HH.text (SCU.take (i + 1) r), HH.wbr [], HH.text (SCU.drop (i + 1) r) ]
      Nothing -> [ HH.text r ]
    repoRow r =
      HH.li [ cls [ "settings-repo" ], testId ("board.watcherStoriesRepo." <> r) ]
        ( [ HH.span [ cls [ "settings-repo-name" ] ] (slashed r <> (if r == c.order then [ HH.span [ cls [ "dim" ] ] [ HH.text " · order issue" ] ] else [])) ]
            <>
              ( if p.editable then
                  [ HH.button
                      [ cls [ "chip", "settings-repo-remove" ]
                      , HP.type_ HP.ButtonButton
                      , HP.disabled lastOne
                      , HE.onClick \_ -> WatcherSet "stories" (ciPatch "repos" (fromArray (map fromString (filter (_ /= r) c.repos))))
                      , HP.title (if lastOne then "Switch the watcher off to remove its last repo" else "Stop reading stories from " <> r)
                      , HP.attr (HH.AttrName "aria-label") ("Remove " <> r)
                      , testId ("board.watcherStoriesRemove." <> r)
                      ]
                      [ HH.text "Remove" ]
                  ]
                else []
              )
        )
    addRow =
      HH.div [ cls [ "settings-add" ] ]
        [ HH.label [ cls [ "settings-add-label" ], HP.for "story-repo" ] [ HH.text "Add a repo" ]
        , HH.div [ cls [ "settings-add-row" ] ]
            [ HH.input
                [ HP.id "story-repo"
                , cls [ "settings-input" ]
                , HP.type_ HP.InputText
                , HP.value draft.text
                , HP.placeholder "owner/repo"
                , HP.attr (HH.AttrName "autocomplete") "off"
                , HP.attr (HH.AttrName "autocapitalize") "off"
                , HP.attr (HH.AttrName "spellcheck") "false"
                , HE.onValueInput StoryRepoInput
                , HE.onKeyDown (\k -> if KE.key k == "Enter" then StoryRepoAdd else StoryRepoInput draft.text)
                , HP.attr (HH.AttrName "aria-describedby") "story-repo-note"
                , HP.attr (HH.AttrName "aria-invalid") (if isJust draft.error then "true" else "false")
                , testId "board.watcherStoriesInput"
                ]
            , HH.button [ cls [ "chip", "settings-add-btn" ], HP.type_ HP.ButtonButton, HP.disabled (draft.text == ""), HE.onClick \_ -> StoryRepoAdd, testId "board.watcherStoriesAdd" ] [ HH.text "Add" ]
            ]
        , case draft.error of
            Just e -> HH.p [ cls [ "settings-warn", "settings-add-error" ], HP.id "story-repo-note", HP.attr (HH.AttrName "role") "alert", testId "board.watcherStoriesError" ] [ HH.text e ]
            Nothing -> HH.div [ cls [ "dim", "bridge-note" ], HP.id "story-repo-note" ] [ HH.text "A GitHub repo, as owner/repo. Its issues labelled story show on the Plan." ]
        ]

  minutesPage :: WatchersPage -> Entry -> MinutesSettings -> Array (HH.HTML w Action)
  minutesPage p e c =
    [ about "Adds a to-do for you when an account's GitHub Actions minutes for the month pass the limit below, or run out. It clears itself when they are back under."
    , top p e c.everySec "Check now" [ hint "Until you set this switch yourself, it is on whenever accounts are picked, here or under CI failures." ]
    , card "What to watch"
        ( [ pick p "minutes" "threshold" "Warn at" c.threshold [ 50.0, 60.0, 70.0, 80.0, 90.0, 95.0 ] pct
          , fact "board.watcherMinutesOwners" (if null c.watched then "No accounts yet: pick them below." else "Watching: " <> joinWith ", " c.watched <> (if null c.owners then " (the accounts CI failures watches)." else "."))
          ]
            <> owners
        )
    , card "Options"
        [ switch p "board.watcherPause.minutes" "minutes" "pause" "Pause CI when the minutes run out" c.pause
        , hint "Sets the Actions variable CI_PAUSED to true on the account's private repos until the minutes reset. Workflows that check it are skipped, not failed."
        ]
    ]
    where
    seen = maybe [] _.owners p.gh
    choices = nub (seen <> sort c.owners)
    owners =
      if null choices then []
      else
        [ HH.div [ cls [ "settings-group" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Accounts to watch" ]
            ( [ HH.span [ cls [ "settings-group-label" ] ] [ HH.text "Accounts (none picked: the same as CI failures)" ] ]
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

  relayPage :: WatchersPage -> Entry -> RelaySettings -> Array (HH.HTML w Action)
  relayPage p e c =
    [ about "Adds a to-do for you when the relay passes the limit below of today's free requests (100,000 a day). It clears itself when the day resets, at 00:00 UTC."
    , top p e c.everySec "Check now" []
    , card "Options" [ pick p "relay" "threshold" "Warn at" c.threshold [ 50.0, 60.0, 70.0, 80.0, 90.0, 95.0 ] pct ]
    ]

  -- story #569: the cleanup of what a finished job left running
  processesPage :: WatchersPage -> Entry -> ProcessesSettings -> Array (HH.HTML w Action)
  processesPage p e c =
    [ about "Stops tests, builds and simulators that a finished job left running, 5 minutes after it finished. The Processes list in Work shows what runs, and for which job."
    , card "Safety"
        [ switch p "board.watcherDryRun.processes" "processes" "dryRun" "Only report, don't stop" c.dryRun
        , hint (if c.dryRun then "Each check says what it would stop, and stops nothing." else "Off: each check stops the leftovers it finds.")
        , HH.p [ cls [ "settings-fact" ] ] [ HH.text "A test of a job still at work is never stopped, and never loses its place in line. One with no output and no CPU for 15 minutes is reported to Claude. What was started by hand, or by a job that is not known, is left alone." ]
        ]
    , top p e c.everySec (if c.dryRun then "Check now" else "Stop leftovers now") []
    ]

  workPage :: WatchersPage -> Entry -> WorkSettings -> Array (HH.HTML w Action)
  workPage p e c =
    [ about "Looks at every row in Work's Now tab: a process that is gone, a wait on a job that already ended, an agent that has not moved since the last check. A stuck row then says what is wrong, and Claude gets one line about it. When every row is fine it sends nothing."
    , top p e c.everySec "Check now" []
    ]

  -- Story #432: a watcher of your own: what it does, its switch and Run now, its last run (a failed or timed-out one with
  -- what it printed), and its command with Edit and Delete (the Mac's board).
  ownPage :: WatchersPage -> Entry -> OwnSettings -> Array (HH.HTML w Action)
  ownPage p e o =
    [ about ("Runs your command every " <> everyText o.everySec <> ". If its last line lists to-dos, each one is added for you, and one it stops listing is ticked.")
    , top p e o.everySec "Run now" []
    , card "Last run" lastRun
    , card "Setup" (case ownUi.form of
        Just f | f.id == o.id && p.editable -> [ ownFormView f ]
        _ -> commandView)
    ]
    where
    lastRun = case o.last of
      Nothing -> [ fact ("board.ownLast." <> o.id) (if o.on then "Not run yet." else "Not run yet. Switch it on to run it.") ]
      Just l ->
        [ HH.div [ cls [ "settings-status" ], testId ("board.ownLast." <> o.id) ]
            [ stateChip (if l.ok then { word: "Finished", tone: "ok" } else if l.timedOut then { word: "Timed out", tone: "bad" } else { word: "Failed", tone: "bad" })
            , HH.span [ cls [ "settings-status-line" ] ] [ HH.text (ago (now - l.at) <> (if l.ok then "" else maybe "" (\x -> ": " <> x) l.error)) ]
            ]
        ]
          <> maybe [] (\n -> if l.ok then [ fact ("board.ownNote." <> o.id) (upperFirst n <> ".") ] else []) (e.watcher >>= _.note)
          <> (if l.output == "" then [ hint "It printed nothing." ] else [ HH.p [ cls [ "dim", "watcher-output-h" ] ] [ HH.text (if l.ok then "What it printed" else "What it printed before it stopped") ], HH.pre [ cls [ "watcher-output" ], HP.tabIndex 0, testId ("board.ownOutput." <> o.id) ] [ HH.text l.output ] ])
          <> [ HH.div [ cls [ "settings-actions", "own-actions" ] ] [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> WatcherOpen o.id, testId ("board.ownRuns." <> o.id) ] [ HH.text "See every run" ] ] ]
    commandView =
      [ HH.code [ cls [ "own-command" ], testId ("board.ownCommand." <> o.id) ] [ HH.text o.command ]
      , fact "" ("A run that takes longer than " <> limitText o.timeoutSec <> " is stopped and shown as timed out.")
      ]
        <>
          if not p.editable then []
          else if ownUi.deleting == Just o.id then
            [ HH.div [ cls [ "settings-actions", "own-actions" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Delete this watcher?" ]
                [ HH.p [ cls [ "profile-remove-ask" ], HP.id "own-delete-ask" ] [ HH.text ("Delete \"" <> o.name <> "\"? It stops running, the to-dos it added are ticked, and its run history is removed.") ]
                , HH.button [ cls [ "chip" ], HP.id "own-delete-cancel", HP.type_ HP.ButtonButton, HE.onClick \_ -> OwnDeleteAsk Nothing, testId "board.ownDelete.cancel" ] [ HH.text "Cancel" ]
                , HH.button [ cls [ "destructive" ], HP.id "own-delete-confirm", HP.type_ HP.ButtonButton, HE.onClick \_ -> OwnDelete o.id, testId "board.ownDelete.confirm" ] [ HH.text "Delete watcher" ]
                ]
            ]
          else
            [ HH.div [ cls [ "settings-actions", "own-actions" ] ]
                [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> OwnFormOpen (Just o.id), testId ("board.ownEdit." <> o.id) ] [ HH.text "Edit" ]
                , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.id "own-delete-ask-btn", HE.onClick \_ -> OwnDeleteAsk (Just o.id), testId ("board.ownDeleteAsk." <> o.id) ] [ HH.text "Delete" ]
                ]
            ]

  planPage :: WatchersPage -> Entry -> PlanSettings -> Array (HH.HTML w Action)
  planPage p e c =
    [ about "Asks Claude Code on the Mac how much of your plan is used, and keeps the figure at the top of the board fresh. It uses no tokens. It skips a check when the figure is under 5 minutes old."
    , top p e c.everySec "Check now" (if c.claudeOff then [ fact "board.watcherPlanClaudeOff" "This bridge runs without Claude. Switching this on asks Claude Code only for its usage figures and never runs a model. Everything else stays without Claude." ] else [])
    ]

  diskPage :: WatchersPage -> Entry -> DiskSettings -> Array (HH.HTML w Action)
  diskPage p e c =
    [ about "Adds a to-do for you when the Mac's disk is low on space, naming the biggest folders Roundhouse keeps. It clears itself when there is room again. It deletes nothing."
    , top p e c.everySec "Check now" []
    , card "Options"
        [ pick p "disk" "minFreePct" "Warn when free space is under" c.minFreePct [ 5.0, 10.0, 15.0, 20.0, 25.0 ] pct
        , pick p "disk" "minFreeGB" "and also under" c.minFreeGB [ 5.0, 10.0, 20.0, 50.0, 100.0 ] (\x -> show (Int.round x) <> " GB")
        ]
    ]

  worktreesPage :: WatchersPage -> Entry -> WorktreesSettings -> Array (HH.HTML w Action)
  worktreesPage p e c =
    [ HH.p [ cls [ if c.dryRun then "settings-fact" else "settings-warn", "settings-removes" ], testId "board.watcherRemoves" ] [ HH.text (if c.dryRun then "Report only: this watcher is set to remove nothing." else "Removes folders: this watcher deletes git worktrees on the Mac whose branch is merged.") ]
    , about "Finds git worktrees whose branch is merged and removes them. It adds a to-do for you when a merged one has been kept too long."
    , card "Safety"
        [ switch p "board.watcherDryRun.worktrees" "worktrees" "dryRun" "Only report, don't remove" c.dryRun
        , hint (if c.dryRun then "Each check says what it would remove, and removes nothing." else "Off: each check removes the worktrees it finds.")
        , HH.p [ cls [ "settings-fact" ] ] [ HH.text "A worktree is removed only when all of these are true:" ]
        , HH.ul [ cls [ "settings-points" ] ]
            ( map (\t -> HH.li_ [ HH.text t ])
                [ "its branch is merged"
                , "it has no changed or untracked file"
                , "every commit in it is on a remote"
                , "no process and no agent is working in it"
                ]
            )
        , hint "The main checkout is never touched, and nothing is forced."
        ]
    , top p e c.everySec (if c.dryRun then "Check now" else "Remove merged worktrees now") []
    , card "Options" [ pick p "worktrees" "stuckDays" "Add a to-do when one is kept longer than" c.stuckDays [ 3.0, 7.0, 14.0, 30.0 ] days ]
    , more "board.watcherWorktreesRepos"
        [ "Looks in: the repos Roundhouse merges for you" <> (if null c.repos then "" else ", " <> joinWith ", " c.repos) <> (if null c.roots then "" else "; repos with worktrees under " <> joinWith ", " c.roots) <> "."
        , "To look in more places, ask Claude on the Mac to add a repo or a folder; it knows where they are kept."
        ]
    ]
