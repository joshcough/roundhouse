-- | Settings > Add-ons (docs/add-ons.md, to-do #733). tests/contract/addons.json is GET /v1/addons as the bridge's own
-- | code serves it, one page per state (made by tests/addons-install.test.mjs): the board decodes each page and must
-- | draw the bridge's state, sizes and buttons, so the two cannot drift. Then the words, and the calls the buttons make.
module Test.AddonsSpec where

import Prelude

import Bridge.MockBridge (runMock, world)
import Bridge.MonadBridge (addonPost)
import Bridge.Types.Addon (Addon, AddonValue(..), AddonsPage, decodeAddonsPage)
import Component.AddonsHelpers (addonsBusy, addonsDue, assetLine, badge, buttons, detailLine, installed, jobLine, jobPct, lastLine, sizeLine, sizeText, valueText)
import Component.AddonsSettings (addonsBody)
import Data.Argonaut.Core (Json, fromBoolean, fromObject, jsonNull, toArray, toNumber, toString)
import Data.Array (elem, foldl, head, index, mapMaybe)
import Data.Either (Either(..))
import Data.Maybe (Maybe(..), fromMaybe)
import Data.Traversable (traverse)
import Data.Tuple (Tuple(..), snd)
import Effect.Aff (Aff)
import Effect.Class (liftEffect)
import Foreign.Object as O
import Halogen.HTML as HH
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (fail, shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (field, obj, parse)

load :: Aff Json
load = do
  t <- liftEffect (readTextFile UTF8 "../tests/contract/addons.json")
  case parse t of
    Just j -> pure j
    Nothing -> fail "addons.json is not JSON" *> pure jsonNull

at :: Json -> Array String -> Json
at = foldl (\j k -> fromMaybe jsonNull (obj j >>= \o -> field o k))

pageOf :: Json -> String -> Maybe AddonsPage
pageOf j name = decodeAddonsPage (at j [ "pages", name ])

echo :: Json -> String -> Maybe Addon
echo j name = pageOf j name >>= \p -> head p.addons

facts :: Maybe AddonsPage -> Array String
facts p = htmlFacts (HH.div_ (addonsBody p Nothing Nothing Nothing))

spec :: Spec Unit
spec = describe "Settings > Add-ons (to-do #733)" do
  it "the size words are the bridge's (tests/contract/addons.json sizes)" do
    j <- load
    let rows = mapMaybe (\r -> toArray r >>= \a -> Tuple <$> (index a 0 >>= toNumber) <*> (index a 1 >>= toString)) (fromMaybe [] (toArray (at j [ "sizes" ])))
    (rows == []) `shouldEqual` false
    map (\(Tuple b _) -> sizeText b) rows `shouldEqual` map snd rows
  it "every served state decodes, with the bridge's state, actions and editable" do
    j <- load
    let names = [ "notInstalled", "installing", "cancelled", "failed", "ready", "readOnly", "update", "off" ]
    map (\n -> map _.state (echo j n)) names `shouldEqual` map Just [ "not-installed", "installing", "not-installed", "not-installed", "ready", "ready", "update", "off" ]
    map (\n -> map _.actions (echo j n)) names `shouldEqual` map Just [ [ "install" ], [ "cancel" ], [ "install" ], [ "install" ], [ "check", "uninstall" ], [], [ "update", "check", "uninstall" ], [] ]
    map (\n -> map _.editable (pageOf j n)) [ "ready", "readOnly" ] `shouldEqual` [ Just true, Just false ]
    map (\a -> map (\s -> Tuple s.key s.value) a.settings) (echo j "off") `shouldEqual` Just [ Tuple "loud" (VBool true), Tuple "keep" (VNum 0.0) ]
    map _.on (echo j "off") `shouldEqual` Just false
  it "not installed (to-do #838): one state and nothing against it; Download and install with its size under it; no switch and no settings yet" do
    j <- load
    map badge (echo j "notInstalled") `shouldEqual` Just { word: "Not installed", tone: "off" }
    map sizeLine (echo j "notInstalled") `shouldEqual` Just ""
    map installed (echo j "notInstalled") `shouldEqual` Just false
    map detailLine (echo j "notInstalled") `shouldEqual` Just "From a folder on your Mac · version 1.0.0"
    map (\a -> map (assetLine (installed a)) a.assets) (echo j "notInstalled") `shouldEqual` Just [ "Not downloaded" ]
    map (\a -> map _.label (buttons a)) (echo j "notInstalled") `shouldEqual` Just [ "Download and install" ]
    let f = facts (pageOf j "notInstalled")
    for' [ "testid=board.addon.echo", "testid=board.addon.echo.state", "testid=board.addon.echo.install", "testid=board.addon.echo.installNote", "testid=board.addon.echo.details", "text=Echo", "text=Not installed", "text=Not downloaded", "text=What gets downloaded" ] \x -> elem x f `shouldEqual` true
    for' [ "testid=board.addon.echo.on", "testid=board.addon.echo.set.loud", "testid=board.addon.echo.set.keep" ] \x -> elem x f `shouldEqual` false
    elem "testid=board.addonsReadOnly" f `shouldEqual` false
  it "installing: a progress bar, the step's words, Cancel; and the page is asked again every 2 s only then" do
    j <- load
    map (\a -> map jobLine a.job) (echo j "installing") `shouldEqual` Just (Just "Installing: downloading the model, 25%")
    map (\a -> map jobPct a.job) (echo j "installing") `shouldEqual` Just (Just 25)
    map badge (echo j "installing") `shouldEqual` Just { word: "Installing", tone: "running" }
    let f = facts (pageOf j "installing")
    for' [ "testid=board.addon.echo.job", "testid=board.addon.echo.cancel", "text=Cancel", "text=Installing: downloading the model, 25%" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.addon.echo.install" f `shouldEqual` false
    addonsBusy (pageOf j "installing") `shouldEqual` true
    addonsBusy (pageOf j "ready") `shouldEqual` false
    addonsDue (pageOf j "installing") (Just 1000.0) 2500.0 `shouldEqual` false
    addonsDue (pageOf j "installing") (Just 1000.0) 3000.0 `shouldEqual` true
    addonsDue (pageOf j "ready") (Just 1000.0) 90000.0 `shouldEqual` false
  it "a failed job: its reason, Show log (the log only once opened), and Install again; a cancelled one just says so" do
    j <- load
    map (\a -> a.last >>= lastLine) (echo j "failed") `shouldEqual` Just (Just "Installing failed: boom: the download broke (exit 3)")
    map (\a -> a.last >>= lastLine) (echo j "cancelled") `shouldEqual` Just (Just "Installing was cancelled.")
    map (\a -> a.last >>= lastLine) (echo j "ready") `shouldEqual` Just Nothing
    let f = facts (pageOf j "failed")
    for' [ "testid=board.addon.echo.last", "testid=board.addon.echo.showLog", "text=Show log", "testid=board.addon.echo.install" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.addon.echo.log" f `shouldEqual` false
    let open = htmlFacts (HH.div_ (addonsBody (pageOf j "failed") Nothing (Just "echo") Nothing))
    for' [ "testid=board.addon.echo.log", "text=Hide log", "text=starting\nboom: the download broke" ] \x -> elem x open `shouldEqual` true
  it "ready: the size on this Mac, each part downloaded with its size, Check and Remove downloads (asked once); update adds Update" do
    j <- load
    map badge (echo j "ready") `shouldEqual` Just { word: "On", tone: "ok" }
    map sizeLine (echo j "ready") `shouldEqual` Just "Installed · 4 KB on your Mac"
    map installed (echo j "ready") `shouldEqual` Just true
    map (\a -> map (assetLine (installed a)) a.assets) (echo j "ready") `shouldEqual` Just [ "Downloaded, 4 KB" ]
    map (\a -> map _.label (buttons a)) (echo j "ready") `shouldEqual` Just [ "Check it works", "Remove downloads" ]
    map (\a -> map _.label (buttons a)) (echo j "update") `shouldEqual` Just [ "Update", "Check it works", "Remove downloads" ]
    map badge (echo j "update") `shouldEqual` Just { word: "Update ready", tone: "warn" }
    -- switched off, its downloads still there: Off, and still "Installed"
    map (\a -> let o = a { state = "off", on = false } in { b: badge o, line: sizeLine o }) (echo j "ready") `shouldEqual` Just { b: { word: "Off", tone: "off" }, line: "Installed · 4 KB on your Mac" }
    let f = facts (pageOf j "ready")
    for' [ "testid=board.addon.echo.on", "testid=board.addon.echo.check", "testid=board.addon.echo.uninstall", "testid=board.addon.echo.set.loud", "testid=board.addon.echo.set.keep", "text=On" ] \x -> elem x f `shouldEqual` true
    elem "testid=board.addon.echo.install" f `shouldEqual` false
    elem "testid=board.addon.echo.removeAsk" f `shouldEqual` false
    let asking = htmlFacts (HH.div_ (addonsBody (pageOf j "ready") Nothing Nothing (Just "echo")))
    for' [ "testid=board.addon.echo.removeAsk", "testid=board.addon.echo.removeYes", "testid=board.addon.echo.removeNo", "text=Remove downloads", "text=Keep" ] \x -> elem x asking `shouldEqual` true
    elem "testid=board.addon.echo.uninstall" asking `shouldEqual` false
  it "on the app's board: read-only (no buttons), and says where to install" do
    j <- load
    let f = facts (pageOf j "readOnly")
    elem "testid=board.addonsReadOnly" f `shouldEqual` true
    elem "text=To install or change an add-on, open Settings on the Mac's own board." f `shouldEqual` true
    for' [ "testid=board.addon.echo.check", "testid=board.addon.echo.uninstall", "testid=board.addon.echo.install" ] \x -> elem x f `shouldEqual` false
  it "not read yet, a refusal's words, and a linked part" do
    elem "testid=board.addonsNone" (facts Nothing) `shouldEqual` true
    elem "testid=board.addonsError" (htmlFacts (HH.div_ (addonsBody Nothing (Just "needs 3 GB free; this Mac has 1.2 GB") Nothing Nothing))) `shouldEqual` true
    assetLine true { id: "model", label: "Note model", present: true, bytes: 2300000000.0, linked: true } `shouldEqual` "Downloaded, 2.3 GB (kept in another folder)"
    -- a part that is there before the add-on is installed is not called downloaded
    assetLine false { id: "model", label: "Note model", present: true, bytes: 2300000000.0, linked: false } `shouldEqual` "Already on your Mac, 2.3 GB"
    map valueText [ VNum 50.0, VNum 0.5, VStr "fast", VBool true ] `shouldEqual` [ "50", "0.5", "fast", "on" ]
  it "the calls: a change goes to POST /v1/addons/<id>, a job to POST /v1/addons/<id>/<action>" do
    let w = snd (runMock (world [ Tuple "addons" (Right (fromObject O.empty)) ]) (addonPost "echo" "" (fromObject (O.fromFoldable [ Tuple "on" (fromBoolean false) ])) *> addonPost "echo" "install" (fromObject O.empty) *> addonPost "echo" "cancel" (fromObject O.empty)))
    w.calls `shouldEqual` [ "POST ../v1/addons/echo", "POST ../v1/addons/echo/install", "POST ../v1/addons/echo/cancel" ]
  where
  for' xs f = void (traverse f xs)
