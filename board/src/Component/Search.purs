-- | Story #326: search everything (docs/plans/2026-12-18-search.md). One box over the chat, the to-dos, the workers and
-- | the MRs, answered by the bridge (GET /v1/board/search, bridge/search.mjs) over everything it holds. `/` or the
-- | header's search button opens the sheet; the hits come grouped by kind, newest first, the matched words marked; a hit
-- | opens its row or scrolls the chat to its note (Board.purs SearchPick). Pure helpers and the sheet's view; the state
-- | and the fetch live in Board.purs.
module Component.Search
  ( SearchState
  , Answer
  , Group
  , Hit
  , Seg
  , ListRow(..)
  , noSearch
  , decodeSearch
  , listOf
  , hitKeys
  , segments
  , titleSegments
  , kindName
  , groupTitle
  , queryPath
  , minChars
  , pathMax
  , moveSel
  , searchButton
  , sheet
  , searchError
  , inTitle
  , selectBox
  , resultsLine
  ) where

import Prelude

import Bridge.Api (ApiError(..))
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.Capture (Camera, beside)
import Component.View (testId)
import Data.Argonaut.Core (Json, toArray, toNumber)
import Data.Array (concatMap, foldl, length, mapMaybe, mapWithIndex, null, snoc)
import Data.Array as A
import Data.Int (fromNumber)
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), Replacement(..), indexOf, replaceAll, trim)
import Data.String.CodePoints as CP
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..))
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Svg.Attributes as SA
import Halogen.Svg.Elements as SE
import JSURI (encodeURIComponent)
import Utils.Json as J
import Utils.Time (stamp)
import Effect (Effect)

-- | The box focused, its words selected (Search.js).
foreign import selectBox :: Effect Unit

-- | open: the sheet is up. query: the box's words. seq: the newest asking (a late answer to an older one is dropped).
-- | asked: the words the shown answer is for. sel: the highlighted hit (an index into hitKeys), Up / Down move it.
type SearchState =
  { open :: Boolean
  , query :: String
  , seq :: Int
  , loading :: Boolean
  , asked :: String
  , answer :: Maybe Answer
  , error :: Maybe String
  , sel :: Int
  }

noSearch :: SearchState
noSearch = { open: false, query: "", seq: 0, loading: false, asked: "", answer: Nothing, error: Nothing, sel: 0 }

type Seg = { text :: String, hit :: Boolean }

-- | One hit: key is the board's own row key (note:<id>, msg:<id>, todo:<n>, agent:<id>, change:<id>); field is the
-- | field the snippet came from (id, title, label, detail, brief, report, text, ...); marks are [start, length] in it.
type Hit = { key :: String, t :: Number, title :: String, sub :: String, field :: String, text :: String, marks :: Array (Tuple Int Int) }

type Group = { kind :: String, total :: Int, hits :: Array Hit }

type Answer = { groups :: Array Group }

-- | The fewest letters the bridge searches for (bridge/search.mjs QUERY_MIN).
minChars :: Int
minChars = 2

decodeSearch :: Json -> Maybe Answer
decodeSearch j = do
  o <- J.obj j
  pure { groups: A.filter (not <<< null <<< _.hits) (mapMaybe group (J.arr o "groups")) }
  where
  group g = do
    o <- J.obj g
    kind <- J.str o "kind"
    let hits = mapMaybe hit (J.arr o "hits")
    pure { kind, total: max (length hits) (J.intOr (length hits) o "total"), hits }
  hit h = do
    o <- J.obj h
    key <- J.str o "key"
    sn <- J.field o "snippet" >>= J.obj
    pure
      { key
      , t: fromMaybe 0.0 (J.num o "t")
      , title: J.strOr "" o "title"
      , sub: J.strOr "" o "sub"
      , field: J.strOr "" o "field"
      , text: J.strOr "" sn "text"
      , marks: mapMaybe mark (J.arr sn "marks")
      }
  mark m = case toArray m of
    Just [ a, b ] -> Tuple <$> (toNumber a >>= fromNumber) <*> (toNumber b >>= fromNumber)
    _ -> Nothing

-- | A kind's name as a group heading; many: what this board calls its changes ("PRs" or "MRs", the lane's own word).
kindName :: String -> String -> String
kindName many = case _ of
  "chat" -> "Chat"
  "todos" -> "To do"
  "workers" -> "Workers"
  "changes" -> many
  k -> k

-- | "Chat · 3", or "Chat · 20 of 143" when the bridge cut the list.
groupTitle :: String -> Group -> String
groupTitle many g = kindName many g.kind <> " \x00b7 " <> (if g.total > length g.hits then show (length g.hits) <> " of " <> show g.total else show g.total)

-- | What the sheet draws, in screen order: each group's heading, then its hits, numbered across the whole list (the
-- | number is what Up / Down and Enter use).
data ListRow
  = Heading String String
  | Item Int Hit

derive instance Eq ListRow

instance Show ListRow where
  show (Heading k t) = "Heading " <> show k <> " " <> show t
  show (Item i h) = "Item " <> show i <> " " <> show h.key

