-- | #2002: his tapbacks from the board's chat: Roundhouse's five in its order, the toggle (the same one again takes it off),
-- | the optimistic draw touching only that note, and the one write's path and body.
module Test.ReactionsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (reactNote, sendMessage)
import Bridge.Types.Thread (ThreadRow(..))
import Component.ChatHelpers (Item(..), items, keepReactions, mergeRows, noteReaction, reactionAfter, reactions, setReaction)
import Data.Argonaut.Core (fromObject, stringify)
import Data.Array (mapMaybe)
import Data.Either (Either(..))
import Data.Int (toNumber)
import Data.Maybe (Maybe(..))
import Data.Tuple (Tuple(..))
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

note :: Int -> Maybe String -> ThreadRow
note id reaction = Note { id, t: 1000.0 + toNumber id, from: "terminal", text: "note " <> show id, routine: false, reaction, images: [], replyTo: Nothing, starred: false }

msg :: Int -> ThreadRow
msg id = Msg { from: Nothing, id, t: 1500.0, text: "mine", device: Just "board", receivedAt: Nothing, deliveredAt: Nothing, readAt: Nothing, reaction: Just "👍", replyTo: Nothing, origin: Nothing, starred: false, noReply: false }

spec :: Spec Unit
spec = describe "tapbacks (#2002)" do
  it "the bar is Roundhouse's five, in its order; the bridge's own set" do
    reactions `shouldEqual` [ "❤️", "👍", "👎", "‼️", "❓" ]
  it "a tap sets one, another replaces it, the same one again sends \"\" (takes it off)" do
    reactionAfter Nothing "❤️" `shouldEqual` "❤️"
    reactionAfter (Just "❤️") "👍" `shouldEqual` "👍"
    reactionAfter (Just "❤️") "❤️" `shouldEqual` ""
  it "drawn at once on that note only: his message (with the AI's tapback) and other notes are untouched; \"\" clears" do
    let rows = [ note 1 Nothing, msg 1, note 2 (Just "❓") ]
    let after = setReaction 1 "‼️" rows
    noteReaction 1 after `shouldEqual` Just "‼️"
    noteReaction 2 after `shouldEqual` Just "❓"
    (after `shouldEqual` [ note 1 (Just "‼️"), msg 1, note 2 (Just "❓") ])
    noteReaction 2 (setReaction 2 "" after) `shouldEqual` Nothing
    noteReaction 9 rows `shouldEqual` Nothing
  it "a poll merged while a tapback is in flight keeps the drawn one on that note only (no flicker); the rest is fresh" do
    let shown = [ note 1 (Just "‼️"), msg 1, note 2 Nothing ]
    let fresh = [ note 1 Nothing, note 2 (Just "❓") ]
    let merged = mergeRows shown (keepReactions [ 1 ] shown fresh)
    noteReaction 1 merged `shouldEqual` Just "‼️"
    noteReaction 2 merged `shouldEqual` Just "❓"
    noteReaction 1 (mergeRows shown (keepReactions [] shown fresh)) `shouldEqual` Nothing
    keepReactions [ 2 ] shown fresh `shouldEqual` [ note 1 Nothing, note 2 Nothing ]
  it "the bubble carries the note's tapback" do
    let
      theirs = mapMaybe
        ( case _ of
            Theirs x -> Just (Tuple x.id x.reaction)
            _ -> Nothing
        )
        (items 0.0 0.0 [ note 1 (Just "👎"), note 2 Nothing ])
    theirs `shouldEqual` [ Tuple 1 (Just "👎"), Tuple 2 Nothing ]
  it "the write: POST ../v1/inbox/react with {note, emoji} only (no app: the bridge keeps it to the board's thread)" do
    let Tuple _ w = runMock (world [ Tuple "inbox/react" (Right (fromObject O.empty)) ]) (reactNote 12 "❤️" *> reactNote 12 "")
    w.calls `shouldEqual` [ "POST ../v1/inbox/react", "POST ../v1/inbox/react" ]
    map stringify w.posted `shouldEqual` [ """{"note":12,"emoji":"❤️"}""", """{"note":12,"emoji":""}""" ]
  it "#2006 Fix it: one POST ../v1/terminal with {text} only, the board's usual keyed send" do
    let Tuple _ w = runMock (world [ Tuple "v1/terminal" (Right (fromObject O.empty)) ]) (sendMessage "Fix change shop-api!41: pipeline failed")
    w.calls `shouldEqual` [ "POST ../v1/terminal" ]
    map stringify w.posted `shouldEqual` [ """{"text":"Fix change shop-api!41: pipeline failed"}""" ]
