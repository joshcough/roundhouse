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
  , Words
  , Said
  , ctxOf
  , withKnown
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
  , Rows
  , Found
  , nothingFound
  , found
  ) where

import Prelude

import Bridge.Types.Agent (Agent)
import Bridge.Types.Change (Change)
import Bridge.Types.Story (StoriesPage)
import Bridge.Types.Todo (Product, Todo)
import Component.PlanHelpers (StoryTag, storyTags)
import Control.Alt ((<|>))
import Data.Array (any, catMaybes, concatMap, cons, filter, find, foldl, head, last, length, nub, nubByEq, sortBy)
import Data.Foldable (minimumBy)
import Data.Map (Map)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.String (Pattern(..), Replacement(..), joinWith, replaceAll, split, toLower)
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..), fst, snd)
import Utils.Same (same)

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
-- | words: what the known repos and products are looked for as (made once here, not for every row); said: what each row's
-- | own words named the last time they were read (to-do #3125; by "todo:12" / "agent:w1"); named: nameOf's answers for the
-- | repos found (one not in it is worked out).
type Ctx =
  { known :: Array String
  , words :: Words
  , said :: Map String Said
  , named :: Map String String
  , changes :: Map String String
  , agents :: Map String Agent
  , tags :: Map String StoryTag
  , products :: Array Product
  }

-- | The names `textProject` looks for, in small letters, each with what it names. full: every known repo; own: the repos
-- | whose own name is the only one of its kind (so "sky-lark" names one repo); spoken: a product's or repo's name as
-- | words, four letters or more.
type Words =
  { full :: Array (Tuple String String)
  , own :: Array (Tuple String String)
  , spoken :: Array (Tuple String String)
  }

-- | A row's words and the repo they name.
type Said = { text :: String, repo :: Maybe String }

ctxOf :: Array Product -> Array Todo -> Array Agent -> Array Change -> Maybe StoriesPage -> Map String StoryTag -> Ctx
ctxOf products todos agents changes page tags =
  let
    known = oneSpelling (knownRepos todos changes page <> concatMap _.repos products)
  in
    { known
    , words: wordsOf products known
    , said: M.empty
    , named: M.empty
    , changes: M.fromFoldable (catMaybes (map (\c -> Tuple c.id <$> changeProject c) changes))
    , agents: foldl (\m a -> let m1 = M.insert a.id a m in maybe m1 (\k -> M.insert k a m1) a.aka) M.empty agents
    , tags
    , products
    }

-- | The same rows, read with these repos.
withKnown :: Array String -> Ctx -> Ctx
withKnown known ctx = ctx { known = known, words = wordsOf ctx.products known, said = M.empty, named = M.empty }

wordsOf :: Array Product -> Array String -> Words
wordsOf products known =
  let
    names = map (\r -> Tuple (toLower (shortOf r)) r) known
    times = foldl (\m (Tuple n _) -> M.insertWith (+) n 1 m) M.empty names
    own = filter (\(Tuple n _) -> M.lookup n times == Just 1) names
    named = map (\p -> Tuple (toLower p.name) p.name) products -- a product by its own name
  in
    { full: map (\r -> Tuple (toLower r) r) known
    , own
    , spoken: map (\(Tuple n r) -> Tuple (replaceAll (Pattern "-") (Replacement " ") n) r) (filter (\x -> CU.length (fst x) >= 4) (named <> own))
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
canon ctx r = fromMaybe (byFolder ctx r) (snd <$> find (\k -> fst k == toLower r) ctx.words.full)

-- | What the menu calls a repo (or a product, or a saved choice): its product's name, else the repo as known. A bare name
-- | is a product's only when no other product has a repo of that name (the bridge's rule too: bridge/todo-product.mjs).
nameOf :: Ctx -> String -> String
nameOf ctx r = case M.lookup r ctx.named of
  Just n -> n
  Nothing -> fromMaybe repo (productNamed ctx r <|> exact r <|> exact repo <|> near)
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

-- | A repo folder's name (an agent's checkout) → the known repo of that name, else the folder itself.
byFolder :: Ctx -> String -> String
byFolder ctx f = maybe f snd (find (\x -> fst x == toLower f) ctx.words.own)

