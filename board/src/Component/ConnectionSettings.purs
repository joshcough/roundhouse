-- | Settings > Connection, the profiles (to-do #837, msg #949: "what I need to see is what profiles I have, and for each
-- | profile, what the address is … what the relay is"). A profile is one Mac and has two ways to reach it, each set or
-- | not: an address (this device calls the Mac itself) and a relay pairing (from anywhere). Each profile is a card that
-- | says both in the same two rows, and which one it uses. One sheet adds or edits a profile, with both in it. With both
-- | set the app picks by itself (Automatic); choosing one by hand is still there, folded away in the sheet.
-- |
-- | In the app's bundled board the app keeps the profiles (Bridge.Types.Shell); in a browser Bridge/Link.js does, and a
-- | profile is added by pasting the pairing text (`paste`), with an address only for a bridge it reaches directly.
module Component.ConnectionSettings
  ( ProfileForm
  , ConnView
  , addForm
  , stopAsk
  , editForm
  , addressSet
  , relaySet
  , relayText
  , usesText
  , nowText
  , roadAfterEdit
  , formRoad
  , formProblem
  , saveMessages
  , connectionBody
  ) where

import Prelude

import Bridge.Types.Shell (Profile, Shell, maxName, maxPairing, maxToken, maxUrl, profileMessage, profileRoadMessage, roads, validPairing, validUrl)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.View (secret, testId)
import Data.Argonaut.Core (Json)
import Data.Array (find, null)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.Foldable (intercalate)
import Data.String (trim)
import Data.String.CodeUnits (singleton, toCharArray)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP

-- | The open sheet. mode: "add" or "edit" (profile `id`). token: Nothing until he types one (an edit then keeps the
-- | saved token). pairing: the pasted pairing text (a browser). relay: an added profile is paired through the relay next
-- | (the app's camera). road: the one he pressed in "Which one to use" ("" untouched).
type ProfileForm = { mode :: String, id :: String, name :: String, url :: String, token :: Maybe String, pairing :: String, relay :: Boolean, road :: String }

-- | What the section draws from: the shell, the open sheet, the profile Delete is asking about, and the road the live
-- | profile is on now ("direct", "relay", or "" when the app has not said).
-- | The `removing` value that means "Stop pairing?" is asked (no profile has this id).
stopAsk :: String
stopAsk = "stop-pairing"

type ConnView = { shell :: Shell, form :: Maybe ProfileForm, removing :: Maybe String, liveRoad :: String }

addForm :: ProfileForm
addForm = { mode: "add", id: "", name: "", url: "", token: Nothing, pairing: "", relay: true, road: "" }

editForm :: Profile -> ProfileForm
editForm p = { mode: "edit", id: p.id, name: p.name, url: p.url, token: Nothing, pairing: "", relay: false, road: "" }

addressSet :: Profile -> Boolean
addressSet p = trim p.url /= ""

-- | Paired through a relay. The app's `paired` is its relay pairing; a browser's profile by address is paired with the
-- | bridge itself, with no relay between.
relaySet :: Boolean -> Profile -> Boolean
relaySet paste p = p.relay /= "" || (p.paired && (not paste || p.kind == "relay"))

relayText :: Boolean -> Profile -> String
relayText paste p
  | relaySet paste p = if p.relay == "" then "Paired" else "Paired · " <> p.relay
  | otherwise = "Not paired"

-- | Which of the two a profile uses, in one line.
usesText :: Boolean -> Profile -> String
usesText paste p = case addressSet p, relaySet paste p of
  true, true -> case p.road of
    "direct" -> "Address only. The relay is not used."
    "relay" -> "Relay only. The address is not used."
    _ -> "Automatic: the address when it answers, the relay otherwise"
  true, false -> "The address"
  false, true -> "The relay"
  false, false -> "Nothing yet. Edit it to add an address or pair the relay."

-- | The road the live profile is on at this moment, when the app picks by itself.
nowText :: String -> String
nowText = case _ of
  "relay" -> "Right now: the relay"
  "direct" -> "Right now: the address"
  _ -> ""

-- | The road the app leaves a profile on after this edit alone: a relay-only profile that gets its first address goes
-- | Automatic (the app's rule), anything else keeps what it had.
roadAfterEdit :: Profile -> ProfileForm -> String
roadAfterEdit p f =
  if p.road == "relay" && not (addressSet p) && trim f.url /= "" then "auto"
  else if p.road == "" then "auto"
  else p.road

-- | The road shown pressed in the sheet: his press, else what the edit leaves.
formRoad :: Profile -> ProfileForm -> String
formRoad p f = if f.road /= "" then f.road else roadAfterEdit p f

-- | Why the sheet cannot be saved yet, in words (Nothing: it can).
formProblem :: Shell -> ProfileForm -> Maybe String
formProblem sh f =
  let
    url = trim f.url
    badUrl = url /= "" && not (validUrl url)
    addressWords = "An address starts with http:// or https://, like http://192.168.1.20:8788."
    neither = "Give it an address, or pair it through the relay."
    saved = find (\p -> p.id == f.id) sh.profiles
  in
    case f.mode, sh.paste of
      "add", true
        | sh.scan && trim f.pairing == "" -> if badUrl then Just addressWords else Nothing -- Pair scans the code
        | not (validPairing f.pairing) -> Just "Paste the pairing text from that Mac's board."
        | badUrl -> Just addressWords
        | otherwise -> Nothing
      "add", false
        | badUrl -> Just addressWords
        | url == "" && not f.relay -> Just neither
        | otherwise -> Nothing
      _, true -> if trim f.name == "" then Just "Give it a name." else Nothing
      _, false
        | badUrl -> Just addressWords
        | url == "" && not (maybe false (\p -> relaySet false p || p.kind == "relay") saved) -> Just neither
        | otherwise -> Nothing

-- | What Save sends, in order. Add: one message (the app's addRelay takes the address and token too and opens the camera;
-- | a browser pairs by address when one is given, else through the relay). Edit: the edit, then the road only when he
-- | pressed one that the edit alone would not leave.
saveMessages :: Shell -> ProfileForm -> Array Json
saveMessages sh f = case f.mode of
  "add"
    | sh.paste -> [ profileMessage (if trim f.url == "" then "addRelay" else "addDirect") { id: "", name: named, url: f.url, token: Nothing, pairing: f.pairing } ]
    | otherwise -> [ profileMessage (if f.relay then "addRelay" else "addDirect") { id: "", name: named, url: f.url, token: f.token, pairing: "" } ]
  _ ->
    [ profileMessage "edit" { id: f.id, name: f.name, url: f.url, token: f.token, pairing: "" } ]
      <> case find (\p -> p.id == f.id) sh.profiles of
        Just p | not sh.paste && relaySet false p && trim f.url /= "" && f.road /= "" && f.road /= roadAfterEdit p f -> [ profileRoadMessage f.id f.road ]
        _ -> []
  where
  -- no name typed: "My Mac" (the keeper of the profiles makes it "My Mac 2" when that is taken)
  named = if trim f.name == "" then "My Mac" else f.name

-- | The section's body: a card for each profile, the shell's last words, Add profile, and the sheet when it is open.
connectionBody :: forall w. ConnView -> Array (HH.HTML w Action)
connectionBody v =
  map card sh.profiles
    <> (if sh.alone && null sh.profiles && sh.note == "" then [ HH.p [ cls [ "settings-line" ], testId "board.profileNone" ] [ HH.text "Not connected to a Mac yet. Press Add profile and pair this device with your Mac's board." ] ] else [])
    <> (if noteInCard || (sh.paste && isJust v.form) || codeShown then [] else note)
    <> (if isJust v.form then [] else codeBlock)
    <>
      ( if sh.app then [ HH.div [ cls [ "settings-actions" ] ] ([ HH.button [ cls [ if sh.alone && null sh.profiles then "send" else "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "add" "", HP.disabled sh.pairing, testId "board.profileAdd" ] [ HH.text "Add profile" ] ] <> demoButton) ] <> demoNote
        else [ HH.p [ cls [ "dim" ], testId "board.profileBrowser" ] [ HH.text "This browser shows the bridge that served it. Add other bridges (through the relay, or by address) in the Roundhouse app on your iPhone, iPad or Mac." ] ]
      )
    <> maybe [] sheet v.form
  where
  sh = v.shell
  -- the shell's last words (Test's answer, an error): in the app they are about the profile in use, so they sit in its
  -- card, by Test; a browser's are about a pairing under way, under the list
  note = if sh.note == "" then [] else [ HH.p [ cls [ "settings-line", "profile-note" ], testId "board.profileNote", HP.attr (HH.AttrName "role") "status" ] [ HH.text sh.note ] ]
  -- the code to type at the Mac while a pairing waits: large, so it is easy to read across and type
  codeShown = sh.pairing && sh.code /= ""
  codeBlock =
    if codeShown then
      [ HH.div [ cls [ "pair-code-box" ], testId "board.pairCodeBox" ]
          [ HH.span [ cls [ "dim" ] ] [ HH.text "Type this code in the dialog on that Mac" ]
          , HH.span [ cls [ "pair-code" ], secret, testId "board.pairCode", HP.attr (HH.AttrName "aria-label") ("Pairing code " <> spaced sh.code) ] [ HH.text sh.code ]
          , HH.span [ cls [ "dim" ], HP.attr (HH.AttrName "role") "status" ] [ HH.text "Waiting for that Mac, up to 5 minutes. Close asks before it stops." ] 
          ]
      ]
    else []
  spaced = intercalate " " <<< map singleton <<< toCharArray
  noteInCard = sh.app && not sh.paste && isJust (find (\p -> p.id == sh.active) sh.profiles)

  card :: Profile -> HH.HTML w Action
  card p =
    let
      live = p.id == sh.active
    in
      HH.div [ cls [ "settings-profile", clsIf live "live" ], testId ("board.profile." <> p.name), HP.attr (HH.AttrName "aria-current") (if live then "true" else "false") ]
        ( [ HH.div [ cls [ "settings-profile-head" ] ]
            [ HH.span [ cls [ "settings-profile-name" ] ] [ HH.text p.name ]
            , if live then HH.span [ cls [ "profile-badge" ], testId "board.profileLive" ] [ HH.text "In use" ] else HH.text ""
            ]
        , if plain p then HH.p [ cls [ "dim", "profile-plain" ] ] [ HH.text (if p.demo then "Made-up rows on this device, no Mac." else p.summary) ]
          else facts p live
        , if not sh.app then HH.text ""
          else HH.div [ cls [ "settings-actions" ] ]
            ( (if live then [] else [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileUse p.id, testId "board.profileUse", HP.attr (HH.AttrName "aria-label") ("Use " <> p.name) ] [ HH.text "Use" ] ])
                <> (if plain p then [] else [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileFormOpen "edit" p.id, testId "board.profileEdit", HP.attr (HH.AttrName "aria-label") ("Edit " <> p.name) ] [ HH.text "Edit" ] ])
                <> (if live then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileTest, testId "board.profileTest", HP.attr (HH.AttrName "aria-label") ("Test the connection to " <> p.name) ] [ HH.text "Test" ] ] else [])
                <> (if (live && not sh.alone) || p.kind == "this" then [] else removeButtons p) -- story #250: the only way to unpair
            )
        ]
          <> (if live && noteInCard then note else [])
        )
  -- This Mac (the page's own bridge) and the app's demo have no address or relay to show
  plain p = p.kind == "this" || p.demo
  facts p live =
    HH.dl [ cls [ "profile-facts" ] ]
      [ fact "board.profileAddress" "Address" (if addressSet p then HH.span [ cls [ "profile-value" ] ] [ HH.text (p.url <> (if p.hasToken then " · token saved" else "")) ] else notSet)
      , fact "board.profileRelay" "Relay" (if relaySet sh.paste p then HH.span [ cls [ "profile-value" ] ] [ HH.text (relayText sh.paste p) ] else notPaired)
      , fact "board.profileUses" "Route"
          ( HH.span [ cls [ "profile-value" ] ]
              [ HH.text (usesText sh.paste p <> (if live && auto p && nowText v.liveRoad /= "" then ". " <> nowText v.liveRoad <> "." else "")) ]
          )
      ]
  auto p = addressSet p && relaySet sh.paste p && p.road /= "direct" && p.road /= "relay"
  notSet = HH.span [ cls [ "profile-value", "dim" ] ] [ HH.text "Not set" ]
  notPaired = HH.span [ cls [ "profile-value", "dim" ] ] [ HH.text "Not paired" ]
  fact tid label value = HH.div [ cls [ "profile-fact" ], testId tid ] [ HH.dt_ [ HH.text label ], HH.dd_ [ value ] ]
  -- the app's demo (made-up rows from a stub bridge inside the app): a way in, and when it is live, the way out
  demoButton = if sh.demo == "offered" then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileDemo, testId "board.profileDemo" ] [ HH.text "Try the demo" ] ] else []
  demoNote = if sh.demo == "live" then [ HH.p [ cls [ "dim" ], testId "board.profileDemoNote" ] [ HH.text "This is the demo: made-up rows from this device, no Mac. To leave it, press Use on another profile, or Add profile to connect your Mac." ] ] else []
  removeButtons p =
    if v.removing == Just p.id then
      -- the style guide's confirm: a question that names what is lost, Cancel, then the Destructive answer
      [ HH.p [ cls [ "settings-line", "profile-remove-ask" ], testId "board.profileRemoveAsk" ]
          [ HH.text ("Delete " <> p.name <> "? " <> (if sh.paste && not sh.alone then "This browser" else "This device") <> " stops reaching that Mac" <> (if p.id == sh.active then " and shows nothing until you add a profile." else ".") <> (if relaySet sh.paste p then " To use it again, pair again." else "")) ]
      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemoveAsk "", testId "board.profileRemoveKeep" ] [ HH.text "Cancel" ]
      , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemove p.id, testId "board.profileRemoveConfirm" ] [ HH.text ("Delete " <> p.name) ]
      ]
    else [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemoveAsk p.id, testId "board.profileRemove", HP.attr (HH.AttrName "aria-label") ("Delete " <> p.name) ] [ HH.text "Delete" ] ]

  -- The one sheet (add or edit), over the page: the name, the address (with its token), the relay, and when it has
  -- both, which one to use.
  sheet :: ProfileForm -> Array (HH.HTML w Action)
  sheet f =
    let
      saved = if f.mode == "edit" then find (\p -> p.id == f.id) sh.profiles else Nothing
      problem = if sh.paste && sh.pairing then Nothing else formProblem sh f
      title = case saved of
        Just p -> "Edit " <> p.name
        Nothing -> "Add a profile"
    in
      [ HH.div [ cls [ "profile-sheet-back" ], testId "board.profileSheet" ]
          [ HH.div [ cls [ "profile-sheet" ], testId "board.profileForm", HP.id "profileSheetDialog", HP.attr (HH.AttrName "tabindex") "-1", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-modal") "true", HP.attr (HH.AttrName "aria-labelledby") "profile-sheet-title" ]
              ( [ HH.h3 [ HP.id "profile-sheet-title" ] [ HH.text title ]
                , HH.p [ cls [ "dim" ] ] [ HH.text (intro <> (if f.mode == "add" && not sh.paste then " The new profile becomes the one in use." else "")) ]
                ]
                  <> (if sh.paste && f.mode == "add" then codeBlock else [])
                  <> (if sh.paste && f.mode == "add" && sh.failed then inlineNote else []) -- a failure first: it must not wait below the fold
                  <>
                [ field "profileName" "Name" f.name (maybe "Like Home or Work" _.name saved) HP.InputText maxName (ProfileField "name")
                ]
                  <> (if sh.paste then pasteGroups f saved else [ addressGroup f saved, relayGroup f saved ] <> roadGroup f saved)
                  <> (if sh.paste && f.mode == "add" && not sh.failed then inlineNote else [])
                  <> maybe [] (\w -> [ HH.p [ cls [ "settings-warn", "profile-problem" ], testId "board.profileProblem", HP.attr (HH.AttrName "role") "status" ] [ HH.text w ] ]) problem
                  <>
                    [ HH.div [ cls [ "settings-actions", "profile-sheet-actions" ] ]
                        ( (if v.removing == Just stopAsk then [] else [ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileSave, HP.disabled (problem /= Nothing || (sh.paste && sh.pairing)), testId "board.profileSave" ] [ HH.text (saveLabel f) ] ])
                            <> closeButtons f
                        )
                    ]
              )
          ]
      ]
  -- Close while a pairing waits asks first (the style guide's confirm: the question, then Keep, then the Destructive answer)
  closeButtons f
    | sh.paste && sh.pairing && f.mode == "add" && v.removing == Just stopAsk =
        [ HH.p [ cls [ "settings-line", "profile-remove-ask" ], testId "board.profileStopAsk", HP.attr (HH.AttrName "role") "alert" ] [ HH.text "Stop pairing? This device stops waiting for the code." ]
        , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileRemoveAsk "", HP.id "profileStopKeep", testId "board.profileStopKeep" ] [ HH.text "Keep waiting" ]
        , HH.button [ cls [ "destructive" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileStopPairing, testId "board.profileStopConfirm" ] [ HH.text "Stop pairing" ]
        ]
    | otherwise = [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileCancel, HP.id "profileCancel", testId "board.profileCancel" ] [ HH.text (if sh.paste && sh.pairing && f.mode == "add" then "Close" else "Cancel") ] ]
  -- a pairing's words inside the sheet: a failure is a warning, the wait is plain
  inlineNote =
    if sh.note == "" || codeShown then []
    else [ HH.p [ cls [ if sh.failed then "settings-warn" else "settings-line", "profile-note" ], testId "board.profileNote", HP.attr (HH.AttrName "role") (if sh.failed then "alert" else "status") ] [ HH.text sh.note ] ]
  intro =
    if sh.paste then "A profile is one Mac's bridge. " <> here <> " can read its board and chat there; it never approves anything."
    else "A profile is one Mac. It can have an address, a relay pairing, or both."
  saveLabel f = case f.mode of
    "add" -> if sh.paste then (if sh.pairing then "Pairing…" else if sh.scan && trim f.pairing == "" then "Scan and pair" else "Pair") else if f.relay then "Add and scan the code" else "Add"
    _ -> "Save"

  group tid title body = HH.div [ cls [ "profile-group" ], testId tid, HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") title ] ([ HH.h4_ [ HH.text title ] ] <> body)
  help t = HH.p [ cls [ "dim", "profile-help" ] ] [ HH.text t ]

  addressGroup f saved =
    group "board.profileGroupAddress" "Address"
      [ field "profileUrl" "The Mac's address" f.url "http://192.168.1.20:8788" HP.InputUrl maxUrl (ProfileField "url")
      , help "On your network or VPN, with the bridge's port. This device calls the Mac directly: faster, but only where it can reach it. Leave it empty to use only the relay."
      , field "profileToken" "Token" (fromMaybe "" f.token) (if maybe false _.hasToken saved then "Saved (type to change)" else "None") HP.InputPassword maxToken (ProfileField "token")
      , help "The bridge's password for calls to its address, if you started the bridge with one (--token). Leave it empty otherwise."
      ]

  relayGroup f saved = group "board.profileGroupRelay" "Relay" case saved of
    Just p ->
      [ HH.p [ cls [ "settings-line" ], testId "board.profileRelayState" ]
          [ HH.text (if relaySet false p then (if p.relay == "" then "Paired." else "Paired through " <> p.relay <> ".") else "Not paired.") ]
      , HH.div [ cls [ "settings-actions" ] ]
          [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfilePair p.id, HP.disabled (formProblem sh f /= Nothing && relaySet false p), testId "board.profilePair" ]
              [ HH.text (if relaySet false p then "Save and pair again" else "Save and scan the code") ]
          ]
      , help (pairHow <> " This saves what is above and opens the camera" <> (if p.id == sh.active then "." else ", and this profile becomes the one in use."))
      ]
    Nothing ->
      [ HH.label [ cls [ "bridge-row", "bridge-bool" ] ]
          [ HH.input [ HP.type_ HP.InputCheckbox, HP.checked f.relay, HE.onChecked \on -> ProfileField "relay" (if on then "on" else ""), testId "board.profileRelayToggle" ]
          , HH.span [ cls [ "bridge-label" ] ] [ HH.text "Pair through the relay" ]
          ]
      , help (if f.relay then "Next, this device's camera opens. " <> pairHow else "Off: this profile works only where this device can reach the address.")
      ]
  -- how the shell names itself: the Android app has no bridge of its own and is a device, not a browser
  here = if sh.alone then "This device" else "This browser"
  here' = if sh.alone then "this device" else "this browser"
  pairHow = "The relay reaches the Mac from anywhere, end-to-end encrypted. On the Mac's board open Settings, Connection, Pair a device, and scan the code it shows."

  -- with both set the app picks by itself; choosing a route by hand is folded away (open when he has chosen one)
  roadGroup f saved = case saved of
    Just p | relaySet false p && trim f.url /= "" ->
      let
        now = formRoad p f
      in
        [ HH.details ([ cls [ "profile-road" ], testId "board.profileRoad" ] <> (if p.road == "direct" || (p.road == "relay" && addressSet p) then [ HP.attr (HH.AttrName "open") "" ] else []))
            [ HH.summary_ [ HH.text ("Route: " <> fromMaybe "Automatic" (_.label <$> find (\r -> r.key == now) roads)) ]
            , HH.div [ cls [ "settings-road" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Route" ]
                (map (\r -> HH.button [ cls [ "chip", clsIf (r.key == now) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ProfileField "road" r.key, HP.attr (HH.AttrName "aria-pressed") (if r.key == now then "true" else "false"), testId ("board.profileRoad." <> r.key) ] [ HH.text r.label ]) roads)
            , HH.p [ cls [ "dim", "profile-help" ], testId "board.profileRoadNote" ] [ HH.text (roadNote now) ]
            ]
        ]
    _ -> []
  roadNote = case _ of
    "direct" -> "Address only: never the relay. Away from the Mac's network nothing answers."
    "relay" -> "Relay only: every call goes through the relay, even next to the Mac."
    _ -> "Automatic: the address when it answers, the relay otherwise. Best for most people."

  -- a browser (to-do #351): paired by pasting the pairing text; an address only for a bridge it reaches directly
  pasteGroups f saved = case saved of
    Just p ->
      [ HH.dl [ cls [ "profile-facts" ] ]
          [ fact "board.profileAddress" "Address" (if addressSet p then HH.span [ cls [ "profile-value" ] ] [ HH.text p.url ] else notSet)
          , fact "board.profileRelay" "Relay" (if relaySet true p then HH.span [ cls [ "profile-value" ] ] [ HH.text (relayText true p) ] else notPaired)
          ]
      , help ("To change how " <> here' <> " reaches it, delete the profile and add it again with a new pairing text.")
      ]
    Nothing ->
      [ group "board.profileGroupRelay" "Pairing"
          [ field "profilePairing" "Pairing text" f.pairing "rhpair1:…" HP.InputText maxPairing (ProfileField "pairing")
          , help
              ( if sh.scan then "On that Mac's board: Settings, Connection, Pair a device. Leave this empty and press Scan and pair to read its QR code, or paste the text under it (Copy). Then type the code this device shows into the dialog on that Mac."
                else "On that Mac's board: Settings, Connection, Pair a device, Copy. Paste it here, then type the code " <> (if sh.alone then "this device" else "this page") <> " shows into the dialog on that Mac."
              )
          ]
      , group "board.profileGroupAddress" "Address"
          [ field "profileUrl" "That bridge's address" f.url "http://192.168.1.20:8788" HP.InputUrl maxUrl (ProfileField "url")
          , help (if sh.alone then "Only if this device can reach that bridge directly (the same Wi-Fi, or a VPN). Leave it empty to go through that Mac's relay." else "Only if this computer can reach that bridge directly (the same network, a VPN, another port on this Mac). Leave it empty to go through that Mac's relay.")
          , help "By address, that bridge needs both relay switches on in its Settings, Advanced."
          ]
      ]

  field id label value placeholder kind mx onInput =
    HH.label [ cls [ "settings-field" ] ]
      [ HH.span [ cls [ "dim" ] ] [ HH.text label ]
      , HH.input
          ( [ HP.id id
            , HP.type_ kind
            , HP.value value
            , HP.placeholder placeholder
            , HP.attr (HH.AttrName "maxlength") (show mx)
            , HP.attr (HH.AttrName "autocapitalize") "off"
            , HP.attr (HH.AttrName "autocorrect") "off"
            , HP.spellcheck false
            , HE.onValueInput onInput
            , testId ("board." <> id)
            ] <> (if id == "profilePairing" then [ secret ] else [])
          )
      ]
