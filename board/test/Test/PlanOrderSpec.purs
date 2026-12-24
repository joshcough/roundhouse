-- | Story #399: the Plan's work order. The numbers 1, 2, 3 (Up next, whatever the filters), the graph's badges and its
-- | rows kept in that order, a story planned before its own blocker, where a drag or an arrow key puts a story (the
-- | anchors POST /v1/stories/order takes), and the list's grips.
module Test.PlanOrderSpec where

import Prelude

import Bridge.Types.Story (Story, decodeStory)
import Component.PlanGraph (nextUp, storyGraph)
import Bridge.Types.WorkOrder (workOrderOf)
import Component.PlanHelpers (Place(..), aheadOfBlocker, applyStories, dropAt, dropLayout, isTodoList, moveBy, movePlace, noPlan, noPlanFilter, orderOf, stuckWords, todoMove, workOrder, workStories, workTodos)
import Data.Argonaut.Core (jsonNull)
import Component.PlanPanel as PlanPanel
import Data.Argonaut.Parser (jsonParser)
import Data.Array (deleteAt, filter, foldl, index, insertAt, length, sortWith, zip, (..))
import Data.Either (hush)
import Data.Map as M
import Data.Maybe (Maybe(..), fromMaybe, maybe)
import Data.String (joinWith)
import Data.Tuple (Tuple(..), fst, snd)
import Graph.Layout as L
import Test.PlanSpec (has, now)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

-- | One story as GET /v1/stories serves it, with its open blockers; extra: more JSON fields.
st :: String -> Maybe Int -> String -> Array String -> String -> Story
st ref rank state blockers extra =
  case hush (jsonParser json) >>= decodeStory of
    Just s -> s
    Nothing -> st "x/x#1" Nothing "ready" [] ""
  where
  rk = case rank of
    Just n -> show n
    Nothing -> "null"
  links = map (\b -> "{\"ref\": \"" <> b <> "\", \"open\": true, \"title\": \"T " <> b <> "\"}") blockers
  json = "{\"ref\": \"" <> ref <> "\", \"title\": \"T " <> ref <> "\", \"url\": \"https://github.com/x\", \"open\": true, \"trusted\": true, \"rank\": " <> rk <> ", \"state\": \"" <> state <> "\", \"on\": [], \"blockedBy\": [" <> joinWith ", " links <> "]" <> extra <> "}"

-- | The dev fixture's shape: #31 in progress (an open pull request), #30 blocks #33 blocks #37, #36 blocks #34 (which
-- | is ranked ahead of it), lone #35, #38 not ranked.
stories :: Array Story
stories =
  [ st "a/a#31" (Just 1) "doing" [] ", \"prs\": [{\"number\": 90, \"url\": \"https://github.com/a/a/pull/90\", \"state\": \"open\", \"branch\": \"b\"}]"
  , st "a/a#30" (Just 2) "ready" [] ", \"blocks\": [{\"ref\": \"a/a#33\", \"open\": true}]"
  , st "a/a#34" (Just 3) "blocked" [ "a/a#36" ] ""
  , st "a/a#33" (Just 4) "blocked" [ "a/a#30" ] ""
  , st "a/a#35" (Just 5) "ready" [] ""
  , st "a/a#36" (Just 6) "ready" [] ", \"blocks\": [{\"ref\": \"a/a#34\", \"open\": true}]"
  , st "a/a#37" (Just 7) "blocked" [ "a/a#33" ] ""
  , st "a/a#38" Nothing "ready" [] ""
  ]

