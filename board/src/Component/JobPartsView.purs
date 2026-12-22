-- | Story #460: a job's parts as one checklist, drawn on its Working card (AgentsPanel) and in its to-do's detail
-- | (TodosPanel). The words are views/parts.mjs's (Bridge.Types.Todo jobPartsOf); a state is never colour alone: each
-- | part has its mark and its word. A part's worker is a link to its agent row; its PR a link to the PR.
module Component.JobPartsView (jobPartsList, jobPartsLine) where

import Prelude

import Bridge.Types.Todo (JobPart, Todo)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (null)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | The summary line alone ("Parts: 2 of 5 done · 1 running · 1 parked"), for a folded card or a row's head.
jobPartsLine :: forall w. String -> Todo -> HH.HTML w Action
jobPartsLine tid t =
  if t.jobParts.summary == "" then HH.text ""
  else HH.div [ cls [ "job-parts-sum" ], testId (tid <> ".parts.sum") ] [ HH.text ("Parts: " <> t.jobParts.summary) ]

-- | The summary and every part, numbered, under it. Nothing drawn for a row with no parts.
jobPartsList :: forall w. String -> Todo -> HH.HTML w Action
jobPartsList tid t =
  if null t.jobParts.parts then HH.text ""
  else
    HH.div [ cls [ "job-parts" ], testId (tid <> ".parts"), HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("Parts of to-do #" <> show t.id) ]
      [ jobPartsLine tid t
      , HH.ol [ cls [ "job-parts-list" ] ] (map row t.jobParts.parts)
      ]
  where
  row p =
    HH.li [ cls [ "job-part", "jp-" <> p.state ], testId (tid <> ".part." <> show p.n) ]
      [ HH.span [ cls [ "jp-mark", "jp-tone-" <> p.tone ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text p.mark ]
      , HH.span [ cls [ "jp-body" ] ]
          [ HH.span [ cls [ "jp-title" ] ] [ HH.text (show p.n <> ". " <> p.title) ]
          , HH.span [ cls [ "jp-meta" ] ] ([ HH.span [ cls [ "jp-word", "jp-tone-" <> p.tone ], testId (tid <> ".part." <> show p.n <> ".state") ] [ HH.text p.word ] ] <> worker p <> pr p) -- each item its own box, spaced by CSS: a wrap never leaves a dangling dot
          ]
      ]
  worker :: JobPart -> Array (HH.HTML w Action)
  worker p =
    if p.agent == "" || p.state == "done" then []
    else
      [ HH.span [ cls [ "jp-item" ] ] [ HH.text "Agent ", HH.button [ cls [ "linkish", "jp-worker" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> Jump ("agent:" <> p.agent), HP.title ("Go to " <> p.worker <> ", the agent on part " <> show p.n), testId (tid <> ".part." <> show p.n <> ".worker") ] [ HH.text p.worker ] ] ]
  pr :: JobPart -> Array (HH.HTML w Action)
  pr p
    | p.pr == "" = []
    | p.url == "" = [ HH.span [ cls [ "jp-item", "jp-pr" ], testId (tid <> ".part." <> show p.n <> ".pr") ] [ HH.text p.pr ] ]
    | otherwise =
        [ HH.a [ cls [ "jp-item", "jp-pr", "jp-pr-link" ], HP.href p.url, HP.target "_blank", HP.rel "noopener noreferrer", HP.title ("Open " <> p.pr <> " (part " <> show p.n <> ")"), testId (tid <> ".part." <> show p.n <> ".pr") ] [ HH.text (p.pr <> " ↗") ]
        ]
