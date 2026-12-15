-- | Settings' Text size (to-do #760, msg #899: "didn't we have a font size setting? The text is too small for me"):
-- | five steps with Default the old look, the keys that are saved, the app's own steps both ways, the `shell` event's
-- | textSize, the message the page sends the app, and the row in Settings with the chosen step pressed.
module Test.TextSizeSpec where

import Prelude

import Data.String (Pattern(..), contains)
import Bridge.Types.Shell (browserShell, decodeShellEvent, textSizeMessage)
import Component.Settings (sheet, textSizeRow)
import Component.SettingsTab (Tab(..))
import Data.Argonaut.Core (stringify)
import Data.Array (elem, filter, length)
import Data.Maybe (Maybe(..))
import Data.Traversable (for_)
import Test.PhoneSpec (settingsFacts)
import Test.ShellSpec (view)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (parse)
import Utils.TextSize (TextSize(..), all, fromKey, fromNativeStep, key, label, nativeStep, scale)

shellWith :: String -> String
shellWith extra = """{"kind": "shell", "active": "A", "profiles": [{"id": "A", "name": "Work"}]""" <> extra <> "}"

spec :: Spec Unit
spec = describe "Settings: Text size (to-do #760)" do
  it "five steps, smallest first; Default is the board as it was (scale 1) and each later step is larger" do
    all `shouldEqual` [ Small, Default, Large, ExtraLarge, Huge ]
    scale Default `shouldEqual` 1.0
    map scale all `shouldEqual` [ 0.9, 1.0, 1.15, 1.3, 1.5 ]
    map label all `shouldEqual` [ "Small", "Default", "Large", "Extra large", "Huge" ]

  it "the saved key reads back as the same step; anything else is no choice" do
    for_ all \t -> fromKey (key t) `shouldEqual` Just t
    fromKey "" `shouldEqual` Nothing
    fromKey "enormous" `shouldEqual` Nothing

  it "the app's own steps (BridgeChat TextSize: -1, 0, 2, 4, 6) map both ways" do
    map nativeStep all `shouldEqual` [ -1, 0, 2, 4, 6 ]
    for_ all \t -> fromNativeStep (nativeStep t) `shouldEqual` Just t
    fromNativeStep 1 `shouldEqual` Nothing

  it "the app's shell event carries its Text size; none, null or a step that is not one of the five is no choice" do
    (parse (shellWith """, "textSize": 4""") >>= decodeShellEvent <#> _.textSize) `shouldEqual` Just (Just ExtraLarge)
    (parse (shellWith """, "textSize": -1""") >>= decodeShellEvent <#> _.textSize) `shouldEqual` Just (Just Small)
    (parse (shellWith "") >>= decodeShellEvent <#> _.textSize) `shouldEqual` Just Nothing
    (parse (shellWith """, "textSize": null""") >>= decodeShellEvent <#> _.textSize) `shouldEqual` Just Nothing
    (parse (shellWith """, "textSize": 3""") >>= decodeShellEvent <#> _.textSize) `shouldEqual` Just Nothing
    (parse (shellWith """, "textSize": 2.5""") >>= decodeShellEvent <#> _.textSize) `shouldEqual` Just Nothing
    browserShell.textSize `shouldEqual` Nothing

  it "the page tells the app the new step: {v: 1, op: textSize, step}" do
    stringify (textSizeMessage Huge) `shouldEqual` """{"v":1,"op":"textSize","step":6}"""
    stringify (textSizeMessage Small) `shouldEqual` """{"v":1,"op":"textSize","step":-1}"""

  it "Settings shows Text size with five buttons, in a browser and in the app; nothing chosen presses Default" do
    let f = settingsFacts (sheet ((view browserShell false) { tab = General }))
    elem "testid=board.textSize" f `shouldEqual` true
    elem "text=Text size" f `shouldEqual` true
    for_ all \t -> elem ("testid=board.textSize." <> key t) f `shouldEqual` true
    for_ all \t -> elem ("aria=" <> label t) f `shouldEqual` true -- each step is an A of its size, named for a screen reader
    elem "text=Now: Default." f `shouldEqual` true -- the chosen step in words, not by colour alone (to-do #838)
    pressed (textSizeRow Default) `shouldEqual` 1
    elem "class=settings-seg-btn ts-default on" f `shouldEqual` true

  it "the chosen step is the one pressed" do
    let f = settingsFacts (sheet ((view (browserShell { textSize = Just Huge }) false) { tab = General }))
    length (filter (contains (Pattern "settings-seg-btn") && contains (Pattern " on")) f) `shouldEqual` 1
    elem "text=Now: Huge." f `shouldEqual` true
    for_ all \t -> pressed (textSizeRow t) `shouldEqual` 1
  where
  pressed h = length (filter (contains (Pattern "settings-seg-btn") && contains (Pattern " on")) (settingsFacts h))
