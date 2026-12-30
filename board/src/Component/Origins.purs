-- | Story #625: where his messages came from: the app by its own name and the device ("Tune Lab Dev · MacBook Pro"), the
-- | chat narrowed to some of them, and the apps whose messages stay in that app. The bridge only stores what an app said and
-- | what he set (bridge/origins.mjs); the words are views/origin.mjs's, everything else is here. Pure.
module Component.Origins
  ( Choice
  , Filter
  , NameEdit
  , OriginsView
  , anyOn
  , bar
  , button
  , choices
  , decodeFilter
  , encodeFilter
  , mainRows
  , menu
  , newHidden
  , said
  , taken
  , noFilter
  , settingsOf
  , toggle
  , words
  , viewRows
  , worthIt
  ) where

import Prelude

import Bridge.Types.Origins (Origins)
import Bridge.Types.Thread (ThreadRow(..), rowT, starKey)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ChatHelpers (awayAck)
import Component.View (testId)
import Data.Argonaut.Core (fromArray, fromNumber, fromObject, fromString, stringify)
import Data.Array (any, delete, elem, filter, foldl, length, mapMaybe, nub, null, snoc, sortWith)
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (joinWith, toLower)
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import Web.UIEvent.MouseEvent (toEvent) as ME
import Utils.Json (num, obj, parse, strs)

foreign import deviceKeyOf :: String -> String
foreign import deviceNamesImpl :: Array { key :: String, name :: String } -> O.Object String -> O.Object String

-- | What the chat is narrowed to: his messages from any of these apps and any of these devices (an empty list: all of
-- | them), with Claude's answers to them. at: since when, so what comes meanwhile and is not shown can be counted.
type Filter = { apps :: Array String, devices :: Array String, at :: Number }

noFilter :: Filter
noFilter = { apps: [], devices: [], at: 0.0 }

anyOn :: Filter -> Boolean
anyOn f = not (null f.apps && null f.devices)

toggle :: Boolean -> String -> Number -> Filter -> Filter
toggle device k now f = if anyOn next then next { at = if anyOn f then f.at else now } else noFilter
  where
  flip' xs = if elem k xs then delete k xs else snoc xs k
  next = if device then f { devices = flip' f.devices } else f { apps = flip' f.apps }

encodeFilter :: Filter -> String
encodeFilter f = stringify (fromObject (O.fromFoldable [ Tuple "apps" (list f.apps), Tuple "devices" (list f.devices), Tuple "at" (fromNumber f.at) ]))
  where
  list = fromArray <<< map fromString

decodeFilter :: String -> Filter
decodeFilter s = fromMaybe noFilter do
  o <- parse s >>= obj
  pure { apps: strs o "apps", devices: strs o "devices", at: fromMaybe 0.0 (num o "at") }

-- | A row's app and device: "" where it does not say. An older message has the bridge's label alone ("Web", "Mac app", or
-- | the kind of device, "iPhone"), and the name its device had, if any.
place :: ThreadRow -> Maybe { app :: String, device :: String, name :: String }
place = case _ of
  Msg m ->
    let
      label = fromMaybe "" m.origin
      kind = elem label [ "iPhone", "iPad" ]
      said = fromMaybe "" (_.device <$> m.from)
      name = if said == "" && kind then label else said
      app = case m.from of
        Just f | f.app /= "" -> f.app
        _ -> if kind || (label == "App" && name /= "") then "" else label
    in
      if app == "" && name == "" then Nothing else Just { app, device: deviceKeyOf name, name }
  Note _ -> Nothing

type Choice = { key :: String, name :: String }

-- | The apps and the devices the chat's messages name, each once, by name; what the filter holds is always among them.
choices :: Origins -> Filter -> Array ThreadRow -> { apps :: Array Choice, devices :: Array Choice }
choices o f rows =
  { apps: sortWith (toLower <<< _.name) (map (\a -> { key: a, name: a }) (nub (filter (_ /= "") (map _.app at) <> f.apps)))
  , devices: sortWith (toLower <<< _.name) (map (\k -> { key: k, name: fromMaybe k (O.lookup k (namesOf o rows)) }) (nub (filter (_ /= "") (map _.device at) <> f.devices)))
  }
  where
  at = mapMaybe place (mainRows o.only rows) -- an app he left out is not there to pick

-- | Each device's words, by key. Of the names one device goes by, the newest message's.
namesOf :: Origins -> Array ThreadRow -> O.Object String
namesOf o rows = deviceNamesImpl (O.toArrayWithKey (\key name -> { key, name }) own) o.names
  where
  own = foldl (\m p -> if p.device == "" then m else O.insert p.device p.name m) O.empty (mapMaybe place rows)

