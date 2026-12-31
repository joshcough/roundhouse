import Accounts
import SwiftUI
#if canImport(UIKit)
import AVFoundation
#endif

/// The settings page "Who should answer you?", the same in every app of the team. Connected: one calm line that says who
/// answers and what it is used for. Not connected: the question and a few big choices, one line each. Everything technical
/// is folded under the choice it belongs to. The app's own technical rows for a choice come in with `extras`.
public struct AccountsView: View, NightPage {
    @State private var model: AccountsModel
    let extras: (Answerer) -> AnyView?
    @State private var details = false
    @State private var others = false
    @State private var sharing = false
    @State private var address = ""
    @State private var password = ""
    @State private var macPassword = ""     // what the Mac in use asked for
    @State private var typing = false       // the Mac by its address instead of its code
    @State private var copied = false
    @State private var tells = false        // what Roundhouse is
    @State private var question: Question?
    @State private var renaming = false
    @State private var newName = ""
    @State private var keySheet = false
    @State private var scanning = false
    @State private var scanningAgain = false
    @State private var approving = false
    @State private var advanced = false
    @FocusState private var inBox: Bool     // an address is typed
    @ScaledMetric(relativeTo: .title3) private var iconWidth: CGFloat = 32
    @Environment(\.dynamicTypeSize) private var typeSize

    enum Question: Equatable { case mac(UUID), server, key, everything }

    public init(_ model: AccountsModel, extras: @escaping (Answerer) -> AnyView? = { _ in nil }) { _model = State(initialValue: model); self.extras = extras }
    /// The page as it is after somebody opened a fold and typed: a test draws it so.
    init(_ model: AccountsModel, typed address: String, password: String = "", byAddress: Bool, details: Bool = false) {
        self.init(model); _address = State(initialValue: address); _password = State(initialValue: password); _typing = State(initialValue: byAddress); _details = State(initialValue: details)
    }

