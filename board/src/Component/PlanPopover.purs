-- | The plan usage popover (msg #1854): a tap on the header's plan chip opens a small panel under it with one row per
-- | window the bridge sent (this week, the 5-hour window, a per-model week such as "This week, Fable", a spend limit):
-- | a thin bar of the percent used, a tick for how much of the window's time has gone, and when it resets. Then when
-- | the reading was taken, and a link to Settings > Tokens. Pure: the clock comes in.
module Component.PlanPopover
  ( popover
  , rows
  , legend
  , PlanRow
  , updatedText
  ) where

import Prelude

import Bridge.Types.PlanUsage (PlanUsage, dollarsOf, nbLabel, usedPct, windowLenMs, windowReset)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (any, filter, sortWith)
import Data.Foldable (maximum)
import Data.Int (round)
import Data.Maybe (Maybe(..))
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Utils.Time (ago)

type PlanRow = { key :: String, name :: String, used :: Number, pct :: String, elapsed :: Maybe Number, resets :: String, extra :: String, tone :: String }

-- | The rows, in a fixed order: the week, the 5-hour window, any per-model week, the spend limit.
rows :: Number -> Number -> PlanUsage -> Array PlanRow
rows tz now p = map row (sortWith rank p.windows)
  where
  rank w = case w.key of
    "seven_day" -> 0
    "five_hour" -> 1
    "spend_limit" -> 3
    _ -> 2
  row w =
    { key: w.key
    , name: nbLabel w.label
    , used: w.used
    , pct: usedPct w
    , elapsed: elapsed w
    , resets: "resets " <> windowReset tz now w
    , extra: dollarsOf w
    , tone: if w.used >= 90.0 then "bad" else case elapsed w of
        Just e | w.used > e * 100.0 -> "warn"
        _ -> ""
    }
  -- how much of the window's time has gone (0..1); a spend limit with no known period has no tick
  elapsed w = case windowLenMs w of
    Just len -> Just (max 0.0 (min 1.0 (1.0 - (w.resetsAt - now) / len)))
    Nothing -> Nothing

-- | To-do #2198: the popover's key, only for what its bars show: the blue fill (used), the tick (some window has a time), amber (some window
-- | is used ahead of its time) and red (90% or more). Each colour with its words: the class and the text.
legend :: Array PlanRow -> Array { key :: String, text :: String }
legend rs =
  (if any (\r -> r.tone == "") rs then [ { key: "used", text: "used" } ] else [])
    <> (if any (\r -> r.elapsed /= Nothing) rs then [ { key: "tick", text: "time gone" } ] else [])
    <> (if any (\r -> r.tone == "warn") rs then [ { key: "warn", text: "used faster than time passes" } ] else [])
    <> (if any (\r -> r.tone == "bad") rs then [ { key: "bad", text: "90% or more used" } ] else [])

-- | "Updated 3m ago" from the newest reading; "" when none says when.
updatedText :: Number -> PlanUsage -> String
updatedText now p =
  let
    at = case p.at of
      Just a -> Just a
      Nothing -> maximum (filter (_ > 0.0) (map _.at p.windows))
  in
    case at of
      Just a -> "Updated " <> ago (max 0.0 (now - a))
      Nothing -> ""

popover :: forall w. Number -> Number -> Boolean -> Maybe PlanUsage -> HH.HTML w Action
popover tz now open = case _ of
  Just p | open ->
    HH.div
      [ cls [ "plan-pop" ], HP.id "plan-popover", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Plan usage", testId "board.planPopover" ]
      ( map line (rows tz now p)
          <> legendView (legend (rows tz now p))
          <> [ HH.div [ cls [ "plan-pop-foot" ] ]
                 [ HH.span [ cls [ "plan-pop-updated" ], testId "board.planPopover.updated" ] [ HH.text (updatedText now p) ]
                 , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HP.id "plan-settings-link", HE.onClick \_ -> PlanPopSettings, testId "board.planPopover.settings" ] [ HH.text "Usage settings" ]
                 ]
             ]
      )
  _ -> HH.text ""
  where
  legendView = case _ of
    [] -> []
    ls -> [ HH.div [ cls [ "plan-pop-legend" ], testId "board.planPopover.legend" ] (map (\l -> HH.span [ cls [ "lg" ] ] [ HH.span [ cls [ "lg-swatch", "lg-" <> l.key ], HP.attr (HH.AttrName "aria-hidden") "true" ] [], HH.text l.text ]) ls) ]
  line r =
    HH.div [ cls [ "plan-pop-row", "plan-pop-" <> r.key ], testId ("board.planPopover.row." <> r.key) ]
      [ HH.div [ cls [ "plan-pop-head" ] ]
          [ HH.span [ cls [ "plan-pop-name" ] ] [ HH.text r.name ]
          , HH.span [ cls [ "plan-pop-pct", if r.tone == "" then "" else "plan-pop-" <> r.tone ] ] [ HH.text (r.pct <> " used") ]
          ]
      , bar r
      , HH.div [ cls [ "plan-pop-sub" ] ] [ HH.text ((if r.extra == "" then "" else r.extra <> " · ") <> r.resets) ]
      ]
  -- an SVG, not a style attribute: the board's CSP allows no inline style
  bar r =
    SE.svg [ SA.viewBox 0.0 0.0 100.0 6.0, HP.attr (HH.AttrName "preserveAspectRatio") "none", SA.classes [ HH.ClassName "plan-pop-bar" ], HP.attr (HH.AttrName "role") "img", HP.attr (HH.AttrName "aria-label") (r.pct <> " used" <> maybeTime r.elapsed), HP.attr (HH.AttrName "focusable") "false" ]
      ( [ SE.rect [ SA.x 0.0, SA.y 0.0, SA.width 100.0, SA.height 6.0, SA.classes [ HH.ClassName "plan-pop-track" ] ]
        , SE.rect [ SA.x 0.0, SA.y 0.0, SA.width (clamp r.used), SA.height 6.0, SA.classes [ HH.ClassName "plan-pop-fill", HH.ClassName (if r.tone == "" then "plan-pop-ok" else "plan-pop-" <> r.tone) ] ]
        ]
          <> map (\e -> SE.rect [ SA.x (clamp (e * 100.0) - 0.5), SA.y 0.0, SA.width 1.0, SA.height 6.0, SA.classes [ HH.ClassName "plan-pop-tick" ] ]) (mayArr r.elapsed)
      )
  clamp n = max 0.0 (min 100.0 n)
  mayArr = case _ of
    Just e -> [ e ]
    Nothing -> []
  maybeTime = case _ of
    Just e -> ", " <> show (roundTo e) <> "% of the time gone"
    Nothing -> ""
  roundTo e = round (e * 100.0)
