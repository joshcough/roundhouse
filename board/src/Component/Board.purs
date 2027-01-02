-- | The board's shell: header (brand, what Claude is doing, the connection, Chat and ? buttons), the lane bar, the lanes
-- | (#2008: Component.Lanes decides from the window's width which are on screen and how wide; drawn in one fixed DOM
-- | order with CSS `order`, widths through the CSSOM), the poll loop (BoardHelpers.nextPolls),
-- | the keys (Utils.Keys), the remembered prefs (Utils.Prefs; the open pane is in the URL hash), and the board's writes:
-- | the chat's send, a to-do's tick / un-tick (optimistic, rolled back on a refusal, with an Undo toast) and a question
-- | card's answer, and his tapback on a note (#2002: drawn at once, put back on a refusal). Pictures are fetched once each with the key and kept as object URLs.
module Component.Board
  ( component
  , Input
  , State
  , CaptureFor
  , initialState
  , header
  , closePopovers
  , toast
  ) where

import Prelude

import Control.Alt ((<|>))

import Bridge.Api (ApiError(..), browserOnline, errorText, forgetToken, isNotApproved)
import Bridge.Native as Native
import Bridge.NativeHelpers (CardsEvent, HandsFreeEvent(..), RoadEvent, attachMessage, captureMessage, cardsMessage, approveMessage, decodeApprovalEvent, decodeAttachEvent, decodeCardsEvent, leaveCardMessage, noCards, decodeCaptureEvent, decodeScreenshotEvent, decodeHandsFreeEvent, decodeNativeEvent, decodeRoadEvent, dictationMessage, dictationSend, handsFreeEnd, handsFreeMessage, handsFreeSpeak, maxDraft)
import Component.HandsFree as HF
import Component.HoldHelpers (Here(..), holdHere, holdsWords)
import Data.Argonaut.Core (Json, fromArray, fromBoolean, fromObject, fromString, jsonNull, toObject)
import Foreign.Object as O
import Bridge.Types.AgentOutput (OutputView(..), decodeAgentOutput, isLoading, outputFail)
import Bridge.MonadBridge (class MonadBridge, sendTap, stopOrphan, stopProcesses, installsPost, resumeAgent, askRow, agentOutput, watcherPost, codeHostPost, addonPost, tokenSwitchPost, answerCard, decideCard, dismissTodo, laterTodo, laterTodos, groupTodo, repeatTodo, passBackTodo, phoneForget, phonePair, bridgeSettingsSave, bridgeRestart, dropImageUrl, getImageUrl, getJson, reactNote, starMessage, priorityTodo, reportWrong, stepTodo, sendMessage, sendReply, sendReplyTo, sendReplyAnswers, seenTodo, seenTodos, tickTodo, uploadShot, uploadFile, locateFiles)
import Component.Capture as CaptureView
import Component.CaptureHelpers as Capture
import Component.Speak (Speak)
import Component.ShotHelpers (Shot, captured, dropNote, dropSplit, fileLines, fileMax, folderUnread, going, joining, myTurn, outgoingShots, picture, ready, release, screenshot, retryWait, room, shotName, shotPlace, tooMany, trayId, trayPictures)
import Utils.Pictures as Pictures
import Utils.PicCache as PicCache
import Utils.Quiet (dockLine, placeQuiet)
import Utils.Capture (canShare, grab, onScreen) as Tab512
import Utils.Draw (cameraHidden, draw) as Draw
import Utils.PicViewer as PicViewer
import Utils.PicGrid as PicGrid
import Utils.PicSeen as PicSeen
import Component.ChatFind as Find
import Component.ChatPictures as Pics
import Component.StayReply as StayReply
import Component.PicViewer as PicViewerView
import Web.File.File (File, toBlob)
import Data.String.Regex (test) as R277
import Data.String.Regex.Flags (noFlags) as R277
import Data.String.Regex.Unsafe (unsafeRegex) as R277
import Bridge.Types.Image (Image, imagePath, shotImage)
import Component.CardsHelpers (Pick, answeredText, armCards, armed, answers, answersOnTap, emptyPick, openOther, toggle, typeOther)
import Component.ImagesHelpers (Held(..), Retry, afterFail, heldAs, imageGone, imageLoading, imagePlan, imageWaiting, isDue, kicked, maxImages, nearImages, nearestLast, noTry, peeked, sizedImage, smallKey, smallOf, trying)
import Data.Map (Map)
import Data.Map as M
import Data.Set (Set)
import Data.Set as Set
import Bridge.Types.Agent (Agent, AgentCounts, decodeAgentsPage, finishTime)
import Bridge.Types.Change (Change, decodeChangesPage, isLive)
import Bridge.Types.Graph (Graph, Node, decodeGraph)
import Bridge.Types.Jira (decodeJiraPage)
import Bridge.Types.Process (Processes, decodeProcesses)
import Component.Installs (tabCount) as InstallsView
import Bridge.Types.Installs (Change(..), Installs, decodeInstalls, told) as Installs
import Component.ProcessesList (openKey) as ProcessesList
import Component.ProcessesList (openReplies, processesDue, stopIds, stopKeyOf, stoppedText)
import Bridge.Types.Watcher (BridgeHost, Watcher, WatcherCard, WatchersPage, decodeBridgeHost, decodeGhLine, decodeWatcherCard, decodeWatchers, decodeWatchersPage)
import Bridge.Types.CodeHost (decodeCodeHost, restoredOf, turnedOnOf)
import Component.WatchersSettings (GitlabHostField, codeHostNoteText, gitlabCheckResult, gitlabHostIdle)
import Component.WatchersSettings (OwnForm, ownFormBody, ownFormCheck, ownFormNew, ownFormOf, ownFormSet, ownErrOnName) as Own -- story #432
import Bridge.MonadBridge (ownWatcherAdd) -- story #432
import Component.WatcherCard as WatcherCard
import Component.DiffPanel as DiffPanel
import Component.DiffHelpers (anchorKey, commentFor, commentKey, diffQuery, dropComment, reviewMessage, saveComment, canSave)
import Bridge.Types.Diff (Comment, DiffSheet, DiffTarget, Loadable(..), decodeDiffFile, decodeDiffList)
import Component.WatchersHelpers (parseGroupFolds, showGroupFolds, toggleGroupFold, watchersDue)
import Component.WatchersHelpers (pageBehind, passRunning) -- to-do #1011
import Bridge.Types.Addon (AddonsPage, decodeAddonsPage)
import Bridge.Types.Tokens (TokensPage, decodeTokensPage)
import Component.AddonsHelpers (addonsDue)
import Component.PlanGraph (storyGraph)
import Component.JiraGraph (epicReady, focusEpic, graphNote, jiraKey, jiraNone, jiraWork, ticketGraph)
import Graph.Zoom (ZoomOp(..), clampZoom, fitZoom, stepZoom)
import Graph.Zoom as Zoom
import Component.JiraHelpers (JiraState, applyPage, availableLanes, filterRows, issues, jiraAvailable, jiraDue, jiraPath, noJira, pickedLists)
import Component.JiraPanel as JiraPanel
import Bridge.Types.Story (Story, decodeStoriesPage)
import Component.PlanHelpers (PlanFilter, PlanState, Place(..), applyStories, askMessage, askBtnId, moveBy, movePlace, storyRepoCheck, storyRepos, noPlan, noPlanFilter, planDue, planPath, storyTags)
import Component.PlanHelpers (TodoMove, dropAt, dropLayout, gripId, groups, isTodoList, moveBtnId, stuckWords, todoMove, workStories, workTodos) as PlanGroups
import Bridge.Types.WorkOrder (WorkRow, workOrderOf)
import Bridge.MonadBridge (storyOrderPost, todoOrderPost) -- story #399, to-do #2496
import Component.PlanPanel as PlanPanel
import Bridge.Types.PlanUsage (decodePacing, planChip)
import Component.PlanPopover as PlanPopover
import Component.ConnPopover as ConnPopover
import Bridge.Types.Status (Hold, QuestionCard, Status, decodeStatus)
import Bridge.MonadBridge (compactSession, resetSession) -- to-do #516, story #357
import Component.SessionMenu as SessionMenu -- story #357
import Bridge.MonadBridge (gitlabHostPost) -- to-do #1069
import Bridge.MonadBridge (originsPost, tabsPost) -- story #625, to-do #1007
import Bridge.Types.Origins (Origins, decodeOrigins, noOrigins)
import Component.Origins as Origins
import Bridge.MonadBridge (dismissFinishedPost) -- to-do #1039
import Bridge.MonadBridge (chatSeenPost) -- to-do #2424
import Bridge.MonadBridge (pacePost, pacingPost, pacingPostBody) -- story #191; to-do #1952; story #505
import Data.Argonaut.Core (toArray, toString) as J1007
import Data.Array (mapMaybe, slice) as A1007
import Data.Array (drop, reverse)
import Utils.Time (stamp)
import Data.Array (tail) as A512
import Bridge.MonadBridge (staleTodo) -- "Still want these?"; its own line, so other branches that edit the long import merge
import Bridge.MonadBridge (autofixPost) -- story #327
import Component.ChangesAutofix as ChangesAutofix -- story #327
import Bridge.Types.Phone (decodeQr)
import Bridge.Types.BridgeSettings (BridgeSettings, decodeBridgeSettings)
import Bridge.Types.Shell (Shell, adminMessage, browserShell, chipName, closedMessage, decodeAdminEvent, decodeShellEvent, helloMessage, liveProfile, unpaired, prefMessage, textSizeMessage, profileMessage, profilePushMessage, profileRoadMessage)
import Bridge.Types.Thread (Star, Thread, ThreadRow, decodeStars, decodeThread, rowKey, rowT, starKey, starParts)
import Bridge.Types.Todo (Product, Todo, TodoCounts, canTick, decodeTodo, decodeTodosPage, handActions, stepAt)
import CSS.Class (cls, clsIf)
import Component.Action (Action(..))
import Component.WorkRows as WorkRows
import Component.AgentsHelpers (WorkView, addHidden, finishedRows, hiddenRows, isHidden, kept, kindOf, merge, migrateWatchersFold, parseHidden, parseJobFolds, parseKinds, removeHidden, showHidden, showJobFolds, showKinds, ticketIn, jiraKnown, toggleJobsFold, toggleKind, toggleFinishedOpen, workRows)
import Component.AgentsPanel as AgentsPanel
import Component.BoardHelpers (ChatKey(..), Pane(..), Poll(..), Problem(..), View, ViewIn, boardView, changeWords, questionsParts, chatKey, grip, gripDrag, lanePane, nextPolls, paneLane, paneName, paneSlug, parsePane, parseRoute, pastSlop, problemNotice, startProblem, tabAfterHide, tokenProblem)
import Component.Lanes (Dir(..), Lane(..), Layout, canHideTab, hideTab, showTab, tabsOffOf, capacity, graphLanes, graphOn, hide, keyStep, laneName, laneSlug, move, resetWidth, setGraph, showLane)
import Component.Lanes as Lanes
import Component.Menu as Menu
import Component.Dock (Dock, Edge(..), Target(..), dividers, edgeName, edgeSlug, evenAt, preview, rects)
import Component.Dock as Dock
import Component.DockAuto (Autos, autoOn, bucket, decodeAutos, drawnDock, encodeAutos, fits)
import Data.Number.Format (fixed, toStringWith)
import Component.BuildHelpers (BuildVerdict(..), barText, decideBuild, installRequest, parseKept, showKept)
import Utils.Meta (deviceKind)
import Component.ChangesPanel as ChangesPanel
import Component.ConnHelpers (connState, connWordsShown, liveRoad, offline, relayLine, relayTried, roadFix, roadWord)
import Component.Reconnect (refetchAfter, reconnecting, retryDelay)
import Component.Outbox (Outgoing, PendingIn, SendCheck(..), answerOf, decodeOutbox, encodeOutbox, landed, landedRow, pendingLine, pictureFailed, queuedAnswers, retryable, sendCheck, sendNoteOf)
import Component.NoteQuestions (noteQuestions, questionsByNote)
import Component.ChangesHelpers (FixError, Source, fixErrorCleared, fixSendOk, hiddenText, sourceLine, visible)
import Component.RowActions (todoReply)
import Component.ChatHelpers (Reply, ReplyRows, ticketReply, agentReply, answeredWords, decodeTraces, encodeTraces, changeReply, localTraces, replyBody, ReturnKey(..), afterSent, SendPlan(..), VoicePlan(..), voicePlan, voiceOffered, sendsAgain, sendWaitMs, dictatedDraft, DictIn(..), sendPlan, maxChars, keepReactions, keepStars, setStar, lastNoteReply, mergeRows, newestNoteT, noteImages, noteReaction, oldestT, reactionAfter, replyChip, replyQuestion, questionWords, returnKey, seenToSend, setReaction, unseen)
import Component.ChatPanel as ChatPanel
import Component.GraphPanel as GraphPanel
import Component.RowActions as RowActions
import Component.MrGraph (mentionKey, mentions, mrGraph)
import Component.Refs (RefCtx, refCtx)
import Component.RowLink as RowLink
import Component.Search as Search
import Component.TodoGraph (tabGraph)
import Component.TodosHelpers as TH
import Component.Projects as Proj
import Component.TodosHelpers (Src(..), SrcFilter, Tab(..), nextTab, noFilter, parseSrc, parseTab, passes, pickTarget, srcId, tabId, tabOf)
import Component.TodosPanel as TodosPanel
import Component.View (brand, domId, testId)
import Component.ConnectionSettings as ConnectionSettings
import Component.Settings as Settings
import Component.Unread as Unread
import Component.SettingsTab as SettingsTab
import Component.Notices as Notices
import Bridge.Types.Notice (Notice)
import Data.Array ((..), catMaybes, concatMap, cons, delete, elem, filter, find, findIndex, foldM, foldl, head, index, init, last, length, mapMaybe, mapWithIndex, nub, nubByEq, null, partition, take, takeEnd, uncons, zip)
import Utils.Json (field, int, obj, str)
import Utils.Json as J
import Data.String.CodeUnits as SCU
import Data.Foldable (all, any, for_, minimum)
import Data.Traversable (for, traverse)
import Data.Either (Either(..), either, isRight)
import Data.Int (toNumber)
import Data.Argonaut.Core (fromNumber) as J
import Data.Argonaut.Core (toNumber) as JN
import Data.JSDate as JSDate
import Data.Maybe (Maybe(..), fromMaybe, isJust, isNothing, maybe)
import Data.Number as Number
import Data.String (Pattern(..), contains, joinWith, split, stripPrefix, toLower, trim)
import Data.Int (fromString, round) as Int
import Data.Tuple (Tuple(..), fst, snd)
import Effect (Effect)
import Effect.Aff (Milliseconds(..), attempt, delay, message, parallel, sequential)
import Effect.Aff.Class (class MonadAff, liftAff)
import Effect.Class (liftEffect)
import Effect.Exception (try)
import Effect.Ref (Ref)
import Effect.Ref as Ref
import Control.Monad.Rec.Class (forever)
import Control.Monad (whenM)
import Halogen as H
import Halogen.HTML as HH
import Halogen.HTML.Events as HE
import Halogen.HTML.Properties as HP
import Halogen.Query.Event as HQE
import Halogen.Subscription as HS
import Routing.Hash (getHash, setHash)
import Utils.Build (buildStamp)
import Utils.CardDrag as CardDrag
import Utils.Dom (focusSel, pageHidden, toEnd, keepLanePlace, backToLanePlace, placeReactBar, Box, boxToEnd, userActed, chatAtEnd, chatMovedUp, watchChatEnd, revealOther, keepAtEnd, watchLongPress, watchTouches, boundingRect, matchesAny, pointerOrFocusIn, focusedTestId, focusTestId, revealWorkRow, refocusTestId, touchKeyboard, fingerTyping, isTyping, watchTyping, userScrolling, watchUserScroll, capturePointer, copyText, focusById, focusMoved, sheetOpened, trapTab, trapTabIn, scrollTopOf, scrollTopSel, inLaneMenu, keyboardFocused, onControl, pointerButton, pointerButtons, pointerX, pointerY, flashById, revealTab, scrollIntoViewById, revealOpened, revealMenu, focusNoScroll, scrollStartById, setVar, inReactBar)
import Utils.Keys (KeyAction(..), keyList, keyToAction)
import Utils.Kept as Kept
import Utils.MessageBox as MessageBox
import Utils.Unread as Unread
import Utils.History as History
import Utils.Transcript as Transcript
import Utils.Prefs as Prefs
import Component.DrawClock (Pace(..), drawnLastOk, drawnNow)
import Utils.Memo as Memo
import Utils.Same (alike, counted, sameFields, settled, steady)
import Utils.TextSize as TextSize
import Utils.Paste as Paste
import Web.DOM.Element as Element
import Web.Event.Event (EventType(..), preventDefault, stopPropagation, target)
import Web.UIEvent.MouseEvent as ME
import Web.HTML (window)
import Web.HTML.HTMLDocument as HTMLDocument
import Web.HTML.HTMLElement as HTMLElement
import Web.HTML.Location (hostname, reload)
import Web.HTML.Window as Window
import Web.Storage.Storage as Storage
import Web.UIEvent.KeyboardEvent as KE
import Web.UIEvent.KeyboardEvent.EventTypes as KET

-- | The key (empty: this page did not come from the Mac that runs the bridge) and the token's cell, shared with the
-- | requests (AppM's Env). `native`: the app's bundled board (NativeM): no key, no token of its own, no reload bar.
type Input = { key :: String, token :: Ref String, native :: Boolean }

type State =
  { key :: String
  , native :: Boolean
  , tokenRef :: Ref String
  , problem :: Maybe Problem
  , tab :: Pane
  , layout :: Layout -- #2008: his lanes (order, hidden, dragged widths, last), saved as board.lanes
  , width :: Number -- the window's width, the one thing the lanes are measured from
  , cap :: Int -- how many lanes fit (the previous answer: the hysteresis)
  , drag :: Maybe { lane :: Lane, left :: Number, from :: Number, moved :: Boolean } -- a grip under the pointer, its lane's left edge, where it went down, and whether it has moved past the slop
  , laneMenu :: Maybe Lane -- the lane whose ⋯ row is open
  , graphWide :: Maybe Lane -- #2026: the lane whose graph is open over the board (Wide)
  -- | docs/plans/2026-12-11-board-dock-layout.md: the open panels' split tree (board.dock), drawn from 700 px of window
  -- | (dockMode; under 680 going down: one lane, as before); a panel's title being dragged (where the pointer went
  -- | down, past the slop yet, the board's box, the drop it would make); a divider's drag; the ⋯ menu's Move-to target
  , dock :: Dock
  , dockMode :: Boolean
  -- | 2026-12-11: too narrow for his saved tree (a pane under its minimum), the board draws an automatic
  -- | arrangement instead (Component.DockAuto); drags there go to that width bucket's own arrangement (board.dockAuto)
  , auto :: Boolean
  , autos :: Autos
  , dockDrag :: Maybe { lane :: Lane, fromX :: Number, fromY :: Number, moved :: Boolean, box :: Box, over :: Maybe { target :: Target, edge :: Edge } }
  , divDrag :: Maybe { index :: Int, box :: Box, from :: Number, moved :: Boolean }
  , moveTarget :: Maybe Target
  , agents :: { last :: Int, agents :: Array Agent }
  , agentsLoaded :: Boolean
  , finished :: Maybe Int
  , finishedCounts :: Maybe AgentCounts
  , todoCounts :: Maybe TodoCounts
  , todoProducts :: Array Product -- to-do #2622: the bridge's products and their repos (the Project menu, the Group field)
  , agentsTab :: String
  , showSystem :: Boolean -- the Work lane's ⋯ "Show system jobs" (board.systemJobs, per device); off: hidden
  , todoFiltersOpen :: Boolean -- to-do #2138: a narrow or touch To do lane's From chips open (board.todoFiltersOpen, per device)
  , workFiltersOpen :: Boolean -- to-do #2463: the Work bar's Filter menu open (for now only: a menu, never saved)
  , workBgOpen :: Boolean -- to-do #2269: the phone's Background jobs line open (board.workBgOpen, per device)
  , workMenu :: Maybe String -- to-do #2269: the phone's open ⋯ on a Work card or row (not kept)
  , watcherGroupFolds :: Array String -- story #298: the Work tab's folded watcher groups (board.watcherGroupFolds, per device)
  , work :: WorkView -- the Work lane's kind chips and hide rules (board.workKindsOff, board.workHidden, per device)
  , olderMore :: Boolean
  , todos :: Array Todo
  , todosLast :: Int
  , todosLoaded :: Boolean
  , todoTab :: Tab
  , todoSrc :: SrcFilter -- the From chips, saved as board.todoFrom
  , project :: Proj.Project -- story #248: the lane bar's Project menu, every panel narrowed to it (board.project, the device's)
  , blockedFolded :: Boolean
  , todoGroupFolds :: Array String -- story #358: the to-do groups folded (their keys; board.todoGroupFolds, one a line: a bridge's own key, since a group's name or story is that bridge's, to-do #1825)
  , changes :: Array Change
  , showEnded :: Boolean -- story #246: merged and closed changes shown (board.changesShowEnded; off by default)
  , changesLoaded :: Boolean
  , checkedAt :: Maybe Number
  , changesReview :: Maybe String
  , changesNames :: Maybe { one :: String, many :: String } -- the coordinator's words (--changes-names), as GET /v1/changes serves them
  , changesHidden :: { repo :: Int, age :: Int } -- #1998: the "n not shown" counts
  , autofix :: { top :: Maybe { max :: Int, repos :: Array String }, open :: Boolean, sending :: Array String, error :: Maybe { repo :: String, text :: String } } -- story #327: the MRs Filters > Auto-fix section
  , changesHint :: Maybe Int
  , changesSeen :: Maybe Int
  , changesAt :: Number
  , graph :: Maybe Graph
  , graphLast :: Maybe Int
  , graphMissing :: Boolean
  , status :: Maybe Status
  , rows :: Array ThreadRow
  , rev :: String
  , threadMore :: Boolean
  , historyLine :: String -- story #213: Settings > General's line of how much chat history this device keeps ("": not read yet)
  , transcript :: { busy :: Boolean, line :: String, saved :: Boolean, note :: Maybe { text :: String, warn :: Boolean } } -- story #152: Save transcript's state, this device's last save, and what the last press did
  , threadLoaded :: Boolean
  , draft :: String
  -- | #527: the box that shows formatting as he types: his setting, whether this page can run it, and its paste offer
  , richBox :: Boolean
  , richWorks :: Boolean
  , boxOffer :: Boolean
  , shotSizes :: M.Map String { w :: Int, h :: Int } -- to-do #2271: his pictures' sizes (Pictures.keptSizes)
  , sentPics :: M.Map Int (Array String) -- to-do #2291: a queued message's picture ids (drawn from his own bytes until it lands)
  , shots :: Array Shot -- his pictures for the next message (docs/plans/2026-12-11-board-send-pictures.md)
  , shotN :: Int
  , shotNote :: Maybe { text :: String, at :: Number } -- "only 4 fit", "only pictures": a line over the box for 8 s
  -- | story #512: "Screenshot is in Chat", for a few seconds. quiet: said to VoiceOver alone; undo: the one that joined his
  -- | message (to-do #3266), and the camera button it was taken with
  , shotSaid :: Maybe { text :: String, go :: Boolean, quiet :: Boolean, undo :: Maybe { n :: Int, btn :: String }, at :: Number }
  -- | Story #512 (Component.Capture): who takes the picture of the screen (Nothing: no button); asked and not answered yet;
  -- | what the board showed at that tap, while its sheet is open; the one capture (its sheet, then its upload); queued ones
  -- | the bridge refused, kept until Try again or Discard; what was said last
  , captureWay :: Maybe Capture.Way
  , captureAsked :: Maybe Number
  , captureFor :: Maybe CaptureFor
  , capture :: Maybe Capture.Cap
  , captureRefused :: Array { o :: Outgoing, why :: ApiError }
  , captureSaid :: Maybe { text :: String, sent :: Boolean, at :: Number }
  , dropping :: Boolean -- files dragged over the chat pane
  , sending :: Boolean -- #1999: the outbox's head is on its way (Send stays live: the queue takes more)
  , sendError :: Maybe String
  -- | #1999 (Component.Outbox): what Send queued and has not landed yet, in order; the next key; Send tapped while a
  -- | picture uploads (it goes by itself once it is up); the note question rows his tap answered (until the row closes)
  , outbox :: Array Outgoing
  , outboxKey :: Int
  , sendWhenUp :: Boolean
  , qSent :: Array { id :: Int, option :: String }
  -- | #2005: the question cards he opened whole on a phone; "Answered: …" lines for cards answered here (until the
  -- | bridge's own note for it is in the thread); when an empty Send was tapped (its line says why for a few seconds)
  , cardsOpen :: Array String
  , cardTraces :: Array { key :: String, text :: String, full :: String, at :: Number }
  , sendHintAt :: Number
  , voiceNote :: Maybe { text :: String, at :: Number } -- to-do #3096: why the microphone beside a Reply did nothing, for a few seconds
  , seenNoteT :: Number
  , seenSent :: Number -- to-do #2424: the seen time last sent to the bridge (the app icon's unread badge); 0 = none this load
  , atBottom :: Boolean
  , stays :: Array StayReply.Stay -- to-do #4293: his replies sent while he reads further up
  , searchBack :: Boolean -- story #326 (UI review): after a search opened an old note, a pill back to the newest
  , filter :: String
  , filterOpen :: Boolean
  , finishedSearch :: String -- to-do #343
  , cursor :: Maybe String
  , flash :: Maybe String
  , keysOpen :: Boolean
  , search :: Search.SearchState -- story #326: the search sheet (Component.Search)
  , updateOpen :: Boolean -- the "Update ready" sheet (the Install update chip)
  , now :: Number
  , tz :: Number
  , visible :: Boolean
  , failures :: Int
  , fromKept :: Boolean -- to-do #766: the rows are what this device kept from last time; the first round is not back yet
  , keyStale :: Boolean -- the last answer was a 403 board-key (shown in the header while a reload is held back)
  , down :: Boolean -- the last failed call got no answer at all (the header says "not answering", not an old refusal)
  , lastOk :: Number
  , lastRound :: Number
  , agentsAllAt :: Number
  , skipped :: Int
  , refused :: Int
  , tokenDraft :: String
  , ticking :: Array Int
  , proj :: Proj.Found -- to-do #3125: every row's project, found once per change of the lists (projFound)
  , stepDrafts :: Map String String -- to-do #295: input steps' fields as typed, by "<row>:<step>"
  , undo :: Maybe { id :: Int, title :: String, done :: Boolean, dismissed :: Boolean, at :: Number }
  , holds :: Array TH.Held -- to-do #2475: rows his own tick moved out of the tab on screen, drawn where they were until he has moved on
  , moveUndo :: Maybe TH.MoveUndo -- to-do #2133: the last move to Later or back, while its toast (with Undo) shows: 15 s, longer while the mouse or the keyboard is on it
  , moveShownAt :: Number -- when that toast appeared (moveUndo.at is pushed on while it is held): a press on Undo within 0.4 s of it is the second half of the one that moved them
  , rowMoveAt :: Number -- the last press on a row's Bring back or Move to Later: one within 0.4 s of it is the same double press, now over the next row
  , rowLink :: Maybe { hash :: String, since :: Number } -- #159: the row the address names (#row-agent-<id>...), looked for until the board has it
  , installAskedAt :: Number -- when the app-behind notice's tap last asked Claude to install (0 = never)
  , finding :: Maybe String -- to-do #3877: the message Show in chat is looking for (its key), until it is on screen
  , lanesWas :: Maybe { layout :: Layout, dock :: Dock } -- the lanes before Show in chat brought Chat in: its way back puts them back
  , groupMoved :: Maybe { id :: Int, from :: String, at :: Number } -- to-do #2622: the last row put in another project or group, and where it was: the row note of that moment has an Undo
  , rowNote :: Maybe { text :: String, at :: Number } -- ... and the note when it is not there
  , tickError :: Maybe { text :: String, at :: Number }
  , openAgents :: Array String
  , openTodos :: Array Int
  , replying :: Maybe Reply -- #1999 / #2013: the to-do or message the next send answers (the chip over the box)
  , replyComment :: Boolean -- story #361: he unticked "This answers the question": the reply is only a comment
  , picks :: Map String Pick
  -- | docs/plans/2026-12-11-question-expiry.md: the option selected on a question row (sent only by its Submit), the rows
  -- | being sent, and a refused one's reason. While one is selected the To do rows are not replaced (no reordering).
  , qPick :: Maybe { id :: Int, option :: String }
  , qPicking :: Array Int
  , qPickAt :: Number -- when it was selected: the freeze lasts at most a minute (Submit checks the row again anyway)
  , qPickError :: Maybe { id :: Int, text :: String }
  , answering :: Array String
  , answered :: Array String
  , cardError :: Maybe { id :: String, text :: String }
  -- | Phone approvals: the pairing QR code on screen (POST /v1/phone/pair's answer), and a refused request's words.
  , phoneQr :: Maybe { rows :: Array String, expiresAt :: Number, text :: String }
  , phoneError :: Maybe String
  -- | Settings, Bridge (to-do #290): GET /v1/bridge/settings's answer, a refused save's words, the relay address being
  -- | typed (Nothing: not edited), and Restart bridge pressed (until the first good round after the bridge came back).
  , bridge :: Maybe BridgeSettings
  , bridgeError :: Maybe String
  , bridgeUrl :: Maybe String
  , road :: Maybe RoadEvent -- msg #750: the app's road now (its `road` event), for the header's label; to-do #2328: why it is the relay
  , pageHost :: String -- the page's own host (a browser's board: the bridge that served it)
  , bridgeRestarting :: Maybe Number -- when Restart bridge was pressed
  , compactNote :: Maybe { text :: String, at :: Number } -- Compact's answer (to-do #516), shown beside it for 20 s; Clear's and Restart's too (story #357); a refusal is sessionRefused
  , planPop :: Boolean -- msg #1854: the plan chip's popover is open
  , connPop :: Boolean -- #2010: the connection chip's popover is open
  , sessionMenu :: Boolean -- story #357: the header's Claude menu is open
  , sessionAskAt :: Number -- when that question was drawn: its answer counts only half a second later, so a double tap on Restart never answers it (UI review, to-do #1834)
  , sessionRefused :: Maybe String -- why the last Compact, Clear or Restart did not happen; stays until he closes it or opens the menu again
  , sessionAsk :: Maybe String -- story #357: its confirm for "clear" or "restart"; "compact": the box for a note (to-do #2064)
  , compactBox :: SessionMenu.CompactBox -- to-do #2064: the note is kept until it is sent or cancelled
  , sessionAfterSeen :: Number -- story #357: the last Clear or Restart whose result line he has seen (the menu opened since)
  , settingsOpen :: Boolean -- the Settings sheet (the header gear, msgs #456 / #458)
  , settingsTab :: SettingsTab.Tab -- its open tab (to-do #761); the gear opens it on the one picked last
  -- | Settings, Profiles and This device (to-do #352): the shell's state (the app's, or a browser's one profile), the
  -- | open profile form, and the profile whose Delete is asking
  , shell :: Shell
  , profileForm :: Maybe ConnectionSettings.ProfileForm
  , removing :: Maybe String
  , images :: Map String String
  -- | To-do #3784: the pictures' tries that failed, the ones whose file is gone, the ones being fetched (since when) and
  -- | the ones waiting for a turn (Component.ImagesHelpers; a small one of the Pictures tab under its smallKey)
  , picTries :: Map String Retry
  , picGone :: Set String
  , picBusy :: Map String Number
  , picQueue :: Array { im :: Image, path :: String }
  , picViewer :: Maybe PicViewerView.Viewer -- to-do #2299: the picture open full screen
  , drawnAt :: Map String Number
  -- | #2002: the note whose tapback bar is open, the tapbacks on their way, a refused one's reason, and the long press
  -- | under way (its note and a counter, so a finger lifted early never opens the bar)
  , reactOpen :: Maybe Int
  -- | to-do #1338: the reactions bar was opened with the log at its end (closing it goes back there)
  , barFromEnd :: Boolean
  , fixing :: Maybe String -- #2006: the change row whose "Fix it" waits for Send / Cancel
  , fixSent :: Array { id :: String, msg :: String }
  , fixSending :: Array String -- rows whose message is on its way: no second send
  , fixError :: Maybe FixError -- the row whose Send failed, and why (shown on that row only)
  , wrongAsk :: Maybe String -- docs/plans/2026-12-11-work-reconcile.md: the Work row whose "This is wrong" waits for File it / Cancel
  , dropAsk :: Maybe Int -- story #324: the recurring row whose Delete waits for its confirm / Cancel
  , stopAsk :: Maybe String -- to-do #832: the orphaned job whose Stop waits for Stop it / Cancel
  , wrongSending :: Array String
  , resumeSending :: Array String -- to-do #925: paused rows whose Resume is on its way: no second send
  , askSending :: Array String -- story #170: rows whose ❓ is on its way (the button reads "❓ Sent" at once)
  , askNote :: Maybe { id :: String, text :: String } -- a ❓ that did not go: why, on that row
  , outputs :: Map String OutputView -- story #306: agent rows whose Show output was tapped (nothing is read before); never stored
  , diff :: Maybe DiffSheet -- story #322: the Changes sheet of a Work or MRs row (GET /v1/diff, read on the tap)
  , diffDrafts :: Map String (Array Comment) -- its comments not yet sent, per row ("agent:<id>" / "change:<id>"), kept while the board runs
  , wrongNote :: Maybe { id :: String, text :: String } -- the answer, shown on that row only
  , reacting :: Array Int
  , reactError :: Maybe { text :: String, at :: Number }
  -- | story #212: the Chat lane shows the Starred list; the list (GET /v1/board/stars) and whether it came; the stars on
  -- | their way ("msg:<id>" / "note:<id>"); a refused one's reason
  , starredOpen :: Boolean
  , pics :: Pics.State -- story #592: Chat's Pictures
  , stars :: Array Star
  , starsLoaded :: Boolean
  , starring :: Array String
  , starError :: Maybe { text :: String, at :: Number }
  -- | To-do #3653: what Ask for approval came to; `wait`: the Mac is still being asked. seenHeld: the bridge refused
  -- | "the chat was seen", so it is not sent again until this device is approved.
  , approval :: Maybe { text :: String, at :: Number, wait :: Boolean }
  , seenHeld :: Boolean
  -- | Step 4 (docs/plans/2026-12-11-native-shell.md): the app offers its dictation; it listens; the Mac refines; its note
  , speak :: Boolean
  , cardsAt :: CardsEvent -- to-do #3071: where the app answers a card on this device, and the ones put away here
  -- | the app's own attach menu replaces the file picker (a screenshot of the app is one of its items)
  , attachMenu :: Boolean
  , listening :: Boolean
  , starting :: Boolean -- to-do #2728: the app was asked to listen and keeps no sound yet
  , refining :: Boolean
  , dictNote :: String
  -- | P3-R1: Send while the app listens or the Mac refines: the message waits for the words (until this time, at most 15 s)
  , sendWaiting :: Maybe Number
  -- | C3-2: the box as the app's dictation last wrote it (its base at Speak); C3-4: Speak tapped, no answer yet (until then)
  , dictated :: Maybe String
  , dictBase :: Maybe String -- to-do #2728: the box at Speak, which the words come after
  , dictIn :: DictIn -- to-do #3292: the box all of the above is about
  , captureLeaving :: Boolean -- to-do #3292: the screenshot window asks before it lets words go
  , micPending :: Maybe Number
  -- | Story #323: the hands-free loop (Component.HandsFree), whether the app offers it, its 250 ms clock running, and one
  -- | thread answer from the bridge in this page load (before it, a switch-on would read the notes kept from last time)
  , handsFree :: HF.Model
  , hfOffered :: Boolean
  , hfTicking :: Boolean
  , hfUsed :: Boolean -- to-do #3255: a spoken message went once on this device, so how to use it is known
  , threadLive :: Boolean
  , served :: String -- #2019: the board build the bridge serves now (the thread poll's build)
  , newBuild :: Boolean -- it differs from this page's: the reload bar is up
  , appBehind :: Boolean -- the app's bundled board: the bridge serves another build (no reload can fetch it)
  , appBarHidden :: String -- the served build whose "board differs" bar he closed (board.appBarHidden)
  , noticesOpen :: Boolean -- to-do #309: the header's notice list is open
  , restoreFromBottom :: Maybe Number -- #132: the chat's place before his Reload, put back on the first thread load
  , unreadLines :: Array Unread.Line -- to-do #2726: the "New" line over the first unread message
  , unreadSeen :: Array String -- unread messages (page ids) that were on screen while one before them was not
  , markKnown :: Boolean -- the bridge has said what he has read on his other devices, since the page opened or came back
  , markAskedAt :: Number
  , away :: Boolean -- until the first answer after the page opened or came back: what it brings came while he was away
  , backAt :: Number -- when the page came back on the screen: only an answer asked for after it ends `away`
  , jumpAt :: Number -- when he last chose the newest (the pill, a send): his tap then is no scroll off the end
  , passed :: Number -- to-do #3816: "Go to the end" was his choice: messages up to here no longer hold the view; still unread
  , newAt :: Unread.At -- where the first unread message is from what he sees
  , newFinding :: Boolean -- the pages with the first unread message are on their way (he tapped)
  , gapAt :: Number -- the rows are whole from the newest down to here, the unread ones before it are not drawn yet; 0: all there
  , coldOpen :: Boolean -- until the first answer after the page opened
  , chatPlace :: Maybe String -- to-do #2291: where he was reading when the page last left the screen (Kept.place), put back on the first draw
  , jira :: JiraState -- docs/plans/2026-12-10-jira.md: GET /v1/jira (the lane is offered only when configured)
  , jiraPick :: Maybe String -- the Jira lane's list chip (Nothing: All), saved as board.jiraList
  , jiraOpen :: Maybe String -- story #177: the issue whose page the Jira lane shows
  , jiraDoneOpen :: Boolean
  , jiraZoom :: Number -- to-do #1907: the Jira graph's scale (1.0: 100%)
  , jiraEpic :: Maybe String -- story #428: the Jira graph's epic chip (Nothing: All epics), saved as board.jiraEpic
  , jiraShowDone :: Boolean -- to-do #1928: the Jira graph draws done tickets too (saved per bridge as board.jiraShowDone)
  , jiraPinch :: Maybe Number -- a pinch under way: the scale when it began
  , plan :: PlanState -- story #149: GET /v1/stories, the Plan lane
  , planOpen :: Maybe String -- the story whose page is open in the Plan lane (Nothing: the list)
  , planTrail :: Array String -- the stories a jump came from (Back returns to the last one)
  , planFilter :: PlanFilter -- its repo chip (board.planRepo) and Ready only (board.planReady); the text is the lane bar's filter
  , planDoneOpen :: Boolean -- Done lately unfolded
  , planDrag :: Maybe { list :: String, ref :: String, dropped :: Boolean, plan :: PlanState, now :: Number } -- story #399: a card held (list: to-do #2480, PlanDragStart); plan, now: the list as it was when it lifted (planHeld); dropped: its move is being saved
  , planStay :: Maybe { key :: String, till :: Number } -- to-do #2494: the card just pulled that cannot move, saying why until then
  , planOrderBusy :: Boolean -- story #399: a move being saved
  , planOrderNote :: Maybe { list :: String, ref :: String, text :: String, bad :: Boolean } -- story #399: what the last move did, shown under that story
  , planAsk :: Maybe { ref :: String, section :: Maybe String } -- story #414: the Ask box open on a story (and the page section it was asked from)
  , planAskText :: String -- the question being typed
  , planAskBusy :: Boolean
  , planAskNote :: Maybe { ref :: String, section :: Maybe String, text :: String, bad :: Boolean } -- what the last Ask did, shown under that story
  , storyRepoDraft :: String -- Settings > Watchers > Stories: the repo being typed
  , storyRepoError :: Maybe String -- why Add refused it (shown under the field)
  , watchers :: Array Watcher -- to-do #480: GET /v1/watchers, the Work view's Watchers line (both boards)
  , watchersAt :: Maybe Number -- when it was last asked (once a minute)
  , processes :: Maybe Processes -- story #569: GET /v1/processes, the Work view's Processes list (Nothing: an older bridge)
  , processesAt :: Maybe Number
  , installs :: Maybe Installs.Installs -- to-do #3300: with GET /v1/watchers (Nothing: an older bridge)
  , installsError :: Maybe String
  , bridgeHost :: Maybe BridgeHost -- to-do #974: the code host, from the same answer (lane names, the Plan lane)
  , watcherPage :: Maybe WatchersPage -- Settings > Watchers (to-do #483): GET /v1/watchers?settings=1, read when the sheet opens
  , watcherError :: Maybe String
  , codeHostError :: Maybe String
  , fromFilter :: Origins.Filter -- story #625: the chat narrowed to some apps and devices, kept on this device
  , fromOpen :: Boolean
  , fromKeep :: Array String -- star keys shown whatever the filter says (for this visit)
  , nameEdit :: Maybe Origins.NameEdit
  , originsError :: Maybe String
  , originsHold :: Number -- until then his own change stands over a list that was on its way
  , tabsError :: Maybe String -- to-do #1007: why Hide this tab or Show was refused (Settings > General > Hidden tabs says it)
  , codeHostNote :: Maybe String -- what the last change did ("Now GitLab. Turned on: ...")
  , gitlabHost :: GitlabHostField -- to-do #1069, #998, #1000: the GitLab host field, Save and check and what it found
  , codeHostAsk :: Maybe String -- the host tapped and not yet confirmed (UI review: the change is asked about first)
  , watcherOpen :: Maybe String -- Settings > Watchers (to-do #838): the watcher whose own page is open (Nothing: the list)
  , ownForm :: Maybe Own.OwnForm -- story #432: Add a watcher or Edit, open (Nothing: closed)
  , ownDeleting :: Maybe String -- story #432: the watcher of your own whose Delete is being asked about
  , watcherCard :: Maybe { id :: String, card :: Maybe WatcherCard, error :: Maybe String, loadedAt :: Number } -- to-do #710: a watcher row tapped (GET /v1/watchers/<id>); loadedAt (story #197): when it was last read
  , tokensPage :: Maybe TokensPage -- Settings > Tokens (story #194): GET /v1/tokens, read when the sheet opens, then every 3 s while a count runs
  , tokensError :: Maybe String
  , pacingError :: Maybe String -- to-do #1952: the usage popover's Pacing: the bridge refused the last step
  , pacingDraft :: Maybe { count :: Int, hours :: Int } -- story #505: the pin being set in that popover
  , pacingFinish :: Maybe { day :: Int, time :: String } -- to-do #3388: the finish time being picked there
  , tokensAt :: Maybe Number
  , paceDraft :: { used :: Maybe String, reset :: Maybe String, error :: Maybe String } -- Settings > Tokens > Plan pace: the reading being typed, and why Save refused it (kept across reloads; story #191)
  , addonsPage :: Maybe AddonsPage -- Settings > Add-ons (to-do #733): GET /v1/addons, read when the sheet opens, then every 2 s while a job runs
  , addonsError :: Maybe String
  , addonsAt :: Maybe Number
  , addonLog :: Maybe String -- the add-on whose failed job's log is open
  , addonRemoving :: Maybe String -- the add-on whose "Remove downloads" waits for its yes
  }

component :: forall q o m. MonadAff m => MonadBridge m => H.Component q Input o m
component = H.mkComponent
  { initialState
  , render
  , eval: H.mkEval H.defaultEval { handleAction = handleAction, initialize = Just Init }
  }

initialState :: Input -> State
initialState i =
  { key: i.key
  , native: i.native
  , tokenRef: i.token
  , problem: startProblem { key: i.key, native: i.native }
  , tab: Agents
  , layout: Lanes.migrate Nothing
  , width: 1500.0
  , cap: 4
  , drag: Nothing
  , laneMenu: Nothing
  , graphWide: Nothing
  , dock: Dock.emptyDock
  , dockMode: true
  , auto: false
  , autos: M.empty
  , dockDrag: Nothing
  , divDrag: Nothing
  , moveTarget: Nothing
  , agents: { last: 0, agents: [] }
  , agentsLoaded: false
  , finished: Nothing
  , finishedCounts: Nothing
  , todoCounts: Nothing
  , todoProducts: []
  , agentsTab: "now"
  , showSystem: false
  , work: { kindsOff: [], hidden: [], reveal: false, jobFolds: [], ticketFolds: [], finishedOpen: [] }
  , workFiltersOpen: false
  , workBgOpen: false
  , workMenu: Nothing
  , todoFiltersOpen: false
  , watcherGroupFolds: []
  , olderMore: true
  , todos: []
  , todosLast: 0
  , todosLoaded: false
  , todoTab: ForYou
  , todoSrc: noFilter
  , project: Proj.AllProjects
  , blockedFolded: false
  , todoGroupFolds: []
  , changes: []
  , showEnded: false
  , changesLoaded: false
  , checkedAt: Nothing
  , changesReview: Nothing
  , changesNames: Nothing
  , changesHidden: { repo: 0, age: 0 }
  , autofix: { top: Nothing, open: false, sending: [], error: Nothing }
  , changesHint: Nothing
  , changesSeen: Nothing
  , changesAt: 0.0
  , graph: Nothing
  , graphLast: Nothing
  , graphMissing: false
  , status: Nothing
  , rows: []
  , rev: ""
  , threadMore: false
  , historyLine: ""
  , transcript: { busy: false, line: "", saved: false, note: Nothing }
  , threadLoaded: false
  , draft: ""
  , richBox: true
  , richWorks: false
  , boxOffer: false
  , shotSizes: M.empty
  , sentPics: M.empty
  , shots: []
  , shotN: 0
  , shotNote: Nothing
  , shotSaid: Nothing
  , captureWay: Nothing
  , captureAsked: Nothing
  , captureFor: Nothing
  , capture: Nothing
  , captureRefused: []
  , captureSaid: Nothing
  , dropping: false
  , sending: false
  , sendError: Nothing
  , outbox: []
  , outboxKey: 0
  , sendWhenUp: false
  , qSent: []
  , cardsOpen: []
  , cardTraces: []
  , sendHintAt: 0.0
  , voiceNote: Nothing
  , seenNoteT: 0.0
  , seenSent: 0.0
  , atBottom: true
  , searchBack: false
  , stays: []
  , filter: ""
  , filterOpen: false
  , finishedSearch: ""
  , cursor: Nothing
  , flash: Nothing
  , keysOpen: false
  , search: Search.noSearch
  , updateOpen: false
  , now: 0.0
  , tz: 0.0
  , visible: true
  , failures: 0
  , keyStale: false
  , fromKept: false
  , down: false
  , lastOk: 0.0
  , lastRound: 0.0
  , agentsAllAt: 0.0
  , skipped: 0
  , refused: 0
  , tokenDraft: ""
  , ticking: []
  , proj: Proj.nothingFound
  , stepDrafts: M.empty
  , undo: Nothing
  , holds: []
  , moveUndo: Nothing
  , moveShownAt: 0.0
  , rowMoveAt: 0.0
  , rowLink: Nothing
  , installAskedAt: 0.0
  , rowNote: Nothing
  , finding: Nothing
  , lanesWas: Nothing
  , groupMoved: Nothing
  , tickError: Nothing
  , openAgents: []
  , openTodos: []
  , replying: Nothing
  , replyComment: false
  , picks: M.empty
  , qPick: Nothing
  , qPicking: []
  , qPickAt: 0.0
  , qPickError: Nothing
  , answering: []
  , answered: []
  , cardError: Nothing
  , phoneQr: Nothing
  , phoneError: Nothing
  , bridge: Nothing
  , bridgeError: Nothing
  , bridgeUrl: Nothing
  , road: Nothing
  , pageHost: ""
  , bridgeRestarting: Nothing
  , compactNote: Nothing
  , planPop: false
  , connPop: false
  , sessionMenu: false
  , sessionAsk: Nothing
  , sessionAskAt: 0.0
  , sessionRefused: Nothing
  , compactBox: { note: "", busy: false, error: Nothing }
  , sessionAfterSeen: 0.0
  , settingsOpen: false
  , settingsTab: SettingsTab.General
  , shell: browserShell
  , profileForm: Nothing
  , removing: Nothing
  , images: M.empty
  , picTries: M.empty
  , picGone: Set.empty
  , picBusy: M.empty
  , picQueue: []
  , picViewer: Nothing
  , drawnAt: M.empty
  , reactOpen: Nothing
  , barFromEnd: false
  , fixing: Nothing
  , fixSent: []
  , fixSending: []
  , fixError: Nothing
  , wrongAsk: Nothing
  , stopAsk: Nothing
  , dropAsk: Nothing
  , wrongSending: []
  , resumeSending: []
  , askSending: []
  , askNote: Nothing
  , outputs: M.empty
  , diff: Nothing
  , diffDrafts: M.empty
  , wrongNote: Nothing
  , reacting: []
  , reactError: Nothing
  , starredOpen: false
  , pics: Pics.none
  , stars: []
  , starsLoaded: false
  , starring: []
  , starError: Nothing
  , approval: Nothing
  , seenHeld: false
  , speak: false
  , cardsAt: noCards
  , attachMenu: false
  , listening: false
  , starting: false
  , refining: false
  , dictNote: ""
  , sendWaiting: Nothing
  , dictated: Nothing
  , dictBase: Nothing
  , dictIn: InBox
  , captureLeaving: false
  , micPending: Nothing
  , handsFree: HF.idle
  , hfOffered: false
  , hfTicking: false
  , hfUsed: false
  , threadLive: false
  , served: ""
  , newBuild: false
  , appBehind: false
  , restoreFromBottom: Nothing
  , unreadLines: []
  , unreadSeen: []
  , markKnown: false
  , markAskedAt: 0.0
  , away: true
  , backAt: 0.0
  , jumpAt: 0.0
  , passed: 0.0
  , newAt: Unread.Here
  , newFinding: false
  , gapAt: 0.0
  , coldOpen: true
  , chatPlace: Nothing
  , appBarHidden: ""
  , noticesOpen: false
  , jira: noJira
  , jiraPick: Nothing
  , jiraOpen: Nothing
  , jiraDoneOpen: false
  , jiraZoom: 1.0
  , jiraEpic: Nothing
  , jiraShowDone: false
  , jiraPinch: Nothing
  , plan: noPlan
  , planOpen: Nothing
  , planTrail: []
  , planFilter: noPlanFilter
  , planDoneOpen: false
  , planAsk: Nothing
  , planAskText: ""
  , planAskBusy: false
  , planAskNote: Nothing
  , planDrag: Nothing
  , planStay: Nothing
  , planOrderBusy: false
  , planOrderNote: Nothing
  , storyRepoDraft: ""
  , storyRepoError: Nothing
  , watchers: []
  , bridgeHost: Nothing
  , watchersAt: Nothing
  , processes: Nothing
  , processesAt: Nothing
  , installs: Nothing
  , installsError: Nothing
  , watcherPage: Nothing
  , watcherError: Nothing
  , codeHostError: Nothing
  , fromFilter: Origins.noFilter
  , fromOpen: false
  , fromKeep: []
  , nameEdit: Nothing
  , originsError: Nothing
  , originsHold: 0.0
  , tabsError: Nothing
  , codeHostNote: Nothing
  , gitlabHost: gitlabHostIdle
  , codeHostAsk: Nothing
  , watcherOpen: Nothing
  , ownForm: Nothing
  , ownDeleting: Nothing
  , watcherCard: Nothing
  , tokensPage: Nothing
  , tokensError: Nothing
  , pacingError: Nothing
  , pacingDraft: Nothing
  , pacingFinish: Nothing
  , tokensAt: Nothing
  , paceDraft: { used: Nothing, reset: Nothing, error: Nothing }
  , addonsPage: Nothing
  , addonsError: Nothing
  , addonsAt: Nothing
  , addonLog: Nothing
  , addonRemoving: Nothing
  }

-- ---------------------------------------------------------------- render

render :: forall m. State -> H.ComponentHTML Action () m
render = HH.memoized sameFields (counted "board" draw) <<< keepProjects <<< undrawn

-- | To-do #3125: the fields that only say when to ask the bridge again are no part of what is drawn: a step that changes
-- | nothing else draws nothing. (Blanked here, so a drawing that starts to read one shows it at once, never late.)
-- | To-do #3954: nor is each second (drawPace), nor when a list was last asked for.
undrawn :: State -> State
undrawn s = s { now = drawnNow pace s.now, lastOk = drawnLastOk pace s.now s.lastOk, plan = Memo.keep sameFields "drawn.plan" s.plan { at = 0.0 }, jira = Memo.keep sameFields "drawn.jira" s.jira { at = 0.0 }, addonsAt = Nothing, tokensAt = Nothing, processesAt = Nothing, lastRound = 0.0, seenSent = 0.0, markAskedAt = 0.0, markKnown = false, changesHint = Nothing, todosLast = 0, agentsAllAt = 0.0, changesAt = 0.0, changesSeen = Nothing, rev = "", graphLast = Nothing, chatPlace = Nothing, watchersAt = Nothing, backAt = 0.0, qPickAt = 0.0, picTries = M.empty, picGone = Set.empty, picBusy = M.empty, picQueue = nothingQueued }
  where
  pace = drawPace s

-- | One and the same empty queue. A `[]` written in `undrawn` is a new array each time it runs, so no two states were ever
-- | the same and everything was drawn again at every step, about twice a second (to-do #3954).
nothingQueued :: Array { im :: Image, path :: String }
nothingQueued = []

-- | How often the clock is drawn (Component.DrawClock).
drawPace :: State -> Pace
drawPace s
  | not s.visible = Away
  | countsSeconds s = EverySecond
  | otherwise = Calm

-- | Is there something on the screen that counts seconds, or that comes or goes within seconds by the clock alone? A new
-- | one belongs here, or it is drawn up to 10 s late.
countsSeconds :: State -> Boolean
countsSeconds s =
  -- the connection: not well ("Reconnecting", "data from 12 s ago"), or its popover open ("checked 3 s ago")
  s.failures > 0 || s.lastOk <= 0.0 || s.now - s.lastOk >= 10000.0 || s.down || isJust s.problem || s.connPop
    || (s.settingsOpen && maybe false (\r -> r.road == "relay") s.road) -- "Last tried Direct 20 s ago"
    -- a message, a picture or a screenshot on its way ("Trying again in 4 s"), the microphone, Hands-free
    || not (null s.outbox)
    || any (\sh -> sh.retryAt > 0.0) s.shots
    || isJust s.capture
    || isJust s.captureSaid
    || isJust s.sendWaiting
    || dictBusy s
    || HF.active s.handsFree
    || within 6000.0 s.sendHintAt
    || maybe false (within 9000.0 <<< _.at) s.voiceNote
    -- a line that goes by the clock: Compact's, a Clear's or a Restart's
    || maybe false (within 21000.0 <<< _.at) s.compactNote
    || maybe false (\a -> a.until > s.now - 1000.0) (s.status >>= _.session >>= SessionMenu.afterWords)
    -- "checked 12 s ago" (it says minutes from the second one on), a running pass's time, a held card
    || (shows Changes && fresh s.checkedAt)
    || (s.keysOpen && fresh s.checkedAt)
    || (shows Jira && fresh s.jira.checkedAt)
    || isJust s.watcherCard
    || isJust s.planDrag
  where
  within ms at = at > 0.0 && s.now - at < ms
  fresh = maybe false (within 61000.0)
  shows p = elem p (viewOf s).panes

draw :: forall m. State -> H.ComponentHTML Action () m
draw s =
  HH.div [ cls [ "board", "tab-" <> paneSlug s.tab, clsIf (isJust s.drag || isJust s.divDrag || maybe false _.moved s.dockDrag) "dragging" ], testId "board", HE.onClick \e -> TapAnywhere (ME.toEvent e) ]
    ( [ header s
      -- story #512: the floating lines, in one place of the page: Utils.Quiet moves the very elements, so a sheet that opens must never take one over
      , HH.div [ cls [ "quiet-lines" ] ] [ maybe (HH.text "") (\l -> if shotSaidShown s l then shotSaidLine l else HH.text "") s.shotSaid, maybe (HH.text "") CaptureView.line (captureLineOf s) ]
      -- to-do #3266: always on the page, so VoiceOver says what comes into it
      , HH.div [ cls [ "sr-only" ], HP.attr (HH.AttrName "role") "status", testId "board.shotHeard" ] [ HH.text (maybe "" (\l -> l.text <> (if isJust l.undo then ". Undo is available" else "")) s.shotSaid) ]
      ]
        <> case s.problem of
          Just p -> case problemNotice s.native p of
            Just n -> [ notice (cameraOf s) n.title n.body ]
            Nothing -> [ tokenForm s ]
          Nothing -> [ laneBar s, skippedLine s, panesView s, toast s ]
        <> (if s.settingsOpen then [ Settings.sheetWith (cameraOf s) (settingsView s) ] else [])
        <> (if s.search.open then [ Search.sheet (cameraOf s) { search: s.search, now: s.now, tz: s.tz, many: (changeWordsOf s).many } ] else []) -- story #326
        <> (if s.keysOpen then [ keysSheet (cameraOf s) (paneTitle s Changes) (sourceLine s.checkedAt s.now s.changes) ] else [])
        <> (if s.updateOpen then [ updateSheet ] else [])
        <> maybeOr [] (\v -> [ PicViewerView.renderWith (picturesOf s) v (picsExtra s v) ]) s.picViewer -- to-do #2299
        <> (if s.problem == Nothing then maybeOr [] (\l -> [ graphSheet s l ]) s.graphWide else [])
        <> (if s.problem == Nothing then maybeOr [] (\c -> [ WatcherCard.sheet (cameraOf s) { id: c.id, label: watcherLabel s c.id, card: c.card, error: c.error, now: s.now, tz: s.tz, known: map _.id s.todos, loadedAt: c.loadedAt } ]) s.watcherCard else [])
        <> (if s.problem == Nothing then maybeOr [] (\d -> [ DiffPanel.sheet (cameraOf s) { sheet: d, comments: diffComments s d.target } ]) s.diff else [])
        <> maybeOr [] (\c -> if c.going then [] else [ CaptureView.sheet { real: Capture.realOffered s.captureWay (secretOf s), speak: noteSpeak s, leaving: s.captureLeaving } c ]) s.capture -- story #512
    )

-- | The board's pictures, the open capture and the message box's own among them (the full-screen viewer opens them too).
picturesOf :: State -> M.Map String String
picturesOf s = foldl (\m t -> M.insert t.pic.id t.url m) (maybe s.images (\c -> M.insert CaptureView.pictureId c.shot.url s.images) s.capture) (trayPictures s.shots)

-- | Story #512: the status line about a screenshot sent from another screen.
captureLineOf :: State -> Maybe Capture.SendLine
captureLineOf s = Capture.sendLine
  { cap: s.capture
  , stuck: isJust s.problem
  , refused: _.why <$> head s.captureRefused
  , queued: find _.capture s.outbox <#> \o -> { wait: if o.inFlight || isNothing o.error then Nothing else Just (pendingLine (pendingInOf s) o) }
  , said: s.captureSaid <#> \d -> { text: d.text, sent: d.sent }
  , chatSeen: chatSeenOf s
  , now: s.now
  }

-- | Chat is in front of him, with nothing over it.
chatSeenOf :: State -> Boolean
chatSeenOf s = chatOn s && not (chatAside s) && isNothing (lookOf s).sheet

-- | Story #512: what the board showed when the camera button was pressed; the row the message is about; which button it
-- | was (the focus goes back to it); the note typed so far.
type CaptureFor = { origin :: Capture.Origin, about :: Maybe Capture.About, btn :: String, note :: String }

-- | The camera button here: Nothing where nobody takes a picture (an app from before it) or no Mac is paired yet.
cameraOf :: State -> Maybe CaptureView.Camera
cameraOf s = if isJust s.captureWay && not (unpaired s.shell) then Just { why: Capture.tapRefusal s.capture, joins: joinsNow s } else Nothing

-- | Would the camera's picture join the message he is writing now (Capture.joins)?
joinsNow :: State -> Boolean
joinsNow s = Capture.joins { draft: s.draft, shots: s.shots, listening: s.dictIn == InBox && dictBusy s && not (HF.active s.handsFree), leaving: isJust s.sendWaiting || (s.sendWhenUp && isNothing s.sendError), stuck: isJust s.problem }

-- | Story #512, phase 5: the opened rows of what is on screen, each with its element's id ("" when it is what the open
-- | sheet is about): the Changes sheet's row; else the opened to-dos and work rows, a story's or a ticket's page.
openRowsOf :: State -> Array { id :: String, row :: Capture.OpenRow }
openRowsOf s = case (sheetOf s), s.diff of
  Just (Capture.ChangesOf _ _), Just d -> catMaybes
    [ if d.target.kind == "agent" then find (\a -> a.id == d.target.id) s.agents.agents >>= agentRow "" else find (\c -> c.id == d.target.id) s.changes >>= \c -> made "" (diffRowWords s d.target) (changeReply c) ]
  Just _, _ -> []
  Nothing, _ -> concatMap lane (viewOf s).panes
  where
  made id word reply = replyChip (replyRowsOf s) reply <#> \chip -> { id, row: { word, chip, reply, question: isJust (replyQuestion s.todos (openCards s) reply) } }
  agentRow id a = made id (kindOf a <> " " <> a.label) (agentReply a)
  lane = case _ of
    Todos -> A1007.mapMaybe (\n -> find (\t -> t.id == n) s.todos >>= \t -> todoReply t >>= made (domId ("todo:" <> show n)) ("to-do #" <> show n)) s.openTodos
    Agents -> A1007.mapMaybe (\i -> find (\a -> a.id == i) s.agents.agents >>= agentRow (domId ("agent:" <> i))) (WorkRows.openIds s.openAgents (workLines s).work s.agents.agents)
      <> A1007.mapMaybe (\x -> made x.id x.reply.snippet x.reply) (openReplies { stories: maybe [] _.stories s.plan.page, todos: s.todos } s.openAgents s.processes)
    Plan -> catMaybes [ s.planOpen >>= \ref -> made "plan-story" "" (ticketReply "story" ref (maybe "" _.title (find (\x -> x.ref == ref) (maybe [] _.stories s.plan.page))) "" "" "") ]
    Jira -> catMaybes [ s.jiraOpen >>= \k -> made "jira-issue" "" (ticketReply "ticket" k (maybe "" _.summary (find (\r -> r.key == k) (concatMap _.rows s.jira.lists))) "" "" "") ]
    _ -> []

diffRowWords :: State -> DiffTarget -> String
diffRowWords s t = if t.kind == "agent" then maybe "agent" kindOf (find (\a -> a.id == t.id) s.agents.agents) <> " " <> t.label else (changeWordsOf s).one <> " " <> t.ref

-- | Story #512: where a screenshot taken now is from; open: the opened rows on screen.
originOf :: State -> { w :: Int, h :: Int, open :: Array String } -> Capture.Origin
originOf s size =
  { sheet: sheetOf s
  , lanes: map words (viewOf s).panes
  , project: if Proj.narrowed s.project then Just (projectFace s) else Nothing
  , open: size.open
  , w: size.w
  , h: size.h
  , text: case s.shell.textSize of
      Just t | t /= TextSize.Default -> Just (TextSize.label t)
      _ -> Nothing
  }
  where
  words p = Capture.panelWords
    { pane: p
    , title: paneTitle s p
    , starred: s.starredOpen
    , pictures: s.pics.open
    , finished: s.agentsTab == "finished"
    , sub: TH.tabName s.todoTab
    , graph: maybe false (\l -> graphOn l s.layout) (paneLane p)
    , open: case p of
        Plan -> s.planOpen
        Jira -> s.jiraOpen
        _ -> Nothing
    }

-- | Story #512: one short line about the screenshot he just took; the whole of it is the button to Chat. It floats (the
-- | page never moves) where no button lies (Utils.Quiet).
shotSaidLine :: forall w r. { text :: String, go :: Boolean, undo :: Maybe { n :: Int, btn :: String } | r } -> HH.HTML w Action
shotSaidLine l =
  HH.div [ cls [ "shot-said" ], HP.id "shot-said", testId "board.shotSaid", HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "About your screenshot" ]
    [ if l.go then HH.button [ HP.type_ HP.ButtonButton, HE.onClick \_ -> ShotLineGo, HP.title "Go to Chat", testId "board.shotSaid.go" ] [ HH.span_ [ HH.text l.text ], HH.span [ cls [ "shot-said-go" ] ] [ HH.text "Open" ] ]
      else HH.span_ [ HH.text l.text ]
    , case l.undo of
        Just u -> HH.button [ cls [ "shot-said-undo" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> CaptureUndo u, HP.title "Take the screenshot off your message", testId "board.shotSaid.undo" ] [ HH.text "Undo" ]
        Nothing -> HH.text ""
    ]

-- | Nothing is drawn for VoiceOver's words alone, nor about a screenshot that is gone from the tray (sent, or taken off),
-- | nor once Chat is in front of him: what the line opens.
shotSaidShown :: forall r. State -> { quiet :: Boolean, go :: Boolean, undo :: Maybe { n :: Int, btn :: String } | r } -> Boolean
shotSaidShown s l = not l.quiet && not (l.go && chatSeenOf s) && maybe true (\u -> any (\x -> x.n == u.n) s.shots) l.undo

-- | Story #512: what is on screen, for the place a screenshot is from (the topmost sheet, else the lanes).
lookOf :: State -> Capture.Look
lookOf s = { sheet: Capture.sheetShort <$> sheetOf s, lanes: map (paneTitle s) (viewOf s).panes }

-- | The topmost thing over the lanes.
sheetOf :: State -> Maybe Capture.Sheet
sheetOf s
  | isJust s.picViewer = Just Capture.PictureSheet
  | captureOpen s = Just Capture.OwnSheet
  | Nothing <- s.problem, Just d <- s.diff = Just (Capture.ChangesOf (diffRowWords s d.target) (_.path <$> d.file))
  | Nothing <- s.problem, Just c <- s.watcherCard = Just (Capture.WatcherRun (watcherLabel s c.id))
  | Nothing <- s.problem, Just l <- s.graphWide = Just (Capture.GraphOf (laneTitle s l))
  | s.updateOpen = Just Capture.UpdateSheet
  | s.keysOpen = Just Capture.KeysSheet
  | s.search.open = Just Capture.SearchSheet
  | s.settingsOpen = Just (Capture.SettingsOn (SettingsTab.label (Settings.openTab (settingsView s))))
  | Just p <- s.problem = Just (Capture.Problem (maybe tokenTitle _.title (problemNotice s.native p)))
  | otherwise = Nothing

watcherLabel :: State -> String -> String
watcherLabel s id = maybe id _.label (find (\w -> w.id == id) s.watchers)

-- | Story #512: a pairing code or a typed token on screen now (never taken into the tray).
secretOf :: State -> Maybe String
secretOf s = Capture.secretShown
  { settings: s.settingsOpen
  , qr: isJust s.phoneQr
  , code: s.shell.pairing && s.shell.code /= ""
  , pairing: maybe "" _.pairing s.profileForm
  , token: fromMaybe "" (s.profileForm >>= _.token)
  , askToken: if s.problem == Nothing then "" else s.tokenDraft
  }

-- | Story #322: the comments typed on a row's Changes and not sent yet.
diffKey :: DiffTarget -> String
diffKey t = t.kind <> ":" <> t.id

-- | Story #322: the comment box open with text is saved before the sheet moves on (another line tapped, a file, Back,
-- | Send), so a stray tap never loses what he typed; an empty box, or one past the message's limit, just closes.
keepDiffBox :: State -> State
keepDiffBox st = case st.diff of
  Just d | Just e <- d.editing ->
    let
      cs = diffComments st d.target
      ok = trim e.text /= "" && canSave d.target e.anchor e.text cs
    in
      st { diff = Just d { editing = Nothing }, diffDrafts = if ok then M.insert (diffKey d.target) (saveComment e.anchor e.text cs) st.diffDrafts else st.diffDrafts }
  _ -> st

-- | A 404 is a bridge without the route (an older one); the bridge's own refusals come with their plain line.
diffError :: ApiError -> String
diffError = case _ of
  Missing -> "This bridge cannot show changes yet: update it to see them here."
  e -> errorText e

-- | Story #322: per row id of this kind ("agent" / "change"), how many of its comments wait to be sent (its chip says so).
draftCounts :: String -> State -> Array (Tuple String Int)
draftCounts kind s = A1007.mapMaybe (\(Tuple k cs) -> stripPrefix (Pattern (kind <> ":")) k <#> \id -> Tuple id (length cs)) (M.toUnfoldable s.diffDrafts :: Array (Tuple String (Array Comment)))

diffComments :: State -> DiffTarget -> Array Comment
diffComments s t = fromMaybe [] (M.lookup (diffKey t) s.diffDrafts)

-- | to-do #309: the bridge's notices and the board's own (Component.Notices), one list for the header.
noticesOf :: State -> Array Notice
noticesOf s = Notices.allNotices { served: maybe [] _.notices s.status, keyStale: s.keyStale, newBuild: s.newBuild, native: s.native, appBehind: s.appBehind && s.appBarHidden /= s.served, phoneError: s.phoneError, bridgeError: s.bridgeError }

-- | Compact (to-do #516, docs/compact.md): only when the bridge sends `compact` (the main Claude inside tmux; the Mac's
-- | board and the app's, #1492); greyed with the bridge's reason while Claude is busy, workers run or a question waits.
-- | The button sits directly left of the gear (#1479, #1550); its reason and its answer (20 s) go in the status words,
-- | so a long reason never pushes the gear along.
compactButton :: forall w. State -> HH.HTML w Action
compactButton s = case s.status >>= _.compact of
  Nothing -> HH.text ""
  Just c ->
    let
      tip = if c.ready then "Compact Claude now: types /compact into its tmux window" else "Can't compact yet: " <> SessionMenu.whyText "compact" c.why
    in
      HH.button [ cls [ "chip", "compact-btn", if c.ready then "ready" else "waiting" ], HP.id "session-btn" {- the menu's chip's id: only one of the two is drawn, and the focus comes back to it -} , HP.type_ HP.ButtonButton, HE.onClick \_ -> CompactSession, HP.title tip, HP.attr (HH.AttrName "aria-disabled") (if c.ready then "false" else "true"), HP.attr (HH.AttrName "aria-label") tip, testId "board.compact" ] [ HH.text "Compact" ]

-- | Compact's answer in the status line for 20 s after a press (no standing line, #1559); a refusal stays until it is closed.
compactWords :: forall w. State -> HH.HTML w Action
compactWords s = case s.sessionRefused, s.status >>= _.compact of
  Just t, _ -> HH.span [ cls [ "compact" ] ] [ SessionMenu.refused "board.sessionRefused" t ] -- shown even when the buttons went meanwhile (Claude quit)
  Nothing, Nothing -> HH.text ""
  Nothing, Just _ ->
    let
      afterW = case s.status >>= _.session >>= SessionMenu.afterWords of
        Just a | (a.until == 0.0 || s.now < a.until) && not (a.done && a.at <= s.sessionAfterSeen) -> Just a -- a result line he has seen (he opened the menu since) goes
        _ -> Nothing
      pending n = n.text == "Restarting Claude..." || n.text == "Clearing Claude's conversation..." -- the board's own words until the bridge's come (UI review round 2)
      note = case s.compactNote of
        Just n | s.now - n.at < 20000.0 && not (pending n && isJust afterW) -> [ HH.span [ cls [ "dim", "compact-note" ], testId "board.compactNote", HP.attr (HH.AttrName "role") "status" ] [ HH.text n.text ] ]
        _ -> []
      after = case afterW of
        Just a | null note -> [ if a.bad then SessionMenu.refused "board.sessionAfter" a.text else HH.span [ cls [ "compact-note" ], testId "board.sessionAfter", HP.attr (HH.AttrName "role") "status" ] [ HH.text a.text ] ]
        _ -> []
    in
      if null note && null after then HH.text "" else HH.span [ cls [ "compact" ] ] (note <> after)

notice :: forall w. Maybe CaptureView.Camera -> String -> String -> HH.HTML w Action
notice camera title body = HH.div [ cls [ "notice" ], testId "board.notice" ] [ noticeHead camera title, HH.p [ cls [ "dim" ] ] [ HH.text body ] ]

-- | A problem page's title, with the camera button at its right (story #512, phase 5).
noticeHead :: forall w. Maybe CaptureView.Camera -> String -> HH.HTML w Action
noticeHead camera title = HH.div [ cls [ "notice-head" ] ] ([ HH.h2_ [ HH.text title ] ] <> maybe [] (\c -> [ CaptureView.button "problem" c ]) camera)

-- | Story #357: what the header's Claude menu reads.
sessionIn :: State -> SessionMenu.SessionIn
sessionIn s = { compact: s.status >>= _.compact, session: s.status >>= _.session, open: s.sessionMenu, ask: s.sessionAsk, box: s.compactBox }

header :: forall w. State -> HH.HTML w Action
header s =
  HH.header [ cls [ "top" ] ]
    [ brand
    , HH.div [ cls [ "status" ], testId "board.status" ]
        [ if not (connWordsShown st (map _.id (noticesOf s))) then HH.text "" else HH.span [ cls [ "conn-words", clsIf (st.cls == "bad") "bad", clsIf (st.cls == "reconnecting") "reconnecting" ], testId "board.connWords", HP.title st.tip ] [ HH.text st.label ]
        , compactWords s
        , Notices.line { notices: noticesOf s, open: s.noticesOpen }
        , case questionsParts (length (openCards s)) (chatOn s) of -- to-do #2017: not while Chat (and its card) is on screen
            Just t -> HH.button [ cls [ "cards", "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ShowCards, testId "board.questions", HP.attr (HH.AttrName "aria-label") (t.short <> t.rest) ] [ HH.text t.short, HH.span [ cls [ "q-rest" ] ] [ HH.text t.rest ] ]
            Nothing -> HH.text ""
        , case s.status of
            Just st | st.macConfirm && not (s.native && all (_ /= CanAnswer) (holdsHere s)) && not (null (openHolds s)) -> HH.button [ cls [ "cards", "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ShowCards, testId "board.cards" ] [ HH.text (show (length (openHolds s)) <> (if length (openHolds s) == 1 then " card to allow or deny: in Chat" else " cards to allow or deny: in Chat")) ]
            Just _ | s.native && not (null (openHolds s)) -> HH.button [ cls [ "cards", "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AppCards, testId "board.cards" ] [ HH.text (holdsWords (holdsHere s)) ]
            Just st | not (null st.holds) -> HH.span [ cls [ "cards" ], testId "board.cards" ] [ HH.text (show (length st.holds) <> (if length st.holds == 1 then " card waiting in the app" else " cards waiting in the app")) ]
            _ -> HH.text ""
        ]
    , planChipView
    , connChip
    , Settings.usageGauge (settingsView s)
    , Settings.profileChip (settingsView s)
    , if isJust (s.status >>= _.session) then SessionMenu.chip (sessionIn s) else compactButton s -- directly left of the gear (#1479, #1550); story #357: Compact, Clear and Restart in one chip
    , Settings.gearButton (settingsView s)
    , Search.searchButton -- story #326: the app shows this board, so this is its search button too
    , HH.button [ cls [ "help-btn" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleKeys, HP.id "keys-btn", testId "board.keys", HP.title "Keys (?)", HP.attr (HH.AttrName "aria-label") "Keys and layout", HP.attr (HH.AttrName "aria-expanded") (if s.keysOpen then "true" else "false") ] [ HH.text "?" ]
    , if s.noticesOpen then HH.div [ cls [ "session-backdrop" ], HE.onClick \_ -> ToggleNotices, testId "board.noticesBackdrop" ] [] else HH.text "" -- to-do #2015: a tap outside the open notices closes them, as the other popovers
    , Notices.list { notices: noticesOf s, open: s.noticesOpen, now: s.now }
    , if s.sessionMenu then HH.div [ cls [ "session-backdrop" ], HE.onClick \_ -> SessionMenu false, testId "board.sessionBackdrop" ] [] else HH.text "" -- story #357: a press outside closes the menu and goes no further
    , SessionMenu.menu (sessionIn s)
    , if s.planPop then HH.div [ cls [ "session-backdrop" ], HE.onClick \_ -> PlanPopover false, testId "board.planBackdrop" ] [] else HH.text "" -- a press outside closes the popover and goes no further
    , PlanPopover.popover s.tz s.now s.planPop { editable: true, error: s.pacingError, draft: s.pacingDraft, finish: s.pacingFinish } (s.status >>= _.plan)
    , if s.connPop then HH.div [ cls [ "session-backdrop" ], HE.onClick \_ -> ConnPopover false, testId "board.connBackdrop" ] [] else HH.text ""
    , let r = connRoad in ConnPopover.popover { open: s.connPop, word: roadWord { offline: offline cin, road: r.road, host: r.host }, host: r.host, state: st.tip, profile: chipName s.shell, why: relayWhy, tried: relayTriedWords, fix: connFix }
    ]
  where
  cin = { failures: s.failures, lastOk: s.lastOk, now: s.now, aiState: _.aiState <$> s.status, problem: s.problem, keyStale: s.keyStale, native: s.native, down: s.down, kept: s.fromKept }
  st = connState cin
  -- msg #1848: how much of the Claude plan is used, always on the top bar, left of the connection chip; a tap opens
  -- Settings > Tokens (the Plan usage card). Hidden with no reading.
  planChipView = case s.status >>= _.plan >>= planChip s.tz s.now of
    Nothing -> HH.text ""
    Just c ->
      HH.button
        [ cls [ "chip", "plan-chip", clsIf (c.tone /= "") ("plan-chip-" <> c.tone) ]
        , HP.type_ HP.ButtonButton
        , HE.onClick \_ -> PlanPopover (not s.planPop)
        , HP.id "plan-chip-btn"
        , testId "board.planChip"
        , HP.title c.tip
        , HP.attr (HH.AttrName "aria-expanded") (if s.planPop then "true" else "false")
        , HP.attr (HH.AttrName "aria-controls") "plan-popover"
        , HP.attr (HH.AttrName "aria-label") (c.tip <> " (opens a breakdown)")
        ]
        -- #2057: the percent alone at every width; the popover has the period, the reset and the rest. Near or over
        -- the limit, the notices' sign comes with the colour (review: never colour alone): a triangle when over
        -- pace, a circle with "!" when far over
        ((if c.tone == "" then [] else [ Notices.sign (if c.tone == "bad" then "error" else "warning") ]) <> [ HH.text c.text ])
  -- msg #750: the dot with how this device reaches the bridge, beside the gear (one row on a phone); a tap opens
  -- Settings on its Connection tab
  connRoad = liveRoad (map (\r -> { road: r.road, host: r.host }) s.road) (map (\p -> { kind: p.kind, url: p.url }) (liveProfile s.shell)) s.pageHost
  -- to-do #2328: why the app is on the relay, and when it last tried the Mac's address (the app's own road only)
  appRoad = fromMaybe { road: "", host: "", why: "", net: "", tried: 0.0, fix: "" } s.road
  connFix = roadFix { offline: offline cin, fix: appRoad.fix } -- to-do #4034: the relay cannot be used
  relayWhy = if offline cin || connRoad.road /= "relay" then "" else relayLine { road: appRoad.road, why: appRoad.why, net: appRoad.net }
  relayTriedWords = if relayWhy == "" then "" else relayTried { road: appRoad.road, why: appRoad.why, tried: appRoad.tried, now: s.now }
  connChip =
    let
      r = connRoad
      word = roadWord { offline: offline cin, road: r.road, host: r.host }
      short = case split (Pattern " · ") word of
        [ _, end ] -> Just end
        _ -> Nothing
      tip = maybe (if relayWhy == "" then word else relayWhy) _.title connFix <> " · " <> st.tip
    in
      HH.button
        [ cls [ "chip", "conn", clsIf (st.cls == "bad") "bad", clsIf (st.cls == "reconnecting") "reconnecting" ]
        , HP.type_ HP.ButtonButton
        -- #2010: a tap says what the word means (a popover), with Connection settings one more tap away
        , HE.onClick \_ -> ConnPopover (not s.connPop)
        , HP.id "conn-chip-btn"
        , testId "board.conn"
        , HP.title tip
        , HP.attr (HH.AttrName "aria-label") ("Connection: " <> word <> maybe "" (\f -> ". " <> f.title) connFix <> ". What it means")
        , HP.attr (HH.AttrName "aria-expanded") (if s.connPop then "true" else "false")
        , HP.attr (HH.AttrName "aria-controls") "conn-popover"
        ]
        -- #2010 review: the chip's dot is the road's (green while the bridge answers); Claude's own state has the banner,
        -- and an amber dot beside "Relay" read as a relay problem
        ( [ HH.span [ cls [ "dot", if st.cls == "ai-deaf" || st.cls == "ai-busy" then "ok" else st.cls ] ] [], HH.span [ cls [ "conn-word", clsIf (isJust short) "has-short" ], testId "board.connWord" ] [ HH.text word ] ]
            -- #2057: a phone's top bar says only the last part ("Direct · VPN" is "VPN"), so the row fits at 390 px; the
            -- popover and the aria-label keep the whole word
            <> maybe [] (\w -> [ HH.span [ cls [ "conn-word-short" ], HP.attr (HH.AttrName "aria-hidden") "true", testId "board.connWord.short" ] [ HH.text w ] ]) short
            <> (if isJust connFix && not (offline cin) then [ Notices.sign "warning" ] else []) -- to-do #4034: never colour alone; the popover says it
        )

-- | The header's gear and the Settings sheet (Component.Settings): what they draw from the state.
settingsView :: State -> Settings.SettingsView
settingsView s = { phone: s.status >>= _.phone, phoneQr: s.phoneQr, phoneError: s.phoneError, open: s.settingsOpen, bridge: s.bridge, bridgeError: s.bridgeError, bridgeUrl: s.bridgeUrl, restarting: isJust s.bridgeRestarting, native: s.native, now: s.now, shell: s.shell, profileForm: s.profileForm, removing: s.removing, watchers: s.watcherPage, watchersError: s.watcherError, codeHost: s.watcherPage >>= _.codeHost, codeHostError: s.codeHostError, codeHostNote: s.codeHostNote, codeHostAsk: s.codeHostAsk, gitlabHost: s.gitlabHost, watcher: s.watcherOpen, storyRepoDraft: { text: s.storyRepoDraft, error: s.storyRepoError }, ownUi: { form: s.ownForm, deleting: s.ownDeleting }, addons: s.addonsPage, addonsError: s.addonsError, tokens: map (\t -> t { plan = map (_ { pacing = s.status >>= _.plan >>= _.pacing }) t.plan }) s.tokensPage, tokensError: s.tokensError, paceDraft: s.paceDraft, addonLog: s.addonLog, addonRemoving: s.addonRemoving, tab: s.settingsTab, liveRoad: maybe "" _.road s.road, origins: Origins.settingsOf (originsNow s) s.nameEdit s.originsError s.rows, hiddenTabs: map (\l -> { lane: l, name: laneTitle s l }) (tabsOff s), tabsError: s.tabsError, shownTabs: map (\l -> { lane: l, name: laneTitle s l }) (lanesHere s), history: s.historyLine, transcript: s.transcript, messageBox: { on: s.richBox, works: s.richWorks }, installs: map { list: _, error: s.installsError, tz: s.tz } s.installs }

-- | The lane bar: one chip per lane, always all four in the same place (on = on screen). A chip SHOWS its lane
-- | (un-hidden, and it takes the last place when not all fit). When every shown lane fits, a chip whose lane is on
-- | screen hides it, as its × does (never the last one); in a narrow window, where chips switch lanes, a chip only
-- | shows. (#2026: no Graph chip: To do and MRs each switch to a graph in their own title row.)
laneBar :: forall w. State -> HH.HTML w Action
laneBar s =
  HH.nav [ cls [ "tabs" ], testId "board.tabs" ]
    -- to-do #2277: the chips in a strip of their own (board.css: display: contents, except on a phone, where it
    -- scrolls sideways by itself and Project stays beside it, never over a chip)
    ( [ HH.span [ cls [ "tab-strip" ] ] (map (chip <<< lanePane) (lanesHere s)) ]
        <> [ projectPicker s ]
        <> (if elem Chat v.panes then [ chatModeInBar s ] else [])
        <>
          [ if s.filterOpen || s.filter /= "" then
              HH.input [ HP.id "filter", cls [ "filter" ], HP.value s.filter, HP.placeholder "Filter this panel", HE.onValueInput FilterInput, HE.onKeyDown FilterKey, testId "board.filter" ]
            else HH.text ""
          ]
        <> maybe [] (\c -> [ CaptureView.barButton c ]) (cameraOf s) -- story #512: the row's right end
    )
  where
  v = viewOf s
  shown = length (Lanes.shownLanes s.layout (lanesHere s))
  chip p =
    let
      on = elem p v.panes
      n = unseen s.seenNoteT (mainRowsOf s)
      tap = case paneLane p of
        Just l | on && shown > 1 && shown <= s.cap -> HideLane l
        _ -> SelectPane p
    in
      HH.button [ cls [ "tab", clsIf on "on", clsIf (p == s.tab) "sel", "tab-" <> paneSlug p ], HP.id ("lanetab-" <> paneSlug p), HP.type_ HP.ButtonButton, HE.onClick \_ -> tap, testId ("board.tab." <> paneSlug p), HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false") ]
        ([ HH.text (paneTitle s p) ] <> (if p == Chat && not on && n > 0 then [ HH.span [ cls [ "badge" ], testId "board.tab.chat.count" ] [ HH.text (show n) ] ] else []) <> reviewsBadge p <> installsBadge p)
  -- to-do #3300: how many new versions wait for his Install (Show me a button), in the guide's gold
  installsBadge p = case p, maybe 0 (InstallsView.tabCount s.now) s.installs of
    Agents, k | k > 0 -> let words = show k <> (if k == 1 then " new version" else " new versions") <> " ready to install" in [ HH.span [ cls [ "badge" ], testId "board.tab.work.installs", HP.attr (HH.AttrName "role") "img", HP.title words, HP.attr (HH.AttrName "aria-label") words ] [ HH.text (show k) ] ]
    _, _ -> []
  -- story #178: the PRs/MRs chip's red count of open Reviews to-dos (new comments on his changes), on screen or not; the
  -- bridge counts them (todos counts.reviews). Red, not the guide's gold badge: the story asks for red; a number and words.
  reviewsBadge p = case p, TH.reviewsBadge (projCounts s) of
    Changes, Just b -> [ HH.span [ cls [ "badge", "badge-reviews" ], testId "board.tab.changes.reviews", HP.title b.words, HP.attr (HH.AttrName "aria-label") b.words ] [ HH.text (show b.n) ] ]
    _, _ -> []

-- | Story #248: one menu narrows To do, Work, PRs/MRs and Plan to one project (a repo), or to the rows no repo is found
-- | for; All (the default) shows everything. Kept as the device's board.project.
projectPicker :: forall w. State -> HH.HTML w Action
projectPicker s =
  let
    at = find (projectPicked s) (projectEntries s)
  in
    HH.label [ cls [ "proj-pick", clsIf (Proj.narrowed s.project) "on" ], HP.title "Show one project's to-dos, work, changes and stories" ]
      [ HH.span [ cls [ "proj-word" ] ] [ HH.text "Project" ]
      , Menu.pick (Menu.saying "Project" (maybe "" _.value at) "board.project") { look = [ "proj-select" ] } SetProject
          (map (\e -> Menu.whole e.full (Menu.row e.value e.label)) (projectEntries s))
      ]

projectPicked :: State -> Proj.Entry -> Boolean
projectPicked s e = toLower e.value == maybe "" (toLower <<< Proj.nameOf (projCtx s)) (Proj.projectPref s.project) -- a repo saved before it had a product: that product

projectFace :: State -> String
projectFace s = maybe "All projects" _.label (find (projectPicked s) (projectEntries s))

-- | To-do #2251: Chat's All | Starred on the lane bar, beside Project. Only a phone under a finger shows it (board.css:
-- | the lane's own head row, which holds only All | Starred there, then steps aside), so the two share one row and the
-- | messages get the other; an iPad and a desktop keep All | Starred in the lane's head.
chatModeInBar :: forall w. State -> HH.HTML w Action
chatModeInBar s =
  HH.span [ cls [ "bar-chat-mode" ] ] ([ HH.span [ cls [ "mode-switch" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "The chat, your starred messages or its pictures", testId "board.tabs.chat.mode" ] (chatModes s "board.tabs.chat.") ] <> fromButton s "board.tabs.chat.from")

-- | Story #625: the filter's button, once the messages come from more than one place.
fromButton :: forall w. State -> String -> Array (HH.HTML w Action)
fromButton s tid = if chatAside s || not (Origins.worthIt (originsNow s) s.fromFilter s.rows) then [] else [ Origins.button tid s.fromOpen s.fromFilter ]

-- | Chat's switch: the conversation, the messages he starred (story #212), every picture (story #592).
chatModes :: forall w. State -> String -> Array (HH.HTML w Action)
chatModes s id =
  [ seg (not (chatAside s)) "All" (ChatStarred false) "all" "The whole conversation"
  , seg s.starredOpen "Starred" (ChatStarred true) "starred" "The messages you starred, newest first"
  , seg s.pics.open "Pictures" PicsOpen "pictures" "Every picture you and Claude sent, newest first"
  ]
  where
  seg on label act tid tip = HH.button [ cls [ "lane-btn", "mode", clsIf on "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId (id <> tid), HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false"), HP.title tip ] [ HH.text label ]

skippedLine :: forall w i. State -> HH.HTML w i
skippedLine s = if s.skipped > 0 then HH.div [ cls [ "skipped" ], testId "board.skipped" ] [ HH.text (show s.skipped <> " rows not understood (a newer bridge?)") ] else HH.text ""

-- | The four lanes, always in this DOM order (so the chat log, its scroll place and the message box's focus
-- | survive a move or a resize); `on` puts one on screen, `o1`..`o4` its place (CSS order), `last` takes the rest.
-- | A grip follows each lane but the last on screen. Widths are set as --w-<lane> by applyWidths (CSSOM, never a
-- | style attribute: the CSP refuses those).
panesView :: forall m. State -> H.ComponentHTML Action () m
panesView s =
  -- keyed: Jira arriving (or the dock's pool appearing) never hands one element's place, CSSOM vars or ref to another
  HH.keyed (HH.ElemName "main") [ cls [ "panes", "cap" <> show s.cap, clsIf s.dockMode "dock" ], HP.ref (H.RefLabel "panes") ]
    ( concatMap (\l -> [ Tuple ("pane-" <> laneSlug l) (pane (lanePane l)), Tuple ("grip-" <> laneSlug l) (gripFor l) ]) (lanesHere s)
        <> (if s.dockMode then map (\i -> Tuple ("div-" <> show i) (divider i)) (0 .. 3) <> [ Tuple "hint" hint ] else [])
    )
  where
  v = viewOf s
  place p = findIndex (_ == p) v.panes
  placeCls p = case place p of
    Just i -> "o" <> show (i + 1)
    Nothing -> ""
  shown = length (Lanes.shownLanes s.layout (lanesHere s))
  pane p =
    HH.section
      [ cls [ "pane", "p-" <> paneSlug p, clsIf (isJust (place p)) "on", placeCls p, clsIf (place p == Just (length v.panes - 1)) "last", clsIf (p == s.tab) "sel", clsIf (dragged p) "moving" ]
      , HP.ref (H.RefLabel ("pane-" <> paneSlug p))
      , HP.attr (HH.AttrName "aria-label") (paneTitle s p)
      , testId ("board.lane." <> paneSlug p)
      ]
      [ laneHead p, laneBody { pane: p, on: isJust (place p), st: laneState (isJust (place p)) p s } ]
  laneHead p = case paneLane p of
    Nothing -> HH.div [ cls [ "lane-head" ] ] [ HH.h2 [ cls [ "pane-title" ] ] [ HH.text (paneTitle s p) ] ]
    Just l ->
      HH.div [ cls [ "lane-head", clsIf (elem l graphLanes || l == LChat || l == LAgents) "has-mode" ] ]
        ( [ HH.div
              ( [ cls [ "lane-line" ] ]
                  <>
                    if s.dockMode then
                      [ HE.handler (EventType "pointerdown") (DockDown l)
                      , HE.handler (EventType "pointermove") DockMove
                      , HE.handler (EventType "pointerup") (const DockUp)
                      , HE.handler (EventType "pointercancel") (const DockCancel)
                      , HE.handler (EventType "lostpointercapture") (const DockCancel)
                      , HP.title ("Drag " <> laneTitle s l <> " onto another panel's edge to move it (or ⋯ → Move to)")
                      ]
                    else []
              )
              [ HH.h2 [ cls [ "pane-title" ] ] [ HH.text (paneTitle s p) ]
              -- #985: List | Graph, ⋯ and × as one group: with no room beside the title they go under it together
              , HH.div [ cls [ "lane-ctrls" ] ]
                  ( modeSwitch l
                      <> (if l == LAgents then AgentsPanel.headControls (workPhone s) s.watchers (agentsProps s) else [])
                      <> [ HH.button [ cls [ "lane-btn", clsIf (s.laneMenu == Just l) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> LaneMenu l, HP.id (domIdLaneMenu l), testId ("board.lane." <> laneSlug l <> ".menu"), HP.title ("Move " <> laneTitle s l <> ", give it its default width, or hide its tab"), HP.attr (HH.AttrName "aria-expanded") (if s.laneMenu == Just l then "true" else "false") ] [ HH.text "⋯" ] ]
                      <> (if shown > 1 && s.cap > 1 then [ HH.button [ cls [ "lane-btn", "lane-x" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> HideLane l, testId ("board.lane." <> laneSlug l <> ".hide"), HP.title ("Hide " <> laneTitle s l <> " (its chip brings it back)") ] [ HH.text "×" ] ] else [])
                  )
              ]
          ]
            <> (if l == LAgents then AgentsPanel.filterMenu (workPhone s) s.watchers (agentsProps s) else [])
            <>
              if s.laneMenu == Just l && s.dockMode then [ moveMenu l ]
              else if s.laneMenu == Just l then
                [ HH.div [ cls [ "lane-menu" ], testId ("board.lane." <> laneSlug l <> ".row") ]
                    ( [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> MoveLane l MoveLeft, testId ("board.lane." <> laneSlug l <> ".left") ] [ HH.text "← Move left" ]
                      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> MoveLane l MoveRight, testId ("board.lane." <> laneSlug l <> ".right") ] [ HH.text "Move right →" ]
                      , HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ResetWidth l, testId ("board.lane." <> laneSlug l <> ".reset") ] [ HH.text "Default width" ]
                      ]
                        <> systemChip l
                        <> [ hideTabChip l ]
                    )
                ]
              else []
        )
  dragged p = case s.dockDrag of
    Just d -> d.moved && lanePane d.lane == p
    Nothing -> false
  -- the dock's dividers: a fixed pool of four after the panes (never shifting a pane's place among the children);
  -- the ones in use are .on, placed by applyWidths
  divs = maybe [] dividers (drawn s).tree
  divider i =
    let
      dv = index divs i
      ax = maybe' Dock.Row (_.axis <$> dv)
      names = maybe' "" ((\d -> kidNames d) <$> dv)
    in
      HH.div
        ( [ cls [ "dock-div", if ax == Dock.Row then "split-x" else "split-y", clsIf (isJust dv) "on", clsIf ((_.index <$> s.divDrag) == Just i) "drag" ]
          , HP.ref (H.RefLabel ("ddiv-" <> show i))
          , testId ("board.divider." <> show i)
          , HP.attr (HH.AttrName "role") "separator"
          , HP.attr (HH.AttrName "aria-orientation") (if ax == Dock.Row then "vertical" else "horizontal")
          , HP.attr (HH.AttrName "aria-label") ("Resize " <> names <> ": drag, or arrow keys; double-click for even sizes")
          , HE.handler (EventType "pointerdown") (DivDown i)
          , HE.handler (EventType "pointermove") DivMove
          , HE.handler (EventType "pointerup") (const DivUp)
          , HE.handler (EventType "pointercancel") (const DivUp)
          , HE.handler (EventType "lostpointercapture") (const DivUp)
          , HE.handler (EventType "dblclick") (const (DivEven i))
          , HE.onKeyDown (DivKey i)
          ] <> (if isJust dv then [ HP.tabIndex 0 ] else [])
        )
        []
  kidNames d = case (drawn s).tree >>= \t -> Dock.kidLanes d t of
    Just (Tuple a b) -> joinWith " / " (map (laneTitle s) a) <> " and " <> joinWith " / " (map (laneTitle s) b)
    Nothing -> "panels"
  hint = HH.div [ cls [ "drop-hint", clsIf (maybe false (\d -> d.moved && isJust d.over) s.dockDrag) "on" ], HP.ref (H.RefLabel "drophint"), testId "board.dropHint" ] []
  -- the ⋯ menu in dock mode: Move to (a panel, or the board's edge) then Left / Right / Above / Below; Even sizes
  moveMenu l =
    let
      others = filter (_ /= l) (Dock.order (drawn s))
      tgt = moveTargetFor s l
      tchip t label = HH.button [ cls [ "chip", clsIf (tgt == t) "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> MoveTarget t, testId ("board.lane." <> laneSlug l <> ".target." <> targetSlug t), HP.attr (HH.AttrName "aria-pressed") (if tgt == t then "true" else "false") ] [ HH.text label ]
      tname = case tgt of
        OnPane x -> laneName x
        OnBoard -> "the board"
      ebtn e = HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> MoveTo l e, testId ("board.lane." <> laneSlug l <> ".to." <> edgeSlug e), HP.attr (HH.AttrName "aria-label") ("Move " <> laneTitle s l <> " " <> edgeWords e <> " " <> tname) ] [ HH.text (edgeName e) ]
    in
      HH.div [ cls [ "lane-menu", "move-menu" ], testId ("board.lane." <> laneSlug l <> ".row") ]
        ( (if null others then [] else [ HH.span [ cls [ "dim" ] ] [ HH.text "Move to:" ] ] <> map (\x -> tchip (OnPane x) (laneTitle s x)) others <> [ tchip OnBoard "Board edge" ])
            <> (if null others then [] else [ HH.span [ cls [ "move-edges" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") ("Where beside " <> tname) ] (map ebtn [ EdgeLeft, EdgeRight, EdgeTop, EdgeBottom ]) ])
            <> [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> EvenSizes l, testId ("board.lane." <> laneSlug l <> ".even") ] [ HH.text "Even sizes" ] ]
            <> (if s.auto && M.member (bucket s.width) s.autos then [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> AutoArrange, testId "board.autoArrange", HP.title "Back to the automatic arrangement for this window width (your wide layout is kept either way)" ] [ HH.text "Auto arrange" ] ] else [])
            <> systemChip l
            <> [ hideTabChip l ]
        )
  -- to-do #1007: off the lane bar on every device of this bridge (Settings > General > Hidden tabs brings it back);
  -- the last tab on the bar cannot go: shown disabled, saying why (style guide: shown, never hidden)
  hideTabChip l =
    let
      ok = canHideTab (lanesHere s) l
    in
      HH.span [ cls [ "lane-hidetab" ] ]
        ( [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> HideTab l, HP.disabled (not ok), testId ("board.lane." <> laneSlug l <> ".hideTab"), HP.title (if ok then "Take " <> laneTitle s l <> " off the tab bar on every device (Settings > General > Hidden tabs brings it back)" else "The last tab stays") ] [ HH.text "Hide this tab" ] ]
            <> (if ok then [] else [ HH.span [ cls [ "dim" ], testId ("board.lane." <> laneSlug l <> ".lastTab") ] [ HH.text "The last tab stays." ] ])
        )
  -- the Work lane's ⋯: system jobs (the Roundhouse's own plumbing) hidden unless this is on (per device)
  systemChip l =
    if l /= LAgents then []
    else [ HH.button [ cls [ "chip", clsIf s.showSystem "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ShowSystem (not s.showSystem), testId "board.lane.agents.system", HP.attr (HH.AttrName "aria-pressed") (if s.showSystem then "true" else "false"), HP.title "Jobs the Roundhouse runs for itself (the changes poll, the watcher, the bridge CLI)" ] [ HH.text "Show system jobs" ] ]
  edgeWords = case _ of
    EdgeLeft -> "left of"
    EdgeRight -> "right of"
    EdgeTop -> "above"
    EdgeBottom -> "below"
  targetSlug = case _ of
    OnPane x -> laneSlug x
    OnBoard -> "board"
  -- #2026: List | Graph on the lanes that have a graph (To do, MRs), beside ⋯ and ×
  modeSwitch l =
    if l == LChat then
      [ HH.span [ cls [ "mode-switch" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") "The chat, your starred messages or its pictures" ] (chatModes s "board.lane.chat.") ] <> fromButton s "board.lane.chat.from"
    else if not (elem l graphLanes) || (l == LJira && not s.jira.configured) then [] -- story #363: no graph of the made-up sample
    else
      let
        g = graphOn l s.layout
        seg on label act = HH.button [ cls [ "lane-btn", "mode", clsIf on "on" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> act, testId ("board.lane." <> laneSlug l <> "." <> toLower' label), HP.attr (HH.AttrName "aria-pressed") (if on then "true" else "false"), HP.title (label <> ": draw " <> laneTitle s l <> " as a " <> toLower' label <> " (g)") ] [ HH.text label ]
      in
        [ HH.span [ cls [ "mode-switch" ], HP.attr (HH.AttrName "role") "group", HP.attr (HH.AttrName "aria-label") (laneTitle s l <> " as a list or a graph") ]
            [ seg (not g) "List" (LaneGraph l false), seg g "Graph" (LaneGraph l true) ]
        ]
  toLower' t = if t == "List" then "list" else "graph"
  gripFor l =
    let
      on = elem l v.grips
      w = maybe' 0.0 (place (lanePane l) >>= index v.widths)
    in
      HH.div
        ( [ cls [ "grip", clsIf on "on", placeCls (lanePane l), clsIf ((_.lane <$> s.drag) == Just l) "drag" ]
          , testId ("board.grip." <> laneSlug l)
          , HP.attr (HH.AttrName "role") "separator"
          , HP.attr (HH.AttrName "aria-orientation") "vertical"
          , HP.attr (HH.AttrName "aria-label") ("Width of " <> laneTitle s l <> ": drag, or ← →; double-click for the default")
          , HP.attr (HH.AttrName "aria-valuenow") (show (Int.round w))
          , HE.handler (EventType "pointerdown") (GripDown l)
          , HE.handler (EventType "pointermove") GripMove
          , HE.handler (EventType "pointerup") (const GripUp)
          , HE.handler (EventType "pointercancel") (const GripUp)
          , HE.handler (EventType "lostpointercapture") (const GripUp)
          , HE.handler (EventType "dblclick") (const (ResetWidth l))
          , HE.onKeyDown (GripKey l)
          ] <> (if on then [ HP.tabIndex 0 ] else [])
        )
        []

-- | To-do #3125: a lane is drawn again only when something it may read changed. The message box is Chat's alone, so a letter
-- | typed there redraws no other lane; a lane that is not on screen keeps up with its rows, and with the clock once a minute.
laneState :: Boolean -> Pane -> State -> State
laneState on p s = asked { now = if on then s.now else 60000.0 * Number.floor (s.now / 60000.0), lastOk = if on && p == Chat then s.lastOk else 0.0 } -- lastOk: only Chat's waiting messages say it
  where
  asked = if p == Chat then s else s { draft = "", sendHintAt = 0.0, voiceNote = Nothing, sendError = Nothing, boxOffer = false, dictated = Nothing, atBottom = true }

type LaneIn = { pane :: Pane, on :: Boolean, st :: State }

laneBody :: forall m. LaneIn -> H.ComponentHTML Action () m
laneBody = HH.memoized sameLane (\l -> counted ("lane." <> paneSlug l.pane) (drawLane l.st) l.pane)

-- | Is lane `a`, as it was last drawn, still right for `b`? To-do #3954: two workers' news every few seconds drew all six
-- | lanes, five of them where nobody looks. A lane that is not on screen takes what only the bridge's lists brought once a
-- | minute (its clock), and all of it the moment it is shown. Anything else (his own doing, a first list) at once. Chat
-- | always: its place and its unread messages are kept while it is away.
sameLane :: LaneIn -> LaneIn -> Boolean
sameLane a b = a.pane == b.pane && (sameFields a.st b.st || (not a.on && not b.on && b.pane /= Chat && firsts a.st == firsts b.st && sameFields (listsOf b.st a.st) b.st))
  where
  firsts s = [ null s.agents.agents, null s.todos, null s.changes, s.plan.loaded, s.jira.loaded, isJust s.status, isJust s.processes, null s.watchers ]
  listsOf from = _ { agents = from.agents, finished = from.finished, finishedCounts = from.finishedCounts, todos = from.todos, todoCounts = from.todoCounts, todoProducts = from.todoProducts, changes = from.changes, checkedAt = from.checkedAt, proj = from.proj, plan = from.plan, jira = from.jira, status = from.status, processes = from.processes, watchers = from.watchers, installs = from.installs, rows = from.rows, images = from.images }

drawLane :: forall m. State -> Pane -> H.ComponentHTML Action () m
drawLane s = body
  where
  inBox = s.dictIn == InBox -- to-do #3292: the app may be listening for the screenshot window instead
  body = case _ of
    Agents -> AgentsPanel.renderPhone (workPhone s) s.watcherGroupFolds s.watchers (agentsProps s) -- to-do #2269: the phone's layout under 600 px, as the CSS's
    Todos | graphOn LTodos s.layout -> HH.div [ cls [ "panel-body" ] ] [ TodosPanel.strip (todosProps s), GraphPanel.render (graphProps s LTodos (laneRoom s LTodos)) ]
    Todos -> TodosPanel.renderWithFilters s.todoFiltersOpen (todosProps s)
    Changes | graphOn LMrs s.layout -> HH.div [ cls [ "panel-body" ] ] [ ChangesAutofix.filtersLine (changesProps s).autofix (changesProps s).changes, ChangesPanel.endedLine (changesProps s), GraphPanel.render (graphProps s LMrs (laneRoom s LMrs)) ]
    Changes -> ChangesPanel.render (changesProps s)
    Jira -> JiraPanel.render { jira: s.jira, pick: s.jiraPick, filter: if s.tab == Jira then s.filter else "", now: s.now, open: s.jiraOpen, doneOpen: s.jiraDoneOpen, graph: if graphOn LJira s.layout && s.jira.configured then Just (graphProps s LJira (laneRoom s LJira)) else Nothing }
    Plan -> PlanPanel.render { ask: { at: s.planAsk, text: s.planAskText, busy: s.planAskBusy, note: s.planAskNote }, order: { canDrag: true, drag: s.planDrag <#> \d -> { list: d.list, ref: d.ref }, busy: s.planOrderBusy, note: s.planOrderNote, stay: _.key <$> s.planStay }, scope: Proj.scopeWords (projCtx s) s.project, plan: projPlan (planHeld s), open: s.planOpen, back: last s.planTrail, filter: projPlanFilter s, doneOpen: s.planDoneOpen, watcher: find (\w -> w.id == "stories") s.watchers, now: (planHeld s).now, changes: map (\c -> { id: c.id, ref: c.ref, title: c.title, url: c.url }) s.changes, graph: if graphOn LPlan s.layout then Just (graphProps s LPlan (laneRoom s LPlan)) else Nothing }
    Chat -> ChatPanel.render { from: fromProps s, mayType: maybe true (\r -> any (\x -> rowKey x == rowKey r) (shownRows s)) (last (mainRowsOf s)), refs: refsOf s, rows: shownRows s, more: s.threadMore, now: s.now, tz: s.tz, draft: s.draft, rich: s.richBox && s.richWorks, boxOffer: s.boxOffer, shots: s.shots, shotNote: _.text <$> s.shotNote, dropping: s.dropping, sending: inBox && isJust s.sendWaiting, sendError: s.sendError, pending: pendingOf s, voiceNote: voiceNoteOf s, voiceTo: if (s.listening || isJust s.micPending) && isJust (replyingChip s) then s.replying else Nothing, sendNote: sendNoteOf { waitUpload: s.sendWhenUp && isNothing s.sendError, hintAt: s.sendHintAt, now: s.now }, waitingUp: s.sendWhenUp && isNothing s.sendError, noteQs: map (noteQuestions { now: s.now, tz: s.tz, picking: s.qPicking, queued: queuedAnswers s.outbox, sent: s.qSent, errors: maybe [] pure s.qPickError } <<< Just) (questionsByNote s.todos), newPill: newPillOf s, replyLine: StayReply.lineOf (pendingInOf s) s.atBottom s.outbox s.stays, unreadLines: s.unreadLines, backPill: s.searchBack && not s.atBottom, loaded: s.threadLoaded, cards: openCards s, cardsOpen: s.cardsOpen, traces: localTraces s.rows s.cardTraces, holds: openHolds s, decide: maybe' false (_.macConfirm <$> s.status), app: s.native, cardsAt: s.cardsAt, speak: s.native && s.speak, attachMenu: s.native && s.attachMenu, listening: inBox && s.listening, starting: inBox && gettingReady s && not (HF.active s.handsFree), refining: inBox && s.refining, dictNote: if inBox then s.dictNote else "", picks: s.picks, answering: s.answering, cardError: s.cardError, images: s.images, about: replyingChip s, aboutAnswers: replyAnswers s, reactOpen: s.reactOpen, reacting: s.reacting, follow: s.atBottom && s.threadLoaded && isNothing s.restoreFromBottom && isNothing s.reactOpen, starredOpen: s.starredOpen, pics: s.pics, sizes: s.shotSizes, stars: s.stars, starsLoaded: s.starsLoaded, starring: s.starring, handsFree: hfRow s }

  -- #1999: the queued messages, each with what it waits for in words (the road: offline or reconnecting, from the polls)
  pendingOf st =
    let
      pin = pendingInOf st
    in
      -- to-do #2271: a sent one whose row has come is drawn once, as the row (it leaves the queue just after)
      map (\o -> { key: o.key, words: o.words, pics: o.pics, shots: map (sizedImage st.shotSizes <<< shotImage) (fromMaybe [] (M.lookup o.key st.sentPics)), shotFrom: shotPlace o.text, chip: o.chip, line: pendingLine pin o }) (filter (\o -> not (o.inFlight && landed o st.rows)) st.outbox)

maybe' :: forall a. a -> Maybe a -> a
maybe' d = case _ of
  Just x -> x
  Nothing -> d

-- | The road now, for the words of a queued message (Outbox.pendingLine).
pendingInOf :: State -> PendingIn
pendingInOf st = { offline: offline c, reconnecting: reconnecting { failures: st.failures, lastOk: st.lastOk, now: st.now, keyStale: st.keyStale, native: st.native }, now: st.now }
  where
  c = { failures: st.failures, lastOk: st.lastOk, now: st.now, aiState: _.aiState <$> st.status, problem: st.problem, keyStale: st.keyStale, native: st.native, down: st.down, kept: st.fromKept }

-- | What is on screen (BoardHelpers.boardView over the lanes).
viewOf :: State -> View
viewOf s =
  if s.dockMode then
    let
      rs = maybe [] rects (drawn s).tree
    in
      { panes: map (lanePane <<< _.lane) rs, widths: map (\r -> r.rect.w * s.width) rs, grips: [], lanes: map _.lane rs }
  else boardView (viewIn s)

-- | The dock on screen: his saved tree, or (too narrow for it) the automatic arrangement (DockAuto).
drawn :: State -> Dock
drawn s = drawnDock s.dockMode s.width (wantOpen s) s.autos s.dock

-- | A dock change is kept only when its shape still fits the window (a side-by-side drop with no room is refused,
-- | and shows no drop hint): what is saved is always something he can see.
allowed :: State -> Dock -> Boolean
allowed s d = not s.dockMode || maybe true (fits s.width) d.tree

-- | The lanes the dock should hold: every shown lane this bridge has (never empty: Lanes.onScreen).
wantOpen :: State -> Array Lane
wantOpen s = Lanes.onScreen s.layout 5 (lanesHere s)

-- | The ⋯ menu's Move-to target for a panel: the one picked while still open and not itself, else the first other.
moveTargetFor :: State -> Lane -> Target
moveTargetFor s l =
  let
    others = filter (_ /= l) (Dock.order (drawn s))
  in
    case s.moveTarget of
      Just OnBoard -> OnBoard
      Just (OnPane x) | elem x others -> OnPane x
      _ -> maybe OnBoard OnPane (head others)

-- | Dock mode from 700 px of window; going down it holds until under 680. Under it: one lane (cap 1), as before.
dockModeFor :: Maybe Boolean -> Number -> Boolean
dockModeFor prev w = if prev == Just true then w >= 680.0 else w >= 700.0

viewIn :: State -> ViewIn
viewIn s = { layout: s.layout { order = filter (\x -> elem x here) s.layout.order, hidden = Lanes.canonLanes (s.layout.hidden <> tabsOff s) }, cap: s.cap, width: s.width }
  where
  -- to-do #974: no Plan where the host cannot fill it; to-do #1007: no tab he hid (counted hidden too, so a tab or a
  -- route on it goes to the first lane on screen)
  here = lanesHere s

-- | A grip's drag in what is drawn: only the widths change (the layout drawn may leave out a saved Jira lane).
dragWidths :: State -> Lane -> Number -> Layout -> Layout
dragWidths s l to layout = layout { widths = (gripDrag (viewIn s) l to).widths }

-- | #2026: a lane's graph: the to-do graph (GET /v1/todos/graph) or the MR graph (built from the changes and to-dos).
graphProps :: State -> Lane -> Number -> GraphPanel.Props
graphProps s l room =
  if l == LPlan then
    -- story #177 AC3: the stories the list shows, an arrow from blocker to blocked; a box opens the story
    let
      sg = storyGraph (projPlanFilter s) (maybe [] _.stories (projPlan s).page)
    in
      { readyList: Nothing, epics: [], chips: [], epicPick: Nothing, graph: if s.plan.loaded then Just sg.graph else Nothing, missing: false, room, flash: s.flash, ids: "ai.plan.graph", badge: \id -> M.lookup id sg.badges, ordered: true, lone: "No blockers", none: maybe "No open stories to draw." (\w -> "No open stories " <> w <> " to draw.") (Proj.scopeWords (projCtx s) s.project), wide: wideOf, dim: sg.dim, group: false, mr: false, dashed: [], bar: const Nothing, note: Nothing, jira: [], zoom: Nothing, key: Nothing, ranks: Nothing, showDone: Nothing, lead: Nothing }
  else if l == LJira then
    -- story #363: the tickets the Jira tab shows (its list chip and filter box), an arrow from blocker to blocked and a
    -- dashed one to a parent or epic; a box opens the ticket in Jira
    let
      shown = issues (map (\x -> x { rows = filterRows (if s.tab == Jira then s.filter else "") x.rows }) (pickedLists s.jiraPick s.jira.lists))
      all = ticketGraph s.jiraShowDone s.jira.host shown (jiraWork s.todos s.agents.agents)
      -- story #428: an epic picked shows its frame first, with what links to it (a saved pick no list holds: All)
      pick = s.jiraEpic >>= \k -> if isJust (find (\e -> e.key == k) all.epics) then Just k else Nothing
      tg = maybe all (\k -> focusEpic k all) pick
    in
      { readyList: pick >>= \k -> epicReady k tg, epics: tg.epics, chips: all.epics, epicPick: pick, graph: if s.jira.loaded then Just tg.graph else Nothing, missing: false, room, flash: s.flash, ids: "ai.jira.graph", badge: const Nothing, ordered: false, lone: "No links: nothing blocks these or waits on them", none: jiraNone tg, wide: wideOf, dim: tg.dim, group: false, mr: false, dashed: [], bar: const Nothing, note: graphNote tg, jira: tg.jira, zoom: Just s.jiraZoom, key: Just jiraKey, ranks: Just tg.ranks, showDone: Just s.jiraShowDone, lead: Nothing }
  else if l == LMrs then
    { readyList: Nothing, epics: [], chips: [], epicPick: Nothing, graph: if s.changesLoaded then Just (mrGraph (visible (changesProps s).filter s.showEnded (projChanges s)) (projTodos s)) else Nothing, missing: false, room, flash: s.flash, ids: "ai.changes.graph", badge: const Nothing, ordered: false, lone: "Other MRs", none: noChangesText s, wide: wideOf, dim: [], group: false, mr: true, dashed: map mentionKey (mentions s.changes s.todos), bar: graphBar s, note: if Proj.narrowed s.project then Nothing else hiddenText s.changesHidden, jira: [], zoom: Nothing, key: Nothing, ranks: Nothing, showDone: Nothing, lead: Nothing }
  else
    -- #2032: the lane's tab filters it; the rows kept only for a link are dimmed; lone rows group by kind
    let
      tg = tabGraph s.todoTab <<< projGraph s <$> s.graph
    in
      { readyList: Nothing, epics: [], chips: [], epicPick: Nothing, graph: _.graph <$> tg, missing: s.graphMissing, room, flash: s.flash, ids: "ai.todos.graph", badge: const Nothing, ordered: false, lone: "No waits", none: maybe "Nothing in this tab." (\w -> "No to-dos here " <> w <> ".") (Proj.scopeWords (projCtx s) s.project), wide: wideOf, dim: maybe [] _.dim tg, group: true, mr: false, dashed: [], bar: graphBar s, note: Nothing, jira: [], zoom: Nothing, key: Nothing, ranks: Nothing, showDone: Nothing, lead: Nothing }
  where
  -- to-do #960: Wide only where the sheet is wider than the lane
  wideOf = if GraphPanel.wideHelps s.width room then Just (GraphWide (Just l)) else Nothing

-- | #2026: every graph box takes the list rows' bar (Reply, a kind's extras), built from the row it stands for.
graphBar :: State -> Node -> Maybe RowActions.Bar
graphBar s = RowActions.nodeBar { todos: s.todos, changes: s.changes, agents: s.agents.agents, fix: fixOf }
  where
  fixOf c = case c.fix of
    Just m | not (elem { id: c.id, msg: m } s.fixSent) && s.fixing /= Just c.id -> Just { sending: elem c.id s.fixSending }
    _ -> Nothing

-- | The width a lane's graph has: the lane's drawn width less its padding (0 when it is not on screen).
laneRoom :: State -> Lane -> Number
laneRoom s l =
  let
    v = viewOf s
  in
    max 0.0 (fromMaybe 0.0 (findIndex (_ == lanePane l) v.panes >>= index v.widths) - 48.0)

-- | The to-do graph is wanted: the To do lane on screen, in graph mode (or open Wide).
todoGraphOn :: State -> Boolean
todoGraphOn s = s.graphWide == Just LTodos || (graphOn LTodos s.layout && elem Todos (viewOf s).panes)

-- | #2026: a graph wider than its lane, over the board at the window's width (Esc or Close).
graphSheet :: forall w. State -> Lane -> HH.HTML w Action
graphSheet s l =
  HH.div [ cls [ "sheet", "graph-sheet" ], testId "board.graphSheet", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") name ]
    [ HH.div [ cls [ "sheet-body" ] ]
        [ HH.div [ cls [ "sheet-actions" ] ]
            [ HH.h2_ [ HH.text name ]
            , CaptureView.beside (cameraOf s) "graph" $ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> GraphWide Nothing, testId "board.graphSheet.close" ] [ HH.text "Close" ]
            ]
        , GraphPanel.render ((graphProps s l (max 0.0 (s.width - 96.0))) { wide = Nothing })
        ]
    ]
  where
  name = if l == LMrs then (changeWordsOf s).one <> " graph" else if l == LPlan then "Story graph" else if l == LJira then "Jira graph" else "To-do graph"

-- | Chat is his choice (shown) vs. there and visible now (on screen): the thread's "seen" and the pictures want on
-- | screen; the header button's state wants shown; the unread badge shows while it is not on screen.
chatShown :: State -> Boolean
chatShown s = not (elem LChat s.layout.hidden)

-- | Chat shows something else than the conversation: the starred messages, or the pictures.
chatAside :: State -> Boolean
chatAside s = s.starredOpen || s.pics.open

-- | Story #592: what the viewer says under a picture opened from Chat's Pictures.
picsExtra :: State -> PicViewerView.Viewer -> Maybe PicViewerView.Extra
picsExtra s v = index s.pics.viewing v.at <#> \p -> { total: Pics.countOf s.pics, who: p.who, at: stamp s.tz s.now p.t, words: p.text, gone: p.gone, jumping: s.pics.jumping }

chatOn :: State -> Boolean
chatOn s = elem Chat (viewOf s).panes

-- | #58 and !69 in the panels' text: links to this board's rows (Component.Refs)
refsOf :: State -> RefCtx
refsOf s = refCtx s.todosLoaded s.todos s.changesLoaded s.changes

-- | Story #248: what a row's project is read from (Component.Projects), and the rows of the chosen project.
projCtx :: State -> Proj.Ctx
projCtx s = (projFound s).ctx

-- | To-do #3125: every row's project, kept in the state (s.proj) from the lists as they are now. keepProjects puts it
-- | there; a step that changed a list and did not call it costs one more look, never an old answer.
projFound :: State -> Proj.Found
projFound s = Proj.found { products: s.todoProducts, todos: s.todos, agents: s.agents.agents, changes: s.changes, page: s.plan.page } s.proj

keepProjects :: State -> State
keepProjects = settled \s -> s { proj = projFound s }

projTodos :: State -> Array Todo
projTodos s = if Proj.narrowed s.project then let f = projFound s in map _.row (filter (Proj.todoShown f.ctx s.project <<< _.repo) f.todos) else s.todos

projAgents :: State -> Array Agent
projAgents s = if Proj.narrowed s.project then let f = projFound s in map _.row (filter (Proj.inProject f.ctx s.project <<< _.repo) f.agents) else s.agents.agents

projChanges :: State -> Array Change
projChanges s = if Proj.narrowed s.project then filter (Proj.inProject (projCtx s) s.project <<< Proj.changeProject) s.changes else s.changes

-- | The Plan lane's page with the chosen project's stories only.
projPlan :: State -> PlanState
projPlan s = if Proj.narrowed s.project then s.plan { page = s.plan.page <#> \pg -> pg { stories = filter (Proj.inProject (projCtx s) s.project <<< Proj.storyProject) pg.stories } } else s.plan

-- | To-do #2523: while a card is held, and until its move is saved, the Plan keeps the list it lifted from: a poll or the
-- | clock must not change the rows under his finger.
planHeld :: State -> State
planHeld s = case s.planDrag of
  Just d -> s { plan = d.plan, now = d.now }
  _ -> s

-- | The Plan lane's filter: its own (Ready only, the lane bar's words) and the chosen project's repos (for "could not be read").
projPlanFilter :: State -> PlanFilter
projPlanFilter s = s.planFilter
  { text = if s.tab == Plan then s.filter else ""
  , repos = case s.project of
      Proj.OneProject r -> let c = projCtx s in Just (filter (Proj.inProject c s.project <<< Just) (cons r (maybe [] storyRepos s.plan.page)))
      _ -> Nothing
  }

-- | Story #248: the to-do graph with the chosen project's to-dos only (and the links between them).
projGraph :: State -> Graph -> Graph
projGraph s g =
  if not (Proj.narrowed s.project) then g
  else
    let
      ids = map _.id (projTodos s)
      gone = map _.id (filter (\n -> maybe false (\t -> not (elem t ids)) n.todo) g.nodes)
    in
      g { nodes = filter (\n -> not (elem n.id gone)) g.nodes, edges = filter (\e -> not (elem e.from gone || elem e.to gone)) g.edges }

-- | The bridge's to-do counts; under a project, its open Reviews rows counted here (the PRs tab's red badge).
projCounts :: State -> Maybe TodoCounts
projCounts s = if Proj.narrowed s.project then s.todoCounts <#> \c -> c { reviews = length (filter (\t -> t.source == "review" && not t.done) (projTodos s)) } else s.todoCounts

-- | The lane bar's Project menu: every repo a to-do, a worker, a change or a story is in.
projectEntries :: State -> Array Proj.Entry
projectEntries s =
  let
    f = projFound s
  in
    Proj.entries f.ctx s.project f.repos

workPhone :: State -> AgentsPanel.Phone
workPhone s = { on: s.width <= 600.0, filtersOpen: s.workFiltersOpen, bgOpen: s.workBgOpen, menu: s.workMenu, procs: s.processes, installs: map { list: _, error: s.installsError } s.installs }

-- | The Work lane's lines as they are drawn now (which agent is on which story, and the background jobs).
workLines :: State -> WorkRows.NowWork
workLines s = AgentsPanel.nowLines (agentsProps s)

agentsProps :: State -> AgentsPanel.Props
agentsProps s = { refs: refsOf s, agents: workRows s.showSystem (projAgents s), work: s.work { reveal = s.work.reveal && not (null (hiddenRows s.work (workRows s.showSystem (projAgents s)))) }, tab: s.agentsTab, finished: if Proj.narrowed s.project then Nothing else finishedOf s, scope: Proj.scopeWords (projCtx s) s.project, counts: if Proj.narrowed s.project then Nothing else s.finishedCounts, olderMore: s.olderMore, now: s.now, dismissed: maybe [] _.dismissedFinished s.bridgeHost, tz: s.tz, filter: if s.tab == Agents then s.filter else "", search: s.finishedSearch, cursor: s.cursor, flash: s.flash, loaded: s.agentsLoaded, open: s.openAgents, images: s.images, changes: s.changes, todos: s.todos, wrongAsk: s.wrongAsk, stopAsk: s.stopAsk, wrongSending: s.wrongSending, resumeSending: s.resumeSending, wrongNote: s.wrongNote, stories: storyTags s.plan.page, storyList: maybe [] _.stories s.plan.page, jira: { host: s.jira.host, rows: concatMap _.rows s.jira.lists }, ask: { now: s.now, asking: s.askSending }, askNote: s.askNote, outputs: s.outputs, diffDrafts: M.fromFoldable (draftCounts "agent" s), changeOne: (changeWordsOf s).one }

-- | The Finished tab's number: the bridge's count (without system jobs unless they are shown), else an older bridge's total.
finishedOf :: State -> Maybe Int
finishedOf s = case s.finishedCounts of
  Just c -> Just (if s.showSystem then c.finishedAll else c.finished)
  Nothing -> s.finished

-- | What an opened row's Project field offers, from every open to-do, whatever project is picked; and the rows shown only
-- | because no project was found for them.
grouping :: State -> TH.Grouping
grouping s = { projects: g.projects, groups: g.groups, loose, byLinks }
  where
  f = projFound s
  byLinks = mapMaybe (\t -> t.byLinks <#> \name -> { id: t.row.id, name }) (if null s.todoProducts then [] else filter (not <<< _.row.done) f.todos)
  g = TH.groupChoices (map _.name s.todoProducts) (filter (not <<< _.done) s.todos)
  loose = case s.project of
    Proj.OneProject _ -> map _.row.id (filter (\t -> isNothing t.repo) f.todos)
    _ -> []

todosProps :: State -> TodosPanel.Props
todosProps s = { held: TH.heldLines s.holds s.todos, refs: refsOf s, todos: TH.holdRows s.holds (projTodos s), tab: s.todoTab, folded: s.blockedFolded, filter: if s.tab == Todos then s.filter else "", now: s.now, cursor: s.cursor, flash: s.flash, loaded: s.todosLoaded, ticking: s.ticking, stepDrafts: s.stepDrafts, open: s.openTodos, changes: s.changes, changesLoaded: s.changesLoaded, tz: s.tz, src: s.todoSrc, oneTap: map _.id (filter answersOnTap (openCards s)), pick: s.qPick, picking: s.qPicking, pickError: s.qPickError, scope: Proj.scopeWords (projCtx s) s.project, images: s.images, stories: storyTags s.plan.page, groupFolds: s.todoGroupFolds, grouping: grouping s, dropAsk: s.dropAsk, changeOne: (changeWordsOf s).one }

-- | The composer's chip: "Re: to-do #9 Pick the change" while that row is still in the list (#1999, #2013), or the
-- | message a Reply answers.
-- | The Reply for the row under the cursor, if it is one that has a Reply.
cursorReply :: State -> Maybe Reply
cursorReply s = s.cursor >>= \c ->
  ((stripPrefix (Pattern "todo:") c >>= \n -> find (\t -> show t.id == n) s.todos) >>= todoReply)
    <|> ((stripPrefix (Pattern "agent:") c >>= \a -> find (\x -> x.id == a) s.agents.agents) <#> agentReply)
    <|> ((stripPrefix (Pattern "change:") c >>= \x -> find (\y -> y.id == x) s.changes) <#> changeReply)

-- | Story #361: the reply chip is on an open question: Just (does it answer it?); else Nothing (no box, no field sent).
replyAnswers :: State -> Maybe { on :: Boolean, question :: String }
replyAnswers s = case s.replying of
  Just r | isJust (replyingChip s) -> (\t -> { on: not s.replyComment, question: questionWords t.title }) <$> replyQuestion s.todos (openCards s) r
  _ -> Nothing

replyingChip :: State -> Maybe String
replyingChip s = s.replying >>= replyChip (replyRowsOf s)

replyRowsOf :: State -> ReplyRows
replyRowsOf s = { todos: s.todos, agents: s.agents.agents, changes: s.changes, one: if isJust s.bridgeHost then (changeWordsOf s).one else maybe "Change" _.one s.changesNames }

changesProps :: State -> ChangesPanel.Props
changesProps s =
  { empty: noChangesText s
  , changes: projChanges s
  , checkedAt: s.checkedAt
  , now: s.now
  , filter: if s.tab == Changes then s.filter else ""
  , showEnded: s.showEnded
  , cursor: s.cursor
  , flash: s.flash
  , loaded: s.changesLoaded
  , reviewName: s.changesReview
  , hidden: if Proj.narrowed s.project then { repo: 0, age: 0 } else s.changesHidden
  , fixing: s.fixing
  , fixSent: s.fixSent
  , fixSending: s.fixSending
  , fixError: s.fixError
  , autofix: { top: s.autofix.top, open: s.autofix.open, editable: not s.native, sending: s.autofix.sending, error: s.autofix.error }
  , reviewsBy: maybe O.empty _.reviewsBy s.todoCounts
  , handledBy: foldl
      ( \m t -> case t.change of
          Just ch | t.source == "review" && t.done -> O.alter (\n -> Just (fromMaybe 0 n + 1)) ch m
          _ -> m
      )
      O.empty
      s.todos
  , diffDrafts: O.fromFoldable (draftCounts "change" s)
  }

-- | The permission / plan cards still open (decided here: gone at once, like an answered question card).
holdsHere :: State -> Array Here -- to-do #4150: what this device can do with each
holdsHere s = map (holdHere s.cardsAt s.now) (openHolds s)

openHolds :: State -> Array Hold
openHolds s = filter (\h -> not (elem h.id s.answered || elem h.id s.cardsAt.left)) (maybe [] _.holds s.status)

-- | The question cards still open (answered here: gone at once, before the next status poll says so).
openCards :: State -> Array QuestionCard
openCards s = filter (\c -> not (elem c.id s.answered))
  ( case s.status of
      Just st -> st.cards
      Nothing -> []
  )

-- | After a tick: "Done: <title> · Undo" for 8 s; a refused tick says why (the box is back as it was).
toast :: forall w. State -> HH.HTML w Action
toast s = case s.approval, (s.starError >>= \e -> if maybe false (\t -> t.at > e.at) s.tickError then Nothing else Just e) of -- the newest refusal is the one said
  Just a, _ -> HH.div [ cls [ "toast", "toast-move" ], testId "board.approval", HP.attr (HH.AttrName "role") "status" ] [ HH.span_ [ HH.text a.text ] ]
  _, Just e -> badToast "board.starError" ("Star not saved: " <> e.text)
  _, _ -> toastRest s

-- | Why a tap was not saved; with "Ask for approval" when that is what it needs (to-do #3653).
badToast :: forall w. String -> String -> HH.HTML w Action
badToast id text = case Notices.askApproval (id <> ".approve") text of
  [] -> HH.div [ cls [ "toast", "bad" ], testId id, HP.attr (HH.AttrName "role") "status" ] [ HH.text text ]
  button -> HH.div [ cls [ "toast", "toast-move", "bad" ], testId id, HP.attr (HH.AttrName "role") "status" ] ([ HH.span_ [ HH.text (text <> ".") ] ] <> drop 1 button)

toastRest :: forall w. State -> HH.HTML w Action
toastRest s = case s.reactError, s.tickError, (if maybe false (\m -> maybe true (\u -> u.at <= m.at) s.undo) s.moveUndo then Nothing else s.undo >>= \u -> if any (\h -> h.id == u.id) s.holds && elem u.id s.openTodos then Nothing else Just u) of -- to-do #2475: a held row carries its own Undo; the toast takes over when it leaves
  Just e, _, _ -> HH.div [ cls [ "toast", "bad" ], testId "board.reactError", HP.attr (HH.AttrName "role") "status" ] [ HH.text ("Reaction not sent: " <> e.text) ]
  _, Just e, _ -> badToast "board.tickError" ("Not changed: " <> e.text)
  _, _, Just u -> HH.div [ cls [ "toast" ], testId "board.undo", HP.attr (HH.AttrName "role") "status" ]
    [ HH.span_ [ HH.text ((if u.dismissed then "Dismissed: " else if u.done && review u.id then "Marked handled, not answered: " else if u.done then "Done: " else "Back to do: ") <> u.title) ] -- to-do #1037: ticking a comment only hides it here; "Done" read as answered
    , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> UndoTick, testId "board.undo.button" ] [ HH.text "Undo" ]
    ]
  _, _, _ | Just m <- s.moveUndo -> HH.div [ cls [ "toast", "toast-move" ], testId "board.moveUndo", HP.attr (HH.AttrName "role") "status" ] -- to-do #2133
    [ HH.span_ [ HH.text m.text ]
    , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> UndoMove, HP.id "move-undo", HP.attr (HH.AttrName "aria-label") "Undo the move", testId "board.moveUndo.button" ] [ HH.text "Undo" ]
    ]
  _, _, _ -> case s.rowNote of
    Just n | Just m <- s.groupMoved, m.at == n.at -> HH.div [ cls [ "toast", "toast-move" ], testId "board.rowNote", HP.attr (HH.AttrName "role") "status" ]
      [ HH.span_ [ HH.text n.text ]
      , HH.button [ cls [ "linkish" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> GroupTodo m.id m.from, HP.attr (HH.AttrName "aria-label") "Undo the move", testId "board.groupMoved.undo" ] [ HH.text "Undo" ]
      ]
    Just n | not (null (Notices.askApproval "" n.text)) -> badToast "board.rowNote" n.text
    Just n -> HH.div [ cls [ "toast" ], testId "board.rowNote", HP.attr (HH.AttrName "role") "status" ] [ HH.text n.text ]
    Nothing -> HH.text ""
  where
  review id = any (\t -> t.id == id && t.source == "review") s.todos

tokenTitle :: String
tokenTitle = "This bridge wants its token"

tokenForm :: forall w. State -> HH.HTML w Action
tokenForm s =
  HH.div [ cls [ "notice" ], testId "board.token" ]
    [ noticeHead (cameraOf s) tokenTitle
    , HH.p [ cls [ "dim" ] ] [ HH.text "It was started with --token. Type it once; this browser keeps it for this address." ]
    , HH.div [ cls [ "compose-row" ] ]
        [ HH.input [ HP.type_ HP.InputPassword, HP.id "token", HP.value s.tokenDraft, HE.onValueInput TokenInput, HE.onKeyDown TokenKey, HP.attr (HH.AttrName "aria-label") "Token", HP.autocomplete HP.AutocompleteOff ]
        , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> SaveToken ] [ HH.text "Use it" ]
        ]
    ]

-- | The Install update chip's sheet: Install now sends the install request, Not now hides the chip
-- | until the bridge serves another build (HideAppBar keeps that per device).
updateSheet :: forall w. HH.HTML w Action
updateSheet =
  HH.div [ cls [ "sheet" ], testId "board.updateSheet", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") "Update ready" ]
    [ HH.div [ cls [ "sheet-body" ] ]
        [ HH.h2_ [ HH.text "Update ready" ]
        , HH.p_ [ HH.text "A new version is ready. The app will restart." ]
        , HH.div [ cls [ "sheet-actions" ] ]
            [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> UpdateLater, testId "board.updateSheet.later" ] [ HH.text "Not now" ]
            , HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> UpdateInstall, testId "board.updateSheet.install" ] [ HH.text "Install now" ]
            ]
        ]
    ]

-- | #2021: the ? sheet also says where the MRs panel's rows come from (the same line as the panel's top), the closest the
-- | board has to a settings page: the bridge holds no forge login, so there is nothing to set here.
keysSheet :: forall w. Maybe CaptureView.Camera -> String -> Source -> HH.HTML w Action
keysSheet camera many src =
  HH.div [ cls [ "sheet", "keys-sheet" ], HP.id "keys-sheet", testId "board.keysSheet", HP.attr (HH.AttrName "role") "dialog", HP.attr (HH.AttrName "aria-label") "Keys" ]
    -- to-do #2198 (UI review): a tap outside closes it (an iPad with no Escape key), and Close stays in view at its foot
    [ HH.div [ cls [ "sheet-backdrop" ], HE.onClick \_ -> ToggleKeys, testId "board.keysBackdrop" ] []
    , HH.div [ cls [ "sheet-body" ] ]
        ( [ HH.h2_ [ HH.text "Keys" ] ]
            <> map (\(Tuple k d) -> HH.div [ cls [ "key-row" ] ] [ HH.span [ cls [ "mono", "key" ] ] [ HH.text k ], HH.span_ [ HH.text d ] ]) (keyList many)
            <>
              [ HH.h2_ [ HH.text "Sources" ]
              , HH.div [ cls [ "key-row" ], testId "board.source.changes" ] [ HH.span [ cls [ "key" ] ] [ HH.text many ], HH.span [ cls [ if src.stale || not src.setUp then "warn" else "dim" ] ] [ HH.text src.text ] ]
              ]
            <>
              [ HH.div [ cls [ "sheet-actions" ] ]
                  [ HH.button [ cls [ "chip" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ResetLayout, testId "board.resetLayout", HP.title "Every lane shown, in the first order, default widths" ] [ HH.text "Reset layout" ]
                  , CaptureView.beside camera "keys" $ HH.button [ cls [ "send" ], HP.type_ HP.ButtonButton, HE.onClick \_ -> ToggleKeys, HP.id "keys-close", testId "board.keysClose" ] [ HH.text "Close" ]
                  ]
              ]
        )
    ]

-- ---------------------------------------------------------------- actions

-- | To-do #2198: the top bar's popovers (plan, connection, notices, the Claude menu) all closed. Opening any one of them,
-- | or a sheet (Settings, Search, Keys), closes the others, so a tap on another chip while one is open switches in one
-- | tap (board.css lifts the top bar's controls over the popovers' backdrop).
closePopovers :: State -> State
closePopovers st = st { planPop = false, connPop = false, noticesOpen = false, sessionMenu = false, sessionAsk = Nothing }

handleAction :: forall o m. MonadAff m => MonadBridge m => Action -> H.HalogenM State Action () o m Unit
handleAction = case _ of
  Init -> do
    liftEffect sheetOpened -- starts the profile sheet's focus watch
    chat <- liftEffect (Prefs.get "chat")
    saved <- liftEffect (Prefs.get "lanes")
    savedDock <- liftEffect (Prefs.get "dock")
    savedAutos <- liftEffect (Prefs.get "dockAuto")
    w <- liftEffect (window >>= Window.innerWidth)
    at <- liftEffect (Prefs.get "agentsTab")
    tt <- liftEffect (Prefs.get "todoTab")
    tf <- liftEffect (Prefs.get "todoFrom")
    proj <- liftEffect (Prefs.get "project")
    jl <- liftEffect (Prefs.get "jiraList")
    jsd <- liftEffect (Prefs.get "jiraShowDone")
    je <- liftEffect (Prefs.get "jiraEpic")
    pReady <- liftEffect (Prefs.get "planReady")
    bf <- liftEffect (Prefs.get "blockedFolded")
    tgf <- liftEffect (Prefs.get "todoGroupFolds")
    se <- liftEffect (Prefs.get "changesShowEnded")
    sysJobs <- liftEffect (Prefs.get "systemJobs")
    wFolded <- liftEffect (Prefs.get "watchersFolded")
    kindsOff <- liftEffect (Prefs.get "workKindsOff")
    hiddenLabels <- liftEffect (Prefs.get "workHidden")
    jobFolds <- liftEffect (Prefs.get "workJobFolds")
    expanded <- liftEffect (Prefs.get "workExpanded") -- msg #3089: the Work tab as he left it, slim or expanded
    bgOpen <- liftEffect (Prefs.get "workBgOpen")
    todoFilters <- liftEffect (Prefs.get "todoFiltersOpen")
    groupFolds <- liftEffect (Prefs.get "watcherGroupFolds") -- story #298: the watcher groups folded on this device
    -- msg #681: the old Watchers fold is the Watchers pill now; read once, then gone
    let kindsOff0 = migrateWatchersFold wFolded (parseKinds (fromMaybe "" kindsOff))
    when (isJust wFolded) do
      liftEffect (Prefs.set "workKindsOff" (showKinds kindsOff0))
      liftEffect (Prefs.remove "watchersFolded")
    ot <- liftEffect (Prefs.get "openTodos")
    draft <- liftEffect (Prefs.get "draft")
    richBox <- liftEffect (Prefs.get "richBox")
    richWorks <- liftEffect MessageBox.available
    sizes0 <- liftEffect Pictures.keptSizes
    H.modify_ _ { shotSizes = M.fromFoldable (map (\x -> Tuple x.id { w: x.w, h: x.h }) sizes0) }
    kept <- liftEffect (Prefs.get "outbox") -- #1999: what was queued and had not landed when the page closed
    let outbox0 = maybe [] decodeOutbox kept
    H.modify_ _ { outbox = outbox0, outboxKey = foldl (\k o -> max k o.key) 0 outbox0 }
    traces0 <- liftEffect (Prefs.get "cardTraces") -- #2010: his "Answered: …" lines survive a reload
    H.modify_ _ { cardTraces = maybe [] decodeTraces traces0 }
    appBarHidden <- liftEffect (Prefs.get "appBarHidden")
    seen <- liftEffect (Prefs.get "seenNoteT")
    chatFrom <- liftEffect (Prefs.get "chatFrom")
    s0 <- H.get
    unless s0.native do -- in the app the token is the app's: never read or kept by the page
      token <- liftEffect (Prefs.get "token")
      liftEffect (Ref.write (fromMaybe "" token) s0.tokenRef)
    -- #2008: board.lanes; a browser that has none yet starts from the old board.chat (Q8: Chat hidden unless it was shown)
    H.modify_ _
      { layout = maybeOr (Lanes.migrate chat) (Lanes.decode <<< Just) saved
      , width = toNumber w
      , dockMode = dockModeFor Nothing (toNumber w)
      , cap = if dockModeFor Nothing (toNumber w) then 5 else 1
      , agentsTab = fromMaybe "now" at
      , todoTab = fromMaybe ForYou (tt >>= parseTab)
      , todoSrc =
          { from: fromMaybe noFilter.from (tf >>= parseSrc)
          , change: Nothing
          }
      , jiraPick = jl
      , jiraShowDone = jsd == Just "1"
      , jiraEpic = je
      , planFilter = noPlanFilter { ready = pReady == Just "1" }
      , project = Proj.parseProject proj
      , blockedFolded = bf == Just "1"
      , todoGroupFolds = filter (_ /= "") (split (Pattern "\n") (fromMaybe "" tgf))
      , showEnded = se == Just "1"
      , showSystem = sysJobs == Just "1"
      , workBgOpen = bgOpen == Just "1"
      , openAgents = if expanded == Just "1" then WorkRows.expandKeys else []
      , todoFiltersOpen = todoFilters == Just "1"
      , watcherGroupFolds = parseGroupFolds (fromMaybe "" groupFolds)
      , work = { kindsOff: kindsOff0, hidden: parseHidden (fromMaybe "" hiddenLabels), reveal: false, jobFolds: parseJobFolds (fromMaybe "" jobFolds), ticketFolds: [], finishedOpen: [] }
      , openTodos = catMaybes (map Int.fromString (split (Pattern ",") (fromMaybe "" ot)))
      , draft = fromMaybe "" draft
      , richBox = maybe true (_ == "on") richBox -- on everywhere; his own choice, once made, always wins
      , richWorks = richWorks
      , appBarHidden = fromMaybe "" appBarHidden
      , seenNoteT = fromMaybe 0.0 (seen >>= Number.fromString)
      , fromFilter = maybe Origins.noFilter Origins.decodeFilter chatFrom
      }
    -- board.dock; none yet (or unreadable): the lanes as they were, one row (R5: over every lane, Jira's place kept)
    H.modify_ \st -> st { dock = fromMaybe (Dock.fromLanes st.width st.layout Lanes.allLanes) (Dock.decode savedDock), autos = decodeAutos savedAutos }
    readHash
    restoreKept
    win <- liftEffect window
    doc <- liftEffect (Window.document win)
    host <- liftEffect (Window.location win >>= hostname)
    H.modify_ _ { pageHost = host }
    void $ H.subscribe (HQE.eventListener (EventType "visibilitychange") (HTMLDocument.toEventTarget doc) (const (Just Visibility)))
    void $ H.subscribe (HQE.eventListener (EventType "online") (Window.toEventTarget win) (const (Just PicsBack)))
    picsSeen <- liftEffect HS.create -- to-do #3784: a picture that did not load, scrolled into view
    void $ H.subscribe picsSeen.emitter
    liftEffect (PicSeen.watch (HS.notify picsSeen.listener <<< PicsSeen))
    void $ H.subscribe (HQE.eventListener KET.keydown (HTMLDocument.toEventTarget doc) (map KeyDown <<< KE.fromEvent))
    liftEffect PicViewer.install -- to-do #2299: the picture viewer's pinch, double-tap, pan and swipe down
    void $ H.subscribe (HQE.eventListener (EventType "hashchange") (Window.toEventTarget win) (const (Just HashChanged)))
    -- step 4: the app's native side (its dictation's words come back as `nr-native` events); story #323: hands-free
    -- (the app, or outside it the screenshots run's stand-in)
    f <- liftEffect Native.features
    when s0.native (H.modify_ _ { speak = f.dictation, attachMenu = f.attach })
    app <- liftEffect Native.inApp
    kind <- liftEffect deviceKind
    let macShell = kind == "Mac"
    when (voiceOffered { speak: s0.native && f.dictation, kind }) (liftEffect Native.showVoiceReply) -- to-do #3096
    share <- liftEffect Tab512.canShare
    H.modify_ _ { hfOffered = f.handsFree, captureWay = Capture.wayOf { app, offered: f.capture, macShell, share } }
    when f.handsFree do
      touches <- liftEffect HS.create
      void $ H.subscribe touches.emitter
      liftEffect Native.watchHandsFreeLevel
      used <- liftEffect (Prefs.get "hfUsed")
      H.modify_ _ { hfUsed = isJust used }
      liftEffect (watchTouches (HS.notify touches.listener <<< HandsFreeTouch))
    savedSize <- liftEffect (Prefs.get TextSize.prefKey) -- to-do #760: Main applied it; Settings shows it pressed
    H.modify_ \st -> st { shell = st.shell { textSize = savedSize >>= TextSize.fromKey } }
    shellOn <- liftEffect Native.shellAvailable -- the app's, or a browser's own (Bridge.Link, to-do #351)
    when (s0.native || shellOn || f.handsFree || f.capture) do
      void $ H.subscribe (HQE.eventListener (EventType "nr-native") (Window.toEventTarget win) (Just <<< NativeEvent))
      liftEffect (Native.post helloMessage) -- to-do #352: the shell answers with its profiles and switches (a `shell` event)
    void $ H.subscribe (HQE.eventListener (EventType "resize") (Window.toEventTarget win) (const (Just Resized)))
    liftEffect watchTyping -- to-do #3072: Reply keeps a keyboard that is up, and never brings one up on a touch screen
    liftEffect watchUserScroll -- to-do #1013: no follow-the-end while his finger or its fling moves a list
    presses <- liftEffect HS.create -- to-do #1257: a note's long press, from passive listeners on the document
    void $ H.subscribe presses.emitter
    unreadSeen <- liftEffect HS.create -- to-do #2726: the unread messages that were on screen
    void $ H.subscribe unreadSeen.emitter
    liftEffect (Unread.watchUnread userScrolling (HS.notify unreadSeen.listener <<< UnreadSeen))
    liftEffect (watchLongPress (HS.notify presses.listener <<< LongPress))
    cards <- liftEffect HS.create -- to-do #2494: the Plan's cards, pressed and pulled anywhere
    void $ H.subscribe cards.emitter
    liftEffect (CardDrag.watch (\list ref y -> HS.notify cards.listener (PlanDragStart list ref y)) (HS.notify cards.listener PlanDragEnd) (HS.notify cards.listener PlanDragCancel) (HS.notify cards.listener <<< PlanStay))
    liftEffect Pictures.guardDrops -- a file dropped off the chat pane never replaces the board
    applyWidths
    s <- H.get
    when (s.problem == Nothing) do
      clock -- to-do #2271 (UI review): the kept rows are drawn in his own time zone (UTC times wrapped differently, and
      -- the whole list moved when the fresh answer came)
      hydrate
      captureRestore -- story #512: a screenshot that was being sent when the page closed goes on
      handleAction Tick
      void $ H.fork $ forever do
        liftAff (delay (Milliseconds 1000.0))
        handleAction Tick
  Tick -> do
    clock
    -- to-do #2523: the held card's lane left the page (no pointer event says so): the drag is over
    sd <- H.get
    for_ sd.planDrag \d -> unless d.dropped do
      still <- liftEffect CardDrag.held
      unless still (handleAction PlanDragCancel)
    for_ sd.planStay \y -> when (sd.now >= y.till) (H.modify_ _ { planStay = Nothing })
    flushOutbox -- #1999: the queue's next try, when it is due
    -- to-do #2270: Send pressed while pictures upload (or one failed and he tries it again) goes once they are up
    st0 <- H.get
    when st0.sendWhenUp case sendCheck { draft: st0.draft, shots: st0.shots, maxChars } of
      Go -> handleAction SendNow
      Empty -> H.modify_ _ { sendWhenUp = false }
      _ -> pure unit
    picsDue -- to-do #3784: a picture that did not come, when its next try is due
    barClosed
    followCatchUp
    liftEffect watchChatEnd
    sendSeen
    un <- H.get
    when un.away bindUnread
    lookNew
    when (not (null (unreadNow un)) && un.now >= un.markAskedAt + 30000.0) askMark -- read meanwhile on another device
    sw <- H.gets _.sendWaiting
    for_ sw \until -> do
      now <- H.gets _.now
      when (now >= until) do -- the app never said the words were in: it stops, and the box goes as it is
        liftEffect (Native.post (dictationMessage "cancel" ""))
        H.modify_ _ { listening = false, starting = false, refining = false, dictated = Nothing }
        sendHeld
    mp <- H.gets _.micPending
    for_ mp \since -> do
      now <- H.gets _.now
      when (now >= since + 5000.0) (H.modify_ _ { micPending = Nothing }) -- the app never answered Speak
    rowLinkStep
    ad <- H.get
    when (ad.settingsOpen && addonsDue ad.addonsPage ad.addonsAt ad.now) (handleAction AddonsLoad) -- Settings > Add-ons: every 2 s, only while a job runs
    -- story #197: an open watcher sheet whose pass is running reads again every 1.5 s (its time and output, live)
    when (maybe false (\c -> maybe false (\k -> k.watcher.state == "running" || isJust k.live) c.card && ad.now - c.loadedAt >= 1500.0) ad.watcherCard) (handleAction WatcherCardLoad)
    when (ad.settingsOpen && maybe false _.scanning ad.tokensPage && maybe true (\t -> ad.now - t >= 3000.0) ad.tokensAt) (handleAction (TokensLoad false)) -- Settings > Tokens: every 3 s while the count runs
    held <- if isJust ad.moveUndo then liftEffect (matchesAny ".toast-move:hover, .toast-move :focus-visible") else pure false
    saidHeld <- if isJust ad.shotSaid then liftEffect (matchesAny "#shot-said:hover, #shot-said :focus-visible") else pure false -- to-do #3266: not from under his pointer or his keyboard
    -- to-do #2475: a held row stays while the pointer or the keyboard is on the list or a tick is on its way, and leaves holdMs after
    listHeld <- if null ad.holds then pure false else if not (null ad.ticking) then pure true else liftEffect (pointerOrFocusIn "[data-testid=\"ai.todos.panel\"] .rows")
    -- on the state as it is now, never on `ad`: a tick answered meanwhile has added its hold (review: a row left under a resting pointer)
    if listHeld then H.modify_ \st -> st { holds = (TH.holdsTick true st.now st.holds).stay }
    else releaseHolds (\h -> not (null (TH.holdsTick false ad.now [ h ]).go))
    H.modify_ $ settled \st -> keepProjects $ st { rowNote = if maybe0 (_.at) st.rowNote + 8000.0 < st.now then Nothing else st.rowNote, shotSaid = if saidHeld then map (_ { at = st.now }) st.shotSaid else if maybe0 (_.at) st.shotSaid + Capture.lineMs < st.now then Nothing else st.shotSaid, captureSaid = if maybe0 (_.at) st.captureSaid + Capture.lineMs < st.now then Nothing else st.captureSaid, undo = if maybe0 (_.at) st.undo + 8000.0 < st.now then Nothing else st.undo, moveUndo = if held then map (_ { at = st.now }) st.moveUndo else if maybe0 (_.at) st.moveUndo + 15000.0 < st.now then Nothing else st.moveUndo, tickError = if maybe0 (_.at) st.tickError + 8000.0 < st.now then Nothing else st.tickError, reactError = if maybe0 (_.at) st.reactError + 8000.0 < st.now then Nothing else st.reactError, approval = if maybe0 (_.at) st.approval + (if maybe false _.wait st.approval then 100000.0 else 10000.0) < st.now then Nothing else st.approval, starError = if maybe0 (_.at) st.starError + 8000.0 < st.now then Nothing else st.starError, shotNote = if maybe0 (_.at) st.shotNote + 8000.0 < st.now then Nothing else st.shotNote }
    s <- H.get
    when (s.problem == Nothing || s.problem == Just AppToken) do -- the app's token is fixed in its Settings: keep asking (backed off)
      let polls = nextPolls { visible: s.visible, failures: s.failures, lastRound: s.lastRound, agentsAllAt: s.agentsAllAt, todosLast: s.todosLast, changesHint: s.changesHint, changesSeen: s.changesSeen, changesAt: s.changesAt, graphOn: todoGraphOn s, graphLast: s.graphLast } s.now
      unless (null polls) (round (polls <> (if jiraDue s.jira s.now then [ PollJira ] else []) <> (if planDue s.plan s.now then [ PollStories ] else []) <> (if watchersDue s.watchersAt s.now then [ PollWatchers ] else []) <> (if processesDue s.processesAt s.now then [ PollProcesses ] else [])))
  PicsBack -> picsBack
  PicsSeen keys -> picsPeek keys
  PicAgain key -> picAgain key
  PicBroken key url -> picBroken key url
  RefreshNow -> do
    clock
    s <- H.get
    round ([ PollAgentsAll, PollTodos, PollStatus, PollThread, PollChanges, PollJira, PollStories ] <> (if todoGraphOn s then [ PollGraph ] else []) <> [ PollWatchers, PollProcesses ])
  Visibility -> do
    hid <- liftEffect pageHidden
    clock
    unless hid (H.modify_ _ { lastRound = 0.0 }) -- back: one round at once
    if hid then do
      leaveChat
      sendSeen
      H.modify_ _ { away = true }
    else do
      t <- liftEffect nowMs
      H.modify_ _ { markKnown = false, backAt = t }
      askMark
      picsBack
  -- #132: his tap only. What is his goes into sessionStorage first and comes back in Init (BuildHelpers.Kept).
  ReloadNow -> do
    s <- H.get
    fb <- chatFromBottom
    liftEffect do
      Prefs.set "draft" s.draft
      sessionSet "board.kept" (showKept { draft: s.draft, replying: s.replying, replyComment: s.replyComment, tab: paneSlug s.tab, chatFromBottom: if s.atBottom then Nothing else fb })
      window >>= Window.location >>= reload
  UpdateSheet on -> H.modify_ _ { updateOpen = on, noticesOpen = false }
  UpdateLater -> do
    H.modify_ _ { updateOpen = false }
    handleAction HideAppBar
  UpdateInstall -> do
    H.modify_ _ { updateOpen = false }
    handleAction InstallAsk
  HideAppBar -> do
    s <- H.modify \st -> st { appBarHidden = st.served }
    liftEffect (Prefs.set "appBarHidden" s.served)
  InstallAsk -> do
    s <- H.get
    device <- liftEffect deviceKind
    now <- liftEffect nowMs
    case installRequest { last: s.installAskedAt, now, device } of
      Nothing -> H.modify_ _ { rowNote = Just { text: "Already asked Claude to install", at: s.now } }
      Just text -> do
        r <- sendTap text
        case r of
          Right _ -> do
            H.modify_ _ { installAskedAt = now, rowNote = Just { text: "Asked Claude to install", at: s.now } }
            round [ PollThread ]
          Left e -> H.modify_ _ { rowNote = Just { text: "Not sent: " <> errorText e, at: s.now } }
  ToggleNotices -> H.modify_ \st -> if st.noticesOpen then st { noticesOpen = false } else (closePopovers st) { noticesOpen = true }
  NoticeAct kind -> do
    H.modify_ _ { noticesOpen = false }
    case kind of
      "reload" -> handleAction ReloadNow
      "hide" -> handleAction HideAppBar
      "install" -> handleAction InstallAsk
      "approve" -> do -- to-do #3653: the app asks the Mac; it answers with an nr-native event
        now <- liftEffect nowMs
        H.modify_ _ { starError = Nothing, tickError = Nothing, approval = Just { text: "Asking your Mac. Press Allow in the window that opens there.", at: now, wait: true } }
        liftEffect (Native.post approveMessage)
      "settings" -> handleAction (SettingsShow SettingsTab.Connection) -- what a notice sends him to Settings for is there
      _ -> pure unit
  -- a hand-typed route or Back / Forward: the same laying out as a chip (Chat coming on screen is seen, at the bottom,
  -- its pictures fetched)
  HashChanged -> do
    s0 <- H.get
    readHash
    laidOut s0
  SelectPane p -> selectPane p
  Resized -> do
    w <- liftEffect (window >>= Window.innerWidth)
    s0 <- H.get
    H.modify_ \st -> let dm = dockModeFor (Just st.dockMode) (toNumber w) in st { width = toNumber w, dockMode = dm, cap = if dm then 5 else 1 }
    laidOut s0
  HideLane l -> hideLane l
  InstallsSet c -> do -- to-do #3300: drawn from the bridge's answer; Install shows as asked for at once
    was <- H.gets _.installs
    H.modify_ \st -> st
      { installsError = Nothing
      , installs = case c of
          Installs.InstallThese ids -> map (Installs.told st.now ids) st.installs
          _ -> st.installs
      }
    r <- installsPost c
    case r of
      Right j -> H.modify_ \st -> st { installs = Installs.decodeInstalls j <|> st.installs }
      Left e -> H.modify_ _ { installs = was, installsError = Just (errorText e) }
  FromMenu -> do
    s <- H.modify \st -> (if st.fromOpen then st else closePopovers st) { fromOpen = not st.fromOpen }
    if s.fromOpen then do
      liftAff (delay (Milliseconds 50.0)) -- drawn first
      liftEffect (focusSel ".from-menu .chip")
    else fromFocus
  FromPick device k -> do
    now <- liftEffect nowMs
    f <- H.gets _.fromFilter
    setFrom (Origins.toggle device k now f)
  FromAll -> do
    H.modify_ _ { fromOpen = false }
    typing <- liftEffect isTyping
    setFrom Origins.noFilter
    unless typing fromFocus -- from the message box: he goes on writing
  FromSettings -> do
    H.modify_ _ { fromOpen = false }
    handleAction (SettingsShow SettingsTab.General)
    liftAff (delay (Milliseconds 50.0))
    liftEffect (scrollIntoViewById "settings-origins")
  NameDevice e -> do
    was <- H.gets _.nameEdit
    H.modify_ _ { nameEdit = map (\x -> { key: x.key, text: x.text, busy: false }) e, originsError = Nothing }
    for_ e \x -> when (map _.key was /= Just x.key) do
      liftAff (delay (Milliseconds 50.0)) -- the field is drawn first
      liftEffect (focusById ("origin-name-" <> x.key))
    when (isNothing e) (for_ was (renameFocus <<< _.key))
  NameSave -> do
    s <- H.get
    for_ s.nameEdit \e -> unless e.busy do
      if trim e.text /= "" && Origins.taken (originsNow s) e.key (trim e.text) s.rows then H.modify_ _ { originsError = Just ("another device is named " <> trim e.text <> " already.") }
      else do
        H.modify_ _ { nameEdit = Just e { busy = true } }
        ok <- setOrigins [ Tuple "device" (fromString e.key), Tuple "name" (fromString (trim e.text)) ]
        H.modify_ _ { nameEdit = if ok then Nothing else Just e }
        when ok (renameFocus e.key)
  AppHere app here -> void (setOrigins [ Tuple "app" (fromString app), Tuple "only" (fromBoolean (not here)) ])
  HideTab l -> do
    s <- H.get
    when (canHideTab (lanesHere s) l) (setTabsOff (hideTab (lanesHere s) l (tabsOff s)))
  ShowTab l -> do
    s <- H.get
    setTabsOff (showTab l (tabsOff s))
    -- back on the bar and on screen, as its chip would bring it
    ok <- H.gets \st -> not (elem l (tabsOff st))
    when ok (setLayout true (showLane l))
  LaneGraph l on -> do
    laneGraph l on
    liftEffect Zoom.placeNew
  GraphWide w -> do
    H.modify_ _ { graphWide = w, jiraZoom = 1.0 } -- to-do #1928: the lane and the Wide sheet each open at 100% (a Fit in the lane is no 11% sheet)
    liftEffect Zoom.placeNew
    s <- H.get
    when (w == Just LTodos && isNothing s.graph) (round [ PollGraph ])
  LaneMenu l -> H.modify_ \st -> st { laneMenu = if st.laneMenu == Just l then Nothing else Just l, moveTarget = Nothing }
  ShowSystem on -> do
    H.modify_ _ { showSystem = on }
    liftEffect (Prefs.set "systemJobs" (if on then "1" else "0"))
  WorkKind k -> do
    s <- H.modify \st -> st { work = st.work { kindsOff = toggleKind k st.work.kindsOff } }
    liftEffect (Prefs.set "workKindsOff" (showKinds s.work.kindsOff))
  TodoFilters -> do
    s <- H.modify \st -> st { todoFiltersOpen = not st.todoFiltersOpen }
    liftEffect (Prefs.set "todoFiltersOpen" (if s.todoFiltersOpen then "1" else "0"))
  WorkFilters -> H.modify_ \st -> st { workFiltersOpen = not st.workFiltersOpen }
  WorkBgJobs -> do
    s <- H.modify \st -> st { workBgOpen = not st.workBgOpen }
    liftEffect (Prefs.set "workBgOpen" (if s.workBgOpen then "1" else "0"))
  WorkMenu k -> do
    s <- H.modify \st -> st { workMenu = if st.workMenu == Just k then Nothing else Just k } -- one open at a time
    when (s.workMenu == Just k) (liftEffect (revealMenu (domId ("menu:" <> k)))) -- its buttons in view, never below the fold
  HideLike l -> do
    s <- H.modify \st -> st { work = st.work { hidden = addHidden l st.work.hidden } }
    liftEffect (Prefs.set "workHidden" (showHidden s.work.hidden))
  ToggleWork k
    | isJust (stripPrefix (Pattern "more:") k) -> H.modify_ \st -> st { openAgents = if elem k st.openAgents then delete k st.openAgents else cons k st.openAgents }
    | otherwise -> do
        s <- H.get
        let works = (workLines s).work
        H.modify_ _ { openAgents = WorkRows.toggleWork works k s.openAgents, cursor = Just k }
        loadImages
        for_ (find (\w -> WorkRows.workKey w == k) works) \w -> liftEffect (revealWorkRow ("ai.agents.ticket." <> w.group <> "." <> w.card.key))
  ExpandWork -> do
    s <- H.modify \st -> st { openAgents = WorkRows.toggleExpand st.openAgents }
    liftEffect (scrollTopOf "agents")
    liftEffect (Prefs.set "workExpanded" (if WorkRows.isExpanded s.openAgents then "1" else "0"))
    loadImages
  OpenFinished k -> H.modify_ \st -> st { work = st.work { finishedOpen = toggleFinishedOpen k st.work.finishedOpen } }
  FoldWatcherGroup g -> do
    s <- H.modify \st -> st { watcherGroupFolds = toggleGroupFold g st.watcherGroupFolds }
    liftEffect (Prefs.set "watcherGroupFolds" (showGroupFolds s.watcherGroupFolds))
  FoldJobs id n -> do
    s <- H.modify \st -> st { work = st.work { jobFolds = toggleJobsFold id n st.work } }
    liftEffect (Prefs.set "workJobFolds" (showJobFolds s.work.jobFolds))
  UnhideLike l -> do
    s <- H.modify \st -> st { work = st.work { hidden = removeHidden l st.work.hidden } }
    liftEffect (Prefs.set "workHidden" (showHidden s.work.hidden))
    when (null (hiddenRows s.work (workRows s.showSystem s.agents.agents))) (H.modify_ \st -> st { work = st.work { reveal = false } })
  RevealHidden on -> H.modify_ \st -> st { work = st.work { reveal = on } }
  DockDown l e -> do
    s <- H.get
    when (s.dockMode && pointerButton e == 0 && not (onControl e)) do
      el <- H.getHTMLElementRef (H.RefLabel "panes")
      for_ el \h -> do
        box <- liftEffect (boundingRect (HTMLElement.toElement h))
        liftEffect (capturePointer e)
        liftEffect (preventDefault e) -- the message box keeps its focus
        H.modify_ _ { dockDrag = Just { lane: l, fromX: pointerX e, fromY: pointerY e, moved: false, box, over: Nothing } }
  DockMove e -> do
    s <- H.get
    for_ s.dockDrag \d ->
      if pointerButtons e == 0 then H.modify_ _ { dockDrag = Nothing }
      else do
        let x = pointerX e
        let y = pointerY e
        when (d.moved || max (abs' (x - d.fromX)) (abs' (y - d.fromY)) >= 6.0) do
          let rs = maybe [] rects (drawn s).tree
          let pt = { x: (x - d.box.left) / d.box.width, y: (y - d.box.top) / d.box.height }
          let over0 = if d.box.width > 0.0 && d.box.height > 0.0 then Dock.hit { w: d.box.width, h: d.box.height } rs d.lane pt else Nothing
          let over = over0 >>= \o -> if allowed s (Dock.dock d.lane o.target o.edge (drawn s)) then Just o else Nothing
          H.modify_ _ { dockDrag = Just d { moved = true, over = over } }
          for_ (over >>= \o -> preview rs o.target o.edge) \r -> do
            hint <- H.getHTMLElementRef (H.RefLabel "drophint")
            for_ hint \h -> placeVars (HTMLElement.toElement h) r
  DockUp -> do
    s <- H.get
    for_ s.dockDrag \d -> do
      H.modify_ _ { dockDrag = Nothing }
      for_ (if d.moved then d.over else Nothing) \o -> changeDock true (Dock.dock d.lane o.target o.edge)
  DockCancel -> H.modify_ _ { dockDrag = Nothing }
  DivDown i e -> when (pointerButton e == 0) do
    s <- H.get
    el <- H.getHTMLElementRef (H.RefLabel "panes")
    for_ (index (maybe [] dividers (drawn s).tree) i) \dv -> for_ el \h -> do
      box <- liftEffect (boundingRect (HTMLElement.toElement h))
      liftEffect (capturePointer e)
      liftEffect (preventDefault e)
      H.modify_ _ { divDrag = Just { index: i, box, from: if dv.axis == Dock.Row then pointerX e else pointerY e, moved: false } }
  DivMove e -> do
    s <- H.get
    for_ s.divDrag \d ->
      if pointerButtons e == 0 then handleAction DivUp
      else for_ (index (maybe [] dividers (drawn s).tree) d.index) \dv -> do
        let at = if dv.axis == Dock.Row then pointerX e else pointerY e
        when (d.moved || pastSlop d.from at) do
          H.modify_ _ { divDrag = Just d { moved = true } }
          let pos = if dv.axis == Dock.Row then (at - d.box.left) / d.box.width else (at - d.box.top) / d.box.height
          changeDock false (Dock.resize { w: d.box.width, h: d.box.height } dv pos)
  DivUp -> do
    s <- H.get
    for_ s.divDrag \d -> do
      H.modify_ _ { divDrag = Nothing }
      when d.moved saveLayout
  DivKey i e -> do
    s <- H.get
    for_ (index (maybe [] dividers (drawn s).tree) i) \dv -> do
      let
        k = KE.key e
        sign = if dv.axis == Dock.Row then (if k == "ArrowLeft" then Just (-1.0) else if k == "ArrowRight" then Just 1.0 else Nothing) else (if k == "ArrowUp" then Just (-1.0) else if k == "ArrowDown" then Just 1.0 else Nothing)
      for_ sign \sg -> do
        liftEffect (preventDefault (KE.toEvent e))
        el <- H.getHTMLElementRef (H.RefLabel "panes")
        for_ el \h -> do
          box <- liftEffect (boundingRect (HTMLElement.toElement h))
          let px = if dv.axis == Dock.Row then box.width else box.height
          let at = if dv.axis == Dock.Row then dv.rect.x else dv.rect.y
          when (px > 0.0) (changeDock true (Dock.resize { w: box.width, h: box.height } dv (at + sg * keyStep / px)))
  DivEven i -> do
    s <- H.get
    for_ (index (maybe [] dividers (drawn s).tree) i) \dv -> changeDock true (evenAt dv.path)
  MoveTarget t -> H.modify_ _ { moveTarget = Just t }
  MoveTo l e -> do
    s <- H.get
    let t = moveTargetFor s l
    H.modify_ _ { laneMenu = Nothing, moveTarget = Nothing }
    changeDock true (Dock.dock l t e)
    liftEffect (focusById (domIdLaneMenu l))
  EvenSizes l -> do
    H.modify_ _ { laneMenu = Nothing }
    changeDock true (Dock.even l)
  AutoArrange -> do
    -- this width's hand-made arrangement dropped: the automatic one again
    s0 <- H.get
    H.modify_ \st -> st { autos = M.delete (bucket st.width) st.autos, laneMenu = Nothing }
    laidOut s0
    saveLayout
  MoveLane l d -> do
    s <- H.get
    setLayout true (move (lanesHere s) d l)
  ResetWidth l -> do
    setLayout true (resetWidth l)
    H.modify_ _ { laneMenu = Nothing }
  ResetLayout -> do
    -- R6: the new tree first, so the save that follows writes it
    H.modify_ \st -> st { dock = Dock.fromLanes st.width Lanes.defaultLayout Lanes.allLanes, autos = M.empty, moveTarget = Nothing }
    setLayout true (const Lanes.defaultLayout)
    wasKeys <- H.gets _.keysOpen
    H.modify_ _ { keysOpen = false, laneMenu = Nothing }
    when wasKeys (liftEffect (focusById "keys-btn"))
  GripDown l e -> do
    s <- H.get
    let v = viewOf s
    for_ (findIndex (_ == lanePane l) v.panes) \i -> do
      liftEffect (capturePointer e)
      liftEffect (preventDefault e)
      H.modify_ _ { drag = Just { lane: l, left: foldl (+) 0.0 (take i v.widths) + grip * toNumber i, from: pointerX e, moved: false } }
  GripMove e -> do
    s <- H.get
    -- under 3 px it is still a click (#2021): nothing changes and nothing is saved
    for_ s.drag \d -> when (d.moved || pastSlop d.from (pointerX e)) do
      H.modify_ _ { drag = Just d { moved = true } }
      setLayout false (dragWidths s d.lane (pointerX e - d.left))
  GripUp -> do
    s <- H.get
    for_ s.drag \d -> do
      H.modify_ _ { drag = Nothing }
      when d.moved saveLayout
  GripKey l e -> do
    let step = if KE.key e == "ArrowLeft" then Just (-keyStep) else if KE.key e == "ArrowRight" then Just keyStep else Nothing
    for_ step \d -> do
      liftEffect (preventDefault (KE.toEvent e))
      s <- H.get
      let v = viewOf s
      for_ (findIndex (_ == lanePane l) v.panes >>= index v.widths) \w -> setLayout true (dragWidths s l (w + d))
  FinishedSearch q -> H.modify_ _ { finishedSearch = q, cursor = Nothing }
  AgentsTab t -> do
    H.modify_ _ { agentsTab = t, cursor = Nothing }
    liftEffect (Prefs.set "agentsTab" t)
  OlderAgents -> do
    s <- H.get
    let before = minimum (map finishTime (finishedRows s.agents.agents))
    r <- getJson ("../v1/agents?finished=1&limit=50" <> maybe'' (\b -> "&before=" <> show b) before)
    case r of
      Right j -> for_ (decodeAgentsPage j) \page -> H.modify_ \st -> keepProjects $ st { agents = (merge st.agents page { last = st.agents.last }), olderMore = page.more, skipped = st.skipped + page.agents.skipped }
      Left e -> failed e
  TodoTab t -> do
    releaseHolds (const true) -- to-do #2475: another tab is moving on
    H.modify_ _ { todoTab = t, cursor = Nothing }
    liftEffect (Prefs.set "todoTab" (tabId t))
  TodoFrom x -> do
    H.modify_ \st -> st { todoSrc = st.todoSrc { from = x, change = Nothing }, cursor = Nothing }
    liftEffect (Prefs.set "todoFrom" (srcId x))
  ReviewsHandled changeId -> do
    H.modify_ \st -> st { todoSrc = { from: Reviews, change: Just changeId }, todoTab = Done, cursor = Nothing }
    liftEffect do
      Prefs.set "todoFrom" (srcId Reviews)
      Prefs.set "todoTab" (tabId Done)
    selectPane Todos
  ReviewsAll -> H.modify_ \st -> st { todoSrc = st.todoSrc { change = Nothing }, cursor = Nothing }
  ReviewsOpen changeId -> do
    H.modify_ \st -> st { todoSrc = { from: Reviews, change: Just changeId }, todoTab = ForYou, cursor = Nothing }
    liftEffect do
      Prefs.set "todoFrom" (srcId Reviews)
      Prefs.set "todoTab" (tabId ForYou)
    selectPane Todos
  PlanOpen x -> do
    s <- H.get
    let fromTag = isJust x && s.tab /= Plan -- a story tag on a Work or To do row
    when (isJust x && isNothing s.planOpen) (liftEffect (keepLanePlace "plan")) -- Back returns to this place (to-do #2494)
    -- a jump from one story's page to another keeps where it came from, for Back
    H.modify_ _
      { planOpen = x
      , planTrail = case s.planOpen, x of
          Just o, Just n | not fromTag && o /= n -> s.planTrail <> [ o ]
          _, _ -> []
      }
    when fromTag (selectPane Plan)
    planShown
  PlanBack -> do
    s <- H.get
    H.modify_ _ { planOpen = last s.planTrail, planTrail = fromMaybe [] (init s.planTrail) }
    planShown
    when (null s.planTrail) (liftEffect (backToLanePlace "plan"))
  PlanReady b -> do
    H.modify_ \st -> st { planFilter = st.planFilter { ready = b } }
    liftEffect (if b then Prefs.set "planReady" "1" else Prefs.remove "planReady")
  PlanDone b -> H.modify_ _ { planDoneOpen = b }
  -- story #414: the Ask box. The question goes to chat as one message, "[re story owner/repo#n] (the section) words"; the
  -- answer comes back in chat and the bridge also posts it under the story, as for a comment on it
  PlanAskOpen "" _ -> H.modify_ _ { planAsk = Nothing, planAskText = "", planAskNote = Nothing } -- the graph's chooser put back on "Choose a story"
  PlanAskOpen ref section -> do
    H.modify_ \st -> st { planAsk = Just { ref, section }, planAskNote = Nothing, planAskText = if st.planAsk == Just { ref, section } then st.planAskText else "" }
    liftEffect (focusById "plan-ask-input")
  PlanAskInput t -> H.modify_ _ { planAskText = t }
  PlanAskCancel -> do
    s <- H.get
    H.modify_ _ { planAsk = Nothing, planAskText = "", planAskNote = Nothing }
    for_ s.planAsk backToChip
  PlanAskKey e
    | KE.key e == "Escape" -> do
        liftEffect (stopPropagation (KE.toEvent e))
        handleAction PlanAskCancel
    | KE.key e == "Enter" && (KE.metaKey e || KE.ctrlKey e) -> do
        liftEffect (preventDefault (KE.toEvent e))
        handleAction PlanAskSend
    | otherwise -> pure unit
  PlanAskSend -> do
    s <- H.get
    for_ s.planAsk \a -> when (not s.planAskBusy && trim s.planAskText /= "") do
      H.modify_ _ { planAskBusy = true, planAskNote = Nothing }
      r <- sendMessage (askMessage a.ref a.section s.planAskText)
      case r of
        Right _ -> do
          H.modify_ _ { planAskBusy = false, planAsk = Nothing, planAskText = "", planAskNote = Just { ref: a.ref, section: a.section, text: "Sent. Claude's answer comes in chat and is posted under the story on GitHub.", bad: false } }
          backToChip a
          round [ PollThread ]
        Left e -> do
          H.modify_ _ { planAskBusy = false, planAskNote = Just { ref: a.ref, section: a.section, text: "Not sent: " <> errorText e <> ". Your words are still in the box.", bad: true } }
          when (e == StaleKey) staleKey
  -- story #399: a card lifted (Utils.CardDrag, which moves it with the pointer from here on), or the arrow keys on a grip;
  -- either sends one move to the bridge. Lifted while the last move is still being saved, it waits for that answer (to-do
  -- #2494: it was refused without a word)
  PlanDragStart list ref y -> do
    H.modify_ _ { planStay = Nothing }
    let
      free n = do
        s <- H.get
        if not s.planOrderBusy && isNothing s.planDrag then pure true
        else if n <= 0 then pure false
        else H.liftAff (delay (Milliseconds 50.0)) *> free (n - 1)
    ok <- free 100
    down <- liftEffect CardDrag.pressing
    when (ok && down) do
      -- the last move's note goes first: the cards are measured without it, as they are when this one lands
      H.modify_ \s -> s { planOrderNote = Nothing, planDrag = Just { list, ref, dropped: false, plan: s.plan, now: s.now } }
      s <- H.get
      up <- case findIndex (_ == ref) (planRefs s list) of
        Just me -> liftEffect (CardDrag.lift { dropAt: PlanGroups.dropAt, layout: PlanGroups.dropLayout } (".plan-drag-" <> list <> " .plan-drag-row") me y)
        Nothing -> pure false
      unless up (H.modify_ _ { planDrag = Nothing })
  PlanDragEnd -> do
    s <- H.get
    for_ s.planDrag \d -> unless d.dropped do
      spot <- liftEffect CardDrag.settle
      case planGo (planHeld s) d.list d.ref spot.over of
        Just go | spot.over >= 0 -> do
          H.modify_ _ { planDrag = Just d { dropped = true }, planOrderBusy = true }
          H.liftAff (delay (Milliseconds spot.ms)) -- it lands first, then the list is saved and drawn again
          go
        _ -> do
          liftEffect CardDrag.goBack
          H.modify_ _ { planDrag = Nothing, planOrderNote = PlanGroups.stuckWords d.list spot.past (planAround s d.list) <#> \t -> { list: d.list, ref: d.ref, text: t, bad: true } }
  PlanStay key -> do
    s <- H.get
    H.modify_ _ { planStay = Just { key, till: s.now + 5000.0 } }
  -- Escape, a pointer the system took away, or the lane gone. The capture is lost after every drop too: that one is saved
  PlanDragCancel -> do
    s <- H.get
    for_ s.planDrag \d -> unless d.dropped do
      liftEffect CardDrag.goBack
      H.modify_ _ { planDrag = Nothing }
  PlanMoveKey list ref e -> do
    let d = if KE.key e == "ArrowUp" then Just (-1) else if KE.key e == "ArrowDown" then Just 1 else Nothing
    for_ d \step -> do
      liftEffect (preventDefault (KE.toEvent e))
      s <- H.get
      unless (s.planOrderBusy || isJust s.planDrag) do
        for_ (planStep s list ref step) \go -> do
          go
          liftEffect (focusById (PlanGroups.gripId list ref))
  -- to-do #2480: a touch screen's up or down arrow on a row moves it one place
  PlanMoveStep list ref step -> do
    s <- H.get
    unless (s.planOrderBusy || isJust s.planDrag) do
      for_ (planStep s list ref step) \go -> do
        go
        liftEffect (focusMoved (PlanGroups.moveBtnId (if step < 0 then "up" else "down") list ref) (PlanGroups.moveBtnId (if step < 0 then "down" else "up") list ref)) -- focus follows the story moved
  ShowEnded b -> do
    H.modify_ _ { showEnded = b }
    liftEffect (if b then Prefs.set "changesShowEnded" "1" else Prefs.remove "changesShowEnded")
  PlanSettings -> do
    handleAction (SettingsShow SettingsTab.Watchers)
    handleAction (WatcherPick (Just "stories"))
  StoryRepoInput t -> H.modify_ \st -> st { storyRepoDraft = t, storyRepoError = if t == st.storyRepoDraft then st.storyRepoError else Nothing }
  StoryRepoAdd -> do
    s <- H.get
    let repo = trim s.storyRepoDraft
    let have = maybe [] (\p -> maybe [] _.repos p.stories) s.watcherPage
    -- the shape is checked here, so a typo is answered under the field in words (the bridge checks it again)
    case storyRepoCheck repo have of
      Just why -> H.modify_ _ { storyRepoError = Just why }
      Nothing -> do
        r <- watcherPost "stories" false (fromObject (O.fromFoldable [ Tuple "repos" (fromArray (map fromString (nub (have <> [ repo ])))) ]))
        H.modify_ _ { storyRepoError = either (Just <<< errorText) (const Nothing) r, storyRepoDraft = if isRight r then "" else s.storyRepoDraft }
        handleAction WatchersLoad
  JiraOpen x -> do
    H.modify_ _ { jiraOpen = x }
    liftEffect (scrollTopOf "jira")
    when (isJust x) (liftEffect (focusById "jira-back"))
  JiraDone b -> H.modify_ _ { jiraDoneOpen = b }
  JiraZoom op e -> do
    s <- H.get
    let
      z0 = s.jiraZoom
      setZoom z = do
        let z' = clampZoom z
        when (z' /= z0) do
          liftEffect (Zoom.keepPoint e z0 z')
          H.modify_ _ { jiraZoom = z' }
    case op of
      ZoomIn -> setZoom (stepZoom true z0)
      ZoomOut -> setZoom (stepZoom false z0)
      ZoomReset -> setZoom 1.0
      ZoomFit w h -> do
        frame <- liftEffect (Zoom.panBox e)
        H.modify_ _ { jiraZoom = fitZoom frame { w, h } }
        liftEffect (Zoom.scrollHome e)
      ZoomWheel -> do
        f <- liftEffect (Zoom.wheelFactor e)
        when (f > 0.0) (setZoom (z0 * f))
      PinchStart -> H.modify_ _ { jiraPinch = Just z0 }
      PinchMove -> do
        r <- liftEffect (Zoom.pinchRatio e)
        case s.jiraPinch of
          Just z1 | r > 0.0 -> setZoom (z1 * r)
          _ -> pure unit
  JiraSettings -> do
    handleAction (SettingsShow SettingsTab.Watchers)
    handleAction (WatcherPick (Just "issues"))
  JiraShowDone on -> do
    H.modify_ _ { jiraShowDone = on }
    liftEffect (if on then Prefs.set "jiraShowDone" "1" else Prefs.remove "jiraShowDone")
  JiraEpic x -> do
    H.modify_ _ { jiraEpic = x }
    liftEffect Zoom.placeAgain
    liftEffect (maybe (Prefs.remove "jiraEpic") (Prefs.set "jiraEpic") x)
  JiraPick x -> do
    H.modify_ _ { jiraPick = x }
    liftEffect Zoom.placeNew
    liftEffect (maybe (Prefs.remove "jiraList") (Prefs.set "jiraList") x)
  SetProject v -> do
    let p = Proj.parseProject (Just v)
    H.modify_ _ { project = p, cursor = Nothing }
    liftEffect (maybe (Prefs.remove "project") (Prefs.set "project") (Proj.projectPref p))
  FoldTodoGroup k -> do
    s <- H.modify \st -> st { todoGroupFolds = if elem k st.todoGroupFolds then filter (_ /= k) st.todoGroupFolds else takeEnd 200 (st.todoGroupFolds <> [ k ]) }
    liftEffect (Prefs.set "todoGroupFolds" (joinWith "\n" s.todoGroupFolds))
  FoldBlocked -> do
    s <- H.modify \st -> st { blockedFolded = not st.blockedFolded }
    liftEffect (Prefs.set "blockedFolded" (if s.blockedFolded then "1" else "0"))
  Jump t -> H.modify_ _ { watcherCard = Nothing } *> jump t
  DismissFinished id -> do -- to-do #1039: saved on the bridge, so every device drops the row from Just finished
    r <- dismissFinishedPost id
    case r of
      Right j -> do
        s <- H.get
        let list = maybe [ id ] identity (toObject j >>= O.lookup "dismissedFinished" >>= J1007.toArray <#> A1007.mapMaybe J1007.toString)
        for_ s.bridgeHost \h -> applyHost (Just h { dismissedFinished = list })
      Left e -> H.modify_ \st -> st { rowNote = Just { text: "Not dismissed: " <> errorText e, at: st.now } }
  OpenInFinished id -> do
    H.modify_ \st -> st { watcherCard = Nothing, openAgents = if elem id st.openAgents then st.openAgents else cons id st.openAgents }
    jump ("agent:" <> id)
    loadImages
  ToggleTodo id -> do -- a tap opens a row to its detail (#1999); the open ones are kept for a reload
    s <- H.modify \st -> st { openTodos = if elem id st.openTodos then delete id st.openTodos else cons id st.openTodos, cursor = Just ("todo:" <> show id) }
    liftEffect (Prefs.set "openTodos" (joinWith "," (map show s.openTodos)))
    when (elem id s.openTodos) (liftEffect (revealOpened (domId ("todo:" <> show id)))) -- to-do #2204: its reasons in view
    loadImages -- to-do #212: an open row's pictures
  AskTodo id -> handleAction (ReplyTo { kind: "todo", id, ref: "", snippet: "" }) -- Reply on a to-do (#1999, #2013)
  TapAnywhere e -> do
    s <- H.get
    when (isJust s.reactOpen && not (inReactBar e)) (H.modify_ _ { reactOpen = Nothing } *> barClosed)
  -- the composer with the chip; the send carries replyTo {kind, id}. To-do #3072 ("the keyboard immediately pops up"): on
  -- a touch screen the box is left without the focus, so no keyboard: Speak stands ready beside it (ChatPanel's `next`),
  -- and a tap in the box types. Where he has keys, or is typing already, the box takes the focus as it always did.
  ReplyTo r -> do
    fingers <- liftEffect (deviceKind >>= fingerTyping)
    typing <- liftEffect isTyping
    replyTo r (not fingers || typing)
  -- to-do #3096 ("reply and speak at the same time"): the chip and the microphone in one tap, no keyboard. His tap also ends
  -- hands-free, as any touch does (a screen reader's press sends no touch). voicePlan: what is said for one message never
  -- goes to another.
  ReplyVoice r -> do
    s0 <- H.get
    when (s0.native && s0.speak) do
      when (HF.active s0.handsFree) (handsFree HF.Tap)
      s <- H.get
      fingers <- liftEffect (deviceKind >>= fingerTyping)
      let
        point = do
          replyTo r (not fingers)
          when fingers blur
          H.modify_ _ { voiceNote = Nothing }
      case voicePlan { listening: s.listening || gettingReady s, settling: s.refining, sending: isJust s.sendWaiting || (s.sendWhenUp && isNothing s.sendError), words: trim s.draft /= "" || not (null s.shots), long: SCU.length s.draft > maxDraft, about: if isJust (replyingChip s) then s.replying else Nothing, to: r } of
        VoiceStart -> point *> startSpeak InBox
        VoiceMove -> point
        VoiceOn -> showChat
        VoiceHold why -> do
          now <- liftEffect nowMs
          H.modify_ _ { voiceNote = Just { text: why, at: now } }
          showChat
  ClearAsk -> H.modify_ _ { replying = Nothing, replyComment = false, voiceNote = Nothing }
  ReplyAnswers on -> H.modify_ _ { replyComment = not on }
  -- #1999: a tap on an option of a question in a note: his answer (the row's own send). #2005: it goes through Send's
  -- queue like a message (pending, in order, again until it lands, never twice), so a tap with the bridge away waits
  -- instead of "Not sent… tap again"; the note's card says it is waiting, with no buttons to tap twice.
  AnswerNote id o -> do
    s <- H.get
    case find (\t -> t.id == id && t.ask == Nothing && not t.done) s.todos of
      Nothing -> do
        H.modify_ _ { qPick = Just { id, option: o }, qPickError = Nothing }
        handleAction SendPick
      Just t -> do
        now <- liftEffect nowMs
        for_ (answerOf { key: s.outboxKey + 1, id, option: o, question: questionWords t.title, reply: replyBody { kind: "todo", id, ref: "", snippet: "" }, at: now } s.outbox) \a -> do
          st' <- H.modify \st -> st { outbox = st.outbox <> [ a ], outboxKey = a.key, qPickError = Nothing, approval = Nothing }
          saveOutbox st'
          readHere
          when st'.atBottom toBottom
          flushOutbox
  CardFold id -> do
    st' <- H.modify \st -> st { cardsOpen = if elem id st.cardsOpen then delete id st.cardsOpen else cons id st.cardsOpen }
    -- review round 2: opened on a short screen it shows from its top (the question first), never scrolled to its end
    when (elem id st'.cardsOpen) (liftEffect (scrollStartById (domId ("ask:" <> id))))
  PickOption id o -> H.modify_ \st -> st { qPickAt = st.now, qPick = if st.qPick == Just { id, option: o } then Nothing else Just { id, option: o }, qPickError = Nothing }
  CancelPick -> H.modify_ _ { qPick = Nothing, qPickError = Nothing }
  SendPick -> do
    readHere
    s <- H.get
    let oneTap = map _.id (filter answersOnTap (openCards s))
    for_ s.qPick \pk -> unless (elem pk.id s.qPicking) case pickTarget oneTap s.todos pk of
      Nothing -> H.modify_ _ { qPick = Nothing, qPickError = Just { id: pk.id, text: "That question changed; pick again" } }
      Just t -> case t.ask of
        -- a card row: the card's own answer path, the same body the chat card sends
        Just aid -> withCard aid \c -> do
          H.modify_ _ { qPicking = cons t.id s.qPicking }
          -- the row keeps labels cut to 120 characters: send the card's own label that the pick stands for
          let label = fromMaybe pk.option (_.label <$> (head c.questions >>= \q -> find (\o -> o.label == pk.option || SCU.take 120 o.label == pk.option) q.options))
          answer c (M.singleton 0 [ label ])
          ok <- H.gets \st -> elem c.id st.answered
          H.modify_ \st -> st { qPicking = delete t.id st.qPicking, qPick = if ok then Nothing else st.qPick, qPickError = if ok then Nothing else Just { id: t.id, text: maybe "Not sent" _.text st.cardError } }
          round [ PollTodos ]
        -- a note row: his own message replying to the row with the option (the board's send), which ticks it as answered
        Nothing -> do
          H.modify_ _ { qPicking = cons t.id s.qPicking, qPickError = Nothing, approval = Nothing }
          r <- sendReply pk.option "todo" t.id
          case r of
            Right a | Just w <- notCounted a -> do
              H.modify_ \st -> st { qPicking = delete t.id st.qPicking, qPickError = Just { id: t.id, text: stillOpen w } }
              round [ PollTodos, PollThread ]
            Right _ -> do
              -- #1999: the note's card says Sent until the row closes at the next read
              H.modify_ \st -> st { qPicking = delete t.id st.qPicking, qPick = Nothing, qSent = takeEnd 20 (filter (\x -> x.id /= t.id) st.qSent <> [ { id: t.id, option: pk.option } ]) }
              round [ PollTodos, PollThread ]
            Left e -> do
              H.modify_ \st -> st { qPicking = delete t.id st.qPicking, qPickError = Just { id: t.id, text: errorText e } }
              when (e == StaleKey) staleKey
  FilterInput q -> H.modify_ _ { filter = q, cursor = Nothing }
  FilterKey e -> when (KE.key e == "Escape" || KE.key e == "Enter") do
    when (KE.key e == "Escape") (H.modify_ _ { filter = "" })
    H.modify_ _ { filterOpen = false }
    blur
  DraftInput d -> do
    -- to-do #2728: the box changed under the tap on Speak, before any word came (the keyboard settles its autocorrect as
    -- the box loses it): the app is told, or none of its words would fit the box any more
    dictMoved InBox d
    H.modify_ _ { draft = d, sendHintAt = 0.0, voiceNote = Nothing }
    liftEffect (Prefs.set "draft" d)
  ComposerKey e -> do
    touch <- liftEffect touchKeyboard
    case returnKey { key: KE.key e, shift: KE.shiftKey e, composing: KE.isComposing e, touch } of
      SendIt -> do
        liftEffect (preventDefault (KE.toEvent e))
        handleAction Send
      _ -> when (KE.key e == "Escape") blur
  Send -> do
    H.modify_ \st -> st { shots = release st.shots } -- story #512: his press; a screenshot in the tray goes up now, with this message
    sendFrom InBox SendNow
  SendNow -> do
    -- #1999 (chat #1947): Send queues. The message leaves the box at once as a pending bubble and goes to the bridge in
    -- order (flushOutbox), again until it lands; the ticks then show Claude picked it up. Send is grey only with
    -- nothing to send; anything else that holds it says why in words.
    H.modify_ _ { sendWaiting = Nothing }
    s <- H.get
    case sendCheck { draft: s.draft, shots: s.shots, maxChars } of
      Empty -> do -- #2005: Send looks disabled with nothing in the box; a tap says why over the box
        now <- liftEffect nowMs
        H.modify_ _ { sendHintAt = now }
      Fix why -> H.modify_ _ { sendError = Just why, sendWhenUp = why == pictureFailed } -- a picture tried again and up sends it
      WaitUpload -> H.modify_ _ { sendWhenUp = true, sendError = Nothing } -- Tick sends it once the pictures are up
      Go -> do
        now <- liftEffect nowMs
        H.modify_ _ { sendHintAt = 0.0, voiceNote = Nothing }
        let
          mine = going s.shots -- story #512: a screenshot taken since he pressed Send stays in the tray
          text = outgoingShots (trim s.draft) mine -- his pictures ride as "(screenshot: <path>)" lines, as the apps send them; his files as the bridge's "(file: …)" lines (story #277)
          reply = case s.replying of
            Just q | isJust (replyingChip s) -> Just (replyBody q)
            _ -> Nothing
          went = StayReply.after { reply: if isJust reply then s.replying else Nothing, end: s.atBottom, above: newAbove s } -- to-do #4293
          o = { key: s.outboxKey + 1, text, words: trim s.draft, pics: length (ready mine) + length (fileLines mine), reply, answers: if isJust reply then _.on <$> replyAnswers s else Nothing, chip: if isJust reply then replyingChip s else Nothing, qid: Nothing, capture: false, at: now, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }
        for_ mine \sh -> when (sh.url /= "") (dropImageUrl sh.url)
        -- to-do #2291: his pictures' own bytes become the pictures of the message: the Sending bubble draws them in
        -- the box the sent one has (nothing grows when it lands), and the sent one draws them without a fetch
        let sent = A1007.mapMaybe (\sh -> if isJust sh.file || sh.full == "" then Nothing else (\name -> Tuple name sh.full) <$> (sh.path >>= shotName)) mine
        -- to-do #3253: one open full screen while it waited stays open, under its new name
        let renamed v = v { set = map (\p -> fromMaybe p (find (\sh -> trayId sh.n == p.id && sh.full /= "") mine >>= _.path >>= shotName <#> \name -> p { id = name })) v.set }
        st' <- H.modify \st -> st { picViewer = map renamed st.picViewer, outbox = st.outbox <> [ o ], outboxKey = o.key, draft = "", dictated = Nothing, sendError = Nothing, sendWhenUp = false, atBottom = went /= StayReply.Stay, stays = if went == StayReply.Stay then maybe st.stays (\q -> StayReply.add o.key q st.stays) s.replying else st.stays, pics = if went == StayReply.Stay then st.pics else st.pics { back = Pics.NoBack }, replying = Nothing, replyComment = false, shots = filter _.held st.shots, shotNote = Nothing, images = foldl (\m (Tuple k u) -> M.insert k u m) st.images sent, sentPics = M.insert o.key (map fst sent) (M.filterKeys (\k -> any (\x -> x.key == k) st.outbox) st.sentPics) }
        liftEffect (Prefs.set "draft" "")
        saveOutbox st'
        case went of
          StayReply.Stay -> liftEffect Unread.clearFloor -- nothing of what he reads moves (Utils/Dom.js keeps it), nothing below it is read
          StayReply.Skipped -> goEnd
          StayReply.End -> jumpEnd
        flushOutbox
  ComposerPaste e -> do -- the files are read now, before anything async: the clipboard is empty after
    -- #1493, #1509: a paste with any words on the clipboard is never taken; the browser puts the words in the box
    only <- liftEffect (Paste.filesOnly e)
    when only do
      fs <- liftEffect (Pictures.pastedFiles e)
      unless (null fs) do
        liftEffect (preventDefault e)
        addShots fs
  BoxOffer -> do
    on <- liftEffect MessageBox.offering
    H.modify_ _ { boxOffer = on }
  BoxMakeCode -> liftEffect MessageBox.makeCode
  BoxOfferClose -> liftEffect MessageBox.closeOffer
  BoxBroken -> do -- until the page is opened again; his setting stays as it was
    H.modify_ _ { richWorks = false, boxOffer = false }
    liftEffect MessageBox.refocus
  ChatDragOver e -> do
    has <- liftEffect (Pictures.dragHasFiles e)
    when has do
      liftEffect (preventDefault e)
      s <- H.get
      unless s.dropping (H.modify_ _ { dropping = true })
  ChatDragLeave e -> do -- only when the pointer leaves the pane itself, not when it crosses a bubble inside it
    out <- liftEffect (Pictures.leftPane e)
    when out (H.modify_ _ { dropping = false })
  ChatDrop e -> do
    has <- liftEffect (Pictures.dragHasFiles e)
    H.modify_ _ { dropping = false }
    when has do
      liftEffect (preventDefault e)
      fs <- liftEffect (Pictures.droppedFiles e)
      addShots fs
  PickShots e -> do
    fs <- liftEffect (Pictures.inputFiles e)
    addShots fs
  CopyText t e -> liftEffect (copyText t e) -- a draft's or code block's Copy: on the clipboard now, in the click's turn
  ShotLineGo -> do -- story #512: Chat, with nothing over it
    s <- H.get
    when s.settingsOpen settingsClosed
    when (isJust s.picViewer) (handleAction PicViewerClose)
    when (isJust s.diff) (handleAction DiffClose)
    H.modify_ \st -> (closePopovers st) { shotSaid = Nothing, settingsOpen = false, nameEdit = Nothing, profileForm = Nothing, removing = Nothing, watcherOpen = Nothing, watcherCard = Nothing, graphWide = Nothing, updateOpen = false, keysOpen = false, search = st.search { open = false } }
    when (chatAside s) (handleAction (ChatStarred false))
    selectPane Chat
    for_ (s.shotSaid >>= _.undo) \u -> liftEffect (focusById ("shot-open-" <> show u.n)) -- to-do #3266: on the picture, never in the box (a phone's keyboard)
  CaptureTap btn -> do -- story #512: the picture is taken now, before anything opens
    s <- H.get
    when (isJust s.captureWay && isNothing s.captureAsked && isNothing (Capture.tapRefusal s.capture)) case secretOf s of
      Just what | s.captureWay == Just Capture.AppTakes -> captureSay { text: "Not while " <> what <> " is showing", sent: false }
      _ -> do
        w <- liftEffect (window >>= Window.innerWidth)
        h <- liftEffect (window >>= Window.innerHeight)
        let rows = openRowsOf s
        seen <- liftEffect (Tab512.onScreen (map _.id rows))
        let here = map _.row (filter (\r -> r.id == "" || elem r.id seen) rows)
        captureAsk (fromMaybe Capture.AppTakes s.captureWay) { origin: originOf s { w, h, open: map _.word here }, about: Capture.aboutOf here, btn, note: "" }
  CaptureAskAgain -> do -- the browser's own picture, which asks him; the sheet goes first, so it is not in it
    s <- H.get
    for_ s.capture \c -> for_ s.captureFor \a -> when (captureOpen s && Capture.realOffered s.captureWay (secretOf s)) do
      captureDrop
      captureGrab a { note = c.note, about = c.about }
  CapturePicked e -> do
    fs <- liftEffect (Pictures.inputFiles e)
    s <- H.get
    for_ (head fs) \f -> for_ s.capture \c -> for_ s.captureFor \a -> when (captureOpen s) do
      if Pictures.fileIsPicture f then captureShow a { note = c.note, about = c.about } { got: Capture.Chosen, file: Just f, why: Nothing, hint: Nothing }
      else H.modify_ _ { capture = Just c { hint = Just "That file is not a picture. Choose a PNG or a JPEG." } }
  CaptureAboutOff -> do
    H.modify_ \st -> st { capture = map (_ { about = Nothing }) st.capture }
    liftEffect (focusById "capture-title") -- the button he pressed is gone
  NativeEvent e | Just r <- decodeCaptureEvent (Native.eventDetail e) -> do
    s <- H.get
    when (isJust s.captureAsked) $ for_ s.captureFor \a -> do -- an answer nobody waits for any more is dropped
      fs <- maybe (pure []) (\p -> liftEffect (Pictures.nativeFiles [ p ])) r
      case head fs of
        Nothing -> captureMissed
        Just f -> captureTaken a { got: Capture.ThisPage, file: Just f, why: Nothing, hint: Nothing }
  CaptureNote t -> do
    dictMoved InNote t
    H.modify_ (putWords InNote t)
  CaptureKey e -> do -- as the message box: Return sends with a mouse, and is a new line under a finger
    touch <- liftEffect touchKeyboard
    when (returnKey { key: KE.key e, shift: KE.shiftKey e, composing: KE.isComposing e, touch } == SendIt) do
      liftEffect (preventDefault (KE.toEvent e))
      handleAction CaptureSend
  CaptureUndo u -> do
    handleAction (RemoveShot u.n)
    now <- liftEffect nowMs
    H.modify_ _ { shotSaid = Just { text: "Screenshot taken off your message", go: false, quiet: true, undo: Nothing, at: now } }
    liftEffect (focusById u.btn) -- the button he pressed is gone
  CaptureCancel -> do
    s <- H.get
    when (captureOpen s) do
      if s.captureLeaving then handleAction CaptureKeep -- Escape, or a tap beside it, on the question: nothing is lost
      else if trim (wordsIn InNote s) == "" then handleAction CaptureThrow
      else do -- to-do #3292: words are never lost to one tap; the microphone goes off, and its last words still come in
        when (s.dictIn == InNote && (s.listening || gettingReady s)) (liftEffect (Native.post (dictationMessage "stop" "")))
        H.modify_ \st -> st { captureLeaving = true, sendWaiting = if st.dictIn == InNote then Nothing else st.sendWaiting }
        liftEffect (focusById "capture-keep")
  CaptureKeep -> do
    H.modify_ _ { captureLeaving = false }
    touch <- liftEffect (deviceKind >>= fingerTyping)
    liftEffect (focusById (if touch then "capture-title" else "capture-note"))
  CaptureThrow -> do
    s <- H.get
    when (captureOpen s) do
      captureDrop
      liftEffect (focusById (maybe "capture-btn" _.btn s.captureFor))
      H.modify_ _ { captureFor = Nothing }
  CaptureSend -> do -- to-do #3292: while the app listens too, as the message box's Send
    s <- H.get
    when (maybe false Capture.canGo s.capture && not s.captureLeaving) (sendFrom InNote CaptureSendNow)
  CaptureSendNow -> do
    H.modify_ \st -> st { sendWaiting = if st.dictIn == InNote then Nothing else st.sendWaiting }
    s <- H.get
    for_ s.capture \c -> when (Capture.canGo c) do
      H.modify_ \st -> st { capture = Just c { going = true, shot = c.shot { held = false } }, captureFor = Nothing, captureSaid = Nothing, dictIn = if st.dictIn == InNote then Nowhere else st.dictIn }
      captureLineShown
      captureGo c.shot.n
  CaptureRetry -> do
    s <- H.get
    case s.capture, uncons s.captureRefused of
      Just c, _ -> handleAction (RetryShot c.shot.n)
      Nothing, Just { head: x, tail } -> do
        now <- liftEffect nowMs
        st' <- H.modify \st -> st { captureRefused = tail, outboxKey = st.outboxKey + 1, outbox = st.outbox <> [ x.o { key = st.outboxKey + 1, at = now, tries = 0, nextAt = 0.0, error = Nothing, inFlight = false } ], sentPics = maybe st.sentPics (\p -> M.insert (st.outboxKey + 1) p st.sentPics) (M.lookup x.o.key st.sentPics) }
        saveOutbox st'
        flushOutbox
      _, _ -> pure unit
    captureLineShown
  CaptureDiscard -> do
    s <- H.get
    if isJust s.capture then captureDrop
    else do
      st' <- H.modify \st -> st { captureRefused = fromMaybe [] (A512.tail st.captureRefused) }
      saveOutbox st'
  CaptureChat -> do
    H.modify_ _ { captureSaid = Nothing }
    handleAction ShotLineGo
  RemoveShot n -> do
    s <- H.get
    do -- #1999: a message leaves the tray when it is queued, so the tray is always his to change
      for_ (find (\x -> x.n == n) s.shots) \sh -> for_ [ sh.url, sh.full ] \u -> when (u /= "") (dropImageUrl u)
      H.modify_ \st -> st { shots = filter (\x -> x.n /= n) st.shots, shotNote = Nothing, sendError = clearPictureFailed st.sendError, sendWhenUp = false } -- to-do #2270 review: a waiting send stops (his message may need it); story #277 review: a note about the tray is stale once he changes it
  ShotSent n f -> setShot n \sh -> if isJust sh.path || isJust sh.line || isJust sh.error then sh else sh { sent = f }
  -- to-do #2270: Try now (a try again that waits) or Try again (one that failed for good): upLoop sees it and goes
  RetryShots ns -> for_ ns (handleAction <<< RetryShot)
  RemoveShots ns -> for_ ns (handleAction <<< RemoveShot)
  RetryShot n -> do
    setShot n \sh -> if sh.again then sh { error = Nothing, retryAt = 0.0, sent = -1.0 } else sh
    H.modify_ \st -> st { sendError = clearPictureFailed st.sendError } -- the line about it is stale once he acts on it
  ChatScrolled -> do
    el <- H.getHTMLElementRef (H.RefLabel "chatlog")
    for_ el \h -> do
      st0 <- H.get
      atEnd <- liftEffect (chatAtEnd st0.atBottom (HTMLElement.toElement h)) -- to-do #1290: a small pull up stays put
      -- to-do #2726: just after the pill or Send the tap itself is not him leaving the end (the box and a line over it
      -- change the log's height then, and his own message was left below the fold); a real scroll still is
      now <- liftEffect nowMs
      his <- liftEffect (if now < st0.jumpAt + 1500.0 then userScrolling else userActed)
      -- to-do #2271: only his own scroll (a finger, a wheel, a held mouse, a key) takes the chat off its end. The log
      -- clamped while a picture swapped in (shorter, then taller before this event came) is not him, and is followed.
      let bottom = atEnd || (st0.atBottom && not his)
      up <- liftEffect (chatMovedUp (HTMLElement.toElement h))
      when (up && st0.barFromEnd) (H.modify_ _ { barFromEnd = false }) -- to-do #1338: he scrolled up with the bar open
      -- to-do #1013: a scroll event comes every frame of a drag or fling; the board is drawn again only when something
      -- changed (a redraw per frame kept the page busy under his finger).
      when (bottom /= st0.atBottom) do
        H.modify_ \st -> st { atBottom = bottom, searchBack = st.searchBack && not bottom, pics = if bottom && his && now >= st.jumpAt + 1500.0 {- not the jump itself: a key pressed on the quote is still his then -} then st.pics { back = Pics.atEnd st.pics.back } else st.pics }
      lookNew
  OlderThread -> do
    -- story #213: the bridge's older page first (it reads on into its archive, so a device that never saw a row gets
    -- it, and it is kept here too); when the bridge has nothing older or cannot be reached, this device's own. The time
    -- is the oldest row's + 1 ms (rows of one ms are not skipped; mergeRows shows each once).
    s <- H.get
    fb <- chatFromBottom -- the rows he was reading stay where they are on screen; the older ones go in above them
    for_ (oldestT s.rows) \t -> do
      r <- getJson ("../v1/board/thread?before=" <> show (t + 1.0))
      let shown = map rowKey s.rows
      let fresh th = filter (\x -> not (elem (rowKey x) shown)) th.rows.items
      let served = either (const Nothing) decodeThread r
      case r, served of
        Right j, Just th | not (null (fresh th)) -> do
          liftEffect (History.add j)
          H.modify_ \st -> st { rows = mergeRows st.rows th.rows.items, threadMore = th.more }
          for_ fb restoreChat
        _, _ -> do
          local <- liftAff (History.older (t + 1.0))
          case decodeThread local of
            Just lt | not (null (fresh lt)) -> do
              H.modify_ \st -> st { rows = mergeRows st.rows lt.rows.items, threadMore = lt.more || maybe false _.more served }
              for_ fb restoreChat
            _ -> case r of
              Left e -> failed e
              Right _ -> H.modify_ _ { threadMore = false }
  ToBottom -> do
    H.modify_ \st -> st { pics = st.pics { back = Pics.NoBack } } -- story #592: he is done with that message
    goEnd
  ToFirstNew -> do
    H.modify_ \st -> st { pics = st.pics { back = Pics.NoBack } }
    goFirst
  UnreadSeen ids -> do
    s <- H.modify \st -> st { unreadSeen = nub (st.unreadSeen <> ids) }
    let to = Unread.advance s.seenNoteT s.unreadSeen (shownRows s)
    markTo (if narrowed s && null (Unread.unread to (shownRows s)) then max to (newestNoteT s.rows) else to)
  ToggleKeys -> do -- to-do #2198: open, the focus on its Close; closed, back on "?"
    s <- H.modify \st -> (if st.keysOpen then st else closePopovers st) { keysOpen = not st.keysOpen, settingsOpen = false, nameEdit = Nothing }
    liftEffect (if s.keysOpen then focusNoScroll "keys-close" else focusById "keys-btn") -- UI review: the sheet opens at its top, not scrolled to Close
  TokenInput t -> H.modify_ _ { tokenDraft = t }
  TokenKey e -> when (KE.key e == "Enter") (handleAction SaveToken)
  SaveToken -> do
    s <- H.get
    let t = trim s.tokenDraft
    unless (t == "") do
      liftEffect (Ref.write t s.tokenRef)
      liftEffect (Prefs.set "token" t)
      H.modify_ _ { problem = Nothing, tokenDraft = "", lastRound = 0.0, failures = 0 }
      applyWidths -- the lanes are drawn anew now the form is gone (#2021): their widths with them
      picsBack
      handleAction RefreshNow
  TickTodo id done -> tick id done
  TickStep id n done -> do
    s <- H.get
    let v = trim (fromMaybe "" (M.lookup (show id <> ":" <> show n) s.stepDrafts))
    tickStep id n done (if v == "" then Nothing else Just v)
  PickStep id n v -> tickStep id n true (Just v)
  PassBack id -> passBack id
  StaleDo id row what span -> unless (what == "notbefore" && span == "") (staleDo id row what span)
  StepDraft id n v -> H.modify_ \st -> st { stepDrafts = M.insert (show id <> ":" <> show n) v st.stepDrafts }
  StepCommit id n v -> do
    H.modify_ \st -> st { stepDrafts = M.insert (show id <> ":" <> show n) v st.stepDrafts }
    unless (trim v == "") (tickStep id n true (Just (trim v)))
  DismissTodo id -> dismiss id
  LaterTodo id park -> do
    at <- liftEffect nowMs
    s <- H.get
    H.modify_ _ { rowMoveAt = at }
    when (at - s.rowMoveAt >= 400.0) do -- the UI review: the row goes, the next slides under the finger, and a double press (or a held Enter) moved it too
      r <- moveLater [ id ] park false
      unless (null r.moved) do
        now <- liftEffect nowMs
        let home = if (find (\t -> t.id == id) s.todos >>= _.later <#> _.for) == Just "claude" then "Claude's work" else "Needs you"
        let one = { ids: [ id ], total: 1, park, text: TH.movedOne park id home, at: now }
        H.modify_ _ { undo = Nothing, rowNote = Nothing, moveShownAt = now, moveUndo = Just (maybe one (_ { at = now }) (s.moveUndo >>= TH.movedAgain park id)) }
        liftEffect (focusById "move-undo")
  LaterGroup ids park -> do -- to-do #2133: how many moved, with an Undo for exactly those
    H.modify_ _ { undo = Nothing, moveUndo = Nothing, rowNote = Nothing }
    r <- moveLater ids park true
    let text = TH.movedWords { park, moved: length r.moved, left: length ids - length r.moved, why: errorText <$> r.err }
    now <- liftEffect nowMs
    H.modify_ \st ->
      if not (null r.moved) then st { moveShownAt = now, moveUndo = Just { ids: r.moved, total: length r.moved, park, text, at: now } }
      else if isNothing r.err then st { rowNote = Just { text, at: st.now } }
      else st
    liftEffect (focusById "move-undo") -- the button he pressed is gone: the keyboard goes on from Undo
  GroupDraft id v -> H.modify_ \st -> st { stepDrafts = M.insert ("group:" <> show id) v st.stepDrafts }
  GroupTodo id g -> setGroup id g
  GroupKey id e -> when (KE.key e == "Enter") do
    s <- H.get
    let v = trim (fromMaybe "" (M.lookup ("group:" <> show id) s.stepDrafts))
    for_ (find (\t -> t.id == id) s.todos) \t -> unless (v == "" || Just v == t.group) (setGroup id v)
  RepeatTodo id "drop-ask" -> H.modify_ _ { dropAsk = Just id }
  RepeatTodo _ "drop-cancel" -> H.modify_ _ { dropAsk = Nothing }
  RepeatTodo id what -> H.modify_ (_ { dropAsk = Nothing }) *> repeatRow id what
  SeenTodo id -> markTodosSeen [ id ] (\_ -> seenTodo id)
  PriorityTodo id p -> setPriority id p
  SeenAll ids -> markTodosSeen ids seenTodos
  ReactMenu id -> do
    H.modify_ \st -> st { reactOpen = if st.reactOpen == Just id then Nothing else Just id }
    showBar id
  React id e -> react id e
  StarMsg key on -> star key on
  ChatStarred on -> do
    H.modify_ \st -> st { starredOpen = on, reactOpen = Nothing, pics = st.pics { open = false, back = Pics.NoBack } }
    if on then loadStars else backToPlace -- to-do #2291 UI review: All again is where he was in the chat
  StarJump key -> starJump key
  PicsOpen -> picsOpen
  PicsWho w -> do
    H.modify_ \st -> st { pics = st.pics { who = if w == "mine" then Pics.Mine else if w == "theirs" then Pics.Theirs else Pics.Everyone } }
    liftEffect PicGrid.top
    picsLook
  PicsQuery q -> do
    H.modify_ \st -> st { pics = st.pics { query = q } }
    liftEffect PicGrid.top
    when (q == "") (liftEffect (focusNoScroll "pics-search")) -- the Clear button he pressed is gone
    picsLook
  PicsLook -> picsLook
  PicsRetry -> do
    loaded <- H.gets _.pics.loaded
    picsPage (not loaded)
    picsLook
  PicsTap uid -> picsTap uid
  PicsShow -> picsShow
  ShowInChat id key -> showInChat id key
  QuoteShow key tid -> quoteShow key tid
  ReplyShow -> replyShow
  PlaceBack -> backFromJump
  ReplyHold on -> do
    now <- liftEffect nowMs
    H.modify_ \st -> st { stays = map (\x -> x { held = on, at = now <$ x.at }) st.stays }
  BackGone -> do
    on <- liftEffect focusedTestId
    H.modify_ \st -> st { pics = st.pics { back = Pics.NoBack }, lanesWas = Nothing }
    when (on == "ai.chat.back.gone") (liftEffect (focusTestId "ai.chat.composer")) -- by keyboard: its button is gone
  BackToTodo id -> do
    s0 <- H.get
    H.modify_ \st -> st { pics = st.pics { back = Pics.NoBack }, lanesWas = Nothing }
    for_ s0.lanesWas \w -> do
      H.modify_ _ { dock = w.dock }
      setLayout true (const w.layout)
    searchPick ("todo:" <> show id) -- its row opened, its tab and folds with it, or a line that it is gone
  SearchOpen -> do -- story #326: the last search stays in the box and is asked again
    H.modify_ \st -> (closePopovers st) { search = st.search { open = true }, keysOpen = false, settingsOpen = false, nameEdit = Nothing }
    liftEffect Search.selectBox -- UI review: the old words selected, so typing replaces them
    -- code review: the kept words are asked again (the old answer would miss what came since); "Searching…" meanwhile
    s <- H.modify \st -> st { search = st.search { seq = st.search.seq + 1, asked = "", sel = 0 } }
    when (SCU.length (trim s.search.query) >= Search.minChars) (searchRun s.search.seq)
  SearchClose -> do
    H.modify_ \st -> st { search = st.search { open = false } }
    liftEffect (focusById "search-btn") -- UI review: the focus goes back to the button
  SearchInput q -> do
    s <- H.modify \st -> st { search = st.search { query = q, seq = st.search.seq + 1, error = Nothing, sel = 0 } }
    when (SCU.length (trim q) >= Search.minChars) do
      liftAff (delay (Milliseconds 250.0)) -- one fetch after the typing pauses
      handleAction (SearchRun s.search.seq)
  SearchRun n -> searchRun n
  SearchKey e -> searchKey e
  SearchPick k -> searchPick k
  FixAsk id -> H.modify_ \st -> if elem id st.fixSending then st else st { fixing = Just id, fixError = fixErrorCleared id st.fixError }
  FixCancel -> H.modify_ _ { fixing = Nothing }
  FixSend id -> do -- #2006: one normal chat message through the board's keyed send (text only), never by itself
    s <- H.get
    when (fixSendOk s.fixing s.fixSending id) do -- once: the question is closed and the row marked before the POST leaves
      H.modify_ \st -> st { fixing = Nothing, fixSending = st.fixSending <> [ id ] }
      for_ (find (\c -> c.id == id) s.changes >>= _.fix) \m -> do
        r <- sendMessage m
        case r of
          Right _ -> do
            H.modify_ \st -> st { fixSent = filter (\x -> x.id /= id) st.fixSent <> [ { id, msg: m } ], fixError = fixErrorCleared id st.fixError }
            round [ PollThread ]
          Left e -> do
            H.modify_ _ { fixError = Just { id, text: errorText e } }
            when (e == StaleKey) staleKey
      H.modify_ \st -> st { fixSending = filter (_ /= id) st.fixSending }
  StopAsk id -> do
    H.modify_ \st -> if elem id st.wrongSending then st else st { stopAsk = Just id, wrongAsk = Nothing, wrongNote = Nothing }
    -- (UI review) the question in view, the focus on its Cancel; Cancel hands it back to Stop
    liftEffect (focusTestId ("ai.agents.stop.cancel." <> id))
    liftEffect (revealWorkRow ("ai.agents.stop.ask." <> id))
  StopCancel -> do
    s <- H.get
    H.modify_ _ { stopAsk = Nothing }
    for_ s.stopAsk \id -> liftEffect (focusTestId ("ai.agents.stop." <> id))
  StopSend id -> do -- once, and only after "Stop it": the question closes and the row is marked before the POST leaves
    s <- H.get
    when (s.stopAsk == Just id && not (elem id s.wrongSending)) do
      H.modify_ \st -> st { stopAsk = Nothing, wrongSending = st.wrongSending <> [ id ] }
      r <- maybe (stopOrphan id) (stopProcesses <<< stopIds s.processes) (stopKeyOf id) -- a line of the Processes list (story #569): the bridge ends all of it; an orphaned job: the bridge ends it; an agent (story #151): the bridge asks the main session
      case r of
        Right j -> do
          let asked = isJust (toObject j >>= O.lookup "queued")
          H.modify_ _ { wrongNote = Just { id, text: if asked then "Asked Claude to stop it." else maybe "Stopped." (stoppedText { stories: maybe [] _.stories s.plan.page, todos: s.todos } s.processes) (stopKeyOf id) } }
          round (if isJust (stopKeyOf id) then [ PollProcesses ] else [ PollAgents ])
        Left Missing | isJust (stopKeyOf id) -> do
          H.modify_ _ { wrongNote = Just { id, text: "It had already ended." } }
          round [ PollProcesses ]
        Left e -> do
          H.modify_ _ { wrongNote = Just { id, text: "Not stopped: " <> errorText e } }
          when (e == StaleKey) staleKey
      H.modify_ \st -> st { wrongSending = filter (_ /= id) st.wrongSending }
  ResumeSend id -> do -- once: the row reads "Resuming..." before the POST leaves
    s <- H.get
    when (not (elem id s.resumeSending)) do
      H.modify_ \st -> st { resumeSending = st.resumeSending <> [ id ], stopAsk = Nothing, wrongNote = Nothing }
      r <- resumeAgent id
      case r of
        Right _ -> do
          H.modify_ _ { wrongNote = Just { id, text: "Asked Claude to resume it." } }
          round [ PollAgents ]
        Left e -> do
          H.modify_ _ { wrongNote = Just { id, text: "Not resumed: " <> errorText e } }
          when (e == StaleKey) staleKey
      H.modify_ \st -> st { resumeSending = filter (_ /= id) st.resumeSending }
  OutputShow id -> do -- story #306: read now, only on his tap; a Refresh keeps the last answer on screen until the new one comes
    s <- H.get
    let
      prev = case M.lookup id s.outputs of
        Just (OutputShown o) -> Just o
        Just (OutputLoading o) -> o
        Just (OutputFailed _ o) -> o
        Nothing -> Nothing
    when (not (isLoading (M.lookup id s.outputs))) do
      H.modify_ \st -> st { outputs = M.insert id (OutputLoading prev) st.outputs }
      r <- agentOutput id
      let
        v = case r of
          Right j -> maybe (OutputFailed outputFail prev) OutputShown (decodeAgentOutput j)
          Left _ -> OutputFailed outputFail prev
      H.modify_ \st -> if M.member id st.outputs then st { outputs = M.insert id v st.outputs } else st -- hidden meanwhile: stays hidden
      case r of
        Left StaleKey -> staleKey
        _ -> pure unit
  OutputHide id -> H.modify_ \st -> st { outputs = M.delete id st.outputs }
  -- story #322: Changes. Read only on the tap; the comments stay per row (diffDrafts) until Send or Discard
  DiffOpen t -> do
    H.modify_ _ { diff = Just { target: t, list: Reading, file: Nothing, editing: Nothing, sending: false, sent: 0, error: Nothing, discardAsk: false, deleteAsk: Nothing } }
    r <- getJson (diffQuery t Nothing)
    let v = either (NotRead <<< diffError) (\j -> maybe (NotRead "the bridge's answer was not understood") Got (decodeDiffList j)) r
    H.modify_ \st -> st { diff = map (\d -> if diffKey d.target == diffKey t then d { list = v } else d) st.diff }
    when (r == Left StaleKey) staleKey
  DiffClose -> H.modify_ \st -> (keepDiffBox st) { diff = Nothing } -- what was typed in an open box stays with the row
  DiffPick path -> do
    H.modify_ keepDiffBox
    s <- H.get
    for_ s.diff \d -> do
      H.modify_ _ { diff = Just d { file = Just { path, view: Reading }, editing = Nothing } }
      r <- getJson (diffQuery d.target (Just path))
      let v = either (NotRead <<< diffError) (\j -> maybe (NotRead "the bridge's answer was not understood") Got (decodeDiffFile j)) r
      H.modify_ \st -> st { diff = map (\x -> if diffKey x.target == diffKey d.target && map _.path x.file == Just path then x { file = Just { path, view: v } } else x) st.diff }
      liftEffect (scrollTopSel ".diff-sheet .sheet-body")
  DiffBack -> H.modify_ \st -> let k = keepDiffBox st in k { diff = map (_ { file = Nothing, editing = Nothing }) k.diff }
  DiffEdit a -> (*>)
    ( H.modify_ \st ->
        let
          k = if map (anchorKey <<< _.anchor) (st.diff >>= _.editing) == Just (anchorKey a) then st else keepDiffBox st -- a tap on another line keeps what was typed in the open box
        in
          k { diff = map (\d -> d { editing = Just { anchor: a, text: maybe "" _.text (commentFor (anchorKey a) (diffComments k d.target)) }, discardAsk = false, deleteAsk = Nothing }) k.diff }
    )
    (liftEffect (focusById "diff-input")) -- the box takes the focus (iOS ignores autofocus on an inserted field)
  DiffEditInput t -> H.modify_ \st -> st { diff = map (\d -> d { editing = map (_ { text = t }) d.editing }) st.diff }
  DiffEditCancel -> H.modify_ \st -> st { diff = map (_ { editing = Nothing }) st.diff }
  DiffEditSave -> do
    s0 <- H.get
    let saved = s0.diff >>= _.editing <#> (anchorKey <<< _.anchor)
    H.modify_ \st -> case st.diff of
      Just d | Just e <- d.editing, canSave d.target e.anchor e.text (diffComments st d.target) ->
        st { diff = Just d { editing = Nothing, sent = 0, error = Nothing }, diffDrafts = M.insert (diffKey d.target) (saveComment e.anchor e.text (diffComments st d.target)) st.diffDrafts }
      _ -> st
    for_ saved \k -> liftEffect (focusById ("diff-edit:" <> k)) -- the focus stays on what was just saved (its Edit), never on its Delete
  DiffDelete k -> H.modify_ \st -> st { diff = map (_ { deleteAsk = Just k, discardAsk = false }) st.diff }
  DiffDeleteAnswer yes -> H.modify_ \st -> case st.diff of
    Just d | Just k <- d.deleteAsk ->
      st { diff = Just d { deleteAsk = Nothing }, diffDrafts = if yes then M.insert (diffKey d.target) (dropComment k (diffComments st d.target)) st.diffDrafts else st.diffDrafts }
    _ -> st
  DiffToChat -> do
    H.modify_ \st -> (keepDiffBox st) { diff = Nothing }
    handleAction (SelectPane Chat)
  DiffDiscardAsk b -> H.modify_ \st -> st { diff = map (_ { discardAsk = b }) st.diff }
  DiffDiscard -> H.modify_ \st -> case st.diff of
    Just d -> st { diff = Just d { discardAsk = false, editing = Nothing, error = Nothing }, diffDrafts = M.delete (diffKey d.target) st.diffDrafts }
    Nothing -> st
  DiffSend -> do
    H.modify_ keepDiffBox -- a box still open goes with them
    s <- H.get
    for_ s.diff \d -> do
      let
        cs = diffComments s d.target
        key = diffKey d.target
        same x = diffKey x.target == key -- the sheet may have closed, or another row's opened, while it was sent
      when (not d.sending && not (null cs)) do
        H.modify_ _ { diff = Just d { sending = true, error = Nothing, editing = Nothing } }
        r <- sendMessage (reviewMessage d.target cs)
        case r of
          Right _ -> H.modify_ \st -> st
            { diff = map (\x -> if same x then x { sending = false, sent = length cs } else x) st.diff
            , diffDrafts = M.insert key (filter (\c -> not (elem (commentKey c) (map commentKey cs)) || c.text /= maybe "" _.text (commentFor (commentKey c) cs)) (fromMaybe [] (M.lookup key st.diffDrafts))) st.diffDrafts -- only what went: a comment saved meanwhile stays
            }
          Left e -> do
            H.modify_ \st -> st { diff = map (\x -> if same x then x { sending = false, error = Just (errorText e) } else x) st.diff }
            when (e == StaleKey) staleKey
  AskRow id -> do -- story #170: once; the button reads "❓ Sent" before the POST leaves, and stays so while the bridge keeps asked.at
    s <- H.get
    when (not (elem id s.askSending)) do
      H.modify_ \st -> st { askSending = st.askSending <> [ id ], askNote = Nothing }
      r <- askRow id
      case r of
        Right _ -> round [ PollAgents ]
        Left e -> do
          -- to-do #2017: through the relay too it goes to the bridge (Link.js passes POST /v1/agents/<id>/react)
          H.modify_ _ { askNote = Just { id, text: "Not sent: " <> errorText e } }
          when (e == StaleKey) staleKey
      H.modify_ \st -> st { askSending = filter (_ /= id) st.askSending } -- after the poll: the row's own asked.at says "sent" from here
  WrongAsk id -> H.modify_ \st -> if elem id st.wrongSending then st else st { wrongAsk = Just id, stopAsk = Nothing, wrongNote = Nothing }
  WrongCancel -> H.modify_ _ { wrongAsk = Nothing }
  WrongSend id -> do -- once: the question closes and the row is marked before the POST leaves
    s <- H.get
    when (s.wrongAsk == Just id && not (elem id s.wrongSending)) do
      H.modify_ \st -> st { wrongAsk = Nothing, wrongSending = st.wrongSending <> [ id ] }
      r <- reportWrong id
      case r of
        Right _ -> do
          H.modify_ _ { wrongNote = Just { id, text: "Closed. Filed a to-do for Claude to check it." } }
          round [ PollAgents, PollTodos ]
        Left e -> do
          H.modify_ _ { wrongNote = Just { id, text: "Not sent: " <> errorText e } }
          when (e == StaleKey) staleKey
      H.modify_ \st -> st { wrongSending = filter (_ /= id) st.wrongSending }
  LongPress id -> do -- to-do #1257: Utils.Dom.watchLongPress timed it (a scroll or a lift dropped it there)
    H.modify_ _ { reactOpen = Just id }
    showBar id
  UndoMove -> do
    s <- H.get
    pressed <- liftEffect nowMs
    when (pressed - s.moveShownAt >= 400.0) $ for_ s.moveUndo \u -> do
      H.modify_ _ { moveUndo = Nothing }
      r <- case TH.undoRows u s.todos of
        [] -> pure { moved: [], err: Nothing }
        ids -> moveLater ids (not u.park) true
      H.modify_ \st ->
        if null r.moved && isJust r.err then st { moveUndo = Just (u { at = st.now }) } -- not sent: the reason shows first (8 s), then Undo again
        else st { rowNote = Just { text: TH.undoneWords u (length r.moved), at: st.now } }
  UndoTick -> do
    s <- H.get
    for_ s.undo \u -> do
      H.modify_ _ { undo = Nothing }
      tick u.id (not u.done)
      H.modify_ _ { undo = Nothing }
  UndoHeld id -> do -- to-do #2475: the hold stays until the bridge has put the row back, so the card never leaves his pointer
    s <- H.get
    for_ (find (\h -> h.id == id) s.holds) \h -> for_ (find (\t -> t.id == id) s.todos) \t -> do
      focused <- liftEffect focusedTestId
      if t.done /= h.wasDone then tick id h.wasDone else for_ h.step \n -> tickStep id n false Nothing
      -- the keyboard pressed Undo, which is gone: the focus goes to the box that was un-ticked (never to whatever row the redraw put there)
      when (focused == "ai.todos.finished.undo." <> show id) (liftEffect (refocusTestId (maybe ("ai.todos.done." <> show id) (\n -> "ai.todos.steptick." <> show id <> "." <> show n) h.step)))
      H.modify_ \st -> st { undo = Nothing, holds = filter (\x -> x.id /= id || any (\r -> r.id == id && tabOf r /= x.from) st.todos) st.holds } -- refused: still held
  ToggleAgent id -> do
    -- on Now "Expand all" opens every agent on a line (WorkRows.leadIds); a Finished card only by its own tap
    H.modify_ \st -> st { openAgents = WorkRows.toggleAgent (if st.agentsTab == "finished" then [] else WorkRows.leadIds (workLines st).work) id st.openAgents, cursor = Just ("agent:" <> id) }
    loadImages
    liftEffect (revealWorkRow ("ai.agents.row." <> id))
  ShowCards -> do -- a chip-like show: Chat comes on screen (the last place when not all fit)
    H.modify_ closePopovers -- to-do #2198 (UI review): an open popover does not stay over the chat
    showChat
  MicToggle place -> do
    s <- H.get
    when (s.native && s.speak && not (dictElsewhere place s)) do
      H.modify_ _ { voiceNote = Nothing }
      if s.listening then liftEffect (Native.post (dictationMessage "stop" "")) else startSpeak place
  NativeEvent e | Just a <- decodeAttachEvent (Native.eventDetail e) -> do -- the app's attach menu: as if picked here
    fs <- liftEffect (Pictures.nativeFiles a.pictures)
    docs <- liftEffect (Pictures.nativeDocs (map (\d -> { name: d.name, base64: d.base64 }) (filter (not <<< _.tooBig) a.files)))
    addShots (fs <> docs)
    for_ (filter _.tooBig a.files) \d -> addTooBig { name: d.name, size: d.size }
  NativeEvent e | Just p <- decodeScreenshotEvent (Native.eventDetail e) -> do -- story #512: his screenshot buttons, on any screen
    s <- H.get
    unless (unpaired s.shell) do -- no Mac yet: no Chat to put it in
      now <- liftEffect nowMs
      let
        seen = chatSeenOf s
        v = Capture.verdict { secret: secretOf s, room: room s.shots, chatSeen: seen }
      fs <- if v.take then liftEffect (Pictures.nativeFiles [ p ]) else pure []
      for_ fs (addPictureFrom (Just (Capture.placeOf (lookOf s))))
      when v.full (H.modify_ _ { shotNote = Just { text: tooMany 0, at: now } })
      unless (v.take && null fs) do
        H.modify_ _ { shotSaid = v.line <#> \l -> { text: l.text, go: l.go, quiet: false, undo: Nothing, at: now } }
        liftEffect (placeQuiet "shot-said")
  NativeEvent e | Just r <- decodeRoadEvent (Native.eventDetail e) -> do -- msg #750: the header's label
    was <- H.gets _.road
    H.modify_ _ { road = Just r }
    when (maybe false (\w -> w.road /= r.road || w.host /= r.host) was) picsBack -- to-do #3784: another road to the Mac
  NativeEvent e | Just a <- decodeApprovalEvent (Native.eventDetail e) -> do -- to-do #3653
    now <- liftEffect nowMs
    H.modify_ _ { approval = Just { text: a.text, at: now, wait: false } }
    when a.ok do
      H.modify_ \st -> st { qPickError = Nothing, tabsError = Nothing, rowNote = Nothing, transcript = st.transcript { note = Nothing } } -- what was refused for this is said no more
      round [ PollStatus ]
  NativeEvent e | Just c <- decodeCardsEvent (Native.eventDetail e) -> H.modify_ _ { cardsAt = c } -- to-do #3071
  NativeEvent e | Just sh <- decodeShellEvent (Native.eventDetail e) -> do -- to-do #352: the app's profiles and switches
    liftEffect (Kept.prune (Native.eventDetail e)) -- to-do #766: nothing stays kept of a profile that is gone
    liftEffect (Kept.pruneKeys (Native.eventDetail e) >>= History.prune) -- story #213: nor its chat history
    -- to-do #760: the app's own Text size wins (it seeds a new page, and follows the app's picker); an app that has
    -- none yet is told this page's, so the two stay in step
    had <- H.gets _.shell.textSize
    case sh.textSize, had of
      Just t, _ | Just t /= had -> liftEffect (TextSize.apply t *> TextSize.save t)
      Nothing, Just t -> liftEffect (Native.post (textSizeMessage t))
      _, _ -> pure unit
    -- the sheet of a pairing stays open while it waits and when it fails (its words show there); it closes when it pairs
    wasPairing <- H.gets _.shell.pairing
    H.modify_ \st -> st { shell = sh { textSize = sh.textSize <|> had }, profileForm = if wasPairing && not sh.pairing && not sh.failed then Nothing else if not wasPairing && sh.paste && (sh.pairing || sh.failed) && isNothing st.profileForm then Just (maybe ConnectionSettings.addForm (\r -> ConnectionSettings.addForm { name = r.name, url = r.url, pairing = r.pairing }) sh.resume) else st.profileForm } -- a pairing resumed after the page reloaded gets its sheet back
  NativeEvent e | Just a <- decodeAdminEvent (Native.eventDetail e) -> do -- a signed Bridge change came back
    H.modify_ \st -> st { bridgeError = a.error, bridgeUrl = if isNothing a.error then Nothing else st.bridgeUrl, bridgeRestarting = if a.restarting then Just st.now else st.bridgeRestarting }
    handleAction BridgeLoad
    round [ PollStatus ]
  NativeEvent e | Just h <- decodeHandsFreeEvent (Native.eventDetail e) -> handsFree case h of -- story #323
    HFHeard t -> HF.Heard t
    HFSilence -> HF.Silence
    HFSpoke id -> HF.Spoke id
    HFBargeIn -> HF.BargeIn
    HFEnded why -> HF.NativeEnded why
    HFStage w -> HF.Stage w
  NativeEvent e -> for_ (decodeNativeEvent (Native.eventDetail e)) \d -> do
    s <- H.get
    -- story #281: one state change (one redraw) per event, the app's words with it
    let words = dictatedDraft { draft: wordsIn s.dictIn s, dictated: s.dictated } { was: d.was, text: d.text }
    H.put (maybe identity (putWords s.dictIn) words s { listening = d.listening, starting = d.starting, refining = d.refining, dictNote = d.note, micPending = Nothing, dictated = maybe s.dictated Just words })
    for_ words \t -> case s.dictIn of
      InBox -> liftEffect (Prefs.set "draft" t)
      InNote -> liftEffect (boxToEnd "capture-note") -- the newest words stay in view
      Nowhere -> pure unit
    when (isJust s.sendWaiting && not d.listening && not d.refining) sendHeld
    -- story #323: hands-free's dictation fills the box as Speak's does; the loop hears of words in it, and of a refusal
    when (HF.active s.handsFree) do
      st <- H.get
      handsFree (HF.Words (trim st.draft /= ""))
      when (d.note /= "") (handsFree (HF.NativeEnded d.note))
  HandsFreeToggle -> do
    s <- H.get
    if HF.active s.handsFree then handsFree HF.SwitchOff
    else when s.hfOffered do
      if hfCanStart s then handsFree (HF.SwitchOn { cards: openCards s, holds: openHolds s, newestNoteT: foldl max 0.0 (map rowT s.rows) })
      -- to-do #3256 UI review: a finger sees no tooltip, so a tap that cannot turn it on says why, in its line, for a few seconds
      else do
        now <- liftEffect nowMs
        H.modify_ _ { handsFree = HF.idle { phase = HF.Stopped (maybe "" _.why (hfRow s)), since = now } }
      unless s.hfTicking do
        H.modify_ _ { hfTicking = true }
        void $ H.fork hfClock
  HandsFreeTouch what -> do
    s <- H.get
    when (HF.active s.handsFree) case what of
      "switch" -> pure unit -- the switch's own click turns it off
      "key" -> handsFree HF.Key
      _ -> handsFree HF.Tap
  HandsFreeDismiss -> handsFree HF.Dismiss
  HandsFreeTick -> do
    s <- H.get
    -- Chat off the screen, Settings or Starred over it: as if the app had left
    if HF.active s.handsFree && (not (chatOn s) || s.settingsOpen || chatAside s) then handsFree (HF.Hidden "Chat left the screen")
    else do
      handsFree HF.Tick
      st <- H.get
      when (HF.active st.handsFree) do
        handsFree (HF.Holds (openHolds st))
        handsFree (HF.Cards (openCards st))
        st' <- H.get
        handsFree (HF.Notes st'.rows)
  AppCards -> do
    s <- H.get
    when s.native (liftEffect (Native.post cardsMessage))
  HoldLeave id -> do -- to-do #3071: the app puts it away and says so (cardsAt.left)
    s <- H.get
    when (s.native && any (\h -> h.id == id && holdHere s.cardsAt s.now h /= CanAnswer) (openHolds s)) (liftEffect (Native.post (leaveCardMessage id)))
  AppAttach -> do
    s <- H.get
    when (s.native && s.attachMenu) $
      if room s.shots > 0 then liftEffect (Native.post attachMessage)
      else H.modify_ _ { shotNote = Just { text: tooMany 0, at: s.now } }
  CardPick id qi label -> withCard id \c -> do
    s <- H.get
    now <- liftEffect nowMs
    -- a one-tap card that has just appeared ignores the click (it was aimed at what was there before)
    unless (answersOnTap c && not (armed now s.drawnAt id)) do
      let pk = toggle c qi label (fromMaybe emptyPick (M.lookup id s.picks))
      H.modify_ _ { picks = M.insert id pk s.picks, cardError = Nothing }
      when (answersOnTap c) (answer c (answers c pk))
  CardOther id qi -> withCard id \c -> do
    H.modify_ \st -> st { picks = M.insert id (openOther c qi (fromMaybe emptyPick (M.lookup id st.picks))) st.picks }
    liftEffect (revealOther (ChatPanel.otherId id qi))
  CardOtherInput id qi t -> withCard id \c -> H.modify_ \st -> st { picks = M.insert id (typeOther c qi t (fromMaybe emptyPick (M.lookup id st.picks))) st.picks }
  CardSend id -> withCard id \c -> do
    s <- H.get
    answer c (answers c (fromMaybe emptyPick (M.lookup id s.picks)))
  PhonePair -> do
    r <- phonePair
    case r <#> decodeQr of
      Right (Just q) -> H.modify_ _ { phoneQr = Just q, phoneError = Nothing }
      Right Nothing -> H.modify_ _ { phoneError = Just "the bridge's pairing code was not understood" }
      Left e -> H.modify_ _ { phoneError = Just (errorText e) }
    round [ PollStatus ]
  PhoneForget id -> do
    nat <- H.gets _.native
    if nat then liftEffect (Native.post (adminMessage "forget" { key: "", value: Nothing, id })) -- the app signs it (Face ID)
    else do
      r <- phoneForget id
      H.modify_ _ { phoneQr = Nothing, phoneError = either (Just <<< errorText) (const Nothing) r }
      round [ PollStatus ]
  PhoneHideQr -> H.modify_ _ { phoneQr = Nothing }
  -- to-do #761: one tab at a time; the picked one is kept on this device, and the forms a tab left open close
  SettingsTabPick t -> do
    liftEffect (Prefs.set SettingsTab.prefKey (SettingsTab.key t))
    H.modify_ _ { settingsTab = t, profileForm = Nothing, removing = Nothing, watcherOpen = Nothing }
  -- Settings on one tab (the header's connection chip, a notice, #/settings): open it there, the kept tab untouched
  SettingsShow t -> do
    open <- H.gets _.settingsOpen
    unless open (handleAction ToggleSettings)
    H.modify_ _ { settingsTab = t }
  ToggleSettings -> do
    open <- H.gets (not <<< _.settingsOpen)
    -- story #250: a device paired with no Mac has nothing behind Settings (a board of a bridge that is not there): it
    -- stays open, on Connection, until a profile is in use (Close is not drawn; Escape and Android's Back do nothing)
    stay <- H.gets \st -> st.settingsOpen && unpaired st.shell
    unless stay do
      H.modify_ _ { nameEdit = Nothing, originsError = Nothing }
      savedTab <- liftEffect (Prefs.get SettingsTab.prefKey) -- the gear opens on the tab picked last (General the first time)
      H.modify_ \st -> (if open then closePopovers st else st) { settingsOpen = open, keysOpen = false, profileForm = Nothing, removing = Nothing, watcherOpen = Nothing, settingsTab = if open then fromMaybe SettingsTab.General (savedTab >>= SettingsTab.fromKey) else st.settingsTab }
      liftEffect (focusById (if open then "settings-close" else "settings-btn"))
      when open (liftAff History.line >>= \l -> H.modify_ _ { historyLine = l }) -- story #213
      when open (transcriptLine Nothing) -- story #152
      when open (handleAction BridgeLoad *> handleAction WatchersLoad *> handleAction AddonsLoad *> handleAction (TokensLoad false))
      unless open settingsClosed
  -- story #152: GET /v1/board/transcript after this device's mark; the file handed over (the app's share sheet, the
  -- browser's, or a download); the mark moves only once it was, so a cancelled share skips nothing
  SaveTranscript whole -> do
    busy <- H.gets _.transcript.busy
    unless busy do
      H.modify_ \st -> st { transcript = st.transcript { busy = true, note = Nothing } }
      key <- liftEffect Kept.bridge
      m0 <- liftEffect (Transcript.mark key)
      let m = if whole then m0 { after = "" } else m0 -- the whole conversation: from the start, and the mark ends where it does
      z <- liftEffect Transcript.tz
      r <- getJson ("../v1/board/transcript?rows=1&tz=" <> show z <> (if m.after == "" then "" else "&after=" <> m.after))
      now <- liftEffect nowMs
      note <- case r of
        Left e -> pure { text: "Not saved: " <> errorText e <> (if isNotApproved (errorText e) then "" else ". Try again in a moment."), warn: true }
        Right j -> case transcriptAnswer j of
          Nothing -> pure { text: "Not saved: the bridge's answer was not understood.", warn: true }
          Just a
            | a.count == 0 -> pure { text: if m.after == "" then "Nothing to save yet: the conversation is empty." else "Nothing new since your last save.", warn: false }
            | otherwise -> do
                how <- liftAff (Transcript.handOver (Transcript.fileName now) (fromMaybe (Transcript.markdown a.rows z now (m.after /= "")) a.markdown))
                case how of
                  _ | how == "shared" || how == "downloaded" -> do
                    liftEffect (Transcript.markSet key { after: a.last, at: now, count: a.count })
                    pure
                      { text: "Saved " <> show a.count <> (if a.count == 1 then " message" else " messages") <> "."
                          <> (if how == "downloaded" then " The file is in your downloads." else "")
                          <> (if a.more then " There is more: press Save transcript again for the rest." else "")
                      , warn: false
                      }
                  "cancelled" -> pure { text: "Not saved: you closed the share sheet. The next save starts from the same place.", warn: true }
                  _ -> pure { text: "Not saved: this device could not share or download the file.", warn: true }
      H.modify_ \st -> st { transcript = st.transcript { busy = false } }
      transcriptLine (Just note)
  BridgeLoad -> do
    r <- getJson "../v1/bridge/settings"
    case r <#> decodeBridgeSettings of
      Right (Just b) -> H.modify_ _ { bridge = Just b }
      Right Nothing -> H.modify_ _ { bridgeError = Just "the bridge's settings were not understood" }
      Left Missing -> H.modify_ _ { bridge = Nothing } -- an older bridge: no Bridge settings
      Left e -> H.modify_ \st -> if isJust st.bridgeRestarting then st else st { bridgeError = Just (errorText e) }
  WatchersLoad -> do
    r <- getJson "../v1/watchers?settings=1"
    case r <#> decodeWatchersPage of
      Right (Just p) -> H.modify_ _ { watcherPage = Just p, watchers = p.watchers, installs = either (const Nothing) Installs.decodeInstalls r } *> applyHost (either (const Nothing) decodeBridgeHost r)
      Right Nothing -> H.modify_ _ { watcherError = Just "the bridge's watchers were not understood" }
      Left Missing -> H.modify_ _ { watcherPage = Nothing } -- an older bridge: no Watchers settings
      Left e -> H.modify_ _ { watcherError = Just (errorText e) }
  CodeHostAsk h -> do
    H.modify_ _ { codeHostAsk = h, codeHostNote = Nothing }
    liftEffect (focusById (if isJust h then "codehost-confirm" else "codehost-label"))
  CodeHostSet host -> do
    H.modify_ _ { codeHostAsk = Nothing }
    r <- codeHostPost host
    case r of
      Right j -> H.modify_ _ { codeHostError = Nothing, codeHostNote = Just (codeHostNoteText host (maybe host _.label (decodeCodeHost j)) (turnedOnOf j) (restoredOf j)) }
      Left e -> H.modify_ _ { codeHostError = Just (errorText e), codeHostNote = Nothing }
    H.modify_ _ { watcherOpen = Nothing } -- the open watcher's page may be one the new host does not have
    handleAction WatchersLoad
    handleAction AddonsLoad
  GitlabHostInput t -> H.modify_ \s -> s { gitlabHost = s.gitlabHost { text = Just t, error = Nothing, checking = false, result = Nothing } }
  GitlabHostOpen -> H.modify_ \s -> s { gitlabHost = s.gitlabHost { open = true, result = Nothing } }
  GitlabHostCheck -> do
    st <- H.get
    let h = trim (fromMaybe (maybe "" _.gitlabHost (st.watcherPage >>= _.changes)) st.gitlabHost.text)
    unless st.gitlabHost.checking do
      H.modify_ _ { gitlabHost = st.gitlabHost { checking = true, error = Nothing, result = Nothing } }
      r <- gitlabHostPost h
      -- to-do #1000: the page is read again first, so the saved host is the field's value when the result shows
      handleAction WatchersLoad
      case r of
        Right j -> do
          H.modify_ _ { gitlabHost = gitlabHostIdle { result = Just (gitlabCheckResult (toObject j >>= O.lookup "glab" >>= decodeGhLine)) } }
          liftEffect (focusById "gitlab-host-result") -- UI review: the result is brought into view (and read out)
        Left e -> H.modify_ \s -> s { gitlabHost = s.gitlabHost { error = Just (errorText e), checking = false } }
  WatcherSet id patch -> do
    r <- watcherPost id false patch
    H.modify_ _ { watcherError = either (Just <<< errorText) (const Nothing) r }
    handleAction WatchersLoad
    when (id == "work") (handleAction (TokensLoad false)) -- the work check is also a switch on Settings > Tokens
    -- to-do #838: a change to a watcher whose last check failed checks again at once, so its page shows whether the
    -- change fixed it (never Worktree cleanup: a check of it can remove folders, so that one is only ever pressed)
    failing <- H.gets \st -> isRight r && id /= "worktrees" && maybe false (\p -> isJust (find (\w -> w.id == id && w.on && w.state == "error") p.watchers)) st.watcherPage
    when failing (handleAction (WatcherRun id))
  WatcherPick id -> do
    H.modify_ _ { watcherOpen = id, watcherError = Nothing, ownForm = Nothing, ownDeleting = Nothing }
    liftEffect (focusById (maybe "settings-tab-watchers" (const "watcher-back") id))
    liftEffect (scrollIntoViewById "settings-top")
  WatcherRun id -> do
    r <- watcherPost id true (fromObject O.empty)
    H.modify_ \st -> st { watcherError = either (Just <<< errorText) (const Nothing) r, watcherCard = map (\c -> if c.id == id then c { error = either (Just <<< errorText) (const Nothing) r } else c) st.watcherCard }
    handleAction WatchersLoad
    handleAction WatcherCardLoad
    -- to-do #1011: a pass takes seconds: the watcher's page (Settings > Watchers) and its card read again while it
    -- runs, until the bridge says it ended, so "Checking now" gives way to the result without reopening the row (at
    -- most 2 minutes here; a longer pass is caught by the minute's poll, which reads a page that is behind again)
    let
      follow n = when (n < 60) do
        liftAff (delay (Milliseconds (if n < 4 then 1000.0 else 2000.0)))
        st <- H.gets identity
        let
          pageOpen = st.settingsOpen && isJust st.watcherPage
        -- story #197: an open sheet follows a running pass by itself (Tick), so only the page is followed here
        when pageOpen (handleAction WatchersLoad)
        still <- H.gets \st' -> passRunning id st'.watchers
        when (pageOpen && still) (follow (n + 1))
    when (isRight r) (follow 0)
  -- story #432: your own watchers' form (Add a watcher on the list, Edit on a watcher's page) and Delete
  OwnFormOpen which -> do
    s <- H.get
    let f = maybe Own.ownFormNew Own.ownFormOf (which >>= \id -> s.watcherPage >>= \p -> find (\o -> o.id == id) p.own)
    H.modify_ _ { ownForm = Just f, ownDeleting = Nothing, watcherError = Nothing }
    liftEffect (focusById "own-name")
  OwnFormField k v -> H.modify_ \st -> st { ownForm = map (Own.ownFormSet k v) st.ownForm }
  OwnFormCancel -> do
    was <- H.gets _.ownForm
    H.modify_ _ { ownForm = Nothing }
    liftEffect (focusById (if maybe true (\f -> f.id == "") was then "own-add" else "watcher-back"))
  OwnFormSave -> do
    s <- H.get
    for_ s.ownForm \f -> unless f.saving case Own.ownFormCheck f of
      Just why -> do
        H.modify_ _ { ownForm = Just f { error = Just why } }
        liftEffect (focusById (if Own.ownErrOnName why then "own-name" else "own-command"))
      Nothing -> do
        H.modify_ _ { ownForm = Just f { saving = true, error = Nothing } }
        r <- if f.id == "" then ownWatcherAdd (Own.ownFormBody f) else watcherPost f.id false (Own.ownFormBody f)
        case r of
          Left e -> do
            H.modify_ _ { ownForm = Just f { saving = false, error = Just (errorText e) } }
            liftEffect (focusById (if Own.ownErrOnName (errorText e) then "own-name" else "own-command"))
          Right j -> do
            let id = if f.id == "" then fromMaybe "" (toObject j >>= O.lookup "id" >>= J1007.toString) else f.id
            H.modify_ _ { ownForm = Nothing, watcherOpen = if id == "" then Nothing else Just id }
            handleAction WatchersLoad
            liftEffect (scrollIntoViewById "settings-top")
            liftEffect (focusById "watcher-back")
            -- a new one runs once at once: its page reads again until that first run has ended (at most ~20 s)
            let
              follow n = when (n < 12 && f.id == "") do
                liftAff (delay (Milliseconds (if n < 6 then 1000.0 else 2500.0)))
                handleAction WatchersLoad
                done <- H.gets \st -> maybe true (\p -> maybe true (\o -> isJust o.last && not (passRunning id st.watchers)) (find (\o -> o.id == id) p.own)) st.watcherPage
                unless done (follow (n + 1))
            follow 0
  OwnDeleteAsk which -> do
    H.modify_ _ { ownDeleting = which }
    liftEffect (focusById (if isJust which then "own-delete-cancel" else "own-delete-ask-btn"))
  OwnDelete id -> do
    r <- watcherPost id false (fromObject (O.fromFoldable [ Tuple "delete" (fromBoolean true) ]))
    case r of
      Left e -> H.modify_ _ { watcherError = Just (errorText e), ownDeleting = Nothing }
      Right _ -> do
        H.modify_ _ { ownDeleting = Nothing, watcherOpen = Nothing, watcherError = Nothing }
        liftEffect (focusById "own-heading")
    handleAction WatchersLoad
  WatcherOpen id -> do
    H.modify_ \st -> st { watcherCard = Just { id, card: Nothing, error: Nothing, loadedAt: st.now } }
    handleAction WatcherCardLoad
  WatcherClose -> H.modify_ _ { watcherCard = Nothing }
  WatcherCardLoad -> do
    s0 <- H.get
    for_ s0.watcherCard \c0 -> do
      r <- getJson ("../v1/watchers/" <> c0.id)
      H.modify_ \st -> st
        { watcherCard = map
            ( \c ->
                if c.id /= c0.id then c
                else case r <#> decodeWatcherCard of
                  Right (Just card) -> c { card = Just card, error = Nothing, loadedAt = st.now }
                  Right Nothing -> c { error = Just "the bridge's answer was not understood", loadedAt = st.now }
                  Left Missing -> c { error = Just "this bridge is older: it keeps no history for its watchers yet", loadedAt = st.now }
                  Left e -> c { error = Just (errorText e), loadedAt = st.now }
            )
            st.watcherCard
        , watchers = case r <#> decodeWatcherCard of
            Right (Just card) -> map (\w -> if w.id == card.watcher.id then card.watcher else w) st.watchers
            _ -> st.watchers
        }
      liftEffect (keepAtEnd ".watcher-output") -- story #197: the newest output lines stay in view (live and kept runs)
  AddonsLoad -> do
    r <- getJson "../v1/addons"
    now <- H.gets _.now
    case r <#> decodeAddonsPage of
      Right (Just p) -> H.modify_ _ { addonsPage = Just p, addonsAt = Just now }
      Right Nothing -> H.modify_ _ { addonsError = Just "the bridge's add-ons were not understood", addonsAt = Just now }
      Left Missing -> H.modify_ _ { addonsPage = Nothing, addonsAt = Just now } -- an older bridge: no add-ons
      Left e -> H.modify_ _ { addonsError = Just (errorText e), addonsAt = Just now }
  TokensLoad fresh -> do
    r <- getJson (if fresh then "../v1/tokens?fresh=1" else "../v1/tokens")
    now <- H.gets _.now
    case r <#> decodeTokensPage of
      Right (Just p) -> H.modify_ _ { tokensPage = Just p, tokensError = Nothing, tokensAt = Just now }
      Right Nothing -> H.modify_ _ { tokensError = Just "the bridge's token report was not understood", tokensAt = Just now }
      Left Missing -> H.modify_ _ { tokensPage = Nothing, tokensAt = Just now } -- an older bridge: no Tokens tab
      Left e -> H.modify_ _ { tokensError = Just (errorText e), tokensAt = Just now }
  AutofixOpen o -> H.modify_ \st -> st { autofix = st.autofix { open = o, error = Nothing } }
  AutofixSet repo on -> do -- story #327: once per repo at a time; the answer is GET /v1/changes's, so the panel follows it
    s <- H.get
    unless (elem repo s.autofix.sending) do
      H.modify_ \st -> st { autofix = st.autofix { sending = st.autofix.sending <> [ repo ], error = Nothing } }
      r <- autofixPost repo on
      case r of
        Right j -> applyChanges j
        Left e -> do
          H.modify_ \st -> st { autofix = st.autofix { error = Just { repo, text: errorText e } } }
          when (e == StaleKey) staleKey
      H.modify_ \st -> st { autofix = st.autofix { sending = filter (_ /= repo) st.autofix.sending } }
  TokenSwitchSet key v -> do
    r <- tokenSwitchPost key v
    H.modify_ _ { tokensError = either (Just <<< errorText) (const Nothing) r }
    handleAction (TokensLoad false)
  PaceSet body -> do
    r <- pacePost body
    H.modify_ \st -> st { paceDraft = st.paceDraft { error = either (Just <<< errorText) (const Nothing) r } }
    handleAction (TokensLoad false)
  PaceField k t -> H.modify_ \st -> st { paceDraft = if k == "used" then st.paceDraft { used = Just t, error = Nothing } else st.paceDraft { reset = Just t, error = Nothing } }
  PaceSave -> do
    st <- H.get
    let
      saved = st.tokensPage >>= _.pace
      used = trim (fromMaybe (maybe "" (\p -> maybe "" show p.used) saved) st.paceDraft.used)
      reset = fromMaybe (maybe "" _.resetField saved) st.paceDraft.reset
    r <- pacePost (fromObject (O.fromFoldable [ Tuple "used" (fromString used), Tuple "reset" (fromString reset) ]))
    H.modify_ _ { paceDraft = either (\e -> st.paceDraft { error = Just (errorText e) }) (const { used: Nothing, reset: Nothing, error: Nothing }) r }
    handleAction (TokensLoad false)
  AddonSet id patch -> do
    r <- addonPost id "" patch
    H.modify_ _ { addonsError = either (Just <<< errorText) (const Nothing) r }
    handleAction AddonsLoad
  AddonDo id action -> do
    r <- addonPost id action (fromObject O.empty)
    H.modify_ _ { addonsError = either (Just <<< errorText) (const Nothing) r, addonRemoving = Nothing, addonLog = Nothing }
    handleAction AddonsLoad
  AddonLog id -> H.modify_ \st -> st { addonLog = if st.addonLog == Just id then Nothing else Just id }
  AddonRemoveAsk id -> H.modify_ _ { addonRemoving = id }
  BridgeToggle key on -> bridgeSave key (fromBoolean on)
  BridgeSeconds key n -> bridgeSave key (J.fromNumber (toNumber n))
  BridgeUrlInput t -> H.modify_ _ { bridgeUrl = Just (joinWith "" (split (Pattern "\n") t)) } -- a textarea (to-do #327, the address in full): Return adds no line
  BridgeUrlSave -> do
    t <- H.gets _.bridgeUrl
    for_ t \u -> bridgeSave "phoneRelayUrl" (fromString u)
  CompactSession -> do
    blocked <- H.gets \st -> case st.status >>= _.compact of
      Just c | not c.ready -> Just (SessionMenu.refusedText "compact" c.why)
      _ -> Nothing
    case blocked of
      Just text -> H.modify_ _ { sessionRefused = Just text, compactNote = Nothing }
      Nothing -> do
        takesNote <- H.gets \st -> maybe false (\c -> c.noteMax > 0) (st.status >>= _.compact)
        if takesNote then do -- to-do #2064: first, what Claude should keep
          H.modify_ \st -> st { sessionMenu = true, sessionAsk = Just "compact", compactNote = Nothing, sessionRefused = Nothing, compactBox = st.compactBox { error = Nothing } }
          liftEffect (focusById "compact-note")
        else do -- an older bridge takes no note: at once, as it always did
          r <- compactSession ""
          H.modify_ \st -> case r of
            Right _ -> st { sessionRefused = Nothing, compactNote = Just { text: "Compacting Claude's conversation...", at: st.now } }
            Left e -> st { sessionRefused = Just (SessionMenu.refusedText "compact" (errorText e)), compactNote = Nothing }
  CompactDraft t -> H.modify_ \st -> st { compactBox = st.compactBox { note = t, error = Nothing } }
  CompactKey e -> when (KE.key e == "Enter" && (KE.metaKey e || KE.ctrlKey e)) do
    liftEffect (preventDefault (KE.toEvent e))
    handleAction CompactSend
  CompactCancel -> do
    H.modify_ \st -> st { compactBox = st.compactBox { note = "", error = Nothing } }
    handleAction SessionCancel
  CompactSend -> do
    s <- H.get
    let
      note = s.compactBox.note
      can = maybe false (\c -> c.ready && SCU.length (trim note) <= c.noteMax) (s.status >>= _.compact)
    when (can && not s.compactBox.busy) do
      H.modify_ \st -> st { compactBox = st.compactBox { busy = true, error = Nothing } }
      r <- compactSession note
      open <- H.gets \st -> st.sessionMenu && st.sessionAsk == Just "compact"
      case r of
        Right _ -> do
          H.modify_ \st -> st { compactBox = { note: "", busy: false, error: Nothing }, sessionRefused = Nothing, compactNote = Just { text: if trim note == "" then "Asked Claude to compact." else "Asked Claude to compact, with your note.", at: st.now } }
          when open (handleAction SessionCancel)
        Left e -> do -- the note stays; closed meanwhile: the reason goes in the status words
          H.modify_ \st -> st { compactBox = st.compactBox { busy = false, error = Just (SessionMenu.whyText "compact" (errorText e)) }, sessionRefused = if open then st.sessionRefused else Just (SessionMenu.refusedText "compact" (errorText e)) }
          when open (liftEffect (focusById "compact-note"))
  PlanPopover open -> do
    H.modify_ \st -> (if open then closePopovers st else st) { planPop = open, pacingDraft = Nothing, pacingFinish = Nothing }
    pacing <- H.gets \st -> st.status >>= _.plan >>= _.pacing
    -- the window's first control, so a small screen opens at its top (the link at its foot scrolled "Finish by" away)
    liftEffect (focusById (if not open then "plan-chip-btn" else if maybe false PlanPopover.finishShown pacing then "plan-finish-change" else "plan-settings-link"))
  PacingStep key n -> do -- to-do #1952: shown at once, then what the bridge saved (or its refusal, and the saved values back)
    let
      setP f st = st { status = map (\x -> x { plan = map (\p -> p { pacing = f p.pacing }) x.plan }) st.status }
      step p = case key of
        "max" -> p { max = n }
        "onPace" -> p { onPace = n }
        "ahead" -> p { ahead = n }
        _ -> p { pauseAt = n }
    before <- H.gets \st -> st.status >>= _.plan >>= _.pacing
    H.modify_ (setP (map step) <<< _ { pacingError = Nothing })
    r <- pacingPost key n
    case r of
      Right j -> H.modify_
        ( setP
            ( \p -> case decodePacing j of
                Just v -> Just v
                Nothing -> p
            )
        )
      Left e -> do
        H.modify_ (setP (const before) <<< _ { pacingError = Just (errorText e) })
        when (e == StaleKey) staleKey
  PacingMode m -> do -- story #505: Auto or Manual; the line and the steppers follow what the bridge answers
    H.modify_ _ { pacingDraft = Nothing }
    void (pacingSend (fromObject (O.singleton "mode" (fromString m))))
  PacingReset on -> void (pacingSend (fromObject (O.singleton "reset" (fromBoolean on))))
  PacingPinDraft d -> H.modify_ _ { pacingDraft = d, pacingError = Nothing }
  PacingFinishDraft d -> do -- to-do #3388: the keyboard's focus goes with the picker as it opens and closes
    was <- H.gets _.pacingFinish
    H.modify_ _ { pacingFinish = d, pacingError = Nothing }
    when (isJust d /= isJust was) (liftEffect (focusById (if isJust d then "plan-finish-time" else "plan-finish-change")))
  PacingFinishKey wrong e -> when (KE.key e == "Enter" && not wrong) (handleAction PacingFinishSave)
  PacingFinishSave -> do
    s <- H.get
    case s.pacingFinish >>= PlanPopover.finishMs s.tz of
      Nothing -> pure unit
      Just at -> finishSend (J.fromNumber at)
  PacingFinishClear -> finishSend jsonNull
  PacingPinSave -> do -- story #505: the draft's count until now + its hours
    d <- H.gets _.pacingDraft
    now <- H.gets _.now
    case d of
      Nothing -> pure unit
      Just x -> do
        ok <- pacingSend (fromObject (O.singleton "pin" (fromObject (O.fromFoldable [ Tuple "count" (J.fromNumber (toNumber x.count)), Tuple "until" (J.fromNumber (now + toNumber x.hours * 3600000.0)) ]))))
        when ok (H.modify_ _ { pacingDraft = Nothing })
  PlanPopSettings -> do
    H.modify_ _ { planPop = false }
    handleAction (SettingsShow SettingsTab.Tokens)
  ConnPopover open -> do
    H.modify_ \st -> (if open then closePopovers st else st) { connPop = open }
    liftEffect (focusById (if open then "conn-settings-link" else "conn-chip-btn"))
    when open (liftEffect (focusById "conn-fix-btn")) -- to-do #4034: its one button, when it has one
  KeepBoxFocus e -> liftEffect (preventDefault e)
  ConnFix k -> do -- to-do #4034: the app reads the pairing again and answers with its road; or its camera; or his choice
    s <- H.get
    let id = maybe "" _.id (liveProfile s.shell)
    H.modify_ _ { connPop = false }
    liftEffect (focusById "conn-chip-btn")
    liftEffect $ Native.post case k of
      "unpaired" -> profileMessage "pair" { id, name: "", url: "", token: Nothing, pairing: "" }
      "addressOnly" -> profileRoadMessage id "auto"
      _ -> helloMessage
  ConnPopSettings -> do
    H.modify_ _ { connPop = false }
    handleAction (SettingsShow SettingsTab.Connection)
  SessionMenu open -> do
    H.modify_ \st -> (if open then closePopovers st else st) { sessionMenu = open, sessionAsk = Nothing, compactNote = Nothing, sessionRefused = if open then Nothing else st.sessionRefused, sessionAfterSeen = if open then maybe st.sessionAfterSeen _.at (st.status >>= _.session >>= _.after) else st.sessionAfterSeen } -- a stale answer or result never sits beside the menu (UI review 3)
    liftEffect (focusById (if open then "session-item-compact" else "session-btn"))
  SessionPick k -> do
    s <- H.get
    let
      ready = case k, s.status >>= _.session of
        "clear", Just ctl -> ctl.clear.ready
        "restart", Just ctl -> ctl.restart.ready
        _, _ -> true
    if k == "compact" && maybe false (not <<< _.ready) (s.status >>= _.compact) then pure unit -- greyed: the item says why (UI review round 2)
    else if k == "compact" then do
      H.modify_ _ { sessionMenu = false, sessionAsk = Nothing }
      liftEffect (focusById "session-btn")
      handleAction CompactSession -- opens the box in the menu's place
    else when ready do -- greyed: the item already says why (UI review 7: no line pushing the open menu down)
      at <- liftEffect nowMs
      H.modify_ _ { sessionAsk = Just k, sessionAskAt = at }
      liftEffect (focusById "session-cancel")
  SessionCancel -> do
    H.modify_ _ { sessionMenu = false, sessionAsk = Nothing }
    liftEffect (focusById "session-btn")
  SessionConfirm k -> do
    asked <- H.gets _.sessionAskAt
    tapped <- liftEffect nowMs
    when (tapped - asked >= 500.0) do -- sooner is the second half of a double tap: the question stays
      H.modify_ _ { sessionMenu = false, sessionAsk = Nothing, sessionRefused = Nothing }
      liftEffect (focusById "session-btn")
      r <- resetSession k
      case r of
        Right _ -> H.modify_ \st -> st { compactNote = Just { text: if k == "restart" then "Restarting Claude..." else "Clearing Claude's conversation...", at: st.now } } -- at once; the bridge's after words take over, then the result (UI review 3)
        Left e -> H.modify_ _ { sessionRefused = Just (SessionMenu.refusedText k (errorText e)) }
          *> liftEffect (focusById "board.sessionRefused.close")
  SessionRefusedClose -> do -- the refusal, or the "did not come back" line
    H.modify_ \st -> if isJust st.sessionRefused then st { sessionRefused = Nothing } else st { sessionAfterSeen = maybe st.sessionAfterSeen _.at (st.status >>= _.session >>= _.after) }
    liftEffect (focusById "session-btn")
  BridgeRestart -> do
    nat <- H.gets _.native
    if nat then liftEffect (Native.post (adminMessage "restart" { key: "", value: Nothing, id: "" })) else bridgeRestartHere
  ProfileUse id -> do
    liftEffect (Native.post (profileMessage "switch" { id, name: "", url: "", token: Nothing, pairing: "" }))
  ProfileFormOpen mode id -> do
    liftEffect sheetOpened
    H.modify_ \st -> st
      { removing = Nothing
      , profileForm = Just case mode, find (\q -> q.id == id) st.shell.profiles of
          "edit", Just p -> ConnectionSettings.editForm p
          _, _ -> ConnectionSettings.addForm
      }
    liftAff (delay (Milliseconds 60.0)) -- drawn first, so the focus finds the sheet
    liftEffect (focusById (if mode == "edit" then "profileSheetDialog" else "profileName")) -- an edit is first read: no keyboard over it
  ProfileField k t -> H.modify_ \st -> st
    { profileForm = st.profileForm <#> \f -> case k of
        "name" -> f { name = t }
        "url" -> f { url = t }
        "pairing" -> f { pairing = t }
        "relay" -> f { relay = t /= "" }
        "road" -> f { road = t }
        _ -> f { token = Just t }
    }
  ProfileCancel -> do
    st <- H.get
    let waiting = st.shell.paste && st.shell.pairing && (st.profileForm <#> _.mode) == Just "add"
    if waiting then do
      H.modify_ _ { removing = Just ConnectionSettings.stopAsk }
      liftAff (delay (Milliseconds 60.0)) -- drawn first, so focus can scroll the answer into view
      liftEffect (focusById "profileStopKeep") -- the answer he needs, in view and focused
    else H.modify_ _ { profileForm = Nothing }
  ProfileStopPairing -> do
    liftEffect (Native.post (profileMessage "cancelPair" { id: "", name: "", url: "", token: Nothing, pairing: "" }))
    H.modify_ \st -> st { profileForm = Nothing, removing = Nothing, shell = st.shell { pairing = false, code = "" } } -- the code box goes with the sheet
  ProfileSave -> saveProfileForm
  ProfileRemoveAsk id -> do
    H.modify_ _ { removing = if id == "" then Nothing else Just id }
    when (id == "") (liftEffect (focusById "profileCancel"))
  ProfileRemove id -> do
    liftEffect (Native.post (profileMessage "remove" { id, name: "", url: "", token: Nothing, pairing: "" }))
    H.modify_ _ { removing = Nothing }
  ProfilePair id -> do -- to-do #837: what he typed in the sheet is kept (saved first), then the app's camera
    saveProfileForm
    liftEffect (Native.post (profileMessage "pair" { id, name: "", url: "", token: Nothing, pairing: "" }))
  ProfileTest -> liftEffect (Native.post (profileMessage "test" { id: "", name: "", url: "", token: Nothing, pairing: "" }))
  ProfileDemo -> liftEffect (Native.post (profileMessage "demo" { id: "", name: "", url: "", token: Nothing, pairing: "" }))
  PrefToggle key on -> liftEffect (Native.post (prefMessage key on))
  TextSizePick t -> do -- to-do #760: at once on this page, kept on this device, and the app's own Text size follows
    liftEffect (TextSize.apply t *> TextSize.save t *> Native.post (textSizeMessage t))
    H.modify_ \st -> st { shell = st.shell { textSize = Just t } }
  RichBoxSet on -> do -- #527: at once; the words in the box stay
    H.modify_ _ { richBox = on, boxOffer = false }
    liftEffect (Prefs.set "richBox" (if on then "on" else "off"))
  ProfilePush id on -> liftEffect (Native.post (profilePushMessage id on))
  HoldDecide id allow -> do
    s <- H.get
    when (s.status <#> _.macConfirm # fromMaybe false) $ for_ (find (\h -> h.id == id) (openHolds s)) \_ -> decide id allow
  ViewImage set at -> do -- to-do #2299: full screen over the chat; the focus on its Close
    H.modify_ \st -> st { picViewer = Just { set, at, saving: false, note: Nothing }, pics = st.pics { viewing = [] } }
    liftEffect (PicViewer.opened at)
    for_ (index set at) \p -> picsPeek [ p.id ]
    loadImages -- to-do #3253: the others of its message too, though the chat had let them go
  PicViewerStep d -> do -- to-do #3253: a swipe, an arrow key or a side button
    s <- H.get
    for_ s.picViewer \v -> when (isJust (index v.set (v.at + d))) do
      H.modify_ _ { picViewer = Just v { at = v.at + d, saving = false, note = Nothing } }
      liftEffect (PicViewer.moved (v.at + d))
      for_ (index v.set (v.at + d)) \p -> picsPeek [ p.id ]
      unless (null s.pics.viewing) picsStepped
  PicViewerClose -> do
    s <- H.get
    for_ s.picViewer \v -> do
      H.modify_ \st -> st { picViewer = Nothing, pics = st.pics { viewing = [], jumping = false } }
      liftEffect PicViewer.closed
      for_ (index s.pics.viewing v.at) \p -> liftEffect (PicGrid.show p.uid) -- story #592: the grid as he left it, the picture he saw last in it
  PicViewerSave -> do
    s <- H.get
    for_ s.picViewer \v -> for_ (PicViewerView.shown v) \pic -> for_ (M.lookup pic.id (picturesOf s)) \url -> unless (v.saving || heldAs url /= Here url) do
      H.modify_ _ { picViewer = Just v { saving = true, note = Nothing } }
      how <- liftAff (PicViewer.save url pic.id)
      H.modify_ \st -> st { picViewer = map (\w -> if PicViewerView.shown w == Just pic then w { saving = false, note = PicViewer.saveNote how } else w) st.picViewer }
  KeyDown e -> do
    st0 <- H.get
    trapped <-
      if KE.key e == "Tab" && isJust st0.picViewer then liftEffect (trapTabIn "#pic-viewer" (KE.toEvent e)) -- to-do #2299
      else if KE.key e == "Tab" && captureOpen st0 then liftEffect (trapTabIn "#capture-sheet" (KE.toEvent e)) -- story #512
      else if KE.key e == "Tab" && isJust st0.profileForm then liftEffect (trapTab (KE.toEvent e))
      else if KE.key e == "Tab" && st0.keysOpen then liftEffect (trapTabIn "#keys-sheet" (KE.toEvent e)) -- to-do #2198 (UI review): Tab stays in the Keys sheet
      else if KE.key e == "Tab" && st0.planPop then liftEffect (trapTabIn "#plan-popover" (KE.toEvent e))
      else if KE.key e == "Tab" && st0.connPop then liftEffect (trapTabIn "#conn-popover" (KE.toEvent e))
      else if KE.key e == "Tab" && st0.sessionMenu then liftEffect (trapTabIn "#session-menu" (KE.toEvent e)) -- story #357: Tab stays in the Claude menu or its confirm
      else if KE.key e == "Tab" && st0.settingsOpen && not (st0.search.open || st0.updateOpen) then liftEffect (trapTabIn (if isJust st0.watcherCard then ".watcher-sheet" else ".settings") (KE.toEvent e)) -- to-do #3603: Shift+Tab on Screenshot went to the board behind it
      else pure false
    let heldPress = KE.repeat e && KE.key e == "Enter" && (target (KE.toEvent e) >>= Element.fromEventTarget <#> Element.tagName) == Just "BUTTON" -- UI review: a held Enter presses a button once, never again on the one the focus moved to (Undo, the next row's Bring back)
    when heldPress (liftEffect (preventDefault (KE.toEvent e)))
    -- to-do #3253: the picture viewer's next and previous (a browser's own Cmd or Alt with an arrow stays the browser's)
    -- to-do #3412: + - 0 zoom it, and the arrows move a zoomed one (Shift may be down for the +)
    looked <- if isNothing st0.picViewer || KE.ctrlKey e || KE.metaKey e || KE.altKey e then pure false else liftEffect (PicViewer.key (KE.key e))
    when looked (liftEffect (preventDefault (KE.toEvent e)))
    let step = if looked || isNothing st0.picViewer || KE.ctrlKey e || KE.metaKey e || KE.altKey e || KE.shiftKey e then Nothing else if KE.key e == "ArrowRight" then Just 1 else if KE.key e == "ArrowLeft" then Just (-1) else Nothing
    for_ step \d -> do
      liftEffect (preventDefault (KE.toEvent e))
      handleAction (PicViewerStep d)
    unless (trapped || heldPress) do
      let tagOf = target (KE.toEvent e) >>= Element.fromEventTarget <#> Element.tagName
      let inText = elem tagOf [ Just "INPUT", Just "TEXTAREA", Just "SELECT", Just "MESSAGE-BOX" ] -- #527: the box that shows formatting is a text box too
      -- Enter on a focused button or link presses it (the ⋯ menu's Move to by keyboard), not the row cursor's Open
      -- story #1798: also on any button or link the keyboard focused (the gear, Details); one a click left focused is not that
      -- (only in a lane's ⋯ menu or on the ⋯: a button elsewhere keeps the focus a click left, and Enter stays Open)
      -- Enter on a fold's own row (a <summary>: a watcher card's pass, msg #890) opens or folds it, as the browser does
      -- to-do #1272: Enter on a focused to-do title (or its "+N") opens and closes that row, not the cursor's
      klass <- liftEffect (maybe (pure "") Element.className (target (KE.toEvent e) >>= Element.fromEventTarget))
      let rowOpener = tagOf == Just "BUTTON" && (elem "opener" (split (Pattern " ") klass) || elem "meta-more" (split (Pattern " ") klass))
      let sessionBtn = tagOf == Just "BUTTON" && (st0.sessionMenu || elem "session-chip" (split (Pattern " ") klass)) -- story #357: Enter presses the Claude chip and its menu's buttons
      let pressing = KE.key e == "Enter" && ((elem tagOf [ Just "BUTTON", Just "A" ] && (inLaneMenu (KE.toEvent e) || keyboardFocused (KE.toEvent e))) || tagOf == Just "SUMMARY" || rowOpener || sessionBtn)
      for_ (if pressing || ((st0.search.open || isJust st0.picViewer || captureOpen st0) && KE.key e /= "Escape") then Nothing else keyToAction { key: KE.key e, inText, mod: KE.ctrlKey e || KE.metaKey e || KE.altKey e }) \a -> do
        s <- H.get
        unless (s.problem /= Nothing && a /= Help && a /= Escape) do
          liftEffect (preventDefault (KE.toEvent e))
          key a

-- | The profile sheet's Save (to-do #837): what ConnectionSettings.saveMessages says, in order, when the sheet can be
-- | saved; the sheet closes.
saveProfileForm :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
saveProfileForm = do
  s <- H.get
  for_ s.profileForm \f -> when (isNothing (ConnectionSettings.formProblem s.shell f)) do
    liftEffect (for_ (ConnectionSettings.saveMessages s.shell f) Native.post)
    -- a browser's pairing keeps its sheet: the code and any error show there, and it closes when the pairing is done
    unless (s.shell.paste && f.mode == "add") (H.modify_ _ { profileForm = Nothing })

key :: forall o m. MonadAff m => MonadBridge m => KeyAction -> H.HalogenM State Action () o m Unit
key = case _ of
  ShowPane p -> selectPane p
  KeyChat -> toggleChat
  GraphKey -> do -- #2026: the lane under the row cursor (else the selected lane, else To do) between list and graph
    s <- H.get
    let
      fromCursor = s.cursor >>= \c -> if isJust (stripPrefix (Pattern "change:") c) then Just LMrs else if isJust (stripPrefix (Pattern "todo:") c) then Just LTodos else Nothing
      l = fromMaybe (if s.tab == Changes then LMrs else if s.tab == Plan then LPlan else if s.tab == Jira && s.jira.configured then LJira else LTodos) fromCursor
    selectPane (lanePane l)
    laneGraph l (not (graphOn l s.layout))
  Compose -> do
    showChat
    liftEffect (focusById "composer")
  Down -> moveCursor 1
  Up -> moveCursor (-1)
  OpenRow -> do
    s <- H.get
    for_ s.cursor \c -> case stripPrefix (Pattern "todo:") c of
      Just n -> for_ (find (\t -> show t.id == n) s.todos) \t -> handleAction (ToggleTodo t.id) -- its detail holds the waits' links (#1999)
      Nothing
        | isJust (stripPrefix (Pattern "ticket:") c) -> handleAction (ToggleWork c)
        | otherwise -> for_ (stripPrefix (Pattern "agent:") c) \a -> handleAction (ToggleAgent a)
  ReplyKey -> do -- #2013, reply everywhere: the row under the cursor (a to-do, a Work row or an MR), else Claude's last note
    s <- H.get
    case cursorReply s of
      Just r -> replyTo r true -- a key was pressed: he has a keyboard
      Nothing -> for_ (lastNoteReply s.rows) \r -> replyTo r true
  TickKey -> do
    s <- H.get
    for_ (s.cursor >>= stripPrefix (Pattern "todo:")) \n -> for_ (find (\t -> show t.id == n) s.todos) \t -> if s.todoTab /= CatchUp then tick t.id (not t.done) else when (tabOf t == CatchUp) (handleAction (SeenTodo t.id)) -- a row already marked seen has left the tab: x again does nothing (never an un-tick)
  Escape -> do
    s <- H.get
    focused <- liftEffect focusedTestId
    let onRow = stripPrefix (Pattern "ai.agents.open.") focused >>= \i -> if elem i (WorkRows.openIds s.openAgents (workLines s).work s.agents.agents) then Just i else Nothing
    if isJust s.planDrag then handleAction PlanDragCancel -- to-do #2523: the held card goes back
    else if isJust s.picViewer then handleAction PicViewerClose -- to-do #2299: the picture viewer is over everything
    else if captureOpen s then handleAction CaptureCancel -- story #512: its sheet is over everything else
    else if isJust s.watcherCard && s.settingsOpen then handleAction WatcherClose -- story #432 (UI review): a watcher's run sheet sits over Settings; it closes first
    else if s.planPop then do -- msg #1854: the plan popover closes, the focus back on its chip
      H.modify_ _ { planPop = false }
      liftEffect (focusById "plan-chip-btn")
    else if s.connPop then do -- #2010: the connection popover closes, the focus back on its chip
      H.modify_ _ { connPop = false }
      liftEffect (focusById "conn-chip-btn")
    else if s.noticesOpen then H.modify_ _ { noticesOpen = false } -- to-do #2015: the header's open notices close too
    else if s.sessionMenu then do -- story #357: the Claude menu or its confirm closes, the focus back on its chip
      H.modify_ _ { sessionMenu = false, sessionAsk = Nothing }
      liftEffect (focusById "session-btn")
    else if isJust s.sessionRefused && not s.search.open && not s.settingsOpen then handleAction SessionRefusedClose -- to-do #2134
    else if s.search.open then handleAction SearchClose -- story #326: the search sheet first (review 7: only Esc reaches the board behind it)
    else if s.settingsOpen && isJust s.nameEdit then handleAction (NameDevice Nothing) -- story #625: the name being typed first
    else if s.fromOpen && not s.settingsOpen then handleAction FromMenu -- closed, the focus back on its button
    else if s.settingsOpen && isJust s.profileForm then handleAction ProfileCancel -- to-do #837: the profile sheet first
    else if s.settingsOpen && isNothing s.dockDrag && isJust s.watcherOpen then handleAction (WatcherPick Nothing) -- a watcher's page: back to the list first
    else if s.settingsOpen && unpaired s.shell then pure unit -- story #250: nothing behind it yet (ToggleSettings)
    else if s.settingsOpen && isNothing s.dockDrag then do -- the Settings sheet closes and the focus goes back to the gear
      H.modify_ _ { settingsOpen = false, nameEdit = Nothing, profileForm = Nothing, removing = Nothing, watcherOpen = Nothing }
      liftEffect (focusById "settings-btn")
      settingsClosed
    else if s.keysOpen && isNothing s.dockDrag then do -- to-do #2198: the Keys sheet closes, the focus back on "?" (escape blurs)
      H.modify_ _ { keysOpen = false }
      liftEffect (focusById "keys-btn")
    -- to-do #3293 (UI review): the Stop question closes, then the opened row whose line has the focus, which stays there
    else if isJust s.stopAsk && isJust (stripPrefix (Pattern "ai.agents.stop.") focused) then handleAction StopCancel
    else if isJust onRow && not s.workFiltersOpen && isNothing s.laneMenu then for_ onRow (handleAction <<< ToggleAgent)
    else escape s
  Search -> handleAction SearchOpen -- story #326
  Filter -> do
    H.modify_ _ { filterOpen = true }
    liftEffect (focusById "filter")
  CycleKind -> do
    s <- H.get
    handleAction (TodoTab (nextTab s.todoTab))
    when (s.tab /= Todos) (selectPane Todos)
  Refresh -> handleAction RefreshNow
  Help -> handleAction ToggleKeys

-- | Escape, the rest of it: the innermost open thing closes, then the focus leaves.
escape :: forall o m. MonadAff m => State -> H.HalogenM State Action () o m Unit
escape s = do
  if isJust s.dockDrag then H.modify_ _ { dockDrag = Nothing }
  else if s.planPop then H.modify_ _ { planPop = false }
  else if s.connPop then H.modify_ _ { connPop = false }
  else if s.sessionMenu then H.modify_ _ { sessionMenu = false, sessionAsk = Nothing } -- story #357: the Claude menu or its confirm
  else if s.keysOpen then H.modify_ _ { keysOpen = false }
  else if s.updateOpen then H.modify_ _ { updateOpen = false }
  else if isJust s.watcherCard then H.modify_ _ { watcherCard = Nothing }
  else if maybe false (isJust <<< _.editing) s.diff then H.modify_ keepDiffBox -- story #322 (what he typed is kept): the comment box first, then the file, then the sheet (its comments stay)
  else if maybe false (isJust <<< _.file) s.diff then H.modify_ \st -> st { diff = map (_ { file = Nothing }) st.diff }
  else if isJust s.diff then H.modify_ _ { diff = Nothing }
  else if isJust s.graphWide then H.modify_ _ { graphWide = Nothing }
  else if isJust s.laneMenu then H.modify_ _ { laneMenu = Nothing }
  else if s.workFiltersOpen then H.modify_ _ { workFiltersOpen = false } -- to-do #2463: the Work bar's Filter menu
  else if isJust s.reactOpen then H.modify_ _ { reactOpen = Nothing } *> barClosed
  else if s.filterOpen || s.filter /= "" then H.modify_ _ { filterOpen = false, filter = "" }
  else H.modify_ _ { cursor = Nothing }
  blur
  -- to-do #2463 (UI review): Escape on the Work bar's Filter menu hands the focus back to its button
  after <- H.get
  when (s.workFiltersOpen && not after.workFiltersOpen) (liftEffect (focusById "work-filter-btn"))

-- ---------------------------------------------------------------- the writes

-- | Tick (done) or un-tick (undo) a to-do: drawn at once, sent, put back as it was on a refusal (with the reason).
tick :: forall o m. MonadAff m => MonadBridge m => Int -> Boolean -> H.HalogenM State Action () o m Unit
tick id done = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    for_ (find (\t -> t.id == id && canTick t) s0.todos) \row -> do -- only a tap the bridge takes (its served `actions`): never an issue, plan, ci or question card row
      -- story #324: a recurring row stays where it is (the bridge re-arms it and puts the run in Done), and has no Undo
      let repeats = isJust row.repeat
      let hold = TH.holdOf s0.now Nothing row (TH.holdRows s0.holds s0.todos)
      focused <- liftEffect focusedTestId -- the keyboard was on a control of the list: it is again after the tick (to-do #2475)
      H.modify_ \st -> st { ticking = cons id st.ticking, todos = map (\t -> if t.id == id && not repeats then t { done = done } else t) st.todos, tickError = Nothing, undo = Nothing, holds = map (_ { at = st.now }) st.holds }
      r <- tickTodo id done
      now <- H.gets _.now
      case r of
        Right j -> do
          let fresh = if repeats then Nothing else obj j >>= \o -> field o "todo" >>= decodeTodo
          -- to-do #2475: the tick takes it out of the tab on screen: it stays where it is (the bridge's row, held) until he has moved on
          when (not repeats && s0.todoTab == hold.from && maybe true (\f -> tabOf f /= hold.from) fresh) (H.modify_ \st -> st { holds = filter (\h -> h.id /= id) st.holds <> [ hold { at = now } ] })
          H.modify_ \st -> st { todos = map (\t -> if t.id == id then fromMaybe t fresh else t) st.todos }
          H.modify_ \st -> st { ticking = delete id st.ticking, undo = if repeats then Nothing else Just { id, title: row.title, done, dismissed: false, at: now }, rowNote = if repeats then Just { text: "Done: " <> row.title <> ". This run is saved in Done; it comes back at its next time.", at: now } else st.rowNote }
          liftEffect (refocusTestId focused)
          round [ PollTodos ]
          liftEffect (refocusTestId focused) -- again once the list is the bridge's: the redraw may have moved the rows
        Left e -> do
          H.modify_ \st -> st { ticking = delete id st.ticking, todos = map (\t -> if t.id == id then t { done = row.done } else t) st.todos, tickError = Just { text: errorText e, at: now } }
          liftEffect (refocusTestId focused)
          failed e

-- | To-do #2475: the held rows that are due leave: each goes to the tab the bridge has it in; one finished or opened
-- | again hands its Undo to the toast (8 s).
releaseHolds :: forall o m. MonadAff m => (TH.Held -> Boolean) -> H.HalogenM State Action () o m Unit
releaseHolds due = do
  s <- H.get
  let
    out = filter due s.holds
    moved h = find (\t -> t.id == h.id) s.todos >>= \t -> if tabOf t /= h.from then Just t else Nothing
    undos = A1007.mapMaybe (\h -> moved h >>= \t -> if t.done /= h.wasDone then Just { id: h.id, title: h.title, done: t.done, dismissed: false, at: s.now } else Nothing) out
    finished = length (filter _.done undos)
  unless (null out) do
    H.modify_ \st -> st
      { holds = filter (not <<< due) st.holds
      -- one row: its Undo; several at once: how many, and where to bring one back (an Undo for only the last would mislead)
      , undo = if length undos == 1 then last undos else if null undos then st.undo else Nothing
      , rowNote = if finished > 1 then Just { text: show finished <> " to-dos moved to Done. Un-tick one there to bring it back.", at: s.now } else st.rowNote
      }

-- | "Back to Claude" (lanes): the row's open step is not his to do. Sent with the optional reason he typed (the draft
-- | kept under step 0); the poll then moves the row to Claude's tab. A refusal shows its reason like a tick's.
-- | His answer for one row a "Still want these?" row lists (the bridge does it and takes the row off the list).
staleDo :: forall o m. MonadAff m => MonadBridge m => Int -> Int -> String -> String -> H.HalogenM State Action () o m Unit
staleDo id row what span = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    H.modify_ \st -> st { ticking = cons id st.ticking, tickError = Nothing }
    r <- staleTodo id row what span
    now <- H.gets _.now
    case r of
      Right _ -> do
        H.modify_ \st -> st { ticking = delete id st.ticking }
        round [ PollTodos ]
      Left e -> do
        H.modify_ \st -> st { ticking = delete id st.ticking, tickError = Just { text: errorText e, at: now } }
        failed e

passBack :: forall o m. MonadAff m => MonadBridge m => Int -> H.HalogenM State Action () o m Unit
passBack id = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    let key = show id <> ":0"
    H.modify_ \st -> st { ticking = cons id st.ticking, tickError = Nothing }
    r <- passBackTodo id (trim (fromMaybe "" (M.lookup key s0.stepDrafts)))
    now <- H.gets _.now
    case r of
      Right _ -> do
        H.modify_ \st -> st { ticking = delete id st.ticking, stepDrafts = M.delete key st.stepDrafts }
        round [ PollTodos ]
      Left e -> do
        H.modify_ \st -> st { ticking = delete id st.ticking, tickError = Just { text: errorText e, at: now } }
        failed e

-- | A step's checkbox (to-do #295): drawn at once, sent, put back on a refusal (with the reason). An input step goes only
-- | with its value. The bridge answers the row as it is now: when the last step closed it, the row is done and the toast's
-- | Undo un-ticks it (the bridge un-ticks that step too).
tickStep :: forall o m. MonadAff m => MonadBridge m => Int -> Int -> Boolean -> Maybe String -> H.HalogenM State Action () o m Unit
tickStep id n done value = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    for_ (find (\t -> t.id == id && t.stepTicks) s0.todos) \row -> do
      let
        st0 = stepAt row (n - 1)
        mark t = t { stepState = mapWithIndex (\i x -> if i == n - 1 then x { done = done, value = if done then value else Nothing } else x) (map (stepAt t) (0 .. (length t.steps - 1))) }
      unless (done && isJust st0.input && isNothing value) do
        let hold = TH.holdOf s0.now (Just n) row (TH.holdRows s0.holds s0.todos)
        focused <- liftEffect focusedTestId
        H.modify_ \st -> st { ticking = cons id st.ticking, todos = map (\t -> if t.id == id then mark t else t) st.todos, tickError = Nothing, undo = Nothing, holds = map (_ { at = st.now }) st.holds }
        r <- stepTodo id n done value
        now <- H.gets _.now
        case r of
          Right j -> do
            let fresh = obj j >>= \o -> field o "todo" >>= decodeTodo
            -- to-do #2475: the tick took it out of the tab on screen (the last step closed it, or the next step is Claude's):
            -- it stays where it is, as the bridge has it now, until he has moved on
            let moved = maybe false (\f -> tabOf f /= hold.from) fresh
            let held = moved && s0.todoTab == hold.from
            H.modify_ \st -> st
              { ticking = delete id st.ticking
              , holds = if held then filter (\h -> h.id /= id) st.holds <> [ hold { at = now } ] else st.holds
              , todos = map (\t -> if t.id == id then (if moved then fromMaybe t fresh else t { done = maybe t.done _.done fresh }) else t) st.todos -- the poll brings the rest
              , stepDrafts = M.delete (show id <> ":" <> show n) st.stepDrafts
              , undo = case fresh of
                  Just f | f.done && not row.done -> Just { id, title: row.title, done: true, dismissed: false, at: now }
                  _ -> st.undo
              }
            liftEffect (refocusTestId focused)
            round [ PollTodos ]
            liftEffect (refocusTestId focused)
          Left e -> do
            H.modify_ \st -> st { ticking = delete id st.ticking, todos = map (\t -> if t.id == id then row else t) st.todos, tickError = Just { text: errorText e, at: now } }
            liftEffect (refocusTestId focused)
            failed e

-- | Dismiss a source's row (to-do #255): hidden at once (on Done, with an un-tick), sent, put back on a refusal. The toast's
-- | Undo un-ticks it (the bridge's undo brings a dismissed row back).
dismiss :: forall o m. MonadAff m => MonadBridge m => Int -> H.HalogenM State Action () o m Unit
dismiss id = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    for_ (find (\t -> t.id == id && not t.done && elem "dismiss" (handActions t)) s0.todos) \row -> do
      H.modify_ \st -> st { ticking = cons id st.ticking, todos = map (\t -> if t.id == id then t { done = true, tab = Just "done", actions = Just [ "undo" ] } else t) st.todos, tickError = Nothing, undo = Nothing }
      r <- dismissTodo id
      now <- H.gets _.now
      case r of
        Right _ -> do
          H.modify_ \st -> st { ticking = delete id st.ticking, undo = Just { id, title: row.title, done: true, dismissed: true, at: now } }
          round [ PollTodos ]
        Left e -> do
          H.modify_ \st -> st { ticking = delete id st.ticking, todos = map (\t -> if t.id == id then row else t) st.todos, tickError = Just { text: errorText e, at: now } }
          failed e

-- | Later and Bring back (story #253): the rows move tab at once (Later; or each its owner's column, the bridge's
-- | `later.for`), are sent, and are put back as they were on a refusal (with the reason). The next poll brings the
-- | bridge's own view of them. Story #358: a group's button sends its rows in one call (POST /v1/todos/later); where that
-- | route is not open (an app that never paired, or an older bridge) each row is sent with its own action. A row already in
-- | flight is left to its own request. Answers the rows that moved (the group toast's count and Undo, to-do #2133).
moveLater :: forall o m. MonadAff m => MonadBridge m => Array Int -> Boolean -> Boolean -> H.HalogenM State Action () o m { moved :: Array Int, err :: Maybe ApiError }
moveLater ids park batch = do
  s0 <- H.get
  let rows = filter (\t -> elem t.id ids && not (elem t.id s0.ticking) && not t.done && elem (if park then "later" else "back") (handActions t)) s0.todos
  let sent = map _.id rows
  if null rows then pure { moved: [], err: Nothing }
  else do
    let
      home row = maybe (if row.kind == "for-claude" then "forClaude" else "forYou") (\l -> if l.for == "claude" then "forClaude" else "forYou") row.later
      moved t =
        if park then t { tab = Just "open", later = Just { for: if t.tab == Just "forClaude" then "claude" else "you", tag: if t.tab == Just "forClaude" then "For Claude" else "For you" }, actions = map (\as -> filter (_ /= "later") as <> [ "back" ]) t.actions }
        else t { tab = Just (home t), later = Nothing, actions = map (\as -> filter (_ /= "back") as <> [ "later" ]) t.actions }
      putBack bad = H.modify_ \st -> st { todos = map (\t -> maybe t identity (find (\x -> x.id == t.id && elem t.id bad) rows)) st.todos }
    H.modify_ \st -> st { ticking = sent <> st.ticking, todos = map (\t -> if elem t.id sent then moved t else t) st.todos, tickError = Nothing, openTodos = filter (\x -> not (elem x sent)) st.openTodos } -- review: they arrive closed, as their new neighbours are
    r0 <- if batch then laterTodos sent park else laterTodo (fromMaybe 0 (head sent)) park
    -- an older bridge or an unpaired app has no batch route: one action a row; the rows refused are put back, the first refusal said
    res <- case r0 of
      Left e | batch && routeClosed e -> foldM
        ( \acc id -> do
            x <- laterTodo id park
            pure case x of
              Right _ -> acc { moved = acc.moved <> [ id ] }
              Left err -> acc { err = if isJust acc.err then acc.err else Just err }
        )
        { moved: [], err: Nothing }
        sent
      Right j | batch -> pure { moved: movedIds j, err: Nothing } -- the bridge skips a row that cannot move: that one goes back
      Right _ -> pure { moved: sent, err: Nothing }
      Left e -> pure { moved: [], err: Just e }
    now <- H.gets _.now
    H.modify_ \st -> st { ticking = filter (\x -> not (elem x sent)) st.ticking, moveUndo = map (\u -> u { ids = filter (\x -> not (elem x res.moved)) u.ids }) st.moveUndo } -- a row he moved again is no longer the last group move's to undo
    putBack (filter (\x -> not (elem x res.moved)) sent)
    round [ PollTodos ]
    for_ res.err \e -> do
      when (null res.moved) (H.modify_ _ { tickError = Just { text: errorText e, at: now } }) -- some moved: the group's toast says how many did not, and why
      failed e
    pure res
  where
  -- the batch route is not open here (an older bridge, or an app that never paired: "the app's board may not ...")
  routeClosed = case _ of
    Missing -> true
    Refused m -> contains (Pattern "app's board may not") m
    _ -> false
  movedIds j = fromMaybe [] (toObject j >>= O.lookup "moved" >>= J1007.toArray <#> A1007.mapMaybe (\x -> JN.toNumber x <#> Int.round))

-- | Story #358: the opened row's Group field: drawn at once, sent, put back as it was on a refusal (with the reason).
setGroup :: forall o m. MonadAff m => MonadBridge m => Int -> String -> H.HalogenM State Action () o m Unit
setGroup id g = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    for_ (find (\t -> t.id == id && not t.done) s0.todos) \row -> do
      -- a name that matches a group in use (any case or spacing) takes that group's spelling
      let same = TH.groupKeyOf (row { group = Just (trim g) })
      let v = if trim g == "" then Nothing else Just (fromMaybe (trim g) (find (\n -> map _.key (TH.groupKeyOf (row { group = Just n })) == map _.key same) (let g0 = grouping s0 in g0.projects <> g0.groups)))
      H.modify_ \st -> st { ticking = cons id st.ticking, todos = map (\t -> if t.id == id then t { group = v } else t) st.todos, tickError = Nothing }
      r <- groupTodo id (fromMaybe "" v)
      now <- H.gets _.now
      H.modify_ \st -> st { ticking = delete id st.ticking }
      case r of
        Right _ -> do
          H.modify_ \st -> st { stepDrafts = M.delete ("group:" <> show id) st.stepDrafts, rowNote = Just { text: maybe ("Took #" <> show id <> " out of " <> fromMaybe "its group" row.group) (\n -> "Moved #" <> show id <> " to " <> n) v, at: now }, groupMoved = Just { id, from: fromMaybe "" row.group, at: now }, undo = Nothing, moveUndo = Nothing } -- kept until it is saved: a refusal leaves what he typed. The line says where it went: a picked project may no longer show it
          round [ PollTodos ]
        Left e -> do
          H.modify_ \st -> st { todos = map (\t -> if t.id == id then t { group = row.group } else t) st.todos, tickError = Just { text: errorText e, at: now } }
          failed e

-- | Pause, Resume or Delete on a recurring row (story #324): sent (Delete takes the row off at once), put back as it was
-- | on a refusal (with the reason). The next poll brings the bridge's own view of it (its chip, its next time).
repeatRow :: forall o m. MonadAff m => MonadBridge m => Int -> String -> H.HalogenM State Action () o m Unit
repeatRow id what = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    for_ (find (\t -> t.id == id && elem what (handActions t)) s0.todos) \row -> do
      let gone = what == "drop"
      H.modify_ \st -> st { ticking = cons id st.ticking, todos = if gone then filter (\t -> t.id /= id) st.todos else st.todos, tickError = Nothing, openTodos = if gone then delete id st.openTodos else st.openTodos }
      r <- repeatTodo id what
      now <- H.gets _.now
      case r of
        Right _ -> do
          let note = if what == "pause" then "Paused: " <> row.title <> ". No runs until you resume it." else if what == "resume" then "Resumed: " <> row.title <> ". It comes back at its next time." else "Deleted: " <> row.title <> ". Its finished runs stay in Done."
          H.modify_ \st -> st { ticking = delete id st.ticking, rowNote = Just { text: note, at: now } } -- story #324 (UI review): say what happened
          round [ PollTodos ]
        Left e -> do
          H.modify_ \st -> st { ticking = delete id st.ticking, todos = if gone then st.todos <> [ row ] else st.todos, tickError = Just { text: errorText e, at: now } }
          failed e

-- | His priority chip: drawn at once (and marked his), sent, put back as it was on a refusal (with the reason). The next
-- | poll brings the row to its place in the bridge's order.
setPriority :: forall o m. MonadAff m => MonadBridge m => Int -> String -> H.HalogenM State Action () o m Unit
setPriority id p = do
  s0 <- H.get
  unless (elem id s0.ticking) do
    for_ (find (\t -> t.id == id && not t.done) s0.todos) \row -> do
      H.modify_ \st -> st { ticking = cons id st.ticking, todos = map (\t -> if t.id == id then t { priority = p, prioMine = true } else t) st.todos, tickError = Nothing }
      r <- priorityTodo id p
      now <- H.gets _.now
      H.modify_ \st -> st { ticking = delete id st.ticking }
      case r of
        Right _ -> round [ PollTodos ]
        Left e -> do
          H.modify_ \st -> st { todos = map (\t -> if t.id == id then t { priority = row.priority, prioMine = row.prioMine } else t) st.todos, tickError = Just { text: errorText e, at: now } }
          failed e

-- | Catch up: mark rows seen (one, or Mark all's shown rows). Drawn at once (they move to Done), sent, put back on a
-- | refusal with the reason.
markTodosSeen :: forall o m. MonadAff m => MonadBridge m => Array Int -> (Array Int -> H.HalogenM State Action () o m (Either ApiError Json)) -> H.HalogenM State Action () o m Unit
markTodosSeen ids0 send = do
  s0 <- H.get
  let ids = filter (\i -> not (elem i s0.ticking)) ids0 -- one already in flight is left to its own request
  unless (null ids) do
    let was = map _.id (filter (\t -> elem t.id ids && t.unseen) s0.todos)
    H.modify_ \st -> st { ticking = ids <> st.ticking, todos = map (\t -> if elem t.id ids then t { unseen = false } else t) st.todos, tickError = Nothing }
    r <- send ids
    now <- H.gets _.now
    H.modify_ \st -> st { ticking = filter (\i -> not (elem i ids)) st.ticking }
    case r of
      Right _ -> do
        s1 <- H.get
        round ([ PollTodos ] <> (if todoGraphOn s1 then [ PollGraph ] else []))
      Left e -> do
        H.modify_ \st -> st { todos = map (\t -> if elem t.id was then t { unseen = true } else t) st.todos, tickError = Just { text: errorText e, at: now } }
        failed e

-- | His tapback on a note (#2002): drawn at once, sent ("" when it is the one already there: it comes off). On a refusal
-- | (with the reason) a fresh whole-window poll puts back what the bridge holds, never the value captured before the send:
-- | that can be stale. One at a time per note; a poll meanwhile keeps the drawn one (keepReactions).
react :: forall o m. MonadAff m => MonadBridge m => Int -> String -> H.HalogenM State Action () o m Unit
react id e = do
  s0 <- H.get
  unless (elem id s0.reacting) do
    let was = noteReaction id s0.rows
    let next = reactionAfter was e
    H.modify_ \st -> st { reacting = cons id st.reacting, rows = setReaction id next st.rows, reactOpen = Nothing, reactError = Nothing }
    readHere
    barClosed
    r <- reactNote id next
    now <- H.gets _.now
    case r of
      Right _ -> do
        H.modify_ \st -> st { reacting = delete id st.reacting }
        round [ PollThread ]
      Left err -> do
        H.modify_ \st -> st { reacting = delete id st.reacting, rev = "", reactError = Just { text: errorText err, at: now } }
        round [ PollThread ]
        failed err

-- | Story #212: his star on a message, drawn at once (and off the open Starred list at once), then sent. On a refusal a
-- | fresh whole-window poll puts back what the bridge holds; one at a time per message; a poll meanwhile keeps the drawn
-- | one (keepStars).
star :: forall o m. MonadAff m => MonadBridge m => String -> Boolean -> H.HalogenM State Action () o m Unit
star key on = do
  s0 <- H.get
  for_ (starParts key) \p -> unless (elem key s0.starring) do
    H.modify_ \st -> st { starring = cons key st.starring, rows = setStar key on st.rows, stars = if on then st.stars else filter (\x -> x.kind <> ":" <> show x.id /= key) st.stars, starError = Nothing, approval = Nothing }
    r <- starMessage p.kind p.id on
    now <- H.gets _.now
    case r of
      Right _ -> do
        H.modify_ \st -> st { starring = delete key st.starring }
        round [ PollThread ]
        open <- H.gets _.starredOpen
        when open loadStars
      Left err -> do
        H.modify_ \st -> st { starring = delete key st.starring, rows = setStar key (not on) st.rows, rev = "", starError = Just { text: errorText err, at: now } }
        round [ PollThread ]
        loadStars
        failed err

-- | Story #152: Save transcript's line (this device's last save) read again, with what the last press did.
transcriptLine :: forall o m. MonadAff m => Maybe { text :: String, warn :: Boolean } -> H.HalogenM State Action () o m Unit
transcriptLine note = do
  key <- liftEffect Kept.bridge
  m <- liftEffect (Transcript.mark key)
  now <- liftEffect nowMs
  H.modify_ \st -> st { transcript = st.transcript { line = Transcript.markLine m now, saved = m.at > 0.0, note = note } }

-- | GET /v1/board/transcript?rows=1's answer: {rows, count, last, more}; the board makes the file from the rows. An older
-- | bridge answers {markdown, ...} instead, and its file is used as it is.
transcriptAnswer :: Json -> Maybe { rows :: Json, markdown :: Maybe String, count :: Int, last :: String, more :: Boolean }
transcriptAnswer j = do
  o <- obj j
  count <- J.int o "count"
  pure { rows: fromMaybe (fromArray []) (J.field o "rows"), markdown: J.str o "markdown", count, last: J.strOr "" o "last", more: J.boolOr false o "more" }

-- | The Starred list, newest message first (GET /v1/board/stars).
loadStars :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
loadStars = do
  r <- getJson "../v1/board/stars"
  case r of
    Right j -> for_ (decodeStars j) \list -> H.modify_ _ { stars = list, starsLoaded = true }
    Left e -> failed e

-- | A row of the Starred list: back to the chat, older pages loaded until the message is there (at most 25), then
-- | scrolled to and flashed.
starJump :: forall o m. MonadAff m => MonadBridge m => String -> H.HalogenM State Action () o m Unit
starJump key = do
  -- not pinned to the bottom: a poll after the jump must not take the chat back down (review round 2)
  H.modify_ \st -> st { starredOpen = false, atBottom = false, pics = st.pics { open = false, back = Pics.NoBack } }
  let
    loadTo n = do
      s <- H.get
      when (n > 0 && s.threadMore && not (any (\r -> starKey r == key) s.rows)) do
        handleAction OlderThread
        loadTo (n - 1)
  loadTo 25
  s <- H.get
  liftAff (delay (Milliseconds 50.0)) -- the chat is drawn again first, so the bubble is there to scroll to
  if any (\r -> starKey r == key) s.rows then do
    H.modify_ _ { atBottom = false }
    jumpRow key
  else H.modify_ _ { rowNote = Just { text: "That message is no longer in the chat", at: s.now } }

-- | Story #592: Chat's Pictures opened (again: at the place he left), the newest page asked for.
picsOpen :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsOpen = do
  H.modify_ \st -> st { starredOpen = false, reactOpen = Nothing, pics = st.pics { open = true, back = Pics.NoBack } }
  liftEffect PicGrid.restore
  picsLook
  picsPage true
  picsLook

-- | One page of the list: the newest, or the one older than what is held. One at a time.
picsPage :: forall o m. MonadAff m => MonadBridge m => Boolean -> H.HalogenM State Action () o m Unit
picsPage newest = do
  s0 <- H.get
  unless s0.pics.loading do
    H.modify_ \st -> st { pics = st.pics { loading = true } }
    r <- getJson (Pics.pagePath (if newest then Nothing else Pics.oldest s0.pics))
    now <- liftEffect nowMs
    case r, either (const Nothing) Pics.decodePage r of
      Right _, Just page -> do
        H.modify_ \st -> st
          { pics = (Pics.merge newest page st.pics) { loading = false }
          -- his pictures' sizes are known from here on, so the chat keeps their room before they load
          , shotSizes = foldl (\m p -> if p.mine && p.w > 0 && p.h > 0 && not (M.member p.id m) then M.insert p.id { w: p.w, h: p.h } m else m) st.shotSizes page.pics
          }
        when newest (liftEffect PicGrid.restore)
      Left e, _ -> H.modify_ \st -> st { pics = st.pics { loading = false, failedAt = now, error = Just (Pics.picError e) } }
      _, _ -> H.modify_ \st -> st { pics = st.pics { loading = false, failedAt = now, error = Just (Pics.picError BadAnswer) } }

-- | What the grid needs now: the small pictures on screen and just past it, and the next page when its end is near or a
-- | search is on. Called when it is drawn anew, on every scroll, once a round, and when a small one's next try is due.
picsLook :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsLook = do
  s <- H.get
  when s.pics.open do
    see <- liftEffect PicGrid.look
    let n = smallMax - smallBusy s
    when (n > 0 && isJust (nextSmall s see.ids)) $ for_ (1 .. n) \_ -> H.fork smallOnes
    when (s.pics.loaded && s.pics.more && not s.pics.loading && isNothing s.pics.error && (see.end || Pics.wantsAll s.pics)) $ void $ H.fork do
      picsPage false
      picsLook
  where
  smallMax = 3 -- the browser's other connections stay free for the polls
  smallBusy s = length (filter (isJust <<< smallOf) (Set.toUnfoldable (M.keys s.picBusy)))
  nextSmall s ids = head (A1007.mapMaybe (\u -> find (\p -> p.uid == u && not p.gone && not (M.member (smallKey p.id) s.picBusy) && maybe true (isDue s.now (M.lookup (smallKey p.id) s.picTries)) (M.lookup p.id s.pics.small)) s.pics.pics) ids)
  -- one after another, the ones in view first, wherever he has scrolled to meanwhile
  smallOnes = do
    s <- H.get
    see <- if s.pics.open then liftEffect PicGrid.look else pure { ids: [], end: false }
    when (smallBusy s < smallMax) $ for_ (nextSmall s see.ids) \p -> do
      since <- picStart (smallKey p.id)
      r <- maybe (pure (Left Missing)) getImageUrl (Pics.smallPath p)
      void $ picDone (smallKey p.id) since r
      smallOnes

-- | Once a round while the pictures are open: a list that did not come is asked for again, at most every 8 s.
picsRound :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsRound = do
  s <- H.get
  now <- liftEffect nowMs
  when s.pics.open do
    when (isJust s.pics.error && now - s.pics.failedAt > 8000.0) do
      H.modify_ \st -> st { pics = st.pics { failedAt = now } }
      picsPage (not s.pics.loaded)
    picsLook

-- | A picture of the grid full screen, the found ones a swipe or a button away.
picsTap :: forall o m. MonadAff m => MonadBridge m => String -> H.HalogenM State Action () o m Unit
picsTap uid = do
  s <- H.get
  let set = Pics.found s.pics
  let stopped = find (\p -> p.uid == uid && Pics.tileOf s.pics.small p == Stopped) set
  for_ stopped \p -> picAgain (smallKey p.id) -- to-do #3784: "Tap to load it again" does what it says
  when (isNothing stopped) $ for_ (findIndex (\p -> p.uid == uid) set) \at -> do
    H.modify_ \st -> st { picViewer = Just { set: map (viewerPic st) set, at, saving: false, note: Nothing }, pics = st.pics { viewing = set, jumping = false } }
    liftEffect (PicViewer.opened at)
    picsStepped

viewerPic :: State -> Pics.Pic -> PicViewerView.Pic
viewerPic s p = { id: p.id, label: Pics.picLabel s.tz s.now p }

-- | The viewer shows another of the chat's pictures: it and its neighbours fetched, and near the last one loaded the
-- | next page, put at the end of the ones he goes through.
picsStepped :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsStepped = do
  loadImages
  s <- H.get
  for_ s.picViewer \v -> when (v.at + 5 > length s.pics.viewing && s.pics.more && not s.pics.loading) $ void $ H.fork do
    picsPage false
    st <- H.get
    let set = Pics.extend st.pics.viewing (Pics.found st.pics)
    when (isJust st.picViewer && not (null st.pics.viewing) && length set > length st.pics.viewing) do
      H.modify_ \x -> x { pics = x.pics { viewing = set }, picViewer = map _ { set = map (viewerPic x) set } x.picViewer }

-- | Show in chat: the chat loaded back to the picture's message (all of it before anything is drawn: weeks are many
-- | pages), then opened there. Until it is there the viewer stays, its button says so, and Close calls it off.
picsShow :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsShow = do
  s0 <- H.get
  for_ (s0.picViewer >>= \v -> index s0.pics.viewing v.at) \p -> unless s0.pics.jumping do
    H.modify_ \st -> st { pics = st.pics { jumping = true }, picViewer = map _ { note = Nothing } st.picViewer }
    r <- chatLoad (H.gets _.pics.jumping) p.key
    s <- H.get
    when s.pics.jumping case r of
      Left e -> H.modify_ \st -> st { pics = st.pics { jumping = false }, picViewer = map _ { note = Just ("Not shown: " <> errorText e <> ".") } st.picViewer }
      Right got | not (Find.inChat p.key got.rows) -> H.modify_ \st -> st { pics = st.pics { jumping = false }, picViewer = map _ { note = Just "That message is no longer in the chat." } st.picViewer }
      Right got -> do
        -- drawn and scrolled under the viewer (weeks of messages take a second to draw), which goes once it stands there
        H.modify_ \st -> st { rows = mergeRows got.rows st.rows, threadMore = got.more, atBottom = false, pics = st.pics { open = false, back = Pics.BackToPictures } }
        liftAff (delay (Milliseconds 50.0))
        jumpRow p.key
        H.modify_ \st -> st { searchBack = not st.atBottom, picViewer = Nothing, pics = st.pics { jumping = false, viewing = [] } }
        liftEffect PicViewer.closed
        liftEffect (PicGrid.land (domId p.key))
        loadImages

-- | The thread's pages read back until the message `key` is among the rows (at most 200 pages), from the held row after it
-- | on, so no hole is left between them. `going`: false calls it off. Nothing is drawn: the caller puts the rows in.
chatLoad :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Boolean -> String -> H.HalogenM State Action () o m (Either ApiError { rows :: Array ThreadRow, more :: Boolean })
chatLoad going key = do
  s <- H.get
  walk 200 (fromMaybe (s.now + 86400000.0) (Find.readFrom key s.rows)) s.rows s.threadMore
  where
  walk n at rows more
    | Find.inChat key rows || n <= 0 = pure (Right { rows, more })
    | otherwise = going >>= case _ of
        false -> pure (Right { rows, more })
        true -> do
          r <- getJson ("../v1/board/thread?before=" <> show (at + 1.0))
          case r, either (const Nothing) decodeThread r of
            Right j, Just th -> do
              liftEffect (History.add j)
              let
                page = th.rows.items
                next = mergeRows rows page
                bottom = oldestT page
                more' = if maybe false (\b -> maybe true (b < _) (oldestT rows)) bottom then th.more else more
                over = not th.more || Find.passed key page || maybe true (_ >= at) bottom
              if over then pure (Right { rows: next, more: more' }) else walk (n - 1) (fromMaybe at bottom) next more'
            Left e, _ -> pure (Left e)
            _, _ -> pure (Left BadAnswer)

-- | To-do #3877: a to-do's message, in the chat: loaded back to it first, then the Chat pane opened there, the message
-- | scrolled to and marked, with a way back to the to-do over it. The to-do list stays until it is there; another pane
-- | chosen meanwhile calls it off.
showInChat :: forall o m. MonadAff m => MonadBridge m => Int -> String -> H.HalogenM State Action () o m Unit
showInChat id key = findInChat key \s0 got -> do
  H.modify_ \st -> st { rows = mergeRows got.rows st.rows, threadMore = got.more, atBottom = false, starredOpen = false, lanesWas = if chatOn s0 then st.lanesWas else Just { layout: s0.layout, dock: s0.dock }, pics = st.pics { open = false, back = Pics.BackToTodo id } }
  selectPane Chat
  liftAff (delay (Milliseconds 50.0)) -- drawn first, so the bubble is there to scroll to
  jumpRow key
  H.modify_ \st -> st { searchBack = not st.atBottom }
  liftEffect (PicGrid.land (domId key))
  loadImages

-- | The chat read back to the message `key`, a line saying so meanwhile; then `act` with the state before and the rows that
-- | hold it. Another pane chosen meanwhile calls it off; one that is gone is said in words.
findInChat :: forall o m. MonadAff m => MonadBridge m => String -> (State -> { rows :: Array ThreadRow, more :: Boolean } -> H.HalogenM State Action () o m Unit) -> H.HalogenM State Action () o m Unit
findInChat key act = do
  s0 <- H.get
  unless (s0.finding == Just key) do
    let say text = H.modify_ \st -> st { rowNote = Just { text, at: st.now } }
    H.modify_ _ { finding = Just key }
    unless (Find.inChat key s0.rows) (say (Find.lookingWords key))
    let
      going = do
        s <- H.get
        let on = s.finding == Just key && s.tab == s0.tab
        when (on && isJust s.rowNote) (H.modify_ \st -> st { rowNote = map _ { at = st.now } st.rowNote }) -- the line stays while it looks
        pure on
    r <- chatLoad going key
    on <- going
    s <- H.get
    when (s.finding == Just key) do
      H.modify_ _ { finding = Nothing, rowNote = Nothing }
      when on case r of
        Left e -> say (Find.failedWords key (errorText e))
        Right got | not (Find.inChat key got.rows) -> say (Find.goneWords key)
        Right got -> act s0 got

-- | To-do #4293: a tap on a quote: the message it is of, marked, with a way back to where he is now.
quoteShow :: forall o m. MonadAff m => MonadBridge m => String -> String -> H.HalogenM State Action () o m Unit
quoteShow key tid = findInChat key \_ got -> do
  place <- placeNow tid
  s <- H.get
  when (length got.rows > length s.rows) (H.modify_ \st -> st { rows = mergeRows got.rows st.rows, threadMore = got.more })
  keepShown [ key ]
  liftAff (delay (Milliseconds 50.0))
  goThere key place
  loadImages

-- | The line that says his reply is sent: his message at the end. What the way there passes stays unread ("Go to the end").
replyShow :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
replyShow = do
  s <- H.get
  for_ (last s.stays) \x -> do
    at <- placeNow "ai.chat.replySent"
    let place = if at.focus == "" then at else at { focus = "ai.chat.composer" } -- the line is gone when he is back
    H.modify_ \st -> st { passed = max st.passed (newestNoteT st.rows), stays = if isJust x.at then [] else st.stays }
    liftEffect (Unread.skipping true)
    case x.row of
      Just key | any (\r -> starKey r == key) s.rows -> goThere key place
      _ -> do -- on its way still: it waits at the end
        H.modify_ \st -> st { pics = st.pics { back = Pics.BackToPlace place st.pics.back } }
        goEnd
        when (place.focus /= "") (liftEffect (focusTestId "ai.chat.place.back"))

-- | Where he is now, and `tid` when the keyboard pressed it (the focus goes along with him and comes back there).
placeNow :: forall o m. MonadAff m => String -> H.HalogenM State Action () o m Pics.Place
placeNow tid = do
  s <- H.get
  raw <- liftEffect Kept.hereNow
  on <- liftEffect focusedTestId
  pure { raw, end: s.atBottom, focus: if on == tid then tid else "" }

-- | The message `key` in the middle of the log and marked, the way back over it. On screen already: only marked.
goThere :: forall o m. MonadAff m => String -> Pics.Place -> H.HalogenM State Action () o m Unit
goThere key place = do
  let id = domId key
  at <- liftEffect (PicGrid.seen id)
  case at of
    "on" -> liftEffect (PicGrid.mark id)
    "" -> H.modify_ \st -> st { rowNote = Just { text: Find.goneWords key, at: st.now } }
    _ -> do
      now <- liftEffect nowMs
      H.modify_ \st -> st { jumpAt = now, atBottom = false, pics = st.pics { back = Pics.BackToPlace place st.pics.back } }
      liftEffect Kept.releasePlace
      liftEffect Unread.clearFloor
      liftAff (delay (Milliseconds 20.0)) -- the way back is drawn first: it takes its height from the log
      liftEffect (PicGrid.land id)
      liftEffect Unread.aimed
      fb <- chatFromBottom
      H.modify_ _ { atBottom = maybe false (_ <= 2.0) fb, searchBack = false }
      lookNew
      when (place.focus /= "") (liftEffect (focusTestId "ai.chat.place.back"))

-- | The way back from there.
backFromJump :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
backFromJump = do
  s <- H.get
  case s.pics.back of
    Pics.BackToPlace p was -> do
      now <- liftEffect nowMs
      on <- liftEffect focusedTestId
      H.modify_ \st -> st { jumpAt = now, atBottom = p.end, pics = st.pics { back = was } }
      liftAff (delay (Milliseconds 20.0))
      if p.end then toBottom
      else do
        ok <- liftEffect (Kept.restorePlace p.raw)
        fb <- chatFromBottom
        when ok (H.modify_ _ { atBottom = maybe false (_ <= 2.0) fb })
      liftEffect Unread.aimed
      lookNew
      -- by keyboard: to what he pressed on the way there, else to the box (this button is gone)
      let to = if p.focus /= "" then p.focus else if on == "ai.chat.place.back" then "ai.chat.composer" else ""
      when (to /= "") (liftEffect (focusTestId to))
    _ -> pure unit

-- | Story #326: the search the box holds, if it is still the newest asking (a late answer to older words is dropped).
searchRun :: forall o m. MonadAff m => MonadBridge m => Int -> H.HalogenM State Action () o m Unit
searchRun n = do
  s0 <- H.get
  let words = trim s0.search.query
  when (s0.search.open && s0.search.seq == n && SCU.length words >= Search.minChars) do
    H.modify_ \st -> st { search = st.search { loading = true } }
    r <- getJson (Search.queryPath words)
    H.modify_ \st ->
      if st.search.seq /= n then st
      else case r of
        Right j | Just a <- Search.decodeSearch j -> st { search = st.search { loading = false, asked = words, answer = Just a, error = Nothing, sel = 0 } }
        Right _ -> st { search = st.search { loading = false, error = Just (Search.searchError BadAnswer) } }
        Left e -> st { search = st.search { loading = false, error = Just (Search.searchError e) } }

-- | The box's keys: Up / Down move the highlight, Enter opens it (Esc is the board's, in `key`).
searchKey :: forall o m. MonadAff m => MonadBridge m => KE.KeyboardEvent -> H.HalogenM State Action () o m Unit
searchKey e = do
  s <- H.get
  let
    keys = if s.search.asked == trim s.search.query then maybe [] Search.hitKeys s.search.answer else []
    move d = do
      liftEffect (preventDefault (KE.toEvent e))
      let at = Search.moveSel (length keys) d s.search.sel
      H.modify_ \st -> st { search = st.search { sel = at } }
      liftEffect (scrollIntoViewById ("search-hit-" <> show at))
  case KE.key e of
    "ArrowDown" -> move 1
    "ArrowUp" -> move (-1)
    "Enter" -> for_ (index keys s.search.sel) \k -> do
      liftEffect (preventDefault (KE.toEvent e))
      searchPick k
    _ -> pure unit

-- | A hit chosen: the sheet closes; a chat message is paged back to and scrolled to (starJump); a row is found the way a
-- | #row- link finds it (rowLink: its lane, tab and folds, older finished workers paged in), and a to-do opens.
searchPick :: forall o m. MonadAff m => MonadBridge m => String -> H.HalogenM State Action () o m Unit
searchPick k = do
  H.modify_ \st -> st { search = st.search { open = false } }
  if isJust (stripPrefix (Pattern "note:") k) || isJust (stripPrefix (Pattern "msg:") k) then do
    showChat
    starJump k
    H.modify_ \st -> st { searchBack = not st.atBottom } -- UI review: one tap back to the newest
  else do
    s <- H.get
    for_ (stripPrefix (Pattern "todo:") k >>= Int.fromString) \id -> when (any (\t -> t.id == id) s.todos && not (elem id s.openTodos)) (handleAction (ToggleTodo id))
    -- UI review: a worker opens with its brief and report showing (its matched words are there); an archived one opens once paged in
    for_ (stripPrefix (Pattern "agent:") k) \id -> H.modify_ \st -> st { openAgents = if elem id st.openAgents then st.openAgents else cons id st.openAgents }
    H.modify_ \st -> st { rowLink = Just { hash: domId k, since: st.now }, rowNote = Nothing }
    rowLinkStep

-- | An opened tapback bar under the newest note can sit below the log's fold (the cards and the composer cover it): bring it in.
showBar :: forall o m. MonadAff m => Int -> H.HalogenM State Action () o m Unit
showBar id = do
  s <- H.get
  when (s.reactOpen == Just id) do
    H.modify_ _ { barFromEnd = s.atBottom }
    liftEffect (placeReactBar ("react-bar-" <> show id))
  barClosed

-- | To-do #1338 (UI review): a bar opened at the end holds the log still (#1290), and the bar itself took the log off its
-- | end; once it is closed the log goes back to its end (Huge chosen meanwhile left it 130 px up, no pill). Not when he
-- | scrolled up while it was open (ChatScrolled clears barFromEnd).
barClosed :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
barClosed = do
  s <- H.get
  when (isNothing s.reactOpen && s.barFromEnd) do
    H.modify_ _ { barFromEnd = false, atBottom = true }
    followEnd -- under his finger (a tap on a reaction) the tick's followCatchUp takes it there

withCard :: forall o m. MonadAff m => String -> (QuestionCard -> H.HalogenM State Action () o m Unit) -> H.HalogenM State Action () o m Unit
withCard id f = do
  s <- H.get
  for_ (find (\c -> c.id == id) (openCards s)) f

-- | Answer a question card (Roundhouse's body); once at a time per card. Answered (or already answered elsewhere: 409)
-- | hides it at once; any other refusal keeps the picks and says why.
answer :: forall o m. MonadAff m => MonadBridge m => QuestionCard -> Map Int (Array String) -> H.HalogenM State Action () o m Unit
answer c a = do
  readHere
  s <- H.get
  unless (elem c.id s.answering || M.size a == 0) do
    H.modify_ _ { answering = cons c.id s.answering, cardError = Nothing }
    r <- answerCard c a
    case r of
      Right _ -> done
      Left (Failed 409 _) -> done
      Left e -> do
        H.modify_ \st -> st { answering = delete c.id st.answering, cardError = Just { id: c.id, text: errorText e } }
        failed e
  where
  -- #2005: where the card was, a line says what he answered (the bridge's own "Answered: …" note takes its place)
  done = do
    now <- liftEffect nowMs
    let full = answeredText c a
    st' <- H.modify \st -> st { answering = delete c.id st.answering, answered = cons c.id st.answered, picks = M.delete c.id st.picks, cardTraces = takeEnd 20 (filter (\x -> x.key /= c.id) st.cardTraces <> [ { key: c.id, text: answeredWords full, full, at: now } ]) }
    liftEffect (Prefs.set "cardTraces" (encodeTraces st'.cardTraces))
    round [ PollStatus, PollThread ]

-- | Story #323: the hands-free button and its line (none when the app does not offer it), and why it cannot come on yet.
hfRow :: State -> Maybe { on :: Boolean, line :: Maybe HF.Line, hint :: String, known :: Boolean, canStart :: Boolean, why :: String }
hfRow s
  | not s.hfOffered = Nothing
  | otherwise = Just
      { on: HF.active s.handsFree
      , line: HF.lineOf s.handsFree
      , known: s.hfUsed
      , hint: if s.hfUsed then (if s.handsFree.phase == HF.Speaking then "Touch the screen to end." else "Touch the screen to end, or say “stop”.") else "Talk, then stop for a moment. It sends by itself and reads the answer aloud."
      , canStart: hfCanStart s
      , why:
          if not s.threadLive then "the bridge has not answered yet"
          else if s.listening || gettingReady s || s.refining then "stop dictating first"
          else if trim s.draft /= "" || not (null s.shots) then "send or clear your message first"
          else ""
      }

-- | Story #323: the switch may come on when the app offers hands-free, the bridge has answered once in this page load,
-- | and the box is empty (no words, no pictures): what he typed is never sent or read over.
hfCanStart :: State -> Boolean
hfCanStart s = s.hfOffered && s.threadLive && trim s.draft == "" && null s.shots && null s.outbox
  && not s.listening
  && not (gettingReady s)
  && not s.refining -- code review 6: not while a plain Speak runs

-- | Story #323: one input to the hands-free loop, then its effects, each turned into what exists: the app's `nrNative`
-- | messages, Send (its result read back from the state: SendNow returns nothing), a question card's answer by the tap's
-- | own path. No effect decides an Allow / Deny card.
handsFree :: forall o m. MonadAff m => MonadBridge m => HF.Input -> H.HalogenM State Action () o m Unit
handsFree input = do
  now <- liftEffect nowMs
  s <- H.get
  let r = HF.step HF.config now input s.handsFree
  H.modify_ _ { handsFree = r.model }
  for_ r.effects case _ of
    HF.Listen -> do
      H.modify_ _ { dictIn = InBox } -- its words come as Speak's do
      liftEffect (Native.post (handsFreeMessage "listen"))
    HF.Quiet -> liftEffect (Native.post (handsFreeMessage "quiet"))
    HF.End -> do
      liftEffect
        ( Native.post
            ( handsFreeEnd
                ( case r.model.phase of
                    HF.Stopped "" -> "he turned it off"
                    HF.Stopped why -> why
                    _ -> ""
                )
            )
        )
      -- to-do #3096: its microphone is off from here (the app says so a moment later): a tap on a Reply's microphone, which
      -- ends hands-free as it lands, starts Speak instead of waiting for words from the one just ended
      H.modify_ _ { listening = false, starting = false, refining = false, micPending = Nothing }
    HF.Speak x -> liftEffect (Native.post (handsFreeSpeak x))
    HF.ClearDraft -> do
      H.modify_ _ { draft = "", dictated = Nothing }
      liftEffect (Prefs.set "draft" "")
    HF.SendText t -> do
      H.modify_ _ { draft = t, dictated = Nothing, listening = false, starting = false, refining = false, micPending = Nothing }
      handleAction SendNow
      st <- H.get
      handsFree case st.sendError of
        Just e -> HF.SendFailed e
        Nothing | trim st.draft == t -> HF.SendFailed "the message could not go"
        Nothing -> HF.SendOk
      unless (st.hfUsed || isJust st.sendError) do
        H.modify_ _ { hfUsed = true }
        liftEffect (Prefs.set "hfUsed" "1")
    HF.AnswerCard a -> do
      answer a.card (M.singleton 0 [ a.label ])
      st <- H.get
      handsFree
        if elem a.card.id st.answered then HF.AnswerOk a.label
        else HF.AnswerFailed (maybe "the card was not answered" _.text st.cardError)

-- | Story #323: the loop's clock, every 250 ms while it is not idle (one at a time: `hfTicking`).
hfClock :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
hfClock = do
  liftAff (delay (Milliseconds 250.0))
  handleAction HandsFreeTick
  s <- H.get
  if HF.active s.handsFree then hfClock else H.modify_ _ { hfTicking = false }

-- | Allow / Deny a permission or blocked card (--mac-confirm); once at a time per card. The bridge answers an Allow only
-- | after its own Mac dialog closes. Decided (either way, or elsewhere first: 409) hides it; a refusal says why.
decide :: forall o m. MonadAff m => MonadBridge m => String -> Boolean -> H.HalogenM State Action () o m Unit
decide id allow = do
  s <- H.get
  unless (elem id s.answering) do
    H.modify_ _ { answering = cons id s.answering, cardError = Nothing }
    r <- decideCard id allow
    case r of
      Right _ -> done
      Left (Failed 409 _) -> done -- the card moved on; an already-open confirmation is AlreadyOpen (its code), shown below
      Left e -> do
        H.modify_ \st -> st { answering = delete id st.answering, cardError = Just { id, text: errorText e } }
        failed e
  where
  done = do
    H.modify_ \st -> st { answering = delete id st.answering, answered = cons id st.answered }
    round [ PollStatus, PollThread ]

-- | Save one bridge setting (to-do #290); the answer is the settings as they are now. A refusal (a pinned setting, a
-- | bad address) says why in the Bridge section; the typed address stays for him to fix.
-- | In the app the change goes to the app, which signs it (Face ID) and answers with an `admin` event (to-do #352).
bridgeSave :: forall o m. MonadAff m => MonadBridge m => String -> Json -> H.HalogenM State Action () o m Unit
bridgeSave key v = do
  nat <- H.gets _.native
  if nat then liftEffect (Native.post (adminMessage "set" { key, value: Just v, id: "" })) else bridgeSaveHere key v

-- | Settings closed: in the app, a host that shows only Settings (the old-bridge page) closes its sheet; if `#/settings`
-- | opened it, the hash goes back to the lane, so the next `#/settings` opens it again.
settingsClosed :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
settingsClosed = do
  s <- H.get
  h <- liftEffect getHash
  when (h == "/settings") (liftEffect (setHash ("/" <> paneSlug s.tab)))
  when s.native (liftEffect (Native.post closedMessage))

bridgeRestartHere :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
bridgeRestartHere = do
  r <- bridgeRestart
  case r of
    Right _ -> H.modify_ \st -> st { bridgeRestarting = Just st.now, bridgeError = Nothing }
    Left e -> H.modify_ _ { bridgeError = Just (errorText e) }

bridgeSaveHere :: forall o m. MonadAff m => MonadBridge m => String -> Json -> H.HalogenM State Action () o m Unit
bridgeSaveHere key v = do
  r <- bridgeSettingsSave key v
  case r of
    Right j -> H.modify_ \st -> st { bridge = maybe st.bridge Just (decodeBridgeSettings j), bridgeError = Nothing, bridgeUrl = if key == "phoneRelayUrl" then Nothing else st.bridgeUrl }
    Left e -> H.modify_ _ { bridgeError = Just (errorText e) }
  round [ PollStatus ]

-- | His pictures and files for a message (story #277 adds files). On the board on the bridge's own Mac a file that is
-- | not a picture is already there: its absolute path is typed into the box, as the terminal types a dropped file
-- | (POST /v1/board/paths: Finder's selection, else Spotlight), and nothing is uploaded. Anywhere else (the app, the
-- | relay), or when the Mac cannot find it, the file is uploaded (POST /v1/file) and rides as the bridge's
-- | "(file: …)" line. Pictures go as before: into the tray (at most maxShots pictures and files in one message), each
-- | uploaded at once; the preview is the file itself, the path comes from POST /v1/shot. One taken off while it uploads
-- | is let go.
addShots :: forall o m. MonadAff m => MonadBridge m => Array File -> H.HalogenM State Action () o m Unit
addShots files = do
  s0 <- H.get
  let docs0 = filter (not <<< Pictures.fileIsPicture) files
  -- the Mac: each file's and folder's path, typed into the box; a file it cannot find (or the app, the relay: refused)
  -- is uploaded; a folder never is (story #277 plan review)
  docs <-
    if null docs0 then pure []
    else do
      r <- if s0.native then pure (Left BadAnswer) else locateFiles (map Pictures.fileInfo (take 20 docs0))
      let
        loc = either (const Nothing) Just r
        { found, missedFiles, missedFolders } = dropSplit loc (map (\f -> { item: f, folder: Pictures.fileIsFolder f }) docs0)
      unless (null found) do
        st <- H.modify \x -> x { draft = withPaths x.draft (map (Pictures.terminalPath <<< _.path) found) }
        liftEffect (Prefs.set "draft" st.draft)
        liftEffect (boxToEnd "composer")
      let
        note = dropNote
          { found
          , missed: map (\f -> let i = Pictures.fileInfo f in { name: i.name, fits: i.size <= fileMax && not (Pictures.fileUntyped f) }) missedFiles
          , folders: map (\f -> (Pictures.fileInfo f).name) missedFolders
          , looked: isJust loc
          , finderRefused: maybe false _.finderRefused loc
          }
      -- story #277 UI review: a line about something left out stays 30 s (it is the only trace of a skipped folder)
      let at = if not (null missedFolders) || not (null missedFiles) then s0.now + 22000.0 else s0.now
      when (note /= "") (H.modify_ _ { shotNote = Just { text: note, at } })
      pure missedFiles
  s1 <- H.get
  let
    pics = filter Pictures.fileIsPicture files
    want = pics <> docs
    fit = take (room s1.shots) want
  when (length fit < length want) (H.modify_ _ { shotNote = Just { text: tooMany (room s1.shots), at: s1.now } })
  for_ fit \f -> if Pictures.fileIsPicture f then addPicture f else addFile f

-- | His words, then each path after a space, then a space (so he can type on), as the terminal does.
withPaths :: String -> Array String -> String
withPaths draft ps =
  let
    sep = if draft == "" || R277.test (R277.unsafeRegex "\\s$" R277.noFlags) draft then "" else " "
  in
    draft <> sep <> joinWith " " ps <> " "

-- | A file (story #277) into the tray, uploaded at once; one over fileMax is refused there, before a byte is read.
addFile :: forall o m. MonadAff m => MonadBridge m => File -> H.HalogenM State Action () o m Unit
addFile f = unless (Pictures.fileIsFolder f) do -- a folder is never uploaded (addShots says why); this is the one caller of /v1/file
  let info = Pictures.fileInfo f
  st <- H.modify \st -> st { shotN = st.shotN + 1 }
  let n = st.shotN
  let big = info.size > fileMax
  H.modify_ \x -> x { shots = x.shots <> [ (picture n "") { file = Just { name: info.name, size: info.size }, error = if big then Just tooBigText else Nothing, again = not big } ] }
  unless big $ void $ H.fork $ whenM (awaitTurn n) do
    bytes <- liftAff (attempt (Pictures.fileBytes f))
    case bytes of
      Left err -> setShot n _ { error = Just (if Pictures.fileUntyped f then folderUnread else message err), again = false } -- a folder the browser did not mark (a paste) cannot be read: say what to do
      Right b -> upLoop n (\progress -> uploadFile progress info.name b) (\u sh -> sh { path = Just u.path, line = Just u.line })

-- | A file the app's picker found too big (story #277): in the tray with why, so he sees it and takes it off.
addTooBig :: forall o m. MonadAff m => { name :: String, size :: Number } -> H.HalogenM State Action () o m Unit
addTooBig f = do
  s <- H.get
  when (room s.shots > 0) do
    st <- H.modify \x -> x { shotN = x.shotN + 1 }
    H.modify_ \x -> x { shots = x.shots <> [ (picture st.shotN "") { file = Just f, error = Just tooBigText, again = false } ] }

tooBigText :: String
tooBigText = "too big: a file is at most 10 MB"

addPicture :: forall o m. MonadAff m => MonadBridge m => File -> H.HalogenM State Action () o m Unit
addPicture = addPictureFrom Nothing

-- | from: a screenshot the app took by itself (story #512) and where; made ready at once, but uploaded only after Send.
addPictureFrom :: forall o m. MonadAff m => MonadBridge m => Maybe Capture.Place -> File -> H.HalogenM State Action () o m Unit
addPictureFrom from = void <<< addPictureAs (\n url -> maybe (picture n url) (screenshot n url) from)

-- | Into the tray as this tile; its number there.
addPictureAs :: forall o m. MonadAff m => MonadBridge m => (Int -> String -> Shot) -> File -> H.HalogenM State Action () o m Int
addPictureAs tile f = do
  url <- liftEffect (Pictures.objectUrl f)
  st <- H.modify \st -> st { shotN = st.shotN + 1 }
  let n = st.shotN
  H.modify_ \x -> x { shots = x.shots <> [ tile n url ] }
  void $ H.fork $ whenM (awaitTurn n) do
    -- to-do #2270: in the app or on a relay profile (every 1.8 KB a relay message) a picture goes smaller
    prep <- liftAff (attempt (Pictures.prepImage st.native f))
    case prep of
      Left err -> setShot n _ { error = Just (message err), again = false }
      Right p -> do
        small <- liftAff (Pictures.thumbUrl p.bytes p.mime)
        here <- inTray n
        case here of
          Nothing -> dropImageUrl small
          Just _ -> do
            -- to-do #3253: the viewer opens it whole from the tray, before (or without) its upload
            full <- liftEffect (Pictures.bytesUrl p.bytes p.mime)
            setShot n _ { url = small, full = full }
            dropImageUrl url
            whenM (awaitSend n) (uploadPicture n p)
  pure n

-- | A picture made ready goes up, wherever it is held (Chat's tray or the capture), until it is up or let go.
uploadPicture :: forall o m. MonadAff m => MonadBridge m => Int -> Pictures.Prepared -> H.HalogenM State Action () o m Unit
uploadPicture n p = do
  sz <- liftAff (Pictures.bytesSize p.bytes p.mime) -- to-do #2271: its box in the sent message
  upLoop n (\progress -> uploadShot progress p.mime p.bytes) (\path sh -> sh { path = Just path })
  up <- inTray n
  for_ (up >>= _.path >>= shotName) \name -> do
    keepShotSize name sz
    -- to-do #2291: its own bytes draw the sent message at once (never fetched back) and are kept on the device
    full <- case up of
      Just sh | sh.full /= "" -> pure sh.full
      _ -> liftEffect (Pictures.bytesUrl p.bytes p.mime)
    setShot n _ { full = full }
    bridge <- liftEffect Kept.bridge
    liftEffect (PicCache.put bridge name full)

-- | To-do #2270: "a picture could not be uploaded" over the box goes once he tries it again or takes it off.
clearPictureFailed :: Maybe String -> Maybe String
clearPictureFailed e = if e == Just pictureFailed then Nothing else e

-- | One picture or file being sent, changed, wherever it is held: Chat's tray or the capture (story #512). Nothing when it
-- | was taken off.
setShot :: forall o m. Int -> (Shot -> Shot) -> H.HalogenM State Action () o m Unit
setShot n f = do
  H.modify_ \x -> x { shots = map (\sh -> if sh.n == n then f sh else sh) x.shots }
  setCapture n \c -> c { shot = f c.shot }

setCapture :: forall o m. Int -> (Capture.Cap -> Capture.Cap) -> H.HalogenM State Action () o m Unit
setCapture n f = H.modify_ \x -> x { capture = map (\c -> if c.shot.n == n then f c else c) x.capture }

-- | To-do #2271: one of his pictures' sizes, kept (Pictures.keepSize) and drawn from now on.
keepShotSize :: forall o m. MonadAff m => String -> { w :: Int, h :: Int } -> H.HalogenM State Action () o m Unit
keepShotSize name sz = when (sz.w > 0 && sz.h > 0) do
  liftEffect (Pictures.keepSize name sz.w sz.h)
  H.modify_ \x -> x { shotSizes = M.insert name sz x.shotSizes }

-- | Is it still held (Chat's tray, or the capture)?
inTray :: forall o m. Int -> H.HalogenM State Action () o m (Maybe Shot)
inTray n = H.gets \s -> find (\x -> x.n == n) (s.shots <> maybe [] (pure <<< _.shot) s.capture)

captureOpen :: State -> Boolean
captureOpen s = maybe false (not <<< _.going) s.capture

-- | Story #512: the picture once made ready and Send pressed, whichever comes last: kept on the device first (a reload goes
-- | on from there), uploaded by the tray's own loop, then queued as one message.
captureGo :: forall o m. MonadAff m => MonadBridge m => Int -> H.HalogenM State Action () o m Unit
captureGo n = do
  s <- H.get
  case s.capture of
    Just c | c.shot.n == n, c.going, not c.started, Just p <- c.prep -> void $ H.fork do
      when (c.kept == Nothing) do
        bridge <- liftEffect Kept.bridge
        ok <- liftAff (PicCache.waitPut bridge p.bytes p.mime)
        here <- inTray n
        if isNothing here then liftEffect (PicCache.waitDrop bridge) -- let go meanwhile
        else do
          let words = Capture.encodeWaiting c
          liftEffect (when ok (Prefs.set "capture" words))
          back <- liftEffect (Prefs.get "capture")
          setCapture n _ { kept = Just (ok && back == Just words) }
      whenM (awaitBoard n) do
        setCapture n _ { started = true }
        uploadPicture n p
        captureQueue n
    _ -> pure unit

-- | Phase 5: from a problem page nothing can go (the bridge refuses this page): the capture waits, kept, until the board
-- | works again, also over a reload (so not before the bridge's first answer, or its first silence). False once let go.
awaitBoard :: forall o m. MonadAff m => Int -> H.HalogenM State Action () o m Boolean
awaitBoard n = do
  here <- inTray n
  s <- H.get
  if isNothing here then pure false
  else if s.problem == Nothing && (s.lastOk > 0.0 || s.failures > 0) then pure true
  else liftAff (delay (Milliseconds 300.0)) *> awaitBoard n

-- | It is up: one message with its note, its place and the picture, at the end of the queue. Chat's box and tray stay.
captureQueue :: forall o m. MonadAff m => MonadBridge m => Int -> H.HalogenM State Action () o m Unit
captureQueue n = do
  s <- H.get
  case s.capture of
    Just c | c.shot.n == n, Just path <- c.shot.path -> do
      now <- liftEffect nowMs
      let
        key = s.outboxKey + 1
        o = { key, text: captured { note: c.note, from: c.from, path }, words: trim c.note, pics: 1, reply: _.reply <$> c.about, answers: c.about >>= \a -> if a.question then Just false else Nothing {- a screenshot is never an answer -} , chip: _.chip <$> c.about, qid: Nothing, capture: true, at: now, tries: 0, nextAt: 0.0, error: Nothing, inFlight: false }
        pic = if c.shot.full == "" then Nothing else shotName path
      st' <- H.modify \st -> st { capture = Nothing, outbox = st.outbox <> [ o ], outboxKey = key, images = maybe st.images (\k -> M.insert k c.shot.full st.images) pic, sentPics = maybe st.sentPics (\k -> M.insert key [ k ] st.sentPics) pic }
      saveOutbox st' -- first the queue, then what was kept: closing between the two never loses it
      readHere
      captureForget
      liftEffect (PicCache.revoke c.shot.url)
      captureLineShown
      flushOutbox
    _ -> pure unit

-- | The capture is let go: Cancel, or Discard while it goes up (the upload sees it is gone). to-do #3292: a microphone that
-- | was on for its note goes off with it, and no late word lands anywhere.
captureDrop :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
captureDrop = do
  s <- H.get
  when (s.dictIn == InNote) do
    when (dictBusy s) (liftEffect (Native.post (dictationMessage "cancel" "")))
    H.modify_ _ { dictIn = Nowhere, listening = false, starting = false, refining = false, micPending = Nothing, dictated = Nothing, sendWaiting = Nothing }
  H.modify_ _ { capture = Nothing, captureLeaving = false }
  for_ s.capture \c -> for_ [ c.shot.url, c.shot.full ] \u -> liftEffect (PicCache.revoke u)
  captureForget

captureForget :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
captureForget = liftEffect do
  Prefs.remove "capture"
  Kept.bridge >>= PicCache.waitDrop

-- | After a reload: the one that was being sent goes on from its start, from what the device kept.
captureRestore :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
captureRestore = do
  kept <- liftEffect (Prefs.get "capture")
  for_ (kept >>= Capture.decodeWaiting) \w -> void $ H.fork do
    bridge <- liftEffect Kept.bridge
    p <- liftAff (PicCache.waitGet bridge)
    if not p.ok then do
      captureForget
      captureSay { text: "A screenshot was not sent: this device no longer has it. Take it again.", sent: false }
    else do
      url <- liftEffect (Pictures.bytesUrl p.bytes p.mime)
      st <- H.modify \st -> st { shotN = st.shotN + 1 }
      H.modify_ _ { capture = Just { shot: picture st.shotN url, place: w.place, from: w.from, about: w.about, why: Nothing, hint: Nothing, got: Capture.ThisPage, note: w.note, prep: Just { bytes: p.bytes, mime: p.mime }, going: true, started: false, kept: Just true } }
      captureLineShown
      captureGo st.shotN

-- | The picture is asked for: from the app, or the page draws itself.
captureAsk :: forall o m. MonadAff m => MonadBridge m => Capture.Way -> CaptureFor -> H.HalogenM State Action () o m Unit
captureAsk way a = do
  at <- liftEffect nowMs
  H.modify_ _ { captureAsked = Just at, captureFor = Just a, captureSaid = Nothing }
  liftEffect (Draw.cameraHidden true)
  case way of
    Capture.AppTakes -> do
      void $ H.fork do -- an app that never answers is never a dead button
        liftAff (delay (Milliseconds 80.0)) -- a frame without the camera has been drawn
        liftEffect (Native.post captureMessage)
        liftAff (delay (Milliseconds 5000.0))
        still <- H.gets _.captureAsked
        when (still == Just at) captureMissed
    Capture.PageDraws w -> do
      secret <- H.gets secretOf
      captureTaken a =<< captureDrawn { said: Nothing, why: if w.share && isNothing secret then Capture.DidNotWork else Capture.CannotHere }

-- | What came of a try to take the picture.
type Taken = { got :: Capture.Got, file :: Maybe File, why :: Maybe Capture.Why, hint :: Maybe String }

-- | The camera button's picture is in: into the message he is writing, or the sheet (Capture.joins, the one place that
-- | decides, for the app and the browser alike; asked now, so words dictated since the tap count).
captureTaken :: forall o m. MonadAff m => MonadBridge m => CaptureFor -> Taken -> H.HalogenM State Action () o m Unit
captureTaken a r = do
  s <- H.get
  if joinsNow s then captureJoin a r
  else captureShow a r

-- | Into Chat's tray: no sheet, and the words, the caret and a dictation that runs are left alone.
captureJoin :: forall o m. MonadAff m => MonadBridge m => CaptureFor -> Taken -> H.HalogenM State Action () o m Unit
captureJoin a r = do
  liftEffect (Draw.cameraHidden false)
  s <- H.get
  now <- liftEffect nowMs
  let
    seen = chatSeenOf s
    j = Capture.joined { got: isJust r.file, room: room s.shots, hint: r.hint, chatSeen: seen }
  H.modify_ \st -> (closePopovers st) { captureAsked = Nothing, captureFor = Nothing, workFiltersOpen = false }
  n <- case r.file of
    Just f | j.take -> Just <$> addPictureAs (\n url -> joining n url (Capture.placeFrom a.origin) (Capture.shotFrom a.origin)) f
    _ -> pure Nothing
  -- in front of Chat the words go over its box, where its other notes are
  H.modify_ \st -> st
    { shotSaid = Just { text: j.text, go: not seen, quiet: seen, undo: if j.undo then { n: _, btn: a.btn } <$> n else Nothing, at: now }
    , shotNote = if seen && j.shown then Just { text: j.text, at: now } else st.shotNote
    }
  liftEffect (placeQuiet "shot-said")

-- | The page draws itself. `said`: a line for the sheet; `why`: when it could not.
captureDrawn :: forall o m. MonadAff m => { said :: Maybe String, why :: Capture.Why } -> H.HalogenM State Action () o m Taken
captureDrawn o = do
  secret <- H.gets secretOf
  d <- liftAff Draw.draw
  -- a secret that is on the screen and was not covered: no picture at all
  let safe = isNothing secret || d.blanked > 0
  pure
    if d.ok && safe then { got: Capture.ThisPage, file: head d.files, why: Nothing, hint: o.said <> map (if isJust o.said then (" " <> _) else identity) (Capture.drawnHint { missing: d.missing, blanked: d.blanked }) }
    else { got: Capture.Chosen, file: Nothing, why: Just o.why, hint: Nothing }

-- | The browser's own picture (its own question comes first). None: the board's own is back in the sheet, and it says so.
captureGrab :: forall o m. MonadAff m => MonadBridge m => CaptureFor -> H.HalogenM State Action () o m Unit
captureGrab a = do
  at <- liftEffect nowMs
  H.modify_ _ { captureAsked = Just at, captureFor = Just a, captureSaid = Nothing }
  liftEffect (Draw.cameraHidden true)
  r <- liftAff Tab512.grab
  case r.got of
    "page" -> captureShow a { got: Capture.ThisPage, file: head r.files, why: Nothing, hint: if r.moved then Just "The browser's sharing bar made the page a little shorter in this picture." else Nothing }
    "other" -> captureShow a { got: Capture.OtherWindow, file: head r.files, why: Nothing, hint: Just "This may not be the board: it is what you picked in the browser. Cancel to pick again." }
    "no" -> captureShow a =<< captureDrawn { said: Just Capture.stillDrawn, why: Capture.SaidNo }
    _ -> captureShow a =<< captureDrawn { said: Just Capture.stillDrawn, why: Capture.DidNotWork }

-- | The sheet, with the picture (made ready to send at once) or with why there is none.
captureShow :: forall o m. MonadAff m => MonadBridge m => CaptureFor -> Taken -> H.HalogenM State Action () o m Unit
captureShow a r = do
  liftEffect (Draw.cameraHidden false)
  s <- H.get
  for_ s.capture \c -> liftEffect (PicCache.revoke c.shot.url) -- another picture chosen
  url <- maybe (pure "") (liftEffect <<< PicCache.blobUrl <<< toBlob) r.file
  touch <- liftEffect (deviceKind >>= fingerTyping)
  let n = s.shotN + 1
  -- to-do #3292: the sheet comes up over a box that listens only from a problem page (joinsNow), where its Stop cannot be seen
  when (s.dictIn == InBox && (s.listening || gettingReady s)) (liftEffect (Native.post (dictationMessage "stop" "")))
  H.modify_ \st -> (closePopovers st)
    { shotN = n
    , workFiltersOpen = false -- it is in the picture (to-do #3383)
    , captureAsked = Nothing
    , captureLeaving = false
    , captureFor = Just a
    , capture = Just { shot: (picture n url) { held = true }, place: Capture.placeWords r.got a.origin, from: Capture.shotFromGot r.got a.origin, about: a.about, why: r.why, hint: r.hint, got: r.got, note: a.note, prep: Nothing, going: false, started: false, kept: Nothing }
    }
  liftEffect (focusById (if touch || isJust r.why then "capture-title" else "capture-note")) -- on a phone the keyboard would cover Send
  for_ r.file \f -> void $ H.fork do
    prep <- liftAff (attempt (Pictures.prepImage s.native f))
    case prep of
      Left err -> setShot n _ { error = Just (message err), again = false }
      Right p -> do
        setCapture n _ { prep = Just p }
        captureGo n

captureMissed :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
captureMissed = do
  liftEffect (Draw.cameraHidden false)
  H.modify_ _ { captureAsked = Nothing, captureFor = Nothing }
  captureSay { text: "Couldn't take the picture. Tap the camera again", sent: false }

captureSay :: forall o m. MonadAff m => { text :: String, sent :: Boolean } -> H.HalogenM State Action () o m Unit
captureSay d = do
  at <- liftEffect nowMs
  H.modify_ _ { captureSaid = Just { text: d.text, sent: d.sent, at } }
  captureLineShown

-- | The status line at the foot of the page, which makes room for it (Utils.Quiet).
captureLineShown :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
captureLineShown = liftEffect (dockLine "capture-line")

-- | Waits until it may start (ShotHelpers.myTurn): true then; false once it is taken off.
awaitTurn :: forall o m. MonadAff m => Int -> H.HalogenM State Action () o m Boolean
awaitTurn n = do
  shots <- H.gets _.shots
  if not (any (\x -> x.n == n) shots) then pure false
  else if myTurn n shots then pure true
  else liftAff (delay (Milliseconds 60.0)) *> awaitTurn n

-- | Story #512: a held screenshot waits for Send, then for its turn; anything else goes on at once. False once taken off.
awaitSend :: forall o m. MonadAff m => Int -> H.HalogenM State Action () o m Boolean
awaitSend n = go false
  where
  go waited = inTray n >>= case _ of
    Nothing -> pure false
    Just sh
      | sh.held -> liftAff (delay (Milliseconds 300.0)) *> go true
      | waited -> awaitTurn n
      | otherwise -> pure true

-- | To-do #2270: one picture's or file's upload until it is up or he takes it off. How much is sent goes on its tile as
-- | it goes (ShotSent). One the road dropped (no answer, a busy or broken answer: Outbox.retryable) is tried again by
-- | itself after 2, 4, 8, 16 then every 30 s (retryWait), from the start with the same bytes (a picture is never
-- | prepared twice), and Send waits for it (the message goes once every picture is up). Any other answer (too big, the
-- | bridge's no) is a failure for good: its line says why, and Try again goes again. Taken off, it is let go.
upLoop :: forall o m a. MonadAff m => MonadBridge m => Int -> ((Number -> Effect Unit) -> H.HalogenM State Action () o m (Either ApiError a)) -> (a -> Shot -> Shot) -> H.HalogenM State Action () o m Unit
upLoop n go ok = do
  { emitter, listener } <- liftEffect HS.create
  sid <- H.subscribe (emitter <#> ShotSent n)
  r <- go (HS.notify listener)
  H.unsubscribe sid
  here <- inTray n
  for_ here \_ -> case r of
    Right a -> setShot n (ok a)
    Left e -> do
      failed e
      now <- liftEffect nowMs
      online <- liftEffect browserOnline
      if retryable e then setShot n \sh -> sh { tries = sh.tries + 1, retryAt = now + retryWait (sh.tries + 1), why = if online then busyWords e else "no connection", sent = -1.0 }
      else do
        setShot n _ { error = Just (errorText e), retryAt = 0.0, sent = -1.0 }
        -- UI review 2: a send that waits says again why it cannot go (never "Waiting…" with nothing on its way)
        H.modify_ \st -> if st.sendWhenUp && any (\x -> x.n == n) st.shots then st { sendError = Just pictureFailed } else st
      whenM (awaitTry n) (upLoop n go ok)

-- | Why a try did not go, in his words: a 429 (the relay's "slow down", to-do #2270) is the bridge being busy.
busyWords :: ApiError -> String
busyWords = case _ of
  Failed 429 _ -> "the bridge is busy with another upload"
  e -> errorText e

-- | Waits until the next try is due (or Try now / Try again was pressed): true then; false once it is taken off.
awaitTry :: forall o m. MonadAff m => Int -> H.HalogenM State Action () o m Boolean
awaitTry n = do
  liftAff (delay (Milliseconds 250.0))
  here <- inTray n
  now <- liftEffect nowMs
  case here of
    Nothing -> pure false
    Just sh
      | isJust sh.error || sh.retryAt > now -> awaitTry n
      | otherwise -> do
          when (sh.retryAt > 0.0) (setShot n _ { retryAt = 0.0 })
          pure true

-- | Fetch each picture on screen (the chat's notes while Chat is shown, an open agent row's) that is not held, and the
-- | ones whose next try is due (to-do #3784: Component.ImagesHelpers has when); one whose file is gone never again.
loadImages :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
loadImages = do
  s <- H.get
  bridge <- liftEffect Kept.bridge
  -- story #592: far back in a long chat the pictures around what he reads are the ones held, not the newest
  near <- if chatOn s && not (chatAside s) && not s.atBottom && length (noteImages s.rows) > maxImages then liftEffect PicGrid.chatAt else pure ""
  let
    -- to-do #3253: the pictures open full screen come last (the newest are kept), so none of them is let go meanwhile
    -- story #592: of the chat's pictures (hundreds in one set) only the one shown and two on either side
    viewing = maybe [] (\v -> map _.id (if null s.pics.viewing then v.set else A1007.slice (max 0 (v.at - 2)) (v.at + 3) v.set)) s.picViewer

    wanted :: Array Image
    wanted = let w = partition (\i -> elem i.id viewing) onScreen in w.no <> w.yes <> map (\id -> { id, w: 0, h: 0 }) viewing
    openRows = WorkRows.openIds s.openAgents (workLines s).work s.agents.agents -- once, not for each of the agents
    onScreen = (if chatOn s then noteImages (nearestLast (\r -> domId (starKey r) == near) s.rows) <> sentImages s else []) <> concatMap (\a -> if elem a.id openRows then a.images else []) s.agents.agents <> concatMap (\t -> if elem t.id s.openTodos then t.images else []) s.todos
    plan = imagePlan (if near == "" then maxImages else nearImages) (map _.id wanted) s.images
    kept = Set.fromFoldable (M.keys plan.keep)
    gone = Set.union s.picGone (Set.fromFoldable (map _.id (filter _.gone s.pics.viewing)))
    ask = filter (\id -> not (Set.member id gone)) plan.fetch <> filter (\id -> maybe false (isDue s.now (M.lookup id s.picTries)) (M.lookup id s.images)) (Set.toUnfoldable kept)
    lost = filter (\id -> Set.member id gone) plan.fetch
    todo = (if near == "" then identity else reverse) $ A1007.mapMaybe (\im -> (\path -> { im, path }) <$> imagePath im) (nubByEq (\x y -> x.id == y.id) (filter (\i -> elem i.id ask) wanted))
  -- pictures that left the screen (a row closed, Chat hidden, a note out of the window, past the cap) let their bytes go
  H.modify_ $ settled \st ->
    let
      stay = M.filterKeys (\k -> M.member k plan.keep || not (M.member k s.images)) st.images
    in
      if null todo && null lost && M.size stay == M.size st.images then st
      else st
        { images = foldl (\m id -> M.insert id imageGone m) (foldl (\m f -> M.insert f.im.id imageLoading m) stay todo) lost
        , picQueue = filter (\f -> M.member f.im.id stay && not (any (\t -> t.im.id == f.im.id) todo)) st.picQueue <> todo
        }
  for_ plan.revoke dropImageUrl
  -- to-do #2291: the pictures come off the round (the next poll, with a new note, waited for every one of them) and two
  -- at a time (the browser's other connections stay free for the polls); each from the device's copy when it has one
  unless (null todo) $ for_ (1 .. bigMax) \_ -> H.fork nextBig
  where
  -- his queued messages' pictures (to-do #2291): kept while they wait to land
  sentImages st = map shotImage (concatMap (\o -> fromMaybe [] (M.lookup o.key st.sentPics)) st.outbox)

  bigMax = 2
  -- one after another; the one open full screen first
  nextBig = do
    s <- H.get
    let shown = s.picViewer >>= PicViewerView.shown <#> _.id
    let busy = length (filter (isNothing <<< smallOf) (Set.toUnfoldable (M.keys s.picBusy)))
    let turn = filter (\f -> not (M.member f.im.id s.picBusy)) s.picQueue
    when (busy < bigMax) $ for_ (find (\f -> Just f.im.id == shown) turn <|> head turn) \f -> do
      H.modify_ \st -> st { picQueue = filter (\q -> q.im.id /= f.im.id) st.picQueue }
      bridge <- liftEffect Kept.bridge
      since <- picStart f.im.id
      kept <- liftAff (PicCache.get bridge f.im.id)
      r <- if kept /= "" then pure (Right kept) else getImageUrl f.path
      landed <- picDone f.im.id since r
      for_ landed \url -> do
        -- to-do #2271: one of his pictures not sized yet is measured once, so it keeps its box from the next open
        st <- H.get
        when (f.im.w <= 0 && not (M.member f.im.id st.shotSizes)) do
          sz <- liftAff (Pictures.urlSize url)
          keepShotSize f.im.id sz
        when (kept == "") (liftEffect (PicCache.put bridge f.im.id url))
      nextBig

-- ---------------------------------------------------------------- a picture's tries (to-do #3784)

-- | What a picture is held as, by its key (a small one's: smallKey).
picAt :: String -> State -> Maybe String
picAt key s = case smallOf key of
  Just id -> M.lookup id s.pics.small
  Nothing -> M.lookup key s.images

picPut :: String -> String -> State -> State
picPut key u s = case smallOf key of
  Just id -> s { pics = s.pics { small = M.insert id u s.pics.small } }
  Nothing -> s { images = M.insert key u s.images }

-- | A fetch begins; its start is its name (picDone).
picStart :: forall o m. MonadAff m => String -> H.HalogenM State Action () o m Number
picStart key = do
  since <- liftEffect nowMs
  H.modify_ \st -> picPut key imageLoading st { picBusy = M.insert key since st.picBusy }
  pure since

-- | A fetch ended: its object URL is drawn (answered here), or its next try is set. One given up meanwhile (picsBack)
-- | still counts when it brought the picture first, never when it failed; one nobody wants any more lets its bytes go.
picDone :: forall o m. MonadAff m => MonadBridge m => String -> Number -> Either ApiError String -> H.HalogenM State Action () o m (Maybe String)
picDone key since r = do
  now <- liftEffect nowMs
  s <- H.get
  let
    mine = M.lookup key s.picBusy == Just since
    wanted = maybe false (\u -> u == "" || trying u) (picAt key s)
  when mine (H.modify_ \st -> st { picBusy = M.delete key st.picBusy })
  case r of
    Right url
      | wanted -> do
          H.modify_ (picPut key url)
          pure (Just url)
      | otherwise -> dropImageUrl url $> Nothing
    Left e -> do
      when (mine && wanted) do
        H.modify_ (picFailed now key e)
        case e of
          Unreachable -> pure unit -- a big picture that timed out says nothing about the bridge: the rounds do
          _ -> failed e
      pure Nothing

picFailed :: Number -> String -> ApiError -> State -> State
picFailed now key e st =
  let
    f = afterFail now e (fromMaybe noTry (M.lookup key st.picTries))
    lost = f.look == imageGone
    st' = picPut key f.look st { picTries = M.insert key f.retry st.picTries }
  in
    if not lost then st'
    else case smallOf key of
      Just id -> st' { picGone = Set.insert id st'.picGone, pics = st'.pics { pics = map (\x -> if x.id == id then x { gone = true } else x) st'.pics.pics } }
      Nothing -> st' { picGone = Set.insert key st'.picGone }

-- | The keys of the pictures held as something `is` says yes to.
picKeys :: (String -> Boolean) -> State -> Array String
picKeys is s = Set.toUnfoldable (M.keys (M.filter is s.images)) <> map smallKey (Set.toUnfoldable (M.keys (M.filter is s.pics.small)))

-- | Every second: the pictures whose next try is due.
picsDue :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsDue = do
  s <- H.get
  let due = filter (\k -> isDue s.now (M.lookup k s.picTries) imageWaiting) (picKeys (_ == imageWaiting) s)
  when (any (isNothing <<< smallOf) due) loadImages
  when (s.pics.open && any (isJust <<< smallOf) due) picsLook

-- | The app is in front again, or the connection came back or changed: every picture that is not here is asked for, a
-- | few at a time, with all its tries again. A fetch begun over 10 s ago may hang on the old connection: it gives its
-- | turn up.
picsBack :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
picsBack = do
  now <- liftEffect nowMs
  s <- H.get
  let old = Set.toUnfoldable (M.keys (M.filter (\t -> now - t > 10000.0) s.picBusy)) :: Array String
  let keys = picKeys (\u -> u == "" || u == imageWaiting) s <> filter (\k -> maybe false trying (picAt k s)) old
  unless (null keys && null old) do
    H.modify_ \st -> foldl (\x k -> picPut k imageWaiting x { picTries = M.alter (Just <<< kicked <<< fromMaybe noTry) k x.picTries }) st { now = now, picBusy = foldl (flip M.delete) st.picBusy old } keys
    picsDue

-- | Pictures that did not come scrolled into view (or stepped to full screen): one try each.
picsPeek :: forall o m. MonadAff m => MonadBridge m => Array String -> H.HalogenM State Action () o m Unit
picsPeek keys = do
  now <- liftEffect nowMs
  s <- H.get
  let ours = A1007.mapMaybe (\k -> (\u -> { k, u }) <$> (picAt k s >>= \u -> if u == "" || u == imageWaiting then Just u else Nothing)) keys
  let ready = filter (\x -> x.u /= "" || (peeked x.u (fromMaybe noTry (M.lookup x.k s.picTries))).due <= now) ours -- too soon: it keeps its tap
  unless (null ready) do
    H.modify_ \st -> foldl (\x y -> picPut y.k imageWaiting x { picTries = M.alter (Just <<< peeked y.u <<< fromMaybe noTry) y.k x.picTries }) st { now = now } ready
    picsDue

-- | "Tap to load it again": at once, with all its tries.
picAgain :: forall o m. MonadAff m => MonadBridge m => String -> H.HalogenM State Action () o m Unit
picAgain key = do
  now <- liftEffect nowMs
  s <- H.get
  when (picAt key s == Just "") do
    H.modify_ \st -> picPut key imageWaiting st { now = now, picTries = M.insert key noTry st.picTries }
    picsDue

-- | The bytes came but cannot be drawn (cut short, or their object URL died with the app asleep): the kept copy goes and
-- | it is tried again as one that did not come.
picBroken :: forall o m. MonadAff m => MonadBridge m => String -> String -> H.HalogenM State Action () o m Unit
picBroken key url = do
  now <- liftEffect nowMs
  s <- H.get
  when (picAt key s == Just url) do
    bridge <- liftEffect Kept.bridge
    when (isNothing (smallOf key)) (liftEffect (PicCache.remove bridge key))
    H.modify_ (picFailed now key BadAnswer)
    dropImageUrl url

-- | Note when each open question card was first drawn (the one-tap arm delay); `fresh` (Chat just shown) draws all anew.
drawCards :: forall o m. MonadAff m => Boolean -> H.HalogenM State Action () o m Unit
drawCards fresh = do
  now <- liftEffect nowMs
  H.modify_ $ settled \st ->
    let
      armed = armCards now (map _.id (openCards st)) (if fresh || not (chatOn st) then M.empty else st.drawnAt)
    in
      if armed == st.drawnAt then st else st { drawnAt = armed }

-- ---------------------------------------------------------------- helpers

nowMs :: Effect Number
nowMs = JSDate.getTime <$> JSDate.now

maybeOr :: forall a b. b -> (a -> b) -> Maybe a -> b
maybeOr d f = case _ of
  Just a -> f a
  Nothing -> d

maybe0 :: forall a. (a -> Number) -> Maybe a -> Number
maybe0 f = case _ of
  Just a -> f a
  Nothing -> 0.0

maybe'' :: forall a. (a -> String) -> Maybe a -> String
maybe'' f = case _ of
  Just a -> f a
  Nothing -> ""

clock :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
clock = do
  d <- liftEffect JSDate.now
  tz <- liftEffect (JSDate.getTimezoneOffset d)
  hid <- liftEffect pageHidden -- to-do #3954: web-html's visibilityState reads readyState, so it always said Visible
  -- not on the screen: nothing is asked for, but what he sent still goes, and Hands-free still hears its answer
  H.modify_ \s -> s { now = JSDate.getTime d, tz = tz, visible = not hid || not (null s.outbox) || HF.active s.handsFree }

readHash :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
readHash = do
  h0 <- liftEffect getHash
  -- to-do #352: #/settings opens Settings (the page an app shows for Settings alone, and the app's "open Settings");
  -- the lane stays as it was
  when (h0 == "/settings") do
    open <- H.gets _.settingsOpen
    unless open (handleAction (SettingsShow SettingsTab.Connection)) -- the app sends him here for a token, a pairing, an old bridge
  let h = if h0 == "/settings" then "" else h0
  s <- H.get
  let route = stripPrefix (Pattern "/") h >>= parseRoute
  let asked = _.pane <$> route
  -- #159: #row-agent-<id>, #row-ask-<id>, #row-todo-<id>, #row-change-<id>: that row, found as soon as the board has it
  for_ (RowLink.parseRowHash h) \hash -> do
    clock -- (the first reading is before the first tick: s.now is still 0)
    H.modify_ \st -> st { rowLink = Just { hash, since: st.now }, rowNote = Nothing }
    rowLinkStep
  -- #2026: the old #/graph opens the To do lane in graph mode, brought on screen as its chip does (the Graph tab
  -- always drew), and the hash then says #/todos
  when ((_.graph <$> route) == Just true) do
    setLayout true (setGraph LTodos true <<< showLane LTodos)
    H.modify_ _ { graphLast = Nothing, lastRound = 0.0 }
  -- a route (or the start) to a lane he has hidden lands on the first lane on screen, and the hash says so (#2021)
  -- story #177: the Jira lane is always there (a sample until Jira is connected), so #/jira never waits
  -- to-do #2291: a browser that never showed Chat starts with it closed (Lanes.migrate), so #/chat opened Work: a route
  -- to a lane closed on this device opens it; only a tab hidden on the bridge (Hide this tab) still lands elsewhere
  for_ (asked >>= paneLane) \l -> when (elem l s.layout.hidden && not (elem l (tabsOff s))) (setLayout true (showLane l))
  sShown <- H.get
  let p = tabAfterHide (viewIn sShown) (fromMaybe s.tab asked)
  when (isJust asked && (asked /= Just p || (_.graph <$> route) == Just true)) (liftEffect (setHash ("/" <> paneSlug p)))
  when (p /= s.tab) do
    H.modify_ _ { tab = p, cursor = Nothing }
  liftEffect (revealTab ("lanetab-" <> paneSlug p)) -- story #177: the selected tab in sight in a lane bar that scrolls
  -- a route to a lane that is not drawn (a phone shows one; the app's push and Siri go by the hash): brought on screen
  -- as its chip does; a lane he hid stays hidden (above)
  s1 <- H.get
  for_ (paneLane p) \l ->
    when (asked == Just p && not (elem l s1.layout.hidden) && not (elem l (viewOf s1).lanes)) (setLayout true (showLane l))

-- | The Plan lane after a story opened or closed: its top on screen (a jump never lands mid-page), Back focused.
planShown :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
planShown = do
  s <- H.get
  liftEffect (scrollTopOf "plan")
  when (isJust s.planOpen) (liftEffect (focusById "plan-back"))

-- | A chip, a key (1 2 3, g) or a jump: a lane brought on screen (un-hidden, and the last place when not all fit). It
-- | never hides anything.
selectPane :: forall o m. MonadAff m => MonadBridge m => Pane -> H.HalogenM State Action () o m Unit
selectPane p = do
  s <- H.get
  H.modify_ _ { tab = p, cursor = if s.tab == p then s.cursor else Nothing }
  liftEffect (setHash ("/" <> paneSlug p))
  liftEffect (revealTab ("lanetab-" <> paneSlug p)) -- story #177: a narrow lane bar scrolls; the selected tab stays in sight
  case paneLane p of
    Just l -> setLayout true (showLane l)
    Nothing -> laidOut s

-- | After a Jira answer. Story #177: the Jira lane is always offered (a sample until Jira is connected), so an answer
-- | never moves the tab; nothing to do.
jiraSettled :: forall o m. MonadAff m => MonadBridge m => State -> H.HalogenM State Action () o m Unit
jiraSettled _ = pure unit

-- | #2026: a lane's List | Graph switch (and `g`), saved in board.lanes. The to-do graph is fetched when it comes on.
laneGraph :: forall o m. MonadAff m => MonadBridge m => Lane -> Boolean -> H.HalogenM State Action () o m Unit
laneGraph l on = do
  setLayout true (setGraph l on)
  H.modify_ \st -> st { laneMenu = Nothing, graphWide = if on then st.graphWide else Nothing }
  s <- H.get
  when (l == LTodos && on && todoGraphOn s) (round [ PollGraph ])

showChat :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
showChat = do
  setLayout true (showLane LChat)
  -- room for one lane, another lane on screen: showing Chat there means selecting it
  s <- H.get
  when (not (chatOn s)) (selectPane Chat)

-- | To-do #2728: Speak was tapped and the app keeps no sound yet (it has not answered, or it said so).
gettingReady :: State -> Boolean
gettingReady s = s.starting || isJust s.micPending

-- | It listens, was asked to, or its last words are still on their way.
dictBusy :: State -> Boolean
dictBusy s = s.listening || gettingReady s || s.refining

-- | To-do #3292: is the one dictation there is at work for the other box? Then this one's Speak waits.
dictElsewhere :: DictIn -> State -> Boolean
dictElsewhere place s = s.dictIn /= place && (dictBusy s || isJust s.sendWaiting)

wordsIn :: DictIn -> State -> String
wordsIn place s = case place of
  InBox -> s.draft
  InNote -> maybe "" _.note s.capture
  Nowhere -> ""

putWords :: DictIn -> String -> State -> State
putWords place t s = case place of
  InBox -> s { draft = t }
  InNote -> s { capture = map (_ { note = t }) s.capture }
  Nowhere -> s

-- | The Speak of the screenshot window; Nothing where the app does not listen (a browser).
noteSpeak :: State -> Maybe Speak
noteSpeak s
  | not (s.native && s.speak) = Nothing
  | otherwise =
      Just
        { place: InNote
        , name: "board.capture"
        , on: mine && s.listening
        , starting: mine && gettingReady s || dictElsewhere InNote s
        , refining: mine && s.refining
        , sending: mine && isJust s.sendWaiting
        , handsFree: HF.active s.handsFree
        , next: false
        , words: wordsIn InNote s
        , note: if mine then s.dictNote else ""
        }
      where
      mine = s.dictIn == InNote

-- | Speak: the app listens, its words after what the box holds.
startSpeak :: forall o m. MonadAff m => DictIn -> H.HalogenM State Action () o m Unit
startSpeak place = do
  s <- H.get
  let words = wordsIn place s
  liftEffect (Native.post (dictationMessage "start" words))
  now <- liftEffect nowMs
  H.modify_ _ { dictIn = place, dictNote = "", dictated = Just words, dictBase = Just words, micPending = Just now }

-- | He, or his keyboard, changed the box to `d` under the tap on Speak, before any word came.
dictMoved :: forall o m. MonadAff m => DictIn -> String -> H.HalogenM State Action () o m Unit
dictMoved place d = do
  b <- H.get
  let was = wordsIn place b
  when (b.native && b.dictIn == place && (b.listening || gettingReady b) && d /= was && b.dictBase == Just was && b.dictated == b.dictBase) do
    liftEffect (Native.post (dictationMessage "start" d))
    H.modify_ _ { dictBase = Just d, dictated = Just d }

-- | Send, from a box the app may be listening for: `go` sends it, now or once the last words are in.
sendFrom :: forall o m. MonadAff m => MonadBridge m => DictIn -> Action -> H.HalogenM State Action () o m Unit
sendFrom place go = do
  s0 <- H.get
  -- #1999: a second Send while the app waits for dictated words sends the box now (Send is never a dead button), but
  -- not a double tap, which would cut the last words (#3047)
  now <- liftEffect nowMs
  let draft = wordsIn place s0
  if not s0.native || s0.dictIn /= place then handleAction go
  else if isJust s0.sendWaiting then when (maybe false (\until -> sendsAgain { now, until, draft, dictated: s0.dictated }) s0.sendWaiting) cancelled
  else case sendPlan { listening: s0.listening || gettingReady s0, refining: s0.refining, draft, dictated: s0.dictated } of
    SendAtOnce -> handleAction go
    CancelThenSend -> cancelled
    HoldForWords -> do
      -- P3-R1, as the app's own window: Send stops the microphone and the message goes once the last words are in,
      -- the Mac's too when they come soon (to-do #3270): the NativeEvent that says listening and refining are over sends it
      -- (to-do #2728: also while the microphone still comes on; the app answers that too, or it would go on listening)
      liftEffect (Native.post dictationSend)
      H.modify_ _ { sendWaiting = Just (now + sendWaitMs) }
  where
  cancelled = do
    liftEffect (Native.post (dictationMessage "cancel" ""))
    H.modify_ _ { listening = false, starting = false, refining = false, micPending = Nothing, dictated = Nothing }
    handleAction go

-- | The Send that waited for the last words goes.
sendHeld :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
sendHeld = H.gets _.dictIn >>= \place -> handleAction (if place == InNote then CaptureSendNow else SendNow)

-- | To-do #3096: the line over the box after a tap on a Reply's microphone that changed nothing.
voiceNoteOf :: State -> Maybe String
voiceNoteOf s = s.voiceNote >>= \n -> if s.now - n.at < 8000.0 then Just n.text else Nothing

-- | A Reply: Chat on screen with the chip of what is replied to; `focus`: the box takes the focus (Action ReplyTo).
replyTo :: forall o m. MonadAff m => MonadBridge m => Reply -> Boolean -> H.HalogenM State Action () o m Unit
replyTo r focus = do
  H.modify_ _ { replying = Just r, replyComment = false, reactOpen = Nothing }
  s0 <- H.get
  when (chatAside s0) (handleAction (ChatStarred false)) -- the box is under the conversation only
  showChat
  when focus (liftEffect (focusById "composer"))

-- | `c` (#2021, BoardHelpers.chatKey): Chat waiting behind its chip comes on screen as a tap on the chip does; on screen
-- | it is hidden (refused when it is the only lane shown); hidden it is shown.
toggleChat :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
toggleChat = do
  s <- H.get
  case chatKey { shown: chatShown s, on: chatOn s } of
    BringChat -> selectPane Chat
    HideChat -> hideLane LChat
    ShowChat -> showChat

-- | A lane's × and `c`: hidden; when it held the tab, the tab and the hash go to the first lane on screen (#2021).
hideLane :: forall o m. MonadAff m => MonadBridge m => Lane -> H.HalogenM State Action () o m Unit
hideLane l = do
  s0 <- H.get
  setLayout true (hide (lanesHere s0) l)
  s <- H.get
  let t = tabAfterHide (viewIn s) s.tab
  H.modify_ _ { laneMenu = Nothing, tab = t }
  when (t /= s.tab) (liftEffect (setHash ("/" <> paneSlug t)))

-- | A change of his layout: drawn, its widths set, and (unless a drag is still moving) written to board.lanes.
setLayout :: forall o m. MonadAff m => MonadBridge m => Boolean -> (Layout -> Layout) -> H.HalogenM State Action () o m Unit
setLayout save f = do
  s0 <- H.get
  H.modify_ \st -> st { layout = f st.layout }
  laidOut s0 -- the dock synced with it there
  when save saveLayout

-- | A change of the dock's tree (a drop, Move to, a divider, Even sizes): drawn, and saved unless a drag is moving.
changeDock :: forall o m. MonadAff m => MonadBridge m => Boolean -> (Dock -> Dock) -> H.HalogenM State Action () o m Unit
changeDock save f = do
  s0 <- H.get
  -- the automatic arrangement showing: the change is this width bucket's own, his saved tree untouched
  -- what he sees is what he edits (drawn: the weights floored to the minimums too); a shape with no room is refused
  H.modify_ \st ->
    let
      d = f (drawn st)
    in
      if not (allowed st d) || d == drawn st then st -- refused, or nothing changed (no override, no floored weights saved)
      else if st.dockMode && st.auto then st { autos = M.insert (bucket st.width) d st.autos }
      else st { dock = d }
  laidOut s0
  when save saveLayout

saveLayout :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
saveLayout = do
  s <- H.get
  liftEffect (Prefs.set "lanes" (Lanes.encode s.layout))
  liftEffect (Prefs.set "dock" (Dock.encode s.dock))
  liftEffect (Prefs.set "dockAuto" (encodeAutos s.autos))

-- | After anything that can move lanes on or off screen: the widths, and Chat's arrival (seen, to the bottom, its
-- | pictures, its cards armed anew) or departure (its pictures let go).
laidOut :: forall o m. MonadAff m => MonadBridge m => State -> H.HalogenM State Action () o m Unit
laidOut s0 = do
  s <- H.get
  applyWidths
  s1 <- H.get
  when (chatOn s0 && not (chatOn s1)) do
    leaveChat
    H.modify_ \st -> st
      { pics = st.pics
          { back = case st.pics.back of
              Pics.BackToPlace _ _ -> Pics.NoBack
              Pics.BackToTodo _ -> Pics.NoBack -- he left the chat another way: the way back is over
              b -> b
          }
      }
  when (chatOn s1 && not (chatOn s0)) do
    backToPlace -- to-do #2291: Chat again (another tab and back, or the first open) is where he was
    when s1.pics.open (liftEffect PicGrid.restore *> picsLook) -- story #592: his place in the pictures too
    drawCards true
  when (chatOn s1 /= chatOn s0) loadImages
  -- R4: Chat made shorter or narrower fires no scroll event; at the bottom it stays at the bottom
  when (chatOn s1 && chatOn s0 && s1.atBottom) followEnd

-- | --w-<lane> on the panes row for every lane on screen but the last (which takes the rest), through the CSSOM.
applyWidths :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
applyWidths = do
  -- the dock brought in line with the lanes that should be open (a chip, ×, `c`, Jira coming or going)
  -- (every width's hand-made arrangement too), then whether his saved tree fits this window
  H.modify_ \st ->
    let
      want = wantOpen st
      d = Dock.sync want st.dock
    in
      st { dock = d, autos = map (Dock.sync want) st.autos, auto = st.dockMode && autoOn st.width d.tree }
  s <- H.get
  if s.dockMode then do
    for_ (maybe [] rects (drawn s).tree) \r -> do
      el <- H.getHTMLElementRef (H.RefLabel ("pane-" <> laneSlug r.lane))
      for_ el \h -> placeVars (HTMLElement.toElement h) r.rect
    for_ (zip (0 .. 3) (maybe [] dividers (drawn s).tree)) \(Tuple i dv) -> do
      el <- H.getHTMLElementRef (H.RefLabel ("ddiv-" <> show i))
      for_ el \h -> placeVars (HTMLElement.toElement h) dv.rect
  else do
    el <- H.getHTMLElementRef (H.RefLabel "panes")
    let v = viewOf s
    for_ el \h -> for_ (take (length v.panes - 1) (zip v.panes v.widths)) \(Tuple p w) ->
      liftEffect (setVar (HTMLElement.toElement h) ("--w-" <> paneSlug p) (show w <> "px"))

-- | A dock rect as --x --y --w --h percentages on an element (CSSOM: the CSP refuses style attributes).
placeVars :: forall o m. MonadAff m => Element.Element -> Dock.Rect -> H.HalogenM State Action () o m Unit
placeVars e r = liftEffect do
  setVar e "--x" (pct r.x)
  setVar e "--y" (pct r.y)
  setVar e "--w" (pct r.w)
  setVar e "--h" (pct r.h)
  where
  pct n = toStringWith (fixed 4) (n * 100.0) <> "%"

abs' :: Number -> Number
abs' n = if n < 0.0 then -n else n

domIdLaneMenu :: Lane -> String
domIdLaneMenu l = "lane-menu-" <> laneSlug l

-- | To-do #2726: Claude's messages he has not read (Component.Unread).
unreadNow :: State -> Array Unread.Fresh
unreadNow s = Unread.unread s.seenNoteT (shownRows s)

-- | Story #625: what he set (names, apps left out), the rows of this chat, and those it shows now.
originsNow :: State -> Origins
originsNow s = maybe noOrigins _.origins s.bridgeHost

mainRowsOf :: State -> Array ThreadRow
mainRowsOf s = Origins.mainRows (originsNow s).only s.rows

shownRows :: State -> Array ThreadRow
shownRows s = Origins.viewRows { origins: originsNow s, filter: s.fromFilter, keep: s.fromKeep } s.rows

-- | Some rows are held back: what is read of the ones shown is all there is to read here.
narrowed :: State -> Boolean
narrowed s = Origins.anyOn s.fromFilter || not (null (originsNow s).only)

fromProps :: State -> Maybe { only :: Array String, filter :: Origins.Filter, choices :: { apps :: Array Origins.Choice, devices :: Array Origins.Choice }, open :: Boolean, news :: Int }
fromProps s
  | s.fromOpen || Origins.anyOn s.fromFilter = Just { only: (originsNow s).only, filter: s.fromFilter, choices: Origins.choices (originsNow s) s.fromFilter s.rows, open: s.fromOpen, news: Origins.newHidden s.fromFilter (mainRowsOf s) (shownRows s) }
  | otherwise = Nothing

-- | A message he is taken to, or one he sent from here, is shown whatever the filter says.
fromFocus :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
fromFocus = do
  liftAff (delay (Milliseconds 50.0))
  liftEffect (focusSel ".from-btn")

renameFocus :: forall o m. MonadAff m => String -> H.HalogenM State Action () o m Unit
renameFocus key = do
  liftAff (delay (Milliseconds 50.0))
  liftEffect (focusTestId ("board.origins.rename." <> key))

keepShown :: forall o m. Array String -> H.HalogenM State Action () o m Unit
keepShown ks = H.modify_ \st -> if narrowed st then st { fromKeep = nub (st.fromKeep <> ks) } else st

setFrom :: forall o m. MonadAff m => Origins.Filter -> H.HalogenM State Action () o m Unit
setFrom f = do
  H.modify_ _ { fromFilter = f, fromKeep = [], atBottom = true }
  liftEffect (if Origins.anyOn f then Prefs.set "chatFrom" (Origins.encodeFilter f) else Prefs.remove "chatFrom")
  liftAff (delay (Milliseconds 50.0)) -- drawn first
  toBottom
  bindUnread

-- | One change to the bridge, then drawn from its answer.
setOrigins :: forall o m. MonadAff m => MonadBridge m => Array (Tuple String Json) -> H.HalogenM State Action () o m Boolean
setOrigins change = originsPost (fromObject (O.fromFoldable change)) >>= case _ of
  Right j -> do
    now <- liftEffect nowMs
    s <- H.modify _ { originsHold = now + 10000.0 }
    for_ (toObject j) \o -> for_ s.bridgeHost \h -> H.modify_ _ { bridgeHost = Just h { origins = decodeOrigins o } }
    H.modify_ _ { originsError = Nothing }
    pure true
  Left e -> H.modify_ _ { originsError = Just (errorText e) } $> false

-- | The ones the view may not go past by itself: not those he chose to go past ("Go to the end").
unreadHold :: State -> Array Unread.Fresh
unreadHold s = filter (\x -> x.t > s.passed) (unreadNow s)

-- | The "New" line holds the view only while its messages do: not one over messages he chose to go past.
holdLines :: State -> Array Unread.Line
holdLines s = if map _.key (head (unreadHold s)) == map _.key (head (unreadNow s)) then s.unreadLines else []

-- | To-do #3816: the button. It counts what is new to him: one he saw at the end while others before it wait is not.
newPillOf :: State -> Maybe Unread.Pill
newPillOf s = Unread.pill { finding: s.newFinding, end: s.atBottom, at: s.newAt, n: length (Unread.unseen s.unreadSeen (unreadNow s)) }

-- | Unread messages he has not seen are above him, at the end (he went past them: the button leads back up).
newAbove :: State -> Boolean
newAbove s = case newPillOf s of
  Just (Unread.ToFirst Unread.Above _) -> true
  _ -> false

-- | Where the first unread message is now (after a scroll, a note, a read mark, and every tick).
lookNew :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
lookNew = do
  s <- H.get
  let un = unreadNow s
  for_ (head un) \f -> when (chatOn s && not (chatAside s)) do
    p <- liftEffect (Unread.placeOf f.page (Unread.started un s.unreadLines))
    let at = if p == "above" then Unread.Above else if p == "below" then Unread.Below else Unread.Here
    when (at /= s.newAt) (H.modify_ _ { newAt = at })

-- | The read mark forward to `t` (never back; another tab of this browser may have read further).
markTo :: forall o m. MonadAff m => Number -> H.HalogenM State Action () o m Unit
markTo t = do
  kept <- liftEffect (Prefs.get "seenNoteT")
  s <- H.modify \st -> st { seenNoteT = max t (max st.seenNoteT (fromMaybe 0.0 (kept >>= Number.fromString))) }
  liftEffect (Prefs.set "seenNoteT" (show s.seenNoteT))
  when (null (unreadNow s)) do
    H.modify_ \st -> st { unreadSeen = [], unreadLines = Unread.finished st.unreadLines }
    liftEffect Unread.floorRead
  bindUnread
  lookNew

-- | To-do #3415: he answered, reacted or sent a note from here with the chat on screen: what it shows counts as read
-- | (Send and the pill: jumpEnd). Nothing moves.
readHere :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
readHere = do
  s <- H.get
  when (chatOn s && not (chatAside s)) (markTo (newestNoteT s.rows))

-- | What Utils.Unread watches. Just back, nothing counts as read until the bridge's first answer is in (at most 5 s): what
-- | is drawn may be only the start of the pile, and the view goes to where the whole of it begins.
bindUnread :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
bindUnread = do
  s <- H.get
  liftEffect (Unread.bindUnread (if s.away && s.now < s.markAskedAt + 5000.0 then [] else map _.page (unreadNow s)))

-- | To-do #2424: the bridge counts the app icon's badge from the read mark (every device's newest wins). Sent when it
-- | moved, at most once a second; a failed send is tried again.
sendSeen :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
sendSeen = do
  s <- H.get
  when (isJust (seenToSend s.seenSent s.seenNoteT)) askMark

-- | The same call answers with the newest mark of all his devices: what he read elsewhere is read here too.
askMark :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
askMark = do
  now <- liftEffect nowMs
  s <- H.modify \st -> st { seenSent = st.seenNoteT, markAskedAt = now }
  -- to-do #3653: a device that is not approved is refused every time, so it asks once and then waits for its approval
  if s.seenHeld || (s.status >>= _.approved) == Just false then H.modify_ _ { seenHeld = true, markKnown = true }
  else void $ H.fork do
    r <- chatSeenPost s.seenNoteT
    s1 <- H.get
    case r of
      Left (Refused _) -> H.modify_ _ { seenHeld = true }
      Left _ -> H.modify_ \x -> x { seenSent = if x.seenSent == s.seenNoteT then 0.0 else x.seenSent }
      Right j -> for_ (obj j >>= \o -> J.num o "seen") \t -> when (t > s1.seenNoteT) do
        markTo t
        H.modify_ \x -> x { seenSent = max x.seenSent t }
        s2 <- H.get
        there <- liftEffect Unread.stillThere
        put <- liftEffect Unread.justPut
        when ((s1.away || s1.coldOpen || put) && there && chatOn s2 && not (null (unreadNow s1))) do -- opened at messages he had read on another device
          if null (unreadNow s2) then do
            liftEffect Unread.clearFloor
            H.modify_ _ { unreadLines = [] }
            toBottom
          else when (map _.key (head (unreadNow s1)) /= map _.key (head (unreadNow s2))) toFirst -- some of them
    s3 <- H.modify _ { markKnown = true }
    when (s3.seenNoteT <= 0.0 && s3.threadLoaded && isRight r) (markTo (newestNoteT s3.rows)) -- never opened anywhere: nothing here is new

-- | An answer that brings what came while he was away waits (at most 1.5 s) for what he has read on his other devices.
waitMark :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
waitMark = go 30
  where
  go n = do
    s <- H.get
    when (n > 0 && not s.markKnown) do
      liftAff (delay (Milliseconds 50.0))
      go (n - 1)

-- | He left the chat (another tab, the app off the screen): a "New" line he is done with goes, and nothing moves.
leaveChat :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
leaveChat = do
  s <- H.get
  when (Unread.leave s.unreadLines /= s.unreadLines) do
    back <- liftEffect Unread.steady
    H.modify_ _ { unreadLines = Unread.leave s.unreadLines }
    liftEffect back

-- | New rows are in (`st`: the state before them). At the end they are followed, never past the first unread one
-- | (toBottom); what came while he was away gets the "New" line. Scrolled up, nothing moves: the line and the pill say so.
arrived :: forall o m. MonadAff m => State -> Boolean -> H.HalogenM State Action () o m Unit
arrived st away = do
  s0 <- H.get
  let had = map rowKey st.rows
  -- back to newer ones: what he went past before is unread like the rest (nothing newer: he stays where he left)
  s <- if away && any (\x -> not (elem x.key had)) (unreadNow s0) then H.modify _ { passed = 0.0 } else pure s0
  let
    un = unreadHold s
    new = filter (\x -> not (elem x.key had)) un
    prior = filter (\x -> elem x.key had) un
  when (chatOn s && not (chatAside s)) do
    if null new then when (st.atBottom && isNothing s.reactOpen) followEnd
    else do
      there <- liftEffect Unread.stillThere
      touched <- liftEffect Unread.touched
      H.modify_ \x -> x { unreadLines = Unread.arrive (length new) x.unreadLines }
      let follow = isNothing s.reactOpen && (st.atBottom || (there && null prior))
      if s.coldOpen && not touched then openPlace
      else if follow then do
        H.modify_ \x -> x { atBottom = true, unreadLines = if away then Unread.startLine un x.unreadLines else x.unreadLines }
        followEnd
      else do
        back <- liftEffect Unread.steady
        H.modify_ \x -> x { unreadLines = Unread.startLine un x.unreadLines }
        liftEffect back
    lookNew

-- | The chat drawn (the app opened, a reload, another tab and back): at the first unread message, the "New" line over it;
-- | with nothing unread, where he was (toPlace). A place he had scrolled up to holds when he is only back from another tab,
-- | and always in the middle of a message taller than the screen whose next one is the first unread.
openPlace :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
openPlace = do
  s <- H.get
  let un = unreadHold s
  case head un of
    Just f | chatOn s && not (chatAside s) -> do
      ok <- maybe (pure false) (liftEffect <<< Kept.restorePlace) s.chatPlace
      H.modify_ \st -> st { chatPlace = Nothing, unreadLines = Unread.startLine un st.unreadLines }
      mid <- liftEffect (Unread.inMiddleOf f.page)
      if mid || (ok && not s.coldOpen) then do
        fb <- chatFromBottom
        H.modify_ _ { atBottom = maybe true (_ <= 2.0) fb, searchBack = false }
        lookNew
      else do
        liftEffect Kept.releasePlace
        toBottom
    _ -> toPlace

-- | The pages between `from` (the rows are whole down to it) and the first unread message (more than a page came).
-- | `gap`: what is still missing (State.gapAt): the road failed on the way; the next answer or his tap tries again.
fillBack :: forall o m. MonadAff m => MonadBridge m => Int -> Number -> H.HalogenM State Action () o m { rows :: Array ThreadRow, gap :: Number }
fillBack n from = do
  mark <- H.gets _.seenNoteT
  if from <= 0.0 || mark <= 0.0 || from <= mark then pure { rows: [], gap: 0.0 }
  else if n <= 0 then pure { rows: [], gap: from }
  else do
    r <- getJson ("../v1/board/thread?before=" <> show (from + 1.0))
    case r of
      Right j | Just p <- decodeThread j -> do
        liftEffect (History.add j)
        let older = fromMaybe from (oldestT p.rows.items)
        rest <- if p.more && older < from then fillBack (n - 1) older else pure { rows: [], gap: 0.0 }
        pure { rows: rest.rows <> p.rows.items, gap: rest.gap }
      _ -> pure { rows: [], gap: from }

-- | To-do #1013: the chat follows its end (new notes, a status line, the lane resized) only at the bottom and only while
-- | nobody is scrolling: a scroll to the end under his finger or during its fling made the list jump back, skip, or
-- | refuse to leave the end. Skipped now, the 1 s tick catches up once he lets go (followCatchUp).
followEnd :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
followEnd = do
  busy <- liftEffect userScrolling
  unless busy toBottom

-- | Every tick: at the bottom, nobody scrolling, and the log grew past its end meanwhile (a note while he touched, the
-- | typing dots) = to the end.
followCatchUp :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
followCatchUp = do
  s <- H.get
  when (chatOn s && s.atBottom && s.threadLoaded && isNothing s.restoreFromBottom && isNothing s.reactOpen) do
    busy <- liftEffect userScrolling
    unless busy do
      fb <- chatFromBottom
      for_ fb \d -> when (d > 1.0) toBottom

-- | #1999 (Component.Outbox): the queue's head goes to the bridge when it is due, one at a time and in order. It lands:
-- | it leaves the queue (the thread's row with its ticks takes its place). The road did not answer: it stays, tried again
-- | 1, 2, 4, 8 then every 10 s, and a retry first looks in the thread so a send whose answer was lost is never sent
-- | twice. The bridge said no: it leaves the queue and its words come back to the box with why.
flushOutbox :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
flushOutbox = do
  s <- H.get
  now <- liftEffect nowMs
  case head s.outbox of
    Just o | not s.sending && now >= o.nextAt -> do
      H.modify_ \st -> st { sending = true, outbox = map (\x -> if x.key == o.key then x { inFlight = true } else x) st.outbox }
      void $ H.fork (deliver o)
    _ -> pure unit
  where
  deliver o = do
    already <-
      if o.tries > 0 then do
        round ([ PollThread ] <> (if isJust o.qid then [ PollTodos ] else []))
        -- #2005: an answer to a note question has also landed when its row has closed (answered, or past use)
        H.gets \st -> landed o st.rows || maybe false (\q -> any (\t -> t.id == q && t.done) st.todos) o.qid
      else pure false
    r <-
      if already then pure (Right Nothing)
      else (\a -> for_ a (\j -> for_ (obj j >>= \x -> int x "id") \id -> keepShown [ "msg:" <> show id ] *> H.modify_ (\st -> st { stays = map (\x -> if x.key == o.key then x { row = Just ("msg:" <> show id) } else x) st.stays })) $> map notCounted a) =<< case o.reply of
        Just q -> case o.answers of
          Just on -> sendReplyAnswers o.text q on -- story #361: his explicit answer-or-comment
          Nothing -> sendReplyTo o.text q
        Nothing -> sendMessage o.text
    now <- liftEffect nowMs
    case r of
      Right why -> do
        -- to-do #2271 (UI review): the "Sending…" bubble stays until the thread read brings the row that takes its place
        -- (it went first, and for a slow read the chat had neither: the message vanished, came back and the list jumped).
        -- What is kept on the device forgets it at once, so a reload never sends it twice.
        cur <- H.get
        saveOutbox cur { outbox = filter (\x -> x.key /= o.key) cur.outbox }
        round ([ PollThread ] <> (if isJust o.qid then [ PollTodos ] else []))
        -- #1999: the note's card says Sent until the row closes at the next read
        inNow <- liftEffect nowMs -- to-do #4293: the line counts from when it is in the chat
        st' <- H.modify \st -> st { sending = false, outbox = filter (\x -> x.key /= o.key) st.outbox, stays = StayReply.sent o.key (landedRow o st.rows) inNow st.stays, qSent = maybe st.qSent (\q -> takeEnd 20 (filter (\x -> x.id /= q) st.qSent <> [ { id: q, option: o.words } ])) (if isJust why then Nothing else o.qid) }
        -- to-do #3653: the words arrived and the question is still open, because this device is not approved
        for_ why \w -> when (isJust o.qid || o.answers == Just true) (H.modify_ \st -> st { qPickError = map (\q -> { id: q, text: stillOpen w }) o.qid, tickError = if isJust o.qid then st.tickError else Just { text: stillOpen w, at: now } })
        saveOutbox st'
        when o.capture (captureSay { text: "Sent to Claude", sent: true })
        when st'.atBottom toBottom
      Left e | retryable e || e == StaleKey -> do
        H.modify_ \st -> st { sending = false, outbox = map (\x -> if x.key == o.key then x { inFlight = false, tries = x.tries + 1, nextAt = now + retryDelay (x.tries + 1), error = Just (errorText e) } else x) st.outbox }
        when (e == StaleKey) staleKey
      -- #2005: a refused answer to a note question: the card says why with its buttons back (never into the box)
      Left e | Just q <- o.qid -> do
        st' <- H.modify \st -> st { sending = false, outbox = filter (\x -> x.key /= o.key) st.outbox, qPickError = Just { id: q, text: errorText e } }
        saveOutbox st'
      Left e | o.capture -> do -- story #512: it stays on its own line with Try again; the message box is never touched
        st' <- H.modify \st -> st { sending = false, outbox = filter (\x -> x.key /= o.key) st.outbox, captureRefused = st.captureRefused <> [ { o, why: e } ] }
        saveOutbox st'
        captureLineShown
      Left e -> do
        let back = if o.pics > 0 then o.text else o.words
        st' <- H.modify \st ->
          let
            was = StayReply.back o.key st.stays st.replying -- to-do #4293: what it answers comes back with his words
          in
            st { sending = false, outbox = filter (\x -> x.key /= o.key) st.outbox, stays = was.stays, replying = was.replying, draft = if trim st.draft == "" then back else back <> "\n" <> st.draft, sendError = Just (errorText e) }
        saveOutbox st'
        liftEffect (Prefs.set "draft" st'.draft)

-- | To-do #3653: the bridge took the words of an answer but did not count it (this device is not approved): why.
notCounted :: Json -> Maybe String
notCounted j = obj j >>= \o -> str o "notCounted"

stillOpen :: String -> String
stillOpen w = "Sent, but the question stays open: " <> w

-- | The queue, kept on the device. A screenshot the bridge refused (story #512) is kept with it: a reload tries it again,
-- | and says again why not.
saveOutbox :: forall o m. MonadAff m => State -> H.HalogenM State Action () o m Unit
saveOutbox st = liftEffect (Prefs.set "outbox" (encodeOutbox (st.outbox <> map _.o st.captureRefused)))

-- | The end, but never past an unread message (to-do #2726): when they do not all fit, the first one is near the top with
-- | the "New" line over it, and the pill says how many are below.
toBottom :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
toBottom = do
  liftEffect watchChatEnd -- to-do #2271: a log drawn since the last tick keeps its place from now, not from the next tick
  s <- H.get
  let un = unreadHold s
  d <- go
  d' <-
    if d > 2.0 && not (null un) && Unread.startLine un s.unreadLines /= s.unreadLines then do
      H.modify_ \st -> st { unreadLines = Unread.startLine un st.unreadLines }
      go
    else pure d
  H.modify_ \st -> st { atBottom = d' <= 2.0, searchBack = false }
  lookNew
  where
  go = do
    s <- H.get
    liftEffect (Unread.setFloor (Unread.floorIds (unreadHold s) (holdLines s)))
    el <- H.getHTMLElementRef (H.RefLabel "chatlog")
    for_ el (liftEffect <<< toEnd <<< HTMLElement.toElement)
    fromMaybe 0.0 <$> chatFromBottom

-- | To-do #3816: the button "12 new messages": the first of them at the top of the chat with the "New" line over it, the
-- | pages it is on loaded first when they are not here yet. Nothing on the way counts as read.
goFirst :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
goFirst = do
  s0 <- H.get
  unless s0.newFinding do
    when (s0.gapAt > 0.0 && s0.gapAt > s0.seenNoteT) do
      H.modify_ _ { newFinding = true }
      got <- fillBack 20 s0.gapAt
      back <- liftEffect Unread.steady
      H.modify_ \st -> st { rows = mergeRows got.rows st.rows, gapAt = got.gap, newFinding = false }
      liftEffect back
    toFirst
    -- back up from further down: the way to the end stays there once these are read too
    when (s0.newAt == Unread.Above) (H.modify_ \st -> st { searchBack = not st.atBottom })

-- | The first unread message to the top of the log (as far as the log goes), its line over it.
toFirst :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
toFirst = do
  now <- liftEffect nowMs
  s <- H.modify \st -> st { jumpAt = now, passed = 0.0, unreadLines = Unread.lineAt st.unreadSeen (unreadNow st) st.unreadLines }
  liftEffect (Unread.skipping false)
  toBottom -- the end, never past the first unread one
  liftEffect Unread.aimed
  unless (null (unreadNow s)) bindUnread

-- | "Go to the end": there, and the messages it passes stay unread; the button leads back up to them.
goEnd :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
goEnd = do
  now <- liftEffect nowMs
  H.modify_ \st -> st { jumpAt = now, passed = max st.passed (newestNoteT st.rows) }
  liftEffect (Unread.skipping true)
  liftEffect Unread.clearFloor
  toBottom
  liftEffect Unread.aimed

-- | A message he sends goes to the newest: what is there counts as read.
jumpEnd :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
jumpEnd = do
  now <- liftEffect nowMs
  s <- H.modify _ { jumpAt = now }
  markTo (newestNoteT s.rows)
  liftEffect Unread.clearFloor
  toBottom

-- | To-do #2291: the chat's first draw. Where he was reading when the page last left the screen (the app reopened, a
-- | reload), that note where it was on screen; else, or when that note is not drawn, the end. Once: later draws follow
-- | the usual rules. A Chat not on screen yet keeps the place for when it comes (laidOut).
toPlace :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
toPlace = do
  s <- H.get
  case s.chatPlace of
    Just raw | chatOn s && not (null s.rows) -> do
      H.modify_ _ { chatPlace = Nothing }
      ok <- liftEffect (Kept.restorePlace raw)
      if ok then do
        fb <- chatFromBottom
        let at = maybe true (_ < 40.0) fb
        H.modify_ \st -> st { atBottom = at, searchBack = false }
      else toBottom
    _ -> toBottom

-- | To-do #2291 (UI review): Chat drawn again (another tab and back, Starred and back) lands where he was: the place
-- | Utils/Kept.js saved as the log settled (none when he was at the end), else one kept from the last open.
backToPlace :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
backToPlace = do
  pl <- liftEffect Kept.place
  when (pl /= "") (H.modify_ _ { chatPlace = Just pl })
  openPlace

blur :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
blur = liftEffect do
  doc <- window >>= Window.document
  a <- HTMLDocument.activeElement doc
  for_ a HTMLElement.blur

moveCursor :: forall o m. MonadAff m => Int -> H.HalogenM State Action () o m Unit
moveCursor d = do
  s <- H.get
  let
    ids = case s.tab of
      Agents -> AgentsPanel.rowIds (agentsProps s)
      Todos | not (graphOn LTodos s.layout) -> TodosPanel.rowIds (todosProps s)
      Changes | not (graphOn LMrs s.layout) -> ChangesPanel.rowIds (changesProps s)
      _ -> []
    at = fromMaybe (-1) (s.cursor >>= \c -> findIndex (_ == c) ids)
    next = index ids (max 0 (min (length ids - 1) (if at < 0 then 0 else at + d)))
  H.modify_ _ { cursor = next }
  for_ next \c -> liftEffect (scrollIntoViewById (domId c))

-- | #159: the row the address names (s.rowLink), looked for on every tick and when the address changes: found, its lane and
-- | tab are brought on screen (Board.jump: Finished, a folded group, a hidden row), it is scrolled to and flashed. Not yet:
-- | the board is still loading, or the agent is in the older finished rows (Show older, a page a tick). Never: a note.
rowLinkStep :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
rowLinkStep = do
  s <- H.get
  for_ s.rowLink \l -> do
    let known = { agents: map _.id s.agents.agents, asks: map _.id (openCards s) <> map _.id (openHolds s), todos: map _.id s.todos, changes: map _.id s.changes }
    let ready = s.agentsLoaded && s.todosLoaded && s.changesLoaded && s.threadLoaded && isJust s.status
    case RowLink.resolve known l.hash of
      Just key -> do
        H.modify_ _ { rowLink = Nothing }
        jump key
      Nothing
        | not ready && s.now - l.since < 15000.0 -> pure unit
        | RowLink.kindOf l.hash == Just RowLink.KAgent && s.olderMore && s.now - l.since < 90000.0 -> handleAction OlderAgents
        | otherwise -> H.modify_ _ { rowLink = Nothing, rowNote = Just { text: "That item is no longer on the board", at: s.now } }

-- | A box in a graph or a link: its row, flashed. #2026: a lane in graph mode goes back to its list to show it (`g` or
-- | its Graph switch brings the graph back).
jump :: forall o m. MonadAff m => MonadBridge m => String -> H.HalogenM State Action () o m Unit
jump t = case stripPrefix (Pattern "story:") t of
  -- story #177 AC3: a story box opens the story's page in the Plan lane (the graph and its filter stay for Back)
  Just ref -> do
    H.modify_ _ { graphWide = Nothing }
    s <- H.get
    when (s.tab /= Plan) (selectPane Plan)
    handleAction (PlanOpen (Just ref))
  Nothing -> jumpRow t

jumpRow :: forall o m. MonadAff m => MonadBridge m => String -> H.HalogenM State Action () o m Unit
jumpRow t = do
  s0 <- H.get
  when (any (\r -> starKey r == t) s0.rows && not (any (\r -> starKey r == t) (shownRows s0))) do -- story #625: the filter holds it back
    keepShown [ t ]
    liftAff (delay (Milliseconds 50.0))
  let laneOf = if isJust (stripPrefix (Pattern "todo:") t) then Just LTodos else if isJust (stripPrefix (Pattern "change:") t) then Just LMrs else Nothing
  for_ laneOf \l -> when (graphOn l s0.layout || isJust s0.graphWide) do
    H.modify_ _ { graphWide = Nothing }
    setLayout true (setGraph l false)
  s <- H.get
  case stripPrefix (Pattern "todo:") t of
    Just n -> do
      for_ (find (\x -> show x.id == n) s.todos) \row -> do
        let k = map _.key (TH.groupKeyOf row) -- story #358: its group opens too, so the jump lands on the row
        for_ (fromMaybe [] (pure <$> k) <> [ "~scheduled" ]) \key -> when (elem key s.todoGroupFolds) do -- to-do #2195: the Scheduled header's fold too
          s' <- H.modify \st -> st { todoGroupFolds = filter (_ /= key) st.todoGroupFolds }
          liftEffect (Prefs.set "todoGroupFolds" (joinWith "\n" s'.todoGroupFolds))
        H.modify_ \st -> st { openTodos = if row.jobParts.summary /= "" && not (elem row.id st.openTodos) then cons row.id st.openTodos else st.openTodos } -- story #460 (UI review): a job in parts opens to its parts
        H.modify_ \st -> st { todoTab = tabOf row, blockedFolded = false, todoSrc = if passes st.todoSrc row then st.todoSrc else noFilter, project = if Proj.todoShown (projCtx st) st.project (Proj.todoProject (projCtx st) row) then st.project else Proj.AllProjects } -- a jump to a row the From filter or the project hides shows every row
      selectPane Todos
    Nothing -> case stripPrefix (Pattern "agent:") t of
      Just a -> do
        for_ (find (\x -> x.id == a) s.agents.agents) \row -> do
          H.modify_ \st -> st { agentsTab = if row.show.group == "finished" then "finished" else "now", work = st.work { reveal = st.work.reveal || isHidden st.work.hidden row }, project = if Proj.inProject (projCtx st) st.project (Proj.agentProject (projCtx st) row) then st.project else Proj.AllProjects } -- a jump to a hidden row shows the hidden rows (for now)
          -- a jump to a row whose kind is off turns that kind back on (kept: it is what the chips now show)
          when (not (kept row) && elem (kindOf row) s.work.kindsOff) do
            s' <- H.modify \st -> st { work = st.work { kindsOff = filter (_ /= kindOf row) st.work.kindsOff } }
            liftEffect (Prefs.set "workKindsOff" (showKinds s'.work.kindsOff))
          -- msg #1840: in Finished (every card folded) it opens the card for this session
          -- to-do #3324: a jump to a background job opens their heading (kept)
          let inBg = any (\(WorkRows.Line l) -> l.entry.fold.lead.id == a) (workLines s).background
          when (inBg && not s.workBgOpen) do
            H.modify_ _ { workBgOpen = true }
            liftEffect (Prefs.set "workBgOpen" "1")
          for_ (ticketIn (jiraKnown s.jira.host s.todos) s.agents.agents s.todos row) \tk ->
            when (row.show.group == "finished") (H.modify_ \st -> st { work = st.work { finishedOpen = if elem tk.key st.work.finishedOpen then st.work.finishedOpen else toggleFinishedOpen tk.key st.work.finishedOpen } })
          -- to-do #3324: its story's line opens, and every row above it
          when (row.show.group /= "finished") (H.modify_ \st -> st { openAgents = WorkRows.revealAgent (workLines st).work st.agents.agents row st.openAgents })
        selectPane Agents
      Nothing
        | Just x <- stripPrefix (Pattern "change:") t -> do
            -- story #246: a jump to a merged or closed change shows them for now (not saved)
            for_ (find (\c -> c.id == x) s.changes) \c -> do
              when (not (isLive c)) (H.modify_ _ { showEnded = true })
              unless (Proj.inProject (projCtx s) s.project (Proj.changeProject c)) (H.modify_ _ { project = Proj.AllProjects }) -- story #248: a jump shows the row
            selectPane Changes
        | Just k <- stripPrefix (Pattern "process:") t -> do -- to-do #3380: a process of a job that just finished: the list opens at it, and is shown again when the filter hid it
            s' <- H.modify \st -> st { agentsTab = "now", work = st.work { kindsOff = filter (_ /= "process") st.work.kindsOff }, watcherGroupFolds = if elem ProcessesList.openKey st.watcherGroupFolds then st.watcherGroupFolds else toggleGroupFold ProcessesList.openKey st.watcherGroupFolds, openAgents = if elem ("more:process:" <> k) st.openAgents then st.openAgents else cons ("more:process:" <> k) st.openAgents }
            liftEffect (Prefs.set "workKindsOff" (showKinds s'.work.kindsOff) *> Prefs.set "watcherGroupFolds" (showGroupFolds s'.watcherGroupFolds))
            selectPane Agents
        | isJust (stripPrefix (Pattern "ask:") t) -> selectPane Chat -- #159: a question or permission card is in the Chat lane
        | isJust (stripPrefix (Pattern "note:") t) -> selectPane Chat -- to-do #212: a to-do's note, in the Chat lane when it is loaded
        | isJust (stripPrefix (Pattern "msg:") t) -> selectPane Chat -- story #212: his starred message
        | otherwise -> pure unit
  H.modify_ _ { flash = Just t, cursor = Just t, filter = "" }
  -- to-do #2271: only his scroll takes the chat off its end, so a jump to a note or a message says so itself (else the
  -- end would be followed away from it); landed at the very end, it still follows
  let inChat = isJust (stripPrefix (Pattern "note:") t) || isJust (stripPrefix (Pattern "msg:") t)
  -- to-do #3877: Chat just opened holds his old place for a few seconds (Kept.restorePlace), which took the jump back there
  when inChat (H.modify_ _ { atBottom = false } *> liftEffect Kept.releasePlace)
  liftEffect (scrollIntoViewById (domId t))
  when inChat do
    fb <- chatFromBottom
    for_ fb \d -> when (d <= 2.0) (H.modify_ _ { atBottom = true })
  when (isJust (stripPrefix (Pattern "ask:") t) || isJust (stripPrefix (Pattern "note:") t) || isJust (stripPrefix (Pattern "msg:") t)) (liftEffect (flashById (domId t))) -- the cards are drawn by the Chat pane, which has no flash prop

failed :: forall o m. MonadAff m => ApiError -> H.HalogenM State Action () o m Unit
failed = case _ of
  StaleKey -> staleKey
  Unreachable -> H.modify_ _ { down = true }
  WantsToken -> do
    s <- H.modify _ { down = false }
    unless s.native (liftEffect (forgetToken s.tokenRef))
    liftEffect Kept.clear -- to-do #766: a bridge that wants a token again leaves nothing kept on this device
    H.modify_ _ { fromKept = false }
    H.modify_ _ { problem = Just (tokenProblem s.native) }
  Refused _ -> do
    s <- H.modify \st -> st { refused = st.refused + 1 }
    when (s.refused >= 6 && s.lastOk == 0.0) (H.modify_ _ { problem = Just Refusing })
  _ -> pure unit

-- | To-do #3388: the finish time (or null, the week's end); saved, the picker closes.
finishSend :: forall o m. MonadAff m => MonadBridge m => Json -> H.HalogenM State Action () o m Unit
finishSend v = do
  ok <- pacingSend (fromObject (O.singleton "finishBy" v))
  when ok do
    H.modify_ _ { pacingFinish = Nothing }
    liftEffect (focusById "plan-finish-change")

-- | Story #505: a pacing change from the usage popover (a mode or a pin): what the bridge saved, or its refusal in the
-- | popover. True when saved.
pacingSend :: forall o m. MonadAff m => MonadBridge m => Json -> H.HalogenM State Action () o m Boolean
pacingSend body = do
  let setP f st = st { status = map (\x -> x { plan = map (\p -> p { pacing = f p.pacing }) x.plan }) st.status }
  H.modify_ _ { pacingError = Nothing }
  r <- pacingPostBody body
  case r of
    Right j -> do
      H.modify_
        ( setP
            ( \p -> case decodePacing j of
                Just v -> Just v
                Nothing -> p
            )
        )
      pure true
    Left e -> do
      H.modify_ _ { pacingError = Just (errorText e) }
      when (e == StaleKey) staleKey
      pure false

-- | A stale key (the bridge's key really changed: --rotate-board-key; a plain restart keeps it, #141): the bar says so and
-- | offers Reload. #132: never a reload by itself (it took his half-written reply); his Reload keeps his text and place.
staleKey :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
staleKey = keepChatPlace (H.modify_ _ { keyStale = true, down = false })

-- | #2019: this page's build against the one the bridge serves (BuildHelpers.decideBuild): the bar, never a reload.
checkBuild :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit
checkBuild = do
  s <- H.get
  keepChatPlace case decideBuild { bundled: s.native, mine: buildStamp, served: s.served } of
    Current -> H.modify_ $ settled _ { newBuild = false, appBehind = false }
    ShowBar -> H.modify_ $ settled _ { newBuild = true }
    AppBehind -> H.modify_ $ settled _ { appBehind = true }

-- | #132: what his Reload kept (board.kept), read once: the draft, the reply chip, the tab; the chat's place is put
-- | back on the first thread load (restoreChat).
restoreKept :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
restoreKept = do
  raw <- liftEffect (sessionString "board.kept")
  liftEffect (sessionRemove "board.kept")
  for_ (raw >>= parseKept) \k -> do
    when (k.draft /= "") do
      H.modify_ _ { draft = k.draft }
      liftEffect (Prefs.set "draft" k.draft)
    H.modify_ _ { replying = k.replying, replyComment = k.replyComment, restoreFromBottom = k.chatFromBottom, atBottom = isNothing k.chatFromBottom }
    s <- H.get
    for_ (parsePane k.tab) \p -> when (p /= s.tab) do
      liftEffect (setHash ("/" <> paneSlug p))
      readHash

-- | The chat log's distance from its bottom (Nothing: no chat on screen).
chatFromBottom :: forall o m. MonadAff m => H.HalogenM State Action () o m (Maybe Number)
chatFromBottom = do
  el <- H.getHTMLElementRef (H.RefLabel "chatlog")
  for el \h -> liftEffect do
    let e = HTMLElement.toElement h
    top <- Element.scrollTop e
    height <- Element.scrollHeight e
    client <- Element.clientHeight e
    pure (max 0.0 (height - top - client))

restoreChat :: forall o m. MonadAff m => Number -> H.HalogenM State Action () o m Unit
restoreChat fb = do
  el <- H.getHTMLElementRef (H.RefLabel "chatlog")
  for_ el \h -> liftEffect do
    let e = HTMLElement.toElement h
    height <- Element.scrollHeight e
    client <- Element.clientHeight e
    Element.setScrollTop (max 0.0 (height - client - fb)) e
  H.modify_ _ { restoreFromBottom = Nothing, atBottom = fb < 40.0 }

-- | #132: the bar at the top coming or going makes the lanes shorter or taller; the chat keeps its distance from the
-- | bottom (the composer and the newest notes stay where they were on screen: nothing jumps under his eyes).
keepChatPlace :: forall o m. MonadAff m => H.HalogenM State Action () o m Unit -> H.HalogenM State Action () o m Unit
keepChatPlace act = do
  before <- H.gets barShown
  fb <- chatFromBottom
  act
  after <- H.gets barShown
  when (before /= after) $ for_ fb \d -> do
    el <- H.getHTMLElementRef (H.RefLabel "chatlog")
    for_ el \h -> liftEffect do
      let e = HTMLElement.toElement h
      height <- Element.scrollHeight e
      client <- Element.clientHeight e
      Element.setScrollTop (max 0.0 (height - client - d)) e
  where
  barShown s = Tuple (barText { keyStale: s.keyStale, newBuild: s.newBuild, native: s.native }) (s.appBehind && s.appBarHidden /= s.served)

sessionSet :: String -> String -> Effect Unit
sessionSet k v = do
  r <- try (window >>= Window.sessionStorage >>= Storage.setItem k v)
  pure (const unit r)

sessionRemove :: String -> Effect Unit
sessionRemove k = do
  r <- try (window >>= Window.sessionStorage >>= Storage.removeItem k)
  pure (const unit r)

-- | A string kept in this tab's sessionStorage (Nothing when absent, unreadable or blocked).
sessionString :: String -> Effect (Maybe String)
sessionString k = do
  r <- try do
    st <- window >>= Window.sessionStorage
    Storage.getItem k st
  pure case r of
    Right v -> v
    Left _ -> Nothing

round :: forall o m. MonadAff m => MonadBridge m => Array Poll -> H.HalogenM State Action () o m Unit
round polls = do
  s0 <- H.get
  H.modify_ _ { lastRound = s0.now }
  roundOk <- roundOnce s0 polls
  -- #141: the first good round after failed ones (a bridge restart, the Mac waking): everything again, in place. The
  -- cursors are dropped so each lane comes back whole; nothing of his (composer, reply, tab, scroll) is touched.
  when (refetchAfter { failuresBefore: s0.failures, ok: roundOk }) do
    -- #1999 review: an answer tapped while the bridge was away said "Not sent"; the bridge answers again: the buttons are back, the old line goes
    s1 <- H.modify _ { agentsAllAt = 0.0, changesAt = 0.0, todosLast = -1, qPickError = Nothing }
    picsBack -- to-do #3784
    void $ roundOnce s1 ([ PollAgentsAll, PollTodos, PollStatus, PollThread, PollChanges ] <> (if todoGraphOn s1 then [ PollGraph ] else []))
  -- Restart bridge: the first good round a few seconds after it was pressed is the bridge back (a missed outage too)
  for_ s0.bridgeRestarting \at -> when (roundOk && s0.now - at > 4000.0) do
    H.modify_ _ { bridgeRestarting = Nothing }
    when s0.settingsOpen (handleAction BridgeLoad)
  loadImages
  picsRound -- story #592

roundOnce :: forall o m. MonadAff m => MonadBridge m => State -> Array Poll -> H.HalogenM State Action () o m Boolean
roundOnce s0 polls = do
  oks <- for' polls \p -> case p of
    -- to-do #766: each list is asked for with the cursor of what the board holds (Utils.Kept; ?since stays for a
    -- bridge that knows no cursor). The whole list in 30 s rounds also drops the rows that left (an Older page too).
    PollAgents -> kept' "agents" ("../v1/agents?since=" <> show s0.agents.last) (\_ -> H.modify_ _ { agentsLoaded = true }) \j -> applyAgents false j $> true
    PollAgentsAll -> kept' "agents" "../v1/agents"
      ( \_ -> do
          k <- liftEffect (Kept.kept "agents")
          for_ k (applyAgents true)
          H.modify_ \st -> st { agentsLoaded = true, agentsAllAt = st.now }
      )
      \j -> applyAgents true j $> true
    PollTodos -> kept' "todos" ("../v1/todos" <> (if s0.todosLoaded then "?since=" <> show s0.todosLast else ""))
      (\j -> for_ (decodeTodosPage j) \page -> H.modify_ $ settled _ { changesHint = if isJust page.changes then page.changes else s0.changesHint })
      applyTodos
    PollStatus -> get' "../v1/status" \j -> do
      let st1 = decodeStatus j
      H.modify_ \st -> if st.seenHeld && (st1 >>= _.approved) == Just true then st { status = steady st.status st1, seenHeld = false, seenSent = 0.0 } else st { status = steady st.status st1 } -- to-do #3653: approved, so what he saw is told now
      drawCards false
    PollThread -> do
      asked <- liftEffect nowMs
      ok <- kept' "thread" ("../v1/board/thread" <> (if s0.rev == "" then "" else "?since=" <> s0.rev)) (applyThread (Just asked)) \j -> applyThread (Just asked) j $> true
      when ok (H.modify_ $ settled _ { threadLive = true }) -- story #323: the bridge answered in this page load
      pure ok
    PollChanges -> kept' "changes" "../v1/changes" (\_ -> H.modify_ \st -> st { changesSeen = st.changesHint, changesAt = st.now }) \j -> applyChanges j $> true
    PollGraph -> do
      r <- getJson "../v1/todos/graph"
      case r of
        Right j -> do
          H.modify_ \st -> st { graph = decodeGraph j, graphLast = Just st.todosLast, graphMissing = false }
          liftEffect (Kept.keep "graph" j)
          pure true
        Left Missing -> do
          H.modify_ _ { graphMissing = true, graphLast = Just s0.todosLast }
          pure true
        Left e -> failed e $> false
    PollJira -> do
      r <- getJson (jiraPath s0.jira)
      case r of
        Right j -> do
          sb <- H.get
          for_ (decodeJiraPage j) \page -> do
            H.modify_ \st -> st { jira = applyPage st.now page st.jira }
            liftEffect Zoom.placeNew
            unless page.unchanged (liftEffect (Kept.keep "jira" j))
          jiraSettled sb
          pure true
        Left Missing -> do -- an older bridge: no Jira (asked again in 5 minutes)
          sb <- H.get
          H.modify_ \st -> st { jira = noJira { at = st.now, loaded = true } }
          jiraSettled sb
          pure true
        Left e -> do
          H.modify_ \st -> st { jira = st.jira { at = st.now } }
          failed e $> false
    PollStories -> do -- story #149: the Plan lane; an older bridge has no such route (asked again in 30 s)
      r <- getJson (planPath s0.plan)
      case r of
        Right j -> do
          for_ (decodeStoriesPage j) \page -> do
            H.modify_ \st -> keepProjects $ st { plan = applyStories st.now page st.plan }
            unless page.unchanged (liftEffect (Kept.keep "stories" j))
          pure true
        Left Missing -> do
          H.modify_ \st -> st { plan = noPlan { at = st.now, loaded = true, missing = true } }
          pure true
        Left e -> do
          H.modify_ \st -> st { plan = st.plan { at = st.now } }
          failed e $> false
    PollProcesses -> do -- story #569: a nicety too; an answer that did not come leaves no old list behind
      r <- getJson "../v1/processes"
      H.modify_ \st -> st { processesAt = Just st.now, processes = steadyProcesses st.processes (either (const Nothing) decodeProcesses r) }
      pure true
    PollWatchers -> do -- to-do #480: a nicety; it never counts as a failed round (an older bridge has no such route)
      r <- getJson "../v1/watchers"
      H.modify_ \st -> st { watchersAt = Just st.now, watchers = steady st.watchers (either (const st.watchers) decodeWatchers r), installs = steady st.installs (either (const st.installs) Installs.decodeInstalls r) }
      applyHost (either (const Nothing) decodeBridgeHost r)
      -- to-do #1011: an open Settings > Watchers read before a pass ended reads again, so it shows the result
      behind <- H.gets \st -> st.settingsOpen && maybe false (\p -> pageBehind p.watchers st.watchers) st.watcherPage
      when behind (handleAction WatchersLoad)
      for_ r \j -> liftEffect (Kept.keep "watchers" j)
      open <- H.gets _.watcherCard
      when (isJust open) (handleAction WatcherCardLoad) -- to-do #710: an open card reads again with the line
      pure true
  s <- H.get
  let ok = foldl (&&) true oks
  if ok then keepChatPlace $ H.modify_ \st -> st { fromKept = false, failures = 0, lastOk = s.now, refused = 0, keyStale = false, down = false, problem = if st.problem == Just AppToken then Nothing else st.problem }
  else H.modify_ \st -> st { failures = st.failures + 1 }
  pure ok
  where
  -- to-do #2291: the round's asks go together (one after another, each a 2 s round trip on a slow link, a new note
  -- waited for the lists asked before the thread); each answer is drawn as it comes
  for' xs f = sequential (traverse (parallel <<< f) xs)
  get' path ok = do
    r <- getJson path
    case r of
      Right j -> ok j $> true
      Left e -> failed e $> false
  -- a list with its cursor: `same` when nothing moved, `whole` with the whole answer as it is now (true: keep it)
  kept' name path same whole = do
    p <- liftEffect (Kept.withCur name path)
    r <- getJson p
    case r of
      Left e -> failed e $> false
      Right j0 -> do
        f <- liftEffect (Kept.fold name j0)
        case f of
          Kept.Unchanged -> same j0
          Kept.Whole j -> do
            keep <- whole j
            when keep (liftEffect (Kept.keep name j))
          Kept.Broken -> pure unit
        pure true

-- | A whole answer of each list drawn (a poll's, or what the board kept from last time: hydrate).
applyAgents :: forall o m. MonadAff m => Boolean -> Json -> H.HalogenM State Action () o m Unit
applyAgents all j = for_ (decodeAgentsPage j) \page -> H.modify_ \st -> keepProjects $ st { agents = steady st.agents (merge (if all then { last: 0, agents: [] } else st.agents) page), finished = steady st.finished page.finished, finishedCounts = steady st.finishedCounts page.counts, agentsLoaded = true, agentsAllAt = if all then st.now else st.agentsAllAt, skipped = page.agents.skipped }

-- | The processes held until now while the new answer lists the same ones: its own time (what "overdue" is counted from)
-- | is news once a minute.
steadyProcesses :: Maybe Processes -> Maybe Processes -> Maybe Processes
steadyProcesses old new = if alike (minute <$> old) (minute <$> new) then old else new
  where
  minute p = p { at = Number.floor (p.at / 60000.0) }

-- | false: not drawn (not understood, or a question's option is selected: the rows hold still), so not kept either.
applyTodos :: forall o m. MonadAff m => Json -> H.HalogenM State Action () o m Boolean
applyTodos j = case decodeTodosPage j of
  Just page | not page.unchanged -> do
    st0 <- H.get
    if isJust st0.qPick && st0.now - st0.qPickAt < 60000.0 then pure false
    else H.modify_ (\st -> keepProjects $ st { todos = page.todos.items, todoCounts = page.counts, todoProducts = page.products, todosLast = page.last, todosLoaded = true, changesHint = page.changes, skipped = st.skipped + page.todos.skipped }) $> true
  _ -> pure false

applyChanges :: forall o m. MonadAff m => Json -> H.HalogenM State Action () o m Unit
applyChanges j = for_ (decodeChangesPage j) \page -> H.modify_ \st -> keepProjects $ st { changes = page.changes.items, checkedAt = page.checkedAt, changesReview = page.reviewName, changesNames = page.names, changesHidden = page.hidden, autofix = st.autofix { top = page.autofix }, changesLoaded = true, changesSeen = st.changesHint, changesAt = st.now }

-- | `asked`: when the bridge was asked for it (Nothing: what this device kept).
applyThread :: forall o m. MonadAff m => MonadBridge m => Maybe Number -> Json -> H.HalogenM State Action () o m Unit
applyThread asked j = for_ (decodeThread j) \th -> do
  let live = isJust asked
  away0 <- H.gets _.away
  when (live && away0) waitMark
  hid <- liftEffect pageHidden
  H.modify_ $ settled _ { served = th.build }
  checkBuild
  unless th.unchanged do
    liftEffect (History.add j) -- story #213: every row this device is served stays on it
    st1 <- H.get
    filled <-
      if live then fillBack 8 (Unread.gapBelow { from: fromMaybe 0.0 (oldestT th.rows.items), newest: fromMaybe 0.0 (oldestT (takeEnd 1 st1.rows)), gap: st1.gapAt, fresh: away0, more: th.more })
      else pure { rows: [], gap: st1.gapAt }
    let older = filled.rows
    st <- H.get
    let rows = mergeRows st.rows (keepStars st.starring st.rows (keepReactions st.reacting st.rows (older <> th.rows.items)))
    H.modify_ _ { rows = rows, gapAt = filled.gap, rev = th.rev, threadMore = st.threadMore || (th.more && not st.threadLoaded), threadLoaded = true }
    when (live && st.markKnown && st.seenNoteT <= 0.0) (markTo (newestNoteT rows)) -- never opened anywhere: nothing here is new
    when st.pics.open (void (H.fork (picsPage true))) -- story #592: a new picture shows in the open grid
    when st.starredOpen loadStars -- story #212: a star from another device shows in the open list at the next change
    case st.restoreFromBottom of
      Just fb | not st.threadLoaded -> restoreChat fb *> H.modify_ _ { coldOpen = false } -- #132: back where he was before his Reload
      -- to-do #1290: an open reactions bar holds the log still (following the end took it out of view); the pill says more came
      _ -> if not st.threadLoaded then openPlace else arrived st (away0 || hid)
  sN <- H.get
  when (live && not hid && narrowed sN && chatOn sN && not (chatAside sN) && null (unreadNow sN) && newestNoteT sN.rows > sN.seenNoteT && sN.markKnown) (markTo (newestNoteT sN.rows)) -- story #625: only what is held back is new
  backAt <- H.gets _.backAt
  when (not hid && maybe false (_ >= backAt) asked) (H.modify_ $ settled _ { away = false, coldOpen = false })
  bindUnread

-- | to-do #766: what this device kept of this bridge is drawn before the first round (the header says "Updating…"
-- | until that round is back); the round then asks only for what changed since.
hydrate :: forall o m. MonadAff m => MonadBridge m => H.HalogenM State Action () o m Unit
hydrate = do
  askMark -- to-do #2726: what he has read on his other devices
  o <- liftAff Kept.open
  liftEffect Kept.watchPlace -- to-do #2291: his place is kept when the page leaves the screen, and put back below
  pl <- liftEffect Kept.place
  H.modify_ _ { chatPlace = if pl == "" then Nothing else Just pl }
  liftEffect (Kept.bridge >>= History.use) -- story #213: the chat history is kept per the same bridge
  for_ (O.lookup "agents" o) (applyAgents true)
  for_ (O.lookup "todos" o) applyTodos
  for_ (O.lookup "changes" o) applyChanges
  for_ (O.lookup "watchers" o) \j -> H.modify_ _ { watchers = decodeWatchers j, installs = Installs.decodeInstalls j } *> applyHost (decodeBridgeHost j)
  for_ (O.lookup "graph" o) \j -> H.modify_ _ { graph = decodeGraph j }
  for_ (O.lookup "stories" o >>= decodeStoriesPage) \page -> H.modify_ \st -> keepProjects $ st { plan = (applyStories 0.0 page st.plan) { at = 0.0 } }
  for_ (O.lookup "jira" o >>= decodeJiraPage) \page -> H.modify_ \st -> st { jira = (applyPage 0.0 page st.jira) { at = 0.0 } }
  for_ (O.lookup "thread" o) (applyThread Nothing)
  -- story #213: the newest rows this device kept, past the window last served (and with no bridge at all)
  local <- liftAff History.newest
  for_ (decodeThread local) \lt -> unless (null lt.rows.items) do
    st <- H.get
    H.modify_ _ { rows = mergeRows st.rows lt.rows.items, threadMore = true, threadLoaded = true }
    unless st.threadLoaded openPlace
    bindUnread
  H.modify_ _ { fromKept = not (O.isEmpty o), agentsAllAt = 0.0, changesAt = 0.0, changesSeen = Nothing }
  loadImages

-- | A pane's and a lane's title: the MRs pane says the coordinator's word for many (to-do #195; "--changes-names"), as
-- | the bridge serves it, unless it is the other code host's word (to-do #974: PRs on a GitHub bridge, MRs on GitLab).
paneTitle :: State -> Pane -> String
paneTitle s p = case p of
  Changes -> (changeWordsOf s).many
  _ -> paneName p

laneTitle :: State -> Lane -> String
laneTitle s l = case l of
  LMrs -> (changeWordsOf s).many
  _ -> laneName l

-- | This bridge's word for a change (BoardHelpers.changeWords).
changeWordsOf :: State -> { one :: String, many :: String }
changeWordsOf s = changeWords (_.id <$> s.bridgeHost) s.changesNames

-- | To-do #974: the empty changes lane in the host's words.
noChangesText :: State -> String
noChangesText s = case _.id <$> s.bridgeHost, Proj.scopeWords (projCtx s) s.project of
  Just "github", Nothing -> "No pull requests tracked."
  Just "github", Just w -> "No pull requests " <> w <> "."
  _, Nothing -> "No merge requests tracked."
  _, Just w -> "No merge requests " <> w <> "."

-- | To-do #974: the Plan lane only where the code host can fill it (an older bridge says nothing: shown).
planOk :: State -> Boolean
planOk s = maybe true _.plan s.bridgeHost

-- | The lanes this bridge has (JiraHelpers.availableLanes, less Plan where the host cannot fill it).
lanesHere :: State -> Array Lane
lanesHere s = filter (\x -> not (elem x (tabsOff s))) (availableLanes (planOk s) s.jira)

-- | To-do #1007: the tabs he hid on this bridge (served with the code host on GET /v1/watchers).
tabsOff :: State -> Array Lane
tabsOff s = maybe [] (tabsOffOf <<< _.hiddenTabs) s.bridgeHost

-- | To-do #1007: "Hide this tab" (a lane's ⋯) or Show (Settings > General > Hidden tabs): the whole list to the bridge,
-- | then drawn from its answer; the last tab on the bar is never hidden (the menu offers it disabled; the bridge refuses too).
setTabsOff :: forall o m. MonadAff m => MonadBridge m => Array Lane -> H.HalogenM State Action () o m Unit
setTabsOff off = do
  r <- tabsPost (map laneSlug off)
  case r of
    Right j -> do
      H.modify_ _ { tabsError = Nothing, laneMenu = Nothing }
      s <- H.get
      for_ s.bridgeHost \h -> applyHost (Just h { hiddenTabs = maybe (map laneSlug off) identity (toObject j >>= O.lookup "hiddenTabs" >>= J1007.toArray <#> A1007.mapMaybe J1007.toString) })
    Left e -> H.modify_ _ { tabsError = Just (errorText e) }

-- | The bridge's code host arrived (GET /v1/watchers): where it cannot fill the Plan lane, a Plan tab picked goes to To do.
applyHost :: forall o m. MonadAff m => MonadBridge m => Maybe BridgeHost -> H.HalogenM State Action () o m Unit
applyHost h = for_ h \x' -> do
  s0 <- H.get
  now <- liftEffect nowMs
  let x = if now < s0.originsHold then x' { origins = originsNow s0 } else x' -- story #625: a list asked for before his change does not take it back
  H.modify_ \st -> st { bridgeHost = steady st.bridgeHost (Just x) }
  s <- H.get
  when (not x.plan && s.tab == Plan) (H.modify_ _ { tab = Todos })
  -- to-do #1007: a tab hidden here or on another device: off the bar and the screen; the tab it held goes to the first lane on screen
  -- to-do #1905: likewise Plan leaving (a code host that has none): laid out again, or its saved place in the dock
  -- stayed on screen as an empty column between the panels
  when (lanesHere s /= lanesHere s0) do
    laidOut s0
    s1 <- H.get
    let t = tabAfterHide (viewIn s1) s1.tab
    when (t /= s1.tab) do
      H.modify_ _ { tab = t, cursor = Nothing }
      liftEffect (setHash ("/" <> paneSlug t))

-- | Story #399: the Up next stories the Plan lane shows (its project and filters), in order.
planUpNext :: State -> Array Story
planUpNext s = (PlanGroups.groups (projPlanFilter s) (maybe [] _.stories (projPlan s).page)).upNext

-- | To-do #2480: the stories of one list a drag or an arrow moves in, in its order: "work" (the work order's Up next),
-- | "later" (its Later), else All stories' Story order (Up next before story #399's work order).
planList :: State -> String -> Array Story
planList s list =
  let
    page = (projPlan s).page
    ss = maybe [] _.stories page
    wo = workOrderOf (fromMaybe jsonNull (page >>= _.work)) s.now
  in
    case list of
      "work" -> PlanGroups.workStories wo.next ss
      "later" -> PlanGroups.workStories wo.later ss
      _ -> planUpNext s

-- | To-do #2480, #2496: the refs of one drag list, in its order (a story's ref; a to-do row's key, "todo:12").
planRefs :: State -> String -> Array String
planRefs s list = if PlanGroups.isTodoList list then map _.key (planTodos s list) else map _.ref (planList s list)

-- | To-do #2494: what is around a drag list, for the words when a card is pulled out of it (PlanHelpers.stuckWords).
planAround :: State -> String -> { running :: Boolean, other :: Boolean }
planAround s list =
  let
    other = case list of
      "todo" -> not (null (planList s "work"))
      "latertodo" -> not (null (planList s "later"))
      "work" -> not (null (planTodos s "todo"))
      "later" -> not (null (planTodos s "latertodo"))
      _ -> false
  in
    { running: not (null (workOrderOf (fromMaybe jsonNull ((projPlan s).page >>= _.work)) s.now).running), other }

-- | To-do #2496: the to-do rows of Up next ("todo") or Later ("latertodo"), in the work order's order.
planTodos :: State -> String -> Array WorkRow
planTodos s list =
  let
    wo = workOrderOf (fromMaybe jsonNull ((projPlan s).page >>= _.work)) s.now
  in
    PlanGroups.workTodos (if list == "latertodo" then wo.later else wo.next)

-- | To-do #2496: the move that drops row `ref` of a drag list at index `to` (counted without it): a to-do's goes to
-- | POST /v1/todos/order, a story's to POST /v1/stories/order. Nothing when it would not move.
planGo :: forall o m. MonadAff m => MonadBridge m => State -> String -> String -> Int -> Maybe (H.HalogenM State Action () o m Unit)
planGo s list ref to
  | PlanGroups.isTodoList list = PlanGroups.todoMove (planTodos s list) ref to <#> todoPlanMove list ref
  | otherwise = movePlace (planList s list) ref to <#> planMove list ref

-- | One place up (-1) or down (+1): the arrow keys or a touch screen's arrows. Nothing at an end.
planStep :: forall o m. MonadAff m => MonadBridge m => State -> String -> String -> Int -> Maybe (H.HalogenM State Action () o m Unit)
planStep s list ref step = findIndex (\x -> toLower x == toLower ref) (planRefs s list) >>= \from -> planGo s list ref (from + step)

-- | To-do #2496: one to-do move to the bridge; its answer is GET /v1/stories' (the work order in the new order).
todoPlanMove :: forall o m. MonadAff m => MonadBridge m => String -> String -> PlanGroups.TodoMove -> H.HalogenM State Action () o m Unit
todoPlanMove list ref mv = do
  H.modify_ _ { planOrderBusy = true, planOrderNote = Nothing }
  r <- todoOrderPost mv.ids mv.id mv.priority
  case r of
    Right j -> do
      for_ (decodeStoriesPage j) \page -> H.modify_ \st -> keepProjects $ st { plan = applyStories st.now page st.plan }
      planMoved { list, ref, bad: false, text: "Moved. Claude starts to-dos in this order from now on." <> maybe "" (\p -> " It is " <> p <> " priority now.") mv.priority }
    Left e -> planMoved { list, ref, text: "Not moved: " <> errorText e, bad: true }

-- | A move's answer is in: its note, and the Plan shows its own list again. A dragged card (to-do #2523) is already at its
-- | spot in the new order, so its marks go in the same turn; one the bridge refused slides back.
planMoved :: forall o m. MonadAff m => { list :: String, ref :: String, text :: String, bad :: Boolean } -> H.HalogenM State Action () o m Unit
planMoved note = do
  H.modify_ _ { planOrderBusy = false, planOrderNote = Just note, planDrag = Nothing }
  liftEffect (if note.bad then CardDrag.goBack else CardDrag.done)

-- | Story #399: one move to the bridge (POST /v1/stories/order); its answer is the list in the new order.
planMove :: forall o m. MonadAff m => MonadBridge m => String -> String -> Place -> H.HalogenM State Action () o m Unit
planMove list ref place = do
  H.modify_ _ { planOrderBusy = true, planOrderNote = Nothing }
  r <- case place of
    Top -> storyOrderPost ref "top" Nothing
    Before a -> storyOrderPost ref "before" (Just a)
    After a -> storyOrderPost ref "after" (Just a)
  case r of
    Right j -> do
      for_ (decodeStoriesPage j) \page -> H.modify_ \st -> keepProjects $ st { plan = applyStories st.now page st.plan }
      s <- H.get
      let watcherOn = maybe false _.on (find (\w -> w.id == "stories") s.watchers)
      planMoved { list, ref, bad: false, text: "Moved. Claude works in this order from now on." <> (if watcherOn then " GitHub gets the new order at the Stories watcher's next check." else " GitHub gets the new order when the Stories watcher is on.") }
    Left e -> planMoved { list, ref, text: "Not moved: " <> errorText e, bad: true }

-- | Story #414: when an Ask box closes, focus goes back to the chip that opened it (the graph's chooser has none).
backToChip :: forall o m. MonadAff m => MonadBridge m => { ref :: String, section :: Maybe String } -> H.HalogenM State Action () o m Unit
backToChip a = liftEffect (focusById (askBtnId a.ref a.section) *> focusById "plan-ask-pick")
