-- | The board's entry: in the app's bundle (Bridge.Native.available) every call goes to the app (NativeM); anywhere
-- | else read the key from the page and fetch with AppM's Env. One component either way.
module Main
  ( main
  ) where

import Prelude

import AppM (runAppM)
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
import Utils.Meta (metaContent, showFailure)
import Data.Either (either)
import Effect.Aff (message, runAff_)

main :: Effect Unit
main = do
  native <- Native.available
  key <- metaContent "board-key" -- read (and the meta removed) either way; in the app it is empty and never sent
  token <- Ref.new ""
  when native Native.markApp
  growComposer composerHeight
  runAff_ (either (showFailure <<< message) pure) do
    body <- HA.awaitBody
    if native then void $ runUI (H.hoist runNativeM Board.component) { key: "", token, native } body
    else void $ runUI (H.hoist (runAppM { key, token }) Board.component) { key, token, native } body
