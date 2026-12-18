-- | Changes on a Work or MRs row (story #322): the pure parts. The query (percent-encoded so it passes the relay's
-- | characters), the words of the files list, the comments he types (one per line or file) and the one chat message
-- | Send puts them in.
module Component.DiffHelpers
  ( diffQuery
  , agentDiffTarget
  , changeDiffTarget
  , changeDiffable
  , encodeAll
  , factsLine
  , entryNote
  , countsText
  , pathParts
  , anchorKey
  , commentKey
  , commentFor
  , saveComment
  , dropComment
  , fileComments
  , reviewMessage
  , messageMax
  , canSave
  , sendLabel
  , waitingCount
  , chipLabel
  , chipAria
  , hunkWords
  , targetWords
  , changeWord
  , lineNumber
  , quoteOf
  ) where

import Prelude

import Data.Array (filter, find, length, sortBy, snoc)
import Data.Array.NonEmpty (index) as NEA
import Data.Maybe (Maybe(..), fromMaybe, isJust, maybe)
import Data.String (Pattern(..), joinWith, lastIndexOf, split, splitAt, take, trim)
import Data.String (length) as S
import Data.String.Regex (match, replace') as Re
import Data.String.Regex.Flags (global, noFlags) as Re
import Data.String.Regex.Unsafe (unsafeRegex) as Re
import Bridge.Types.Diff (Anchor, Comment, DiffEntry, DiffLine, DiffList, DiffTarget)
import JSURI (encodeURIComponent)

-- | A Work row's Changes: by its id; the message names its label and branch.
agentDiffTarget :: forall r. { id :: String, label :: String, repo :: Maybe String, branch :: Maybe String | r } -> DiffTarget
agentDiffTarget a = { kind: "agent", id: a.id, label: a.label, ref: "", repo: fromMaybe "" a.repo, branch: fromMaybe "" a.branch }

changeDiffTarget :: forall r. { id :: String, title :: String, ref :: String, repo :: Maybe String, source :: Maybe String | r } -> DiffTarget
changeDiffTarget c = { kind: "change", id: c.id, label: c.title, ref: c.ref, repo: fromMaybe "" c.repo, branch: fromMaybe "" c.source }

-- | An MRs row has Changes while it is draft or open and from a branch of its own (not a fork's main into main).
changeDiffable :: forall r. { state :: String, source :: Maybe String, target :: Maybe String | r } -> Boolean
changeDiffable c = (c.state == "draft" || c.state == "open") && case c.source of
  Just s -> trim s /= "" && c.target /= Just s
  Nothing -> false

-- | encodeURIComponent, and ! ' ( ) * too: the relay takes only [A-Za-z0-9._~%&=+:,-] in a query.
encodeAll :: String -> String
encodeAll s = Re.replace' (Re.unsafeRegex "[!'()*]" Re.global) hex (fromMaybe "" (encodeURIComponent s))
  where
  hex m _ = case m of
    "!" -> "%21"
    "'" -> "%27"
    "(" -> "%28"
    ")" -> "%29"
    "*" -> "%2A"
    x -> x

-- | GET ../v1/diff?agent=<id> | change=<id>, and &file=<path> for one file.
diffQuery :: DiffTarget -> Maybe String -> String
diffQuery t file = "../v1/diff?" <> (if t.kind == "change" then "change=" else "agent=") <> encodeAll t.id <> maybe "" (\f -> "&file=" <> encodeAll f) file

-- | "PR #12" on GitHub, "MR !12" on GitLab, else the ref as it is.
changeWord :: String -> String
changeWord ref = case take 1 ref of
  "#" -> "PR " <> ref
  "!" -> "MR " <> ref
  _ -> ref

-- | The sheet's title words: the worker's label, or a change's "PR #12 Title".
targetWords :: DiffTarget -> String
targetWords t = if t.kind == "change" then trim (changeWord t.ref <> " " <> t.label) else t.label

countsText :: Int -> Int -> String
countsText a r = "+" <> show a <> " \x2212" <> show r

-- | "12 files · +340 −58 · against main · uncommitted work included" (a worktree) or "· committed work only" (a branch).
factsLine :: DiffList -> String
factsLine l =
  joinWith " · "
    ( [ show l.total.files <> (if l.total.files == 1 then " file" else " files")
      , (if l.partial then "at least " else "") <> countsText l.total.added l.total.removed
      ]
        <> (if l.base == "" then [] else [ "against " <> l.base ])
        <> [ if l.mode == "worktree" then "uncommitted work included" else "committed work only" ]
    )

-- | What a file row says besides its counts: hidden, binary, too big, new, deleted, renamed.
entryNote :: DiffEntry -> String
entryNote e
  | e.hidden = "not shown: may hold secrets"
  | e.binary = "binary file"
  | e.tooBig = "too big to show here"
  | e.status == "renamed" = maybe "renamed" (\o -> "renamed from " <> o) e.old
  | e.untracked = "new, not committed"
  | e.status == "added" = "new file"
  | e.status == "deleted" = "deleted"
  | otherwise = ""

-- | A path as its folder (with the last slash) and its name.
pathParts :: String -> { dir :: String, name :: String }
pathParts p = case lastIndexOf (Pattern "/") p of
  Just i -> let s = splitAt (i + 1) p in { dir: s.before, name: s.after }
  Nothing -> { dir: "", name: p }

-- | A diff row's number as its comment names it: the new number, or the old one for a removed row.
lineNumber :: DiffLine -> Maybe { n :: Int, side :: String }
lineNumber l = case l.k of
  "r" -> (\o -> { n: o, side: "old" }) <$> l.o
  "h" -> Nothing
  _ -> (\n -> { n, side: "new" }) <$> l.n

-- | The row's text as the message quotes it: its sign, then at most 120 characters.
quoteOf :: DiffLine -> String
quoteOf l = (if l.k == "a" then "+" else if l.k == "r" then "-" else " ") <> take 120 l.t

anchorKey :: Anchor -> String
anchorKey a = commentKey a

commentKey :: forall r. { file :: String, line :: Maybe { n :: Int, side :: String } | r } -> String
commentKey c = c.file <> case c.line of
  Just l -> ":" <> l.side <> ":" <> show l.n
  Nothing -> ":file"

commentFor :: String -> Array Comment -> Maybe Comment
commentFor k = find (\c -> commentKey c == k)

-- | Save (or replace) the comment at an anchor; empty text takes it away.
saveComment :: Anchor -> String -> Array Comment -> Array Comment
saveComment a text cs =
  let
    rest = dropComment (anchorKey a) cs
  in
    if trim text == "" then rest else snoc rest { file: a.file, line: a.line, quote: a.quote, text: trim text }

dropComment :: String -> Array Comment -> Array Comment
dropComment k = filter (\c -> commentKey c /= k)

fileComments :: String -> Array Comment -> Array Comment
fileComments f = filter (\c -> c.file == f)

-- | The one chat message:
-- |   Review of worker "x" (branch y), 2 comments:
-- |   - path:42: text
-- |     > +  the line
-- |   - path (file): text
-- | Sorted by file, the file's own comment first, then by line.
reviewMessage :: DiffTarget -> Array Comment -> String
reviewMessage t cs = joinWith "\n" ([ head ] <> map one (sortBy order cs))
  where
  n = length cs
  count = show n <> (if n == 1 then " comment:" else " comments:")
  branch = if t.branch == "" then "" else "branch " <> t.branch
  head =
    if t.kind == "change" then "Review of " <> changeWord t.ref <> " \"" <> t.label <> "\" (" <> joinWith ", " (filter (_ /= "") [ t.repo, branch ]) <> "), " <> count
    else "Review of worker \"" <> t.label <> "\"" <> (if branch == "" then "" else " (" <> branch <> ")") <> ", " <> count
  order a b = compare a.file b.file <> compare (lineOrd a) (lineOrd b)
  lineOrd c = maybe 0 (\l -> l.n) c.line
  one c =
    let
      where_ = c.file <> case c.line of
        Just l | l.side == "old" -> ":" <> show l.n <> " (removed line)"
        Just l -> ":" <> show l.n
        Nothing -> " (file)"
      body = joinWith "\n  " (split (Pattern "\n") c.text)
    in
      "- " <> where_ <> ": " <> body <> (if c.quote == "" then "" else "\n  > " <> c.quote)

-- | The bridge takes a message of at most 20,000 characters; the board keeps a margin.
messageMax :: Int
messageMax = 19000

-- | Would saving this text at this anchor keep the message under the limit?
canSave :: DiffTarget -> Anchor -> String -> Array Comment -> Boolean
canSave t a text cs = S.length (reviewMessage t (saveComment a text cs)) <= messageMax

sendLabel :: Int -> String
sendLabel n = "Send " <> show n <> (if n == 1 then " comment" else " comments")

-- | What Send would send: the saved comments, and the open box's text when it has some (Send saves it first), so the
-- | button's count is never one short.
waitingCount :: DiffTarget -> Maybe { anchor :: Anchor, text :: String } -> Array Comment -> Int
waitingCount t ed cs = length cs + case ed of
  Just e | trim e.text /= "", not (isJust (commentFor (anchorKey e.anchor) cs)), canSave t e.anchor e.text cs -> 1
  _ -> 0

-- | The row's Changes button: "Changes", or "Changes · 2 comments" while some wait to be sent.
chipLabel :: Int -> String
chipLabel n = if n <= 0 then "Changes" else "Changes · " <> show n <> (if n == 1 then " comment" else " comments")

chipAria :: Int -> String
chipAria n = if n <= 0 then "Changes" else "Changes, " <> show n <> (if n == 1 then " comment" else " comments") <> " not sent yet"

-- | A hunk's head in words: "@@ -1,6 +3,8 @@ fn main" → "From line 3 · fn main" (git's own line stays when it is not one).
hunkWords :: String -> String
hunkWords t = case Re.match (Re.unsafeRegex "^@@ -[0-9]+(?:,[0-9]+)? \\+([0-9]+)(?:,[0-9]+)? @@ ?(.*)$" Re.noFlags) t of
  Just m | Just (Just n) <- NEA.index m 1 ->
    let ctx = maybe "" trim (join (NEA.index m 2))
    in "From line " <> n <> (if ctx == "" then "" else " · " <> ctx)
  _ -> t
