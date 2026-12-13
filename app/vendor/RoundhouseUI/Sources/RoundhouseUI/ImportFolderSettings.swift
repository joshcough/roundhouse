import FolderImport
import SwiftUI

/// Settings › Import folder (v1 3.3, Q3): what Import › Imported holds, Show in Files, and Empty Imported… with its own
/// in-place confirm (no native dialog). Every button is borderless: in a Form row several default-style buttons all fire
/// on one tap, so Cancel would delete too (code review). Emptying removes only the moved originals; their songs stay in the library.
public struct ImportFolderSettings: View {
    let inbox: ImportInbox
    @State private var bytes: Int64 = 0
    @State private var asking = false
    @Environment(\.openURL) private var openURL

    public init(inbox: ImportInbox) { self.inbox = inbox }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Import folder").font(.headline)
            Text("Files put in \(InboxLayout.folderName) (Files › On My iPad › \(inbox.layout.appName)) are imported, then moved to Imported. "
                 + "Imported holds \(bytes == 0 ? "nothing" : InboxWords.sizeText(bytes)).")
                .font(.footnote).foregroundStyle(RoundhouseTheme.dim)
                .accessibilityIdentifier(RoundhouseUIID.inboxSize)
            HStack(spacing: 16) {
                if let u = inbox.layout.filesAppURL {
                    Button(InboxWords.showInFiles) { openURL(u) }.buttonStyle(.borderless).accessibilityIdentifier(RoundhouseUIID.inboxShow)
                }
                Button(InboxWords.emptyImported) { asking = true }
                    .buttonStyle(.borderless)
                    .disabled(bytes == 0)
                    .accessibilityIdentifier(RoundhouseUIID.inboxEmpty)
            }
            if asking {
                Text(InboxWords.emptyAsk(bytes)).font(.footnote)
                HStack(spacing: 16) {
                    Button("Delete", role: .destructive) {
                        try? inbox.emptyImported()
                        asking = false
                        bytes = inbox.importedBytes()
                    }
                    .buttonStyle(.borderless)
                    .accessibilityIdentifier(RoundhouseUIID.inboxEmptyConfirm)
                    Button("Cancel") { asking = false }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier(RoundhouseUIID.inboxEmptyCancel)
                }
            }
        }
        .onAppear { bytes = inbox.importedBytes() }
    }
}