listOf :: String -> Answer -> Array ListRow
listOf many a = (foldl step { n: 0, rows: [] } a.groups).rows
  where
  step acc g =
    { n: acc.n + length g.hits
    , rows: snoc acc.rows (Heading g.kind (groupTitle many g)) <> mapWithIndex (\i h -> Item (acc.n + i) h) g.hits
    }

-- | Every hit's row key, in screen order.
hitKeys :: Answer -> Array String
hitKeys a = concatMap (map _.key <<< _.hits) a.groups

-- | The highlight moved by d, kept on the list.
moveSel :: Int -> Int -> Int -> Int
moveSel count d at = if count <= 0 then 0 else max 0 (min (count - 1) (at + d))

-- | A snippet cut into plain and marked runs (marks: [start, length] in UTF-16 units, sorted, not overlapping, as the
-- | bridge sends them). A mark past the end is cut to it; one out of order is skipped.
segments :: String -> Array (Tuple Int Int) -> Array Seg
segments text marks =
  let
    len = CU.length text
    plain a b = if b > a then [ { text: CU.slice a b text, hit: false } ] else []
    step acc (Tuple s n) =
      let
        a = max acc.at s
        b = min len (s + n)
      in
        if b <= a then acc
        else { at: b, out: acc.out <> plain acc.at a <> [ { text: CU.slice a b text, hit: true } ] }
    r = foldl step { at: 0, out: [] } marks
  in
    r.out <> plain r.at len

-- | A hit whose words matched its own name (a to-do's number or title, a worker's label, an MR's title): the name with
-- | those words marked (the snippet is the name, or part of it, so its marks move by where it sits). Else the plain name.
titleSegments :: Hit -> Array Seg
titleSegments h = case inTitle h of
  Just at -> segments h.title (map (\(Tuple s n) -> Tuple (s + at) n) h.marks)
  _ -> [ { text: h.title, hit: false } ]

-- | Where a name-field snippet sits in the title, when it does (code review: a cut or reworded name does not, and then
-- | the snippet line shows, so a hit never shows no matched words).
inTitle :: Hit -> Maybe Int
inTitle h = if h.text /= "" && A.elem h.field [ "id", "title", "label" ] then indexOf (Pattern h.text) h.title else Nothing

-- | A refused or failed search, in the sheet's status line.
searchError :: ApiError -> String
searchError = case _ of
  Missing -> "This bridge can't search yet: update it."
  Refused m -> "Search refused: " <> m
  Failed _ m -> "Search failed: " <> m
  Unreachable -> "The bridge did not answer. Try again in a moment."
  BadAnswer -> "The bridge's answer could not be read."
  _ -> "Search failed."

-- | "3 results, newest first", "1 result", or, when a group was cut, "161 results: the newest 20 of each kind. Add a word to narrow it."
resultsLine :: Maybe Answer -> String
resultsLine = case _ of
  Nothing -> ""
  Just a ->
    let
      total = foldl (\n g -> n + g.total) 0 a.groups
      cut = foldl (\b g -> b || g.total > length g.hits) false a.groups
      n = if total == 1 then "1 result" else show total <> " results"
    in
      if cut then n <> ": the newest 20 of each kind. Add a word to narrow it." else if total == 1 then n else n <> ", newest first"

-- | The longest path the relay takes is 1024 characters; the board stays under this.
pathMax :: Int
pathMax = 1000

-- | The route with the words (review 1): every character outside A-Z a-z 0-9 . _ ~ - escaped, as the app's and the
-- | relay's query rule wants (Link.js QUERY_RE, BoardRelay.swift queryRe: encodeURIComponent alone leaves ! ' ( ) *),
-- | and the words cut from the end until the whole path is at most pathMax characters.
queryPath :: String -> String
queryPath q = go (CP.length w)
  where
  w = trim q
  go n =
    let
      p = "../v1/board/search?q=" <> esc (fromMaybe "" (encodeURIComponent (CP.take n w)))
    in
      if CU.length p <= pathMax || n <= 0 then p else go (n - 1)
  esc = replaceAll (Pattern "%2a") (Replacement "%2A") <<< replaceAll (Pattern "!") (Replacement "%21") <<< replaceAll (Pattern "'") (Replacement "%27") <<< replaceAll (Pattern "(") (Replacement "%28") <<< replaceAll (Pattern ")") (Replacement "%29") <<< replaceAll (Pattern "*") (Replacement "%2A")

