-- | To-do #3300: when new versions go on: the bridge's plain records read, the Work tab's one line (nothing while nothing
-- | waits), its words, and the times a pause offers.
module Test.InstallsSpec where

import Prelude

import Bridge.Types.Installs (Installs, When(..), decodeInstalls, told)
import Component.Installs (headline, installable, nextMorning, section, tabCount, untilText)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (length)
import Data.Either (hush)
import Data.Maybe (Maybe(..), maybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)

now :: Number
now = 1798286400000.0 -- Sat Dec 26 2026, 12:00 UTC

read :: String -> String -> Maybe Installs
read w rest = hush (jsonParser ("{\"installs\": {\"when\": \"" <> w <> "\", \"except\": [], \"known\": [], \"ready\": [" <> row "a" "Notes" <> "," <> row "b" "Maps" <> "]" <> rest <> "}}")) >>= decodeInstalls
  where
  row id app = "{\"id\": \"" <> id <> "\", \"app\": \"" <> app <> "\", \"device\": \"Kitchen iPad\", \"version\": \"1.4\", \"at\": 1798286100000, \"when\": \"" <> w <> "\"}"

line :: Maybe Installs -> Maybe { text :: String, note :: String, quiet :: Boolean }
line = map (headline 0.0 now)

spec :: Spec Unit
spec = describe "new versions (to-do #3300)" do
  it "says what is ready; quiet while his word, a pause or Claude is what it waits for" do
    line (read "button" "") `shouldEqual` Just { text: "2 new versions ready", note: "", quiet: false }
    line (read "ask" "") `shouldEqual` Just { text: "2 new versions ready", note: "Waiting until you say so", quiet: true }
    line (read "button" ", \"pause\": {\"until\": 1798290000000, \"why\": \"\"}") `shouldEqual` Just { text: "2 new versions ready", note: "Installs are paused until 1:00 PM", quiet: true }
    map (\w -> map (tabCount now) (read w "")) [ "button", "ask" ] `shouldEqual` [ Just 2, Just 0 ]
    let one = told now [ "a" ] <$> read "button" ""
    line one `shouldEqual` Just { text: "1 new version ready", note: "", quiet: false }
    line (told now [ "b" ] <$> one) `shouldEqual` Just { text: "Asked Claude to install 2 new versions", note: "", quiet: true }
    map (length <<< installable (now + 660000.0)) one `shouldEqual` Just 2 -- not on after ten minutes: its Install is back
  it "draws nothing while nothing waits; an older bridge has none" do
    maybe 9 (\i -> length (section { now, tz: 0.0, folds: [], error: Nothing } (i { ready = [] }))) (read "now" "") `shouldEqual` 0
    map _.when (read "now" "") `shouldEqual` Just RightAway
    (hush (jsonParser "{\"watchers\": []}") >>= decodeInstalls) `shouldEqual` Nothing
  it "the next morning is 8:00, today's while it is still night" do
    untilText 0.0 now (nextMorning 0.0 now) `shouldEqual` "8:00 AM tomorrow"
    untilText 0.0 (now - 36000000.0) (nextMorning 0.0 (now - 36000000.0)) `shouldEqual` "8:00 AM"
    untilText 300.0 now (nextMorning 300.0 now) `shouldEqual` "8:00 AM tomorrow"
