-- | References drawn as links (Utils.Refs cuts the text): `#58` opens the To do lane on to-do 58 (its tab, Done and
-- | Catch up included, scrolled to and flashed: Board.jump), `!69` the MRs lane on that merge request. Only numbers that
-- | are on this board link; any other reads "not on this board" on hover (it may be another bridge's number). Before the
-- | lists have loaded a reference is plain text. A message id ("msg #78") is always plain text. A link's hover names its
-- | target, so a `#n` that was meant as something else shows what it opens before the click.
module Component.Refs
  ( RefCtx
  , noRefs
  , refCtx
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
import Data.Array (concatMap, filter, find, length, nubByEq, null)
import Data.Maybe (Maybe(..))
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Utils.Refs (Piece(..), isRef, pieces)

type RefCtx =
  { todosLoaded :: Boolean
  , changesLoaded :: Boolean
  , todo :: Int -> Maybe String -- its title
  , mr :: Int -> Maybe { id :: String, title :: String } -- the one change with that ref (none when several repos have it)
  }

noRefs :: RefCtx
noRefs = { todosLoaded: false, changesLoaded: false, todo: const Nothing, mr: const Nothing }

refCtx :: Boolean -> Array Todo -> Boolean -> Array Change -> RefCtx
refCtx todosLoaded todos changesLoaded changes =
  { todosLoaded
  , changesLoaded
  , todo: \n -> _.title <$> find (\t -> t.id == n) todos
  , mr: \n -> case filter (\c -> c.ref == "!" <> show n) changes of
      [ c ] -> Just { id: c.id, title: c.title }
      _ -> Nothing
  }

data Target = ToTodo Int String | ToMr String String | Missing String | Plain

derive instance Eq Target

instance Show Target where
  show = case _ of
    ToTodo n t -> "ToTodo " <> show n <> " " <> show t
    ToMr i t -> "ToMr " <> show i <> " " <> show t
    Missing r -> "Missing " <> show r
    Plain -> "Plain"

-- | What one piece becomes: a link, "not on this board", or plain text.
target :: RefCtx -> Piece -> Target
target ctx = case _ of
  Todo n raw -> case ctx.todo n of
    Just t -> ToTodo n t
    Nothing -> if ctx.todosLoaded then Missing raw else Plain
  Mr n raw -> case ctx.mr n of
    Just c -> ToMr c.id c.title
    Nothing -> if ctx.changesLoaded then Missing raw else Plain
  _ -> Plain

refsHtml :: forall w. RefCtx -> String -> Array (HH.HTML w Action)
refsHtml ctx s = map one (pieces s)
  where
  one p = case p of
    Txt t -> HH.text t
    Todo _ raw -> draw raw (target ctx p)
    Mr _ raw -> draw raw (target ctx p)
    Msg _ raw -> HH.text raw
  draw raw = case _ of
    ToTodo n t -> link ("todo:" <> show n) ("ai.ref.todo." <> show n) ("To-do #" <> show n <> ": " <> t) raw
    ToMr cid t -> link ("change:" <> cid) ("ai.ref.mr." <> cid) (raw <> ": " <> t) raw
    Missing r -> HH.span [ cls [ "ref", "missing" ], HP.title "not on this board", testId ("ai.ref.missing." <> r) ] [ HH.text r ]
    Plain -> HH.text raw
  link to tid tip raw = HH.button [ cls [ "ref" ], HP.type_ HP.ButtonButton, HP.title tip, HE.onClick \_ -> Jump to, testId tid ] [ HH.text raw ]

-- | The references of a text that is drawn inside a button (a row's title): links beside it, never inside it (a button
-- | in a button is not allowed). Each reference once; none: nothing.
refChips :: forall w. RefCtx -> String -> Array (HH.HTML w Action)
refChips ctx s =
  let
    rs = nubByEq (\a b -> a == b) (filter isRef (pieces s))
    drawn = concatMap (\p -> if target ctx p == Plain then [] else refsHtml ctx (raw p)) rs
  in
    if null drawn || length rs == 0 then [] else [ HH.span [ cls [ "ref-chips" ] ] drawn ]
  where
  raw = case _ of
    Todo _ r -> r
    Mr _ r -> r
    Msg _ r -> r
    Txt t -> t
