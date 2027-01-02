-- | Story #592: every picture of the chat in one place, his and Claude's (GET /v1/board/pictures, bridge/pictures.mjs, a
-- | page of messages at a time, newest first). Chat's All | Starred | Pictures opens it; day headings over a grid of small
-- | pictures (?thumb=2), each fetched as it comes into view (Utils.PicGrid says which); All | Mine | Claude's and a search
-- | over the words sent with them. A tap opens the picture viewer (Component.PicViewer) on the found pictures, with
-- | Show in chat. Pure helpers and the view; the fetches live in Board.purs (pics...).
module Component.ChatPictures
  ( Who(..)
  , Back(..)
  , Place
  , atEnd
  , Pic
  , Page
  , Totals
  , State
  , none
  , decodePage
  , pagePath
  , smallPath
  , merge
  , found
  , words
  , wantsAll
  , days
  , oldest
  , countOf
  , statusLine
  , picError
  , emptyLine
  , elsewhere
  , whoName
  , picLabel
  , tileOf
  , extend
  , searching
  , view
  , ViewIn
  ) where

import Prelude

import Bridge.Api (ApiError(..), errorText)
import Bridge.Types.Image (Image, imagePath, validImageId, validShotName)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.ImagesHelpers (Held(..), heldAt, heldWords, smallKey)
import Component.View (picSay, testId)
import Data.Argonaut.Core (Json)
import Data.Array (all, concatMap, filter, groupBy, last, length, mapMaybe, mapWithIndex, null, sortBy)
import Data.Array.NonEmpty as NEA
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing)
import Data.Number.Format (toString)
import Data.Set as Set
import Data.String (Pattern(..), contains, split, toLower, trim)
import Data.String.CodePoints as CP
import Data.Tuple (Tuple(..))
import Halogen as H
import Halogen.HTML as HH
import Halogen.HTML.Elements.Keyed as HK
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Json (arr, boolOr, field, int, intOr, num, obj, str, strOr)
import Utils.Time (dayText, sameDay, stamp)

data Who = Everyone | Mine | Theirs

derive instance Eq Who

instance Show Who where
  show = whoName

-- | The words of the switch; "Claude's" as the chat calls the AI everywhere on this board.
whoName :: Who -> String
whoName = case _ of
  Everyone -> "All"
  Mine -> "Mine"
  Theirs -> "Claude's"