    public var body: some View {
        _ = AIConnectStamp.shared.n
        return VStack(alignment: .leading, spacing: 16) {
            if let who = model.who { answering(who) } else { asking }
            sharingFold.id(AccountsID.sharing + ".all")
        }
        .preference(key: AccountsOpenKey.self, value: openNow)
        .preference(key: AccountsTypingKey.self, value: inBox ? AccountsID.address : nil)
        .fixedSize(horizontal: false, vertical: true)   // every row at its full height: a frame's minimum would let it be squeezed to that
        .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : 680, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Night.text)
        .tint(Night.accentText)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AccountsID.page)
        .onDisappear { model.pageClosed() }
        .task {
            model.pageOpened()
            model.check()
            while !Task.isCancelled { try? await Task.sleep(nanoseconds: 8_000_000_000); if !Task.isCancelled { model.check(quiet: true) } }
        }
        .task {   // Roundhouse on this Mac: seen by itself when it starts
            while !Task.isCancelled { await model.lookHere(); try? await Task.sleep(nanoseconds: 3_000_000_000) }
        }
        .onChange(of: model.isSilent) { _, _ in copied = false }   // the button is on another card now
        .onChange(of: model.who) { _, _ in copied = false; others = false; details = false; advanced = false; model.adding = false; question = nil }
        .connectAISheet(isPresented: $keySheet, onDismiss: { model.keySheetClosed() }) { ConnectAIView() }
        #if canImport(UIKit)
        .sheet(isPresented: $scanning, onDismiss: { model.scanEnded() }) { if let link = model.host.link { ScanSheet(link: link) } }
        .sheet(isPresented: $scanningAgain, onDismiss: { model.roadScanEnded() }) { if let link = model.host.link { ScanSheet(link: link) } }
        .sheet(isPresented: $approving) {
            if let link = model.host.link {
                NavigationStack {
                    PhoneApprovalsView(link: link)
                        .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { approving = false }.accessibilityIdentifier(BridgeChatID.relayPairDone) } }
                }
            }
        }
        #endif
    }

    /// What was opened last and has to come into sight.
    private var openNow: String? {
        if model.sameName != nil { return AccountsID.trouble }
        if typing, model.settingUp == .mac || model.adding { return AccountsID.typeAddress }
        if sharing, model.host.onMac { return AccountsID.sharing + ".all" }
        return model.settingUp.map(AccountsID.choice)
    }

    // MARK: connected

    private func answering(_ who: Answerer) -> some View {
        VStack(alignment: .leading, spacing: 16) {
            card {
                let silent: String? = { if case .silent(let w) = model.health { return w }; return nil }()
                let road = model.roadSays, away = model.roadIsWhy
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    // the device's own AI knows the app and nothing of the work in it: that is no tick
                    Image(systemName: who == .device ? symbol(.device) : silent != nil ? "exclamationmark.triangle.fill" : model.notYetKnown ? "hourglass" : "checkmark.circle.fill")
                        .foregroundStyle(who == .device ? Night.accentText : silent != nil ? Night.warn : model.notYetKnown ? Night.dim : Night.ok).accessibilityHidden(true)
                    Text(model.title).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(AccountsID.title).accessibilityAddTraits(.isHeader)
                }
                if !away { Group { if let silent, model.refusedPassword { warning(silent) } else { words(silent ?? model.host.serves(who)) } }.accessibilityIdentifier(AccountsID.serves) }
                if away { words(model.roadSays == .locked ? "At home? Check that your Mac is on and awake." : "At home? Check that your Mac is on and awake, then press \u{201C}Try again\u{201D}.") }
                if let road { Group { if away { words(road.words) } else { warning(road.words) } }.accessibilityIdentifier(AccountsID.road) }
                if who == .key { words("You pay the company for what you use.") }
                if who == .mac, model.fresh, model.liveIsThisMac, silent == nil { words("Roundhouse may ask whether this app may act for you. Allow lets you answer Claude's questions from this app. The chat works either way.") }
                if who == .mac, model.fresh, silent == nil, model.couldPair { words(AccountsModel.pairingGives) }
                if who == .mac, silent != nil, model.offersThisMac { words("Claude can also answer from this Mac.") }
                if model.host.usesAI, model.answers.accounts.answersDifferently { words("Only in this app. Your other \(model.suite) apps may use another.") }
                if model.settingUp == nil, !model.adding, !others { troubleLine }   // something in Details could not be saved or removed
                if who == .mac, silent != nil, model.wantsPassword { passwordBox }
                flow {
                    if let road { Button(road.button) { if model.mendRoad() { scanningAgain = true } }.buttonStyle(NightButton(kind: away ? .primary : .secondary)).accessibilityIdentifier(AccountsID.road + ".mend") }
                    if away {
                        if model.roadSays != .locked { Button("Try again") { model.check() }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.again) }   // that one's own button says it
                    } else if silent != nil {
                        if who == .mac, model.offersThisMac { useThisMacButton }
                        if model.silence?.step == .typePassword { Button(SetUpError.Step.typePassword.rawValue) { serverAgain(password: true) }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(AccountsID.typePassword) }
                        else if !model.wantsPassword { Button("Try again") { model.check() }.buttonStyle(NightButton(kind: model.silence?.kind == .macBroken ? .primary : .secondary)).accessibilityIdentifier(AccountsID.again) }
                        if who == .mac, model.liveIsThisMac, model.silence?.step == .copyWords { copyButton(.primary) }
                    } else if let open = model.host.openChat {
                        Button(who == .device ? "Ask about the app" : "Ask it something") { open() }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(AccountsID.openChat)
                        if who == .mac, model.fresh, model.couldPair { pairButton }
                    }
                }
            }
            if who == .device { counts; choices }   // it answers only part of what a person asks: the others are in sight
            else {
                fold("Choose someone else", $others, id: AccountsID.others) { counts; choices }
                fold("Details", $details, id: AccountsID.details) { detail(who) }
            }
        }
    }

    /// The Mac in use is known by its address alone: the code adds the way from everywhere else.
    private var pairButton: some View {
        Button(SetUpError.Step.scanAgain.rawValue) { scanningAgain = true }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.pairToo)
    }

    /// The AI server's address and password again, under Details.
    private func serverAgain(password asks: Bool) {
        details = true; others = false; address = model.answers.accounts.server?.address ?? ""; password = ""; model.asksPassword = asks; model.change()
    }

    /// The Mac in use wants its password: the box is right there.
    @ViewBuilder private var passwordBox: some View {
        let save = { model.givePassword(macPassword); macPassword = "" }
        labelled(model.host.simple ? "Password" : "The password of Roundhouse") {
            SecureField("", text: $macPassword)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled().submitLabel(.go).onSubmit(save)
                .modifier(NightField()).accessibilityIdentifier(AccountsID.macPassword)
        }
        flow { Button("Use this password", action: save).buttonStyle(NightButton(kind: .primary)).disabled(macPassword.trimmingCharacters(in: .whitespaces).isEmpty).accessibilityIdentifier(AccountsID.macPassword + ".save") }
    }

    // MARK: the question

    private var asking: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(model.title).font(.title2.weight(.semibold)).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(AccountsID.title).accessibilityAddTraits(.isHeader)
            words("Pick one. You can change it at any time.")
            counts
            choices
        }
    }

    @ViewBuilder private var counts: some View { if let c = model.countsFor { words(c) } }

    @ViewBuilder private var choices: some View {
        let o = model.order
        VStack(alignment: .leading, spacing: 10) {
            ForEach(o.main, id: \.self) { choice($0) }
            if !o.other.isEmpty {
                Text("Other ways").font(.headline).padding(.top, 8).accessibilityAddTraits(.isHeader)
                ForEach(o.other, id: \.self) { choice($0) }
            }
            if let hint = model.deviceHint { words(hint) }
            if model.host.usesAI, model.who != nil && model.hasOtherApps || model.answers.accounts.answersDifferently { different }
            if model.settingUp == nil, !model.adding, !model.thisMacCard { troubleLine }
        }
    }

    private func choice(_ w: Answerer) -> some View {
        let on = model.who == w || (w == .server && model.host.simple && model.who == .mac), ready = w == .mac && model.thisMacCard
        let open = model.settingUp == w || ready
        let marked = on || model.settingUp == w || (ready && model.who == nil && model.settingUp == nil)
        return VStack(alignment: .leading, spacing: 0) {
            Button {
                if w == .key, !model.answers.can(.key) { keySheet = true } else { if model.host.onMac { sharing = false }; address = ""; password = ""; model.asksPassword = false; typing = false; model.tap(w) }
            } label: {
                HStack(spacing: 12) {
                    // at the largest text a picture beside the words leaves room for one word a line
                    if !typeSize.isAccessibilitySize { Image(systemName: symbol(w)).font(.title3).foregroundStyle(Night.accentText).frame(width: iconWidth).accessibilityHidden(true) }
                    VStack(alignment: .leading, spacing: 4) {
                        Text(model.name(w)).font(.headline).fixedSize(horizontal: false, vertical: true)
                        words(model.line(w))
                        if on {
                            Label(model.isSilent ? "Chosen. Not answering right now" : w == .device ? "Answers about the app" : model.notYetKnown ? "Chosen. Asking whether it answers\u{2026}" : "Answers now", systemImage: model.isSilent ? "exclamationmark.triangle.fill" : model.notYetKnown ? "hourglass" : "checkmark.circle.fill")
                                .font(.footnote.weight(.semibold)).foregroundStyle(model.isSilent ? Night.warn : model.notYetKnown ? Night.dim : Night.ok).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    Spacer(minLength: 0)
                    if !on, !ready { Image(systemName: open ? "chevron.down" : "chevron.right").foregroundStyle(Night.dim).accessibilityHidden(true) }
                }
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)
                .padding(14).frame(minHeight: 64)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .allowsHitTesting(!on)
            .accessibilityIdentifier(AccountsID.choice(w))
            .accessibilityValue(on ? (model.isSilent ? "chosen, not answering" : "answers now") : "")
            if open {
                VStack(alignment: .leading, spacing: 12) { setUp(w) }.fixedSize(horizontal: false, vertical: true).padding(.horizontal, 14).padding(.bottom, 14)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Night.panel2, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(marked ? Night.accent : Night.grid, lineWidth: marked ? 2 : 1))
        .id(AccountsID.choice(w))
    }
    private func symbol(_ w: Answerer) -> String {
        switch w {
        case .mac: return "laptopcomputer"
        case .server: return "desktopcomputer"
        case .device where model.host.onMac: return "macwindow"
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

    private var useThisMacButton: some View {
        Button { Task { await model.useThisMac(password: password) } } label: { Text(model.joining ? "Connecting\u{2026}" : model.problem?.kind == .macBroken ? "Try again" : "Use this Mac") }
            .buttonStyle(NightButton(kind: typing || model.claudeIsOff ? .secondary : .primary)).disabled(model.working).accessibilityIdentifier(AccountsID.useThisMac)
    }

    @ViewBuilder private func copyButton(_ kind: NightButton.Kind) -> some View {
        if let r = model.host.roundhouse {
            Button(copied ? "Copied" : SetUpError.Step.copyWords.rawValue) { CopyText.put(words(for: r)); copied = true }
                .buttonStyle(NightButton(kind: kind)).accessibilityIdentifier(AccountsID.copyWords)
        }
    }

    /// What Claude Code is told: on an iPad or iPhone also that this device wants to be paired.
    private func words(for r: RoundhouseSetUp) -> String { r.wordsForClaude(model.accounts.words.app, model.host.onMac ? nil : AccountsModel.device) }
    private func getClaudeCode(_ r: RoundhouseSetUp) -> some View {
        Link("Get Claude Code", destination: r.getClaudeCode).buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.getClaudeCode)
    }

    /// On a Mac: the Roundhouse on it, one click. Not there: what to do, in the person's words. No code: a Mac does not scan itself.
    @ViewBuilder private var thisMacSetUp: some View {
        if model.wantsThisMac {
            switch model.here {
            case .runs:
                if model.hasMac { words("Roundhouse runs on this Mac.") }
                if !typing { troubleLine }
                if model.asksPassword, !typing { secret("The password of Roundhouse") }
                flow {
                    if model.claudeIsOff { copyButton(.primary) }
                    if !model.claudeIsOff || copied { useThisMacButton }   // it can't work before Claude has done its part
                }
                if model.claudeIsOff, copied, let r = model.host.roundhouse { words(r.pastedAgain) }
            case .looking: HStack(spacing: 10) { ProgressView(); words("Looking for Roundhouse on this Mac\u{2026}") }
            case .absent:
                if saysHere { troubleLine }
                if let r = model.host.roundhouse {
                    words(r.claudeCode)
                    words(r.steps)
                    flow { getClaudeCode(r); copyButton(typing ? .secondary : .primary) }
                }
                flow {
                    Button(model.lookingAgain ? "Looking\u{2026}" : SetUpError.Step.lookAgain.rawValue) { Task { await model.lookHere(again: true) } }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.lookAgain)
                    if model.host.roundhouse != nil { whatIsIt }
                }
                if tells, let r = model.host.roundhouse { told(r) }
                if copied, let r = model.host.roundhouse { words(r.pasted) }
                if model.lookedInVain { words(SetUpError.thisMacStillAbsent.words).accessibilityIdentifier(AccountsID.lookAgain + ".said") }
            case .unknown:
                if saysHere { troubleLine }
                if let r = model.host.roundhouse {
                    warning(r.unknown).accessibilityIdentifier(AccountsID.unknownHere)
                    words(r.claudeCode)
                    flow { getClaudeCode(r); copyButton(typing ? .secondary : .primary) }
                }
                flow {
                    Button(model.lookingAgain ? "Looking\u{2026}" : SetUpError.Step.lookAgain.rawValue) { Task { await model.lookHere(again: true) } }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.lookAgain)
                }
                if copied, let r = model.host.roundhouse { words(r.pasted) }
            }
        }
        fold(model.wantsThisMac ? "Another Mac, or another address" : "Type its address", $typing, id: AccountsID.typeAddress) {
            words("Roundhouse shows its address when it is set up. Type it here.")
            addressBox("The address of Roundhouse", example: "http://192.168.1.20:8788")
            secret("Its password, if it has one")
            connect(mac: true)
            if address.isEmpty { words("Type the address first.") }
        }
        if model.settingUp != .server, typing || !(model.wantsThisMac && (model.here == .runs || saysHere)) { troubleLine }
    }
    /// Roundhouse on this Mac stopped just then: that is said on top, with "Look again" under it, not under "Another Mac".
    private var saysHere: Bool { model.problem == .thisMacSilent && !typing }

    @ViewBuilder private var macSetUp: some View {
        if model.host.onMac { thisMacSetUp } else { otherMacSetUp }
    }
    /// A Mac answers at the typed address, and one is here already: only the person knows whether it is the same one.
    @ViewBuilder private func sameMacQuestion(_ name: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {   // one piece: the question never stands there without its answers
            Text("A Mac answers there. Is it \(name), which is set up here already, at a new address?").font(.body).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(AccountsID.question)
            flow {
                Button("Yes, the same Mac") { model.answerSame(true) }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(AccountsID.sameMac)
                Button("No, another Mac") { model.answerSame(false) }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.sameMac + ".no")
            }
        }
        .id(AccountsID.trouble).preference(key: AccountsTroubleKey.self, value: name).onAppear { KeysAway.now() }
    }
    /// What Roundhouse is, said here: its page is for people who read code.
    private var whatIsIt: some View {
        Button("What is Roundhouse?") { tells.toggle() }.buttonStyle(NightButton()).accessibilityValue(tells ? "open" : "closed").accessibilityIdentifier(AccountsID.whatIsIt)
    }
    @ViewBuilder private func told(_ r: RoundhouseSetUp) -> some View {
        words(r.what)
        Link(destination: r.page) { Label("Its page on the web, for people who read code", systemImage: "arrow.up.right.square").font(.body).frame(minHeight: 44) }.tint(Night.accentText)
    }
    @ViewBuilder private var otherMacSetUp: some View {
        if let r = model.host.roundhouse {
            words(r.claudeCode)
            if model.host.link != nil { words(r.haveIt) }
            words(r.getIt)
            getClaudeCode(r)
            words(r.giveWords)
            flow {
                ShareLink(item: words(for: r)) { Text("Share the words") }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.shareWords)
                copyButton(.secondary)
                whatIsIt
            }
            if tells { told(r) }
            if copied { words(r.copiedHere) }
        }
        #if canImport(UIKit)
        if model.host.link != nil {
            if let r = model.host.roundhouse { words(r.pair) }
            Button("Scan the code") { model.scanStarts(); scanning = true }.buttonStyle(NightButton(kind: typing ? .secondary : .primary)).accessibilityIdentifier(AccountsID.scan)
        }
        #endif
        fold("Type its address instead", $typing, id: AccountsID.typeAddress) {
            if model.host.link != nil { words("Quicker when Roundhouse runs already. It works where this \(AccountsModel.device) can reach that address, usually at home. The code works everywhere.") }
            addressBox("Your Mac's address", example: "http://192.168.1.20:8788")
            secret("Its password, if it has one")
            connectButton
        }
        if !model.host.simple { troubleLine }
    }

    @ViewBuilder private var serverSetUp: some View {
        if model.host.onMac {
            words("1. Open LM Studio on this Mac, choose a model, and open its Developer page.\n2. Switch the server on.\n3. It shows an address. Type it here.")
            words("With Ollama on this Mac: open it, and type http://127.0.0.1:11434.\nIs the AI on another computer? There, also turn on \u{201C}Serve on Local Network\u{201D} (in Ollama: \u{201C}Expose Ollama to the network\u{201D}).")
        } else { serverSteps }
        addressBox("The address it shows", example: model.host.onMac ? "http://127.0.0.1:1234" : "http://192.168.1.20:1234")
        fold("It asks for a password", $model.asksPassword, id: AccountsID.asksPassword) { secret("Password") }
        connectButton
        troubleLine
    }
    @ViewBuilder private var serverSteps: some View {
        words("1. On your computer, open LM Studio, choose a model, and open its Developer page.\n2. Switch the server on, and turn on \u{201C}Serve on Local Network\u{201D}.\n3. It shows an address. Type it here.")
        words("With Ollama: turn on \u{201C}Expose Ollama to the network\u{201D} in its settings, and type your computer\u{2019}s address.")
    }

    private var connectButton: some View { connect(mac: false) }
    @ViewBuilder private func connect(mac: Bool) -> some View {
        if let n = model.sameName { sameMacQuestion(n) } else { connectNow(mac: mac) }
    }
    private func connectNow(mac: Bool) -> some View {
        Button { KeysAway.now(); Task { await model.connect(address: address, password: password, mac: mac) } } label: { Text(model.working ? model.workingWords : "Connect") }
            .buttonStyle(NightButton(kind: .primary))
            .disabled(model.working || address.trimmingCharacters(in: .whitespaces).isEmpty)
            .accessibilityIdentifier(AccountsID.connect)
            .onChange(of: address) { _, _ in model.typedAnew() }
    }
    private func addressBox(_ label: String, example: String) -> some View {
        labelled(label) {
            TextField("", text: $address, prompt: Text(example).foregroundStyle(Night.dim))
                #if os(iOS)
                .keyboardType(.URL).textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled()
                .submitLabel(.go)
                .onSubmit { Task { await model.connect(address: address, password: password, mac: model.host.onMac && typing) } }
                .modifier(NightField())
                .focused($inBox)
                .accessibilityIdentifier(AccountsID.address)
        }
        .id(AccountsID.address)
    }
    private func secret(_ label: String) -> some View {
        labelled(label) {
            SecureField("", text: $password)
                #if os(iOS)
                .textInputAutocapitalization(.never)
                #endif
                .autocorrectionDisabled().submitLabel(.go).onSubmit { Task { await model.connect(address: address, password: password, mac: model.host.onMac && typing) } }
                .modifier(NightField()).accessibilityIdentifier(AccountsID.password)
        }
    }
    @ViewBuilder private var troubleLine: some View {
        if let p = model.problem {
            warning(p.words).accessibilityIdentifier(AccountsID.trouble)
                .id(AccountsID.trouble).preference(key: AccountsTroubleKey.self, value: p.words)
            if p.step == .openSettings { OpenSettingsButton() }
            if p.kind == .notSaved || p.kind == .notRemoved, p.step == .tryAgain { Button(SetUpError.Step.tryAgain.rawValue) { model.tryAgain() }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.again + ".saving") }
        }
    }
    private func warning(_ t: String) -> some View {
        Label { Text(t).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
            .font(.body).accessibilityElement(children: .combine)
    }

    private var different: some View {
        // at the largest text the words need the whole width, so the switch goes under them
        let says = model.answers.accounts.answersDifferently ? "On: your other \(model.suite) apps keep their own choice." : "Turn this on to choose for this app only."
        let row = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) : AnyLayout(HStackLayout(spacing: 12))
        return row {
            VStack(alignment: .leading, spacing: 2) {
                Text("Different in this app").font(.body).fixedSize(horizontal: false, vertical: true)
                words(says)
            }
            .frame(maxWidth: .infinity, alignment: .leading).accessibilityHidden(true)
            Toggle(isOn: Binding(get: { model.answers.accounts.answersDifferently }, set: { model.setDifferent($0) })) { Text("Different in this app. \(says)") }
                .labelsHidden().tint(Night.accent).frame(minHeight: 44)
                .accessibilityIdentifier(AccountsID.different)
        }
    }

    // MARK: details

    @ViewBuilder private func detail(_ w: Answerer) -> some View {
        switch w {
        case .mac: macDetail
        case .server: serverDetail
        case .key: keyDetail
        case .device: EmptyView()
        }
        if w != .mac { more(w) }
    }

    /// The app's own technical rows.
    @ViewBuilder private func more(_ w: Answerer) -> some View { if let x = extras(w) { fold("Advanced", $advanced, id: AccountsID.advanced) { x } } }

    @ViewBuilder private var macDetail: some View {
        let macs = model.macs
        if macs.count > 1 { Text("This app talks to").font(.headline) }
        ForEach(macs) { p in
            let live = p.id == model.liveMac?.id
            if macs.count > 1 {
                Button { model.talk(to: p) } label: { radio(p.name, live) }.buttonStyle(.plain).accessibilityIdentifier(BridgeChatID.profileRow(p.name)).accessibilityValue(live ? "in use" : "")
            } else { row("Name", p.name) }
        }
        if let p = model.liveMac {
            if let app = model.addedIn(p) { row("Added in", app) }
            row("How it connects", model.road(p))
            if model.movedNow { Label("\(p.name) has the new address now.", systemImage: "checkmark.circle.fill").font(.body).foregroundStyle(Night.ok) }
            if model.couldPair, !model.adding, !model.fresh { words(AccountsModel.pairingGives); pairButton }   // just connected: the card on top says it
            if let l = model.host.profiles, p.pairing != nil, !model.host.simple { RoadRow(profiles: l) { model.check() } }
            if renaming {
                labelled("New name") { TextField("", text: $newName).modifier(NightField()).accessibilityIdentifier(BridgeChatID.profileRename) }
                flow {
                    Button("Cancel") { renaming = false }.buttonStyle(NightButton())
                    Button("Save the name") { model.rename(p, newName); renaming = false }.buttonStyle(NightButton())
                }
            } else if question == .mac(p.id) {
                ask("Forget \(p.name)? None of your \(model.suite) apps on this \(AccountsModel.device) can ask it any more.\(model.afterwards(without: .mac))\(model.isThisMac(p) ? "" : " On the Mac, this \(AccountsModel.device) stays in the list until you remove it there.")", "Forget \(p.name)") { model.forget(p) }
            } else {
                flow {
                    #if canImport(UIKit)
                    if p.pairing != nil, model.host.link != nil { Button("Pairing and approvals") { approving = true }.buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.relayPairOpen) }
                    #endif
                    Button("Rename\u{2026}") { newName = p.name; renaming = true }.buttonStyle(NightButton())
                    if !model.isBuiltIn(p) { Button("Forget\u{2026}") { question = .mac(p.id) }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.forget) }
                }
            }
        }
        more(.mac)   // about the Mac in use, so before another one
        if !model.host.simple { fold("Add another Mac", $model.adding, id: BridgeChatID.profileAdd) { macSetUp } }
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
            if question == .server { ask("Forget \(s.name == OwnServer.unnamed ? "the AI on your computer" : s.name)? None of your \(model.suite) apps on this \(AccountsModel.device) can ask it any more.\(model.afterwards(without: .server))", "Forget it") { model.forgetServer() } }
            else if model.settingUp == .server, !others {
                setUp(.server)
                Button("Cancel") { model.keepAddress() }.buttonStyle(NightButton())
            }
            else { flow {
                Button("Change the address\u{2026}") { serverAgain(password: false) }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.change)
                Button("Forget\u{2026}") { question = .server }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.forget) } }
        }
    }

    @ViewBuilder private var keyDetail: some View {
        if let p = AIConnect.saved {
            row("Company", p.knownAs)
            if let a = model.answers.accounts.ai { row("Added", "in \(a.addedIn), \(a.added.formatted(date: .abbreviated, time: .omitted)). The key itself is never shown.") }
            if question == .key { ask("Remove the \(p.knownAs) key? None of your \(model.suite) apps on this \(AccountsModel.device) can use it any more.\(model.afterwards(without: .key))", "Remove the key from all apps") { model.removeKey() } }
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
        return fold(a.different.isEmpty ? "What is set up here" : "What is set up here: one thing to choose", $sharing, id: AccountsID.sharing) {
            if case .privateOnly(let why) = a.state { words("What you set up here is for this app alone. " + why) }
            else if SystemKeychain.isThisAppsAlone { words("What you set up here is for this app alone. " + AccountsError.aloneWords) }
            else { words("Set up once, in any \(model.suite) app on this \(AccountsModel.device). The others have it at once.") }
            let l = model.contents
            if l.isEmpty { words("Nothing yet.") } else { ForEach(l, id: \.self) { Text($0).font(.body).fixedSize(horizontal: false, vertical: true) } }
            if !model.isPrivate, !SystemKeychain.isThisAppsAlone { words("Used by \(model.apps.formatted(.list(type: .and))).") }
            if let g = model.host.gitHub?() { gitHub(g) }
            ForEach(a.different) { d in
                Text(d.slot == .ai ? "This app had its own key\(AIProvider.byId(d.company).map { ", for \($0.knownAs)" } ?? "")." : "This app had its own GitHub token.").font(.body)
                flow {
                    Button("Use that one everywhere") { try? a.settle(d, useOld: true); model.answers.heard() }.buttonStyle(NightButton())
                    Button("Keep the shared one") { try? a.settle(d, useOld: false) }.buttonStyle(NightButton())
                }
            }
            if SystemKeychain.isThisAppsAlone { words("Kept on this Mac, for this app only. Never in iCloud, never sent to us.") }
            else { words("Kept in this \(AccountsModel.device)'s keychain, for our apps only. Never in iCloud, never sent to us. Deleting an app does not sign you out: use Sign out of everything, below.") }
            if question == .everything {
                ask("Sign out of everything? \(model.apps.formatted(.list(type: .and))) on this \(AccountsModel.device) lose what is listed above.\(model.macs.contains { model.isBuiltIn($0) } ? " The Mac built into this version of the app stays." : "") Your work stays.", "Sign out of all apps") { model.signOutEverything() }
            } else if !l.isEmpty {
                flow { Button("Sign out of everything\u{2026}") { question = .everything }.buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.signOut) }
            }
        }
    }

    // MARK: pieces

    private func ask(_ q: String, _ yes: String, _ act: @escaping () -> Void) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(q).font(.body).fixedSize(horizontal: false, vertical: true).accessibilityIdentifier(AccountsID.question)
            flow {
                Button("Cancel") { question = nil }.buttonStyle(NightButton())
                Button(yes) { question = nil; act() }.buttonStyle(NightButton(kind: .destructive)).accessibilityIdentifier(AccountsID.yes)
            }
        }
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
            .buttonStyle(.plain).id(id).accessibilityIdentifier(id).accessibilityValue(open.wrappedValue ? "open" : "closed")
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

