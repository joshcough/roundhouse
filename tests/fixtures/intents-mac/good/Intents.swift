// Fixture for tests/check-release-intents.test.mjs: clean App Intent text. Words said at run time (a dialog built in
// perform()) are not intent metadata, so "The Mac isn't reachable." below is allowed.
import AppIntents

struct SendIntent: AppIntent {
    static let title: LocalizedStringResource = "Tell Claude"
    static let description = IntentDescription("Sends a message to Claude, like Send in the chat.")
    @Parameter(title: "Message", requestValueDialog: "What should I tell Claude?")
    var text: String
    func perform() async throws -> some IntentResult & ProvidesDialog {
        .result(dialog: IntentDialog(stringLiteral: "The Mac isn't reachable."))
    }
}

struct Shortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: SendIntent(), phrases: ["Tell Claude in \(.applicationName)"],
                    shortTitle: "Tell Claude", systemImageName: "paperplane")
    }
}
