-- | Everything the board's shell does, in one type the panels' render functions share.
module Component.Action
  ( Action(..)
  ) where

import Bridge.Types.Diff (Anchor, DiffTarget)
import Bridge.Types.Installs (Change) as Installs
import Component.BoardHelpers (Pane)
import Data.Argonaut.Core (Json)
import Component.ChatHelpers (DictIn, Reply)
import Component.Dock (Edge, Target)
import Component.Lanes (Dir, Lane)
import Component.TodosHelpers (Src, Tab)
import Data.Maybe (Maybe)
import Graph.Zoom (ZoomOp)
import Utils.TextSize (TextSize)
import Component.SettingsTab as SettingsTab
import Web.Event.Event (Event)
import Web.UIEvent.KeyboardEvent (KeyboardEvent)

data Action
  = Init
  | Tick
  | RefreshNow
  | Visibility
  | ReloadNow -- #2019: the new-version notice's Reload
  | HideAppBar -- the app's "board differs" notice's Hide: hidden until the bridge serves yet another build
  | InstallAsk -- the app-behind notice's tap: ask Claude, in the chat, to install the latest app (not twice in five minutes)
  | UpdateSheet Boolean -- the Install update chip opens (true) or closes the "Update ready" sheet
  | UpdateLater -- the sheet's Not now: close it and hide the chip until the next version
  | UpdateInstall -- the sheet's Install now: close it, then the same ask as InstallAsk
  | ToggleNotices -- to-do #309: the header's notice line opens or closes the list of every notice
  | NoticeAct String -- a notice's button, by its action kind (settings, reload, hide, install)
  | HashChanged
  | KeyDown KeyboardEvent
  | SelectPane Pane
  | AgentsTab String
  | FinishedSearch String -- to-do #343: Work › Finished's search box
  | OlderAgents
  | TodoTab Tab
  -- | docs/plans/2026-12-10-todo-sources.md: the To do lane's From chips and repo menu ("" = all repos)
  | TodoFrom Src
  -- | Story #178: a change's "comments to answer" chip (its id): the To do lane, For you, on the Reviews chip, that change's rows only (to-do #989)
  | ReviewsOpen String
  -- | to-do #989: the To do lane's "Show all reviews" button: drops the one-change filter
  | ReviewsAll
  -- | to-do #1037: a change whose comments are all ticked (handled): its card still opens them, in To do's Done tab
  | ReviewsHandled String
  | SetProject String -- story #248: the lane bar's Project menu ("" All, "@none" No project, else a repo)
  | FoldBlocked
  | ToggleTodo Int
  | AskTodo Int
  -- | docs/plans/2026-12-11-question-expiry.md: a question row's option. A click selects it (highlighted; the list stops
  -- | reordering while one is selected); the row's Send confirms it as his answer; a second click on it, or Cancel, drops it.
  | PickOption Int String
  -- | #1999: a tap on an option of a question drawn in its note (Chat): sent at once as his answer to the row
  | AnswerNote Int String
  | SendPick
  | CancelPick
  -- | #2013: Reply on a chat bubble (his message or Claude's note): the chip over the box, the send carries replyTo
  | ReplyTo Reply
  -- | To-do #3096: the microphone beside Reply: the same chip, and the app listens (ChatHelpers.voicePlan)
  | ReplyVoice Reply
  | ClearAsk
  -- | Story #361: the reply chip's "Answers the question" box (on: the reply answers its question; off: only a comment)
  | ReplyAnswers Boolean
  | Jump String
  | FilterInput String
  | FilterKey KeyboardEvent
  | DraftInput String
  | ComposerKey KeyboardEvent
  | Send
  | SendNow -- Send, once the app's dictation is over (P3-R1)
  | ChatScrolled
  | OlderThread
  | ToBottom
  | ToFirstNew -- to-do #3816: the first unread message to the top of the chat
  | UnreadSeen (Array String) -- to-do #2726: the page ids of unread messages that were on screen (Utils.Unread)
  | ToggleKeys
  | TokenInput String
  | TokenKey KeyboardEvent
  | SaveToken
  | TickTodo Int Boolean
  | TickStep Int Int Boolean -- to-do #295: a step's checkbox (row, step 1-based, ticked); an input step sends its field's value
  | StepDraft Int Int String -- an input step's field as he types
  | PickStep Int Int String -- lanes: one of his step's choices tapped (row, step, choice): ticks the step with it
  | StaleDo Int Int String String -- a "Still want these?" row's answer for one listed row: (row, listed row, now | notbefore | drop, span)
  | PassBack Int -- lanes: "Back to Claude" on a row whose open step is his (the reason is the draft of step 0)
  | StepCommit Int Int String -- Enter in (or leaving) an input step's field: ticks the step with that value when it is not empty
  | DismissTodo Int -- a source's row (to-do #255): hidden until its source reports something new
  | RepeatTodo Int String -- story #324: pause, resume or drop a recurring row
  | LaterTodo Int Boolean -- story #253: true parks it in Later, false brings it back to its owner's column
  | LaterGroup (Array Int) Boolean -- story #358: a group's one button: these rows to Later (true) or back (false)
  | FoldTodoGroup String -- story #358: a to-do group's header folds or unfolds it (its key; board.todoGroupFolds)
  | GroupDraft Int String -- story #358: the opened row's Group field as he types
  | GroupTodo Int String -- story #358: put the row in the group with this name ("" takes it out)
  | GroupKey Int KeyboardEvent -- story #358: Enter in the Group field saves it
  | PriorityTodo Int String -- his priority chip: the row's new level
  | SeenTodo Int
  | SeenAll (Array Int)
  | UndoTick
  | UndoHeld Int -- to-do #2475: Undo on a row held where it was after his tick moved it
  | UndoMove -- to-do #2133: the group toast's Undo: the rows that move moved go back
  | ToggleAgent String
  | DismissFinished String -- to-do #1039: Just finished row's Dismiss: off Now on every device (it stays under Finished)
  | OpenInFinished String -- to-do #932: Now's Just finished row: to its row under Finished, opened
  | CardPick String Int String
  | CardOther String Int
  | CardOtherInput String Int String
  | CardSend String
  -- | #2005: a question card opened whole, or folded again (a phone)
  | CardFold String
  | HoldDecide String Boolean -- a permission / blocked card's Allow (True) or Deny, on a --mac-confirm bridge
  | PhonePair -- phone approvals (Bridge.Types.Phone): show a pairing QR code
  | PhoneForget String -- that device's id ("" for an older bridge's one device)
  | PhoneHideQr
  | CompactSession -- the header's Compact (to-do #516): POST /v1/session/compact
  | PlanPopover Boolean -- msg #1854: the plan chip's popover opens or closes
  | PlanPopSettings -- its "Usage settings" link: close it, open Settings > Tokens
  | PacingStep String Int -- to-do #1952: a Pacing stepper in that popover: the key (max, onPace, ahead, pauseAt) and its new value
  | PacingMode String -- story #505: Auto or Manual in that popover's mode switch
  | PacingPinDraft (Maybe { count :: Int, hours :: Int }) -- story #505: the pin being set (Nothing: closed)
  | PacingReset Boolean -- "I reset it now" in that popover: the week's use counts from now to its end (false: take it back)
  | PacingFinishDraft (Maybe { day :: Int, time :: String }) -- to-do #3388: "Finish by" in that popover: the day (days since 1970, his zone) and "HH:MM" being picked (Nothing: closed)
  | PacingFinishKey Boolean KeyboardEvent -- ... a key in its time field: Enter sets it (true: it cannot be set as it stands)
  | PacingFinishSave -- ... the picked time is the one the week's pace runs to
  | PacingFinishClear -- ... back to the week's end
  | PacingPinSave -- story #505: pin the draft's count for its hours
  | ConnPopover Boolean -- #2010: the connection chip's popover (what Direct or Relay means) opens or closes
  | ConnFix String -- to-do #4034: its one button when the relay cannot be used (locked | unpaired | addressOnly)
  | ConnPopSettings -- its "Connection settings" link: close it, open Settings > Connection
  | KeepBoxFocus Event -- #2010 review: a press on Send keeps the focus (and a phone's keyboard) in the message box
  | SessionMenu Boolean -- story #357: the header's Claude menu (Compact, Clear, Restart) opens or closes
  | SessionPick String -- a pick in it: "compact" asks what to keep; "clear" and "restart" ask first
  | CompactDraft String -- to-do #2064: Compact's box, the note being typed
  | CompactKey KeyboardEvent -- Cmd or Ctrl+Return in it compacts
  | CompactSend -- its Compact: POST /v1/session/compact with the note; the box stays, note kept, when it fails
  | CompactCancel -- its Cancel: closed, the note dropped
  | SessionCancel -- the confirm's Cancel: the menu closes, nothing is sent
  | SessionRefusedClose -- to-do #2134: the refusal line's close button
  | SessionConfirm String -- the confirm's answer: POST /v1/session/clear or /v1/session/restart
  | ToggleSettings -- the header gear opens or closes the Settings sheet (Component.Settings)
  | SaveTranscript Boolean -- story #152: Settings > General > Save transcript (false: only what is new since this device's last save; true: the whole conversation)
  | BridgeLoad -- Settings, Bridge (to-do #290): read GET /v1/bridge/settings
  | BridgeToggle String Boolean -- turn a bool setting on or off
  | BridgeSeconds String Int -- a seconds setting's new value (to-do #517)
  | BridgeUrlInput String -- the relay address being typed
  | BridgeUrlSave
  | BridgeRestart
  -- | Settings, Watchers (to-do #483): read GET /v1/watchers?settings=1; change one setting of a watcher (its id and
  -- | {key: value}); Run now
  | WatchersLoad
  | CodeHostAsk (Maybe String) -- the host tapped, asked about first (Nothing: Cancel)
  | CodeHostSet String -- POST /v1/code-host {host}
  | GitlabHostInput String -- to-do #1069: the GitLab host being typed (Settings > General > Code host)
  | GitlabHostCheck -- POST /v1/code-host {gitlabHost}: save it and check the sign-in there
  | GitlabHostOpen -- to-do #998: "Use a different host" shows the field
  | WatcherSet String Json
  | WatcherRun String
  -- | Story #432: your own watchers. Open the form (Nothing: a new one; Just id: edit that one), a field as he types
  -- | (name | command | every | limit), Save (add or change), Cancel; ask before Delete (Nothing: Cancel), Delete.
  | OwnFormOpen (Maybe String)
  | OwnFormField String String
  | OwnFormSave
  | OwnFormCancel
  | OwnDeleteAsk (Maybe String)
  | OwnDelete String
  -- | Settings, Watchers (to-do #838): open one watcher's own page from the list (Nothing: back to the list)
  | WatcherPick (Maybe String)
  -- | A watcher's card (to-do #710): open it (a Watchers row tapped; GET /v1/watchers/<id>), close it, read it again
  | WatcherOpen String
  | WatcherClose
  | WatcherCardLoad
  -- | Settings, Add-ons (to-do #733, docs/add-ons.md): read GET /v1/addons; change one setting of an add-on (its id and
  -- | {key: value}); start one of its jobs (install | update | check | uninstall | cancel); show or hide a failed
  -- | job's log; ask before "Remove downloads" (Just the add-on) or take the question away (Nothing)
  | AddonsLoad
  -- | Settings, Tokens (story #194, Bridge.Types.Tokens): read GET /v1/tokens (True: count again now); change one token
  -- | switch ({key: value}, POST /v1/tokens/switches); the work check is its watcher's switch (WatcherSet "work")
  | TokensLoad Boolean
  | TokenSwitchSet String Json
  -- | Auto-fix (story #327): open or shut the MRs Filters section; one repo's switch (POST /v1/changes/autofix {repo, on})
  | AutofixOpen Boolean
  | AutofixSet String Boolean
  -- | Plan pacing (story #191): turn it on or off ({on}); a field of the reading as he types (used | reset); Save reading
  | PaceSet Json
  | PaceField String String
  | PaceSave
  | AddonSet String Json
  | AddonDo String String
  | AddonLog String
  | AddonRemoveAsk (Maybe String)
  -- | Settings, Profiles and This device (to-do #352, Bridge.Types.Shell): in the app each goes to the app
  | ProfileUse String -- switch to that profile (the app reloads the board on its bridge)
  | ProfileFormOpen String String -- the sheet's mode (add | edit) and the profile it edits ("" to add)
  | ProfileField String String -- name | url | token | pairing as he types; relay ("on" or ""); road (auto | direct | relay)
  | ProfileSave
  | ProfileCancel
  | ProfileStopPairing -- Close while a pairing waits asks first; this is the yes: the wait ends and the sheet closes
  | ProfileRemoveAsk String -- Delete asks in place ("" keeps it)
  | ProfileRemove String
  | ProfilePair String -- the sheet's Pair (again): what the sheet holds is saved, then the app's camera
  | ProfileTest -- the live profile's Test: the app reads the bridge and says what it found
  | ProfileDemo -- Try the demo: the app starts its demo bridge and makes its profile live
  | ProfilePush String Boolean -- a profile's notifications on this device (to-do #329): the app tells that bridge
  | PrefToggle String Boolean -- one of this device's switches
  | TextSizePick TextSize -- Settings' Text size (to-do #760)
  | RichBoxSet Boolean -- #527: Settings' Message box: formatting as he types, or the plain text box
  -- | Settings' tabs (to-do #761): pick one (kept on this device); open Settings on one (the header's connection chip)
  | SettingsTabPick SettingsTab.Tab
  | SettingsShow SettingsTab.Tab
  -- | To-do #2299: a picture opened full screen: the pictures it is shown with (their ids, the words that name them) and
  -- | which one (to-do #3253); the viewer's next or previous one (1 or -1), Close and Save
  | ViewImage (Array { id :: String, label :: String }) Int
  | PicViewerStep Int
  | PicViewerClose
  | PicViewerSave
  -- | To-do #3784: a picture that did not load tapped; the connection back or changed; boxes of such pictures scrolled
  -- | into view; an <img> that could not draw the bytes it was given (its key, its object URL)
  | PicAgain String
  | PicsBack
  | PicsSeen (Array String)
  | PicBroken String String
  -- | Story #512 (Component.Capture): the camera button (its own id: the focus goes back to it); the sheet's note (typed, a key in it), Cancel and Send; the
  -- | status line's Try again (or Try now), Discard and Open Chat
  | CaptureTap String
  | CaptureUndo { n :: Int, btn :: String } -- to-do #3266: the screenshot that joined the message is taken off again
  | CaptureNote String
  -- | phases 4 and 5: a picture chosen in the sheet, the browser asked again, the row taken off the message
  | CapturePicked Event
  | CaptureAskAgain
  | CaptureAboutOff
  | CaptureKey KeyboardEvent
  | CaptureCancel
  | CaptureKeep -- to-do #3292: the answers to "Your words are not sent yet": the window stays, or goes with them
  | CaptureThrow
  | CaptureSend
  | CaptureSendNow -- CaptureSend, once the app's dictation is over (as SendNow)
  | CaptureRetry
  | CaptureDiscard
  | CaptureChat
  | ShowCards
  -- | Steps 3 to 5 (step 4 of docs/plans/2026-12-11-native-shell.md), the app's bundled board only: Speak / Stop (the
  -- | app's dictation), an `nr-native` event from the app, and "Allow or deny in the app" (the app's own sheet)
  | MicToggle DictIn -- the box its words go into (to-do #3292)
  | NativeEvent Event
  | AppCards
  | HoldLeave String -- to-do #3071: Leave it on a card this device cannot answer (the app puts it away here)
  -- | The 📎 in the app: the app's own attach menu (Screenshot of this screen, Photo Library, Take Photo, Choose Files)
  | AppAttach
  -- | Story #323: the Hands-free switch; a press or a key anywhere while it is on ("tap" ends it, "switch" is the switch
  -- | itself, whose click toggles); the loop's 250 ms clock
  | HandsFreeToggle
  | HandsFreeTouch String
  | HandsFreeTick
  | HandsFreeDismiss
  -- | #2002: his tapbacks on a note: the bar opens on the ⋯ (or a long press), a tap sets or takes off one
  | ReactMenu Int
  | TapAnywhere Event -- to-do #2015: a tap anywhere on the board; outside the open reactions bar it closes it
  | React Int String
  -- | Story #212: star or unstar one message ("msg:<id>" his, "note:<id>" Claude's; true stars it); the Chat lane's Chat |
  -- | Starred switch; a row of the Starred list opens its message in the chat
  | StarMsg String Boolean
  | ChatStarred Boolean
  | StarJump String
  -- | Story #592 (Component.ChatPictures): the Chat lane's Pictures: opened; whose ("all", "mine", "theirs"); the search's
  -- | words; the grid scrolled (which small ones to fetch); Try again; a picture tapped (its uid); in the viewer, Show in
  -- | chat; the way back from there
  | PicsOpen
  | PicsWho String
  | PicsQuery String
  | PicsLook
  | PicsRetry
  | PicsTap String
  | PicsShow
  -- | To-do #3877: Show in chat on an opened to-do (the to-do, the message's key), and the way back from there
  | ShowInChat Int String
  | BackToTodo Int
  -- | To-do #4293: a tap on a bubble's quote (the message it is of, its own test id); on the line over the box that says what
  -- | became of his reply; the way back to where he was; the keyboard's focus on that line (true) or gone from it
  | QuoteShow String String
  | ReplyShow
  | PlaceBack
  | ReplyHold Boolean
  | BackGone -- its ✕: he stays in the chat
  -- | Story #326 (Component.Search): the search sheet opens (/ or the header's button), its words change, a fetch after
  -- | the typing pause (its sequence number), the box's keys, a hit chosen (its row key), the sheet closes
  | SearchOpen
  | SearchInput String
  | SearchRun Int
  | SearchKey KeyboardEvent
  | SearchPick String
  | SearchClose
  | LongPress Int
  -- | #2006: "Fix it" on a change row: ask in the row, cancel, or send the one chat message
  | FixAsk String
  | FixCancel
  | FixSend String
  -- | docs/plans/2026-12-11-work-reconcile.md: "This is wrong" on a Work row: ask in the row, cancel, or report it
  | WrongAsk String
  | WrongCancel
  | WrongSend String
  -- | to-do #832: Stop on an orphaned job: ask in the row ("Stop it?"), then the bridge ends its processes
  | StopAsk String
  | StopCancel
  | StopSend String
  -- | to-do #925: Resume on a paused agent row: one tap, the bridge asks the main session (nothing is lost, so no question)
  | ResumeSend String
  -- | story #170: ❓ on any Work row: one tap asks Claude about it (a REACTION line naming the row)
  | AskRow String
  -- | story #306: Show output / Refresh on an agent row (the bridge reads its transcript now), and Hide
  | OutputShow String
  | OutputHide String
  -- | story #322: Changes on a Work or MRs row (GET /v1/diff, read on the tap): open the sheet, a file, back to the
  -- | list, close; a line's or the file's comment box (open, typing, Save, Cancel), Delete one; Send them all as one
  -- | chat message; Discard (asked first)
  | DiffOpen DiffTarget
  | DiffClose
  | DiffPick String
  | DiffBack
  | DiffEdit Anchor
  | DiffEditInput String
  | DiffEditSave
  | DiffEditCancel
  | DiffDelete String -- asks first (the sheet's deleteAsk)
  | DiffDeleteAnswer Boolean -- the question's Delete (true) or Keep it
  | DiffToChat -- after a send: close the sheet, open Chat
  | DiffSend
  | DiffDiscardAsk Boolean
  | DiffDiscard
  -- | #2008 lanes: the window's width, a lane's × / ⋯ row (move, default width) a grip's drag, keys and double
  -- | click, and Reset layout
  | Resized
  | HideLane Lane
  -- | To-do #1007: "Hide this tab" in a lane's ⋯ (off the lane bar on every device of this bridge) and Settings >
  -- | General > Hidden tabs' Show
  | InstallsSet Installs.Change -- to-do #3300: when new versions go on, a pause, or Install on what waits
  | FromMenu -- story #625: the chat's filter by app and device, opened or closed
  | FromPick Boolean String -- a device's key (true) or an app's name (false), in or out of the filter
  | FromAll
  | FromSettings
  | NameDevice (Maybe { key :: String, text :: String }) -- Settings: the name being typed; Nothing: given up
  | NameSave
  | AppHere String Boolean -- an app's messages in this chat too (true), or only in that app
  | HideTab Lane
  | ShowTab Lane
  | LaneMenu Lane
  | MoveLane Lane Dir
  | ResetWidth Lane
  | ResetLayout
  | GripDown Lane Event
  | GripMove Event
  | GripUp
  | GripKey Lane KeyboardEvent
  -- | docs/plans/2026-12-11-board-dock-layout.md: a panel dragged by its title line onto another's edge, a divider's
  -- | drag / keys / double-click (by its place in Dock.dividers), and the ⋯ menu's Move to (target, then edge) and Even
  | DockDown Lane Event
  | DockMove Event
  | DockUp
  | DockCancel
  | DivDown Int Event
  | DivMove Event
  | DivUp
  | DivKey Int KeyboardEvent
  | DivEven Int
  | MoveTarget Target
  | MoveTo Lane Edge
  | EvenSizes Lane
  | AutoArrange -- the automatic arrangement's hand-made version for this width dropped
  -- | The Work lane's ⋯ "Show system jobs" (the Roundhouse's own plumbing), kept per device as board.systemJobs
  | ShowSystem Boolean
  -- | The Work lane's kind chips (Agents / Jobs / Services, board.workKindsOff), "Hide rows like this" and its undo
  -- | (board.workHidden: by label), and "N hidden · Show" (for now only)
  | WorkKind String
  -- | Msg #1893: the phone's Work Filters row opened or folded (board.workFiltersOpen, the device's)
  | WorkFilters
  -- | To-do #2269: the phone's "Background jobs" line opened or folded (board.workBgOpen, the device's)
  | WorkBgJobs
  -- | To-do #2269: a phone's ⋯ on a Work card ("ticket:<key>") or row ("agent:<id>") shows its buttons; again hides them
  | WorkMenu String
  -- | To-do #2138: the To do lane's Filters button opened or shut (board.todoFiltersOpen, the device's)
  | TodoFilters
  | HideLike String
  | UnhideLike String
  | RevealHidden Boolean
  -- | Msg #806: an agent's Job rows folded or unfolded under it (its id, how many; board.workJobFolds)
  | FoldJobs String Int
  -- | To-do #3293: a part of Work's Now list opened or closed: a group's own details ("ticket:<key>") or an opened row's
  -- | brief and messages ("more:<id>")
  | ToggleWork String
  -- | Msg #3089: every row under Now opened, or all of them slim lines again (board.workExpanded, the device's)
  | ExpandWork
  -- | Msg #1840: a Work › Finished card opened or folded again (its key; open for this session only, not kept)
  | OpenFinished String
  -- | Story #298: a watcher group on Work folded or opened (its id; board.watcherGroupFolds, the device's)
  | FoldWatcherGroup String
  -- | #2026: a lane's List | Graph switch, and a graph opened over the board (Nothing: closed)
  | LaneGraph Lane Boolean
  | GraphWide (Maybe Lane)
  -- | docs/plans/2026-12-10-jira.md: the Jira lane's list chips (Nothing: All)
  | JiraPick (Maybe String)
  | JiraOpen (Maybe String) -- story #177: an issue's page (Nothing: back to the list)
  | JiraDone Boolean
  -- | To-do #1907: the Jira graph's zoom (a button, the wheel with ctrl/cmd, a pinch), with the event it came from
  | JiraZoom ZoomOp Event
  | JiraShowDone Boolean -- to-do #1928: the Jira graph's Show done checkbox
  | JiraEpic (Maybe String) -- story #428: the Jira graph's epic chip (Nothing: All epics)
  | JiraSettings
  -- | Story #149: the Plan lane. A story's page (Nothing: the list; a tag on a Work or To do row opens it on the Plan
  -- | lane), its repo chip (Nothing: All), Ready only, Done lately unfolded, and Stories settings opened from the lane
  | PlanOpen (Maybe String)
  | PlanBack
  | PlanReady Boolean
  | ShowEnded Boolean -- story #246: Show merged on the Changes panel (board.changesShowEnded)
  | PlanDone Boolean
  | PlanSettings
  -- | Story #414: Ask Claude about a story, from its row, its graph chooser or a section of its page: open the box (the story,
  -- | the section it was asked from), the words typed, Ask Claude (a `[re story owner/repo#n]` message to chat), Cancel
  | PlanAskOpen String (Maybe String)
  | PlanAskInput String
  | PlanAskSend
  | PlanAskCancel
  | PlanAskKey KeyboardEvent -- Escape closes the box; Cmd or Ctrl+Return sends
  -- | Story #399: a card dragged in the Plan (Utils.CardDrag: lifted at a client y, let go, or taken away) or moved one
  -- | place with the arrow keys on its grip; the new order goes to the bridge (POST /v1/stories/order)
  -- | (to-do #2480) the first String names the list dragged in: "work" (Up next's stories), "later" (Later's stories)
  -- | or "stories" (All stories' Story order); PlanMoveStep is a touch screen's up (-1) or down (+1) arrow on a row
  | PlanDragStart String String Number
  | PlanDragEnd
  | PlanDragCancel
  | PlanStay String -- to-do #2494: a card that cannot move was pulled (its row's key): it says why for a few seconds
  | PlanMoveKey String String KeyboardEvent
  | PlanMoveStep String String Int
  -- | Settings > Watchers > Stories: the repo being typed, and Add
  | StoryRepoInput String
  | StoryRepoAdd
  -- | docs/plans/2026-12-11-board-send-pictures.md: his pictures for the next message: a paste in the box, a drag over
  -- | and a drop on the chat pane, the 📎 picker, ✕ on one in the tray
  | ComposerPaste Event
  | BoxOffer -- #527: the box holds a paste that could be a code block, or no longer does
  | BoxMakeCode
  | BoxOfferClose
  | BoxBroken -- #527: the formatting box failed: the plain text box, with the same words
  | ChatDragOver Event
  | ChatDragLeave Event
  | ChatDrop Event
  | PickShots Event
  | ShotLineGo -- story #512: the line "Screenshot is in Chat", tapped
  | RemoveShot Int
  -- | To-do #2270: how much of a picture's or file's upload is sent (0 to 1); Try now / Try again on one.
  | ShotSent Int Number
  | RetryShot Int
  | RetryShots (Array Int)
  | RemoveShots (Array Int)
  -- | A draft's or code block's Copy (Component.Markdown): its exact text, and the click (the button shows "Copied")
  | CopyText String Event
