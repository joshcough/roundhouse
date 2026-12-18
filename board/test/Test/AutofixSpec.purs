-- | Story #327: auto-fix in the MRs panel. The Filters line (always there once loaded, also with no merged row), the
-- | Auto-fix section with one switch per repo of his (read-only on the app's board), and the chip on a row while a fix
-- | is queued or running, or auto-fix gave up.
module Test.AutofixSpec where

import Prelude

import Bridge.Types.Change (Change, decodeChangesPage)
import Component.ChangesAutofix as ChangesAutofix
import Component.ChangesPanel as ChangesPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Foreign.Object as FO
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

page :: String
page =
  """{"last": 3, "autofix": {"max": 3, "repos": ["acme/shop-api"]}, "changes": [
  {"id": "Acme/Shop-API#41", "title": "Rate limiter", "state": "open", "ref": "#41", "role": "mine", "depth": 0, "pipeline": "failed", "autofixRepo": "acme/shop-api", "autofix": {"state": "queued", "n": 1, "max": 3, "todo": 815}},
  {"id": "Acme/Shop-API#42", "title": "Cache", "state": "open", "ref": "#42", "role": "mine", "depth": 0, "autofixRepo": "acme/shop-api", "autofix": {"state": "running", "n": 2, "max": 3, "todo": 816}},
  {"id": "Acme/Shop-API#43", "title": "Old one", "state": "open", "ref": "#43", "role": "mine", "depth": 0, "autofixRepo": "acme/shop-api", "autofix": {"state": "gave-up", "n": 3, "max": 3, "todo": 820}},
  {"id": "acme/web#7", "title": "Header", "state": "open", "ref": "#7", "role": "mine", "depth": 0, "autofixRepo": "acme/web"},
  {"id": "acme/web#9", "title": "Someone else's", "state": "open", "ref": "#9", "role": "watch", "depth": 0}
]}"""

decoded :: { cs :: Array Change, top :: Maybe { max :: Int, repos :: Array String } }
decoded = case hush (jsonParser page) >>= decodeChangesPage of
  Just p -> { cs: p.changes.items, top: p.autofix }
  Nothing -> { cs: [], top: Nothing }

draw :: Boolean -> Boolean -> Array String
draw open editable = htmlFacts (ChangesPanel.render { autofix: { top: decoded.top, open, editable, sending: [], error: Nothing }, empty: "No merge requests tracked.", changes: decoded.cs, checkedAt: Nothing, now: 0.0, filter: "", showEnded: false, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: FO.empty, handledBy: FO.empty, diffDrafts: FO.empty })

spec :: Spec Unit
spec = describe "auto-fix in the MRs panel (story #327)" do
  it "decodes the served switch list and each row's chip state" do
    decoded.top `shouldEqual` Just { max: 3, repos: [ "acme/shop-api" ] }
    map _.autofixRepo decoded.cs `shouldEqual` [ Just "acme/shop-api", Just "acme/shop-api", Just "acme/shop-api", Just "acme/web", Nothing ]
    map (map _.state <<< _.autofix) decoded.cs `shouldEqual` [ Just "queued", Just "running", Just "gave-up", Nothing, Nothing ]
  it "AC1: the Filters line is there with no merged row; open, the section lists his repos with their switches" do
    let shut = draw false true
    elem "testid=ai.changes.filters" shut `shouldEqual` true
    elem "text=Auto-fix" shut `shouldEqual` true
    elem "testid=ai.changes.autofix" shut `shouldEqual` false
    let open = draw true true
    elem "testid=ai.changes.autofix" open `shouldEqual` true
    elem "testid=ai.changes.autofix.acme/shop-api" open `shouldEqual` true
    elem "testid=ai.changes.autofix.acme/web" open `shouldEqual` true
    ChangesAutofix.repos decoded.top decoded.cs `shouldEqual` [ "acme/shop-api", "acme/web" ]
    elem "testid=ai.changes.autofix.readOnly" open `shouldEqual` false
  it "AC1: on the app's board the switches are shown and say where they are changed" do
    let ro = draw true false
    elem "testid=ai.changes.autofix.acme/web" ro `shouldEqual` true
    elem "testid=ai.changes.autofix.readOnly" ro `shouldEqual` true
  it "AC1: no top-level autofix served (an older bridge): no Filters line" do
    let f = htmlFacts (ChangesAutofix.filtersLine { top: Nothing, open: true, editable: true, sending: [], error: Nothing } decoded.cs :: HH.HTML Unit _)
    elem "testid=ai.changes.filters" f `shouldEqual` false
  it "AC5: the chip shows queued and running, gave up in words, and nothing on a row with no fix" do
    let f = draw false true
    elem "testid=ai.changes.autofix.chip.Acme/Shop-API#41" f `shouldEqual` true
    elem "text=Auto-fix: to-do #815 waits for Claude (try 1 of 3)" f `shouldEqual` true
    elem "text=Auto-fix: Claude is fixing it (to-do #816, try 2 of 3)" f `shouldEqual` true
    elem "text=Auto-fix gave up after 3 tries: to-do #820 is yours" f `shouldEqual` true
    elem "testid=ai.changes.autofix.chip.acme/web#7" f `shouldEqual` false
    elem "testid=ai.changes.autofix.chip.acme/web#9" f `shouldEqual` false
