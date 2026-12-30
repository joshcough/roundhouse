import Accounts
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

private extension GitHubTrouble {
    var words: String { (errorDescription ?? "").replacingOccurrences(of: "this device", with: "this \(AccountsModel.device)") }
}

/// The pieces the settings pages of the team's apps share.
protocol NightPage: View {}
extension NightPage {
    func words(_ s: String) -> some View { Text(s).font(.body).foregroundStyle(Night.dim).fixedSize(horizontal: false, vertical: true) }
    func flow<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        ViewThatFits(in: .horizontal) { HStack(spacing: 10) { c() }; VStack(alignment: .leading, spacing: 10) { c() } }
            .fixedSize(horizontal: false, vertical: true)
    }
    func card<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10) { c() }
            .padding(16).frame(maxWidth: .infinity, alignment: .leading)
            .background(Night.bg, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
    }
}

/// GitHub in an app's settings, the same in every app of the team: one line when it is connected, one button when it is not.
/// `purpose`: what this app uses it for, one sentence. `token`: the app's own row for pasting a token, folded away; nil: it has none.
/// `place`: an app that looks after its own place at GitHub says here, once it is connected, where things go. The card then speaks of no
/// repo at all, and `advanced` (names, a token) is folded away under it.
public struct GitHubCard: View, NightPage {
    let model: GitHubSignIn, purpose: String, token: AnyView?, place: AnyView?
    @State private var signingIn = false
    @State private var open: Panel?
    @State private var tokenRow = false
    @State private var trouble: String?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    private enum Panel { case repos, out }

    public init(_ model: GitHubSignIn, purpose: String, token: AnyView? = nil) { self.model = model; self.purpose = purpose; self.token = token; place = nil }
    public init(_ model: GitHubSignIn, purpose: String, place: AnyView, advanced: AnyView) { self.model = model; self.purpose = purpose; token = advanced; self.place = place }

    private var suite: String { model.accounts.words.suite }
    private var device: String { AccountsModel.device }

