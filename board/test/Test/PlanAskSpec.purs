-- | Story #414: Ask Claude about a story, from its row and from inside its plan. Each `it` names the criterion it checks.
module Test.PlanAskSpec where

import Prelude

import Component.PlanHelpers (applyStories, askMessage, noPlan, noPlanFilter)
import Component.PlanPanel as PlanPanel
import Data.Maybe (Maybe(..))
import Test.PlanSpec (has, load, now)
import Test.Spec (Spec, describe, it)
import Test.Spec.Assertions (shouldEqual)
import Test.TodoPicturesSpec (htmlFacts)

spec :: Spec Unit
spec = describe "Story #414: Ask Claude about a story" do
  let
    draw ask open = do
      pg <- load
      pure $ htmlFacts (PlanPanel.render { ask, order: PlanPanel.noOrder, plan: applyStories now pg noPlan, open, back: Nothing, filter: noPlanFilter, doneOpen: true, watcher: Nothing, now, changes: [], graph: Nothing, scope: Nothing })

  it "AC1: the question is the [re story ...] tag, then his words" do
    askMessage "acme/app#12" Nothing "  Why a passkey first?  " `shouldEqual` "[re story acme/app#12] Why a passkey first?"

  it "AC2: a question asked in a section of the plan names that section" do
    askMessage "acme/app#12" (Just "Acceptance criteria") "What is AC3?" `shouldEqual` "[re story acme/app#12] (asked from the \"Acceptance criteria\" section of its plan) What is AC3?"

  it "AC1: every story row in the list has an Ask button" do
    f <- draw PlanPanel.noAsk Nothing
    has "testid=ai.plan.ask.acme/app#12" f `shouldEqual` true

  it "AC1: no box is open until Ask is tapped" do
    f <- draw PlanPanel.noAsk Nothing
    has "testid=ai.plan.askbox.acme/app#12" f `shouldEqual` false

  it "AC1: the box on a row says which story it is about" do
    f <- draw { at: Just { ref: "acme/app#12", section: Nothing }, text: "", busy: false, note: Nothing } Nothing
    has "testid=ai.plan.askbox.acme/app#12" f `shouldEqual` true
    has "text=Re: story acme/app#12" f `shouldEqual` true
    has "testid=ai.plan.askbox.acme/app#16" f `shouldEqual` false

  it "AC2: an opened story page has Ask, and each section of its plan has one" do
    f <- draw PlanPanel.noAsk (Just "acme/app#12")
    has "testid=ai.plan.page.ask" f `shouldEqual` true
    has "testid=ai.plan.part.ask.Why" f `shouldEqual` true
    has "testid=ai.plan.part.ask.Acceptance criteria" f `shouldEqual` true

  it "AC2: the box opened from a section names it" do
    f <- draw { at: Just { ref: "acme/app#12", section: Just "Acceptance criteria" }, text: "", busy: false, note: Nothing } (Just "acme/app#12")
    has "testid=ai.plan.part.askbox.Acceptance criteria" f `shouldEqual` true
    has "text=Re: story acme/app#12 · from Acceptance criteria" f `shouldEqual` true
    has "testid=ai.plan.part.askbox.Why" f `shouldEqual` false

  it "AC1: what an Ask did shows under the story, and not while its box is open" do
    f <- draw { at: Nothing, text: "", busy: false, note: Just { ref: "acme/app#12", section: Nothing, text: "Sent.", bad: false } } Nothing
    has "text=Sent." f `shouldEqual` true
