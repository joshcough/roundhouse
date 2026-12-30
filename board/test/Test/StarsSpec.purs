-- | Story #212: a star on any chat message (his or Claude's), one tap on and the same tap off, drawn at once on that row
-- | only; the thread's `starred` flag; the Starred list (newest message first, who and when); the one write's path and body.
module Test.StarsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (starMessage)
import Bridge.Types.Thread (ThreadRow(..), decodeRow, decodeStars, rowStarred, starKey, starParts)
import Component.ChatHelpers (Item(..), isStarred, items, keepStars, mergeRows, setStar, starLine, starWho)
import Data.Argonaut.Core (fromObject, stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (mapMaybe)
import Data.Either (Either(..), hush)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

note :: Int -> Boolean -> ThreadRow
note id starred = Note { id, t: 1000.0, from: "terminal", text: "note", routine: false, reaction: Nothing, images: [], replyTo: Nothing, starred }

msg :: Int -> Boolean -> ThreadRow
msg id starred = Msg { from: Nothing, id, t: 1500.0, text: "mine", device: Just "board", receivedAt: Nothing, deliveredAt: Nothing, readAt: Nothing, reaction: Nothing, replyTo: Nothing, origin: Nothing, starred, noReply: false }

spec :: Spec Unit
spec = describe "stars (story #212)" do
  it "the thread's starred flag is read on his rows and Claude's; absent is not starred" do
    let row s = hush (jsonParser s) >>= decodeRow
    (rowStarred <$> row """{"kind":"msg","id":3,"t":1,"text":"a","starred":true}""") `shouldEqual` Just true
    (rowStarred <$> row """{"kind":"note","id":3,"t":1,"text":"a","starred":true}""") `shouldEqual` Just true
    (rowStarred <$> row """{"kind":"note","id":4,"t":1,"text":"a"}""") `shouldEqual` Just false
  it "a key names the kind and the id, and parses back; anything else is no key" do
    map starKey [ msg 3 false, note 3 false ] `shouldEqual` [ "msg:3", "note:3" ]
    starParts "note:12" `shouldEqual` Just { kind: "note", id: 12 }
    starParts "msg:7" `shouldEqual` Just { kind: "msg", id: 7 }
    map starParts [ "todo:1", "note:", "note:x", "note:1:2", "" ] `shouldEqual` [ Nothing, Nothing, Nothing, Nothing, Nothing ]
  it "a tap stars that row only (his message #3 and Claude's note #3 are two rows); the same tap again takes it off" do
    let rows = [ note 3 false, msg 3 false, note 4 true ]
    let on = setStar "note:3" true rows
    on `shouldEqual` [ note 3 true, msg 3 false, note 4 true ]
    isStarred "msg:3" (setStar "msg:3" true rows) `shouldEqual` true
    setStar "note:3" false on `shouldEqual` rows
    isStarred "note:9" rows `shouldEqual` false
  it "a poll merged while a star is on its way keeps the drawn one on that row only (no flicker)" do
    let shown = [ note 3 true, msg 3 false ]
    let fresh = [ note 3 false, msg 3 true ]
    mergeRows shown (keepStars [ "note:3" ] shown fresh) `shouldEqual` [ note 3 true, msg 3 true ]
    keepStars [] shown fresh `shouldEqual` fresh
  it "every bubble carries its star, his and Claude's" do
    let
      got = mapMaybe
        ( case _ of
            Mine x -> Just (Tuple ("msg:" <> show x.id) x.starred)
            Theirs x -> Just (Tuple ("note:" <> show x.id) x.starred)
            _ -> Nothing
        )
        (items 0.0 2000.0 [ note 1 true, msg 2 false ])
    got `shouldEqual` [ Tuple "note:1" true, Tuple "msg:2" false ]
  it "the Starred list: read in the bridge's order (newest message first), who it is from and its time" do
    let
      list = hush (jsonParser """{"stars":[{"kind":"note","id":9,"t":86400000,"from":"terminal","text":"Summary"},{"kind":"msg","id":4,"t":3600000,"from":"you","text":"a link","gone":true},{"kind":"x"}]}""") >>= decodeStars
    map (map (\s -> Tuple s.id s.gone)) list `shouldEqual` Just [ Tuple 9 false, Tuple 4 true ]
    map (map starWho) list `shouldEqual` Just [ "Claude", "You" ]
    map (map (\s -> (starLine 0.0 86400000.0 s).at)) list `shouldEqual` Just [ "12:00 AM", "Yesterday 1:00 AM" ]
    starWho { kind: "note", id: 1, t: 0.0, from: "w-build", text: "", gone: false } `shouldEqual` "w-build"
  it "the write: POST ../v1/board/star with {kind, id, on} only" do
    let Tuple _ w = runMock (world [ Tuple "board/star" (Right (fromObject O.empty)) ]) (starMessage "note" 12 true *> starMessage "msg" 3 false)
    w.calls `shouldEqual` [ "POST ../v1/board/star", "POST ../v1/board/star" ]
    map stringify w.posted `shouldEqual` [ """{"kind":"note","id":12,"on":true}""", """{"kind":"msg","id":3,"on":false}""" ]
