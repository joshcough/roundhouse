-- | To-do #2269 ("I have to scroll down to see any wip. Bad design"; "buttons taking up so much space. layout of the
-- | imessage app is what im hoping for"): the Work tab on a phone. The cards on to-dos and stories come before the rows
-- | on none, which fold into one "Background jobs (n)" line that names trouble; a card's and a row's buttons sit behind
-- | a ⋯; a wider screen keeps its order and its buttons.
module Test.WorkPhoneSpec where

import Prelude

import Bridge.Types.Agent (Agent)
import Component.AgentsHelpers (backgroundCard, backgroundLine, phoneCards, ticketCards, ticketOf, tree)
import Component.AgentsPanel as AgentsPanel
import Data.Array (elem, elemIndex, filter)
import Data.Maybe (Maybe(..), fromMaybe)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)
import Test.WorkTicketSpec (ag, loose, props, storyWorker, todos, worker)

job :: String -> String -> Agent
job id kind = ag ("""{"id": """" <> id <> """", "label": "Wait """ <> id <> """", "worker": "job", "state": "running", "startedAt": 1796985000000, "show": {"group": "working", "kind": """" <> kind <> """", "tone": "grey", "line": "Waiting", "step": false}}""")

-- the coordinator's three jobs (one stuck), then a worker on to-do #41 and one on story #282
rows :: Array Agent
rows = [ job "b1" "stalled", job "b2" "waiting", job "b3" "working", worker, storyWorker ]

cardsOf :: Array Agent -> Array String
cardsOf rs = map _.key (ticketCards (ticketOf rs todos) (tree rs "working"))

phone :: AgentsPanel.Phone
phone = { on: true, filtersOpen: false, bgOpen: false, menu: Nothing, procs: Nothing }

at :: Array String -> String -> Int
at f x = fromMaybe (-1) (elemIndex x f)

spec :: Spec Unit
spec = describe "Work on a phone (to-do #2269)" do
  it "the cards on to-dos and stories first, the rows on none last; a wide screen keeps the stuck card first" do
    let
      cs = ticketCards (ticketOf rows todos) (tree rows "working")
    map _.key cs `shouldEqual` [ "", "todo:41", "story:acme/app#282" ] -- wide: the stuck Other card leads (issue #435)
    map _.key (phoneCards cs) `shouldEqual` [ "todo:41", "story:acme/app#282", "" ]
    map backgroundCard cs `shouldEqual` [ true, false, false ]
  it "the folded line counts its rows and names what is wrong; with an agent in it, it says no to-do or story" do
    let
      bg rs = filter backgroundCard (ticketCards (ticketOf rs todos) (tree rs "working"))
    map backgroundLine (bg rows) `shouldEqual` [ { name: "Background jobs", n: 3, alert: Just "1 stuck" } ]
    map backgroundLine (bg [ job "b2" "waiting", worker ]) `shouldEqual` [ { name: "Background jobs", n: 1, alert: Nothing } ]
    map backgroundLine (bg [ job "b2" "waiting", loose ]) `shouldEqual` [ { name: "No to-do or story", n: 2, alert: Nothing } ]
  it "a card on no ticket holding a row that needs him is never folded away" do
    let
      look = ag ("""{"id": "q1", "label": "Asks", "worker": "job", "state": "running", "startedAt": 1796985000000, "show": {"group": "look", "kind": "prompt", "tone": "orange", "line": "Needs you", "step": false}}""")
      rs = [ look, worker ]
    map backgroundCard (ticketCards (ticketOf rs todos) (tree rs "working")) `shouldEqual` [ false, false ]
    cardsOf rs `shouldEqual` [ "", "todo:41" ]
  it "the panel on a phone: workers on top, the jobs one folded line under them; a tap opens them" do
    let
      f = htmlFacts (AgentsPanel.renderPhone phone [] [] (props rows))
    (at f "testid=ai.agents.row.w1" < at f "testid=ai.agents.bg.working") `shouldEqual` true
    (at f "testid=ai.agents.row.s1" < at f "testid=ai.agents.bg.working") `shouldEqual` true
    map (\x -> elem x f) [ "text=Background jobs", "text=(3)", "text=1 stuck", "aria-expanded=false" ] `shouldEqual` [ true, true, true, true ]
    elem "testid=ai.agents.row.b1" f `shouldEqual` false
    let
      o = htmlFacts (AgentsPanel.renderPhone phone { bgOpen = true } [] [] (props rows))
    map (\x -> at o x > at o "testid=ai.agents.bg.working") [ "testid=ai.agents.row.b1", "testid=ai.agents.row.b2", "testid=ai.agents.row.b3" ] `shouldEqual` [ true, true, true ]
    -- the panel's filter has words: the line is open, so a match is never folded away
    elem "testid=ai.agents.row.b2" (htmlFacts (AgentsPanel.renderPhone phone [] [] ((props rows) { filter = "Wait" }))) `shouldEqual` true
  it "a wide screen is unchanged: no folded line, the stuck card first" do
    let
      f = htmlFacts (AgentsPanel.renderWithFilters false [] [] (props rows))
    elem "testid=ai.agents.bg.working" f `shouldEqual` false
    (at f "testid=ai.agents.row.b1" < at f "testid=ai.agents.row.w1") `shouldEqual` true
    -- to-do #3293: at any width a running job is its line, its buttons in it once it is opened
    let o = htmlFacts (AgentsPanel.renderWithFilters false [] [] ((props rows) { open = [ "w1" ] }))
    map (\x -> { shut: elem x f, open: elem x o }) [ "testid=ai.agents.sideReply.w1", "testid=ai.agents.for.w1.todo.41" ] `shouldEqual` [ { shut: false, open: true }, { shut: false, open: true } ]
  it "on a phone a running job is the same line: no ⋯, its buttons in it once it is opened; an agent on no to-do is never folded away" do
    let
      shut = htmlFacts (AgentsPanel.renderPhone phone [] [] (props (rows <> [ loose ])))
      open = htmlFacts (AgentsPanel.renderPhone phone [] [] ((props rows) { open = [ "w1" ] }))
    map (\x -> elem x shut) [ "testid=ai.agents.row.w1", "testid=ai.agents.row.o1", "text=(3)", "testid=ai.agents.more.w1", "testid=ai.agents.sideReply.w1" ] `shouldEqual` [ true, true, true, false, false ]
    map (\x -> elem x open) [ "testid=ai.agents.sideReply.w1", "testid=ai.agents.sideReply.w1.voice", "testid=ai.agents.more.w1" ] `shouldEqual` [ true, true, false ]
