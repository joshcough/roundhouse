-- | The Jira lane (docs/plans/2026-12-10-jira.md; story #177 AC4: the Plan lane's list, groups and page). A chip row
-- | (All, then each list), one line per list picked (its name, its count "2 of 57" / "50+", "not updated: <reason>"),
-- | then the issues grouped as Up next, In progress and Done (Jira's status categories; Done folded), each row drawn
-- | like a story's (Component.PlanList): the summary, the key, the status as the state word, the type and assignee. A
-- | tap opens the issue's page: Status, Assignee, Type, In lists, Open in Jira. With Jira not connected it shows made-up
-- | issues under a note that says so and how to connect it. The lane's filter box filters by key, summary, assignee and
-- | status. Every word is a text node. Story #363: in Graph mode (the lane head's switch; Jira connected) the groups give
-- | way to a what-blocks-what graph of the same tickets (Component.JiraGraph, drawn by GraphPanel); the chips, the list
-- | lines and the filter stay, and a ticket's page (from the list) still wins.
module Component.JiraPanel
  ( Props
  , render
  ) where

import Prelude

import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.GraphPanel as GraphPanel
import Component.JiraHelpers (Issue, JiraState, countText, errorWords, filterRows, issueTone, issues, jiraGroups, listChips, pickedLists, safeLink, sampleLists)
import Component.PlanList as PL
import Component.View (button, empty, testId)
import Data.Array (find, mapWithIndex, null)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (joinWith, toLower)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Time (secondsAgo)

-- | open: the issue whose page is shown (its key); doneOpen: the Done group unfolded. graph: the lane in Graph mode.
type Props = { jira :: JiraState, pick :: Maybe String, filter :: String, now :: Number, open :: Maybe String, doneOpen :: Boolean, graph :: Maybe GraphPanel.Props }

render :: forall w. Props -> HH.HTML w Action
render p =
  HH.div [ cls [ "panel-body", "jira", "plan" ], testId "ai.jira.panel" ] case p.open >>= \k -> find (\i -> i.row.key == k) all of
    Just i -> page i
    Nothing -> list
  where
  sample = p.jira.loaded && not p.jira.configured
  lists = if sample then sampleLists else p.jira.lists
  shown = pickedLists p.pick lists
  all = issues lists
  picked = issues (map (\l -> l { rows = filterRows p.filter l.rows }) shown)
  g = jiraGroups picked

  list =
    (if sample then [ sampleNote ] else [ checked ])
      <> (if sample then [] else [ HH.div [ cls [ "subtabs", "plan-chips", "jira-chips" ], testId "ai.jira.lists" ] (mapWithIndex chip (listChips lists)) ])
      <> (if sample then [] else mapWithIndex listLine shown)
      <>
        if not p.jira.loaded then [ empty "ai.jira.empty" "Loading…" ]
        else if null picked then [ empty "ai.jira.empty" "No tickets." ]
        else case p.graph of
          Just gp | not sample ->
            [ HH.p [ cls [ "dim", "plan-legend" ], testId "ai.jira.graph.legend" ] [ HH.text "Each box is a ticket shown above; a box with a dashed border is a ticket they link to that is not shown, and done tickets are faded. A solid arrow goes from the ticket that blocks to the one that waits; a dashed arrow from a ticket to its parent or epic. Tap a box to open the ticket in Jira." ]
            , GraphPanel.render gp
            ]
          _ ->
            [ PL.group "ai.jira" { key: "upNext", title: "Up next", rows: map item g.upNext, note: if null g.upNext then Just "Nothing waiting to start." else Nothing } []
            , PL.group "ai.jira" { key: "inProgress", title: "In progress", rows: map item g.inProgress, note: if null g.inProgress then Just "Nothing in progress." else Nothing } []
            ]
              <> (if null g.done then [] else [ PL.fold "ai.jira" { title: "Done", open: p.doneOpen, toggle: JiraDone, rows: map item g.done } ])
  sampleNote =
    HH.div [ cls [ "plan-note", "jira-sample" ], testId "ai.jira.sample" ]
      [ HH.span_ [ HH.text "Jira is not connected: these are made-up issues to show the tab. Connect Jira in the Issues and plans watcher." ]
      , HH.button [ cls [ "chip", "plan-settings" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> JiraSettings, testId "ai.jira.settings" ] [ HH.text "Watcher settings" ]
      ]
  checked =
    HH.p [ cls [ "plan-count", "dim" ], testId "ai.jira.checked" ]
      [ HH.text (fromMaybe "" p.jira.host <> case p.jira.checkedAt of
          Just t -> (if p.jira.host == Nothing then "" else " · ") <> "checked " <> secondsAgo (p.now - t)
          Nothing -> "")
      ]
  chip i x = button [ "subtab", clsIf (x == p.pick) "on" ] ("ai.jira.list." <> show i) (JiraPick x) (fromMaybe "All" x)
  listLine i l =
    HH.p [ cls [ "jira-listline", "dim" ], testId ("ai.jira." <> show i) ]
      ( [ HH.span [ cls [ "jira-title" ] ] [ HH.text l.name ]
        , HH.span [ cls [ "jira-count" ], testId ("ai.jira." <> show i <> ".count") ] [ HH.text (": " <> countText l) ]
        ]
          <> case l.error of
            Just e -> [ HH.span [ cls [ "jira-error" ], testId ("ai.jira." <> show i <> ".error"), HP.title ("Jira's answer: " <> e) ] [ HH.text (" · not updated: " <> errorWords e) ] ] -- to-do #960: plain words; the raw text on hover
            Nothing -> []
      )

  item :: Issue -> PL.Item
  item i =
    let
      r = i.row
    in
      { key: r.key
      , tid: "ai.jira.row." <> r.key
      , rank: Nothing
      , rankWord: Nothing
      , title: r.summary
      , tag: r.key
      , tagTitle: r.key
      , tagMono: true
      , state: { word: if r.status == "" then "No status" else r.status, tone: issueTone r.cat }
      , stateCls: "state-" <> (if r.cat == "done" then "done" else "open")
      , progress: Nothing
      , noProgress: Nothing
      , lines: [ { cls: [ "dim" ], tid: "ai.jira.who." <> r.key, text: joinWith " · " ((maybe [] pure r.kind) <> [ fromMaybe "Unassigned" r.assignee ]) } ]
      , work: []
      , open: JiraOpen (Just r.key)
      , label: joinWith ". " ([ r.key <> ": " <> r.summary, if r.status == "" then "No status" else r.status ] <> maybe [] pure r.kind <> [ fromMaybe "Unassigned" r.assignee ])
      }

  page :: Issue -> Array (HH.HTML w Action)
  page i =
    let
      r = i.row
    in
      [ HH.div [ cls [ "plan-story" ], HP.id "jira-issue", testId "ai.jira.issue" ]
          ( [ HH.button [ cls [ "chip", "plan-back" ], HP.id "jira-back", HP.type_ HP.ButtonButton, HE.onClick \_ -> JiraOpen Nothing, testId "ai.jira.back", HP.attr (HH.AttrName "aria-label") "Back to Jira" ] [ HH.text "‹ Jira" ]
            , HH.h3 [ cls [ "plan-story-title" ], testId "ai.jira.issue.title" ] [ HH.text r.summary ]
            , HH.div [ cls [ "facts", "plan-facts" ] ]
                [ HH.span [ cls [ "src-tag", "plan-repo", "mono" ] ] [ HH.text r.key ]
                , PL.stateChip { word: if r.status == "" then "No status" else r.status, tone: issueTone r.cat }
                ]
            ]
              <> (if sample then [ HH.p [ cls [ "plan-warn" ], testId "ai.jira.issue.sample" ] [ HH.text "Sample issue: made up to show the page. Connect Jira to see yours." ] ] else [])
              <> part "Status" (r.status <> (if toLower r.status == toLower (catWords r.cat) then "" else " (" <> catWords r.cat <> ")"))
              <> part "Assignee" (fromMaybe "Unassigned" r.assignee)
              <> part "Type" (fromMaybe "Not given" r.kind)
              <> part "In lists" (joinWith ", " i.lists)
              <> [ HH.div [ cls [ "plan-actions" ] ]
                     ( case safeLink r.url of
                         Just u -> [ HH.a [ cls [ "chip", "plan-gh" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", testId "ai.jira.open" ] [ HH.text "Open in Jira ↗" ] ]
                         Nothing -> []
                     )
                 ]
          )
      ]
  part title t = [ HH.h4 [ cls [ "plan-part" ] ] [ HH.text title ], HH.p [ cls [ "plan-text" ] ] [ HH.text t ] ]
  catWords = case _ of
    "new" -> "not started"
    "indeterminate" -> "in progress"
    "done" -> "done"
    _ -> "group unknown"
