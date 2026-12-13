-- | A small, safe Markdown subset for chat bubbles (plan step 15): a pure parser to a tree that Component.Markdown draws
-- | as Halogen elements and text nodes. Never HTML: a `<b>` in a note stays the four characters it is. Links are made only
-- | for http(s) addresses (a `[text](javascript:…)` stays literal text).
-- |
-- | Blocks: paragraphs (single line breaks kept), `#`..`######` headings, ``` fenced code, `-`/`*`/`+` and `1.` lists,
-- | `>` quotes, `---` rules. Inline: `code`, **strong**, *em*, [text](http…), bare http(s) addresses.
-- |
-- | A draft (a message for him to pass on to someone): a fence whose info string is `draft`, optionally `to=<who>`:
-- |
-- |     ```draft to=Sam
-- |     Hi Sam, the build is green again.
-- |     ```
-- |
-- | It is drawn as a card ("To Sam", or "Draft to send") with a Copy button that copies exactly the lines between the
-- | fences (`copyText`); a plain fence whose text reads as prose (`proseLike`) is drawn as the same card ("Draft to
-- | send"); any other fence is code with the same Copy button, its long lines wrapped.
module Utils.Markdown
  ( Block(..)
  , Inline(..)
  , Item(..)
  , parse
  , copyText
  , draftInfo
  , proseLike
  , inline
  , safeLink
  , spanWhile
  ) where

import Prelude

import Data.Array (fromFoldable, snoc)
import Data.Array as A
import Data.Generic.Rep (class Generic)
import Data.List (List(..), (:))
import Data.List as L
import Data.Maybe (Maybe(..), isJust)
import Data.Show.Generic (genericShow)
import Data.String (Pattern(..), joinWith, toLower, trim)
import Data.String as S
import Data.String.CodeUnits (charAt, drop, indexOf', length, slice, take, takeWhile)
import Data.String.CodeUnits as CU
import Data.Tuple (Tuple(..))

data Inline
  = Plain String
  | Code String
  | Strong (Array Inline)
  | Em (Array Inline)
  | Link String (Array Inline)
  | Break

derive instance Eq Inline
derive instance Generic Inline _
instance Show Inline where
  show x = genericShow x

data Block
  = Para (Array Inline)
  | Heading Int (Array Inline)
  | CodeBlock String
  -- | a ```draft fence: who it is for (`to=<who>`), and its text
  | Draft (Maybe String) String
  | Bullets (Array (Array Inline))
  -- | a bullet list with at least one indented (nested) item
  | Nest (Array Item)
  | Numbered (Array (Array Inline))
  | Quote (Array Inline)
  | Rule

-- | A bullet and the bullets nested under it (indented deeper).
data Item = Item (Array Inline) (Array Item)

derive instance Eq Item
derive instance Generic Item _
instance Show Item where
  show x = genericShow x

derive instance Eq Block
derive instance Generic Block _
instance Show Block where
  show = genericShow

-- | An address is a link only when it starts with http:// or https:// and has no white space or quote in it.
safeLink :: String -> Maybe String
safeLink u =
  let
    lower = toLower u
  in
    if (take 7 lower == "http://" && length u > 7 || take 8 lower == "https://" && length u > 8) && not (hasAny u) then Just u else Nothing
  where
  hasAny s = isJust (CU.indexOf (Pattern " ") s) || isJust (CU.indexOf (Pattern "\n") s) || isJust (CU.indexOf (Pattern "\t") s) || isJust (CU.indexOf (Pattern "\"") s) || isJust (CU.indexOf (Pattern "<") s) || isJust (CU.indexOf (Pattern ">") s)

-- ---------------------------------------------------------------- blocks

-- | Stack-safe for any length (a 20,000-line note): `go` and `spanWhile` are tail calls (compiled to loops) and every
-- | list is consumed front to back; `Data.List.span` is not used (it recurses once per line it keeps).
parse :: String -> Array Block
parse s = fromFoldable (go Nil (L.fromFoldable (S.split (Pattern "\n") (S.replaceAll (Pattern "\r\n") (S.Replacement "\n") s))))
  where
  go :: List Block -> List String -> List Block
  go acc lns = case lns of
    Nil -> L.reverse acc
    l : rest
      | isFence l ->
          let
            r = spanWhile (not <<< isFence) rest
          in
            go (fenced l (joinWith "\n" r.init) : acc) (L.drop 1 r.rest)
      | blank l -> go acc rest
      | isRule l -> go (Rule : acc) rest
      | Just (Tuple n t) <- heading l -> go (Heading n (inline t) : acc) rest
      | isJust (bullet l) ->
          let
            r = spanWhile (isJust <<< bullet) lns
          in
            if A.any (\x -> indentOf x > 0) r.init then go (Nest (tree (map (\x -> Tuple (indentOf x) (unwrapOr "" (bullet x))) r.init)) : acc) r.rest
            else go (Bullets (map (inline <<< unwrapOr "" <<< bullet) r.init) : acc) r.rest
      | isJust (numbered l) ->
          let
            r = spanWhile (isJust <<< numbered) lns
          in
            go (Numbered (map (inline <<< unwrapOr "" <<< numbered) r.init) : acc) r.rest
      | isJust (quote l) ->
          let
            r = spanWhile (isJust <<< quote) lns
          in
            go (Quote (lines (map (unwrapOr "" <<< quote) r.init)) : acc) r.rest
      | otherwise ->
          let
            r = spanWhile (not <<< starts) rest
          in
            go (Para (lines (A.cons l r.init)) : acc) r.rest
  -- a fence's lines: a draft (```draft) or code
  fenced l body = case draftInfo l of
    Just who -> Draft who body
    Nothing -> if proseInfo l && proseLike body then Draft Nothing body else CodeBlock body
  proseInfo l = let i = toLower (trim (drop 3 (trim l))) in i == "" || i == "text" || i == "txt" || i == "plain"
  -- a paragraph runs until a blank line or a line that starts another block
  starts l = blank l || isFence l || isRule l || isJust (heading l) || isJust (bullet l) || isJust (numbered l) || isJust (quote l)
  -- linear: Foldable's intercalate on arrays copies the growing result once per line
  lines ls = A.concat (A.mapWithIndex (\i l -> if i == 0 then inline l else A.cons Break (inline l)) ls)