/// The device's Settings, at this app's own page: the camera and the local network are allowed there.
private struct OpenSettingsButton: View {
    #if os(iOS)
    @Environment(\.openURL) private var openURL
    var body: some View {
        Button(SetUpError.Step.openSettings.rawValue) { if let u = URL(string: UIApplication.openSettingsURLString) { openURL(u) } }
            .buttonStyle(NightButton()).accessibilityIdentifier(AccountsID.openSettings)
    }
    #else
    var body: some View { EmptyView() }
    #endif
}

/// What went wrong while setting one up: the page around this one scrolls to it (`AccountsID.trouble`).
public struct AccountsTroubleKey: PreferenceKey {
    public static let defaultValue: String? = nil
    public static func reduce(value: inout String?, nextValue: () -> String?) { value = value ?? nextValue() }
}

/// The box that is typed in: it stays above the keyboard, with its button.
public struct AccountsTypingKey: PreferenceKey {
    public static let defaultValue: String? = nil
    public static func reduce(value: inout String?, nextValue: () -> String?) { value = value ?? nextValue() }
}

/// The choice whose set-up is open: the page scrolls it into sight, whole.
public struct AccountsOpenKey: PreferenceKey {
    public static let defaultValue: String? = nil
    public static func reduce(value: inout String?, nextValue: () -> String?) { value = nextValue() ?? value }
}

