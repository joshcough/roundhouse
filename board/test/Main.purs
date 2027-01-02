module Test.Main where

import Prelude

import Effect (Effect)
import Test.AgentLinksSpec as AgentLinks
import Test.WrongSpec as Wrong
import Test.UnreadSpec as Unread
import Test.StayReplySpec as StayReply
import Test.ProjectsSpec as Projects
import Test.CompactTodosSpec as CompactTodos
import Test.CompactHeaderSpec as CompactHeader
import Test.StopSpec as Stop
import Test.HandsFreeSpec as HandsFree
import Test.AskSpec as Ask
import Test.AgentOutputSpec as AgentOutput
import Test.DiffSpec as Diff
import Test.ResumeSpec as Resume
import Test.SendBackSpec as SendBack
import Test.WorkCauseSpec as WorkCause
import Test.OriginsSpec as Origins
import Test.HideTabsSpec as HideTabs
import Test.WorkTidySpec as WorkTidy
import Test.PhoneSpec as Phone
import Test.BridgeSettingsSpec as BridgeSettings
import Test.ShellSpec as Shell
import Test.TextSizeSpec as TextSize
import Test.SettingsTabsSpec as SettingsTabs
import Test.WorkFilterSpec as WorkFilter
import Test.WorkTicketSpec as WorkTicket
import Test.CardContractSpec as CardContract
import Test.WorkPhoneSpec as WorkPhone
import Test.InstallsSpec as Installs
import Test.ProcessesSpec as Processes
import Test.WorkRowsSpec as WorkRows
import Test.WorkCountsSpec as WorkCounts
import Test.FinishedSearchSpec as FinishedSearch
import Test.Batch2Spec as Batch2
import Test.NoticeSpec as Notice
import Test.DraftBlockSpec as DraftBlock
import Test.BuildSpec as Build
import Test.BrandSpec as Brand
import Test.ConnSpec as Conn
import Test.DrawClockSpec as DrawClock
import Test.ReconnectSpec as Reconnect
import Test.FixturesSpec as Fixtures
import Test.ServedContractSpec as ServedContract
import Test.ChangeTreeSpec as ChangeTree
import Test.GraphLayoutSpec as GraphLayout
import Test.HelpersSpec as Helpers
import Test.JiraSpec as Jira
import Test.JiraGraphSpec as JiraGraph
import Test.JiraEpicsSpec as JiraEpics
import Test.PlanSpec as Plan
import Test.PlanLiveSpec as PlanLive
import Test.PlanOrderSpec as PlanOrder
import Test.PlanAskSpec as PlanAsk
import Test.PlanReplySpec as PlanReply
import Test.TodoDetailSpec as TodoDetail
import Test.JobPartsSpec as JobParts
import Test.TodoTimesSpec as TodoTimes
import Test.TodoPicturesSpec as TodoPictures
import Test.PicRetrySpec as PicRetry
import Test.PicViewerSpec as PicViewer
import Test.PickMenuSpec as PickMenu
import Test.TodoStepsSpec as TodoSteps
import Test.TodoFinishSpec as TodoFinish
import Test.TodoTurnSpec as TodoTurn
import Test.TodoIdleSpec as TodoIdle
import Test.NeedsCountSpec as NeedsCount
import Test.TodoSourcesSpec as TodoSources
import Test.ReviewTodosSpec as ReviewTodos
import Test.HideMergedSpec as HideMerged
import Test.AutofixSpec as Autofix
import Test.TodoQuestionsSpec as TodoQuestions
import Test.NoteQuestionsSpec as NoteQuestions
import Test.OutboxSpec as Outbox
import Test.PhoneCardsSpec as PhoneCards
import Test.PhonePolishSpec as PhonePolish
import Test.PhoneNitsSpec as PhoneNits
import Test.PhoneLeftSpec as PhoneLeft
import Test.ThreadViewsSpec as ThreadViews
import Test.TodoPhoneSpec as TodoPhone
import Test.ShouldFixSpec as ShouldFix
import Test.ReactionsSpec as Reactions
import Test.ChatPicturesSpec as ChatPictures
import Test.StarsSpec as Stars
import Test.SearchSpec as SearchSpec
import Test.LanesSpec as Lanes
import Test.DockSpec as Dock
import Test.LanesFixSpec as LanesFix
import Test.MrGraphSpec as MrGraph
import Test.TodoGraphSpec as TodoGraph
import Test.TypingSpec as Typing
import Test.ReplySpec as Reply
import Test.DataFoldSpec as DataFold
import Test.DetailsSpec as Details
import Test.RowActionsSpec as RowActions
import Test.CaptureSpec as Capture
import Test.ShotJoinsSpec as ShotJoins
import Test.ShotsSpec as Shots
import Test.ChatSteadySpec as ChatSteady
import Test.UploadSpec as Upload
import Test.MessageTextSpec as MessageText
import Test.PasteSpec as Paste
import Test.CatchUpSpec as CatchUp
import Test.TodoPrioritySpec as TodoPriority
import Test.TodoDismissSpec as TodoDismiss
import Test.TodoLaterSpec as TodoLater
import Test.TodoRepeatSpec as TodoRepeat
import Test.TodoBlockedWhySpec as TodoBlockedWhy
import Test.UiPolishSpec as UiPolish
import Test.TodoGroupsSpec as TodoGroups
import Test.TodoWorkSpec as TodoWork
import Test.TodoEndedSpec as TodoEnded
import Test.TodoRecordedSpec as TodoRecorded
import Test.WorkTimesSpec as WorkTimes
import Test.WatchersSpec as Watchers
import Test.WatcherCardSpec as WatcherCard
import Test.OwnWatchersSpec as OwnWatchers
import Test.AddonsSpec as Addons
import Test.TokensSpec as TokensSpec
import Test.PlanUsageSpec as PlanUsageSpec
import Test.RefsSpec as Refs
import Test.CodeHostSpec as CodeHost
import Test.GitlabCiSpec as GitlabCi
import Test.LinksSpec as Links
import Test.RowLinkSpec as RowLink
import Test.NativeSpec as Native
import Test.NativeChatSpec as NativeChat
import Test.Spec.Reporter.Console (consoleReporter)
import Test.Spec.Runner.Node (runSpecAndExitProcess)