    public var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            card { inside }
            if let token {
                VStack(alignment: .leading, spacing: 12) {
                    Button { tokenRow.toggle() } label: {
                        HStack(spacing: 8) {
                            Image(systemName: tokenRow ? "chevron.down" : "chevron.right").font(.footnote.weight(.semibold)).frame(minWidth: 16).accessibilityHidden(true)
                            Text(place == nil ? "Advanced: use a token instead" : "Advanced").font(.body).multilineTextAlignment(.leading)
                        }
                        .foregroundStyle(Night.accentText).frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityIdentifier(GitHubID.token).accessibilityValue(tokenRow ? "open" : "closed")
                    if tokenRow { token }
                }
            }
        }
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: typeSize.isAccessibilitySize ? .infinity : 680, alignment: .leading)
        .frame(maxWidth: .infinity, alignment: .leading)
        .foregroundStyle(Night.text).tint(Night.accentText)
        .accessibilityElement(children: .contain).accessibilityIdentifier(GitHubID.card)
        .task { await model.look() }
        .onChange(of: phase) { _, p in if p == .active { Task { await model.look() } } }
        .onReceive(NotificationCenter.default.publisher(for: GitHubSignInSheet.macFront)) { _ in Task { await model.look() } }
        .task(id: model.letIn == false) { if model.letIn == false { model.wait() } }   // the warning goes away by itself
        .onChange(of: model.card) { _, _ in open = nil; trouble = nil }
        .sheet(isPresented: $signingIn, onDismiss: { model.stop() }) { GitHubSignInSheet(model: model) }
    }

    @ViewBuilder private var inside: some View {
        switch model.card {
        case .notReady:
            title("Signing in to GitHub is not ready yet", "clock", Night.dim)
            words("\(purpose) It comes with an update of this app. Everything else works without it.")
        case .out:
            title("Not signed in to GitHub", "tray.and.arrow.up", Night.dim)
            words("\(purpose) Nothing else here needs it.")
            words("GitHub is a website that keeps files online. It is free, and you sign in once for all your \(suite) apps.")
            signInButton("Sign in to GitHub", .primary)
        case .over(let name):
            title("GitHub asks you to sign in again", "exclamationmark.triangle.fill", Night.warn)
            words("That happens after six months without use, or when you ended the sign-in at GitHub. Nothing is lost\(name.isEmpty ? "" : ": sign in as \(name)").")
            flow { signInButton("Sign in to GitHub", .primary); outButton("Sign out\u{2026}") }
            panel
        case .signedIn(let name):
            title(name.isEmpty ? "Signed in to GitHub" : "Signed in to GitHub as \(name)", "checkmark.circle.fill", Night.ok)
            if place == nil || model.letIn == false { words(purpose) }
            silence
            if model.letIn == false {
                Label { Text(left).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                    .font(.body)
                flow { finishButton; outButton("Sign out\u{2026}") }
            } else if let place {
                place
                outButton("Sign out\u{2026}")
            } else {
                flow {
                    Button("Use another repo\u{2026}") { open = open == .repos ? nil : .repos }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.repos)
                    outButton("Sign out\u{2026}")
                }
            }
            panel
        case .pasted(let name, let refused, _):
            title(refused ? "GitHub refused the token you pasted" : "Connected to GitHub\(name.isEmpty ? "" : " as \(name)")", refused ? "exclamationmark.triangle.fill" : "checkmark.circle.fill", refused ? Night.warn : Night.ok)
            words(refused ? "It may have run out. \(model.canSignIn ? "Sign in instead: that renews itself." : "Paste a new one.")" : "With a token you pasted. It keeps working. \(purpose)")
            if !refused { silence; if let place { place } }
            flow {
                if model.canSignIn { signInButton("Sign in instead", refused ? .primary : .secondary) }
                if !refused, place == nil { Button("Use another repo\u{2026}") { open = open == .repos ? nil : .repos }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.repos) }
                outButton("Remove token\u{2026}")
            }
            panel
        }
    }

    private func title(_ s: String, _ symbol: String, _ tint: Color) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Image(systemName: symbol).foregroundStyle(tint).accessibilityHidden(true)
            Text(s).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader).accessibilityIdentifier(GitHubID.title)
        }
    }
    @ViewBuilder private var silence: some View { if let t = model.silent { words(t.words + " Nothing is lost: you are still connected.") } }
    private func signInButton(_ s: String, _ kind: NightButton.Kind) -> some View {
        Button(s) { open = nil; model.start(); signingIn = true }.buttonStyle(NightButton(kind: kind)).accessibilityIdentifier(GitHubID.signIn)
    }
    private var finishButton: some View {
        Button("Finish at GitHub") { open = nil; signingIn = true }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(GitHubID.finish)
    }
    private var left: String {
        switch model.missing {
        case .account(let who, false, _, _): return "One step is left: let our apps in at GitHub, for \(who)."
        case .repo(let r, _): return "One step is left: let our apps into \(r) at GitHub."
        default: return "One step is left: let our apps in at GitHub."
        }
    }
    private func outButton(_ s: String) -> some View {
        Button(s) { open = open == .out ? nil : .out }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.out)
    }

    @ViewBuilder private var panel: some View {
        switch open {
        case .repos: Divider().overlay(Night.grid); repos
        case .out: Divider().overlay(Night.grid); out
        case nil: EmptyView()
        }
        if let trouble { words(trouble) }
    }
    @ViewBuilder private var repos: some View {
        words("A repo is a folder of yours at GitHub.")
        switch model.card {
        case .pasted(_, _, let everywhere):
            words(everywhere ? "This token reaches all your repos already: there is nothing to add."
                             : "You do not need a new token. At GitHub, open this token, press Edit, and add the repo under \u{201C}Repository access\u{201D}.")
            if !everywhere { Button("Open your tokens at GitHub") { openURL(GitHubPages.tokens) }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.openRepos) }
        default:
            words("Our apps can already use the repos they make. To add another one, tick it at GitHub under \u{201C}Repository access\u{201D} and press Save. You stay signed in.")
            if let u = model.accounts.gitHubApp?.reposPage { Button("Choose repos at GitHub") { openURL(u) }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.openRepos) }
        }
    }
    @ViewBuilder private var out: some View {
        if case .pasted(_, _, let everywhere) = model.card {
            Text("Remove the token? None of your \(suite) apps on this \(device) can use it any more. What is at GitHub stays.").font(.body).fixedSize(horizontal: false, vertical: true)
            link("To end the token at GitHub too, delete it there", everywhere ? GitHubPages.oldTokens : GitHubPages.tokens)
        } else {
            Text("Sign out of GitHub? None of your \(suite) apps on this \(device) can use it any more. What is at GitHub stays.").font(.body).fixedSize(horizontal: false, vertical: true)
            link("To end the sign-in at GitHub too, press \u{201C}Revoke\u{201D} there", GitHubPages.signIns)
        }
        flow {
            Button("Cancel") { open = nil }.buttonStyle(NightButton())
            Button(isPasted ? "Remove the token" : "Sign out of \(suite) apps") {
                do { try model.signOut(); open = nil } catch { trouble = (error as? LocalizedError)?.errorDescription ?? "It could not be removed. Try again." }
            }
            .buttonStyle(NightButton(kind: .destructive)).accessibilityIdentifier(GitHubID.yes)
        }
    }
    private func link(_ s: String, _ to: URL) -> some View {
        Link(destination: to) { Label(s, systemImage: "arrow.up.right.square").multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true) }
            .font(.body).foregroundStyle(Night.accentText).frame(minHeight: 44)
    }
    private var isPasted: Bool { if case .pasted = model.card { return true }; return false }
}

