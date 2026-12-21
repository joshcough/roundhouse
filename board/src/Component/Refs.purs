-- | References drawn as links (Utils.Refs cuts the text): `#58` opens the To do lane on to-do 58 (its tab, Done and
-- | Catch up included, scrolled to and flashed: Board.jump), `!69` the MRs lane on that merge request. Only numbers that
-- | are on this board link; any other reads "not on this board" on hover (it may be another bridge's number). Before the
-- | lists have loaded a reference is plain text. A message id ("msg #78") is always plain text. A link's hover names its
-- | target, so a `#n` that was meant as something else shows what it opens before the click.
module Component.Refs
  ( RefCtx
  , noRefs
  , refCtx
  , msgRefs
  , refsHtml
  , refChips
  , target
  , Target(..)
  ) where

import Prelude

import Bridge.Types.Change (Change)
import Bridge.Types.Todo (Todo)
import CSS.Class (cls)
import Component.Action (Action(..))
import Component.View (testId)
import Data.Array (concatMap, filter, find, mapMaybe, nub, nubByEq, null)
import Data.Maybe (Maybe(..), isJust)
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Links as Links
import Utils.Refs (Piece(..), isRef, pieces)

type RefCtx =
  { todosLoaded :: Boolean
  , changesLoaded :: Boolean
  , todo :: Int -> Maybe String -- its title
  , mr :: Int -> Maybe { id :: String, title :: String } -- the one change with that ref (none when several repos have it)
  , hashMsg :: Boolean -- to-do #2015: in this text a `#n` is one of his messages (the bridge's away note), not a to-do
  }

noRefs :: RefCtx
noRefs = { todosLoaded: false, changesLoaded: false, todo: const Nothing, mr: const Nothing, hashMsg: false }

refCtx :: Boolean -> Array Todo -> Boolean -> Array Change -> RefCtx
refCtx todosLoaded todos changesLoaded changes =
  { todosLoaded
  , changesLoaded
  , todo: \n -> _.title <$> find (\t -> t.id == n) todos
  , mr: \n -> case filter (\c -> c.ref == "!" <> show n) changes of
      [ c ] -> Just { id: c.id, title: c.title }
      _ -> Nothing
  , hashMsg: false
  }

-- | To-do #2015: the same, for a text whose `#n` are his messages (ChatHelpers.isAwayNote): each links to that message.
msgRefs :: RefCtx -> RefCtx
msgRefs c = c { hashMsg = true }

data Target = ToTodo Int String | ToMsg Int | ToMr String String | Missing String | Plain

derive instance Eq Target

instance Show Target where
  show = case _ of
    ToTodo n t -> "ToTodo " <> show n <> " " <> show t
    ToMsg n -> "ToMsg " <> show n
    ToMr i t -> "ToMr " <> show i <> " " <> show t
    Missing r -> "Missing " <> show r
    Plain -> "Plain"

-- | What one piece becomes: a link, "not on this board", or plain text.
target :: RefCtx -> Piece -> Target
target ctx = case _ of
  Todo n _ | ctx.hashMsg -> ToMsg n
  Todo n raw -> case ctx.todo n of
    Just t -> ToTodo n t
    Nothing -> if ctx.todosLoaded then Missing raw else Plain
  Mr n raw -> case ctx.mr n of
    Just c -> ToMr c.id c.title
    Nothing -> if ctx.changesLoaded then Missing raw else Plain
  _ -> Plain

-- | Web addresses first (Utils.Links: a link in a new tab), then the references in the rest: a `#5` inside an address
-- | is part of the address.
refsHtml :: forall w. RefCtx -> String -> Array (HH.HTML w Action)
refsHtml ctx s = Links.cut s >>= \l -> case l.href of
  Just u -> [ webLink u l.text ]
  Nothing -> map one (pieces l.text)
  where
  one p = case p of
    Txt t -> HH.text t
    Todo _ raw -> draw raw (target ctx p)
    Mr _ raw -> draw raw (target ctx p)
    Msg _ raw -> HH.text raw
  draw raw = case _ of
    ToTodo n t -> link ("todo:" <> show n) ("ai.ref.todo." <> show n) ("To-do #" <> show n <> ": " <> t) raw
    ToMsg n -> link ("msg:" <> show n) ("ai.ref.msg." <> show n) ("Your message #" <> show n <> ": show it in Chat") raw
    ToMr cid t -> link ("change:" <> cid) ("ai.ref.mr." <> cid) (raw <> ": " <> t) raw
    Missing r -> HH.span [ cls [ "ref", "missing" ], HP.title "not on this board", testId ("ai.ref.missing." <> r) ] [ HH.text r ]
    Plain -> HH.text raw
  link to tid tip raw = HH.button [ cls [ "ref" ], HP.type_ HP.ButtonButton, HP.title tip, HE.onClick \_ -> Jump to, testId tid ] [ HH.text raw ]

webLink :: forall w i. String -> String -> HH.HTML w i
webLink u t = HH.a [ HP.href u, HP.target "_blank", HP.rel "noopener noreferrer" ] [ HH.text t ]

-- | The references and web addresses of a text that is drawn inside a button (a row's title): links beside it, never
-- | inside it (a button in a button is not allowed). Each once; none: nothing. An address shows as its host ("github.com
-- | ↗"), the whole address on hover.
refChips :: forall w. RefCtx -> String -> Array (HH.HTML w Action)
refChips ctx s =
  let
    parts = Links.cut s
    rs = nubByEq (\a b -> a == b) (filter isRef (parts >>= \l -> if isJust l.href then [] else pieces l.text))
    drawn = concatMap (\p -> if target ctx p == Plain then [] else refsHtml ctx (raw p)) rs
    webs = nub (mapMaybe _.href parts) <#> \u -> HH.a [ cls [ "ref-link" ], HP.href u, HP.target "_blank", HP.rel "noopener noreferrer", HP.title u, testId "ai.ref.link" ] [ HH.text (Links.host u <> " ↗") ]
  in
    if null drawn && null webs then [] else [ HH.span [ cls [ "ref-chips" ] ] (drawn <> webs) ]
  where
  raw = case _ of
    Todo _ r -> r
    Mr _ r -> r
    Msg _ r -> r
    Txt t -> t
