-- | GET /v1/changes (bridge/changes.mjs changesView): the rows as stored, with the bridge's role, Fix it, pins and
-- | auto-fix. Thin bridge M4: the board makes the tree itself (the order, `depth` the indent, kids, orphan, retarget,
-- | look) with the shared views/changes.mjs (by FFI, Change.js); the served tree fields are left for the bridge's other
-- | clients (the CLI's --change-list, termboard, the legacy Swift panels).
module Bridge.Types.Change where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (Many, arr, bool, boolOr, field, int, intOr, many, num, obj, str, strOr, strs)

-- | Thin bridge M4 (views/changes.mjs changesDrawn, by FFI): the served rows in the order drawn, each with the tree's
-- | fields made by the board (a served row's own depth, kids, orphan, then, retarget and look are not read).
foreign import changesTreeJson :: Array Json -> Array Json

type Change =
  { id :: String
  , title :: String
  , state :: String
  , ref :: String
  , repo :: Maybe String
  , url :: Maybe String
  , target :: Maybe String
  , source :: Maybe String -- story #322: the branch the change is from (its Changes button reads it against target)
  , pipeline :: Maybe String
  , conflicts :: Boolean
  , approvals :: Maybe { have :: Int, need :: Maybe Int }
  , comments :: Maybe { open :: Int, total :: Int }
  , agentLabel :: Maybe String
  , depth :: Int
  , orphan :: Maybe String
  , retarget :: Maybe (Maybe String)
  , look :: Array String
  , endedAt :: Maybe Number
  -- | #1997: mine (his or his agents'), review (he is asked to review it), watch (open in a repo he watches). An older
  -- | bridge serves none: mine.
  , role :: String
  , author :: Maybe String
  -- | #1998: on a row a filter matches that a pin keeps: why it is still here (wait, agent, keep, stack, kids) and which
  -- | filter matched (repo, age). kids: the ids drawn under it.
  , pin :: Maybe String
  , filtered :: Maybe String
  , kids :: Array String
  -- | "Fix it" (#2006; to-do #195): the one chat message the bridge decided for this row (bridge/changes.mjs changeFix).
  -- | None served: no button. The board builds no message of its own.
  , fix :: Maybe String
  -- | Auto-fix (story #327, bridge/autofix.mjs): on his own live rows, the repo key the switch takes; while a fix row is
  -- | queued or running, or auto-fix gave up, its state, try number and to-do. None served: no chip.
  , autofixRepo :: Maybe String
  , autofix :: Maybe AutofixRow
  }

type AutofixRow = { state :: String, n :: Int, max :: Int, todo :: Int }

-- | The top-level `autofix` of GET /v1/changes: the repos it is on for (served once a row of his or a switch exists).
type Autofix = { max :: Int, repos :: Array String }

-- | reviewName: the coordinator's words for the "To review" header (names.review), if it set any.
-- | hidden (#1998): how many the filters keep out, by reason (counts only; zero when the bridge serves none).
-- | names: the coordinator's words for one and many (--changes-names), when it set them (to-do #195: the board says them).
type ChangesPage = { last :: Int, unchanged :: Boolean, checkedAt :: Maybe Number, changes :: Many Change, reviewName :: Maybe String, names :: Maybe { one :: String, many :: String }, hidden :: Hidden, autofix :: Maybe Autofix }

type Hidden = { repo :: Int, age :: Int }

decodeChange :: Json -> Maybe Change
decodeChange j = do
  o <- obj j
  id <- str o "id"
  pure
    { id
    , title: strOr id o "title"
    , state: strOr "unknown" o "state" -- none sent: unknown, never open (convention audit B1)
    , ref: strOr id o "ref"
    , repo: str o "repo"
    , url: str o "url"
    , target: str o "target"
    , source: str o "source"
    , pipeline: str o "pipeline"
    , conflicts: boolOr false o "conflicts"
    , approvals: do
        a <- field o "approvals" >>= obj
        have <- int a "have"
        pure { have, need: int a "need" }
    , comments: do
        c <- field o "comments" >>= obj
        open <- int c "open"
        pure { open, total: intOr open c "total" }
    , agentLabel: case str o "agentLabel" of
        Just l -> Just l
        Nothing -> str o "agent"
    , depth: max 0 (intOr 0 o "depth")
    , orphan: str o "orphan"
    , retarget: (\r -> str r "to") <$> (field o "retarget" >>= obj)
    , look: strs o "look"
    , endedAt: num o "endedAt"
    , role: strOr "unknown" o "role" -- the bridge always sends it; none: unknown, never his (no Fix it)
    , author: str o "author"
    , pin: str o "pin"
    , filtered: str o "filtered"
    , kids: strs o "kids"
    , fix: field o "fix" >>= obj >>= \f -> str f "text"
    , autofixRepo: str o "autofixRepo"
    , autofix: do
        a <- field o "autofix" >>= obj
        state <- str a "state"
        todo <- int a "todo"
        pure { state, n: intOr 0 a "n", max: intOr 3 a "max", todo }
    }

decodeChangesPage :: Json -> Maybe ChangesPage
decodeChangesPage j = do
  o <- obj j
  pure
    { last: intOr 0 o "last"
    , unchanged: fromMaybe false (bool o "unchanged")
    , checkedAt: num o "checkedAt"
    , changes: many decodeChange (changesTreeJson (arr o "changes"))
    , reviewName: field o "names" >>= obj >>= \n -> str n "review"
    , names: field o "names" >>= obj >>= \n -> { one: _, many: _ } <$> str n "one" <*> str n "many"
    , hidden: case field o "hidden" >>= obj of
        Just h -> { repo: max 0 (intOr 0 h "repo"), age: max 0 (intOr 0 h "age") }
        Nothing -> { repo: 0, age: 0 }
    , autofix: field o "autofix" >>= obj >>= \a -> Just { max: intOr 3 a "max", repos: strs a "repos" }
    }

isLive :: Change -> Boolean
isLive c = c.state == "draft" || c.state == "open"
