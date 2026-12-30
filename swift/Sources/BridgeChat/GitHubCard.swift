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

/// One place at GitHub an app would like: what it is for, and what a new one is called. The person makes it or picks it; `use` hears which.
/// Nothing is made by the app, and it gets into that one alone.
public struct GitHubWish {
    /// "Where should your songs live?"
    public var title: String
    /// "Your songs": what goes there.
    public var what: String
    /// For the new one, as GitHub's page is filled in.
    public var name: String, about: String, isPrivate: Bool
    /// Why it is to be public, or what private means, in one sentence.
    public var seen: String
    /// The places this app uses already, as owner/name: where somebody narrows what our apps may use, these stay ticked.
    public var inUse: [String]
    /// The one of those that the new place takes over from: this app does not need it then.
    public var leaves: String?
    /// A private one would not do: it is not offered.
    public var publicOnly: Bool
    /// owner/name.
    public var use: @MainActor (String) -> Void
    public init(title: String, what: String, name: String, about: String, isPrivate: Bool, seen: String, inUse: [String] = [], leaves: String? = nil, publicOnly: Bool = false, use: @escaping @MainActor (String) -> Void) {
        self.title = title; self.what = what; self.name = name; self.about = about; self.isPrivate = isPrivate; self.seen = seen; self.inUse = inUse; self.leaves = leaves; self.publicOnly = publicOnly; self.use = use
    }

