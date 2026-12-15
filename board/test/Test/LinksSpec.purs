-- | Web addresses in text (msg #882: "This should be a clickable link", a to-do step with a bare github.com/… address).
module Test.LinksSpec where

import Prelude

import Component.ChatHelpers as C
import Data.Array (length)
import Data.Maybe (Maybe(..))
import Data.String (joinWith)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Component.Refs (noRefs, refChips, refsHtml)
import Utils.Links (cut, host, href)
import Utils.Markdown (Inline(..), inline)

t :: String -> { text :: String, href :: Maybe String }
t s = { text: s, href: Nothing }

l :: String -> String -> { text :: String, href :: Maybe String }
l s u = { text: s, href: Just u }

spec :: Spec Unit
spec = describe "Web addresses (Utils.Links)" do
  it "msg #882: the step from the screenshot: the bare address is a link, the comma after it is not part of it" do
    let step = "Open github.com/joshcough/roundhouse/blob/app-store/docs/app-store/checklist.md, sections 2-7"
    let addr = "github.com/joshcough/roundhouse/blob/app-store/docs/app-store/checklist.md"
    cut step `shouldEqual` [ t "Open ", l addr ("https://" <> addr), t ", sections 2-7" ]
    inline step `shouldEqual` [ Plain "Open ", Link ("https://" <> addr) [ Plain addr ], Plain ", sections 2-7" ]
    C.pieces step `shouldEqual` [ C.Text "Open ", C.Link addr, C.Text ", sections 2-7" ]
  it "http:// and https:// addresses, as written" do
    cut "see https://a.example/x?b=1. and HTTP://h.example" `shouldEqual`
      [ t "see ", l "https://a.example/x?b=1" "https://a.example/x?b=1", t ". and ", l "HTTP://h.example" "HTTP://h.example" ]
    cut "https:// http://" `shouldEqual` [ t "https:// http://" ]
  it "trailing punctuation is left out: , . ) ; and the rest" do
    map _.text (cut "(github.com/a/b), x.org/a. gitlab.com/x; example.com/q?x=1!") `shouldEqual`
      [ "(", "github.com/a/b", "), ", "x.org/a", ". ", "gitlab.com/x", "; ", "example.com/q?x=1", "!" ]
  it "a bare host needs a path, or a www. in front; a port is fine" do
    cut "github.com is down" `shouldEqual` [ t "github.com is down" ]
    cut "github.com/ is down" `shouldEqual` [ t "github.com/ is down" ]
    cut "at www.apple.com." `shouldEqual` [ t "at ", l "www.apple.com" "https://www.apple.com", t "." ]
    cut "example.com:8443/x" `shouldEqual` [ l "example.com:8443/x" "https://example.com:8443/x" ]
  it "a file name, a path, a module, an e-mail address or a version is never an address" do
    let plain s = cut s `shouldEqual` [ t s ]
    plain "edit README.md and docs/setup.md, run node tools/bridge.mjs/x"
    plain "see src/github.com/x and ~/dev/x.com/y and Utils.Markdown/inline"
    plain "mail me@x.org/a or v1.2/3, e.g./i.e. a.b/c"
    plain "javascript:alert(1) data:text/html,x ftp://example.com/x"
    plain "127.0.0.1:8788/board localhost:8788/x"
  it "the texts joined are the input, and an address is cut once" do
    let s = "a github.com/x/y b https://github.com/x/y#5, c"
    joinWith "" (map _.text (cut s)) `shouldEqual` s
    map _.href (cut s) `shouldEqual` [ Nothing, Just "https://github.com/x/y", Nothing, Just "https://github.com/x/y#5", Nothing ]
  it "href adds https only when there is no scheme; host is the label" do
    href "github.com/a" `shouldEqual` "https://github.com/a"
    href "http://h.example/a" `shouldEqual` "http://h.example/a"
    host "https://github.com/a/b" `shouldEqual` "github.com"
  it "inside Markdown: in bold and list text too, never in code" do
    inline "**see github.com/a/b** and `github.com/a/b`" `shouldEqual`
      [ Strong [ Plain "see ", Link "https://github.com/a/b" [ Plain "github.com/a/b" ] ], Plain " and ", Code "github.com/a/b" ]
  it "one-line texts (a done note, an agent's step) and a title's chips get the link too" do
    length (refsHtml noRefs "merged: github.com/a/b/pull/5#issuecomment-1 ok") `shouldEqual` 3
    length (refChips noRefs "Read github.com/a/b and github.com/a/b") `shouldEqual` 1
    length (refChips noRefs "No address here") `shouldEqual` 0
