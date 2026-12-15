-- | Settings > Add-ons (docs/add-ons.md, to-do #733): the bridge's add-ons, one block each: its switch, what it is,
-- | its state and size on disk, each downloaded part, Install (the button says the download size first) with a
-- | progress bar and Cancel while it runs, Check, Update and Remove downloads (asked once), a failed job's reason and
-- | its log, and the add-on's own settings. Everything comes from GET /v1/addons and goes back as POST
-- | /v1/addons/<id> {one setting} or POST /v1/addons/<id>/<action> (the Mac's keyed board only: on the app's board the
-- | section is read-only, `editable` false, with live progress).
module Component.AddonsSettings
  ( addonsBody
  ) where

import Prelude

import Bridge.Types.Addon (Addon, AddonSetting, AddonValue(..), AddonsPage, valueJson)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.AddonsHelpers (assetLine, badge, buttons, detailLine, installNote, installed, jobLine, jobPct, lastLine, sizeLine, valueText)
import Component.View (testId)
import Data.Argonaut.Core (Json, fromBoolean, fromObject)
import Data.Array (elem, filter, find, null)
import Data.Maybe (Maybe(..), maybe)
import Data.String (joinWith)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

patch :: String -> Json -> Json
patch k v = fromObject (O.fromFoldable [ Tuple k v ])

-- | The section's body: the page (Nothing: not read yet, or an older bridge), a refused change's words, the add-on
-- | whose log is open, and the add-on whose "Remove downloads" waits for its yes.
addonsBody :: forall w. Maybe AddonsPage -> Maybe String -> Maybe String -> Maybe String -> Array (HH.HTML w Action)
addonsBody page err logOpen removing = case page of
  Nothing -> [ HH.p [ cls [ "dim" ], testId "board.addonsNone" ] [ HH.text "Reading the add-ons…" ] ] <> errLine
  Just p ->
    [ HH.p [ cls [ "settings-intro" ] ] [ HH.text "Add-ons are extra features that run on your Mac. Some need a download first." ] ]
      <> errLine
      <> (if null p.addons then [ HH.p [ cls [ "dim" ], testId "board.addonsEmpty" ] [ HH.text "This bridge has no add-ons." ] ] else map (block p) p.addons)
      <> (if p.editable then [] else [ HH.p [ cls [ "settings-intro" ], testId "board.addonsReadOnly" ] [ HH.text "To install or change an add-on, open Settings on the Mac's own board." ] ])
  where
  errLine = maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], HP.attr (HH.AttrName "role") "alert", testId "board.addonsError" ] [ HH.text e ] ]) err

  -- One add-on, one card (to-do #838): its name and its one state (a word and a colour), what it is, one fact, then
  -- the one thing to do next: Download and install while it is not installed (no switch yet), its switch once it is.
  -- Its settings show only while it is installed and on; the parts, the version, Check and Remove are under Details.
  block :: AddonsPage -> Addon -> HH.HTML w Action
  block p a =
    let
      bd = badge a
      fresh = a.state == "not-installed" || a.state == "installing"
      usable = a.state == "ready" || a.state == "update"
    in
      HH.div [ cls [ "settings-card", "addon-block" ], testId ("board.addon." <> a.id) ]
        ( [ HH.div [ cls [ "addon-head" ] ]
              [ HH.h4 [ cls [ "settings-card-title", "addon-name" ] ] [ HH.text a.name ]
              , HH.span [ cls [ "state-word", "tone-" <> bd.tone ], testId ("board.addon." <> a.id <> ".state"), HP.attr (HH.AttrName "role") "status" ] [ HH.span [ cls [ "state-dot" ] ] [], HH.text bd.word ]
              ]
          ]
            <> (if a.about == "" then [] else [ HH.p [ cls [ "settings-about" ] ] [ HH.text a.about ] ])
            <> (if sizeLine a == "" then [] else [ HH.p [ cls [ "settings-fact" ], testId ("board.addon." <> a.id <> ".size") ] [ HH.text (sizeLine a) ] ])
            <> maybe [] (\e -> [ HH.p [ cls [ "settings-error" ], testId ("board.addon." <> a.id <> ".error") ] [ HH.text e ] ]) a.error
            <> maybe []
              ( \j ->
                  [ HH.div [ cls [ "addon-job" ], testId ("board.addon." <> a.id <> ".job") ]
                      -- a <progress>, not a div with a width: the board's CSP takes no inline style
                      [ HH.progress [ cls [ "addon-bar" ], HP.attr (HH.AttrName "max") "100", HP.attr (HH.AttrName "value") (show (jobPct j)), HP.attr (HH.AttrName "aria-label") (jobLine j) ] []
                      , HH.div [ cls [ "dim" ], HP.attr (HH.AttrName "role") "status" ] [ HH.text (jobLine j) ]
                      ]
                  ]
              )
              a.job
            <> lastBits a
            <> actions a mainActs
            <> (if elem "install" a.actions && installNote a /= "" then [ HH.p [ cls [ "dim", "settings-note" ], testId ("board.addon." <> a.id <> ".installNote") ] [ HH.text (installNote a) ] ] else [])
            <>
              ( if fresh then []
                else
                  [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                      [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked a.on, HP.disabled (not p.editable), HE.onChecked (\b -> AddonSet a.id (patch "on" (fromBoolean b))), testId ("board.addon." <> a.id <> ".on") ]
                      , HH.span [ cls [ "bridge-label" ] ] [ HH.text "On" ]
                      ]
                  ]
                    <> (if a.state == "off" && installed a then [ HH.div [ cls [ "dim", "bridge-note" ] ] [ HH.text "Off: its downloads stay on your Mac, and nothing uses it." ] ] else [])
              )
            <> (if usable then map (setting p a) a.settings else [])
            <>
              [ HH.details [ cls [ "settings-more" ], testId ("board.addon." <> a.id <> ".details") ]
                  ( [ HH.summary_ [ HH.text "Details" ]
                    , HH.p [ cls [ "settings-more-line" ], testId ("board.addon." <> a.id <> ".about") ] [ HH.text (detailLine a) ]
                    ]
                      <>
                        ( if null a.assets || a.state == "error" then []
                          else
                            [ HH.p [ cls [ "settings-more-line", "addon-parts-title" ] ] [ HH.text "What gets downloaded" ] ]
                              <> (case a.download of
                                Just d | d.words /= "" && not (installed a) -> [ HH.p [ cls [ "settings-more-line" ], testId ("board.addon." <> a.id <> ".fetches") ] [ HH.text ("Fetches " <> d.words <> ".") ] ]
                                _ -> [])
                              <> [ HH.div [ cls [ "addon-assets" ] ] (map (\x -> HH.div [ cls [ "addon-asset" ], testId ("board.addon." <> a.id <> ".asset." <> x.id) ] [ HH.span_ [ HH.text x.label ], HH.span [ cls [ "addon-asset-state" ] ] [ HH.text (assetLine (installed a) x) ] ]) a.assets)
                            ]
                        )
                      <> actions a moreActs
                  )
              ]
        )

  -- outside Details: what gets it going (Download and install, Update, Cancel); inside: Check it works and Remove
  mainActs = [ "install", "update", "cancel" ]
  moreActs = [ "check", "uninstall" ]

  -- a job that did not end well: its reason in the error colour, and its log behind "Show log"
  lastBits :: Addon -> Array (HH.HTML w Action)
  lastBits a = case a.job, a.last of
    Nothing, Just l | Just line <- lastLine l ->
      [ HH.p [ cls [ if l.status == "error" then "settings-error" else "dim" ], testId ("board.addon." <> a.id <> ".last") ] [ HH.text line ] ]
        <>
          ( if null l.log then []
            else
              [ HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AddonLog a.id, HP.attr (HH.AttrName "aria-expanded") (if logOpen == Just a.id then "true" else "false"), testId ("board.addon." <> a.id <> ".showLog") ] [ HH.text (if logOpen == Just a.id then "Hide log" else "Show log") ] ]
                <> (if logOpen == Just a.id then [ HH.pre [ cls [ "addon-log" ], testId ("board.addon." <> a.id <> ".log") ] [ HH.text (joinWith "\n" l.log) ] ] else [])
          )
    _, _ -> []

  actions :: Addon -> Array String -> Array (HH.HTML w Action)
  actions a which =
    let
      bs = filter (\b -> elem b.action which) (buttons a)
    in
      if null bs then []
      else if removing == Just a.id && elem "uninstall" which then
        [ HH.div [ cls [ "settings-actions" ], testId ("board.addon." <> a.id <> ".removeAsk") ]
            [ HH.span_ [ HH.text ("Remove " <> a.name <> "'s downloads from your Mac? Its own data stays.") ]
            , HH.button [ cls [ "chip", "danger" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AddonDo a.id "uninstall", testId ("board.addon." <> a.id <> ".removeYes") ] [ HH.text "Remove downloads" ]
            , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AddonRemoveAsk Nothing, testId ("board.addon." <> a.id <> ".removeNo") ] [ HH.text "Keep" ]
            ]
        ]
      else
        [ HH.div [ cls [ "settings-actions" ] ]
            ( map
                ( \b -> HH.button
                    [ cls [ if b.primary then "send" else "chip" ]
                    , HP.type_ HP.ButtonButton
                    , HE.onClick \_ -> if b.action == "uninstall" then AddonRemoveAsk (Just a.id) else AddonDo a.id b.action
                    , testId ("board.addon." <> a.id <> "." <> b.action)
                    ]
                    [ HH.text b.label ]
                )
                bs
            )
        ]

  setting :: AddonsPage -> Addon -> AddonSetting -> HH.HTML w Action
  setting p a s =
    let
      off = not p.editable || s.locked
      tid = "board.addon." <> a.id <> ".set." <> s.key
    in
      HH.div [ cls [ "bridge-setting" ] ]
        [ case s.value of
            VBool on ->
              HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
                [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked on, HP.disabled off, HE.onChecked (\b -> AddonSet a.id (patch s.key (fromBoolean b))), testId tid ]
                , HH.span [ cls [ "bridge-label" ] ] [ HH.text s.label ]
                ]
            v ->
              HH.label [ cls [ "settings-pick" ] ]
                [ HH.span [ cls [ "settings-pick-label" ] ] [ HH.text s.label ]
                , HH.select [ HP.disabled off, HE.onValueChange (\t -> AddonSet a.id (patch s.key (valueJson (maybe v identity (find (\c -> valueText c == t) (choicesOf s v)))))), testId tid ]
                    (map (\c -> HH.option [ HP.value (valueText c), HP.selected (c == v) ] [ HH.text (valueText c) ]) (choicesOf s v))
                ]
        , if s.help == "" then HH.text "" else HH.div [ cls [ "dim", "bridge-note" ] ] [ HH.text s.help ]
        , if s.locked then HH.div [ cls [ "dim", "bridge-note" ], testId (tid <> ".locked") ] [ HH.text "Set in the bridge's launch agent; change it there." ] else HH.text ""
        ]

  -- the saved value is always offered, even when the manifest's choices no longer list it
  choicesOf :: AddonSetting -> AddonValue -> Array AddonValue
  choicesOf s v = if null s.choices then [ v ] else if maybe false (const true) (find (_ == v) s.choices) then s.choices else s.choices <> [ v ]
