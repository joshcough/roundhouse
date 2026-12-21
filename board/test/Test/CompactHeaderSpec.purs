-- | Compact in the header (to-dos #1479, #1492): the button sits directly left of the Settings gear, after the
-- | connection chip, on every width; no standing reason line (#1559): a blocked press shows why, beside the button.
module Test.CompactHeaderSpec where

import Prelude

import Bridge.Types.Status (decodeStatus)
import Component.Board (header, initialState)
import Component.SessionMenu (refusedText, restartHelp, whyText)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elem, elemIndex, filter, findIndex)
import Data.Either (hush)
import Data.Maybe (Maybe(..), isJust)
import Data.String (Pattern(..), contains)
import Effect.Class (liftEffect)
import Effect.Ref as Ref
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "Compact in the header (#1492)" do
  it "the button is directly left of the gear, after the connection chip; no standing reason line" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live","compact":{"ready":false,"why":"1 worker is still running."}}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
      ids = filter (contains (Pattern "testid=")) f
      at x = elemIndex x ids
    map (_ + 1) (at "testid=board.compact") `shouldEqual` at "testid=board.settingsBtn"
    (at "testid=board.conn" < at "testid=board.compact") `shouldEqual` true
    at "testid=board.compactWhy" `shouldEqual` Nothing
    elem "text=Compact waits: 1 worker is still running." f `shouldEqual` false
  it "no compact in the status: no button and no words" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live"}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
    findIndex (contains (Pattern "board.compact")) f `shouldEqual` Nothing
  it "a blocked press's answer shows at the button, in the status words" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live","compact":{"ready":false,"why":"1 question is waiting for you."}}""") >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st, now = 9000000.0, sessionRefused = Just (refusedText "compact" "1 question is waiting for you.") }))
    elem "text=The conversation was not compacted. 1 question is waiting for you." f `shouldEqual` true
    elem "testid=board.sessionRefused.close" f `shouldEqual` true
  it "a refused Clear stays in the status words, said as a failure (to-do #1834)" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser sessionJson) >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: true }) { status = st, now = 9000000.0, sessionRefused = Just "The conversation was not cleared: a turn just started." }))
    elem "testid=board.sessionRefused" f `shouldEqual` true
    elem "text=The conversation was not cleared: a turn just started." f `shouldEqual` true
    map (\x -> elem x f) [ "role=alert", "role=img", "testid=board.sessionRefused.close" ] `shouldEqual` [ true, true, true ]
  it "a refusal is one sentence saying what did not happen, then why; it shows when the buttons went meanwhile (to-do #2134)" do
    ref <- liftEffect (Ref.new "")
    refusedText "clear" "2 workers are still running." `shouldEqual` "The conversation was not cleared. 2 agents have not finished."
    refusedText "restart" "the bridge is not answering" `shouldEqual` "Claude was not restarted: the bridge is not answering."
    refusedText "compact" "" `shouldEqual` "The conversation was not compacted."
    let f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = hush (jsonParser """{"aiState":"live"}""") >>= decodeStatus, sessionRefused = Just "x" }))
    elem "testid=board.sessionRefused" f `shouldEqual` true
  it "a Restart refused for how Claude was started says how to start it; one that passes by itself does not" do
    let tail = "To make Restart work: quit Claude, then start it from your Roundhouse folder with bin/roundhouse-claude"
    whyText "restart" "Claude was not started by a Roundhouse launcher (bin/agent-console or bin/roundhouse-claude), so the bridge will not restart it." `shouldEqual` ("Restart only works when Roundhouse's launcher started Claude, and it did not start this one. " <> tail <> ".")
    whyText "restart" "Claude was started with --continue, so a restart would not start it fresh." `shouldEqual` ("Claude was started with --continue, so a restart would not start it fresh. " <> tail <> ", without that option.")
    whyText "restart" "Claude was started with a prompt, so a restart would run that prompt again." `shouldEqual` ("Claude was started with a prompt, so a restart would run that prompt again. " <> tail <> ", without a prompt.")
    map (isJust <<< restartHelp) [ "tmux is not installed.", "Claude is not running inside tmux.", "Claude's tmux pane is gone.", "Claude is not running in the tmux pane it started in." ] `shouldEqual` [ true, true, true, true ]
    map (isJust <<< restartHelp) [ "", "Claude is being restarted.", "Still checking that Claude can be restarted.", "tmux refused: no server" ] `shouldEqual` [ false, false, false, false ]
    whyText "clear" "Claude's tmux pane is gone." `shouldEqual` "Claude's tmux pane is gone."
  it "the menu says agent, as the Work lane does: the bridge's reason, Restart's line and its question" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser """{"aiState":"live","compact":{"ready":false,"why":"1 worker is still running."},"session":{"clear":{"ready":false,"why":"2 workers are still running."},"restart":{"ready":true,"why":"","midTurn":false,"workers":1,"cards":0}}}""") >>= decodeStatus
      base = (initialState { key: "k", token: ref, native: false }) { status = st, sessionMenu = true }
      f = htmlFacts (header base) <> htmlFacts (header (base { sessionAsk = Just "restart" }))
    elem "text=Not now: 1 agent has not finished." f `shouldEqual` true
    elem "text=Not now: 2 agents have not finished." f `shouldEqual` true
    filter (contains (Pattern "worker")) f `shouldEqual` []
  -- story #357: with `session` (Clear and Restart) the header draws one Claude chip in Compact's place, opening a menu
  it "with session: one Claude chip directly left of the gear, no separate Compact button" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser sessionJson) >>= decodeStatus
      f = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st }))
      ids = filter (contains (Pattern "testid=")) f
      at x = elemIndex x ids
    map (_ + 1) (at "testid=board.session") `shouldEqual` at "testid=board.settingsBtn"
    at "testid=board.compact" `shouldEqual` Nothing
    at "testid=board.sessionMenu" `shouldEqual` Nothing
  it "the open menu lists Compact, Clear and Restart; a greyed one says why; Restart's question names what stops" do
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser sessionJson) >>= decodeStatus
      base = (initialState { key: "k", token: ref, native: false }) { status = st, sessionMenu = true }
      f = htmlFacts (header base)
      g = htmlFacts (header (base { sessionAsk = Just "restart" }))
    map (\k -> elem ("testid=board.session." <> k) f) [ "compact", "clear", "restart" ] `shouldEqual` [ true, true, true ]
    elem "text=Not now: Claude is in the middle of a turn." f `shouldEqual` true
    elem "text=Restart Claude?" g `shouldEqual` true
    elem "text=Claude quits and starts again in the same folder and profile, with an empty conversation. It is in the middle of a turn: that turn stops. 2 running agents stop with it. 1 waiting card closes. To-dos, stories and files stay." g `shouldEqual` true
    elem "text=Restart Claude" g `shouldEqual` true
    elem "text=Cancel" g `shouldEqual` true
  -- to-do #2064: Compact asks what Claude should keep
  it "Compact's box: the question, Cancel and Compact; no menu items behind it; the note and the bridge's reason stay after a failure" do
    ref <- liftEffect (Ref.new "")
    let
      st c = hush (jsonParser ("""{"aiState":"live","compact":""" <> c <> "}")) >>= decodeStatus
      idle = """{"ready":true,"why":"","noteMax":10}"""
      base = (initialState { key: "k", token: ref, native: false }) { status = st idle, sessionMenu = true, sessionAsk = Just "compact" } -- an older bridge: no `session`
      facts s note busy error = htmlFacts (header (s { compactBox = { note, busy, error } }))
      f = facts base "" false Nothing
      failed = facts base "the plan" false (Just "tmux refused")
    map (\x -> elem x f) [ "text=What should Claude keep? (optional)", "testid=board.compact.note", "text=Cancel", "testid=board.compact.send", "testid=board.session.clear" ] `shouldEqual` [ true, true, true, true, false ]
    elem "text=tmux refused" failed `shouldEqual` true
    elem "text=Compacting..." (facts base "the plan" true Nothing) `shouldEqual` true
    elem "text=The note is too long: take out 2 characters." (facts base "123456789012" false Nothing) `shouldEqual` true
    elem "text=Not now: Claude is in the middle of a turn." (facts (base { status = st """{"ready":false,"why":"Claude is in the middle of a turn.","noteMax":10}""" }) "" false Nothing) `shouldEqual` true
  where
  sessionJson = """{"aiState":"live","compact":{"ready":false,"why":"Claude is in the middle of a turn."},"session":{"clear":{"ready":false,"why":"Claude is in the middle of a turn."},"restart":{"ready":true,"why":"","midTurn":true,"workers":2,"cards":1}}}"""