agentProject :: Ctx -> Agent -> Maybe String
agentProject ctx = go 3
  where
  go :: Int -> Agent -> Maybe String
  go n a =
    ( (tagOf ("agent:" <> a.id) <|> (a.aka >>= \k -> tagOf ("agent:" <> k))) -- the story it is on first, so Work and Plan agree

        <|> (a.change >>= \c -> M.lookup c ctx.changes)
        <|> (nonEmpty a.repo <#> byFolder ctx)
        <|> (if n > 0 then a.parent >>= \p -> M.lookup p ctx.agents >>= go (n - 1) else Nothing)
    )
      `orElse` \_ -> saidOf ctx (agentKey a) (agentWords a)
  tagOf k = M.lookup k ctx.tags >>= storyProject

todoProject :: Ctx -> Todo -> Maybe String
todoProject ctx t =
  ( (t.group >>= productNamed ctx) -- to-do #2622: his own word, or the bridge's when it made the row

      <|> (nonEmpty t.repo <#> canon ctx)
      <|> (t.from >>= \f -> nonEmpty f.repo <#> canon ctx)
      <|> (t.change >>= \c -> M.lookup c ctx.changes)
      <|> (t.from >>= _.change >>= \c -> M.lookup c ctx.changes)
      <|> (head (catMaybes (map (\c -> M.lookup c ctx.changes) t.closesOnChanges)))
      <|> (M.lookup ("todo:" <> show t.id) ctx.tags >>= storyProject)
      <|> (t.work >>= \w -> M.lookup w.agent ctx.agents >>= agentProject ctx)
      <|> (t.from >>= _.agent >>= \a -> M.lookup a ctx.agents >>= agentProject ctx)
  )
    `orElse` \_ -> saidOf ctx (todoKey t) (todoWords t)

-- | The second only when the first found nothing (`<|>` works both out: reading a row's words is the slow part).
orElse :: forall a. Maybe a -> (Unit -> Maybe a) -> Maybe a
orElse a b = if isJust a then a else b unit

agentKey :: Agent -> String
agentKey a = "agent:" <> a.id

todoKey :: Todo -> String
todoKey t = "todo:" <> show t.id

-- | The words of a row that may name a repo.
agentWords :: Agent -> String
agentWords a = joinWith "\n" (catMaybes [ Just a.label, a.worktree, a.cmd, Just a.brief ])

todoWords :: Todo -> String
todoWords t = joinWith "\n" (catMaybes [ Just t.title, t.detail, t.why ] <> t.steps)

-- | What this row's words name: as read before while they are the same words, else read now.
saidOf :: Ctx -> String -> String -> Maybe String
saidOf ctx key text = case M.lookup key ctx.said of
  Just x | x.text == text -> x.repo
  _ -> textProject ctx text

-- | A repo the words name, tried in this order: in full ("acme/app"), as a reference ("app#12"), as a path's folder
-- | ("/app/" or the worktree folder "/app-wt/"), as words ("App", "Sky Lark iPad"; names of four letters or more).
-- | The first place in the text wins; at one place, the longer name.
textProject :: Ctx -> String -> Maybe String
textProject ctx s =
  let
    low = toLower s
    full = earliest (map (\(Tuple n r) -> Tuple (findAt low n (const true)) r) ctx.words.full)
    ref _ = earliest (map (\(Tuple n r) -> Tuple (findAt low (n <> "#") (\i -> isDigit (CU.charAt i low))) r) ctx.words.own)
    path _ = earliest (concatMap (\(Tuple n r) -> [ Tuple (findAt low ("/" <> n <> "/") (const true)) r, Tuple (findAt low ("/" <> n <> "-wt/") (const true)) r ]) ctx.words.own)
    words _ = earliest (map (\(Tuple n r) -> Tuple (findAt low n (\i -> not (nameChar (CU.charAt i low)))) r) ctx.words.spoken)
  in
    full `orElse` ref `orElse` path `orElse` words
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
inProject ctx = case _ of
  AllProjects -> const true
  NoProject -> isNothing
  OneProject r -> let want = toLower (nameOf ctx r) in maybe false (\x -> toLower (nameOf ctx x) == want)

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
entries ctx p repo =
  let
    repos = nubByEq (\a b -> toLower a == toLower b)
      ( map (nameOf ctx)
          ( catMaybes repo <>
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

-- | What the projects are found from: the lists as the board holds them.
type Rows =
  { products :: Array Product
  , todos :: Array Todo
  , agents :: Array Agent
  , changes :: Array Change
  , page :: Maybe StoriesPage
  }

-- | To-do #3125: every row's project, kept in the board's state beside the lists it was found from. The lanes, the counts
-- | and the menu all read it; it was worked out for every row, several times over, at every drawing. byLinks: what a
-- | to-do's project is called without its group. repos: every project a to-do, a worker, a change or a story is in, once
-- | each as found (the menu's). reads: how many times a row's words were read for it (the tests count it).
type Found =
  { from :: Rows
  , ctx :: Ctx
  , todos :: Array { row :: Todo, repo :: Maybe String, byLinks :: Maybe String }
  , agents :: Array { row :: Agent, repo :: Maybe String }
  , repos :: Array (Maybe String)
  , reads :: Int
  }

nothingFound :: Found
nothingFound =
  { from: { products: [], todos: [], agents: [], changes: [], page: Nothing }
  , ctx: ctxOf [] [] [] [] Nothing M.empty
  , todos: []
  , agents: []
  , repos: []
  , reads: 0
  }

-- | The projects of these rows, from the ones found before: the same answer while every list is the very same one; else a
-- | row's words are read again only when they changed, or the names looked for did. Only the rows listed now are kept.
found :: Rows -> Found -> Found
found rows old
  | same rows.products old.from.products && same rows.todos old.from.todos && same rows.agents old.from.agents && same rows.changes old.from.changes && same rows.page old.from.page = old
  | otherwise =
      let
        ctx0 = ctxOf rows.products rows.todos rows.agents rows.changes rows.page (storyTags rows.page)
        before = if ctx0.words == old.ctx.words then old.ctx.said else M.empty
        read acc (Tuple key text) = case M.lookup key before of
          Just x | x.text == text -> acc { said = M.insert key x acc.said }
          _ -> { said: M.insert key { text, repo: textProject ctx0 text } acc.said, reads: acc.reads + 1 }
        r = foldl read { said: M.empty, reads: old.reads } (map (\a -> Tuple (agentKey a) (agentWords a)) rows.agents <> map (\t -> Tuple (todoKey t) (todoWords t)) rows.todos)
        ctx1 = ctx0 { said = r.said }
        linked = map (\t -> let byLinks = todoProject ctx1 (t { group = Nothing }) in { row: t, repo: (t.group >>= productNamed ctx1) <|> byLinks, byLinks }) rows.todos
        agents = map (\a -> { row: a, repo: agentProject ctx1 a }) rows.agents
        repos = nub (map _.repo linked <> map _.repo agents <> map changeProject rows.changes <> maybe [] (\pg -> map storyProject pg.stories) rows.page)
        ctx = ctx1 { named = M.fromFoldable (map (\x -> Tuple x (nameOf ctx1 x)) (catMaybes (repos <> nub (map _.byLinks linked)))) }
        labels = M.fromFoldable (map (\x -> Tuple x (labelOf ctx x)) (catMaybes (nub (map _.byLinks linked))))
      in
        { from: rows
        , ctx
        , todos: map (\t -> t { byLinks = t.byLinks >>= \x -> M.lookup x labels }) linked
        , agents
        , repos
        , reads: r.reads
        }
