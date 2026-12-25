-- | Story #248: the board's one project picker (the lane bar's "Project" menu). A project is a repo; the picker narrows
-- | To do, Work, PRs/MRs and Plan together. "All" (the default) shows every row; "No project" the rows no repo is found
-- | for, and To do keeps those under every one project too (todoShown, issue #352). The choice is the device's
-- | (Utils/Prefs.js DEVICE_KEYS "project").
-- |
-- | To-do #2622: the menu shows a product once, however its repos are spelled. The bridge serves its list of products
-- | (each a name and its repos); every repo found for a row becomes its product's name here (nameOf), and a to-do whose
-- | group is a product is that product's, whatever repo it links to (he put it there). A repo of no product stays itself,
-- | "app" and "acme/app" as one.
-- |
-- | Why the To do lane's old repo menu listed only two repos: it listed the repos a to-do row names in its own `repo`
-- | field (or its from.repo), and only the CI watcher's "CI red" rows (and issue / plan rows) carry one; a row added in
-- | chat or by the CLI never does. So a row's project here is found from everything it links to, in this order: its own
-- | repo; its change; the story it is on; its worker (an agent's story, change, repo folder, the agent that started it);
-- | then a repo its words name ("owner/repo", "repo#12", a path's folder, or the repo's name as words).
module Component.Projects
  ( Project(..)
  , parseProject
  , projectPref
  , Ctx
  , ctxOf
  , nameOf
  , labelOf
  , knownRepos
  , changeProject
  , storyProject
  , agentProject
  , todoProject
  , textProject
  , inProject
  , todoShown
  , narrowed
  , Entry
  , entries
  , scopeWords
  ) where

import Prelude

import Bridge.Types.Agent (Agent)
import Bridge.Types.Change (Change)
import Bridge.Types.Story (StoriesPage)
import Bridge.Types.Todo (Product, Todo)
import Component.PlanHelpers (StoryTag)
import Control.Alt ((<|>))
import Data.Array (any, catMaybes, concatMap, cons, filter, find, foldl, head, last, length, nubByEq, sortBy)
import Data.Foldable (minimumBy)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, split, toLower)
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..), fst, snd)

data Project = AllProjects | NoProject | OneProject String

derive instance Eq Project

instance Show Project where
  show = case _ of
    AllProjects -> "AllProjects"
    NoProject -> "NoProject"
    OneProject r -> "OneProject " <> show r

-- | The saved pref: nothing → All, "@none" → No project, else the repo.
parseProject :: Maybe String -> Project
parseProject = case _ of
  Nothing -> AllProjects
  Just "" -> AllProjects
  Just "@none" -> NoProject
  Just r -> OneProject r

projectPref :: Project -> Maybe String
projectPref = case _ of
  AllProjects -> Nothing
  NoProject -> Just "@none"
  OneProject r -> Just r

-- | What a row's project is read from: the repos the board knows by full name (changes, stories, to-dos' own), each
-- | change's repo by id, the agents by id (and aka), and the story each to-do or agent is on (PlanHelpers.storyTags).
type Ctx =
  { known :: Array String
  , changes :: Map String String
  , agents :: Map String Agent
  , tags :: Map String StoryTag
  , products :: Array Product
  }

ctxOf :: Array Product -> Array Todo -> Array Agent -> Array Change -> Maybe StoriesPage -> Map String StoryTag -> Ctx
ctxOf products todos agents changes page tags =
  { known: oneSpelling (knownRepos todos changes page <> concatMap _.repos products)
  , changes: M.fromFoldable (catMaybes (map (\c -> Tuple c.id <$> changeProject c) changes))
  , agents: foldl (\m a -> let m1 = M.insert a.id a m in maybe m1 (\k -> M.insert k a m1) a.aka) M.empty agents
  , tags
  , products
  }

-- | A repo known in full ("acme/app") and by its bare name ("app") too: the full name only.
oneSpelling :: Array String -> Array String
oneSpelling rs = filter (\r -> CU.contains (Pattern "/") r || not (any (\x -> x /= r && CU.contains (Pattern "/") x && toLower (shortOf x) == toLower r) rs)) (nubByEq (\a b -> toLower a == toLower b) rs)