main :: Effect Unit
main = runSpecAndExitProcess [ consoleReporter ] do
  GraphLayout.spec
  MessageText.spec
  Paste.spec
  CompactTodos.spec
  CompactHeader.spec
  DataFold.spec
  Details.spec
  Fixtures.spec
  ServedContract.spec
  ChangeTree.spec
  Helpers.spec
  Batch2.spec
  Notice.spec
  DraftBlock.spec
  TodoDetail.spec
  JobParts.spec
  TodoTimes.spec
  TodoPictures.spec
  PicRetry.spec
  PicViewer.spec
  PickMenu.spec
  TodoSteps.spec
  TodoFinish.spec
  TodoTurn.spec
  TodoIdle.spec
  NeedsCount.spec
  Brand.spec
  TodoSources.spec
  ReviewTodos.spec
  HideMerged.spec
  Autofix.spec
  TodoQuestions.spec
  NoteQuestions.spec
  Outbox.spec
  PhoneCards.spec
  PhonePolish.spec
  PhoneNits.spec
  PhoneLeft.spec
  ThreadViews.spec
  TodoPhone.spec
  ShouldFix.spec
  AgentLinks.spec
  Wrong.spec
  Unread.spec
  StayReply.spec
  Projects.spec
  Stop.spec
  HandsFree.spec
  Ask.spec
  AgentOutput.spec
  Diff.spec
  Resume.spec
  SendBack.spec
  WorkCause.spec
  WorkTidy.spec
  Phone.spec
  BridgeSettings.spec
  Shell.spec
  TextSize.spec
  SettingsTabs.spec
  WorkFilter.spec
  WorkTicket.spec
  CardContract.spec
  WorkPhone.spec
  Installs.spec
  Processes.spec
  WorkRows.spec
  WorkCounts.spec
  FinishedSearch.spec
  Reactions.spec
  ChatPictures.spec
  Stars.spec
  SearchSpec.spec
  Lanes.spec
  Dock.spec
  LanesFix.spec
  MrGraph.spec
  TodoGraph.spec
  Typing.spec
  Reply.spec
  TodoPriority.spec
  TodoDismiss.spec
  TodoLater.spec
  TodoRepeat.spec
  TodoBlockedWhy.spec
  UiPolish.spec
  TodoGroups.spec
  TodoWork.spec
  TodoEnded.spec
  TodoRecorded.spec
  RowActions.spec
  Build.spec
  Conn.spec
  DrawClock.spec
  Reconnect.spec
  Jira.spec
  JiraGraph.spec
  JiraEpics.spec
  Plan.spec
  PlanLive.spec
  PlanOrder.spec
  PlanAsk.spec
  PlanReply.spec
  Shots.spec
  Capture.spec
  ShotJoins.spec
  ChatSteady.spec
  Upload.spec
  Links.spec
  Refs.spec
  RowLink.spec
  CatchUp.spec
  WorkTimes.spec
  Watchers.spec
  Watchers.settingsSpec
  CodeHost.spec
  GitlabCi.spec
  WatcherCard.spec
  OwnWatchers.spec
  Addons.spec
  TokensSpec.spec
  PlanUsageSpec.spec
  Native.spec
  NativeChat.spec
  HideTabs.spec
  Origins.spec