extension View {
    /// On the page inside its ScrollViewReader: what opens and what went wrong comes into sight.
    public func accountsScrolls(_ reader: ScrollViewProxy) -> some View {
        func go(_ id: String?, _ anchor: UnitPoint, after: Int = 300) {
            guard let id else { return }
            Task { @MainActor in try? await Task.sleep(for: .milliseconds(after)); withAnimation { reader.scrollTo(id, anchor: anchor) } }
        }
        return onPreferenceChange(AccountsTroubleKey.self) { t in MainActor.assumeIsolated { go(t == nil ? nil : AccountsID.trouble, .bottom) } }
            .onPreferenceChange(AccountsTypingKey.self) { id in MainActor.assumeIsolated { go(id, UnitPoint(x: 0.5, y: 0.25), after: 600) } }   // once the keyboard stands
            .onPreferenceChange(AccountsOpenKey.self) { id in MainActor.assumeIsolated { go(id, .top) } }
    }
}

#if canImport(UIKit)
/// "Scan the code": the camera at once, the code to type at the Mac after it, and it closes by itself when the Mac agreed.
struct ScanSheet: View {
    @ObservedObject var link: PhoneLink
    @Environment(\.dismiss) private var dismiss
    @State var trouble: String?   // of the last scan
    @State private var attempt = 0
    @State private var looks = 0   // the person can say no to the camera while this is open
    private var noCamera: Bool { _ = looks; return QRScanner.ScannerController.camera() == nil || [.denied, .restricted].contains(AVCaptureDevice.authorizationStatus(for: .video)) }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if let code = link.pairingCode {
                        Text("Type this code into the window on your Mac:").font(.body)
                        Text(code).font(.system(.largeTitle, design: .monospaced)).captureSecret().accessibilityIdentifier("phone.code")
                        Text("This closes by itself when your Mac accepts the code.").font(.body).foregroundStyle(Night.dim)
                        Text("No window on your Mac, or did you close it? Press \u{201C}Pair a device\u{201D} there again, then scan the new code.").font(.body).foregroundStyle(Night.dim)
                        Button("Scan again") { link.cancelPairing(); attempt += 1 }.buttonStyle(NightButton()).accessibilityIdentifier("phone.cancelPairing")
                    } else if trouble != SetUpError.noCodes(AccountsModel.device).words {   // then the camera is no help
                        Text("On your Mac, open Roundhouse and press \u{201C}Pair a device\u{201D}. Then hold the camera over the code it shows.").font(.body)
                        if noCamera {
                            Text(SetUpError.noCamera(AccountsModel.device).words).font(.body)
                            OpenSettingsButton()
                        } else {
                            QRScanner { text in
                                Task {
                                    do { try await link.pair(scanned: text, name: UIDevice.current.name); trouble = nil }
                                    catch { trouble = PhoneLink.scanWords(error); attempt += 1 }
                                }
                            }
                            .id(attempt).frame(height: 380).clipShape(RoundedRectangle(cornerRadius: 12)).accessibilityLabel("The camera").accessibilityIdentifier("phone.camera")
                        }
                    }
                    if let t = link.pairingTrouble ?? trouble {
                        Label { Text(t).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }.font(.body).accessibilityIdentifier("phone.trouble")
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                .padding(16).frame(maxWidth: 640, alignment: .leading).frame(maxWidth: .infinity)
            }
            .background(Night.bg)
            .navigationTitle(link.pairingCode == nil ? "Scan the code" : "Type it on your Mac").navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Night.panel, for: .navigationBar).toolbarBackground(.visible, for: .navigationBar)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { if link.pairingCode != nil { link.cancelPairing() }; dismiss() }.frame(minHeight: 44).accessibilityIdentifier(BridgeChatID.relayPairDone) } }
        }
        .foregroundStyle(Night.text).tint(Night.accentText).preferredColorScheme(.dark).presentationBackground(Night.bg)
        .task { while !Task.isCancelled { await link.refresh(); looks += 1; try? await Task.sleep(nanoseconds: 2_000_000_000) } }
        .onChange(of: link.paired) { _, p in if p != nil { dismiss() } }
    }
}
#endif

