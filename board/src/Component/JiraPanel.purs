-- | The Jira lane (docs/plans/2026-12-10-jira.md): a chip row (All, then each list), then each list picked: its name,
-- | its count ("2 of 57", "50+"), "not updated: <reason>" when its last fetch failed, and its rows (key as a link,
-- | summary, status pill tinted by Jira's category, assignee or "Unassigned", type). A "group": "status" list is drawn
-- | in status groups (To Do, In Progress, Done order). The lane's filter box filters rows by key, summary, assignee and
-- | status. Every word is a text node.
module Component.JiraPanel
  ( Props
  , render
  ) where

import Prelude

import Bridge.Types.Jira (JiraRow)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.JiraHelpers (JiraState, countText, filterRows, listChips, pickedLists, safeLink, statusGroups)
import Component.View (button, empty, testId)
import Data.Array (concatMap, length, mapWithIndex, null)
import Data.Maybe (Maybe(..), fromMaybe)
import Halogen.HTML as HH
import Halogen.HTML.Properties as HP
import Utils.Time (secondsAgo)

type Props = { jira :: JiraState, pick :: Maybe String, filter :: String, now :: Number }

render :: forall w. Props -> HH.HTML w Action
render p =
  HH.div [ cls [ "panel-body", "jira" ], testId "ai.jira.panel" ]
    ( [ HH.div [ cls [ "checked", "dim" ], testId "ai.jira.checked" ]
          [ HH.text (fromMaybe "" p.jira.host <> case p.jira.checkedAt of
              Just t -> (if p.jira.host == Nothing then "" else " · ") <> "checked " <> secondsAgo (p.now - t)
              Nothing -> "")
          ]
      , HH.div [ cls [ "subtabs", "jira-chips" ], testId "ai.jira.lists" ] (mapWithIndex chip (listChips p.jira.lists))
      ]
        <> (if null shown then [ empty "ai.jira.empty" (if p.jira.loaded then "No tickets." else "Loading…") ] else mapWithIndex list shown)
    )
  where
  shown = pickedLists p.pick p.jira.lists
  chip i x = button [ "subtab", clsIf (x == p.pick) "on" ] ("ai.jira.list." <> show i) (JiraPick x) (fromMaybe "All" x)
  list i l =
    let
      rows = filterRows p.filter l.rows
      tid = "ai.jira." <> show i
    in
      HH.section [ cls [ "jira-list" ], testId tid ]
        ( [ HH.h3 [ cls [ "jira-name" ] ]
              [ HH.span [ cls [ "jira-title" ] ] [ HH.text l.name ]
              , HH.span [ cls [ "dim", "jira-count" ], testId (tid <> ".count") ] [ HH.text (countText l) ]
              ]
          ]
            <> errorLine tid l
            <> [ HH.div [ cls [ "rows" ] ]
                   ( if null rows then [ empty (tid <> ".empty") "No tickets." ]
                     else if l.group then concatMap (\g -> [ HH.h4 [ cls [ "group", "jira-group", "cat-" <> catCls g.cat ], testId (tid <> ".group") ] [ HH.text (g.status <> " " <> show (length g.rows)) ] ] <> map (row tid) g.rows) (statusGroups rows)
                     else map (row tid) rows
                   )
               ]
        )
  errorLine tid l = case l.error of
    Just e -> [ HH.div [ cls [ "jira-error" ], testId (tid <> ".error") ] [ HH.text ("not updated: " <> e) ] ]
    Nothing -> []
  row :: String -> JiraRow -> HH.HTML w Action
  row tid r =
    HH.div [ cls [ "row", "jira-row" ], testId (tid <> ".row." <> r.key) ]
      [ HH.div [ cls [ "row-head" ] ]
          [ case safeLink r.url of
              Just u -> HH.a [ cls [ "mono", "jira-key" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer" ] [ HH.text r.key ]
              Nothing -> HH.span [ cls [ "mono", "jira-key" ] ] [ HH.text r.key ]
          , HH.span [ cls [ "title" ] ] [ HH.text r.summary ]
          ]
      , HH.div [ cls [ "facts" ] ]
          ( [ HH.span [ cls [ "jira-status", "cat-" <> catCls r.cat ] ] [ HH.text r.status ]
            , HH.span [ cls (if r.assignee == Nothing then [ "dim", "jira-unassigned" ] else [ "jira-assignee" ]) ] [ HH.text (fromMaybe "Unassigned" r.assignee) ]
            ]
              <> case r.kind of
                Just k -> [ HH.span [ cls [ "jira-type" ] ] [ HH.text k ] ]
                Nothing -> []
          )
      ]
  catCls c = if c == "" then "none" else c

