-- | Story #364: how much of the Claude plan is used. GET /v1/status `plan` and GET /v1/tokens `plan` decode (the
-- | bridge's usageView, from the recorded status line sample in tests/fixtures/plan-usage); the Work tab's line says what
-- | is left, when it resets and the paced worker limit, coloured only alongside the words; Settings > Tokens shows each
-- | window, a gateway's spend limit with its dollars, and with no reading the one settings line that turns it on.
module Test.PlanUsageSpec where

import Prelude

import Bridge.Types.PlanUsage (decodePacing, decodePlanUsage, dollarsOf, paceTone, planChip, windowPace)
import Component.Board (header, initialState)
import Component.PlanPopover (finishMs, finishProblem, finishStart, hoursText, pacingNow, pauseStep, pauseText, popover, rows, updatedText)
import Data.Argonaut.Parser (jsonParser)
import Data.Array (elemIndex, filter, length, mapMaybe)
import Data.Either (hush)
import Effect (Effect)
import Data.String (Pattern(..), contains)
import Effect.Class (liftEffect)
import Effect.Ref as Ref
import Bridge.Types.Status (decodeStatus)
import Bridge.Types.Tokens (decodeTokensPage)
import Component.TokensSettings (tokensBody)
import Data.Array (elem)
import Data.Foldable (for_)
import Data.Int (round)
import Data.Maybe (Maybe(..), fromMaybe, isNothing, maybe)
import Data.Tuple.Nested ((/\))
import Foreign.Object as O
import Node.Encoding (Encoding(..))
import Node.FS.Sync (readTextFile)
import Halogen.HTML as HH
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Utils.Json (arr, num, obj, parse, str)

-- 2026-12-21 12:00 UTC; the week resets 2026-12-27 09:20 UTC, the 5-hour window 2026-12-21 14:00 UTC
now :: Number
now = 1797854400000.0

planJson :: String
planJson = """{"windows":[{"key":"seven_day","label":"This week","used":41.2,"left":58.8,"resetsAt":1798361200000,"at":1797854340000,"from":"statusline"},{"key":"five_hour","label":"5-hour","used":88,"left":12,"resetsAt":1797861600000,"at":1797854340000,"from":"statusline"}],"at":1797854340000,"old":false,"limit":2,"base":3}"""

spendJson :: String
spendJson = """{"windows":[{"key":"spend_limit","label":"Spend limit","used":62.8,"left":37.2,"resetsAt":1798761600000,"at":1797854340000,"from":"statusline","usedUsd":314.12,"limitUsd":500,"period":"monthly"}],"at":1797854340000,"old":false}"""

spec :: Spec Unit
spec = do
  chipSpec
  mainSpec
  pacingSpec
  toneSpec
  finishSpec