spec :: Spec Unit
spec = describe "Plan work order (story #399)" do
  it "numbers Up next 1..n in the served order (not the order issue's ranks); the next one up is the first ready" do
    workOrder stories `shouldEqual` [ "a/a#30", "a/a#34", "a/a#33", "a/a#35", "a/a#36", "a/a#37", "a/a#38" ]
    M.lookup "a/a#30" (orderOf stories) `shouldEqual` Just 1
    M.lookup "a/a#31" (orderOf stories) `shouldEqual` Nothing
    nextUp stories `shouldEqual` Just "a/a#30"
  it "a story planned before its own blocker names it and its number" do
    let nums = orderOf stories
    map _.n (aheadOfBlocker nums (st "a/a#34" (Just 3) "blocked" [ "a/a#36" ] "")) `shouldEqual` Just 5
    map _.n (aheadOfBlocker nums (st "a/a#33" (Just 4) "blocked" [ "a/a#30" ] "")) `shouldEqual` Nothing
  it "the graph: a badge per open box (Now on the one being worked on, a warning on #34, Next up on #30)" do
    let sg = storyGraph noPlanFilter stories
    map (\b -> Tuple b.text b.tone) (M.lookup "a/a#31" sg.badges) `shouldEqual` Just (Tuple "Now" "now")
    map (\b -> Tuple b.text b.sub) (M.lookup "a/a#30" sg.badges) `shouldEqual` Just (Tuple "1" (Just "Next up"))
    map (\b -> Tuple b.tone b.sub) (M.lookup "a/a#34" sg.badges) `shouldEqual` Just (Tuple "warn" (Just "Blocked by 5"))
    map _.next (M.lookup "a/a#35" sg.badges) `shouldEqual` Just false
  it "the graph's rows stay dependency layers and go left to right in work order (one drawing, no crossing sweeps)" do
    let
      sg = storyGraph noPlanFilter stories
      lay = L.makeOrdered sg.graph 3 1200.0
      row y = map fst (sortWith (\(Tuple _ r) -> r.x) (filter (\(Tuple _ r) -> r.y == y) (M.toUnfoldable lay.boxes :: Array (Tuple String L.Rect))))
    case M.lookup "a/a#30" lay.boxes, M.lookup "a/a#34" lay.boxes of
      Just r1, Just r2 -> do
        row r1.y `shouldEqual` [ "a/a#30", "a/a#36" ]
        row r2.y `shouldEqual` [ "a/a#34", "a/a#33" ]
        (r2.y > r1.y) `shouldEqual` true
      _, _ -> "boxes" `shouldEqual` "missing"
    -- the lone ones in a grid: Now first, then by number
    lay.lone `shouldEqual` [ "a/a#31", "a/a#35", "a/a#38" ]
  it "a drop or an arrow key: before the next ranked story, else after the last ranked one, else the top" do
    let up = filter (\s -> s.ref /= "a/a#31") stories
    movePlace up "a/a#35" 0 `shouldEqual` Just (Before "a/a#30")
    movePlace up "a/a#30" 6 `shouldEqual` Just (After "a/a#37")
    movePlace up "a/a#38" 2 `shouldEqual` Just (Before "a/a#33")
    movePlace up "a/a#35" 3 `shouldEqual` Nothing
    moveBy up "a/a#30" (-1) `shouldEqual` Nothing
    moveBy up "a/a#34" (-1) `shouldEqual` Just (Before "a/a#30")
    moveBy up "a/a#38" 1 `shouldEqual` Nothing
    moveBy up "a/a#36" 1 `shouldEqual` Just (After "a/a#37")
    movePlace [ st "a/a#1" Nothing "ready" [] "", st "a/a#2" Nothing "ready" [] "" ] "a/a#2" 0 `shouldEqual` Just Top
  it "the list: the numbers, the warning line, a grip per Up next row on a board that may move them" do
    let
      page = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories, errors: [], next: Just "a/a#30", more: false, error: Nothing, work: Nothing }
      draw o = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: o, plan: applyStories now page noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
      mac = draw PlanPanel.noOrder { canDrag = true }
    has "testid=ai.plan.grip.a/a#30" mac `shouldEqual` true
    has "testid=ai.plan.grip.a/a#31" mac `shouldEqual` false
    has "testid=ai.plan.ahead.a/a#34" mac `shouldEqual` true
    has "testid=ai.plan.rank.a/a#30" mac `shouldEqual` true
    has "testid=ai.plan.grip.a/a#30" (draw PlanPanel.noOrder) `shouldEqual` false
  it "story #399 AC1-AC4: the work order opens the list: Up next numbered from what runs, then ready to-dos and stories; Later says what each waits on and until when" do
    let
      work = hush (jsonParser """{"running": [{"kind": "agent", "id": "w1", "title": "Plan order", "state": "running", "since": 0, "story": "a/a#31"}], "next": [{"kind": "todo", "id": 12, "title": "Fix CI", "priority": "high"}, {"kind": "story", "ref": "a/a#30", "title": "T a/a#30", "rank": 2}], "later": [{"kind": "todo", "id": 14, "title": "Ship it", "priority": "normal", "waits": [{"todo": 12, "title": "Fix CI"}]}, {"kind": "story", "ref": "a/a#34", "title": "T a/a#34", "rank": 3, "waits": [{"story": "a/a#36", "title": "T a/a#36"}]}]}""")
      page = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories, errors: [], next: Just "a/a#30", more: false, error: Nothing, work }
      f = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: applyStories now page noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
      rows = filter (\x -> x == "testid=ai.plan.work.row.agent:w1" || x == "testid=ai.plan.work.row.todo:12" || x == "testid=ai.plan.work.row.story:a/a#30" || x == "testid=ai.plan.work.row.todo:14") f
    rows `shouldEqual` [ "testid=ai.plan.work.row.agent:w1", "testid=ai.plan.work.row.todo:12", "testid=ai.plan.work.row.story:a/a#30", "testid=ai.plan.work.row.todo:14" ]
    has "text=Up next 3" f `shouldEqual` true
    has "text=Running now 1" f `shouldEqual` true
    has "text=Then, in order 2" f `shouldEqual` true
    has "text=Later 2" f `shouldEqual` true
    has "text=High priority" f `shouldEqual` true
    has "text=Number 1 in the story order" f `shouldEqual` true
    has "text=After to-do #12 is done: Fix CI" f `shouldEqual` true
    has "text=After story a#36 is closed: T a/a#36" f `shouldEqual` true
    has "text=Blocked" f `shouldEqual` true
    has "testid=ai.plan.next" f `shouldEqual` false
  it "to-do #2480: Up next's and Later's stories move again (grip, arrows), each among its own; to-dos keep their place; the note shows in the list moved in" do
    let
      work = hush (jsonParser """{"running": [], "next": [{"kind": "todo", "id": 12, "title": "Fix CI", "priority": "high"}, {"kind": "story", "ref": "a/a#30", "title": "T a/a#30", "rank": 2}, {"kind": "story", "ref": "a/a#35", "title": "T a/a#35", "rank": 5}], "later": [{"kind": "story", "ref": "a/a#34", "title": "T a/a#34", "rank": 3, "waits": [{"story": "a/a#36", "title": "T a/a#36"}]}, {"kind": "story", "ref": "a/a#33", "title": "T a/a#33", "rank": 4, "waits": [{"story": "a/a#30", "title": "T a/a#30"}]}]}""")
      page = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories, errors: [], next: Just "a/a#30", more: false, error: Nothing, work }
      draw o = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: o, plan: applyStories now page noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
      mac = draw PlanPanel.noOrder { canDrag = true }
      wo = workOrderOf (fromMaybe jsonNull work) now
    -- the lists a move works on: the stories of each section, in its order
    map _.ref (workStories wo.next stories) `shouldEqual` [ "a/a#30", "a/a#35" ]
    map _.ref (workStories wo.later stories) `shouldEqual` [ "a/a#34", "a/a#33" ]
    -- Up next: a grip and two arrows on each story, none on the to-do
    has "testid=ai.plan.work.grip.a/a#30" mac `shouldEqual` true
    has "testid=ai.plan.work.grip.a/a#35" mac `shouldEqual` true
    has "testid=ai.plan.work.moveUp.a/a#35" mac `shouldEqual` true
    has "testid=ai.plan.work.moveDown.a/a#30" mac `shouldEqual` true
    has "testid=ai.plan.work.grip.todo:12" mac `shouldEqual` false
    has "testid=ai.plan.work.row.todo:12" mac `shouldEqual` true
    -- Later: its stories move among themselves
    has "testid=ai.plan.later.grip.a/a#34" mac `shouldEqual` true
    has "testid=ai.plan.later.moveUp.a/a#33" mac `shouldEqual` true
    -- All stories' Story order still moves too
    has "testid=ai.plan.grip.a/a#30" mac `shouldEqual` true
    -- where a move puts it: Up next's #35 one up lands before #30; Later's #34 one down after #33; the ends do nothing
    moveBy (workStories wo.next stories) "a/a#35" (-1) `shouldEqual` Just (Before "a/a#30")
    moveBy (workStories wo.later stories) "a/a#34" 1 `shouldEqual` Just (After "a/a#33")
    moveBy (workStories wo.next stories) "a/a#30" (-1) `shouldEqual` Nothing
    -- a board that may not move cards, and a section with one story: no grips
    has "testid=ai.plan.work.grip.a/a#30" (draw PlanPanel.noOrder) `shouldEqual` false
    -- the note under the story moved, in the list it was moved in only
    let noted = draw PlanPanel.noOrder { canDrag = true, note = Just { list: "work", ref: "a/a#35", text: "Moved.", bad: false } }
    has "testid=ai.plan.work.orderNote" noted `shouldEqual` true
    has "testid=ai.plan.orderNote" noted `shouldEqual` false
  it "to-do #2496: Up next's and Later's to-dos move too (grip, arrows) among the section's to-dos; a drop past another priority takes it; what runs has no grip and no blank room" do
    let
      work = hush (jsonParser """{"running": [{"kind": "agent", "id": "w1", "title": "Plan order", "state": "running", "since": 0}], "next": [{"kind": "todo", "id": 12, "title": "Fix CI", "priority": "high"}, {"kind": "todo", "id": 14, "title": "Tidy logs", "priority": "normal"}, {"kind": "todo", "id": 15, "title": "Rename tab", "priority": "normal"}, {"kind": "todo", "id": 16, "title": "Old notes", "priority": "low"}, {"kind": "story", "ref": "a/a#30", "title": "T a/a#30", "rank": 2}], "later": [{"kind": "todo", "id": 20, "title": "After CI", "priority": "normal", "waits": [{"todo": 12, "title": "Fix CI"}]}, {"kind": "todo", "id": 21, "title": "After logs", "priority": "normal", "waits": [{"todo": 14, "title": "Tidy logs"}]}]}""")
      page = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories, errors: [], next: Just "a/a#30", more: false, error: Nothing, work }
      draw o = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: o, plan: applyStories now page noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
      mac = draw PlanPanel.noOrder { canDrag = true }
      wo = workOrderOf (fromMaybe jsonNull work) now
      td = workTodos wo.next
    map _.todo td `shouldEqual` [ 12, 14, 15, 16 ]
    map _.level td `shouldEqual` [ "high", "normal", "normal", "low" ]
    map _.todo (workTodos wo.later) `shouldEqual` [ 20, 21 ]
    isTodoList "todo" `shouldEqual` true
    isTodoList "work" `shouldEqual` false
    -- each to-do has a grip and arrows; the worker running now has neither, nor blank room for them
    has "testid=ai.plan.todo.grip.todo:12" mac `shouldEqual` true
    has "testid=ai.plan.todo.moveDown.todo:16" mac `shouldEqual` true
    has "testid=ai.plan.latertodo.grip.todo:21" mac `shouldEqual` true
    has "testid=ai.plan.work.row.agent:w1" mac `shouldEqual` true
    has "testid=ai.plan.todo.drag.todo:14" mac `shouldEqual` true
    filter (\x -> x == "testid=ai.plan.todo.drag.agent:w1" || x == "testid=ai.plan.work.drag.agent:w1") mac `shouldEqual` []
    -- a board that may not move cards: no grips
    has "testid=ai.plan.todo.grip.todo:12" (draw PlanPanel.noOrder) `shouldEqual` false
    -- within one priority: the order only
    todoMove td "todo:15" 1 `shouldEqual` Just { ids: [ 12, 15, 14, 16 ], id: 15, priority: Nothing }
    -- a normal one to the top, above the high one: high now
    todoMove td "todo:14" 0 `shouldEqual` Just { ids: [ 14, 12, 15, 16 ], id: 14, priority: Just "high" }
    -- the high one below a normal one: normal now
    todoMove td "todo:12" 1 `shouldEqual` Just { ids: [ 14, 12, 15, 16 ], id: 12, priority: Just "normal" }
    -- the low one between two normals: normal
    todoMove td "todo:16" 2 `shouldEqual` Just { ids: [ 12, 14, 16, 15 ], id: 16, priority: Just "normal" }
    -- a normal one to the end, below the low one: low
    todoMove td "todo:14" 3 `shouldEqual` Just { ids: [ 12, 15, 16, 14 ], id: 14, priority: Just "low" }
    -- between one of its own priority and a lower one: it keeps its own
    todoMove td "todo:14" 2 `shouldEqual` Just { ids: [ 12, 15, 14, 16 ], id: 14, priority: Nothing }
    todoMove td "todo:12" 0 `shouldEqual` Nothing
    todoMove td "todo:16" 9 `shouldEqual` Nothing
    -- the note under the to-do moved
    let noted = draw PlanPanel.noOrder { canDrag = true, note = Just { list: "todo", ref: "todo:14", text: "Moved.", bad: false } }
    has "testid=ai.plan.todo.orderNote" noted `shouldEqual` true
  it "to-do #2494: a card that cannot move says why when it is pulled: what runs now, and one alone in its list" do
    let
      work = hush (jsonParser """{"running": [{"kind": "agent", "id": "w1", "title": "Plan order", "state": "running", "since": 0}], "next": [{"kind": "todo", "id": 12, "title": "Fix CI", "priority": "high"}, {"kind": "story", "ref": "a/a#30", "title": "T a/a#30", "rank": 2}, {"kind": "story", "ref": "a/a#35", "title": "T a/a#35", "rank": 5}], "later": []}""")
      page = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories, errors: [], next: Just "a/a#30", more: false, error: Nothing, work }
      draw o = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: o, plan: applyStories now page noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
      pulled k = draw PlanPanel.noOrder { canDrag = true, stay = k }
    has "testid=ai.plan.stay.agent:w1" (pulled Nothing) `shouldEqual` false
    has "text=Running now, so it keeps its place. You can move the cards under it." (pulled (Just "agent:w1")) `shouldEqual` true
    has "text=The only one here, so there is nowhere to move it." (pulled (Just "todo:12")) `shouldEqual` true
  it "to-do #2494: a card pulled out of its list and let go says why it went back; an end with nothing past it says nothing" do
    let both = { running: true, other: true }
    stuckWords "todo" 1 both `shouldEqual` Just "Not moved: to-dos always come before stories."
    stuckWords "work" (-1) both `shouldEqual` Just "Not moved: stories always come after to-dos."
    stuckWords "todo" (-1) both `shouldEqual` Just "Not moved: what is running now stays first."
    stuckWords "work" (-1) { running: true, other: false } `shouldEqual` Just "Not moved: what is running now stays first."
    stuckWords "latertodo" (-1) both `shouldEqual` Just "Not moved: a card leaves Later by itself, when what it waits on is done."
    stuckWords "todo" 0 both `shouldEqual` Nothing
    stuckWords "work" 1 both `shouldEqual` Nothing
    stuckWords "stories" (-1) both `shouldEqual` Nothing
  it "to-do #2523: a held card's spot: a card above gives way once the held one's top passes its middle, one below once its bottom does" do
    -- three short cards and a tall one, 6 px apart
    let slots = [ { top: 0.0, height: 60.0 }, { top: 66.0, height: 60.0 }, { top: 132.0, height: 140.0 }, { top: 278.0, height: 60.0 } ]
    dropAt slots 1 66.0 `shouldEqual` 1
    dropAt slots 1 31.0 `shouldEqual` 1
    dropAt slots 1 29.0 `shouldEqual` 0
    -- down past the tall one: its middle is at 202, the held card's bottom gets there at a top of 142
    dropAt slots 1 141.0 `shouldEqual` 1
    dropAt slots 1 143.0 `shouldEqual` 2
    dropAt slots 1 288.0 `shouldEqual` 3
    dropAt slots 0 9999.0 `shouldEqual` 3
    dropAt slots 3 (-10.0) `shouldEqual` 0
    -- a list drawn again shorter than the drag began: no spot but its own
    dropAt [] 2 10.0 `shouldEqual` 2
  it "to-do #2523: the gap: the cards passed slide by the held one's height and the space, and it lands exactly where the new order draws it" do
    let
      heights = [ 60.0, 90.0, 140.0, 50.0 ]
      -- where a list of these heights is drawn, 6 px apart
      tops hs = (foldl (\a h -> { at: a.at + h + 6.0, out: a.out <> [ { top: a.at, height: h } ] }) { at: 0.0, out: [] } hs).out
      slots = tops heights
      ends = do
        me <- 0 .. 3
        over <- 0 .. 3
        let
          l = dropLayout slots me over
          mine = fromMaybe 0.0 (index heights me)
          rest = fromMaybe [] (deleteAt me (zip (0 .. 3) heights))
          order = fromMaybe [] (insertAt over (Tuple me mine) rest)
          -- each card: its old top and its slide, against the top the new order gives it
          drawn = map (\(Tuple (Tuple i _) s) -> Tuple i s.top) (zip order (tops (map snd order)))
          slid = map (\(Tuple i _) -> Tuple i (maybe 0.0 _.top (index slots i) + (if i == me then l.land else fromMaybe 0.0 (index l.shifts i)))) order
        pure (drawn == slid)
    length ends `shouldEqual` 16
    filter not ends `shouldEqual` []
    (dropLayout slots 1 1) `shouldEqual` { shifts: [ 0.0, 0.0, 0.0, 0.0 ], land: 0.0 }
