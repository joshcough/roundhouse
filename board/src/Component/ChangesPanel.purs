-- | The MRs panel: the tree's flat list (views/changes.mjs changesTree, made by the board) top to bottom, indented by depth: title (a link only for http(s)), ref,
-- | state, pipeline, comments, approvals, the `look` reasons as orange chips, "targets …" for an orphan, "Ready to
-- | retarget to …", the agent on it; on top the source line ("GitHub · 4 repos · checked 2 min ago", or "Not set up" and how,
-- | #2021); his own rows first, then "To review" and "Watching" (#1997, each row
-- | with a small role tag and its author), then the "Merged and closed" group; a grey "kept" tag on a row the filters
-- | would hide but a pin keeps, and "3 not shown: 2 ignored, 1 old" last while the filters keep some out (#1998).
-- | Story #246: the merged and closed ones only while Show merged is on (off by default, remembered); off, one line
-- | "3 merged or closed hidden · Show merged" stands where they would be (endedLine, in the graph too).
module Component.ChangesPanel
  ( Props
  , render
  , rowIds
  , endedLine
  ) where

import Prelude

import Bridge.Types.Change (Change, Hidden)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ChangesAutofix as ChangesAutofix
import Component.ChangesHelpers (FixError, approvalsText, endedHidden, endedHiddenText, fixErrorFor, groupHeader, groups, hiddenText, indentClass, keptText, lookText, safeUrl, sourceLine, split, visible)
import Component.RowActions (changeBar)
import Component.DiffHelpers (changeDiffTarget, changeDiffable, chipAria, chipLabel)
import Component.RowActions as RowActions
import Component.View (domId, empty, testId)
import Data.Array (concatMap, elem, filter, length, null)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), contains, toLower, trim)
import Foreign.Object (Object)
import Foreign.Object as O
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

type Props = { autofix :: ChangesAutofix.Props, empty :: String, changes :: Array Change, checkedAt :: Maybe Number, now :: Number, filter :: String, showEnded :: Boolean, cursor :: Maybe String, flash :: Maybe String, loaded :: Boolean, reviewName :: Maybe String, hidden :: Hidden, fixing :: Maybe String, fixSent :: Array { id :: String, msg :: String }, fixSending :: Array String, fixError :: Maybe FixError, reviewsBy :: Object Int, handledBy :: Object Int, diffDrafts :: Object Int }

shown :: Props -> Array Change
shown p = visible p.filter p.showEnded p.changes

-- | Story #246: the Show merged toggle, as a line where the merged and closed rows go: "3 merged or closed hidden · Show
-- | merged" while they are hidden, "Showing 3 merged or closed · Hide merged" while shown; nothing with none to hide.
endedLine :: forall r w. { changes :: Array Change, filter :: String, showEnded :: Boolean | r } -> HH.HTML w Action
endedLine p =
  let
    n = endedHidden p.filter false p.changes
  in
    if n == 0 then HH.text ""
    else
      HH.div [ cls [ "hidden-line", "dim" ], testId "ai.changes.endedLine" ]
        [ HH.text (if p.showEnded then "Showing " <> show n <> " merged or closed " else fromMaybe "" (endedHiddenText n) <> " ")
        -- review: at Huge the dot stays with the button when the line wraps (no dangling "hidden ·")
        , HH.span [ cls [ "ended-toggle" ] ]
            [ HH.text "· "
            , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ShowEnded (not p.showEnded), testId "ai.changes.showEnded" ] [ HH.text (if p.showEnded then "Hide merged" else "Show merged") ]
            ]
        ]

rowIds :: Props -> Array String
rowIds p = map (\c -> "change:" <> c.id) (shown p)