    /// What was typed, as owner/name: a bare name is one of their own, and an address from the browser works too. nil: it is neither.
    static func read(_ typed: String, login: String) -> String? {
        var t = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        for head in ["https://", "http://", "www.", "github.com/"] where t.lowercased().hasPrefix(head) { t = String(t.dropFirst(head.count)) }
        var parts = t.split(separator: "/").map { $0.trimmingCharacters(in: .whitespaces) }
        if parts.count == 1, !login.isEmpty { parts.insert(login, at: 0) }
        guard parts.count >= 2 else { return nil }
        var name = parts[1].replacingOccurrences(of: #"[^A-Za-z0-9._-]+"#, with: "-", options: .regularExpression)      // as GitHub does with a new one
        if name.hasSuffix(".git") { name = String(name.dropLast(4)) }
        let full = parts[0] + "/" + name
        return full.range(of: #"^[A-Za-z0-9-]+/[A-Za-z0-9._-]+$"#, options: .regularExpression) != nil && name.contains { $0 != "." && $0 != "-" } ? full : nil
    }
}

extension GitHubSignIn {
    /// Somebody pressed "All repositories": that works, and one would do.
    /// What our apps can get into, by name, and which of it this app has no use for. nil: nothing, or all of an account (`tooMuchWords`).
    func reachWords(_ inUse: [String]) -> String? {
        let all = reach.flatMap(\.repos).map(\.name)
        guard !all.isEmpty else { return nil }
        let idle = all.filter { n in !inUse.contains { $0.caseInsensitiveCompare(n) == .orderedSame } }
        return "Our apps can get into: \(ListFormatter.localizedString(byJoining: all))." + (idle.isEmpty ? " Nothing else." : " This app does not use \(ListFormatter.localizedString(byJoining: idle)) now.")
    }
    func tooMuchWords(_ inUse: [String]) -> String? {
        guard let t = tooMuch, case .repo(let r) = place else { return nil }
        let mine = card == .signedIn(t.account)
        var names: [String] = []
        for n in [r] + inUse where n.lowercased().hasPrefix(t.account.lowercased() + "/") { let s = String(n.dropFirst(t.account.count + 1)); if !names.contains(s) { names.append(s) } }
        return "Our apps can use \(mine ? "all your repositories" : "all repositories of \(t.account)") at GitHub. \(names.count == 1 ? "One is" : "\(names.count) are") enough. To change it, choose \u{201C}Only select repositories\u{201D} there, tick \(ListFormatter.localizedString(byJoining: names)) and press \u{201C}Save\u{201D}."
    }
}

/// GitHub in an app's settings, the same in every app of the team: one line when it is connected, one button when it is not.
/// `purpose`: what this app uses it for, one sentence. `token`: the app's own row for pasting a token, folded away; nil: it has none.
/// `place`: an app that looks after its own place at GitHub says here, once it is connected, where things go. The card then speaks of no
/// repo at all, and `advanced` (names, a token) is folded away under it. `wish`: the place it asks for while none is chosen.
public struct GitHubCard: View, NightPage {
    let model: GitHubSignIn, purpose: String, token: AnyView?, place: AnyView?, wish: GitHubWish?
    @State private var signingIn = false
    @State private var open: Panel?
    @State private var tokenRow = false
    @State private var trouble: String?
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    private enum Panel { case repos, out }

    public init(_ model: GitHubSignIn, purpose: String, token: AnyView? = nil) { self.model = model; self.purpose = purpose; self.token = token; place = nil; wish = nil }
    public init(_ model: GitHubSignIn, purpose: String, place: AnyView, wish: GitHubWish, advanced: AnyView) { self.model = model; self.purpose = purpose; token = advanced; self.place = place; self.wish = wish }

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
        .sheet(isPresented: $signingIn, onDismiss: { model.stop() }) { GitHubSignInSheet(model: model, wish: wish) }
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
            if place == nil || (model.letIn == false && !model.aside) { words(purpose) }
            silence
            if model.letIn == false, !model.aside {
                Label { Text(left).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                    .font(.body)
                flow { finishButton; outButton("Sign out\u{2026}") }
            } else if let place {
                place
                if let t = model.tooMuchWords(wish?.inUse ?? []), let page = model.tooMuch?.page { warning(t); narrow(page) }
                else if let t = model.reachWords(wish?.inUse ?? []), let page = model.reach.first(where: { !$0.repos.isEmpty })?.page { words(t); narrow(page) }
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
        Button(model.missing == .choice ? "Choose a place" : "Finish at GitHub") { open = nil; signingIn = true }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(GitHubID.finish)
    }
    private var left: String {
        switch model.missing {
        case .choice: return "One step is left: choose a place for \(wish.map { $0.what.prefix(1).lowercased() + $0.what.dropFirst() } ?? "it")."
        case .account(_, _, let r?, _): return "One step is left: let our apps into \(r) at GitHub."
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
            words("Our apps can use only the repos you chose. To add one, tick it at GitHub under \u{201C}Repository access\u{201D} and press Save. You stay signed in.")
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
    private func warning(_ t: String) -> some View {
        Label { Text(t).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }.font(.body)
    }
    private func narrow(_ to: URL) -> some View {
        Button { model.watch(); openURL(to) } label: { Label("Change it at GitHub", systemImage: "arrow.up.right.square") }
            .buttonStyle(.plain).font(.body).foregroundStyle(Night.accentText).frame(minHeight: 44).accessibilityIdentifier(GitHubID.narrow)
    }
    private func link(_ s: String, _ to: URL) -> some View {
        Link(destination: to) { Label(s, systemImage: "arrow.up.right.square").multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true) }
            .font(.body).foregroundStyle(Night.accentText).frame(minHeight: 44)
    }
    private var isPasted: Bool { if case .pasted = model.card { return true }; return false }
}

/// The sign-in: a code, one button that opens GitHub, and it finishes by itself.
/// Shown while somebody is signed in and the apps are not let in yet, it is what is left: with a `wish`, first the place (made at GitHub by the
/// person, or one they have), then GitHub's page that lets our apps into that one.
public struct GitHubSignInSheet: View, NightPage {
    let model: GitHubSignIn, wish: GitHubWish?
    public init(model: GitHubSignIn, wish: GitHubWish? = nil) { self.model = model; self.wish = wish }
    /// The app came to the front on a Mac, where a scene can stay active all the time. Nobody posts it elsewhere.
    static let macFront = Notification.Name("NSApplicationDidBecomeActiveNotification")
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var phase
    @State private var copied = false
    /// The question where it is to be.
    private enum Stage { case ask, new, have }
    @State private var stage = Stage.ask
    /// The person wants another place than the one that waits for GitHub's page.
    @State private var again = false
    @State private var name = ""
    @State private var typed = ""
    /// GitHub's page for a new one was opened.
    @State private var opened = false
    /// What our apps could use when the place was chosen: not what the person just made.
    @State private var before: [String] = []
    /// GitHub shows us everything there, and not this one.
    @State private var unseen: String?
    @State private var picks: [GitHubSignIn.Reach.Repo]?

    private var atGitHub: String { model.accounts.gitHubApp?.name ?? "" }
    private var signedIn: Bool {
        if model.step == .none, case .signedIn = model.card { return true }
        return model.step == .done
    }
    private var oneMore: Bool { signedIn && model.letIn == false }
    private var choosing: Bool { signedIn && wish != nil && (again || model.missing == .choice) }
    /// GitHub's page for this moment.
    private var opens: URL? {
        if case .code(_, let page, _) = model.step { return page }
        return oneMore && !choosing ? model.missing?.page ?? model.accounts.gitHubApp?.reposPage : nil
    }
    private var heading: String { choosing ? "Choose a place" : oneMore ? "One more step" : signedIn ? "GitHub" : "Sign in to GitHub" }

    public var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) { if choosing, let wish { choice(wish) } else { inside } }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(16).frame(maxWidth: 640, alignment: .leading).frame(maxWidth: .infinity)
            }
            .background(Night.bg)
            .safeAreaInset(edge: .bottom) {   // the one thing to tap is always in sight, at the largest text too
                if let u = opens {
                    bar { Button("Open GitHub") { if signedIn { model.wait() }; openURL(u) }.buttonStyle(NightButton(kind: .primary, fullWidth: true)).accessibilityIdentifier(signedIn ? GitHubID.finish : GitHubID.open) }
                } else if choosing, let wish { choiceBar(wish) }
            }
            .navigationTitle(heading)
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
        .task(id: signedIn && model.letIn == true && model.tooMuch == nil) {
            guard signedIn, model.letIn == true, model.tooMuch == nil else { return }
            try? await Task.sleep(nanoseconds: 1_500_000_000)
            if !Task.isCancelled { dismiss() }
        }
        .task(id: opened && choosing && stage == .new) {      // a new one that GitHub shows us (a public one) needs no "I created it"
            while opened, choosing, stage == .new, !Task.isCancelled {
                if let r = new, await model.sees(r) { if !Task.isCancelled { take(r) }; return }
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }
    private func bar<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        VStack(spacing: 10) { c() }.padding(16).frame(maxWidth: 640).frame(maxWidth: .infinity).background(Night.panel)
    }

    // MARK: where it is to be

    private var login: String { if case .signedIn(let n) = model.card { return n }; return "" }
    private var new: String? { GitHubWish.read(name, login: login) }
    private func take(_ repo: String) {
        guard let wish else { return }
        again = false; stage = .ask; opened = false; unseen = nil
        before = model.reach.flatMap(\.repos).map(\.name)
        wish.use(repo)
        model.wait()
    }
    /// The person says it is there. Where our apps see all of that account already, it can be checked.
    private func check(_ repo: String) {
        let owner = repo.split(separator: "/").first ?? ""
        // seen are: everything where all was let in, and a new public one. A second press goes on all the same: it may have been made private
        guard unseen != repo, model.reach.contains(where: { $0.everywhere && $0.account.caseInsensitiveCompare(owner) == .orderedSame }) || (stage == .new && wish?.isPrivate == false) else { return take(repo) }
        Task { if await model.sees(repo) { take(repo) } else { unseen = repo } }
    }
    @ViewBuilder private func choice(_ w: GitHubWish) -> some View {
        switch stage {
        case .ask:
            Text(w.title).font(.title3.weight(.semibold)).fixedSize(horizontal: false, vertical: true).accessibilityAddTraits(.isHeader).accessibilityIdentifier(GitHubID.choose)
            words("\(w.what) go into one folder at GitHub, which GitHub calls a \u{201C}repository\u{201D}. Our apps get into that one\(model.reach.isEmpty ? "" : " too,") and into nothing else you have there.")
            Button("Make a new one at GitHub") { stage = .new; opened = false; suggest(w) }.buttonStyle(NightButton(kind: .primary, fullWidth: true)).accessibilityIdentifier(GitHubID.makeNew)
            Button("Use one I have") { stage = .have; typed = ""; Task { picks = await model.pickable().filter { !w.publicOnly || $0.isPrivate != true } } }.buttonStyle(NightButton(fullWidth: true)).accessibilityIdentifier(GitHubID.useMine)
        case .new:
            Text("Make a new one at GitHub").font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            words("You make it yourself, on GitHub\u{2019}s own page. \(w.seen)")
            Text("Its name").font(.headline)
            field($name, w.name).accessibilityLabel("Its name").accessibilityIdentifier(GitHubID.newName)
            steps(["Tap \u{201C}Open GitHub\u{201D}. Its page for a new repository is filled in already.", "Press the green \u{201C}Create repository\u{201D} at the end of that page.", "Then come back here."])
            words("If GitHub says that the name is taken, choose another one there, and type the same here.")
            notThere
            back
        case .have:
            Text("Use one you have").font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            words("Type its name. For one that belongs to a group, type owner/name.")
            field($typed, "Example: \(wish?.name ?? "my-songs")").accessibilityLabel("Its name").accessibilityIdentifier(GitHubID.haveName)
            if let picks {
                if !picks.isEmpty {
                    Text("Or pick one").font(.headline)
                    VStack(spacing: 8) { ForEach(picks.prefix(12), id: \.name) { p in pick(p) } }
                }
                words("\(wish?.publicOnly == true ? "This place has to be public, so private ones are not in the list" : "GitHub shows us only your public ones and those you let us into")\(picks.count > 12 ? ", and there are more than these" : ""). For another one, type the name.")
            } else { HStack(spacing: 10) { ProgressView(); words("Looking which ones GitHub shows us\u{2026}") } }
            notThere
            back
        }
    }
    private func pick(_ p: GitHubSignIn.Reach.Repo) -> some View {
        let on = GitHubWish.read(typed, login: login)?.caseInsensitiveCompare(p.name) == .orderedSame
        return Button { typed = p.name } label: {
            HStack(spacing: 10) {
                Image(systemName: on ? "checkmark.circle.fill" : "circle").foregroundStyle(on ? Night.accentText : Night.dim).accessibilityHidden(true)
                Text(p.name).font(.body).multilineTextAlignment(.leading)
                Spacer(minLength: 8)
                if let i = p.isPrivate { Text(i ? "private" : "public").font(.footnote).foregroundStyle(Night.dim) }
            }
            .padding(.horizontal, 12).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
            .background(Night.panel2, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(on ? Night.accentText : Night.grid, lineWidth: 1))
        }
        .buttonStyle(.plain).accessibilityAddTraits(on ? .isSelected : [])
    }
    @ViewBuilder private var notThere: some View {
        if let unseen {
            Label { words("GitHub shows no \(unseen). Did you press \u{201C}Create repository\u{201D}, and is the name the same?") } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                .accessibilityElement(children: .combine).accessibilityIdentifier(GitHubID.trouble)
        }
    }
    private var back: some View { Button("Back") { stage = .ask; opened = false; unseen = nil }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.back) }
    private func field(_ t: Binding<String>, _ hint: String) -> some View {
        let f = TextField("", text: t, prompt: Text(hint).foregroundColor(Night.dim)).font(.body).textFieldStyle(.plain).autocorrectionDisabled()
            .padding(.horizontal, 12).frame(minHeight: 44).background(Night.panel2, in: RoundedRectangle(cornerRadius: 10))
            .overlay(RoundedRectangle(cornerRadius: 10).stroke(Night.grid, lineWidth: 1))
        #if os(iOS)
        return f.textInputAutocapitalization(.never)
        #else
        return f
        #endif
    }
    @ViewBuilder private func choiceBar(_ w: GitHubWish) -> some View {
        switch stage {
        case .ask: EmptyView()
        case .new:
            let page = new.map { r in GitHubPages.newRepo(owner: String(r.split(separator: "/")[0]), name: String(r.split(separator: "/")[1]), about: w.about, isPrivate: w.isPrivate) }
            bar {
                if opened {
                    Button("I created it") { if let r = new { check(r) } }.buttonStyle(NightButton(kind: .primary, fullWidth: true)).disabled(new == nil).accessibilityIdentifier(GitHubID.created)
                    Button("Open GitHub again") { if let page { openURL(page) } }.buttonStyle(NightButton(fullWidth: true)).disabled(page == nil).accessibilityIdentifier(GitHubID.openNew)
                } else {
                    Button("Open GitHub") { if let page { opened = true; openURL(page) } }.buttonStyle(NightButton(kind: .primary, fullWidth: true)).disabled(page == nil).accessibilityIdentifier(GitHubID.openNew)
                }
            }
        case .have:
            let mine = GitHubWish.read(typed, login: login)
            bar { Button(mine.map { "Use \($0)" } ?? "Use this one") { if let mine { check(mine) } }.buttonStyle(NightButton(kind: .primary, fullWidth: true)).disabled(mine == nil).accessibilityIdentifier(GitHubID.useThis) }
        }
    }
    /// The first name GitHub does not show as taken. One that is hidden from us GitHub's own page refuses.
    private func suggest(_ w: GitHubWish) {
        name = w.name
        Task {
            for n in 1...9 {
                let one = n == 1 ? w.name : "\(w.name)-\(n)"
                if await !model.sees(login + "/" + one) { if name == w.name { name = one }; return }
            }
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
            words((atGitHub.isEmpty ? "" : "\u{201C}\(atGitHub)\u{201D} is the name of our apps there. ") + "Signing in tells them who you are. GitHub\u{2019}s page also says \u{201C}Act on your behalf\u{201D}: that counts only in the places you let them into, and you choose those after this.")
        case .failed(let why):
            Label { Text(why.words).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                .font(.title3.weight(.semibold)).accessibilityIdentifier(GitHubID.trouble)
            if why != .notReady {
                if why != .denied { words("Nothing was changed.") }
                Button(why == .expired || why == .denied ? "Get a new code" : "Try again") { model.start() }.buttonStyle(NightButton(kind: .primary)).accessibilityIdentifier(GitHubID.again)
            }
        case .done:
            Label { Text(login.isEmpty ? "You are signed in" : "You are signed in as \(login)").fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "checkmark.circle.fill").foregroundStyle(Night.ok) }
                .font(.title3.weight(.semibold)).accessibilityIdentifier(GitHubID.done)
            if model.letIn == false {
                Text(wanted.map { model.reach.isEmpty ? "Now let our apps into \($0), and into nothing else." : "Now let our apps into \($0)." } ?? "GitHub has one more page: it asks what our apps may use.").font(.headline).fixedSize(horizontal: false, vertical: true)
                steps(lastSteps)
                if let idle { words(idle) }
                if model.missing?.ticked == false, let wanted { words("Is \(wanted.split(separator: "/").last ?? "") not in GitHub\u{2019}s list? Then it is not made yet, or it has another name. Tap \u{201C}Choose another place\u{201D}.") }
                if case .account = model.missing { words("\u{201C}Install\u{201D} is GitHub\u{2019}s word for letting an app in. It installs nothing on this \(AccountsModel.device).") }
                if case .account(let who, false, _, _) = model.missing { words("If \(who) is not yours, GitHub asks its owner first. That can take a while.") }
                if let s = model.silent {
                    Label { words(s.words + " This goes on by itself.") } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                        .accessibilityElement(children: .combine).accessibilityIdentifier(GitHubID.trouble)
                }
                else { HStack(spacing: 10) { ProgressView(); words("Waiting for GitHub. This goes on by itself. You can also do it later.") } }
                ForEach(others, id: \.self) { o in Button("Use \(o) instead") { take(o) }.buttonStyle(.plain).font(.body).foregroundStyle(Night.accentText).frame(minHeight: 44) }
                if wish != nil { Button("Choose another place") { again = true; stage = .ask }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.another) }
            } else if let t = model.tooMuchWords(wish?.inUse ?? []), let page = model.tooMuch?.page {
                Label { Text(t).fixedSize(horizontal: false, vertical: true) } icon: { Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(Night.warn) }
                    .font(.body).accessibilityElement(children: .combine).accessibilityIdentifier(GitHubID.tooMuch)
                Button("Change it at GitHub") { model.watch(); openURL(page) }.buttonStyle(NightButton()).accessibilityIdentifier(GitHubID.narrow)
            } else if model.letIn == nil {
                words(model.silent?.words ?? "Looking at your account\u{2026}")
            }
        }
    }
    /// The one repo the page at GitHub is about.
    private var wanted: String? {
        switch model.missing { case .repo(let r, _), .account(_, _, let r?, _): return r; default: return nil }
    }
    /// What our apps can get into on that same page and this app has no use for: ticked by mistake, or the place the new one takes over from.
    private var idle: String? {
        guard let wish, let wanted, let owner = wanted.split(separator: "/").first, let there = model.reach.first(where: { $0.account.caseInsensitiveCompare(owner) == .orderedSame }) else { return nil }
        func same(_ a: String, _ b: String) -> Bool { a.caseInsensitiveCompare(b) == .orderedSame }
        let l = there.repos.map(\.name).filter { n in !same(n, wanted) && (wish.leaves.map { same($0, n) } == true || !wish.inUse.contains { same($0, n) }) }
        guard !l.isEmpty else { return nil }
        return "Our apps can get into \(ListFormatter.localizedString(byJoining: l)) now, and this app does not need \(l.count == 1 ? "it" : "them")\(l.count == 1 && wish.leaves.map { same($0, l[0]) } == true ? " after this" : ""). You can take \(l.count == 1 ? "it" : "them") off the list on the same page."
    }
    /// They let us into another one of that account: perhaps the new one got another name at GitHub.
    private var others: [String] {
        guard wish != nil, case .repo(let r, _) = model.missing, let owner = r.split(separator: "/").first,
              let there = model.reach.first(where: { $0.account.caseInsensitiveCompare(owner) == .orderedSame }) else { return [] }
        let may = there.repos.filter { $0.mayWrite != false }.map(\.name).filter { !before.contains($0) }
        return may.count <= 3 ? may : []
    }
    /// GitHub's own words for what to press there.
    private var lastSteps: [String] {
        let install = "Press the green \u{201C}Install\u{201D}, then come back here."
        let only = "Press \u{201C}Only select repositories\u{201D}. GitHub begins with the other choice; our apps need just one."
        switch model.missing {
        case .repo(let r, _): return ["Tap \u{201C}Open GitHub\u{201D}.", "Under \u{201C}Repository access\u{201D}, choose \(r) from \u{201C}Select repositories\u{201D}.", "Press \u{201C}Save\u{201D}, then come back here."]
        case .account(let who, _, let repo?, _) where model.missing?.ticked == true:
            return ["Tap \u{201C}Open GitHub\u{201D}. It opens the page for \(who).", "Under \u{201C}Only select repositories\u{201D}, check that \(repo) is ticked, and nothing else.", install]
        case .account(let who, _, let repo?, _): return ["Tap \u{201C}Open GitHub\u{201D}. It opens the page for \(who).", only, "Open \u{201C}Select repositories\u{201D} and tick \(repo).", install]
        default: return ["Tap \u{201C}Open GitHub\u{201D}.", only, "Open \u{201C}Select repositories\u{201D} and tick the one you want them to use.", install]
        }
    }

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
    public static let choose = "github.choose", makeNew = "github.makeNew", useMine = "github.useMine", newName = "github.newName", haveName = "github.haveName", openNew = "github.openNew", created = "github.created"
    public static let useThis = "github.useThis", back = "github.back", another = "github.another", tooMuch = "github.tooMuch", narrow = "github.narrow"
}