-- | Leading spaces of a line (a tab counts 2).
indentOf :: String -> Int
indentOf l = A.foldl (\n c -> if c == ' ' then n + 1 else n + 2) 0 (CU.toCharArray (takeWhile (\c -> c == ' ' || c == '\t') l))

-- | Bullets (indent, text) to a tree: the items after one that are indented deeper are its children.
tree :: Array (Tuple Int String) -> Array Item
tree xs = case A.uncons xs of
  Nothing -> []
  Just { head: Tuple i t, tail } ->
    let
      k = A.length (A.takeWhile (\(Tuple j _) -> j > i) tail)
    in
      A.cons (Item (inline t) (tree (A.take k tail))) (tree (A.drop k tail))

-- | The longest prefix whose lines all pass, as an array, and the rest: a loop, never one stack frame per line.
spanWhile :: (String -> Boolean) -> List String -> { init :: Array String, rest :: List String }
spanWhile p = loop Nil
  where
  loop acc = case _ of
    x : xs | p x -> loop (x : acc) xs
    xs -> { init: A.reverse (fromFoldable acc), rest: xs }

-- | A fence's opening line: `Just who` when its info string is `draft` (`who`: the text after `to=`, its quotes off),
-- | `Nothing` for any other fence or line. "```draft to=Sam Lee" is `Just (Just "Sam Lee")`.
draftInfo :: String -> Maybe (Maybe String)
draftInfo l =
  let
    t = trim l
    info = trim (drop 3 t)
    word = toLower (takeWhile (\c -> c /= ' ' && c /= '\t') info)
    rest = trim (drop (length word) info)
    who = if take 3 (toLower rest) == "to=" then unquote (trim (drop 3 rest)) else ""
  in
    if take 3 t == "```" && word == "draft" then Just (if who == "" then Nothing else Just who) else Nothing
  where
  unquote w =
    let
      q = take 1 w
    in
      if length w >= 2 && (q == "\"" || q == "'") && CU.takeRight 1 w == q then trim (slice 1 (length w - 1) w) else w

-- | A plain fence's text that reads as prose (a message an AI fenced without `draft`): drawn as a draft card, not code.
-- | Prose: at least 6 words, on average 4 or more a line, and no line that looks like code or a command (indented, or
-- | starting `$ ` `#` `//` `--` `>` `<`, or holding `{` `}` `=>` `==` `&&` `||` `$(` ` | ` `/*` `</`, or ending `;`, or
-- | with two or more `-flag` words, or a first word that is a path: `~/x`, `tools/x.sh`).
proseLike :: String -> Boolean
proseLike body =
  let
    ls = A.filter (not <<< blank) (S.split (Pattern "\n") body)
    words = A.length (A.filter (_ /= "") (A.concatMap (S.split (Pattern " ")) ls))
  in
    A.length ls > 0 && words >= 6 && words >= 4 * A.length ls && A.all (not <<< codeish) ls
  where
  codeish l =
    let
      t = trim l
    in
      take 1 l == " " || take 1 l == "\t"
        || A.any (\p -> take (length p) t == p) [ "$ ", "#", "//", "--", ">", "<" ]
        || A.any (\p -> isJust (CU.indexOf (Pattern p) t)) [ "{", "}", "=>", "==", "&&", "||", "$(", " | ", "/*", "</" ]
        || CU.takeRight 1 t == ";"
        || A.length (A.filter (\w -> take 1 w == "-" && length w > 1) ws) >= 2
        || (case A.head ws of
            Just w -> isJust (CU.indexOf (Pattern "/") w) || take 1 w == "~"
            Nothing -> false)
    where
    ws = A.filter (_ /= "") (S.split (Pattern " ") (trim l))

-- | What a block's Copy button puts on the clipboard: exactly the lines between the fences, no fence and no Markdown
-- | added. `Nothing` for blocks without the button.
copyText :: Block -> Maybe String
copyText = case _ of
  Draft _ body -> Just body
  CodeBlock body -> Just body
  _ -> Nothing