render :: forall w. Props -> HH.HTML w Action
render p =
  HH.div [ cls [ "panel-body" ], testId "ai.changes.panel" ]
    [ if not p.loaded then HH.text ""
      else
        let
          src = sourceLine p.checkedAt p.now p.changes
        in
          HH.div [ cls [ "checked", "source", if src.stale || not src.setUp then "warn" else "dim" ], testId (if src.setUp then "ai.changes.checked" else "ai.changes.notSetUp") ] [ HH.text src.text ]
    , if p.loaded then ChangesAutofix.filtersLine p.autofix p.changes else HH.text "" -- story #327: under the source line (the graph view draws it too)
    , HH.div [ cls [ "rows" ] ]
        ( if null s.live && null s.ended then [ empty "ai.changes.empty" (if not p.loaded then "Loading…" else fromMaybe p.empty (hiddenText p.hidden)) ] <> (if p.loaded then [ endedLine p ] else [])
          else concatMap group (groups s.live) <> [ endedLine p ] <> (if null s.ended then [] else [ HH.h3 [ cls [ "group" ], testId "ai.changes.ended" ] [ HH.text "Merged and closed" ] ] <> map row s.ended) <> hiddenLine
        )
    ]
  where
  s = split (shown p)
  hiddenLine = case hiddenText p.hidden of
    Just t -> [ HH.div [ cls [ "dim", "hidden-count" ], testId "ai.changes.hidden" ] [ HH.text t ] ]
    Nothing -> []
  group g =
    ( case groupHeader p.reviewName g.role of
        Just h -> [ HH.h3 [ cls [ "group" ], testId ("ai.changes.group." <> g.role) ] [ HH.text (h <> " " <> show (length (filter (\c -> c.depth == 0) g.rows))) ] ]
        Nothing -> []
    ) <> map row g.rows
  row c =
    let
      id = "change:" <> c.id
    in
      HH.div [ cls [ "row", "change", indentClass c.depth, "state-" <> c.state, clsIf (p.cursor == Just id) "cur", clsIf (p.flash == Just id) "flash" ], HP.id (domId id), testId ("ai.changes.row." <> c.id) ]
        [ HH.div [ cls [ "row-head" ] ]
            [ case safeUrl c.url of
                Just u -> HH.a [ cls [ "title" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", testId ("ai.changes.open." <> c.id) ] [ HH.text c.title ]
                Nothing -> HH.span [ cls [ "title" ] ] [ HH.text c.title ]
            , HH.span [ cls [ "mono", "dim" ] ] [ HH.text c.ref ]
            , if c.role == "review" || c.role == "watch" then HH.span [ cls [ "chip", "role" ], testId ("ai.changes.role." <> c.id) ] [ HH.text c.role ] else HH.text ""
            , case keptText p.changes c of
                Just k -> HH.span [ cls [ "chip", "kept", "dim" ], testId ("ai.changes.kept." <> c.id) ] [ HH.text k ]
                Nothing -> HH.text ""
            , RowActions.render "changes" c.id (let b = changeBar (fixState c) c in b { extras = filter (\e -> e.key /= "fix") b.extras })
            ]
        , HH.div [ cls [ "facts" ] ]
            ( [ HH.span [ cls [ "state", "state-" <> c.state ] ] [ HH.text c.state ] ]
                <> fact (if c.pipeline == Just "failed" then "pipeline fact-pipeline-failed" else "pipeline") ((\x -> "checks " <> x) <$> c.pipeline) -- to-do #1037: "checks", not the CI word "pipeline"
                -- story #178: a change with comments to answer says so below; the open/total line would be a second count
                <> (if hasReviews c || hasHandled c then [] else fact "comments" ((\x -> show x.open <> " of " <> show x.total <> " comments open") <$> c.comments))
                <> fact "approvals" (approvalsText <$> c.approvals)
                <> (if c.conflicts then fact "conflicts" (Just "conflicts") else [])
            )
        , ChangesAutofix.chip c -- story #327: its own line under the facts; a tap opens its to-do
        , case O.lookup c.id p.reviewsBy of
            -- story #178: new comments by others on this change, each a Reviews to-do; a tap opens them in To do
            Just k | k > 0 ->
              HH.div [ cls [ "chips" ] ]
                [ HH.button [ cls [ "chip", "reviews-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReviewsOpen c.id, testId ("ai.changes.reviews." <> c.id), HP.title "Open only this change's comments in To do (Reviews)" ]
                    [ HH.text (show k <> (if k == 1 then " comment" else " comments") <> " to answer") ]
                ]
            -- to-do #1037: every comment ticked off: the card still has a way to them (To do, Done)
            _ -> case O.lookup c.id p.handledBy of
              Just k | k > 0 ->
                HH.div [ cls [ "chips" ] ]
                  [ HH.button [ cls [ "chip", "reviews-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ReviewsHandled c.id, testId ("ai.changes.handled." <> c.id), HP.title "Open this change's handled comments in To do (Done)" ]
                      [ HH.text (show k <> (if k == 1 then " comment" else " comments") <> " handled · see them") ]
                  ]
              _ -> HH.text ""
        , let
            looks = filter (\l -> l /= "pipeline" && l /= "conflicts") (if hasReviews c || isJust c.comments then filter (_ /= "comments") c.look else c.look) -- to-do #989: the comments line or the "N comments to answer" chip already says it; #1037: the facts line already says failed checks and conflicts, so no second orange chip
          in
            if null looks then HH.text "" else HH.div [ cls [ "chips" ], testId "ai.changes.look" ] (map (\l -> HH.span [ cls [ "chip", "problem" ] ] [ HH.text (lookText l) ]) looks)
        , case c.orphan of
            Just o -> HH.div [ cls [ "dim" ] ] [ HH.text ("targets " <> o) ]
            Nothing -> HH.text ""
        , case c.retarget of
            Just to -> HH.div [ cls [ "retarget" ], testId ("ai.changes.retarget." <> c.id) ] [ HH.text ("Ready to retarget" <> maybe' to) ]
            Nothing -> HH.text ""
        , case c.author of
            Just a | c.role /= "mine" && trim a /= "" -> HH.div [ cls [ "dim" ] ] [ HH.text ("by " <> a) ]
            _ -> HH.text ""
        , case c.agentLabel of
            Just a | trim a /= "" -> HH.div [ cls [ "dim" ], testId ("ai.changes.agent." <> c.id) ] [ HH.text ("agent: " <> a) ]
            _ -> HH.text ""
        , if changeDiffable c then (let n = fromMaybe 0 (O.lookup c.id p.diffDrafts) in HH.div [ cls [ "chips", "diff-chips" ] ] [ HH.button [ cls [ "chip", "diff-chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> DiffOpen (changeDiffTarget c), testId ("ai.changes.diff." <> c.id), HP.title "The files this change touches, against its target branch; comment on a line", HP.attr (HH.AttrName "aria-label") (chipAria n) ] [ HH.text (chipLabel n) ] ]) else HH.text "" -- story #322
        , fixLine c
        ]
  -- #2006: "Fix it" (in the row's bar) sends one chat message after a question in the row (Cancel first); nothing
  -- starts by itself. The bar holds the button while there is something to fix, it is not sent and its question is shut.
  fixState c = case c.fix of
    Just m | not (elem { id: c.id, msg: m } p.fixSent) && p.fixing /= Just c.id -> Just { sending: elem c.id p.fixSending }
    _ -> Nothing
  fixLine c = case c.fix of
    Nothing -> HH.text ""
    Just m
      | elem { id: c.id, msg: m } p.fixSent -> HH.div [ cls [ "dim" ], testId ("ai.changes.fix.sent." <> c.id) ] [ HH.text "Sent to Claude" ]
      | p.fixing == Just c.id ->
          HH.div [ cls [ "fix-ask" ], testId "ai.changes.fix.ask" ]
            [ HH.div [] [ HH.text "Send Claude this?" ]
            , HH.div [ cls [ "mono", "dim" ] ] [ HH.text m ]
            , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FixCancel, testId "ai.changes.fix.cancel" ] [ HH.text "Cancel" ]
            , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FixSend c.id, testId "ai.changes.fix.confirm" ] [ HH.text "Send" ]
            ]
      | otherwise ->
          -- "Fix it" keeps the place it had before the row bar: its own line under the row (the hover bar has Reply only)
          HH.div [ cls [ "fix" ] ]
            ( [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled (elem c.id p.fixSending), HE.onClick \_ -> FixAsk c.id, testId ("ai.changes.fix." <> c.id) ] [ HH.text (if elem c.id p.fixSending then "Sending..." else "Fix it") ] ]
                <> case fixErrorFor p.fixError c.id of
                  Just e -> [ HH.span [ cls [ "dim" ], testId ("ai.changes.fix.error." <> c.id) ] [ HH.text (" not sent: " <> e) ] ]
                  Nothing -> []
            )
  hasReviews c = maybe false (_ > 0) (O.lookup c.id p.reviewsBy)
  hasHandled c = maybe false (_ > 0) (O.lookup c.id p.handledBy) -- to-do #1037: "1 of 1 comments open" above "1 comment handled" contradicted itself
  fact k = case _ of
    Just t -> [ HH.span [ cls [ "fact", "fact-" <> k ] ] [ HH.text t ] ]
    Nothing -> []
  maybe' = case _ of
    Just t -> " to " <> t
    Nothing -> ""
