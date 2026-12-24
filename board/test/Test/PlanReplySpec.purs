-- | To-do #2469 (chat #2299): a row of the Plan's work order (Up next, Later) is asked about in one tap. Reply opens the
-- | chat composer with a chip naming the row, the way the To do tab's Reply does; the send carries replyTo, so the
-- | message goes tagged [re to-do #n] or [re story owner/repo#n].
module Test.PlanReplySpec where

import Prelude

import Bridge.Types.WorkOrder (WorkRow)
import Component.ChatHelpers (replyBody, replyChip)
import Component.PlanHelpers (applyStories, noPlan, noPlanFilter, workReply)
import Component.PlanPanel as PlanPanel
import Data.Argonaut.Core (stringify)
import Data.Argonaut.Parser (jsonParser)
import Data.Either (hush)
import Data.Maybe (Maybe(..))
import Test.PlanOrderSpec (stories)
import Test.PlanSpec (has, now)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

row :: { kind :: String, todo :: Int, ref :: String, title :: String }
row = { kind: "todo", todo: 2467, ref: "", title: "The RPG plan builds Final Fantasy 1-style games" }

wr :: { kind :: String, todo :: Int, ref :: String, title :: String } -> WorkRow
wr r = { key: r.kind <> ":" <> r.ref, kind: r.kind, n: "2", title: r.title, tag: "", ref: r.ref, todo: r.todo, prio: "", level: "", state: "", about: "", waits: [] }

spec :: Spec Unit
spec = describe "To-do #2469: Reply on a Plan work-order row" do
  it "a to-do row replies as that to-do: the To do tab's own replyTo {kind: todo, id}" do
    map (\v -> stringify (replyBody v.reply)) (workReply (wr row)) `shouldEqual` Just "{\"kind\":\"todo\",\"id\":2467}"
    map _.name (workReply (wr row)) `shouldEqual` Just "to-do #2467"

  it "a story row replies as that story ([re story owner/repo#n]); its chip names it" do
    let s = workReply (wr { kind: "story", todo: 0, ref: "a/a#30", title: "T a/a#30" })
    map (\v -> stringify (replyBody v.reply)) s `shouldEqual` Just "{\"kind\":\"story\",\"ref\":\"a/a#30\",\"snippet\":\"T a/a#30\"}"
    (s >>= \v -> replyChip { todos: [], agents: [], changes: [], one: "MR" } v.reply) `shouldEqual` Just "Re: story a/a#30 T a/a#30"

  it "a running row replies as that worker, as its Work row does" do
    let a = workReply ((wr { kind: "agent", todo: 0, ref: "", title: "Plan order" }) { key = "agent:w1" })
    map (\v -> stringify (replyBody v.reply)) a `shouldEqual` Just "{\"kind\":\"agent\",\"agent\":\"w1\",\"snippet\":\"Plan order\"}"

  it "the list: every row of Up next and Later has Reply; the story list's own rows keep Ask Claude" do
    let
      work = hush (jsonParser """{"running": [{"kind": "agent", "id": "w1", "title": "Plan order", "state": "running", "since": 0, "story": "a/a#31"}], "next": [{"kind": "todo", "id": 12, "title": "Fix CI", "priority": "high"}, {"kind": "story", "ref": "a/a#30", "title": "T a/a#30", "rank": 2}], "later": [{"kind": "todo", "id": 14, "title": "Ship it", "priority": "normal", "waits": [{"todo": 12, "title": "Fix CI"}]}]}""")
      page = { configured: true, unchanged: false, last: "1", checkedAt: Nothing, repos: [], order: Nothing, orderError: Nothing, stories, errors: [], next: Just "a/a#30", more: false, error: Nothing, work }
      f = htmlFacts (PlanPanel.render { ask: PlanPanel.noAsk, order: PlanPanel.noOrder, plan: applyStories now page noPlan, open: Nothing, back: Nothing, filter: noPlanFilter, doneOpen: false, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })
    has "testid=ai.plan.work.reply.todo:12" f `shouldEqual` true
    has "testid=ai.plan.work.reply.story:a/a#30" f `shouldEqual` true
    has "testid=ai.plan.work.reply.todo:14" f `shouldEqual` true
    has "testid=ai.plan.work.reply.agent:w1" f `shouldEqual` true
    has "testid=ai.plan.reply.a/a#30" f `shouldEqual` false
    has "text=Reply" f `shouldEqual` true