unwrapOr :: forall a. a -> Maybe a -> a
unwrapOr d = case _ of
  Just a -> a
  Nothing -> d

blank :: String -> Boolean
blank l = trim l == ""

isFence :: String -> Boolean
isFence l = take 3 (trim l) == "```"

isRule :: String -> Boolean
isRule l = let t = S.replaceAll (Pattern " ") (S.Replacement "") l in length t >= 3 && (onlyOf '-' t || onlyOf '*' t || onlyOf '_' t)
  where
  onlyOf c t = takeWhile (_ == c) t == t

heading :: String -> Maybe (Tuple Int String)
heading l =
  let
    n = length (takeWhile (_ == '#') l)
  in
    if n >= 1 && n <= 6 && charAt n l == Just ' ' then Just (Tuple n (trim (drop (n + 1) l))) else Nothing

bullet :: String -> Maybe String
bullet l =
  let
    t = S.trim l
  in
    case take 2 t of
      "- " -> Just (drop 2 t)
      "* " -> Just (drop 2 t)
      "+ " -> Just (drop 2 t)
      _ -> Nothing

numbered :: String -> Maybe String
numbered l =
  let
    t = S.trim l
    ds = takeWhile (\c -> c >= '0' && c <= '9') t
    n = length ds
  in
    if n >= 1 && n <= 9 && (charAt n t == Just '.' || charAt n t == Just ')') && charAt (n + 1) t == Just ' ' then Just (drop (n + 2) t) else Nothing

quote :: String -> Maybe String
quote l =
  let
    t = S.trim l
  in
    if take 1 t == ">" then Just (trim (drop 1 t)) else Nothing

-- ---------------------------------------------------------------- inline

-- | One line of inline Markdown. A marker without its closing partner is plain text.
inline :: String -> Array Inline
inline s = merge (go 0 0 [])
  where
  n = length s
  plain a b acc = if b > a then snoc acc (Plain (slice a b s)) else acc
  go start i acc
    | i >= n = plain start n acc
    | otherwise = case charAt i s of
        Just '`' -> case indexOf' (Pattern "`") (i + 1) s of
          Just j | j > i + 1 -> go (j + 1) (j + 1) (snoc (plain start i acc) (Code (slice (i + 1) j s)))
          _ -> go start (i + 1) acc
        Just '*'
          | charAt (i + 1) s == Just '*' -> case indexOf' (Pattern "**") (i + 2) s of
              Just j | j > i + 2 && tight (slice (i + 2) j s) -> go (j + 2) (j + 2) (snoc (plain start i acc) (Strong (inline (slice (i + 2) j s))))
              _ -> go start (i + 2) acc
          | otherwise -> case indexOf' (Pattern "*") (i + 1) s of
              Just j | j > i + 1 && tight (slice (i + 1) j s) -> go (j + 1) (j + 1) (snoc (plain start i acc) (Em (inline (slice (i + 1) j s))))
              _ -> go start (i + 1) acc
        Just '[' -> case indexOf' (Pattern "](") (i + 1) s of
          Just j | j > i + 1 -> case indexOf' (Pattern ")") (j + 2) s of
            Just k | Just u <- safeLink (slice (j + 2) k s) -> go (k + 1) (k + 1) (snoc (plain start i acc) (Link u (inline (slice (i + 1) j s))))
            _ -> go start (i + 1) acc
          _ -> go start (i + 1) acc
        Just 'h' | wordStart i, Just e <- bareLinkEnd i -> go e e (snoc (plain start i acc) (let u = slice i e s in Link u [ Plain u ]))
        _ -> go start (i + 1) acc
  -- a marker's inside may not start or end with a space ("2 * 3 * 4" is not emphasis)
  tight t = t /= "" && take 1 t /= " " && CU.takeRight 1 t /= " "
  wordStart i = i == 0 || case charAt (i - 1) s of
    Just c -> not (c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9')
    Nothing -> true
  -- a bare http(s) address: up to white space, a quote or <>, without its trailing punctuation
  bareLinkEnd i =
    let
      rest = drop i s
      lower = toLower (take 8 rest)
    in
      if take 7 lower == "http://" || lower == "https://" then
        let
          raw = takeWhile (\c -> not (c == ' ' || c == '\n' || c == '\t' || c == '"' || c == '<' || c == '>')) rest
          trimmed = trimEnd raw
        in
          if safeLink trimmed /= Nothing then Just (i + length trimmed) else Nothing
      else Nothing
  trimEnd t = case CU.charAt (length t - 1) t of
    Just c | c == '.' || c == ',' || c == ';' || c == ':' || c == '!' || c == '?' || c == ')' || c == ']' || c == '\'' -> trimEnd (take (length t - 1) t)
    _ -> t
  -- neighbouring plain pieces as one text node
  merge xs = A.foldl step [] xs
  step acc x = case A.unsnoc acc, x of
    Just { init, last: Plain a }, Plain b -> snoc init (Plain (a <> b))
    _, _ -> snoc acc x
