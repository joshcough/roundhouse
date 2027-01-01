import Foundation

/// Accessibility identifiers of the AI window (format `area.element[.key]`); UI tests find controls by these, never by
/// visible text. `panel` is set by the host app on the view that holds the window (value `side` or `sheet`).
/// A tab's value is `selected` or empty; a message's label is its text and its value its role.
public enum BridgeChatID {
    public static let panel = "ai.panel"
    /// Settings, Bridge (BridgeAdminView, to-do #290)
    public static let passwordWanted = "ai.passwordWanted", passwordOpen = "ai.passwordOpen"
    public static let bridgeAdminRestart = "settings.bridge.restart"
    public static let bridgeAdminError = "settings.bridge.error"
    public static let bridgeAdminURL = "settings.bridge.url"
    public static let bridgeAdminConfirmOff = "settings.bridge.confirmOff"
    public static func bridgeAdminToggle(_ key: String) -> String { "settings.bridge.toggle." + key }
    public static func bridgeAdminSeconds(_ key: String) -> String { "settings.bridge.seconds." + key }
    public static func bridgeAdminForget(_ id: String) -> String { "settings.bridge.forget." + id }
    public static let bridgeAdminForgetConfirm = "settings.bridge.forgetConfirm"
    /// Settings, Profiles (ProfilesView, to-do #307): a row per profile (value `live` on the live one), Add, the add form.
    public static func profileRow(_ name: String) -> String { "settings.profile." + name }
    public static let profileAdd = "settings.profile.add"
    public static let profileAddRelay = "settings.profile.addRelay"
    public static let profileAddDirect = "settings.profile.addDirect"
    public static let profileName = "settings.profile.name"
    public static let profileURL = "settings.profile.url"
    public static let profileToken = "settings.profile.token"
    public static let profileSave = "settings.profile.save"
    public static let profileRename = "settings.profile.rename"
    public static let profileDeleteAsk = "settings.profile.deleteAsk"
    public static let profileDeleteKeep = "settings.profile.deleteKeep"
    public static let profileDeleteConfirm = "settings.profile.deleteConfirm"
    /// Settings, the live relay profile's pairing (BridgeConnectionView, to-do #349): its line, the button, the sheet's Done.
    public static let relayPairStatus = "settings.relay.status"
    public static let roadPicker = "settings.road.picker"          // Automatic / Address only / Relay only (to-do #477)
    public static let roadInUse = "settings.road.inUse"            // the road in use now
    public static let roadTrouble = "settings.road.trouble"        // why the relay cannot be used
    public static let roadMend = "settings.road.mend"              // and the one button for it
    public static let relayPairOpen = "settings.relay.pair"
    public static let relayPairDone = "settings.relay.done"
    /// "Connect your AI" (ConnectAIView): the sheet, its three rows and their buttons, the paste page, the once-per-company
    /// Send card, and the chat's own way in (the empty chat's button, the blocked line's button). Status value: `testing`,
    /// `connected` or `problem`.
    public static let connectOpen = "connect.open"
    public static let connectBlockedOpen = "connect.blockedOpen"
    public static let connectSheet = "connect.sheet"
    public static let connectPasteKeyRow = "connect.row.pasteKey"
    public static let connectThisDeviceRow = "connect.row.thisDevice"
    public static let connectOtherRow = "connect.row.other"
    public static let connectPasteKey = "connect.pasteKey"
    public static let connectUseKey = "connect.useKey"
    public static let connectThisDevice = "connect.thisDevice"
    public static let connectOther = "connect.other"
    public static let connectBack = "connect.back"
    public static let connectDone = "connect.done"
    public static let connectGetKey = "connect.getKey"
    public static let connectPrice = "connect.price"
    public static let connectKey = "connect.key"
    public static let connectTest = "connect.test"
    /// The line under a disabled Test and save that says what it still needs.
    public static let connectTestNeeds = "connect.test.needs"
    public static let connectRemove = "connect.remove"
    public static let connectRemoveCancel = "connect.remove.cancel"
    public static let connectRemoveConfirm = "connect.remove.confirm"
    public static let connectStatus = "connect.status"
    public static let connectConnected = "connect.connected"
    public static let connectRemoveQuestion = "connect.remove.question"
    public static let connectNote = "connect.note"
    /// The empty Ask chat's "No AI is connected yet." line (the button beside it is `connectOpen`).
    public static let connectNoKey = "connect.noKey"
    public static let connectConsent = "connect.consent"
    public static let connectConsentCancel = "connect.consent.cancel"
    public static let connectConsentSend = "connect.consent.send"
    /// The consent card's "More below" hint while its words scroll and the end is not on screen.
    public static let connectConsentMore = "connect.consent.more"
    /// The empty Ask chat's "Answers run on this device." line (the on-device model answers; the Connect button is optional).
    public static let connectOnDevice = "connect.onDevice"
    /// The Connect button on the one "Not sent. No AI is connected yet." note.
    public static let connectNotSent = "connect.notSent"
    public static func connectProvider(_ id: String) -> String { "connect.provider.\(id)" }
    public static let close = "ai.close"
    public static let badge = "ai.badge"
    public static let tabAsk = "ai.tab.ask"
    public static let tabTerminal = "ai.tab.terminal"
    public static let composer = "ai.composer"
    public static let send = "ai.send"
    public static let stop = "ai.stop"
    /// Clear chat (in the header, far from Send); value `Tap again to clear` after the first tap, while a second one would clear.
    public static let clear = "ai.clear"
    /// The gear that opens Settings (only where the host shows Settings); Clear chat is a row in that sheet then (#1575).
    public static let settings = "ai.settings"
    public static let settingsClear = "settings.clear"
    /// Hide chat (#1988): the header button (value `shown` or `hidden`; ⌘\ too), and the strip the folded chat leaves at the
    /// leading edge (value `<n> unread` while notes came in since it folded); a tap on either brings the chat back.
    public static let hideChat = "ai.hideChat"
    public static let chatStrip = "ai.chatStrip"
    public static let latest = "ai.latest"
    /// Above the log when older messages are not drawn (to-do #1321): draws the next page of them.
    public static let showEarlier = "ai.showEarlier"
    public static let deployBanner = "ai.deploy"
    public static let deployNotNow = "ai.deploy.notNow"
    public static let deployNow = "ai.deploy.now"
    public static let askCard = "ai.ask"
    public static let askBlurb = "ai.ask.blurb"
    public static let askAllow = "ai.ask.allow"
    public static let askDeny = "ai.ask.deny"
    /// To-do #3071: the line on a card this device cannot allow: where it can be answered.
    public static let askCannot = "ai.ask.cannot"
    public static let askResult = "ai.ask.result"
    /// A question card (work-ready plan A2): the card, option k of question q (value `selected` or empty), Other… and its
    /// field for question q, Send (a multi-part or multi-select card), the line when an answer did not go through.
    public static let questionCard = "ai.question"
    public static func questionOption(_ q: Int, _ k: Int) -> String { "ai.question.option.\(q).\(k)" }
    public static func questionOther(_ q: Int) -> String { "ai.question.other.\(q)" }
    public static func questionOtherField(_ q: Int) -> String { "ai.question.otherField.\(q)" }
    public static let questionSend = "ai.question.send"
    public static let questionError = "ai.question.error"
    public static let questionWait = "ai.question.wait"
    public static let offline = "ai.offline"
    public static let offlineSettings = "ai.offline.settings"
    public static let notice = "ai.notice"
    /// Dictation's Mac pass (#1869): the "refining…" mark, a sent message waiting for the Mac's words.
    public static let dictationRefining = "ai.dictation.refining"
    public static let dictationSending = "ai.dictation.sending"
    /// Settings › Dictation (to-do #836): the line above the choice, and each option by its DictationSetting key.
    public static let settingsDictationNote = "settings.dictationWhere"
    public static func settingsDictation(_ key: String) -> String { "settings." + key }
    public static let aiOffline = "ai.aiOffline"
    public static let localBlocked = "ai.localBlocked"
    public static let workerStatus = "ai.workerStatus"
    public static let advisors = "ai.prefs.advisors"
    public static let builders = "ai.prefs.builders"
    public static let more = "ai.more"
    public static let recent = "ai.more.recent"
    public static let transcript = "ai.transcript"
    /// The empty chat's greeting card (the `.web` style draws it as its own element).
    public static let greeting = "ai.greeting"
    /// The host's name and mascot in the header (BridgeChatTheme.brandTitle).
    public static let brand = "ai.brand"
    public static let speak = "ai.speak"
    public static let paste = "ai.paste"
    public static let settingsBridgeURL = "settings.bridgeURL"
    public static let settingsBridgeToken = "settings.bridgeToken"
    public static let settingsBridgeTest = "settings.bridgeTest"
    public static let settingsBridgeResult = "settings.bridgeResult"
    public static let settingsNotifications = "settings.notifications"
    public static let settingsTextSize = "settings.textSize"
    /// The Agents panel's own text size (#1773). Each choice in either row is `<row id>.<rawValue>` (Same as chat: `.same`).
    public static let settingsAgentsTextSize = "settings.agentsTextSize"
    public static let settingsNotificationsStatus = "settings.notificationsStatus"
    public static let settingsAgentNotices = "settings.agentNotices"
    public static let settingsAgentNoticesStatus = "settings.agentNoticesStatus"
    public static func message(_ n: Int) -> String { "ai.message.\(n)" }
    /// The speaker button beside Claude's message n (#2006): value "speaking" while it reads (", silent" on a test launch).
    public static func readAloud(_ n: Int) -> String { "ai.readaloud.\(n)" }
    /// Settings: "Read new notes aloud" (default off) and the usage line (hidden without the miner's numbers).
    public static let settingsReadAloud = "settings.readAloud"
    public static let settingsBoardWindow = "settings.boardWindow"
    public static let permissionCards = "ai.permissionCards"
    public static let permissionCardsEmpty = "ai.permissionCards.empty"
    public static let settingsUsage = "settings.usage"
    public static func tick(_ n: Int) -> String { "ai.tick.\(n)" }
    /// The \u{22EF} menu's way to who answers.
    public static let moreSettings = "ai.more.settings"
    /// The "Claude is typing" dots under his last message.
    public static let typing = "ai.typing"
    /// A Worker message waiting for its song's chat (#1189), by the bridge note's id, and its two buttons.
    public static func forward(_ n: Int) -> String { "ai.forward.\(n)" }
    public static func forwardSend(_ n: Int) -> String { "ai.forward.\(n).send" }
    public static func forwardDismiss(_ n: Int) -> String { "ai.forward.\(n).dismiss" }
    /// A picture on a note (#1442), by the bridge's image id, and the full-screen view a tap opens.
    public static func noteImage(_ id: String) -> String { "ai.noteImage.\(id)" }
    public static let noteImageFull = "ai.noteImage.full"
    public static let noteImageDone = "ai.noteImage.done"
    /// Several pictures on one message (#1652): the full-screen view pages between them. The full picture's value is
    /// its image id; the counter reads "2 of 3" (absent for a single picture).
    public static let noteImageCount = "ai.noteImage.count"
    public static let noteImageZoomOut = "ai.noteImage.zoom.out"
    public static let noteImageZoomIn = "ai.noteImage.zoom.in"
    public static let noteImageWhole = "ai.noteImage.zoom.whole"
    /// A picture the user sent (#1542): message `n`'s picture `k`, and the attach menu with its screenshot item.
    public static func sentShot(_ n: Int, _ k: Int) -> String { "ai.sentShot.\(n).\(k)" }
    public static let attach = "ai.attach"
    /// The camera button and its sheet (story #512 AC6, CaptureToChat).
    public static let capture = "capture"
    public static let captureSheet = "capture.sheet"
    public static let capturePicture = "capture.picture"
    public static let captureFullDone = "capture.full.done"
    public static let captureFrom = "capture.from"
    public static let captureCovered = "capture.covered"
    public static let captureNote = "capture.note"
    public static let captureStatus = "capture.status"
    /// What is missing when no Mac is connected, and the button to the AI settings.
    public static let captureNoMac = "capture.noMac"
    public static let captureConnect = "capture.connect"
    public static let captureCancel = "capture.cancel"
    public static let captureSend = "capture.send"
    /// Speak for the note, its line, and the question before words go (to-do #3292).
    public static let captureSpeak = "capture.speak"
    public static let captureSpeakNote = "capture.speak.note"
    public static let captureLeaving = "capture.leaving"
    public static let captureKeep = "capture.keep"
    public static let captureThrow = "capture.throw"
    public static let captureOpenChat = "capture.openChat"
    public static let captureDone = "capture.done"
    /// The line about a screenshot that joined the message (to-do #3266), its Undo, Try again, Discard and Open chat.
    public static let captureJoined = "capture.joined"
    public static let captureUndo = "capture.joined.undo"
    public static let captureJoinAgain = "capture.joined.again"
    public static let captureJoinDrop = "capture.joined.drop"
    public static let captureJoinChat = "capture.joined.chat"
    public static let attachScreenshot = "ai.attach.screenshot"
    /// Take Photo (#1671): only where the host declares NSCameraUsageDescription and the device has a camera.
    public static let attachCamera = "ai.attach.camera"
    /// Reply (#1448): the bar above the box, its ✕, and the quoted strip on a message (by the message's index).
    public static let replyBar = "ai.reply"
    public static let replyCancel = "ai.reply.cancel"
    public static func quote(_ n: Int) -> String { "ai.quote.\(n)" }
    /// Reactions (#1814): the badge on a message (by the message's index); its value is the emoji.
    public static func reaction(_ n: Int) -> String { "ai.reaction.\(n)" }
}
