import SwiftUI

#if canImport(UIKit)
/// The one note at an app's first start when another app of the team has set something up already: a line, a way to the page and
/// Close. It goes by itself after 8 seconds and never comes back.
public struct AccountsNote: View {
    let text: String
    let open: () -> Void, close: () -> Void
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    public var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { words.fixedSize(); Spacer(minLength: 12); buttons }
            VStack(alignment: .leading, spacing: 8) { words.fixedSize(horizontal: false, vertical: true); HStack(spacing: 10) { buttons } }
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, 16).padding(.vertical, 8)
        .background(Night.panel)
        .overlay(alignment: .bottom) { Rectangle().fill(Night.grid).frame(height: 1) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccountsID.note)
        .task {
            guard !voiceOver else { return }   // it takes longer to hear than to read
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled { close() }
        }
    }

    private var words: some View {
        Label { Text(text).foregroundStyle(Night.text) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(Night.ok).accessibilityHidden(true) }
            .font(.body)
    }
    @ViewBuilder private var buttons: some View {
        Button("AI settings", action: open).buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.noteOpen)
        Button("Close", action: close).buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.noteClose)
    }
}

extension View {
    /// On the app's main view. `ready`: nothing else is being asked right now (a first run, a sheet).
    public func accountsNote(_ accounts: AppAccounts?, ready: Bool, open: @escaping () -> Void) -> some View {
        safeAreaInset(edge: .top, spacing: 0) {
            if ready, let a = accounts, let n = a.note {
                AccountsNote(text: n, open: { a.closeNote(); open() }, close: { a.closeNote() }).onAppear { a.noteSeen() }.onDisappear { a.closeNote() }   // Settings or the chat came over it: it does not come back
            }
        }
    }
}
#endif
