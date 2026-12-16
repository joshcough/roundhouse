-- | The Plan lane (docs/plans/2026-12-16-stories.md section 9, story #149): the stories in the planned order, read-only.
-- | The list: repo chips and Ready only, then Planned (rank, title, repo, state, criteria "2 of 5" with a thin bar, what
-- | blocks it, who is on it), Not ranked yet, Closed with open criteria (only when there are any) and Done lately
-- | (folded). A tap on a story opens its page inside the lane: the why, the criteria with their ids, Blocked by and
-- | Blocks (each opens that story), who is on it, the pull requests, Open on GitHub; Back returns to the list. With no
-- | watcher on, no stories, or a repo that could not be read, the lane says what to do in words. Every word is a text
-- | node.
module Component.PlanPanel
  ( Props
  , render
  , storyChip
  ) where

import Prelude

import Bridge.Types.Story (OnIt, StoriesPage, Story, StoryLink)
import Bridge.Types.Watcher (Watcher)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.PlanHelpers (PlanFilter, PlanState, StoryTag, blockedLine, findStory, flagWords, groups, numberOf, onLink, planCount, progress, progressText, repoOf, shortRef, stateWord, storyRepos, whoLine)
import Component.View (button, empty, testId)
import Data.Array (concatMap, filter, find, length, null)
import Data.Int (toNumber)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), contains, joinWith)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (ago)

-- | watcher: the Stories watcher as GET /v1/watchers serves it (Nothing: this bridge lists none).
-- | back: the story a jump came from (its Back returns there; Nothing: to the list).
type Props = { plan :: PlanState, open :: Maybe String, back :: Maybe String, filter :: PlanFilter, doneOpen :: Boolean, watcher :: Maybe Watcher, now :: Number }