-- | Anything to choose between, or something chosen.
worthIt :: Origins -> Filter -> Array ThreadRow -> Boolean
worthIt o f rows = anyOn f || not (null o.only) || length c.apps > 1 || length c.devices > 1
  where
  c = choices o f rows

-- | Less the messages of the apps he left out, and Claude's answers to them (those stay in that app).
mainRows :: Array String -> Array ThreadRow -> Array ThreadRow
mainRows [] rows = rows
mainRows only rows = withAnswers (not <<< out) false rows
  where
  out = case _ of
    Msg { from: Just f } -> not f.own && elem f.app only
    _ -> false

-- | What the chat shows: each message with its words, only what the filter lets through. keep: rows shown all the same
-- | (star keys: what he sent from here meanwhile, and a message he was taken to).
viewRows :: { origins :: Origins, filter :: Filter, keep :: Array String } -> Array ThreadRow -> Array ThreadRow
viewRows v rows = map (named names) (if anyOn v.filter then withAnswers through true main else main)
  where
  main = (if null v.keep then identity else \xs -> if null v.origins.only then xs else sortWith rowT (nubKeys (xs <> filter kept rows))) (mainRows v.origins.only rows)
  names = namesOf v.origins rows
  kept r = elem (starKey r) v.keep
  among want x = null want || elem x want
  through r = kept r || maybe false (\p -> among v.filter.apps p.app && among v.filter.devices p.device) (place r)
  nubKeys xs = (foldl (\acc r -> let k = starKey r in if O.member k acc.seen then acc else { seen: O.insert k unit acc.seen, out: snoc acc.out r }) { seen: O.empty, out: [] } xs).out

-- | His rows that pass, and Claude's notes that answer one of them (by the note's own reply, or the bridge's "#12 is
-- | saved" line). other: whether a note that answers no message of his passes.. only while nothing is chosen.
withAnswers :: (ThreadRow -> Boolean) -> Boolean -> Array ThreadRow -> Array ThreadRow
withAnswers pass narrowed rows = filter shown rows
  where
  his = O.fromFoldable (mapMaybe (\r -> case r of
    Msg m -> Just (Tuple (show m.id) (pass r))
    _ -> Nothing) rows)
  answered n = case n.replyTo of
    Just q | q.kind == "msg" -> O.lookup (show q.id) his
    _ -> awayAck n.text >>= \id -> O.lookup (show id) his
  shown r = case r of
    Msg _ -> pass r
    Note n -> (narrowed && pass r) || fromMaybe (not narrowed) (answered n)

named :: O.Object String -> ThreadRow -> ThreadRow
named names r = case r, place r of
  Msg m, Just p -> Msg m { origin = Just (words p.app (fromMaybe "" (O.lookup p.device names))) }
  _, _ -> r

words :: String -> String -> String
words app device = joinWith " · " (filter (_ /= "") [ app, device ])

-- | What came since the filter was set and is not shown.
newHidden :: Filter -> Array ThreadRow -> Array ThreadRow -> Int
newHidden f main view = if not (anyOn f) then 0 else length (filter (\r -> rowT r > f.at && counted r && not (O.member (starKey r) there)) main)
  where
  there = O.fromFoldable (map (\r -> Tuple (starKey r) unit) view)
  counted = case _ of
    Note n -> not n.routine
    Msg _ -> true

-- ---------------------------------------------------------------- what is drawn

funnel :: forall w i. HH.HTML w i
funnel = SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 14.0, SA.height 14.0, HP.attr (HH.AttrName "aria-hidden") "true", HP.attr (HH.AttrName "focusable") "false" ]
  [ SE.path [ at "d" "M2 3h12L9.5 8.5V13l-3-1.5v-3z", at "fill" "none", at "stroke" "currentColor", at "stroke-width" "1.5", at "stroke-linejoin" "round" ] ]
  where
  at k = HP.attr (HH.AttrName k)

