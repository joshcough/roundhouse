import Accounts
import SwiftUI

/// The settings page "Who should answer you?", the same in every app of the team. Connected: one calm line that says who
/// answers and what it is used for. Not connected: the question and a few big choices, one line each. Everything technical
/// is folded under the choice it belongs to. The app's own technical rows for a choice come in with `extras`.
public struct AccountsView: View {
    @State private var model: AccountsModel
    let extras: (Answerer) -> AnyView?
    @State private var details = false
    @State private var others = false
    @State private var sharing = false
    @State private var address = ""
    @State private var password = ""
    @State private var asksPassword = false
    @State private var typing = false       // the Mac by its address instead of its code
    @State private var adding = false
    @State private var question: Question?
    @State private var renaming = false
    @State private var newName = ""
    @State private var keySheet = false
    @State private var scanning = false

    enum Question: Equatable { case mac(UUID), server, key, everything }

    public init(_ model: AccountsModel, extras: @escaping (Answerer) -> AnyView? = { _ in nil }) { _model = State(initialValue: model); self.extras = extras }

    public var body: some View {
        _ = AIConnectStamp.shared.n
        return VStack(alignment: .leading, spacing: 16) {
            if let who = model.who { answering(who) } else { asking }
            if let g = model.host.gitHub?() { gitHub(g) }
            sharingFold
        }
        .fixedSize(horizontal: false, vertical: true)   // every row at its full height: a frame's minimum would let it be squeezed to that
        .frame(maxWidth: 680, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Night.text)
        .tint(Night.accentText)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccountsID.page)
        .task { model.check() }
        .onChange(of: model.who) { _, _ in others = false; details = false; adding = false; question = nil }
        .connectAISheet(isPresented: $keySheet, onDismiss: { model.keySheetClosed() }) { ConnectAIView() }
        #if canImport(UIKit)
        .sheet(isPresented: $scanning, onDismiss: { model.scanEnded() }) {
            if let link = model.host.link {
                NavigationStack {
                    PhoneApprovalsView(link: link)
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { scanning = false }.accessibilityIdentifier(BridgeChatID.relayPairDone) } }
                }
            }
        }
        #endif
    }

    // MARK: connected

    private func answering(_ who: Answerer) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            card {
                let silent: String? = { if case .silent(let w) = model.health { return w }; return nil }()
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Image(systemName: silent == nil ? "checkmark.circle.fill" : "exclamationmark.triangle.fill")
                        .foregroundStyle(silent == nil ? Night.ok : Night.warn).accessibilityHidden(true)
                    Text(model.title).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AccountsID.title).accessibilityAddTraits(.isHeader)
                }
                words(silent ?? model.host.serves(who)).accessibilityIdentifier(AccountsID.serves)
                if model.answers.accounts.answersDifferently { words("Only in this app. Your other \(model.suite) apps may use another.") }
                else if silent == nil, who != .device { words("Nothing else to set up.") }
                flow {
                    if silent != nil {
                        Button("Try again") { model.check() }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.again)
                    } else if let open = model.host.openChat {
                        Button("Ask it something") { open() }.buttonStyle(NightButton(kind: model.fresh ? .primary : .secondary)).accessibilityIdentifier(AccountsID.openChat)
                    }
                }
            }
            fold("Choose someone else", $others, id: AccountsID.others) { choices }
            fold("Details", $details, id: AccountsID.details) { detail(who) }
        }
    }

    // MARK: the question

    private var asking: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.title).font(.title2.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(AccountsID.title).accessibilityAddTraits(.isHeader)
            words("Pick one. You can change it at any time.")
            choices
        }
    }

    @ViewBuilder private var choices: some View {
        let o = model.order
        VStack(alignment: .leading, spacing: 10) {
            ForEach(o.main, id: \.self) { choice($0) }
            if !o.other.isEmpty {
                Text("Other ways").font(.headline).padding(.top, 8).accessibilityAddTraits(.isHeader)
                ForEach(o.other, id: \.self) { choice($0) }
            }
            if let hint = model.deviceHint { words(hint) }
            if model.who != nil && model.hasOtherApps || model.answers.accounts.answersDifferently { different }
            troubleLine
        }
    }

    private func choice(_ w: Answerer) -> some View {
        let on = model.who == w || (w == .server && model.host.simple && model.who == .mac), open = model.settingUp == w
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                if w == .key, !model.answers.can(.key) { keySheet = true } else { address = ""; password = ""; asksPassword = false; typing = false; model.tap(w) }
            } label: {
                HStack(spacing: 12) {
                    Image(systemName: symbol(w)).font(.title3).foregroundStyle(Night.accentText).frame(minWidth: 30).accessibilityHidden(true)
                    VStack(alignment: .leading, spacing: 4) {
                        Text(model.name(w)).font(.headline).fixedSize(horizontal: false, vertical: true)
                        words(model.line(w))
                        if on { Label("Answers now", systemImage: "checkmark.circle.fill").font(.footnote.weight(.semibold)).foregroundStyle(Night.ok) }
                    }
                    Spacer(minLength: 0)
                    if !on { Image(systemName: open ? "chevron.down" : "chevron.right").foregroundStyle(Night.dim).accessibilityHidden(true) }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(14).frame(minHeight: 64)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .allowsHitTesting(!on)
            .accessibilityIdentifier(AccountsID.choice(w))
            .accessibilityValue(on ? "answers now" : "")
            if open {
                VStack(alignment: .leading, spacing: 12) { setUp(w) }.fixedSize(horizontal: false, vertical: true).padding(.horizontal, 14).padding(.bottom, 14)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Night.panel2, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(on || open ? Night.accent : Night.grid, lineWidth: on || open ? 2 : 1))
    }
    private func symbol(_ w: Answerer) -> String {
        switch w {
        case .mac: return "laptopcomputer"
        case .server: return "desktopcomputer"
        case .device: return AccountsModel.device == "iPhone" ? "iphone" : "ipad"
        case .key: return "key"
        }
    }

    // MARK: setting one up

    @ViewBuilder private func setUp(_ w: Answerer) -> some View {
        switch w {
        case .mac: macSetUp
        case .server: serverSetUp
        case .device, .key: EmptyView()
        }
    }

    @ViewBuilder private var macSetUp: some View {
        #if canImport(UIKit)
        if model.host.link != nil {
            words("1. On your Mac, open Roundhouse and press \u{201C}Pair a device\u{201D}. It shows a code.\n2. Scan that code here. It then works at home and away.")
            Button("Scan the code") { model.scanStarts(); scanning = true }.buttonStyle(NightButton(kind: typing ? .secondary : .primary)).accessibilityIdentifier(AccountsID.scan)
        }
        #endif
        fold("Type its address instead", $typing, id: AccountsID.typeAddress) {
            addressBox("Your Mac's address", example: "http://192.168.1.20:8788")
            secret("Its token, if it has one")
            connectButton
        }
        if !model.host.simple { troubleLine }
    }

    @ViewBuilder private var serverSetUp: some View {
        words("1. On your computer, open LM Studio, choose a model, and open its Developer page.\n2. Switch the server on, and turn on \u{201C}Serve on Local Network\u{201D}.\n3. It shows an address. Type it here.")
        addressBox("The address it shows", example: "http://192.168.1.20:1234")
        fold("It asks for a password", $asksPassword, id: AccountsID.asksPassword) { secret("Password") }
        connectButton
        troubleLine
    }

    private var connectButton: some View {
        Button { Task { await model.connect(address: address, password: password) } } label: { Text(model.working ? "Looking\u{2026}" : "Connect") }
            .buttonStyle(NightButton(kind: .primary))
            .disabled(model.working || address.trimmingCharacters(in: .whitespaces).isEmpty)
            .accessibilityIdentifier(AccountsID.connect)
    }
    private func addressBox(_ label: String, example: String) -> some View {
        labelled(label) {
            TextField("", text: $address, prompt: Text(example).foregroundStyle(Night.dim))
                #if os(iOS)
                .keyboardType(.URL).textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled()
                .onSubmit { Task { await model.connect(address: address, password: password) } }
                .modifier(NightField())
                .accessibilityIdentifier(AccountsID.address)
        }
    }
    private func secret(_ label: String) -> some View {
        labelled(label) {
            SecureField("", text: $password)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled().modifier(NightField()).accessibilityIdentifier(AccountsID.password)
        }
    }
    @ViewBuilder private var troubleLine: some View {
        if let t = model.trouble {
            Label { Text(t).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                .font(.body).accessibilityElement(children: .combine).accessibilityIdentifier(AccountsID.trouble)
        }
    }

    private var different: some View {
        Toggle(isOn: Binding(get: { model.answers.accounts.answersDifferently }, set: { model.setDifferent($0) })) {
            VStack(alignment: .leading, spacing: 2) {
                Text("Different in this app").font(.body)
                words(model.answers.accounts.answersDifferently ? "What you choose here counts in this app only." : "Off: what you choose here counts in all your \(model.suite) apps.")
            }
        }
        .tint(Night.accent).frame(minHeight: 44)
        .accessibilityIdentifier(AccountsID.different)
    }

    // MARK: details

    @ViewBuilder private func detail(_ w: Answerer) -> some View {
        switch w {
        case .mac: macDetail
        case .server: serverDetail
        case .key: keyDetail
        case .device: words("Nothing to set. It works without the internet, and nothing you ask leaves this \(AccountsModel.device).")
        }
        if w != .mac, let x = extras(w) { x }
    }

    @ViewBuilder private var macDetail: some View {
        let macs = model.macs
        if macs.count > 1 { Text("This app talks to").font(.headline) }
        ForEach(macs) { p in
            let live = p.id == model.liveMac?.id
            if macs.count > 1 {
                Button { model.talk(to: p) } label: { radio(p.name, live) }.buttonStyle(.plain).accessibilityIdentifier(BridgeChatID.profileRow(p.name)).accessibilityValue(live ? "live" : "")
            } else { row("Name", p.name) }
        }
        if let p = model.liveMac {
            row("How it connects", model.road(p))
            if let l = model.host.profiles, p.pairing != nil, !model.host.simple { RoadRow(profiles: l) }
            if renaming {
                labelled("New name") { TextField("", text: $newName).modifier(NightField()).accessibilityIdentifier(BridgeChatID.profileRename) }
                flow {
                    Button("Cancel") { renaming = false }.buttonStyle(NightButton())
                    Button("Save the name") { model.rename(p, newName); renaming = false }.buttonStyle(NightButton())
                }
            } else if question == .mac(p.id) {
                ask("Forget \(p.name)? It leaves all your \(model.suite) apps on this \(AccountsModel.device). Your Mac still lists this \(AccountsModel.device) until you remove it there.", "Forget \(p.name)") { model.forget(p) }
            } else {
                flow {
                    #if canImport(UIKit)
                    if p.pairing != nil, model.host.link != nil { Button("Pairing and approvals") { scanning = true }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.relayPairOpen) }
                    #endif
                    Button("Rename\u{2026}") { newName = p.name; renaming = true }.buttonStyle(NightButton())
                    if !model.isBuiltIn(p) { Button("Forget\u{2026}") { question = .mac(p.id) }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.forget) }
                }
            }
        }
        if let x = extras(.mac) { x }   // the app's own rows are about the Mac in use, so before another one
        if !model.host.simple { fold("Add another Mac", $adding, id: BridgeChatID.profileAdd) { macSetUp } }
    }

    @ViewBuilder private var serverDetail: some View {
        if let s = model.answers.accounts.server {
            row("Address", s.address)
            if model.models.count > 1 {
                Text("The model that answers").font(.headline)
                ForEach(model.models, id: \.self) { m in
                    Button { model.pickModel(m) } label: { radio(m, m == s.model) }.buttonStyle(.plain).accessibilityIdentifier(AccountsID.model(m)).accessibilityValue(m == s.model ? "in use" : "")
                }
            } else { row("Model", s.model) }
            if question == .server { ask("Forget \(s.name)? It leaves all your \(model.suite) apps on this \(AccountsModel.device).", "Forget \(s.name)") { model.forgetServer() } }
            else { flow { Button("Forget\u{2026}") { question = .server }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.forget) } }
        }
    }

    @ViewBuilder private var keyDetail: some View {
        if let p = AIConnect.saved {
            row("Company", p.name)
            if let a = model.answers.accounts.ai { row("Added", "in \(a.addedIn), \(a.added.formatted(date: .abbreviated, time: .omitted)). The key itself is never shown.") }
            if question == .key { ask("Remove the \(p.name) key? It leaves all your \(model.suite) apps on this \(AccountsModel.device).", "Remove the key from all apps") { model.removeKey() } }
            else {
                flow {
                    Button("Change the key\u{2026}") { keySheet = true }.buttonStyle(NightButton())
                    Button("Remove\u{2026}") { question = .key }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.forget)
                }
            }
        }
    }

    // MARK: GitHub and what is shared

    private func gitHub(_ g: AccountsHost.GitHub) -> some View {
        Button(action: g.open) {
            HStack(spacing: 12) {
                Image(systemName: g.signedIn ? "checkmark.circle.fill" : "tray.and.arrow.up").foregroundStyle(g.signedIn ? Night.ok : Night.dim).frame(minWidth: 30).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) { Text("GitHub").font(.headline); words(g.words) }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").foregroundStyle(Night.dim).accessibilityHidden(true)
            }
            .multilineTextAlignment(.leading).padding(14).frame(minHeight: 44)
            .background(Night.bg, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).accessibilityIdentifier(AccountsID.gitHub)
    }

    private var sharingFold: some View {
        let a = model.answers.accounts
        return fold(a.different.isEmpty ? "What your apps share" : "What your apps share: one thing to choose", $sharing, id: AccountsID.sharing) {
            if case .privateOnly(let why) = a.state { words("What you set up here is for this app alone. " + why) }
            else { words("Set up once, in any \(model.suite) app on this \(AccountsModel.device). The others have it at once.") }
            let l = model.contents
            if l.isEmpty { words("Nothing yet.") } else { ForEach(l, id: \.self) { Text($0).font(.body).fixedSize(horizontal: false, vertical: true) } }
            if !model.isPrivate { words("Used by \(model.apps.formatted(.list(type: .and))).") }
            ForEach(a.different) { d in
                Text(d.slot == .ai ? "This app had its own key\(AIProvider.byId(d.company).map { " (\($0.name))" } ?? "")." : "This app had its own GitHub token.").font(.body)
                flow {
                    Button("Use that one everywhere") { try? a.settle(d, useOld: true); model.answers.heard() }.buttonStyle(NightButton())
                    Button("Keep the shared one") { try? a.settle(d, useOld: false) }.buttonStyle(NightButton())
                }
            }
            words("Kept in this \(AccountsModel.device)'s keychain, for our apps only. Never in iCloud, never sent to us. Deleting an app does not sign you out: use the button.")
            if question == .everything {
                ask("Sign out of everything? The AI, your Mac and GitHub leave \(model.apps.formatted(.list(type: .and))) on this \(AccountsModel.device). Your work stays.", "Sign out of all apps") { model.signOutEverything() }
            } else if !l.isEmpty {
                flow { Button("Sign out of everything\u{2026}") { question = .everything }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.signOut) }
            }
        }
    }

    // MARK: pieces

    private func words(_ s: String) -> some View { Text(s).font(.body).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true) }

    private func ask(_ q: String, _ yes: String, _ act: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(q).font(.body).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(AccountsID.question)
            flow {
                Button("Cancel") { question = nil }.buttonStyle(NightButton())
                Button(yes) { question = nil; act() }.buttonStyle(NightButton(kind: .destructive)).accessibilityIdentifier(AccountsID.yes)
            }
        }
    }
    private func flow<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        ViewThatFits(in: .horizontal) { HStack(spacing: 10) { c() }; VStack(alignment: .leading, spacing: 10) { c() } }
            .fixedSize(horizontal: false, vertical: true)
    }
    private func card<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10) { c() }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Night.bg, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
    }
    private func fold<C: View>(_ title: String, _ open: Binding<Bool>, id: String, @ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Button { open.wrappedValue.toggle(); question = nil } label: {
                HStack(spacing: 8) {
                    Image(systemName: open.wrappedValue ? "chevron.down" : "chevron.right").font(.footnote.weight(.semibold)).frame(minWidth: 16).accessibilityHidden(true)
                    Text(title).font(.body).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                }
                .foregroundStyle(Night.accentText).frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).accessibilityIdentifier(id).accessibilityValue(open.wrappedValue ? "open" : "closed")
            if open.wrappedValue { c() }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
    private func labelled<C: View>(_ label: String, @ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 4) { Text(label).font(.body).fixedSize(horizontal: false, vertical: true); c() }
    }
    private func row(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) { Text(label).font(.footnote).foregroundStyle(Night.dim); Text(value).font(.body).fixedSize(horizontal: false, vertical: true) }
            .accessibilityElement(children: .combine)
    }
    private func radio(_ name: String, _ on: Bool) -> some View {
        HStack(spacing: 10) {
            Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Night.accentText : Night.dim)
            Text(name).font(.body).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44).contentShape(Rectangle())
    }
}

