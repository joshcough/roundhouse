import Accounts
import SwiftUI

#if canImport(UIKit)
/// The settings page "Who should answer you?" as a page that scrolls (`AccountsView`), with the two rows every app needs for
/// the Mac in use under its Details, Advanced. An app with rows of its own puts the view in its own settings instead.
public struct AccountsPage: View {
    @State private var page: AccountsModel
    @State private var password = ""
    @State private var rings = true
    /// Another app gave the live Mac a new address or password.
    public static let liveMacChanged = Notification.Name("AccountsPage.liveMacChanged")

    public init(_ host: AccountsHost) {
        var asks: ChatTransport?
        #if DEBUG   // a walk with a made-up Mac asks it; no other test launch asks anybody's
        if AccountsDemo.on { asks = URLSessionTransport() }
        #endif
        _page = State(initialValue: AccountsModel(host, transport: asks))
    }

    public var body: some View {
        ScrollViewReader { reader in
            ScrollView {
                AccountsView(page) { $0 == .mac ? AnyView(mac) : nil }
                    .padding(.horizontal, 20).padding(.vertical, 16)
            }
            .scrollDismissesKeyboard(.interactively)
            .accountsScrolls(reader)
        }
        .background(Night.bg)
        .onReceive(NotificationCenter.default.publisher(for: Self.liveMacChanged)) { _ in page.macMovedElsewhere() }
    }

    @ViewBuilder private var mac: some View {
        if let p = page.liveMac, let list = page.host.profiles {
            VStack(alignment: .leading, spacing: 6) {
                Text("Password").font(.body)
                HStack(spacing: 10) {
                    SecureField("", text: $password, prompt: Text(p.token.isEmpty ? "None" : "Set. Type a new one to replace it").foregroundStyle(Night.dim))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().accountsField().accessibilityIdentifier("ai.macPassword")
                    Button("Save") { list.update(p.id, name: nil, url: nil, token: password); password = ""; page.check() }
                        .accountsButton().disabled(password.isEmpty).accessibilityIdentifier("ai.macPassword.save")
                }
            }
            if BridgePush.shared.enabled {
                Toggle(isOn: Binding(get: { rings }, set: { on in rings = on; if list.setPush(p.id, on: on) { Task { await BridgePush.shared.profileChanged(now: true) } } })) {
                    Text("Notifications from it on this \(AccountsModel.device)").font(.body)
                }
                .tint(Night.accent).frame(minHeight: 44).accessibilityIdentifier("ai.macNotifications")
                .onAppear { rings = p.push }
                .onChange(of: p.id) { rings = p.push }
            }
        }
    }
}
#endif
