-- | Story #246: merged and closed changes are hidden in the Changes panel by default (list and graph), a Show merged
-- | line says how many and shows them again, and a to-do waiting on a merged change still finds it.
module Test.HideMergedSpec where

import Prelude

import Bridge.Types.Change (Change, decodeChangesPage)
import Bridge.Types.Todo (decodeTodo)
import Component.ChangesHelpers (endedHidden, endedHiddenText, split, visible)
import Component.ChangesPanel as ChangesPanel
import Component.MrGraph (mrGraph)
import Component.TodosHelpers (changeLink)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem)
import Data.Either (hush)
import Data.Maybe (Maybe(..), fromMaybe)
import Effect.Class (liftEffect)
import Foreign.Object as FO
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

draw :: Array Change -> String -> Boolean -> Array String
draw cs q showEnded = htmlFacts (ChangesPanel.render { autofix: { top: Nothing, open: false, editable: true, sending: [], error: Nothing }, empty: "No merge requests tracked.", changes: cs, checkedAt: Nothing, now: 0.0, filter: q, showEnded, cursor: Nothing, flash: Nothing, loaded: true, reviewName: Nothing, hidden: { repo: 0, age: 0 }, fixing: Nothing, fixSent: [], fixSending: [], fixError: Nothing, reviewsBy: FO.empty, handledBy: FO.empty, diffDrafts: FO.empty })

spec :: Spec Unit
spec = describe "hide merged changes (story #246)" do
  it "AC1: merged and closed changes are left out of the list and the graph unless Show merged is on" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/changes.json")
    let cs = fromMaybe [] (_.changes.items <$> (hush (jsonParser t) >>= decodeChangesPage))
    (split (visible "" false cs)).ended `shouldEqual` []
    map _.id (split (visible "" true cs)).ended `shouldEqual` [ "shop-api!38", "shop-api!39" ]
    elem "shop-api!39" (map (\n -> fromMaybe "" n.change) (mrGraph (visible "" false cs) []).nodes) `shouldEqual` false
    elem "shop-api!39" (map (\n -> fromMaybe "" n.change) (mrGraph (visible "" true cs) []).nodes) `shouldEqual` true
    let off = draw cs "" false
    elem "testid=ai.changes.row.shop-api!39" off `shouldEqual` false
    elem "testid=ai.changes.ended" off `shouldEqual` false
    elem "testid=ai.changes.row.shop-api!41" off `shouldEqual` true
    let on = draw cs "" true
    elem "testid=ai.changes.row.shop-api!39" on `shouldEqual` true
    elem "testid=ai.changes.ended" on `shouldEqual` true
  it "AC2/AC3: one line says how many are hidden and toggles; it follows the text filter; none hidden, no line" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/changes.json")
    let cs = fromMaybe [] (_.changes.items <$> (hush (jsonParser t) >>= decodeChangesPage))
    endedHidden "" false cs `shouldEqual` 2
    endedHidden "" true cs `shouldEqual` 0
    endedHidden "nothing matches" false cs `shouldEqual` 0
    endedHiddenText 3 `shouldEqual` Just "3 merged or closed hidden"
    endedHiddenText 0 `shouldEqual` Nothing
    let off = draw cs "" false
    elem "text=2 merged or closed hidden " off `shouldEqual` true
    elem "text=Show merged" off `shouldEqual` true
    let on = draw cs "" true
    elem "text=Showing 2 merged or closed " on `shouldEqual` true
    elem "text=Hide merged" on `shouldEqual` true
    elem "testid=ai.changes.endedLine" (draw cs "nothing matches" false) `shouldEqual` false
  it "AC1: only merged ones: the empty words, and the line under them" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/changes.json")
    let cs = fromMaybe [] (_.changes.items <$> (hush (jsonParser t) >>= decodeChangesPage))
    let f = draw cs "cleanup" false
    elem "text=No merge requests tracked." f `shouldEqual` true
    elem "text=Show merged" f `shouldEqual` true
  it "AC3: a to-do on a hidden merged change still finds it (the board keeps every change; only the panel hides)" do
    t <- liftEffect (readTextFile UTF8 "test/fixtures/changes.json")
    let cs = fromMaybe [] (_.changes.items <$> (hush (jsonParser t) >>= decodeChangesPage))
    let todo = hush (jsonParser """{"id": 7, "title": "After the cleanup", "kind": "for-claude", "from": {"change": "shop-api!39"}}""") >>= decodeTodo
    ((\x -> changeLink true cs x) =<< todo) `shouldEqual` Just { id: "shop-api!39", label: "!39 Old cleanup", gone: false }