-- | The header's search button (AC1: the app shows this same board, so it is the app's search button too).
searchButton :: forall w. HH.HTML w Action
searchButton =
  HH.button [ HP.id "search-btn", cls [ "search-btn" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SearchOpen, testId "board.search", HP.title "Search everything (/)", HP.attr (HH.AttrName "aria-label") "Search" ]
    [ SE.svg [ SA.viewBox 0.0 0.0 16.0 16.0, SA.width 16.0, SA.height 16.0, HP.attr (HH.AttrName "aria-hidden") "true" ]
        [ SE.circle [ SA.cx 6.8, SA.cy 6.8, SA.r 4.6, SA.fill (SA.Named "none"), SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.6 ]
        , SE.line [ SA.x1 10.2, SA.y1 10.2, SA.x2 14.2, SA.y2 14.2, SA.stroke (SA.Named "currentColor"), SA.strokeWidth 1.8 ]
        ]
    ] -- #2057: the magnifying glass alone at every width; "Search" is its aria-label and title

-- | many: the board's own word for its changes ("PRs" or "MRs").
type SheetIn = { search :: SearchState, now :: Number, tz :: Number, many :: String }

-- | The sheet: the box, a line saying what is happening, the grouped hits. A tap outside the sheet closes it.
sheet :: forall w. Maybe Camera -> SheetIn -> HH.HTML w Action
sheet camera p =
  HH.div [ cls [ "sheet", "search-sheet" ], testId "board.searchSheet", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") "Search" ]
    [ HH.div [ cls [ "search-backdrop" ], HE.onClick \_ -> SearchClose ] []
    , HH.div [ cls [ "sheet-body", "search-body" ] ]
        [ HH.div [ cls [ "search-top" ] ]
            [ HH.input
                [ HP.id "search-box"
                , cls [ "search-box" ]
                , HP.type_ HP.InputSearch
                , HP.value s.query
                , HP.placeholder "Search everything"
                , HP.autocomplete HP.AutocompleteOff
                , HP.attr (HH.AttrName "enterkeyhint") "search"
                , HP.attr (HH.AttrName "aria-label") ("Search chat, to-dos, agents and " <> p.many)
                , HE.onValueInput SearchInput
                , HE.onKeyDown SearchKey
                , testId "board.searchBox"
                ]
            , beside camera "search" $ HH.button [ cls [ "chip", "search-close" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SearchClose, testId "board.searchClose" ] [ HH.text "Close" ]
            ]
        , HH.p [ cls [ "dim", "search-state" ], testId "board.searchState", HP.attr (HH.AttrName "role") "status" ] (stateLine <> (if CP.length words < minChars then [ HH.span [ cls [ "search-keys-hint" ] ] [ HH.text " Up and down pick a result, Enter opens it, Esc closes." ] ] else []))
        , HH.div [ cls [ "search-list" ], testId "board.searchList" ] (map row rows)
        ]
    ]
  where
  s = p.search
  words = trim s.query
  current = s.asked == words
  rows = if current then maybe [] (listOf p.many) s.answer else []
  count = if current then maybe 0 (length <<< hitKeys) s.answer else 0
  stateLine
    | CP.length words < minChars = [ HH.text ("Type at least 2 letters to search chat, to-dos, agents and " <> p.many <> ".") ]
    | Just e <- s.error = [ HH.text e ]
    | not current = [ HH.text "Searching\x2026" ]
    | count == 0 = [ HH.text ("No matches for \x201c" <> words <> "\x201d. Check the spelling, or try fewer words.") ]
    | otherwise = [ HH.text (resultsLine (if current then s.answer else Nothing)) ]
  row = case _ of
    Heading kind title -> HH.h3 [ cls [ "search-group" ], testId ("board.searchGroup." <> kind) ] [ HH.text title ]
    Item i h ->
      HH.button
        [ cls [ "search-hit", clsIf (i == s.sel) "sel" ]
        , HP.type_ HP.ButtonButton
        , HP.id ("search-hit-" <> show i)
        , HE.onClick \_ -> SearchPick h.key
        , testId ("board.searchHit." <> h.key)
        ]
        [ HH.span [ cls [ "search-hit-head" ] ]
            [ HH.span [ cls [ "search-hit-title" ] ] (map seg (titleSegments h))
            , if h.sub == "" then HH.text "" else HH.span [ cls [ "dim", "search-hit-sub" ] ] [ HH.text h.sub ]
            , if h.t > 0.0 then HH.span [ cls [ "dim", "search-hit-when" ] ] [ HH.text (stamp p.tz p.now h.t) ] else HH.text ""
            ]
        , if isJust (inTitle h) then HH.text ""
          else HH.span [ cls [ "search-hit-text" ] ] ((if fieldWord h.field == "" then [] else [ HH.span [ cls [ "dim", "search-hit-field" ] ] [ HH.text (fieldWord h.field <> ": ") ] ]) <> map seg (segments h.text h.marks))
        ]
  seg x = if x.hit then HH.mark_ [ HH.text x.text ] else HH.text x.text

-- | Where in its row a snippet came from (UI review: a worker's brief or its report), "" for a chat message.
fieldWord :: String -> String
fieldWord = case _ of
  "detail" -> "Detail"
  "why" -> "Why"
  "doneWhen" -> "Done when"
  "steps" -> "Steps"
  "brief" -> "Brief"
  "report" -> "Report"
  "branch" -> "Branch"
  "ref" -> "Number"
  "changeId" -> "Change"
  _ -> ""