/// The road to the live Mac: by itself, its address only, or the relay only.
private struct RoadRow: View {
    @ObservedObject var profiles: BridgeProfiles
    @ObservedObject var roads = RoadWatch.shared
    let changed: () -> Void
    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Picker("Road", selection: Binding(get: { profiles.liveMode }, set: { profiles.setRoad($0); NativeRelay.shared.road.reset(); changed() })) {
                ForEach(RoadMode.allCases, id: \.self) { Text($0.label).tag($0) }
            }
            .pickerStyle(.segmented).environment(\.colorScheme, .dark).accessibilityIdentifier(BridgeChatID.roadPicker)   // the page is dark in both
            Text(RoadWatch.words(roads.road, mode: profiles.liveMode, trouble: profiles.roadTrouble)).font(.footnote).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true)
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
    public func accountsButton(primary: Bool = false) -> some View { buttonStyle(NightButton(kind: primary ? .primary : .secondary)) }
}

/// The page's names for tests.
public enum AccountsID {
    public static let page = "accounts.page", title = "accounts.title", serves = "accounts.serves", road = "accounts.road", again = "accounts.again", openChat = "accounts.openChat"
    public static let others = "accounts.others", advanced = "accounts.advanced", change = "accounts.change", details = "accounts.details", sharing = "accounts.sharing", different = "accounts.different"
    public static let scan = "accounts.scan", pairToo = "accounts.pairToo", sameMac = "accounts.sameMac", whatIsIt = "accounts.whatIsIt", useThisMac = "accounts.useThisMac", copyWords = "accounts.copyWords", shareWords = "accounts.shareWords", getClaudeCode = "accounts.getClaudeCode", lookAgain = "accounts.lookAgain", unknownHere = "accounts.unknownHere", openSettings = "accounts.openSettings", typePassword = "accounts.typePassword", typeAddress = "accounts.typeAddress", asksPassword = "accounts.asksPassword", address = "accounts.address", password = "accounts.password", macPassword = "accounts.macPassword"
    public static let connect = "accounts.connect", trouble = "accounts.trouble", forget = "accounts.forget", question = "accounts.question", yes = "accounts.yes"
    public static let note = "accounts.note", noteOpen = "accounts.note.open", noteClose = "accounts.note.close"
    public static let gitHub = "accounts.gitHub", signOut = "accounts.signOut"
    public static func choice(_ w: Answerer) -> String { "accounts.choice." + w.rawValue }
    public static func model(_ m: String) -> String { "accounts.model." + m }
}
