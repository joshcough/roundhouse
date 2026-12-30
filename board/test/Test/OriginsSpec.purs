-- | Story #625: where his messages came from: the words, the filter with Claude's answers, the apps left out, and what an
-- | older bridge or message shows.
module Test.OriginsSpec (spec) where

import Prelude

import Bridge.Types.Origins (decodeOrigins, noOrigins)
import Bridge.Types.Thread (ThreadRow(..), decodeThread, starKey)
import Component.Origins (anyOn, choices, decodeFilter, encodeFilter, mainRows, newHidden, noFilter, settingsOf, toggle, viewRows, worthIt)
import Data.Array (mapMaybe)
import Data.Maybe (Maybe(..), maybe)
import Foreign.Object as O
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Utils.Json (obj, parse)

rows :: Array ThreadRow
rows = maybe [] (_.rows.items) (parse json >>= decodeThread)
  where
  json =
    """{"rev":"r","rows":[
    {"kind":"msg","id":1,"t":1,"text":"old","origin":"Web"},
    {"kind":"msg","id":2,"t":2,"text":"older app","origin":"iPhone","from":{"device":"sams-iphone.local","own":true}},
    {"kind":"note","id":10,"t":3,"text":"to 2","replyTo":{"kind":"msg","id":2,"snippet":"x"}},
    {"kind":"msg","id":3,"t":4,"text":"tune","origin":"Mac app","from":{"app":"Tune Lab Dev","version":"1.2","device":"Sam's MacBook Pro","kind":"Mac"}},
    {"kind":"note","id":11,"t":5,"text":"to 3","replyTo":{"kind":"msg","id":3,"snippet":"x"}},
    {"kind":"note","id":12,"t":6,"text":"by itself"},
    {"kind":"msg","id":4,"t":7,"text":"web","origin":"Web","from":{"device":"Sam's MacBook Pro","kind":"Mac","own":true}},
    {"kind":"msg","id":5,"t":8,"text":"nothing known"}]}"""

keys :: Array ThreadRow -> Array String
keys = map starKey

saidBy :: Array ThreadRow -> Array String
saidBy = mapMaybe case _ of
  Msg m -> m.origin
  _ -> Nothing

view :: { apps :: Array String, devices :: Array String } -> Array String -> Array ThreadRow
view f only = viewRows { origins: noOrigins { only = only }, filter: { apps: f.apps, devices: f.devices, at: 0.0 }, keep: [] } rows

spec :: Spec Unit
spec = describe "where messages came from (story #625)" do
  it "says the app and the device; an older message says what it has, one that says nothing gets nothing" do
    saidBy (view { apps: [], devices: [] } []) `shouldEqual` [ "Web", "iPhone", "Tune Lab Dev · MacBook Pro", "Web · MacBook Pro" ]
    let named = viewRows { origins: noOrigins { names = O.singleton "sams-macbook-pro" "Desk" }, filter: noFilter, keep: [] } rows
    saidBy named `shouldEqual` [ "Web", "iPhone", "Tune Lab Dev · Desk", "Web · Desk" ]
  it "narrows to several apps and devices, with the answers to what is shown" do
    keys (view { apps: [ "Tune Lab Dev" ], devices: [] } []) `shouldEqual` [ "msg:3", "note:11" ]
    keys (view { apps: [ "Tune Lab Dev", "Web" ], devices: [] } []) `shouldEqual` [ "msg:1", "msg:3", "note:11", "msg:4" ]
    keys (view { apps: [], devices: [ "sams-macbook-pro", "sams-iphone" ] } []) `shouldEqual` [ "msg:2", "note:10", "msg:3", "note:11", "msg:4" ]
    keys (view { apps: [ "Web" ], devices: [ "sams-macbook-pro" ] } []) `shouldEqual` [ "msg:4" ]
    keys (viewRows { origins: noOrigins, filter: noFilter { apps = [ "Web" ] }, keep: [ "msg:5", "note:12" ] } rows) `shouldEqual` [ "msg:1", "note:12", "msg:4", "msg:5" ]
  it "leaves an app's messages and their answers to that app; never this chat's own" do
    keys (mainRows [ "Tune Lab Dev", "Web" ] rows) `shouldEqual` [ "msg:1", "msg:2", "note:10", "note:12", "msg:4", "msg:5" ]
    keys (viewRows { origins: noOrigins { only = [ "Tune Lab Dev" ] }, filter: noFilter, keep: [ "note:11" ] } rows) `shouldEqual` [ "msg:1", "msg:2", "note:10", "note:11", "note:12", "msg:4", "msg:5" ]
  it "offers each app and device once, and is kept as text" do
    let c = choices noOrigins noFilter rows
    map _.name c.apps `shouldEqual` [ "Tune Lab Dev", "Web" ]
    map _.name c.devices `shouldEqual` [ "iPhone", "MacBook Pro" ]
    worthIt noOrigins noFilter rows `shouldEqual` true
    worthIt noOrigins noFilter [] `shouldEqual` false
    let f = toggle true "desk" 5.0 (toggle false "Web" 3.0 noFilter)
    decodeFilter (encodeFilter f) `shouldEqual` { apps: [ "Web" ], devices: [ "desk" ], at: 3.0 }
    anyOn (toggle true "desk" 9.0 (toggle false "Web" 9.0 f)) `shouldEqual` false
    decodeFilter "{no" `shouldEqual` noFilter
  it "counts what came since and is not shown" do
    let f = { apps: [ "Web" ], devices: [], at: 4.0 }
    newHidden f rows (viewRows { origins: noOrigins, filter: f, keep: [] } rows) `shouldEqual` 3
    newHidden noFilter rows [] `shouldEqual` 0
  it "Settings: every device with its own name under a given one; the other apps" do
    let v = settingsOf (noOrigins { names = O.singleton "sams-macbook-pro" "Desk", only = [ "Tune Lab Dev" ] }) Nothing Nothing rows
    v.devices `shouldEqual` [ { key: "sams-macbook-pro", name: "Desk", own: "MacBook Pro" }, { key: "sams-iphone", name: "iPhone", own: "" } ]
    v.apps `shouldEqual` [ { name: "Tune Lab Dev", here: false } ]
  it "an older bridge sets nothing" do
    map decodeOrigins (parse "{\"id\":\"github\"}" >>= obj) `shouldEqual` Just noOrigins
