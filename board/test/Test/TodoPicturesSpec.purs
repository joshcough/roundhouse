-- | A to-do's pictures on the board (to-do #212): a row made from a note with pictures shows a "N pictures" chip; open,
-- | its detail draws each picture as chat does (the fetched object URL, a click enlarges it), and its note is a link
-- | that jumps to the note in Chat. A row with none draws neither.
module Test.TodoPicturesSpec where

import Prelude

import Bridge.Types.Todo (Todo, decodeTodo)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), noFilter)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, filter)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe)
import Data.String (Pattern(..), contains)
import Data.Tuple (Tuple(..))
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Component.Action (Action)

foreign import htmlFacts :: forall w. HH.HTML w Action -> Array String

row :: String -> Array Todo
row s = fromMaybe [] (pure <$> (hush (jsonParser s) >>= decodeTodo))

question :: Array Todo
question = row """{"id": 208, "title": "Which icon should Roundhouse use?", "kind": "for-you", "created": 1, "done": false, "source": "question", "note": 636, "tab": "forYou", "images": [{"id": "img_abc123", "w": 640, "h": 480}, {"id": "img_def456", "w": 0, "h": 0}]}"""

plain :: Array Todo
plain = row """{"id": 7, "title": "Sign in", "kind": "for-you", "created": 1, "done": false, "tab": "forYou"}"""

facts :: Array Todo -> Array Int -> Array String
facts todos open = htmlFacts $ TodosPanel.render
  { refs: noRefs
  , todos
  , tab: ForYou
  , folded: false
  , filter: ""
  , now: 0.0
  , cursor: Nothing
  , flash: Nothing
  , loaded: true
  , ticking: []
  , stepDrafts: M.empty
  , open
  , changes: []
  , changesLoaded: false
  , tz: 0.0
  , src: noFilter
  , oneTap: []
  , pick: Nothing
  , picking: []
  , pickError: Nothing
  , scope: Nothing
  , images: M.fromFoldable [ Tuple "img_abc123" "blob:pic-1" ]
  , stories: M.empty
  , dropAsk: Nothing, held: []
  , groupFolds: [], grouping: { projects: [], groups: [], loose: [], byLinks: [] }, changeOne: "PR"
  }

spec :: Spec Unit
spec = describe "a to-do's pictures (to-do #212)" do
  it "a closed row with pictures: a chip says how many; the pictures wait for the detail" do
    let f = facts question []
    elem "testid=ai.todos.pics.208" f `shouldEqual` true
    elem "text=2 pictures" f `shouldEqual` true
    elem "testid=ai.todos.images.208" f `shouldEqual` false
  it "open: the detail draws each picture (the fetched one as an image, the other still loading) and links its note" do
    let f = facts question [ 208 ]
    elem "testid=ai.todos.images.208" f `shouldEqual` true
    elem "testid=ai.image.img_abc123" f `shouldEqual` true
    elem "src=blob:pic-1" f `shouldEqual` true
    elem "testid=ai.image.img_def456" f `shouldEqual` true
    elem "text=Loading picture…" f `shouldEqual` true
    elem "testid=ai.todos.info.notelink.208" f `shouldEqual` true
    elem "text=note #636" f `shouldEqual` true
  it "a row with no pictures has no chip and no pictures, open or not" do
    let f = facts plain [ 7 ]
    filter (contains (Pattern "pics")) f `shouldEqual` []
    filter (contains (Pattern "ai.image.")) f `shouldEqual` []
