-- | A to-do's pictures on the board (to-do #212): a row made from a note with pictures shows a "N pictures" chip; open,
-- | its detail draws each picture as chat does (the fetched object URL, a click enlarges it). A row with none draws neither.
module Test.TodoPicturesSpec where

import Prelude

import Bridge.Types.Image (imagePath)
import Bridge.Types.Thread (ThreadRow, decodeThread)
import Bridge.Types.Todo (Todo, decodeTodo)
import Component.ChatFind (chatHome, goneWords, inChat, passed, readFrom)
import Component.Refs (noRefs)
import Component.TodosHelpers (Tab(..), noFilter)
import Component.TodosPanel as TodosPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, filter)
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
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

fromHim :: Array Todo
fromHim = row """{"id": 9, "title": "Fix the header", "kind": "for-claude", "created": 1, "done": false, "tab": "forYou", "from": {"app": "chat", "at": 1, "msg": 12}, "images": [{"id": "2026-12-23T10-11-12-345Z.png", "w": 640, "h": 480}]}"""

both :: Array Todo
both = row """{"id": 10, "title": "Pick a look", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "note": 40, "from": {"app": "chat", "at": 1, "msg": 12}}"""

card :: Array Todo
card = row """{"id": 11, "title": "Ship it?", "kind": "for-you", "created": 1, "done": false, "tab": "forYou", "source": "question", "ask": "c7", "note": 41}"""

rows :: String -> Array ThreadRow
rows s = maybe [] _.rows.items (hush (jsonParser ("{\"rows\": " <> s <> "}")) >>= decodeThread)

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
    elem "testid=ai.todos.chat.208" f `shouldEqual` true
  it "a row with no pictures has no chip and no pictures, open or not" do
    let f = facts plain [ 7 ]
    filter (contains (Pattern "pics")) f `shouldEqual` []
    filter (contains (Pattern "ai.image.")) f `shouldEqual` []
  it "a picture he sent, by its file name (to-do #3877: a row made from his message), is drawn from the bridge's shots" do
    let f = facts fromHim [ 9 ]
    elem "testid=ai.image.2026-12-23T10-11-12-345Z.png" f `shouldEqual` true
    map (map imagePath <<< _.images) fromHim `shouldEqual` [ [ Just "../v1/shots/2026-12-23T10-11-12-345Z.png" ] ]
  describe "back to the chat (to-do #3877)" do
    it "opened, a row that came from the chat has Show in chat; closed, or from nowhere, it has none" do
      elem "testid=ai.todos.chat.9" (facts fromHim [ 9 ]) `shouldEqual` true
      elem "text=Show in chat" (facts fromHim [ 9 ]) `shouldEqual` true
      elem "testid=ai.todos.chat.9" (facts fromHim []) `shouldEqual` false
      elem "testid=ai.todos.chat.7" (facts plain [ 7 ]) `shouldEqual` false
    it "it goes to the note when there is one, else to his message" do
      map chatHome (question <> fromHim <> both <> plain) `shouldEqual` [ Just "note:636", Just "msg:12", Just "note:40", Nothing ]
    it "his message is a link of its own; the note is not named a second time" do
      let f = facts both [ 10 ]
      elem "testid=ai.todos.info.msglink.10" f `shouldEqual` true
      elem "text=message #12" f `shouldEqual` true
      elem "testid=ai.todos.info.notelink.10" f `shouldEqual` false
      elem "text=note #40 and " f `shouldEqual` true
    it "a row from a note alone says so under From" do
      elem "text=note #636" (facts question [ 208 ]) `shouldEqual` true
    it "a question whose card waits in Chat has its own button there, and keeps the link to its note" do
      let f = facts card [ 11 ]
      elem "testid=ai.todos.answer.11" f `shouldEqual` true
      elem "testid=ai.todos.chat.11" f `shouldEqual` false
      elem "testid=ai.todos.info.notelink.11" f `shouldEqual` true
    it "read back from the held row after it, also when the held rows have a hole; a page past it says it is gone" do
      let held = rows """[{"kind":"msg","id":3,"t":30},{"kind":"note","id":9,"t":35},{"kind":"msg","id":20,"t":200},{"kind":"msg","id":21,"t":210},{"kind":"note","id":30,"t":220}]"""
      readFrom "msg:12" held `shouldEqual` Just 200.0
      readFrom "note:12" held `shouldEqual` Just 220.0
      readFrom "msg:40" held `shouldEqual` Just 220.0
      readFrom "msg:12" [] `shouldEqual` Nothing
      passed "msg:12" held `shouldEqual` true
      passed "msg:2" held `shouldEqual` false
      passed "note:5" held `shouldEqual` false
      inChat "msg:20" held `shouldEqual` true
      inChat "note:20" held `shouldEqual` false
    it "a message that is gone is said in plain words" do
      goneWords "msg:12" `shouldEqual` "Not found: message #12 is no longer in this chat."
      goneWords "note:5" `shouldEqual` "Not found: note #5 is no longer in this chat."