/// The road to the live Mac: by itself, its address only, or the relay only.
private struct RoadRow: View {
    @ObservedObject var profiles: BridgeProfiles
    @ObservedObject var roads = RoadWatch.shared
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Picker("Road", selection: Binding(get: { profiles.liveMode }, set: { profiles.setRoad($0); NativeRelay.shared.road.reset() })) {
                ForEach(RoadMode.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented).accessibilityIdentifier(BridgeChatID.roadPicker)
            Text(RoadWatch.words(roads.road, mode: profiles.liveMode)).font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.roadInUse)
        }
    }
}

private struct NightField: ViewModifier {
    func body(content: Content) -> some View {
        content.textFieldStyle(.plain).font(.body).foregroundStyle(Night.text).padding(.horizontal, 12).frame(minHeight: 44)
            .background(Night.bg, in: RoundedRectangle(cornerRadius: Night.radius))
            .overlay(RoundedRectangle(cornerRadius: Night.radius).stroke(Night.grid, lineWidth: 1))
    }
}

extension View {
    /// The page's box to type in and its button, for an app's own rows on it (`extras`).
    public func accountsField() -> some View { modifier(NightField()) }
    public func accountsButton() -> some View { buttonStyle(NightButton()) }
}

/// The page's names for tests.
public enum AccountsID {
    public static let page = "accounts.page", title = "accounts.title", serves = "accounts.serves", again = "accounts.again", openChat = "accounts.openChat"
    public static let others = "accounts.others", details = "accounts.details", sharing = "accounts.sharing", different = "accounts.different"
    public static let scan = "accounts.scan", typeAddress = "accounts.typeAddress", asksPassword = "accounts.asksPassword", address = "accounts.address", password = "accounts.password"
    public static let connect = "accounts.connect", trouble = "accounts.trouble", forget = "accounts.forget", question = "accounts.question", yes = "accounts.yes"
    public static let gitHub = "accounts.gitHub", signOut = "accounts.signOut"
    public static func choice(_ w: Answerer) -> String { "accounts.choice." + w.rawValue }
    public static func model(_ m: String) -> String { "accounts.model." + m }
}