-- | One picture as it was sent. uid: this picture in this message; key: the message ("msg:<id>" his, "note:<id>"
-- | Claude's); gone: its file is no longer on the Mac.
type Pic = { uid :: String, key :: String, id :: String, w :: Int, h :: Int, t :: Number, who :: String, mine :: Boolean, text :: String, gone :: Boolean }

type Totals = { mine :: Int, theirs :: Int }

type Page = { pics :: Array Pic, more :: Boolean, totals :: Totals }

-- | The chat was opened at one message from somewhere else (a picture, a to-do): the way back drawn over it.
-- | BackToPlace (to-do #4293): he followed a quote, or the line that says his reply is sent; then the way back there was.
data Back = NoBack | BackToPictures | BackToTodo Int | BackToPlace Place Back

-- | Where he was: the chat's place (Utils.Kept), whether that was its end, and what had the keyboard's focus ("": nothing).
type Place = { raw :: String, end :: Boolean, focus :: String }

derive instance Eq Back

-- | He scrolled to the end himself: a way back there is over.
atEnd :: Back -> Back
atEnd = case _ of
  BackToPlace p was | p.end -> was
  b -> b

-- | open: the lane shows the pictures. small: picture id -> object URL of the small one (or what ImagesHelpers.heldAs
-- | reads: on its way, stopped, gone). failedAt: the last time the list did not come. viewing: what the
-- | full-screen viewer was opened on ([]: it was opened from somewhere else). jumping: Show in chat is under way.
type State =
  { open :: Boolean
  , who :: Who
  , query :: String
  , pics :: Array Pic
  , totals :: Totals
  , more :: Boolean
  , loaded :: Boolean
  , loading :: Boolean
  , error :: Maybe String
  , failedAt :: Number
  , small :: Map String String
  , viewing :: Array Pic
  , jumping :: Boolean
  , back :: Back
  }

none :: State
none = { open: false, who: Everyone, query: "", pics: [], totals: { mine: 0, theirs: 0 }, more: false, loaded: false, loading: false, error: Nothing, failedAt: 0.0, small: M.empty, viewing: [], jumping: false, back: NoBack }

decodePage :: Json -> Maybe Page
decodePage j = do
  o <- obj j
  let t = fromMaybe o (field o "totals" >>= obj)
  pure { pics: concatMap message (arr o "messages"), more: boolOr false o "more", totals: { mine: intOr 0 t "mine", theirs: intOr 0 t "theirs" } }
  where
  message m = fromMaybe [] do
    o <- obj m
    kind <- str o "kind"
    id <- int o "id"
    t <- num o "t"
    let key = kind <> ":" <> show id
    let from = strOr "" o "from"
    let mine = kind == "msg"
    let who = if mine then "You" else if from == "" || from == "terminal" || from == "claude" then "Claude" else from
    if kind /= "msg" && kind /= "note" then Nothing
    else pure (mapMaybe (picture { key, t, who, mine, text: strOr "" o "text" }) (mapWithIndex Tuple (arr o "pictures")))
  picture m (Tuple i p) = do
    o <- obj p
    id <- str o "id"
    if validImageId id || validShotName id then pure { uid: m.key <> "/" <> show i, key: m.key, id, w: intOr 0 o "w", h: intOr 0 o "h", t: m.t, who: m.who, mine: m.mine, text: m.text, gone: boolOr false o "gone" }
    else Nothing

-- | The newest page, or the one older than `before`.
pagePath :: Maybe Number -> String
pagePath = case _ of
  Nothing -> "../v1/board/pictures"
  Just t -> "../v1/board/pictures?before=" <> toString t

-- | The small picture's address (at most 400 px: bridge/server.mjs thumbOf).
smallPath :: Pic -> Maybe String
smallPath p = (_ <> "?thumb=2") <$> imagePath (imageOf p)

imageOf :: Pic -> Image
imageOf p = { id: p.id, w: p.w, h: p.h }

-- | A page put into what is held, newest first, each picture once (the page's copy wins). The newest page that does not
-- | reach what is held (more pictures came than one page holds) replaces it: a hole would never be filled.
merge :: Boolean -> Page -> State -> State
merge newest page s =
  let
    have = Set.fromFoldable (map _.uid page.pics)
    kept = filter (\p -> not (Set.member p.uid have)) s.pics
    hole = newest && page.more && length kept == length s.pics
    held = if hole then [] else kept
    -- the newest page says nothing about what is older than what is held already
    more = if newest && not (null held) then s.more else page.more
  in
    s { pics = sortBy order (page.pics <> held), more = more, totals = page.totals, loaded = true, error = Nothing }
  where
  order a b = compare b.t a.t <> compare a.key b.key <> compare a.uid b.uid

words :: String -> Array String
words = filter (_ /= "") <<< split (Pattern " ") <<< toLower <<< trim

-- | A search looks at every picture, so it wants the pages not held yet.
wantsAll :: State -> Boolean
wantsAll s = not (null (words s.query)) && s.more

-- | The pictures of `who` whose message holds every word of the search.
found :: State -> Array Pic
found s = filter (\p -> ofWho p && (null ws || all (\w -> contains (Pattern w) (toLower p.text)) ws)) s.pics
  where
  ws = words s.query
  ofWho p = case s.who of
    Everyone -> true
    Mine -> p.mine
    Theirs -> not p.mine

-- | The found pictures under their days ("Today", "Yesterday", "Dec 3").
days :: Number -> Number -> Array Pic -> Array { day :: String, pics :: Array Pic }
days tz now ps = map (\g -> { day: dayText tz now (NEA.head g).t, pics: NEA.toArray g }) (groupBy (\a b -> sameDay tz a.t b.t) ps)

oldest :: State -> Maybe Number
oldest s = _.t <$> last s.pics

-- | How many there are in all, the ones not loaded yet too.
countOf :: State -> Int
countOf s
  | not (null (words s.query)) || not s.more = length (found s)
  | otherwise = case s.who of
      Everyone -> s.totals.mine + s.totals.theirs
      Mine -> s.totals.mine
      Theirs -> s.totals.theirs

searching :: State -> Boolean
searching s = wantsAll s && isNothing s.error

statusLine :: State -> String
statusLine s
  | not s.loaded = if isJust s.error then "" else "Loading pictures…"
  | searching s = "Looking through older pictures… " <> many (length (found s)) <> " so far"
  | countOf s == 0 = ""
  | otherwise = many (countOf s)

many :: Int -> String
many n = show n <> (if n == 1 then " picture" else " pictures")

-- | Why the list did not come, in words.
picError :: ApiError -> String
picError = case _ of
  Missing -> "This bridge can't list pictures yet: update it."
  Unreachable -> "The bridge is not answering. It is tried again by itself."
  e -> "The pictures did not come: " <> errorText e

-- | What is said instead of an empty grid.
emptyLine :: State -> Maybe String
emptyLine s
  | not s.loaded || searching s || not (null (found s)) || (s.more && isNothing s.error) = Nothing
  | null s.pics = Just "No pictures yet. The ones you send and the ones Claude sends are kept here."
  | not (null (words s.query)) = Just ("No " <> kind s.who <> " with \x201c" <> trim s.query <> "\x201d in the words sent with it." <> (if elsewhere s > 0 then "" else " Try fewer words."))
  | otherwise = Just (if s.who == Mine then "You have not sent a picture yet." else "Claude has not sent a picture yet.")

-- | A search narrowed to one side: how many the other side has for it.
elsewhere :: State -> Int
elsewhere s = if s.who == Everyone || null (words s.query) then 0 else length (found s { who = Everyone }) - length (found s)

kind :: Who -> String
kind = case _ of
  Everyone -> "picture"
  Mine -> "picture of yours"
  Theirs -> "picture from Claude"

-- | A picture's name for a screen reader and the viewer: who, when, its words.
picLabel :: Number -> Number -> Pic -> String
picLabel tz now p = "Picture from " <> (if p.mine then "you" else p.who) <> ", " <> stamp tz now p.t <> (if p.text == "" then "" else ": " <> cut p.text)
  where
  cut t = if CP.length t > 120 then CP.take 119 t <> "…" else t

-- | What a tile shows.
tileOf :: Map String String -> Pic -> Held
tileOf small p = if p.gone then Gone else heldAt p.id small

-- | The viewer's pictures with the older ones that came since put at their end; never one before them (the place holds).
extend :: Array Pic -> Array Pic -> Array Pic
extend set now = case last set of
  Nothing -> set
  Just l ->
    let
      have = Set.fromFoldable (map _.uid set)
    in
      set <> filter (\p -> p.t <= l.t && not (Set.member p.uid have)) now

type ViewIn = { pics :: State, now :: Number, tz :: Number }

view :: forall m. ViewIn -> H.ComponentHTML Action () m
view { pics: s, now, tz } =
  HH.div [ cls [ "chat", "pics-view" ], testId "ai.chat.pictures" ]
    [ HH.div [ cls [ "pics-head" ] ]
        [ HH.span [ cls [ "mode-switch", "pics-who" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "Whose pictures" ]
            (map seg [ Everyone, Mine, Theirs ])
        , HH.span [ cls [ "pics-search" ] ]
            [ HH.input
                [ HP.id "pics-search"
                , cls [ "search-box" ]
                , HP.type_ HP.InputText
                , HP.value s.query
                , HP.placeholder "Search by words"
                , HP.autocomplete HP.AutocompleteOff
                , HP.attr (HH.AttrName "enterkeyhint") "search"
                , HP.attr (HH.AttrName "aria-label") "Search the words sent with the pictures"
                , HE.onValueInput PicsQuery
                , testId "ai.chat.pictures.search"
                ]
            , if s.query == "" then HH.text "" else HH.button [ cls [ "pics-clear" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PicsQuery "", HP.title "Clear the search", HP.attr (HH.AttrName "aria-label") "Clear the search", testId "ai.chat.pictures.clear" ] [ HH.text "✕" ]
            ]
        ]
    , HH.p [ cls [ "pics-status" ], HP.attr (HH.AttrName "role") "status", testId "ai.chat.pictures.status" ] [ HH.text (statusLine s) ]
    , HH.div [ cls [ "pics-log" ], HP.id "pics-log", HE.onScroll \_ -> PicsLook, testId "ai.chat.pictures.log" ]
        [ HK.div [ cls [ "pics-days" ] ] (map day (days tz now list))
        , case emptyLine s of
            Just l -> HH.div_
              [ HH.p [ cls [ "empty" ], testId "ai.chat.pictures.empty" ] [ HH.text l ]
              , let n = elsewhere s in if n == 0 then HH.text "" else HH.div [ cls [ "pics-foot" ] ] [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PicsWho "all", testId "ai.chat.pictures.elsewhere" ] [ HH.text ("Show " <> show n <> " from " <> (if s.who == Mine then "Claude" else "you")) ] ]
              ]
            Nothing -> HH.text ""
        , case s.error of
            Just e -> HH.div [ cls [ "pics-foot" ], testId "ai.chat.pictures.error", HP.attr (HH.AttrName "role") "status" ]
              [ HH.span_ [ HH.text e ], HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HP.disabled s.loading, HE.onClick \_ -> PicsRetry, testId "ai.chat.pictures.retry" ] [ HH.text (if s.loading then "Trying…" else "Try again") ] ]
            Nothing ->
              if s.loaded && s.more then HH.div [ cls [ "pics-foot", "dim" ] ] [ HH.text "Loading older pictures…" ] else HH.text ""
        ]
    ]
  where
  list = found s
  seg w = HH.button [ cls [ "lane-btn", "mode", clsIf (s.who == w) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> PicsWho (slug w), HP.attr (HH.AttrName "aria-pressed") (if s.who == w then "true" else "false"), testId ("ai.chat.pictures.who." <> slug w) ] [ HH.text (whoName w) ]
  slug = case _ of
    Everyone -> "all"
    Mine -> "mine"
    Theirs -> "theirs"
  day d = Tuple d.day $ HH.section [ cls [ "pics-day" ] ]
    [ HH.h3 [ cls [ "pics-date" ] ] [ HH.text d.day ]
    , HK.div [ cls [ "pics-grid" ] ] (map (\p -> Tuple p.uid (tile p)) d.pics)
    ]
  tile p =
    let
      look = tileOf s.small p
    in
      HH.button
        [ cls [ "pic-tile", clsIf (look == Gone) "gone" ]
        , HP.type_ HP.ButtonButton
        , HP.id ("pic-tile-" <> p.uid)
        , HP.attr (HH.AttrName "data-pic") p.uid
        , HE.onClick \_ -> PicsTap p.uid
        , HP.attr (HH.AttrName "aria-label") (picLabel tz now p <> (if look == Gone || look == Stopped then ". " <> heldWords look else ""))
        , testId ("ai.chat.pictures.pic." <> p.uid)
        ]
        [ case look of
            Here u -> HH.img [ HP.src u, HP.alt "", HP.draggable false, HE.onError \_ -> PicBroken (smallKey p.id) u ]
            _ -> HH.span [ cls [ "pic-tile-word", clsIf (look == Trying) "late" ], HP.attr (HH.AttrName "data-pic-hold") (smallKey p.id) ] [ picSay look ]
        ]