-- | Beside All | Starred | Pictures.
button :: forall w. String -> Boolean -> Filter -> HH.HTML w Action
button tid open f =
  HH.button [ cls [ "lane-btn", "from-btn", clsIf on "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FromMenu, testId tid, HP.title "Show only messages from some apps or devices", HP.attr (HH.AttrName "aria-label") (if on then "Filter by app and device: on" else "Filter by app and device"), HP.attr (HH.AttrName "aria-expanded") (if open then "true" else "false") ]
    ([ funnel ] <> (if on then [ HH.span [ cls [ "from-count" ], HP.attr (HH.AttrName "aria-hidden") "true" ] [ HH.text (show (length f.apps + length f.devices)) ] ] else []))
  where
  on = anyOn f

-- | The choices, over the messages: a tap narrows the chat at once.
menu :: forall w. Array String -> Filter -> { apps :: Array Choice, devices :: Array Choice } -> HH.HTML w Action
menu only f c =
  HH.div [ cls [ "from-menu" ], testId "ai.chat.from.menu", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Show only messages from" ]
    ( [ HH.div [ cls [ "from-title" ] ] [ HH.text "Show only messages from" ] ]
        <> list false "Apps" f.apps c.apps
        <> list true "Devices" f.devices c.devices
        <> (if null only then [] else [ HH.p [ cls [ "from-only", "dim" ], testId "ai.chat.from.only" ] [ HH.text ("Kept out of this chat: " <> joinWith ", " only) ] ])
        <>
          [ HH.div [ cls [ "from-foot" ] ]
              [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FromSettings, testId "ai.chat.from.settings" ] [ HH.text "Names and apps…" ]
              , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FromMenu, testId "ai.chat.from.close" ] [ HH.text "Close" ]
              ]
          ]
    )
  where
  list device title on xs =
    if null xs then []
    else
      [ HH.div [ cls [ "from-row" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") title ]
          ( [ HH.span [ cls [ "from-kind" ] ] [ HH.text title ] ]
              <> map (\x -> let o = elem x.key on in HH.button [ cls [ "chip", clsIf o "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FromPick device x.key, HP.attr (HH.AttrName "aria-pressed") (if o then "true" else "false"), testId ("ai.chat.from." <> (if device then "device." else "app.") <> x.key) ] [ HH.text ((if o then "✓ " else "") <> x.name) ]) xs
          )
      ]

-- | While the chat is narrowed, over the messages: to what, what is not shown, and the way back.
bar :: forall w. Filter -> { apps :: Array Choice, devices :: Array Choice } -> Int -> HH.HTML w Action
bar f c n =
  HH.div [ cls [ "from-bar" ], testId "ai.chat.from.bar" ]
    [ HH.span [ cls [ "from-what" ], HP.attr (HH.AttrName "role") "status" ] [ HH.text ("Only " <> said f c) ]
    , if n > 0 then HH.span [ cls [ "from-new" ], testId "ai.chat.from.new" ] [ HH.text (show n <> " new not shown") ] else HH.text ""
    , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> FromAll, HE.onMouseDown (KeepBoxFocus <<< ME.toEvent), testId "ai.chat.from.all" ] [ HH.text "Show all" ]
    ]

-- | "Kite Maps or Web on iPhone"
said :: Filter -> { apps :: Array Choice, devices :: Array Choice } -> String
said f c = joinWith " on " (filter (_ /= "") [ names f.apps c.apps, names f.devices c.devices ])
  where
  names on xs = joinWith " or " (map _.name (filter (\x -> elem x.key on) xs))

-- ---------------------------------------------------------------- Settings

type NameEdit = { key :: String, text :: String, busy :: Boolean }

-- | Settings > General > Apps and devices. own: the device's own name, under one he gave.
type OriginsView =
  { devices :: Array { key :: String, name :: String, own :: String }
  , apps :: Array { name :: String, here :: Boolean }
  , edit :: Maybe NameEdit
  , error :: Maybe String
  }

-- | Another device goes by this name already: two could not be told apart.
taken :: Origins -> String -> String -> Array ThreadRow -> Boolean
taken o key name rows = any (\d -> d.key /= key && toLower d.name == toLower name) (settingsOf o Nothing Nothing rows).devices

settingsOf :: Origins -> Maybe NameEdit -> Maybe String -> Array ThreadRow -> OriginsView
settingsOf o edit error rows =
  { devices: map (\d -> { key: d.key, name: d.name, own: if O.member d.key o.names then fromMaybe "" (O.lookup d.key plain) else "" }) (choices o { only = [] } noFilter { devices = O.keys o.names } rows).devices
  , apps: sortWith (toLower <<< _.name) (map (\a -> { name: a, here: not (elem a o.only) }) (nub (mapMaybe others rows <> o.only)))
  , edit
  , error
  }
  where
  plain = namesOf o { names = O.empty } rows
  others = case _ of
    Msg { from: Just f } | f.app /= "" && not f.own -> Just f.app
    _ -> Nothing