-- | Every repo named in full: the changes', the stories' (and the watcher's list), the to-dos' own. One spelling each.
knownRepos :: Array Todo -> Array Change -> Maybe StoriesPage -> Array String
knownRepos todos changes page =
  nubByEq (\a b -> toLower a == toLower b)
    ( catMaybes (map changeProject changes)
        <> maybe [] (\pg -> map _.repo pg.repos <> catMaybes (map storyProject pg.stories)) page
        <> catMaybes (map (\t -> t.repo <|> (t.from >>= _.repo)) todos)
    )

-- | "owner/repo#12" or "group/repo!3" → "owner/repo".
refRepo :: String -> Maybe String
refRepo ref =
  let
    base = fromMaybe ref (head (split (Pattern "!") (fromMaybe ref (head (split (Pattern "#") ref)))))
  in
    if base /= ref && CU.contains (Pattern "/") base then Just base else Nothing

changeProject :: Change -> Maybe String
changeProject c = nonEmpty c.repo <|> refRepo c.id <|> refRepo c.ref

storyProject :: forall r. { ref :: String | r } -> Maybe String
storyProject s = refRepo s.ref

nonEmpty :: Maybe String -> Maybe String
nonEmpty = case _ of
  Just "" -> Nothing
  x -> x

-- | The known spelling of a repo, named in full or by its bare name (or as it is).
canon :: Ctx -> String -> String
canon ctx r = fromMaybe (byFolder ctx r) (find (\k -> toLower k == toLower r) ctx.known)

-- | What the menu calls a repo (or a product, or a saved choice): its product's name, else the repo as known. A bare name
-- | is a product's only when no other product has a repo of that name (the bridge's rule too: bridge/todo-product.mjs).
nameOf :: Ctx -> String -> String
nameOf ctx r = fromMaybe repo (productNamed ctx r <|> exact r <|> exact repo <|> near)
  where
  repo = canon ctx r
  same a b = toLower a == toLower b
  bare x = not (CU.contains (Pattern "/") x)
  exact x = _.name <$> find (\p -> any (same x) p.repos) ctx.products
  near = case filter (\p -> any (\x -> same (shortOf x) (shortOf r) && (bare x || bare r)) p.repos) ctx.products of
    [ p ] -> Just p.name
    _ -> Nothing

-- | The words for it: its product's name, else the repo's own name.
labelOf :: Ctx -> String -> String
labelOf ctx r = let n = nameOf ctx r in fromMaybe (shortOf n) (productNamed ctx n)

-- | The product of this name, as the list spells it.
productNamed :: Ctx -> String -> Maybe String
productNamed ctx n = _.name <$> find (\p -> toLower p.name == toLower n) ctx.products

-- | The last part of a repo's name.
shortOf :: String -> String
shortOf r = fromMaybe r (last (split (Pattern "/") r))

-- | The known repos whose own name is the only one of its kind (so "sky-lark" names one repo).
uniqueNames :: Ctx -> Array (Tuple String String)
uniqueNames ctx =
  let
    names = map (\r -> Tuple (toLower (shortOf r)) r) ctx.known
  in
    filter (\(Tuple n _) -> length (filter (\x -> fst x == n) names) == 1) names

-- | A repo folder's name (an agent's checkout) → the known repo of that name, else the folder itself.
byFolder :: Ctx -> String -> String
byFolder ctx f = maybe f snd (find (\x -> fst x == toLower f) (uniqueNames ctx))

