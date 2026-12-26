-- | The board's entry: in the app's bundle (Bridge.Native.available) every call goes to the app (NativeM); anywhere
-- | else read the key from the page and fetch with AppM's Env. One component either way.
module Main
  ( main
  ) where

import Prelude

import AppM (runAppM)
import Bridge.Link as Link
import Bridge.Native as Native
import Component.Board as Board
import Effect (Effect)
import Effect.Ref as Ref
import Halogen as H
import Halogen.Aff as HA
import Halogen.VDom.Driver (runUI)
import NativeM (runNativeM)
import Component.ChatHelpers (composerHeight)
import Utils.Dom (growComposer)
import Utils.TextSize as TextSize
import Utils.RowFit as RowFit
import Utils.Keyboard as Keyboard
import Utils.MessageBox as MessageBox
import Utils.Meta (metaContent, showFailure)
import Utils.PasteGuard as PasteGuard
import Utils.PickMenu as PickMenu
import Data.Either (either)
import Effect.Aff (message, runAff_)

main :: Effect Unit
main = do
  void TextSize.restore -- to-do #760: the saved Text size, before anything is drawn
  Link.install -- to-do #351: a browser's profiles; on another bridge's profile, the app's path (Native.available)
  native <- Native.available
  key <- metaContent "board-key" -- read (and the meta removed) either way; in the app it is empty and never sent
  token <- Ref.new ""
  app <- Native.inApp
  when app Native.markApp
  when app Native.installStopSeen
  growComposer composerHeight
  RowFit.install -- to-do #1272: a closed to-do row's meta on one line, the rest in "+N"
  Keyboard.install -- to-do #2244: typing on a phone, the messages and the box get the screen
  PasteGuard.install -- to-do #3114: a dictation app that presses Command-V again pastes once
  MessageBox.install -- #527: the message box that shows formatting as he types
  PickMenu.install -- to-do #3383: the board's own drop-down
  runAff_ (either (showFailure <<< message) pure) do
    body <- HA.awaitBody
    if native then void $ runUI (H.hoist runNativeM Board.component) { key: "", token, native } body
    else void $ runUI (H.hoist (runAppM { key, token }) Board.component) { key, token, native } body
