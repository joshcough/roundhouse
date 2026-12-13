// Fixture for tests/check-release-intents.test.mjs: every App Intent text below holds "mac" and must be caught.
import AppIntents

struct SendIntent: AppIntent {
    static let title: LocalizedStringResource = "Send to the MAC"
    static let description = IntentDescription("Sends a message to Claude on your Mac.")
    @Parameter(title: "Machine name", requestValueDialog: "Which macro?")
    var text: String
}

enum Lane: String, AppEnum {
    case chat
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Lane"
    static let caseDisplayRepresentations: [Lane: DisplayRepresentation] = [
        .chat: "iMac chat",
    ]
}

struct Shortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SendIntent(),
                    phrases: ["Send in \(.applicationName)",
                              "Tell my Mac in \(.applicationName)"],
                    shortTitle: "Mac send", systemImageName: "paperplane")
    }
}