render :: forall w. Props -> HH.HTML w Action
render p =
  HH.div [ cls [ "panel-body", "plan" ], testId "ai.plan.panel" ] case p.plan.page of
    _ | p.plan.missing -> [ say "ai.plan.old" "This bridge is older and has no stories list. Update Roundhouse on the Mac to use the Plan." ]
    Nothing | not p.plan.loaded -> [ empty "ai.plan.loading" "Loading…" ]
    Nothing -> notSetUp
    Just pg -> case p.open >>= \r -> findStory r pg.stories of
      Just s -> storyPage pg s
      Nothing -> list pg
  where
  say tid t = HH.p [ cls [ "plan-say" ], testId tid ] [ HH.text t ]
  settingsBtn label = HH.button [ cls [ "chip", "plan-settings" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanSettings, testId "ai.plan.settings" ] [ HH.text label ]
  watcherOn = maybe false _.on p.watcher
  watcherFailing = case p.watcher of
    Just w | w.on && w.state == "error" -> Just (fromMaybe "" w.error)
    _ -> Nothing
  -- before the watcher's first list
  notSetUp =
    [ HH.div [ cls [ "plan-setup" ], testId "ai.plan.setup" ]
        ( if watcherOn then
            [ say "ai.plan.waiting" "The Stories watcher is on and has not sent its first list yet. It checks every few minutes."
            ]
              <> failing
              <> [ settingsBtn "Stories settings" ]
          else
            [ HH.h3 [ cls [ "plan-setup-title" ] ] [ HH.text "No stories yet" ]
            , say "ai.plan.off" "The Plan shows your stories: GitHub issues labelled story, in the order you planned them. The Stories watcher reads them, and it is off."
            , say "ai.plan.how" "Turn it on in Settings › Watchers › Stories and add the repos that hold your stories."
            , settingsBtn "Open Stories settings"
            ]
              <> maybe [] (\e -> [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.bad" ] [ HH.text e ] ]) p.plan.error
        )
    ]
  failing = case watcherFailing of
    Just e -> [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.failing" ] [ HH.text ("Its last check failed" <> (if e == "" then "." else ": " <> e)) ] ]
    Nothing -> []

  -- what is wrong with the list, above it (its stories stay)
  problems :: StoriesPage -> Array (HH.HTML w Action)
  problems pg =
    (if watcherOn then [] else [ HH.div [ cls [ "plan-note" ], testId "ai.plan.watcherOff" ] [ HH.span_ [ HH.text "The Stories watcher is off, so this list is not updated." ], settingsBtn "Turn it on" ] ])
      <> failing
      <> map (\r -> HH.div [ cls [ "plan-note" ], testId ("ai.plan.repoError." <> r.repo) ] [ HH.span_ [ HH.text (repoProblem r.repo (fromMaybe "" r.error)) ], settingsBtn "Stories settings" ]) (filter (isJust <<< _.error) pg.repos)
      <> maybe [] (\e -> [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.orderError" ] [ HH.text ("The order issue was not read: " <> e <> ". The ranks are the ones read before.") ] ]) pg.orderError
      <> map (\e -> HH.p [ cls [ "plan-warn" ], testId "ai.plan.error" ] [ HH.text e ]) pg.errors
      <> (if pg.more then [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.more" ] [ HH.text "There are more stories than the bridge keeps (300): the last ones are left out." ] ] else [])

  -- ---- the list
  list :: StoriesPage -> Array (HH.HTML w Action)
  list pg =
    let
      g = groups p.filter pg.stories
      all = groups (p.filter { repo = Nothing, ready = false, text = "" }) pg.stories
      repos = storyRepos pg
      nothing = null g.planned && null g.unranked && null g.closedOpen && null g.done
    in
      problems pg
        <> [ HH.p [ cls [ "plan-count", "dim" ], testId "ai.plan.count", HP.attr (HH.AttrName "role") "status" ] [ HH.text (planCount all <> maybe "" (\t -> " · checked " <> ago (p.now - t)) pg.checkedAt) ] ]
        <> nextLine pg
        <> [ HH.div [ cls [ "subtabs", "plan-chips" ], testId "ai.plan.filters", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Show" ]
               ( (if length repos > 1 then [ chip (p.filter.repo == Nothing) "ai.plan.repo.all" (PlanRepo Nothing) "All repos" ] <> map (\r -> chip (p.filter.repo == Just r) ("ai.plan.repo." <> r) (PlanRepo (Just r)) (repoName r)) repos else [])
                   <> [ chip p.filter.ready "ai.plan.ready" (PlanReady (not p.filter.ready)) "Ready only" ]
               )
           ]
        <>
          if null pg.stories then [ HH.div [ cls [ "plan-setup" ], testId "ai.plan.none" ] [ HH.h3 [ cls [ "plan-setup-title" ] ] [ HH.text "No stories yet" ], say "ai.plan.noneHow" "Ask Claude in chat to write the first story. It shows here after the watcher's next check." ] ]
          else if nothing then [ empty "ai.plan.empty" (emptyWords pg) ]
          else
            section "planned" "Planned" g.planned (if null g.planned then Just (if pg.order == Nothing then "Nothing is ranked yet: there is no order issue. Pick its repo in Stories settings, then ask Claude in chat to rank the stories." else "Nothing is in the order yet. Ask Claude in chat to rank the stories.") else Nothing)
              <> (if null g.planned && pg.order == Nothing then [ settingsBtn "Stories settings" ] else [])
              <> (if null g.unranked then [] else section "unranked" "Not ranked yet" g.unranked Nothing)
              <> (if null g.closedOpen then [] else section "closedOpen" "Closed with open criteria" g.closedOpen Nothing)
              <> (if null g.done then [] else doneFold g.done)
  failedRepo pg = p.filter.repo >>= \r -> find (\x -> x.repo == r && isJust x.error) pg.repos
  emptyWords pg = case failedRepo pg of
    Just r -> r.repo <> " could not be read, so none of its stories are here."
    Nothing | p.filter.ready -> "No story is ready: each open one waits for another story, or someone is on it."
    Nothing -> "No story matches."
  chip on tid act label = HH.button [ cls [ "subtab", clsIf on "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId tid, HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false") ] [ HH.text label ]
  nextLine pg = case pg.next >>= \r -> findStory r pg.stories of
    Just s -> [ HH.p [ cls [ "plan-next" ], testId "ai.plan.next" ] [ HH.span [ cls [ "dim" ] ] [ HH.text "Next up: " ], HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just s.ref) ] [ HH.text s.title ] ] ]
    Nothing -> []
  section key title rows note =
    [ HH.section [ cls [ "plan-group" ], testId ("ai.plan.group." <> key) ]
        ( [ HH.h3 [ cls [ "group" ] ] [ HH.text (title <> " " <> show (length rows)) ] ]
            <> maybe [] (\n -> [ empty ("ai.plan.group." <> key <> ".empty") n ]) note
            <> [ HH.div [ cls [ "rows" ] ] (map row rows) ]
        )
    ]
  doneFold rows =
    [ HH.section [ cls [ "plan-group" ], testId "ai.plan.group.done" ]
        ( [ HH.button [ cls [ "group", "plan-fold" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanDone (not p.doneOpen), HP.attr (HH.AttrName "aria-expanded") (if p.doneOpen then "true" else "false"), testId "ai.plan.doneFold" ]
              [ HH.text ((if p.doneOpen then "▾ " else "▸ ") <> "Done lately " <> show (length rows)) ]
          ]
            <> (if p.doneOpen then [ HH.div [ cls [ "rows" ] ] (map row rows) ] else [])
        )
    ]

  row :: Story -> HH.HTML w Action
  row s =
    let
      st = stateWord s
    in
      HH.button
        [ cls [ "row", "plan-row", "state-" <> s.state ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just s.ref), testId ("ai.plan.row." <> s.ref), HP.attr (HH.AttrName "aria-label") (rowLabel s) ]
        ( [ HH.span [ cls [ "row-head" ] ]
              ( (case s.rank of
                  Just n | s.open -> [ HH.span [ cls [ "plan-rank", "mono" ], testId ("ai.plan.rank." <> s.ref) ] [ HH.text (show n) ] ]
                  _ -> [])
                  <> [ HH.span [ cls [ "title" ] ] [ HH.text s.title ] ]
              )
          , HH.span [ cls [ "facts", "plan-facts" ] ]
              ( [ HH.span [ cls [ "src-tag", "plan-repo" ], HP.title s.ref ] [ HH.text (shortRef s.ref) ]
                , stateChip st
                ]
                  <> progressBits s
              )
          ]
            <> maybe [] (\t -> [ HH.span [ cls [ "plan-line", "plan-blocked" ], testId ("ai.plan.blocked." <> s.ref) ] [ HH.text t ] ]) (if s.open then blockedLine s else Nothing)
            <> maybe [] (\t -> [ HH.span [ cls [ "plan-line", "dim" ], testId ("ai.plan.who." <> s.ref) ] [ HH.text t ] ]) (if s.open then whoLine s else Nothing)
            <> (if not s.trusted then [ HH.span [ cls [ "plan-line", "dim" ] ] [ HH.text "Written by someone outside the repo: title only." ] ] else [])
        )
  rowLabel s =
    joinWith ". "
      ( [ maybe "Not ranked" (\n -> "Rank " <> show n) (if s.open then s.rank else Nothing) <> ": " <> s.title, shortRef s.ref, (stateWord s).word ]
          <> (if progressText s == "" then [] else [ "criteria " <> progressText s ])
          <> maybe [] pure (if s.open then blockedLine s else Nothing)
          <> maybe [] pure (if s.open then whoLine s else Nothing)
      )
  stateChip st = HH.span [ cls [ "state-word", "tone-" <> st.tone ] ] [ HH.span [ cls [ "state-dot" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.text st.word ]
  progressBits s = case progress s of
    Just pr ->
      [ HH.span [ cls [ "plan-progress" ], testId ("ai.plan.progress." <> s.ref) ]
          [ HH.progress [ cls [ "plan-bar", clsIf (pr.done == pr.total) "full" ], HP.max (toN pr.total), HP.value (toN pr.done), HP.attr (HH.AttrName "aria-hidden") "true" ] []
          , HH.text (show pr.done <> " of " <> show pr.total)
          ]
      ]
    Nothing -> if s.trusted then [ HH.span [ cls [ "plan-progress", "dim" ] ] [ HH.text "No criteria" ] ] else []
  toN = toNumber

  -- ---- one story's page
  storyPage :: StoriesPage -> Story -> Array (HH.HTML w Action)
  storyPage pg s =
    let
      st = stateWord s
    in
      [ HH.div [ cls [ "plan-story" ], HP.id "plan-story", testId "ai.plan.story" ]
          ( [ HH.button [ cls [ "chip", "plan-back" ], HP.id "plan-back", HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanBack, testId "ai.plan.back", HP.attr (HH.AttrName "aria-label") (if isJust p.back then "Back to the story before" else "Back to the plan") ] [ HH.text (if isJust p.back then "‹ Back" else "‹ Plan") ]
            , HH.h3 [ cls [ "plan-story-title" ], testId "ai.plan.story.title" ] [ HH.text s.title ]
            , HH.div [ cls [ "facts", "plan-facts" ] ]
                ( [ HH.span [ cls [ "plan-rank-word" ] ] [ HH.text (if not s.open then (if s.reason == "completed" then "Closed" else "Closed, not planned") else maybe "Not ranked yet" (\n -> "Rank " <> show n) s.rank) ]
                  , HH.span [ cls [ "src-tag", "plan-repo" ] ] [ HH.text s.ref ]
                  , stateChip st
                  ]
                    <> progressBits s
                )
            ]
              <> (if s.trusted then body pg s else [ say "ai.plan.untrusted" "This story was written by someone who is not an owner, member or collaborator of the repo, so only its title is shown. Read it on GitHub." ])
              <> [ HH.div [ cls [ "plan-actions" ] ]
                     ( (if s.url == "" then [] else [ HH.a [ cls [ "chip", "plan-gh" ], HP.href s.url, HP.target "_blank", HP.rel "noopener noreferrer", testId "ai.plan.github" ] [ HH.text "Open on GitHub ↗" ] ])
                     )
                 , HH.p [ cls [ "dim", "plan-ask" ] ] [ HH.text "Ask in chat to change this story." ]
                 ]
          )
      ]
  body pg s =
    (if null (flagWords s) then [] else [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.format" ] [ HH.text ("Not quite in the story format: " <> joinWith "; " (flagWords s) <> ".") ] ])
      <> (if s.cut then [ HH.p [ cls [ "dim", "plan-cut" ], testId "ai.plan.cut" ] [ HH.text "Some of its text was cut to fit here; GitHub has all of it." ] ] else [])
      <> (if not s.open && s.reason == "completed" && closedOpen s then [ HH.p [ cls [ "plan-warn" ], testId "ai.plan.closedOpen" ] [ HH.text "Closed, with criteria still open: check them, or drop the ones that no longer apply." ] ] else [])
      <> part "Why" (if s.why == "" then [ HH.p [ cls [ "dim" ] ] [ HH.text "No why written." ] ] else [ HH.p [ cls [ "plan-text" ] ] [ HH.text s.why ] ])
      <> part "Acceptance criteria" (if null s.criteria then [ HH.p [ cls [ "dim" ] ] [ HH.text "No criteria written." ] ] else [ HH.ul [ cls [ "plan-ac" ], testId "ai.plan.criteria" ] (map criterion s.criteria) ])
      <> part "Blocked by" (links pg "blockedBy" "Nothing blocks it." s.blockedBy)
      <> part "Blocks" (links pg "blocks" "It blocks nothing." s.blocks)
      <> part "Who is on it" (if null s.on then [ HH.p [ cls [ "dim" ] ] [ HH.text "Nobody yet." ] ] else [ HH.ul [ cls [ "plan-links" ], testId "ai.plan.on" ] (map onRow s.on) ])
      <> (if null s.prs then [] else part "Pull requests" [ HH.ul [ cls [ "plan-links" ], testId "ai.plan.prs" ] (map prRow s.prs) ])
      <> (if s.notes == "" then [] else part "Notes" [ HH.p [ cls [ "plan-text" ] ] [ HH.text s.notes ] ])
      <> concatMap (\o -> part (if o.heading == "" then "More" else o.heading) [ HH.p [ cls [ "plan-text" ] ] [ HH.text o.text ] ]) s.other
  closedOpen s = not (null (filter (\c -> not c.dropped && not c.done) s.criteria))
  part title kids = [ HH.h4 [ cls [ "plan-part" ] ] [ HH.text title ] ] <> kids
  criterion c =
    HH.li [ cls [ "plan-criterion", clsIf c.done "done", clsIf c.dropped "dropped" ] ]
      ( [ HH.span [ cls [ "plan-box" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (if c.done then "☑" else "☐") ]
        , HH.span [ cls [ "plan-ac-text" ] ]
            ( (case c.id of
                Just id -> [ HH.span [ cls [ "mono", "plan-ac-id" ] ] [ HH.text id ], HH.text " " ]
                Nothing -> [])
                <> [ HH.text c.text ]
                <> [ HH.span [ cls [ "sr-only" ] ] [ HH.text (if c.dropped then " (dropped)" else if c.done then " (met)" else " (open)") ] ]
            )
        ]
          <> (if c.dropped then [ HH.span [ cls [ "dim" ] ] [ HH.text " dropped" ] ] else [])
      )
  links :: StoriesPage -> String -> String -> Array StoryLink -> Array (HH.HTML w Action)
  links pg key none ls =
    if null ls then [ HH.p [ cls [ "dim" ] ] [ HH.text none ] ]
    else [ HH.ul [ cls [ "plan-links" ], testId ("ai.plan." <> key) ] (map (linkRow pg) ls) ]
  linkRow pg l =
    let
      words = fromMaybe l.ref l.title
      state = if l.open then "open" else "closed"
    in
      HH.li_
        [ case findStory l.ref pg.stories of
            Just t ->
              HH.button [ cls [ "plan-link" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just t.ref), testId ("ai.plan.jump." <> l.ref) ]
                [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text t.title ], HH.span [ cls [ "dim" ] ] [ HH.text (" · " <> shortRef l.ref <> " · " <> (stateWord t).word) ] ]
            Nothing ->
              HH.a [ cls [ "plan-link" ], HP.href ("https://github.com/" <> repoOf l.ref <> "/issues/" <> numberOf l.ref), HP.target "_blank", HP.rel "noopener noreferrer", testId ("ai.plan.out." <> l.ref) ]
                [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text words ], HH.span [ cls [ "dim" ] ] [ HH.text (" · " <> (if isJust l.title then shortRef l.ref <> " · " else "") <> state <> " · not a story on this list ↗") ] ]
        ]
  onRow :: OnIt -> HH.HTML w Action
  onRow o =
    HH.li_
      [ HH.a [ cls [ "plan-link" ], HP.href (onLink o), testId ("ai.plan.onRow." <> o.kind <> "." <> o.id) ]
          [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text ((if o.kind == "agent" then "Agent: " else "To-do #" <> o.id <> ": ") <> o.label) ]
          , HH.span [ cls [ "dim" ] ] [ HH.text (if o.state == "" then "" else " · " <> o.state) ]
          ]
      ]
  prRow pr =
    HH.li_
      [ HH.a [ cls [ "plan-link" ], HP.href pr.url, HP.target "_blank", HP.rel "noopener noreferrer" ]
          [ HH.span [ cls [ "plan-link-title" ] ] [ HH.text ("Pull request #" <> show pr.number) ]
          , HH.span [ cls [ "dim" ] ] [ HH.text (" · " <> pr.state <> (if pr.part then " · part of it" else "") <> (if pr.branch == "" then "" else " · " <> pr.branch) <> " ↗") ]
          ]
      ]
  -- a repo chip says the repo's name (its owner is on each story's page)
  repoName r = shortRef r

-- | A repo the watcher could not read, in words with what to do (its stories, if any, stay).
repoProblem :: String -> String -> String
repoProblem repo e
  | contains (Pattern "Could not resolve to a Repository") e = repo <> " was not found on GitHub. Check its name in Stories settings, or remove it there."
  | contains (Pattern "not signed in") e || contains (Pattern "auth login") e = repo <> " was not read: GitHub is not signed in on the Mac. In a terminal there, run: gh auth login"
  | otherwise = repo <> " was not read (" <> e <> "). Its stories are the ones read before; the watcher tries again at its next check."

-- | The tag on a Work or To do row that works on a story (AC5): a tap opens the story on the Plan lane.
storyChip :: forall w. String -> Maybe StoryTag -> Array (HH.HTML w Action)
storyChip tid = case _ of
  Just t ->
    [ HH.button
        [ cls [ "chip", "story-tag" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PlanOpen (Just t.ref), testId tid
        , HP.title ("Story " <> t.ref <> ": " <> t.title <> ". Open it on the Plan")
        , HP.attr (HH.AttrName "aria-label") ("Story: " <> t.title <> ". Open it on the Plan")
        ]
        [ HH.span [ cls [ "story-tag-kind" ] ] [ HH.text "Story" ], HH.text (" " <> shortRef t.ref) ]
    ]
  Nothing -> []
