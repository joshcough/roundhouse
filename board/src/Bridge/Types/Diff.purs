-- | GET /v1/diff (story #322, bridge/diff.mjs): a Work row's or an MRs row's changed files with their +/- counts, and one
-- | file's rows, read from git on the Mac only when he taps Changes. A file that may hold secrets comes as hidden (no
-- | counts, never its rows); one too big to show comes with its counts and no rows. Every string is shown as text.
module Bridge.Types.Diff
  ( DiffTarget
  , DiffEntry
  , DiffList
  , DiffLine
  , DiffFile
  , Loadable(..)
  , Anchor
  , Comment
  , DiffSheet
  , decodeDiffList
  , decodeDiffFile
  ) where

import Prelude

import Data.Argonaut.Core (Json)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe(..), fromMaybe)
import Utils.Json (arr, boolOr, field, int, intOr, num, obj, str, strOr)

-- | What the board opens Changes on: kind "agent" (a Work row) or "change" (an MRs row), its id, and the words the
-- | message names it by (the worker's label; a change's title, ref "#12" / "!12", repo), and its branch.
type DiffTarget = { kind :: String, id :: String, label :: String, ref :: String, repo :: String, branch :: String }

type DiffEntry =
  { path :: String
  , old :: Maybe String -- a rename's old name
  , added :: Int
  , removed :: Int
  , binary :: Boolean
  , status :: String -- added | deleted | renamed | changed
  , untracked :: Boolean
  , hidden :: Boolean -- may hold secrets: never shown
  , tooBig :: Boolean
  }

type DiffList =
  { mode :: String -- worktree (uncommitted work included) | branch (committed only)
  , branch :: String
  , base :: String
  , asOf :: Number
  , files :: Array DiffEntry
  , total :: { files :: Int, added :: Int, removed :: Int }
  , more :: Int -- files changed past the list's cap
  , partial :: Boolean -- some untracked files were not read, so the counts are at least these
  }

-- | k: "h" hunk header, "c" context, "a" added, "r" removed; o / n: the old / new line number.
type DiffLine = { k :: String, o :: Maybe Int, n :: Maybe Int, t :: String }

type DiffFile = { entry :: DiffEntry, lines :: Array DiffLine }

data Loadable a = Reading | Got a | NotRead String

derive instance eqLoadable :: Eq a => Eq (Loadable a)

-- | Where a comment sits: a file, and a line of it (its number, and "new" or "old": a removed line has only an old one).
type Anchor = { file :: String, line :: Maybe { n :: Int, side :: String }, quote :: String }

type Comment = { file :: String, line :: Maybe { n :: Int, side :: String }, quote :: String, text :: String }

-- | The open Changes sheet: its list, the file opened from it, the comment box open (its anchor and text), and Send's
-- | state (sending; how many went last; the plain line of a failed send; Discard asked).
type DiffSheet =
  { target :: DiffTarget
  , list :: Loadable DiffList
  , file :: Maybe { path :: String, view :: Loadable DiffFile }
  , editing :: Maybe { anchor :: Anchor, text :: String }
  , sending :: Boolean
  , sent :: Int
  , error :: Maybe String
  , discardAsk :: Boolean
  , deleteAsk :: Maybe String -- a saved comment's Delete asks first (its key)
  }

entry :: Json -> Maybe DiffEntry
entry j = do
  o <- obj j
  path <- str o "path"
  pure
    { path
    , old: str o "old"
    , added: intOr 0 o "added"
    , removed: intOr 0 o "removed"
    , binary: boolOr false o "binary"
    , status: strOr "changed" o "status"
    , untracked: boolOr false o "untracked"
    , hidden: boolOr false o "hidden"
    , tooBig: boolOr false o "tooBig"
    }

decodeDiffList :: Json -> Maybe DiffList
decodeDiffList j = do
  o <- obj j
  let t = field o "total" >>= obj
  pure
    { mode: strOr "branch" o "mode"
    , branch: strOr "" o "branch"
    , base: strOr "" o "base"
    , asOf: fromMaybe 0.0 (num o "asOf")
    , files: mapMaybe entry (arr o "files")
    , total: case t of
        Just x -> { files: intOr 0 x "files", added: intOr 0 x "added", removed: intOr 0 x "removed" }
        Nothing -> { files: 0, added: 0, removed: 0 }
    , more: intOr 0 o "more"
    , partial: boolOr false o "partial"
    }

decodeDiffFile :: Json -> Maybe DiffFile
decodeDiffFile j = do
  e <- entry j
  o <- obj j
  pure { entry: e, lines: mapMaybe line (arr o "lines") }
  where
  line x = do
    o <- obj x
    k <- str o "k"
    pure { k, o: int o "o", n: int o "n", t: strOr "" o "t" }