agentProject :: Ctx -> Agent -> Maybe String
agentProject ctx = go 3
  where
  go :: Int -> Agent -> Maybe String
  go n a =
    (tagOf ("agent:" <> a.id) <|> (a.aka >>= \k -> tagOf ("agent:" <> k))) -- the story it is on first, so Work and Plan agree

      <|> (a.change >>= \c -> M.lookup c ctx.changes)
      <|> (nonEmpty a.repo <#> byFolder ctx)
      <|> (if n > 0 then a.parent >>= \p -> M.lookup p ctx.agents >>= go (n - 1) else Nothing)
      <|> textProject ctx (joinWith "\n" (catMaybes [ Just a.label, a.worktree, a.cmd, Just a.brief ]))
  tagOf k = M.lookup k ctx.tags >>= storyProject

todoProject :: Ctx -> Todo -> Maybe String
todoProject ctx t =
  (t.group >>= productNamed ctx) -- to-do #2622: his own word, or the bridge's when it made the row

    <|> (nonEmpty t.repo <#> canon ctx)
    <|> (t.from >>= \f -> nonEmpty f.repo <#> canon ctx)
    <|> (t.change >>= \c -> M.lookup c ctx.changes)
    <|> (t.from >>= _.change >>= \c -> M.lookup c ctx.changes)
    <|> (head (catMaybes (map (\c -> M.lookup c ctx.changes) t.closesOnChanges)))
    <|> (M.lookup ("todo:" <> show t.id) ctx.tags >>= storyProject)
    <|> (t.work >>= \w -> M.lookup w.agent ctx.agents >>= agentProject ctx)
    <|> (t.from >>= _.agent >>= \a -> M.lookup a ctx.agents >>= agentProject ctx)
    <|> textProject ctx (joinWith "\n" (catMaybes [ Just t.title, t.detail, t.why ] <> t.steps))

-- | A repo the words name, tried in this order: in full ("acme/app"), as a reference ("app#12"), as a path's folder
-- | ("/app/" or the worktree folder "/app-wt/"), as words ("App", "Sky Lark iPad"; names of four letters or more).
-- | The first place in the text wins; at one place, the longer name.
textProject :: Ctx -> String -> Maybe String
textProject ctx s =
  let
    low = toLower s
    names = uniqueNames ctx
    full = earliest (map (\r -> Tuple (findAt low (toLower r) (const true)) r) ctx.known)
    ref = earliest (map (\(Tuple n r) -> Tuple (findAt low (n <> "#") (\i -> isDigit (CU.charAt i low))) r) names)
    path = earliest (concatMap (\(Tuple n r) -> [ Tuple (findAt low ("/" <> n <> "/") (const true)) r, Tuple (findAt low ("/" <> n <> "-wt/") (const true)) r ]) names)
    named = map (\p -> Tuple (toLower p.name) p.name) ctx.products -- a product by its own name
    words = earliest (map (\(Tuple n r) -> Tuple (findAt low (replaceAll (Pattern "-") (Replacement " ") n) (\i -> not (nameChar (CU.charAt i low)))) r) (filter (\x -> CU.length (fst x) >= 4) (named <> names)))
  in
    full <|> ref <|> path <|> words
  where
  -- the first place `needle` starts in `hay` with no name letter just before it, and `after` true of the place after it
  findAt :: String -> String -> (Int -> Boolean) -> Maybe Int
  findAt hay needle after = loop 0
    where
    loop from = case CU.indexOf' (Pattern needle) from hay of
      Nothing -> Nothing
      Just i ->
        let
          before = if i == 0 then true else not (nameChar (CU.charAt (i - 1) hay)) || CU.take 1 needle == "/"
        in
          if before && after (i + CU.length needle) then Just i else loop (i + 1)

  earliest :: Array (Tuple (Maybe Int) String) -> Maybe String
  earliest xs =
    let
      hits = catMaybes (map (\(Tuple i r) -> (\n -> Tuple n r) <$> i) xs)
    in
      snd <$> minimumBy (\(Tuple a r1) (Tuple b r2) -> compare a b <> compare (CU.length r2) (CU.length r1)) hits
  isDigit = maybe false (\c -> c >= '0' && c <= '9')
  nameChar = maybe false (\c -> (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '-' || c == '_' || (c >= 'A' && c <= 'Z'))

inProject :: Ctx -> Project -> Maybe String -> Boolean
inProject ctx p mr = case p of
  AllProjects -> true
  NoProject -> mr == Nothing
  OneProject r -> maybe false (\x -> toLower (nameOf ctx x) == toLower (nameOf ctx r)) mr

-- | Whether a to-do shows in the To do lane under the picked project (issue #352). A row no repo is found for (a chat
-- | or CLI row that names no repo, change, story or worker: "Make a UAT ticket for DevOps") belongs to no project, so a
-- | one-project view keeps it too: it was hidden from every tab while a project was picked, and Needs you looked empty.
-- | Agents, changes and the plan still narrow by inProject.
todoShown :: Ctx -> Project -> Maybe String -> Boolean
todoShown ctx p mr = case p of
  OneProject _ | mr == Nothing -> true
  _ -> inProject ctx p mr

narrowed :: Project -> Boolean
narrowed = (_ /= AllProjects)

-- | One menu entry: the value the select sends, its words, and in full (its tooltip: the repo, or a
-- | product's repos).
type Entry = { value :: String, label :: String, full :: String }

-- | The menu: All, every product or repo that has a to-do, a worker, a change or a story, once each (by name; a repo's
-- | owner only where two share a name), then No project. The chosen repo stays listed when nothing names it now.
entries :: Ctx -> Project -> Array (Maybe String) -> Array Entry
entries ctx p found =
  let
    repos = nubByEq (\a b -> toLower a == toLower b)
      ( map (nameOf ctx)
          ( catMaybes found <>
              ( case p of
                  OneProject r -> [ r ]
                  _ -> []
              )
          )
      )
    short r = fromMaybe (shortOf r) (productNamed ctx r)
    full r = maybe r (\x -> x.name <> ": " <> joinWith ", " x.repos) (find (\x -> toLower x.name == toLower r) ctx.products)
    sorted = sortBy (\a b -> compare (toLower (short a)) (toLower (short b)) <> compare (toLower a) (toLower b)) repos
    clash r = length (filter (\x -> toLower (short x) == toLower (short r)) repos) > 1
  in
    cons { value: "", label: "All projects", full: "Every project" }
      (map (\r -> { value: r, label: if clash r then r else short r, full: full r }) sorted)
      <> [ { value: "@none", label: "No project", full: "Rows no repo is found for" } ]

-- | The chosen project as words after a noun, for an empty panel: "in app", "without a project"; Nothing under All.
scopeWords :: Ctx -> Project -> Maybe String
scopeWords ctx = case _ of
  AllProjects -> Nothing
  NoProject -> Just "without a project"
  OneProject r -> Just ("in " <> labelOf ctx r)
