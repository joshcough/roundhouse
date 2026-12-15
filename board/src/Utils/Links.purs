-- | Web addresses in text (msg #882: a to-do step read "Open github.com/joshcough/roundhouse/blob/…/checklist.md,
-- | sections 2-7" and the address was plain text). The one place that decides what is an address; Utils.Markdown (notes,
-- | a to-do's why, steps, done-when and details), Component.ChatHelpers (his own bubbles) and Component.Refs (titles,
-- | one-line texts) all ask it.
-- |
-- | An address is:
-- |   - `http://…` or `https://…`, or
-- |   - a bare host with a path: `github.com/joshcough/roundhouse` (two or more dot-separated names, the last one a
-- |     known ending such as com, org, io, dev; an optional `:port`; then `/` and something), or
-- |   - a bare `www.` host, path or not.
-- | It starts at the start of a word (a bare one never right after `/ . @ - _ : = & ? # % ~ + \ $`, so a file path, an
-- | e-mail address and the inside of another address are not one), runs to white space, a quote or `<>`, and leaves out
-- | its trailing punctuation (`. , ; : ! ? ) ] '`). A file name ("README.md", "tools/bridge.mjs") is never one.
-- | A bare address opens as https.
module Utils.Links
  ( Part
  , cut
  , linkEnd
  , href
  , host
  ) where

import Prelude

import Data.Array (all, elem, last, length, snoc)
import Data.Array as A
import Data.Maybe (Maybe(..))
import Data.String (Pattern(..), split, toLower)
import Data.String.CodeUnits (charAt, slice)
import Data.String.CodeUnits as CU

-- | A stretch of text; `href` when it is an address.
type Part = { text :: String, href :: Maybe String }

-- | The text cut into plain stretches and addresses, in order; joined, the texts are the input.
cut :: String -> Array Part
cut s = go 0 0 []
  where
  n = CU.length s
  txt a b acc = if b > a then snoc acc { text: slice a b s, href: Nothing } else acc
  go start i acc
    | i >= n = txt start n acc
    | otherwise = case linkEnd s i of
        Just e -> let t = slice i e s in go e e (snoc (txt start i acc) { text: t, href: Just (href t) })
        Nothing -> go start (i + 1) acc

-- | Where an address as written goes: itself, or with https:// in front when it has no scheme.
href :: String -> String
href t = if schemeLen t 0 > 0 then t else "https://" <> t

-- | An address's host, for a short label: "github.com" of "https://github.com/a/b".
host :: String -> String
host u =
  let
    t = CU.drop (schemeLen u 0) u
  in
    CU.takeWhile (\c -> c /= '/' && c /= '?' && c /= '#') t

-- | The end (exclusive) of the address that starts at `i`, if one does.
linkEnd :: String -> Int -> Maybe Int
linkEnd s i =
  if not startsWord then Nothing
  else if sch > 0 then (if e > i + sch then Just e else Nothing)
  else if not bareBefore || not hostOk then Nothing
  else if charAt after s == Just '/' then (if e > after + 1 then Just e else Nothing)
  else if A.head labels == Just "www" && length labels >= 3 && e <= after then Just after
  else Nothing
  where
  n = CU.length s
  alnum c = c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9'
  digit c = c >= '0' && c <= '9'
  is f j = case charAt j s of
    Just c -> f c
    Nothing -> false
  startsWord = is alnum i && (i == 0 || not (is alnum (i - 1)))
  sch = schemeLen s i
  -- the whole run: up to white space, a quote or <>
  stop c = c == ' ' || c == '\n' || c == '\t' || c == '\r' || c == '"' || c == '<' || c == '>'
  runEnd j = if j >= n || is stop j then j else runEnd (j + 1)
  trail c = c == '.' || c == ',' || c == ';' || c == ':' || c == '!' || c == '?' || c == ')' || c == ']' || c == '\''
  trimBack j = if j > i && is trail (j - 1) then trimBack (j - 1) else j
  e = trimBack (runEnd i)
  -- a bare host
  bareBefore = i == 0 || not (is (\c -> elem c [ '/', '.', '@', '-', '_', ':', '=', '&', '?', '#', '%', '~', '+', '\\', '$' ]) (i - 1))
  hostRun j = if is (\c -> alnum c || c == '-' || c == '.') j then hostRun (j + 1) else j
  noDots j = if j > i && charAt (j - 1) s == Just '.' then noDots (j - 1) else j
  hostEnd = noDots (hostRun i)
  labels = split (Pattern ".") (toLower (slice i hostEnd s))
  hostOk = length labels >= 2 && all (_ /= "") labels && map (\l -> elem l endings) (last labels) == Just true
  digits j = if is digit j then digits (j + 1) else j
  after = if charAt hostEnd s == Just ':' && digits (hostEnd + 1) > hostEnd + 1 then digits (hostEnd + 1) else hostEnd

-- | 7 for http://, 8 for https:// at `i` (any case), else 0.
schemeLen :: String -> Int -> Int
schemeLen s i =
  let
    lower = toLower (slice i (i + 8) s)
  in
    if lower == "https://" then 8 else if CU.take 7 lower == "http://" then 7 else 0

-- | The endings a bare host may have. Short on purpose: a file name ("notes.md", "bridge.mjs", "Main.purs", "a.sh") must
-- | never read as a host.
endings :: Array String
endings =
  [ "com", "org", "net", "io", "dev", "app", "ai", "co", "edu", "gov", "info", "me", "us", "uk", "ca", "de", "fr", "eu", "au", "jp", "nl", "ch", "se"
  , "xyz", "tech", "cloud", "page", "site", "blog", "wiki", "tv", "fm", "gg", "ly", "to"
  ]