-- to-do #3110: the one colour rule, as the bridge reads it (the shared tests/fixtures/pace-tone.json)
toneSpec :: Spec Unit
toneSpec = describe "The usage colour rule on the board (to-do #3110)" do
  it "every shared case: the week, a week cut short by a reset, the 5-hour window, the chip and the row say the fixture's colour" do
    text <- liftEffect (readTextFile UTF8 "../tests/fixtures/pace-tone.json")
    let cases = mapMaybe obj (arr (fromMaybe O.empty (parse text >>= obj)) "cases")
    (length cases > 20) `shouldEqual` true
    for_ cases \c -> do
      let
        n k = fromMaybe 0.0 (num c k)
        stop = round <$> num c "stopAt"
        name = show (n "used") <> " " <> show (n "gone") <> " " <> show stop
        want = fromMaybe "?" (str c "tone")
        pacing = { mode: "auto", max: 3, onPace: 2, ahead: 1, pauseAt: fromMaybe 100 stop, saved: true, limit: 2, rule: "auto", usedNow: Nothing, evenNow: Nothing, pin: Nothing, restarted: Nothing, weekEnd: Nothing, finishBy: Nothing }
        win key len restartedAt = { key, label: key, used: n "used", left: 0.0, resetsAt: now + (1.0 - n "gone" / 100.0) * len, at: now, usedUsd: Nothing, limitUsd: Nothing, period: Nothing, restartedAt }
        day = 86400000.0
        week = win "seven_day" (7.0 * day) Nothing
        plan ws = { windows: ws, at: Nothing, old: false, limit: Nothing, base: Nothing, pacing: Just pacing }
        toneOf = _.tone <<< windowPace now (Just pacing)
        cut = win "seven_day" (2.0 * day) (Just (now - n "gone" / 100.0 * 2.0 * day))
      (name /\ toneOf week) `shouldEqual` (name /\ want)
      (name /\ toneOf cut) `shouldEqual` (name /\ want)
      (name /\ (planChip 0.0 now (plan [ week ]) <#> _.tone)) `shouldEqual` (name /\ Just want)
      (name /\ map _.tone (rows 0.0 now (plan [ week ]))) `shouldEqual` (name /\ [ want ])
      when (fromMaybe 100 stop == 100) do
        (name /\ (paceTone (n "used") (n "gone")).tone) `shouldEqual` (name /\ want)
        (name /\ toneOf (win "five_hour" (5.0 * 3600000.0) Nothing)) `shouldEqual` (name /\ want)
  it "over pace, the pacing line's word and the row's line are drawn in the bar's colour; on pace they are plain" do
    let shown used = map (\p -> htmlFacts (popover 0.0 now true { editable: true, error: Nothing, draft: Nothing, finish: Nothing } (Just p))) (parse ("{\"windows\":[{\"key\":\"seven_day\",\"used\":" <> used <> ",\"resetsAt\":" <> show (now + 3.5 * 86400000.0) <> "}],\"pacing\":{\"mode\":\"auto\",\"max\":3,\"onPace\":1,\"ahead\":1,\"pauseAt\":95,\"limit\":1,\"rule\":\"auto\",\"usedNow\":" <> used <> ",\"evenNow\":50}}") >>= decodePlanUsage)
    (elem "text=over pace" <$> shown "63") `shouldEqual` Just true
    (elem "text=13 points ahead of the time gone: about 22 h early at an even pace" <$> shown "63") `shouldEqual` Just true
    (elem "text=Auto: on pace (55% used, 50% of the week gone) → up to 1 of 3 workers at once" <$> shown "55") `shouldEqual` Just true

-- to-do #3388: a finish time before the reset. now is Monday 12:00 UTC; the week ends Tuesday 2:00 PM UTC
finishSpec :: Spec Unit
finishSpec = describe "Finish by in the usage window (to-do #3388)" do
  let
    end = now + 26.0 * 3600000.0
    nine = now + 21.0 * 3600000.0
    win pin more = map (\p -> htmlFacts (popover 0.0 now true pin (Just p))) (parse ("{\"windows\":[{\"key\":\"seven_day\",\"used\":65,\"resetsAt\":" <> show end <> "}],\"pacing\":{\"mode\":\"manual\",\"max\":3,\"onPace\":1,\"ahead\":1,\"pauseAt\":95,\"limit\":1,\"rule\":\"on pace\",\"usedNow\":65,\"evenNow\":87" <> more <> "}}") >>= decodePlanUsage)
    closed = { editable: true, error: Nothing, draft: Nothing, finish: Nothing }
    has x = map (elem x)
  it "not set: the week's end is the time that counts, with Change; an older bridge (no weekEnd) shows nothing" do
    let f = win closed (",\"weekEnd\":" <> show end)
    has "text=Tuesday 2:00 PM, when the week ends" f `shouldEqual` Just true
    has "testid=board.planPopover.finish.change" f `shouldEqual` Just true
    has "testid=board.planPopover.finish.clear" f `shouldEqual` Just false
    has "testid=board.planPopover.finish" (win closed "") `shouldEqual` Just false
  it "set: it says so first, with where the use stands, the real reset smaller, and the way back; the row and the chip count to it" do
    let f = win closed (",\"weekEnd\":" <> show end <> ",\"finishBy\":" <> show nine)
    has "text=Finish by Tuesday 9:00 AM" f `shouldEqual` Just true
    has "text=65% used, 87% would be even · " f `shouldEqual` Just true
    has "text=under pace" f `shouldEqual` Just true
    has "text=The week itself ends Tuesday 2:00 PM. An even pace reaches 100% at your time. New work still pauses at 95%." f `shouldEqual` Just true
    has "testid=board.planPopover.finish.clear" f `shouldEqual` Just true
    let p = { mode: "auto", max: 3, onPace: 2, ahead: 1, pauseAt: 100, saved: true, limit: 2, rule: "auto", usedNow: Just 65.0, evenNow: Just 87.0, pin: Nothing, restarted: Nothing, weekEnd: Just end, finishBy: Just nine }
    pacingNow 0.0 now p `shouldEqual` "Auto: under pace (65% used, 87% of the time to finish gone) → up to 2 of 3 workers at once"
    let week = { key: "seven_day", label: "This week", used: 65.0, left: 35.0, resetsAt: end, at: now, usedUsd: Nothing, limitUsd: Nothing, period: Nothing, restartedAt: Just (now - 21.0 * 3600000.0) }
    (windowPace now (Just p) week).word `shouldEqual` "over pace"
    map _.elapsed (rows 0.0 now { windows: [ week ], at: Nothing, old: false, limit: Nothing, base: Nothing, pacing: Just p }) `shouldEqual` [ Just 0.5 ]
    map _.tip (planChip 0.0 now { windows: [ week ], at: Nothing, old: false, limit: Nothing, base: Nothing, pacing: Just p }) `shouldEqual` Just "65% of this week's plan used, resets Tuesday 2:00 PM. Finish by Tuesday 9:00 AM. Over pace."
  it "the picker starts at 9:00 AM on the week's last day, reads the viewer's zone, and takes only a time still ahead and before the reset" do
    let d = finishStart 480.0 now (end + 480.0 * 60000.0) Nothing
    d.time `shouldEqual` "09:00"
    finishMs 480.0 d `shouldEqual` Just (nine + 480.0 * 60000.0)
    (finishStart 0.0 now (now + 3.0 * 3600000.0) Nothing).time `shouldEqual` "14:00"
    finishStart 0.0 now end (Just nine) `shouldEqual` finishStart 0.0 now end Nothing
    let at t = finishProblem 0.0 now end { day: (finishStart 0.0 now end Nothing).day, time: t }
    at "13:59" `shouldEqual` Nothing
    at "14:00" `shouldEqual` Just "Pick a time before the week ends, Tuesday 2:00 PM."
    at "" `shouldEqual` Just "Pick a time."
    finishProblem 0.0 now end { day: (finishStart 0.0 now end Nothing).day - 1, time: "11:00" } `shouldEqual` Just "That time has passed. Pick a later one."

-- to-do #1952: the plan with the bridge's pacing rules (plan.pacing on GET /v1/status)
pacedJson :: String -> String
pacedJson pacing = "{\"windows\":[{\"key\":\"seven_day\",\"label\":\"This week\",\"used\":96,\"resetsAt\":" <> show (now + 86400000.0) <> "}],\"pacing\":" <> pacing <> "}"

pacingSpec :: Spec Unit
pacingSpec = describe "Pacing in the usage popover (to-do #1952)" do
  it "decodes plan.pacing; an older bridge has none and the popover shows no Pacing" do
    (parse (pacedJson "{\"onPace\":2,\"ahead\":1,\"pauseAt\":95,\"saved\":true,\"limit\":0,\"rule\":\"paused\",\"usedNow\":96.4}") >>= decodePlanUsage >>= _.pacing <#> _.onPace) `shouldEqual` Just 2
    (parse "{\"onPace\":1}" >>= decodePacing) `shouldEqual` Nothing
    f <- liftEffect (headerOpen (Just fableJson))
    elem "testid=board.planPopover.pacing" f `shouldEqual` false
  it "Manual: a stepper per rule with its value, the words for now, under a Pacing title; 100% reads Never" do
    f <- liftEffect (headerOpen (Just (pacedJson "{\"mode\":\"manual\",\"onPace\":2,\"ahead\":1,\"pauseAt\":100,\"saved\":true,\"limit\":2,\"rule\":\"on pace\"}")))
    elem "testid=board.planPopover.pacing" f `shouldEqual` true
    elem "text=Pacing" f `shouldEqual` true
    elem "text=Most workers when not over pace" f `shouldEqual` true
    elem "text=Most workers when over pace" f `shouldEqual` true
    elem "text=Pause new work when this week reaches" f `shouldEqual` true
    elem "testid=board.planPopover.pacing.onPace.less" f `shouldEqual` true
    elem "testid=board.planPopover.pacing.onPace.more" f `shouldEqual` true
    elem "testid=board.planPopover.pacing.pauseAt.more" f `shouldEqual` true
    elem "text=Never" f `shouldEqual` true
    elem "text=Manual: not over pace → up to 2 workers at once" f `shouldEqual` true
    elem "testid=board.planPopover.pacing.mode.manual" f `shouldEqual` true
    elem "testid=board.planPopover.pacing.max" f `shouldEqual` false
    elem "testid=board.planPopover.pacingReadOnly" f `shouldEqual` false
  it "the one line of why (story #505): auto with the week, manual, pinned, paused, off" do
    let p = { mode: "auto", max: 3, onPace: 2, ahead: 1, pauseAt: 95, saved: true, limit: 2, rule: "auto", usedNow: Just 38.2, evenNow: Just 51.6, pin: Nothing, restarted: Nothing, weekEnd: Nothing, finishBy: Nothing }
    pacingNow 0.0 now p `shouldEqual` "Auto: under pace (38% used, 52% of the week gone) → up to 2 of 3 workers at once"
    pacingNow 0.0 now (p { usedNow = Just 52.0 }) `shouldEqual` "Auto: on pace (52% used, 52% of the week gone) → up to 2 of 3 workers at once"
    pacingNow 0.0 now (p { usedNow = Just 70.0, limit = 1 }) `shouldEqual` "Auto: over pace (70% used, 52% of the week gone) → up to 1 of 3 workers at once"
    pacingNow 0.0 now (p { usedNow = Nothing, evenNow = Nothing, limit = 3 }) `shouldEqual` "Auto: no weekly reading yet, so the most → up to 3 of 3 workers at once"
    pacingNow 0.0 now (p { mode = "manual", rule = "ahead", limit = 1, usedNow = Just 70.0, evenNow = Just 50.0 }) `shouldEqual` "Manual: over pace (70% used, 50% of the week gone) → up to 1 worker at once"
    pacingNow 0.0 now (p { mode = "manual", rule = "ahead", limit = 0, usedNow = Nothing }) `shouldEqual` "Manual: over pace → no new workers"
    pacingNow 0.0 now (p { rule = "paused", limit = 0, usedNow = Just 96.4 }) `shouldEqual` "Paused: 96% of the week used (pause at 95%) → no new workers"
    pacingNow 0.0 now (p { mode = "off", rule = "off", limit = 3 }) `shouldEqual` "Not paced on this bridge → up to 3 workers at once"
    contains (Pattern "Pinned: up to 1 worker until ") (pacingNow 0.0 now (p { mode = "pin", rule = "pin", limit = 1, pin = Just { count: 1, until: now + 3600000.0 } })) `shouldEqual` true
    contains (Pattern ", then Auto") (pacingNow 0.0 now (p { mode = "pin", rule = "pin", limit = 1, pin = Just { count: 1, until: now + 3600000.0 } })) `shouldEqual` true
    pauseText 95 `shouldEqual` "95%"
    pauseText 100 `shouldEqual` "Never"
    hoursText 4 `shouldEqual` "4 hours"
    hoursText 1 `shouldEqual` "1 hour"
    hoursText 48 `shouldEqual` "2 days"
    hoursText 168 `shouldEqual` "1 week"
  it "pause steps (to-do #3734): ones from 90 to 100, round fives below, off at 50 and 100" do
    pauseStep false 97 `shouldEqual` 96
    pauseStep false 96 `shouldEqual` 95
    pauseStep true 97 `shouldEqual` 98
    pauseStep true 99 `shouldEqual` 100
    pauseStep false 90 `shouldEqual` 85
    pauseStep true 85 `shouldEqual` 90
    pauseStep true 89 `shouldEqual` 90
    pauseStep true 90 `shouldEqual` 91
    pauseStep true 72 `shouldEqual` 75
    pauseStep false 72 `shouldEqual` 70
    let
      off side n = map (elem ("off=board.planPopover.pacing.pauseAt." <> side) <<< htmlFacts <<< popover 0.0 now true { editable: true, error: Nothing, draft: Nothing, finish: Nothing } <<< Just)
        (parse (pacedJson ("{\"mode\":\"auto\",\"max\":3,\"onPace\":1,\"ahead\":1,\"pauseAt\":" <> show n <> ",\"limit\":2,\"rule\":\"auto\"}")) >>= decodePlanUsage)
    off "less" 50 `shouldEqual` Just true
    off "more" 50 `shouldEqual` Just false
    off "more" 100 `shouldEqual` Just true
    off "less" 100 `shouldEqual` Just false
  it "the mode switch (story #505): Auto shows Most workers and the pause; off shows only the switch; a pin draft shows its count, length and Pin" do
    case parse (pacedJson "{\"mode\":\"auto\",\"max\":3,\"onPace\":1,\"ahead\":1,\"pauseAt\":95,\"saved\":true,\"limit\":2,\"rule\":\"auto\",\"usedNow\":38,\"evenNow\":52}") >>= decodePlanUsage of
      Just p -> do
        let f = htmlFacts (popover 0.0 now true { editable: true, error: Nothing, draft: Nothing, finish: Nothing } (Just p))
        elem "text=Auto: under pace (38% used, 52% of the week gone) → up to 2 of 3 workers at once" f `shouldEqual` true
        elem "testid=board.planPopover.pacing.max" f `shouldEqual` true
        elem "text=Most workers" f `shouldEqual` true
        elem "testid=board.planPopover.pacing.pauseAt" f `shouldEqual` true
        elem "testid=board.planPopover.pacing.onPace" f `shouldEqual` false
        elem "aria-pressed=true" f `shouldEqual` true
        let d = htmlFacts (popover 0.0 now true { editable: true, error: Nothing, draft: Just { count: 2, hours: 4 }, finish: Nothing } (Just p))
        elem "testid=board.planPopover.pacing.pinCount" d `shouldEqual` true
        elem "text=4 hours" d `shouldEqual` true
        elem "text=Pin 2 workers" d `shouldEqual` true
        elem "testid=board.planPopover.pacing.pinCancel" d `shouldEqual` true
        elem "testid=board.planPopover.pacing.max" d `shouldEqual` false
        elem "testid=board.planPopover.pacing.pinNotYet" d `shouldEqual` true
        elem "text=Not pinned yet: pick how many and how long, then Pin." d `shouldEqual` true
        elem "text=Pause new workers" (htmlFacts (popover 0.0 now true { editable: true, error: Nothing, draft: Just { count: 0, hours: 4 }, finish: Nothing } (Just p))) `shouldEqual` true
      Nothing -> true `shouldEqual` false
    case parse (pacedJson "{\"mode\":\"off\",\"max\":3,\"onPace\":3,\"ahead\":3,\"pauseAt\":100,\"saved\":false,\"limit\":3,\"rule\":\"off\"}") >>= decodePlanUsage of
      Just p -> do
        let f = htmlFacts (popover 0.0 now true { editable: true, error: Nothing, draft: Nothing, finish: Nothing } (Just p))
        elem "testid=board.planPopover.pacing.offHint" f `shouldEqual` true
        elem "testid=board.planPopover.pacing.pauseAt" f `shouldEqual` false
        elem "aria-pressed=true" f `shouldEqual` false
      Nothing -> true `shouldEqual` false
  it "a reset partway through the week: its one line, Undo while only marked by hand; from half used, the button that says it" do
    let
      shown extra = map (\p -> htmlFacts (popover 0.0 now true { editable: true, error: Nothing, draft: Nothing, finish: Nothing } (Just p))) (parse (pacedJson ("{\"mode\":\"auto\",\"max\":4,\"onPace\":1,\"ahead\":1,\"pauseAt\":95,\"limit\":2,\"rule\":\"auto\"," <> extra <> "}")) >>= decodePlanUsage)
      reset = "\"usedNow\":10,\"evenNow\":12,\"restartedAt\":" <> show now <> ",\"endsAt\":" <> show (now + 86400000.0)
      has t = map (elem t)
    has "testid=board.planPopover.pacing.restarted" (shown reset) `shouldEqual` Just true
    has "text=Auto: on pace (10% used, 12% of the time since the reset gone) → up to 2 of 4 workers at once" (shown reset) `shouldEqual` Just true
    has "testid=board.planPopover.pacing.undoReset" (shown reset) `shouldEqual` Just false
    has "testid=board.planPopover.pacing.undoReset" (shown (reset <> ",\"byHand\":true")) `shouldEqual` Just true
    has "text=I reset it now" (shown "\"usedNow\":97,\"evenNow\":70") `shouldEqual` Just true
    has "text=I reset it now" (shown "\"usedNow\":40,\"evenNow\":70") `shouldEqual` Just false
  it "read-only on the app's board, and the bridge's refusal shown as an alert" do
    case parse (pacedJson "{\"onPace\":1,\"ahead\":1,\"pauseAt\":95,\"limit\":1,\"rule\":\"on pace\"}") >>= decodePlanUsage of
      Just p -> do
        let f = htmlFacts (popover 0.0 now true { editable: false, error: Just "Ahead of pace can't allow more workers than on pace.", draft: Nothing, finish: Nothing } (Just p))
        elem "testid=board.planPopover.pacingReadOnly" f `shouldEqual` true
        elem "testid=board.planPopover.pacingError" f `shouldEqual` true
        elem "role=alert" f `shouldEqual` true
      Nothing -> true `shouldEqual` false

mainSpec :: Spec Unit
mainSpec = describe "Plan usage (story #364)" do
  it "GET /v1/status `plan` decodes; an older bridge or no reading: Nothing" do
    let st = parse ("{\"plan\": " <> planJson <> "}") >>= decodeStatus
    (map (map _.key) (st >>= _.plan <#> _.windows)) `shouldEqual` Just [ "seven_day", "five_hour" ]
    (st >>= _.plan >>= _.limit) `shouldEqual` Just 2
    isNothing (parse "{}" >>= decodeStatus >>= _.plan) `shouldEqual` true
    isNothing (parse "{\"windows\": []}" >>= decodePlanUsage) `shouldEqual` true
  it "Settings > Tokens: each window with what is left; with no reading, the settings line that turns it on" do
    let
      facts j = htmlFacts (HH.div_ (tokensBody true now (parse j >>= decodeTokensPage) Nothing { used: Nothing, reset: Nothing, error: Nothing }))
      with = facts ("{\"switches\": [], \"plan\": " <> planJson <> "}")
      none = facts "{\"switches\": [], \"planCommand\": \"node ~/rh/tools/statusline-usage.mjs\"}"
      spend = facts ("{\"switches\": [], \"plan\": " <> spendJson <> "}")
    elem "testid=board.tokensPlan.seven_day" with `shouldEqual` true
    elem "text=59% left (41% used)" with `shouldEqual` true
    elem "text=12% left (88% used)" with `shouldEqual` true
    elem "testid=board.tokensPlanNone" with `shouldEqual` false
    elem "testid=board.tokensPlanNone" none `shouldEqual` true
    elem "text=\"statusLine\": {\"type\": \"command\", \"command\": \"node ~/rh/tools/statusline-usage.mjs\"}," none `shouldEqual` true
    elem "text=37% left (63% used), $314 of $500 a month used" spend `shouldEqual` true

-- msg #1848: the plan chip on the top bar, left of the connection chip, on every tab
chipJson :: Number -> Number -> Number -> String
chipJson week weekReset five = "{\"windows\":[{\"key\":\"seven_day\",\"label\":\"This week\",\"used\":" <> show week <> ",\"resetsAt\":" <> show weekReset <> "},{\"key\":\"five_hour\",\"label\":\"5-hour\",\"used\":" <> show five <> ",\"resetsAt\":1797861600000}]}"

headerFacts :: Maybe String -> Effect (Array String)
headerFacts plan = do
  ref <- Ref.new ""
  let
    st = hush (jsonParser ("{\"aiState\":\"live\"" <> maybe "" (\p -> ",\"plan\":" <> p) plan <> "}")) >>= decodeStatus
  pure (htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st, now = now })))

chipSpec :: Spec Unit
chipSpec = describe "The plan chip in the header (msg #1848)" do
  it "#2057: shows the week's percent used and nothing else (no Week, no 5h, no reset), directly left of the connection chip" do
    f <- liftEffect (headerFacts (Just (chipJson 10.0 1798361200000.0 12.0)))
    let ids = filter (contains (Pattern "testid=")) f
    elem "text=10%" f `shouldEqual` true
    ((elemIndex "testid=board.planChip" f < elemIndex "text=10%" f) && (elemIndex "text=10%" f < elemIndex "testid=board.conn" f)) `shouldEqual` true
    filter (\x -> contains (Pattern "text=") x && (contains (Pattern "Week") x || contains (Pattern "5h") x || contains (Pattern "12%") x || contains (Pattern "resets") x)) f `shouldEqual` []
    elem "testid=board.planChip.long" ids `shouldEqual` false
    (elemIndex "testid=board.planChip" ids < elemIndex "testid=board.conn" ids) `shouldEqual` true
    (parse (chipJson 10.0 1798361200000.0 12.0) >>= decodePlanUsage >>= planChip 0.0 now <#> _.text) `shouldEqual` Just "10%"
  it "#2057: Search is the magnifying glass alone, named Search for a screen reader; a VPN road's chip has its short word for a phone" do
    f <- liftEffect (headerFacts (Just (chipJson 10.0 1798361200000.0 12.0)))
    elem "testid=board.search" f `shouldEqual` true
    elem "text=Search" f `shouldEqual` false
    elem "testid=board.connWord.short" f `shouldEqual` false -- "Direct" has no shorter word
    ref <- liftEffect (Ref.new "")
    let
      st = hush (jsonParser "{\"aiState\":\"live\"}") >>= decodeStatus
      vpn = htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st, now = now, pageHost = "100.101.2.3" }))
    elem "text=Direct · VPN" vpn `shouldEqual` true
    elem "text=VPN" vpn `shouldEqual` true
    (elemIndex "testid=board.connWord" vpn < elemIndex "testid=board.connWord.short" vpn) `shouldEqual` true
  it "#2057 review: near or over the limit the chip carries a sign beside its colour; at 100% the words say used up" do
    low <- liftEffect (headerFacts (Just (chipJson 10.0 1798361200000.0 12.0)))
    elem "testid=board.planChip" low `shouldEqual` true
    elem "role=img" low `shouldEqual` false
    over <- liftEffect (headerFacts (Just (chipJson 100.0 (now + 86400000.0) 12.0)))
    (elemIndex "testid=board.planChip" over < elemIndex "role=img" over && elemIndex "role=img" over < elemIndex "text=100%" over) `shouldEqual` true
    (parse (chipJson 100.0 (now + 86400000.0) 12.0) >>= decodePlanUsage >>= planChip 0.0 now <#> _.tip <#> contains (Pattern ". Used up.")) `shouldEqual` Just true
    (parse (chipJson 96.0 (now + 86400000.0) 12.0) >>= decodePlanUsage >>= planChip 0.0 now <#> _.tip <#> contains (Pattern ". Over pace.")) `shouldEqual` Just true
  it "the title spells it out" do
    case parse (chipJson 10.0 1798361200000.0 12.0) >>= decodePlanUsage >>= planChip 0.0 now of
      Just c -> do
        c.tip `shouldEqual` "10% of this week's plan used, resets Sunday 8:47 AM. 5-hour window: 12% used, resets in 2h 00m"
        c.tone `shouldEqual` ""
      Nothing -> false `shouldEqual` true
  it "warn when over pace; bad when far over" do
    -- week resets in 6 days (1 day gone = 14%): 41% used is 27 points ahead
    (parse (chipJson 41.0 (now + 6.0 * 86400000.0) 1.0) >>= decodePlanUsage >>= planChip 0.0 now <#> _.tone) `shouldEqual` Just "warn"
    (parse (chipJson 91.0 (now + 6.0 * 86400000.0) 1.0) >>= decodePlanUsage >>= planChip 0.0 now <#> _.tone) `shouldEqual` Just "bad"
    (parse (chipJson 10.0 (now + 6.0 * 86400000.0) 1.0) >>= decodePlanUsage >>= planChip 0.0 now <#> _.tone) `shouldEqual` Just ""
  it "hidden with no reading" do
    f <- liftEffect (headerFacts Nothing)
    elem "testid=board.planChip" f `shouldEqual` false
  it "a tap opens the breakdown popover, not Settings: closed, no popover or backdrop" do
    f <- liftEffect (headerFacts (Just (chipJson 10.0 1798361200000.0 12.0)))
    elem "testid=board.planChip" f `shouldEqual` true
    elem "testid=board.planPopover" f `shouldEqual` false
    elem "testid=board.planBackdrop" f `shouldEqual` false
  it "open: a row per window incl. a per-model week, the spend limit, updated, a Usage settings link, and a backdrop" do
    f <- liftEffect (headerOpen (Just fableJson))
    elem "testid=board.planPopover" f `shouldEqual` true
    elem "testid=board.planBackdrop" f `shouldEqual` true
    elem "testid=board.planPopover.row.seven_day" f `shouldEqual` true
    elem "testid=board.planPopover.row.five_hour" f `shouldEqual` true
    elem "testid=board.planPopover.row.seven_day_fable" f `shouldEqual` true
    elem "testid=board.planPopover.row.spend_limit" f `shouldEqual` true
    elem "text=This week\x2c Fable" f `shouldEqual` true
    elem "text=Updated 5m ago" f `shouldEqual` true
    elem "text=Usage settings" f `shouldEqual` true
  it "rows: fixed order, and the time-gone tick per window" do
    case parse fableJson >>= decodePlanUsage of
      Just p -> do
        map _.key (rows 0.0 now p) `shouldEqual` [ "seven_day", "five_hour", "seven_day_fable", "spend_limit" ]
        map _.elapsed (rows 0.0 now p) `shouldEqual` [ Just 0.5, Just 0.5, Just 0.5, Just 0.5 ]
        updatedText now p `shouldEqual` "Updated 5m ago"
      Nothing -> false `shouldEqual` true

  it "a monthly allotment alone: the chip is 90% alone (#2057), red; the popover says This month and resets Jan 1 (the UTC day), no dollars" do
    f <- liftEffect (headerOpen (Just monthJson))
    elem "text=Month 90% · resets Jan 1" f `shouldEqual` false
    (elemIndex "testid=board.planChip" f < elemIndex "text=90%" f) `shouldEqual` true
    elem "text=90%" f `shouldEqual` true
    elem "text=This month" f `shouldEqual` true
    elem "text=90% used" f `shouldEqual` true
    elem "text=resets Jan 1" f `shouldEqual` true
    case parse monthJson >>= decodePlanUsage of
      Just p -> do
        -- 300 minutes west of UTC: the reset is the evening of Dec 31 there, and still says Jan 1
        (planChip 300.0 now p <#> _.text) `shouldEqual` Just "90%"
        (planChip 300.0 now p <#> _.tone) `shouldEqual` Just "bad"
        (planChip 300.0 now p <#> _.tip) `shouldEqual` Just "90% of this month's plan used, resets Jan 1. Over pace."
        map _.resets (rows 300.0 now p) `shouldEqual` [ "resets Jan 1" ]
        map _.extra (rows 300.0 now p) `shouldEqual` [ "" ]
      Nothing -> false `shouldEqual` true

  it "a month with its dollars (the Plan usage watcher): in the breakdown, never in the chip" do
    f <- liftEffect (headerOpen (Just (monthUsd "1349.4" "1500")))
    elem "text=90%" f `shouldEqual` true
    elem "text=90% used" f `shouldEqual` true
    elem "text=$1,349 of $1,500 · resets Jan 1" f `shouldEqual` true
    let dollars u l = parse (monthUsd u l) >>= decodePlanUsage <#> _.windows <#> map dollarsOf
    dollars "7" "1000" `shouldEqual` Just [ "$7 of $1,000" ]
    dollars "1005012" "2000000" `shouldEqual` Just [ "$1,005,012 of $2,000,000" ]

monthUsd :: String -> String -> String
monthUsd u l = """{"windows":[{"key":"spend_limit","used":90,"left":10,"resetsAt":1798761600000,"at":1797854340000,"from":"watcher","period":"monthly","usedUsd":""" <> u <> ",\"limitUsd\":" <> l <> """}],"at":1797854340000,"old":false}"""

-- made-up: 90% of a monthly allotment, resets 2027-01-01 00:00 UTC, no dollars
monthJson :: String
monthJson = """{"windows":[{"key":"spend_limit","used":90,"left":10,"resetsAt":1798761600000,"at":1797854340000,"from":"bridge","period":"monthly"}],"at":1797854340000,"old":false}"""

fableJson :: String
fableJson = "{\"at\":" <> show (now - 300000.0) <> ",\"windows\":[{\"key\":\"spend_limit\",\"label\":\"Spend limit\",\"used\":62.8,\"resetsAt\":" <> show (now + 15.0 * 86400000.0) <> ",\"usedUsd\":314.12,\"limitUsd\":500,\"period\":\"monthly\"},{\"key\":\"seven_day_fable\",\"label\":\"This week, Fable\",\"used\":30,\"resetsAt\":" <> show (now + 3.5 * 86400000.0) <> "},{\"key\":\"seven_day\",\"label\":\"This week\",\"used\":41,\"resetsAt\":" <> show (now + 3.5 * 86400000.0) <> "},{\"key\":\"five_hour\",\"label\":\"5-hour\",\"used\":12,\"resetsAt\":" <> show (now + 2.5 * 3600000.0) <> "}]}"

headerOpen :: Maybe String -> Effect (Array String)
headerOpen plan = do
  ref <- Ref.new ""
  let
    st = hush (jsonParser ("{\"aiState\":\"live\"" <> maybe "" (\p -> ",\"plan\":" <> p) plan <> "}")) >>= decodeStatus
  pure (htmlFacts (header ((initialState { key: "k", token: ref, native: false }) { status = st, now = now, planPop = true })))