/// The sign-in: a code, one button that opens GitHub, and it finishes by itself.
/// Shown while somebody is signed in and the apps are not let in yet, it is that last step.
public struct GitHubSignInSheet: View, NightPage {
    let model: GitHubSignIn
    public init(model: GitHubSignIn) { self.model = model }
    /// The app came to the front on a Mac, where a scene can stay active all the time. Nobody posts it elsewhere.
    static let macFront = Notification.Name("NSApplicationDidBecomeActiveNotification")
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @State private var copied = false

    private var atGitHub: String { model.accounts.gitHubApp?.name ?? "" }
    private var signedIn: Bool {
        if model.step == .none, case .signedIn = model.card { return true }
        return model.step == .done
    }
    private var oneMore: Bool { signedIn && model.letIn == false }
    /// GitHub's page for this moment.
    private var opens: URL? {
        if case .code(_, let page, _) = model.step { return page }
        return oneMore ? model.missing?.page ?? model.accounts.gitHubApp?.reposPage : nil
    }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) { inside }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(16).frame(maxWidth: 640, alignment: .leading).frame(maxWidth: .infinity)
            }
            .background(Night.bg)
            .safeAreaInset(edge: .bottom) {   // the one thing to tap is always in sight, at the largest text too
                if let u = opens {
                    Button("Open GitHub") { if signedIn { model.wait() }; openURL(u) }.buttonStyle(NightButton(kind: .primary, fullWidth: true)).accessibilityIdentifier(signedIn ? GitHubID.finish : GitHubID.open)
                        .padding(16).frame(maxWidth: 640).frame(maxWidth: .infinity).background(Night.panel)
                }
            }
            .navigationTitle(oneMore ? "One more step" : "Sign in to GitHub")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            .toolbarBackground(Night.panel, for: .navigationBar).toolbarBackground(.visible, for: .navigationBar)
            #endif
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button(oneMore ? "Later" : signedIn ? "Done" : "Cancel") { dismiss() }.frame(minHeight: 44).accessibilityIdentifier(GitHubID.close) } }
        }
        .foregroundStyle(Night.text).tint(Night.accentText).preferredColorScheme(.dark).presentationBackground(Night.bg).modifier(RoomySheet())
        .onChange(of: phase) { _, p in if p == .active, signedIn { Task { await model.look() } } }
        .onReceive(NotificationCenter.default.publisher(for: Self.macFront)) { _ in if signedIn { Task { await model.look() } } }
        .task(id: signedIn && model.letIn != true) { if signedIn, model.letIn != true { model.wait() } }   // while GitHub's second page is open, look whether it was answered
        .task(id: signedIn && model.letIn == true) {
            guard signedIn, model.letIn == true else { return }
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if !Task.isCancelled { dismiss() }
        }
    }

    @ViewBuilder private var inside: some View {
        switch signedIn ? .done : model.step {
        case .none, .asking:
            HStack(spacing: 10) { ProgressView(); words("Getting a code from GitHub\u{2026}") }
        case .code(let code, _, let ends):
            words("It costs nothing, and our apps never see your password.")
            Text("Your code").font(.headline).accessibilityAddTraits(.isHeader)
            shown(code)
            #if canImport(UIKit)
            flow {
                Label(copied ? "Copied" : "Not copied", systemImage: copied ? "checkmark" : "doc.on.doc").font(.body).foregroundStyle(Night.dim).frame(minHeight: 44)
                Button("Copy again") { copy(code) }.buttonStyle(NightButton())
            }
            .onAppear { copy(code) }.onChange(of: code) { _, c in copy(c) }
            #endif
            steps(["Tap \u{201C}Open GitHub\u{201D}. It opens in your browser.", "If GitHub asks, sign in with your GitHub name and password. No account yet? \u{201C}Create an account\u{201D} is on that page and free; then tap \u{201C}Open GitHub\u{201D} here again.", "Paste the code and press \u{201C}Continue\u{201D}.", "Press the green \u{201C}Authorize\(atGitHub.isEmpty ? "" : " \(atGitHub)")\u{201D}, then come back here."])
            HStack(spacing: 10) { ProgressView(); words("Waiting for GitHub. This goes on by itself. The code works until \(ends.formatted(date: .omitted, time: .shortened)).") }
            if case .pasted = model.card { words("Once you are signed in, the token you pasted is no longer used on this \(AccountsModel.device).") }
            words((atGitHub.isEmpty ? "" : "\u{201C}\(atGitHub)\u{201D} is the name of our apps there. ") + "Our apps may then keep files in your account: only where you let them, and in new places they make.")
        case .failed(let why):
            Label { Text(why.words).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                .font(.title3.weight(.semibold)).accessibilityIdentifier(GitHubID.trouble)
            if why != .notReady {
                if why != .denied { words("Nothing was changed.") }
                Button(why == .expired || why == .denied ? "Get a new code" : "Try again") { model.start() }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(GitHubID.again)
            }
        case .done:
            Label { Text(name.isEmpty ? "You are signed in" : "You are signed in as \(name)").fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(Night.ok) }
                .font(.title3.weight(.semibold)).accessibilityIdentifier(GitHubID.done)
            if model.letIn == false {
                Text("GitHub has one more page. First it asked who you are; now it asks where our apps may keep things.").font(.headline).fixedSize(horizontal: false, vertical: true)
                steps(lastSteps)
                if case .account(let who, false, _, _) = model.missing { words("If \(who) is not yours, GitHub asks its owner first. That can take a while.") }
                if case .account(_, true, nil, _) = model.missing { words("\u{201C}Repository\u{201D} is GitHub\u{2019}s word for a folder. If you use GitHub already, you can choose \u{201C}Only select repositories\u{201D} and tick any one instead.") }
                if let s = model.silent {
                    Label { words(s.words + " This goes on by itself.") } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                        .accessibilityElement(children: .combine).accessibilityIdentifier(GitHubID.trouble)
                }
                else { HStack(spacing: 10) { ProgressView(); words("Waiting for GitHub. This closes by itself. You can also do it later.") } }
            } else if model.letIn == nil {
                words(model.silent?.words ?? "Looking at your account\u{2026}")
            }
        }
    }
    /// GitHub's own words for what to press there.
    private var lastSteps: [String] {
        let install = "Press the green \u{201C}Install\u{201D}, then come back here. It installs nothing on this \(AccountsModel.device)."
        switch model.missing {
        case .repo(let r, _): return ["Tap \u{201C}Open GitHub\u{201D}.", "Under \u{201C}Repository access\u{201D}, choose \(r) from \u{201C}Select repositories\u{201D}.", "Press \u{201C}Save\u{201D}, then come back here."]
        case .account(let who, _, let repo?, _): return ["Tap \u{201C}Open GitHub\u{201D}. It opens the page for \(who).", "Under \u{201C}Only select repositories\u{201D}, check that \(repo) is ticked.", install]
        default: return ["Tap \u{201C}Open GitHub\u{201D}.", "Leave \u{201C}All repositories\u{201D} as it is.", install]
        }
    }
    private var name: String { if case .signedIn(let n) = model.card { return n }; return "" }

    private func shown(_ code: String) -> some View {
        let t = Text(code).font(.system(.largeTitle, design: .monospaced).weight(.bold)).minimumScaleFactor(0.5).lineLimit(1).textSelection(.enabled)
            .accessibilityLabel(code.map(String.init).joined(separator: " ")).accessibilityIdentifier(GitHubID.code)
            .padding(.vertical, 12).frame(maxWidth: .infinity)
            .background(Night.panel2, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(Night.grid, lineWidth: 1))
        #if canImport(UIKit)
        return t.captureSecret()
        #else
        return t
        #endif
    }
    private func steps(_ l: [String]) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(l.enumerated()), id: \.offset) { i, s in
                HStack(alignment: .firstTextBaseline, spacing: 8) { Text("\(i + 1).").font(.body.monospacedDigit()).foregroundStyle(Night.dim); Text(s).font(.body).fixedSize(horizontal: false, vertical: true) }
                    .accessibilityElement(children: .combine)
            }
        }
    }
    #if canImport(UIKit)
    /// For this device only, and gone when the code is.
    private func copy(_ code: String) {
        CopyText.put(code, for: 900)
        copied = true
    }
    #endif
}

/// On an iPad the usual sheet cuts the steps off at larger text.
private struct RoomySheet: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 18, macOS 15, *) { content.presentationSizing(.page) } else { content }
    }
}

/// The card's names for tests.
public enum GitHubID {
    public static let card = "github.card", title = "github.title", signIn = "github.signIn", repos = "github.repos", openRepos = "github.openRepos", finish = "github.finish"
    public static let out = "github.out", yes = "github.yes", token = "github.token", code = "github.code", open = "github.open", again = "github.again", trouble = "github.trouble", done = "github.done", close = "github.close"
}
