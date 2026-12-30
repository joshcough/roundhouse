import Foundation
import Observation

/// What the apps are called at GitHub. All three are public: the client id is no secret, and there is none to keep (the
/// sign-in with a code needs no other).
public struct GitHubApp: Equatable, Sendable {
    public var clientID: String
    /// Its page: github.com/apps/<slug>.
    public var slug: String
    /// The name GitHub shows when it asks the person.
    public var name: String
    public init(clientID: String, slug: String, name: String) { self.clientID = clientID; self.slug = slug; self.name = name }

    /// The Info.plist key with a dictionary of `clientID`, `slug` and `name`. The build writes it, so no source names the app.
    public static let infoKey = "AccountsGitHubApp"
    /// nil: this build was made before the app was registered at GitHub.
    public static func ofThisApp(_ bundle: Bundle = .main) -> GitHubApp? { read(bundle.object(forInfoDictionaryKey: infoKey)) }
    static func read(_ info: Any?) -> GitHubApp? {
        guard let d = info as? [String: String], let id = d["clientID"], let slug = d["slug"], let name = d["name"] else { return nil }
        let a = GitHubApp(clientID: id, slug: slug, name: name)
        return a.isReady ? a : nil
    }
    /// A build variable that was never filled in is no client id.
    var isReady: Bool { !clientID.isEmpty && !clientID.contains("$(") && !slug.isEmpty }
    /// GitHub's page on which the person lets the apps in, and later adds a repo.
    public var reposPage: URL { URL(string: "https://github.com/apps/\(slug.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? "")/installations/new")! }
    /// The same page for one account (its id at GitHub), so the person need not choose it. `repo`: only that one is ticked. nil: GitHub begins
    /// with all of them, so the person has to be told to press "Only select repositories" (`Missing.ticked` says which it is).
    func page(for account: Int?, repo: Int? = nil) -> URL {
        guard let account else { return reposPage }
        return URL(string: reposPage.absoluteString + "/permissions?suggested_target_id=\(account)" + (repo.map { "&repository_ids%5B%5D=\($0)" } ?? ""))!
    }
}

/// GitHub's pages for things only the person can do there.
public enum GitHubPages {
    /// Where the person puts in the code.
    public static let code = URL(string: "https://github.com/login/device")!
    /// The list with "Revoke".
    public static let signIns = URL(string: "https://github.com/settings/apps/authorizations")!
    /// The tokens the person made: one with chosen repos, and the older kind.
    public static let tokens = URL(string: "https://github.com/settings/personal-access-tokens")!
    public static let oldTokens = URL(string: "https://github.com/settings/tokens")!
    public static let newAccount = URL(string: "https://github.com/signup")!
    /// GitHub's own page for a new repo, filled in: the person looks at it and presses "Create repository" there. No app makes one.
    public static func newRepo(owner: String, name: String, about: String, isPrivate: Bool) -> URL {
        var plain = CharacterSet.alphanumerics; plain.insert(charactersIn: "-._~")
        let q = [("owner", owner), ("name", name), ("description", about), ("visibility", isPrivate ? "private" : "public")].filter { !$0.1.isEmpty }
        return URL(string: "https://github.com/new?" + q.map { $0.0 + "=" + ($0.1.addingPercentEncoding(withAllowedCharacters: plain) ?? "") }.joined(separator: "&"))!
    }
}

/// Why GitHub gave nothing. Made from GitHub's one-word reason or the status: never its own sentences, which can repeat what was sent.
public enum GitHubTrouble: Error, Equatable, Sendable, LocalizedError {
    /// The person pressed Cancel at GitHub.
    case denied
    /// Nobody put the code in within its time.
    case expired
    /// This app is not registered at GitHub yet, or signing in with a code is off there: nothing the person did.
    case notReady
    case offline
    case notSignedIn
    /// The sign-in is over: not used for six months, or ended at GitHub.
    case signInAgain
    /// GitHub refused the token the person pasted.
    case tokenRefused
    /// GitHub has a bad moment, or wants fewer questions.
    case busy
    case odd(Int)
    /// The answer came and could not be kept.
    case notSaved

    public var errorDescription: String? {
        switch self {
        case .denied: return "You said no at GitHub, so nothing was connected."
        case .expired: return "The code ran out. A code works for 15 minutes."
        case .notReady: return "Signing in to GitHub is not ready in this version of the app. An update brings it."
        case .offline: return "GitHub cannot be reached. Is this device online?"
        case .notSignedIn: return "Not signed in to GitHub."
        case .signInAgain: return "GitHub asks you to sign in again."
        case .tokenRefused: return "GitHub refused the token you pasted. It may have run out."
        case .busy: return "GitHub is busy right now. Try again in a minute."
        case .odd(let s): return "GitHub answered in a way this app does not know (\(s)). Try again."
        case .notSaved: return "GitHub said yes, but it could not be saved on this device. Try again."
        }
    }
}

/// The way to GitHub, the clock and the waiting, so a test can play all three.
struct GitHubWire: Sendable {
    /// Status and body. It throws when nothing answered.
    var send: @Sendable (URLRequest) async throws -> (Int, Data) = { r in
        let (d, a) = try await GitHubWire.session.data(for: r)
        return ((a as? HTTPURLResponse)?.statusCode ?? 0, d)
    }
    var now: @Sendable () -> Date = { Date() }
    var sleep: @Sendable (TimeInterval) async throws -> Void = { try await Task.sleep(nanoseconds: UInt64($0 * 1_000_000_000)) }

    static let session: URLSession = {
        let c = PrivateWeb.configuration()
        c.timeoutIntervalForRequest = 20
        return URLSession(configuration: c)
    }()

    /// A question of the sign-in. What is sent goes in the body: an address can end up in a log.
    func ask<T: Decodable & Sendable>(_ path: String, _ values: [String: String], _ type: T.Type) async throws -> T {
        var r = URLRequest(url: URL(string: "https://github.com/login/" + path)!)
        r.httpMethod = "POST"
        r.setValue("application/json", forHTTPHeaderField: "Accept")
        r.setValue("application/x-www-form-urlencoded", forHTTPHeaderField: "Content-Type")
        var plain = CharacterSet.alphanumerics; plain.insert(charactersIn: "-._~")
        r.httpBody = Data(values.sorted { $0.key < $1.key }.map { $0.key + "=" + ($0.value.addingPercentEncoding(withAllowedCharacters: plain) ?? "") }.joined(separator: "&").utf8)
        let (status, data) = try await reach(r)
        if let no = try? JSONDecoder().decode(Refusal.self, from: data) { throw Refused(why: no.error, interval: no.interval) }   // GitHub says no with a 200 too
        guard status == 200, let v = try? JSONDecoder().decode(type, from: data) else { throw Self.trouble(status) }
        return v
    }
    private struct Refusal: Decodable { let error: String; let interval: Double? }
    struct Refused: Error { let why: String; let interval: Double? }

    func get<T: Decodable & Sendable>(_ path: String, _ token: Secret, _ type: T.Type) async throws -> T {
        var r = URLRequest(url: URL(string: "https://api.github.com/" + path)!)
        r.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept")
        r.setValue("Bearer " + token.reveal(), forHTTPHeaderField: "Authorization")
        let (status, data) = try await reach(r)
        if status == 401 { throw GitHubTrouble.tokenRefused }
        guard status == 200, let v = try? JSONDecoder().decode(type, from: data) else { throw Self.trouble(status) }
        return v
    }
    private func reach(_ r: URLRequest) async throws -> (Int, Data) {
        do { return try await send(r) }
        catch { if Task.isCancelled { throw CancellationError() }; throw GitHubTrouble.offline }   // never the system's error: it carries the request
    }
    private static func trouble(_ status: Int) -> GitHubTrouble { status == 403 || status == 429 || status >= 500 ? .busy : .odd(status) }
}

/// GitHub's answer when it gives a token.
private struct Granted: Decodable {
    let access_token: Secret
    let expires_in: Double?
    let refresh_token: Secret?
    let refresh_token_expires_in: Double?
    func account(_ login: String, now: Date) -> GitHubAccount {
        GitHubAccount(login: login, kind: .app, token: access_token, tokenEnds: expires_in.map { now + $0 }, refresh: refresh_token, refreshEnds: refresh_token_expires_in.map { now + $0 })
    }
}

extension GitHubAccount {
    /// Signed in once, and only a new sign-in helps now. The name stays, so the page can say whose it was.
    func isOver(_ now: Date) -> Bool {
        guard kind == .app, let ends = tokenEnds, ends <= now else { return false }
        return refresh == nil || refreshEnds.map { $0 <= now } == true
    }
    mutating func end() { refresh = nil; refreshEnds = nil; tokenEnds = .distantPast }
}

// MARK: the token

extension Accounts {
    /// The token for a call to GitHub. Ask for it before every call and never keep it: a renewal in another app ends the old
    /// one at once. When GitHub answers a call with 401, ask again with `refused:` and do the call once more; only if this
    /// throws is the person needed.
    public func githubToken(refused: Secret? = nil) async throws -> Secret {
        guard use(.github), let a = try stored() else { throw GitHubTrouble.notSignedIn }
        if a.kind == .pasted {
            if a.token == refused { refusedToken = refused; throw GitHubTrouble.tokenRefused }
            return a.token
        }
        // five minutes before the end, so a call begun now is still answered
        if a.token != refused, a.tokenEnds.map({ $0 > gitHubWire.now() + 300 }) ?? true { return a.token }
        if let r = renewing { return try await r.value }
        let t = Task { try await self.renew(a, refused: a.token == refused) }
        renewing = t
        defer { renewing = nil }
        return try await t.value
    }

    private func stored() throws -> GitHubAccount? {
        let a = try load(.github, GitHubAccount.self)
        if github != a { github = a }
        return a
    }

    /// Two apps may do this in the same second, and a refresh token works once: the loser waits for what the winner writes.
    private func renew(_ a: GitHubAccount, refused: Bool) async throws -> Secret {
        let now = gitHubWire.now(), alive = !refused && a.tokenEnds.map { $0 > now } ?? true
        guard let refresh = a.refresh, a.refreshEnds.map({ $0 > now }) ?? true else {
            if alive { return a.token }
            try over(a); throw GitHubTrouble.signInAgain
        }
        guard let app = gitHubApp, app.isReady else { if alive { return a.token }; throw GitHubTrouble.notReady }
        let new: Granted
        let held = KeepAwake(); defer { held.end() }   // an app put to sleep between GitHub's answer and the keychain would lose the sign-in
        do { new = try await gitHubWire.ask("oauth/access_token", ["client_id": app.clientID, "grant_type": "refresh_token", "refresh_token": refresh.reveal()], Granted.self) }
        catch let no as GitHubWire.Refused {
            // GitHub does not list its reasons here ("bad_refresh_token" is the one it gives): only one about the token ends the sign-in
            guard no.why == "access_denied" || no.why.contains("_token") || no.why == "invalid_grant" else {
                if alive { return a.token }
                throw ["incorrect_client_credentials", "device_flow_disabled", "Not Found"].contains(no.why) ? GitHubTrouble.notReady : .busy
            }
            for i in 0..<8 {
                if i > 0 { try await gitHubWire.sleep(0.5) }
                guard let there = try stored() else { throw GitHubTrouble.notSignedIn }
                if there.token != a.token { return there.token }
            }
            try over(a)
            throw GitHubTrouble.signInAgain
        } catch { if alive { return a.token }; throw error }

        // Not readable at this moment is not "signed out": the old refresh token is used up, so the new one must be kept.
        let kept: GitHubAccount?
        do { kept = try load(.github, GitHubAccount.self) } catch { kept = a }
        guard let there = kept else { throw GitHubTrouble.notSignedIn }   // signed out in another app meanwhile
        if there.token != a.token { github = there; return there.token }                                         // signed in anew there
        let next = new.account(there.login, now: gitHubWire.now())
        try await keep(next)
        return next.token
    }
    private func over(_ a: GitHubAccount) throws {
        guard var there = try stored(), there.token == a.token, !there.isOver(gitHubWire.now()) || there.refresh != nil else { return }
        there.end()
        try putGitHub(there)
    }
    /// The old token is dead by now, so this one must be kept: a keychain with a bad moment gets three tries.
    private func keep(_ a: GitHubAccount) async throws {
        for i in 0..<3 {
            if i > 0 { try await gitHubWire.sleep(0.3) }
            if (try? putGitHub(a)) != nil { return }
        }
        throw GitHubTrouble.notSaved
    }
    fileprivate func signedIn(_ g: Granted) async throws { refusedToken = nil; try await keep(g.account("", now: gitHubWire.now())); settleOld(.github) }
    fileprivate func name(_ login: String, for token: Secret) { if var a = try? stored(), a.token == token, a.login != login { a.login = login; try? putGitHub(a) } }
}

/// The system lets the app finish when it goes to the background.
private final class KeepAwake: @unchecked Sendable {
    private let done = DispatchSemaphore(value: 0)
    init() {
        #if os(iOS)
        let done = done
        ProcessInfo.processInfo.performExpiringActivity(withReason: "sign-in") { expired in if expired { done.signal() } else { done.wait() } }
        #endif
    }
    func end() { done.signal() }
}

// MARK: signing in

/// The GitHub card's knowledge, and the sign-in with a code: the app shows a code, the person puts it in at GitHub, and the
/// token comes here by itself. No password and no token is ever typed in an app.
@MainActor @Observable
public final class GitHubSignIn {
    public enum Step: Equatable, Sendable {
        case none
        /// Getting a code.
        case asking
        /// The code to put in at GitHub, until `ends`.
        case code(String, URL, ends: Date)
        case failed(GitHubTrouble)
        case done
    }
    /// Where a sign-in is.
    public private(set) var step = Step.none
    /// Whether the apps are let in at GitHub where this app wants to be (`place`), once asked. false: `missing` says what is left.
    public private(set) var letIn: Bool?
    public private(set) var missing: Missing?

    /// Where at GitHub this app has to get in.
    public enum Place: Equatable, Sendable {
        /// Any account will do.
        case anywhere
        /// One repo, and the person has not said which yet.
        case unchosen
        /// This one, as owner/name.
        case repo(String)
    }
    /// What only the person can do, on a page of GitHub's.
    public enum Missing: Equatable, Sendable {
        /// To say which repo it is to be. No page of GitHub's helps with that.
        case choice
        /// The apps are not let into this account. `own`: it is the person's; else an organization's or somebody else's. `repo`: the one that is wanted there.
        case account(String, own: Bool, repo: String?, page: URL)
        /// They are let into the account, but not into this repo.
        case repo(String, page: URL)
        public var page: URL? { switch self { case .choice: return nil; case .account(_, _, _, let p), .repo(_, let p): return p } }
        /// GitHub's page has that repo ticked already. It can only when GitHub shows us the repo: a private one stays unseen until we are let in.
        public var ticked: Bool { page?.absoluteString.contains("repository_ids") == true }
    }
    /// Set it before `look()`; another place makes the last answer void.
    @ObservationIgnored public var place = Place.anywhere { didSet { if place != oldValue { letIn = nil; missing = nil } } }
    /// Where the apps are let in, as last seen: an account, and which of its repos.
    public struct Reach: Equatable, Sendable {
        public struct Repo: Equatable, Sendable {
            public var name: String
            /// nil: GitHub did not say.
            public var isPrivate: Bool?
            public var mayWrite: Bool?
            public init(name: String, isPrivate: Bool? = nil, mayWrite: Bool? = nil) { self.name = name; self.isPrivate = isPrivate; self.mayWrite = mayWrite }
        }
        public var account: String
        /// "All repositories" was pressed there, so `repos` is empty.
        public var everywhere: Bool
        public var repos: [Repo]
        /// Where the person changes it.
        public var page: URL
    }
    public private(set) var reach: [Reach] = []
    /// The sheet asks for another place just now: what this app uses is as it was, whatever `letIn` says of the new one.
    public var aside = false
    /// The apps are let into every repo of the account this app's place is in: one would be enough.
    public var tooMuch: Reach? {
        guard letIn == true, case .repo(let r) = place, let owner = r.split(separator: "/").first else { return nil }
        return reach.first { $0.everywhere && $0.account.caseInsensitiveCompare(owner) == .orderedSame }
    }
    /// The account could not be looked at just now: what is here stays.
    public private(set) var silent: GitHubTrouble?

    public let accounts: Accounts
    @ObservationIgnored private var run: Task<Void, Never>?
    @ObservationIgnored private var looking: (at: Place, run: Task<Void, Never>)?
    @ObservationIgnored private var waiting: Task<Void, Never>?

    public init(_ accounts: Accounts) { self.accounts = accounts }

    /// What the card shows.
    public enum Card: Equatable, Sendable {
        /// Nothing here, and this build cannot sign in.
        case notReady
        case out
        /// Signed in with a code. The name is empty until GitHub was asked.
        case signedIn(String)
        /// It was signed in and GitHub wants the person again.
        case over(String)
        /// A token the person made. `everywhere`: the older kind, which reaches every repo of theirs.
        case pasted(String, refused: Bool, everywhere: Bool)
    }
    public var card: Card {
        guard let a = accounts.github else { return canSignIn ? .out : .notReady }
        if a.kind == .pasted { return .pasted(a.login, refused: accounts.refusedToken == a.token, everywhere: a.token.reveal().hasPrefix("ghp_")) }
        return a.isOver(accounts.gitHubWire.now()) ? .over(a.login) : .signedIn(a.login)
    }
    public var canSignIn: Bool { accounts.gitHubApp?.isReady == true }

    /// Gets a code and waits until the person has put it in. A second call while one runs begins anew.
    public func start() {
        run?.cancel()
        guard let app = accounts.gitHubApp, app.isReady else { step = .failed(.notReady); return }
        step = .asking; letIn = nil; missing = nil
        run = Task { [weak self] in
            let end = await self?.signIn(app)
            guard let self, !Task.isCancelled, let end else { return }
            self.step = end
            if end == .done { await self.look() }
        }
    }
    /// The person closed the sheet: the code is forgotten here and runs out at GitHub.
    public func stop() { run?.cancel(); run = nil; step = .none }

    private struct Code: Decodable { let device_code: Secret; let user_code: String; let verification_uri: String?; let expires_in: Double?; let interval: Double? }

    private func signIn(_ app: GitHubApp) async -> Step? {
        let wire = accounts.gitHubWire
        let held = KeepAwake(); defer { held.end() }      // the person is in the browser: the answer is fetched there as long as the system allows
        do {
            // offline_access: a token that ends and renews itself, however the app is set at GitHub
            let c = try await wire.ask("device/code", ["client_id": app.clientID, "scope": "offline_access"], Code.self)
            if Task.isCancelled { return nil }
            let ends = wire.now() + (c.expires_in ?? 900)
            var page = GitHubPages.code
            if let u = c.verification_uri.flatMap(URL.init(string:)), u.scheme == "https", u.host == "github.com" { page = u }
            step = .code(c.user_code, page, ends: ends)
            var pause = max(c.interval ?? 5, 1)
            while true {
                try await wire.sleep(pause)
                guard wire.now() < ends else { return .failed(.expired) }
                do {
                    let g = try await wire.ask("oauth/access_token", ["client_id": app.clientID, "device_code": c.device_code.reveal(), "grant_type": "urn:ietf:params:oauth:grant-type:device_code"], Granted.self)
                    if Task.isCancelled { return nil }
                    try await accounts.signedIn(g)
                    return .done
                } catch let no as GitHubWire.Refused {
                    switch no.why {
                    case "authorization_pending": break
                    case "slow_down": pause = max(no.interval ?? 0, pause + 5)
                    default: throw no
                    }
                } catch GitHubTrouble.offline { }      // the person is in the browser and the app sleeps, or the Wi-Fi blinks: the code still counts
                catch GitHubTrouble.busy { pause += 5 }
            }
        } catch let no as GitHubWire.Refused {
            switch no.why {
            case "access_denied": return .failed(.denied)
            case "expired_token", "incorrect_device_code", "bad_verification_code": return .failed(.expired)
            default: return .failed(.notReady)          // the client id or the app's own settings at GitHub
            }
        } catch let t as GitHubTrouble { return .failed(t) }
        catch { return Task.isCancelled ? nil : .failed(.notSaved) }
    }

    /// Asks GitHub whose account this is and whether the apps are let in. Call it when the card appears and when the app
    /// comes back to the front. It never costs the person their sign-in: with no answer everything stays.
    public func look() async {
        while let l = looking {
            await l.run.value
            if looking?.run == l.run { looking = nil }     // whoever wakes first: a finished look never holds up one at another place
            if l.at == place { return }
        }
        let t = Task { await self.lookNow() }
        looking = (place, t)
        await t.value
        if looking?.run == t { looking = nil }
    }
    private func lookNow() async {
        guard let a = accounts.github, a.kind == .pasted || !a.isOver(accounts.gitHubWire.now()) else { return }
        let at = place
        do {
            let (who, token) = try await get("user", Who.self)
            accounts.name(who.login, for: token)
            let (m, seen) = a.kind == .app ? try await lack(at, who) : (nil, [])
            guard at == place else { return }
            reach = seen; missing = m; letIn = a.kind == .app ? m == nil : nil
            silent = nil
            if accounts.refusedToken == token { accounts.refusedToken = nil }
        } catch let t as GitHubTrouble { silent = [.signInAgain, .tokenRefused, .notSignedIn].contains(t) ? nil : t }   // those three the card says itself
        catch {}
    }

    private struct Who: Decodable { let login: String; let id: Int? }
    private struct Thing: Decodable { let id: Int }
    private struct Installation: Decodable { let id: Int; let account: Who?; let repository_selection: String?; let html_url: String?; let suspended_at: String? }
    private struct Installations: Decodable { let total_count: Int; let installations: [Installation] }
    private struct Repos: Decodable {
        struct One: Decodable { struct May: Decodable { let push: Bool? }; let full_name: String; let `private`: Bool?; let permissions: May? }
        let total_count: Int; let repositories: [One]
    }

    /// What the person has to do before the apps can work at `at` (nil: nothing), and where they are let in already.
    private func lack(_ at: Place, _ who: Who) async throws -> (Missing?, [Reach]) {
        guard let app = accounts.gitHubApp else { return (nil, []) }
        var all: [Installation] = []
        for page in 1...20 {
            let i = try await get("user/installations?per_page=100&page=\(page)", Installations.self).0
            all += i.installations
            if i.total_count == 0 || i.installations.isEmpty || all.count >= i.total_count { break }
        }
        func same(_ a: String, _ b: String) -> Bool { a.caseInsensitiveCompare(b) == .orderedSame }
        var repo: String?, owner = who.login
        if case .repo(let r) = at { repo = r; owner = r.split(separator: "/").first.map(String.init) ?? who.login }
        var seen: [Reach] = []
        for i in all where i.suspended_at == nil {
            let everywhere = i.repository_selection != "selected", account = i.account?.login ?? ""
            let wanted = at != .anywhere      // a list costs questions, and only an app with one place says what is in it
            seen.append(Reach(account: account, everywhere: everywhere, repos: everywhere || !wanted ? [] : try await repos(of: i.id), page: settings(i, app)))
        }
        switch at {
        // which repo it is to be, GitHub's page asks
        case .anywhere: return (all.isEmpty ? .account(who.login, own: true, repo: nil, page: app.page(for: who.id)) : nil, seen)
        case .unchosen: return (.choice, seen)
        case .repo: break
        }
        let own = same(owner, who.login)
        guard let there = all.first(where: { same($0.account?.login ?? "", owner) }) else {
            // both ids only aim GitHub's page: without them it asks one question more
            let account = own ? who.id : try? await get("users/" + owner, Thing.self).0.id
            var wanted: Int?
            if let repo { wanted = try? await get("repos/" + repo, Thing.self).0.id }
            return (.account(owner, own: own, repo: repo, page: app.page(for: account, repo: wanted)), seen)
        }
        if there.suspended_at != nil { return (.account(owner, own: own, repo: repo, page: settings(there, app)), seen) }
        guard let repo, there.repository_selection == "selected" else { return (nil, seen) }
        if seen.contains(where: { same($0.account, owner) && $0.repos.contains { same($0.name, repo) } }) { return (nil, seen) }
        return (.repo(repo, page: settings(there, app)), seen)
    }
    private func settings(_ i: Installation, _ app: GitHubApp) -> URL {
        i.html_url.flatMap(URL.init(string:)).flatMap { $0.scheme == "https" && $0.host == "github.com" ? $0 : nil } ?? app.page(for: i.account?.id)
    }
    private func repos(of installation: Int) async throws -> [Reach.Repo] {
        var out: [Reach.Repo] = []
        for page in 1...50 {
            let r = try await get("user/installations/\(installation)/repositories?per_page=100&page=\(page)", Repos.self).0
            out += r.repositories.map { Reach.Repo(name: $0.full_name, isPrivate: $0.private, mayWrite: $0.permissions?.push) }
            if r.repositories.isEmpty || out.count >= r.total_count { break }
        }
        return out
    }
    private struct Listed: Decodable { let full_name: String; let `private`: Bool? }
    /// What the person can pick from: the repos the apps are let into, then the public ones of their own. A private one that nobody let us into is
    /// not in it: GitHub does not show it to us.
    public func pickable() async -> [Reach.Repo] {
        var out = reach.flatMap(\.repos).filter { $0.mayWrite != false }
        let everywhere = reach.contains { $0.everywhere }
        guard let login = accounts.github?.login, !login.isEmpty else { return out }
        let more = (try? await get(everywhere ? "user/repos?affiliation=owner&sort=pushed&per_page=100" : "users/\(login)/repos?type=owner&sort=pushed&per_page=100", [Listed].self).0) ?? []
        for m in more where !out.contains(where: { $0.name.caseInsensitiveCompare(m.full_name) == .orderedSame }) { out.append(.init(name: m.full_name, isPrivate: m.private)) }
        return out
    }
    /// Is this repo there, as far as GitHub shows us? A private one nobody let us into looks the same as none.
    public func sees(_ repo: String) async -> Bool { (try? await get("repos/" + repo, Thing.self)) != nil }

    /// The person is at GitHub's page, or about to be: looks every few seconds until the apps are let in, for 20 minutes at most. It
    /// needs no window in front (on a Mac an app does not hear of the person's return). Calling it again starts the 20 minutes anew.
    public func wait() {
        waiting?.cancel()
        let wire = accounts.gitHubWire, end = wire.now() + 1200
        waiting = Task { [weak self] in
            while !Task.isCancelled, wire.now() < end, let self, self.letIn != true, case .signedIn = self.card {
                await self.look()
                if self.letIn == true || self.missing == .choice { return }      // nothing at GitHub to wait for
                do { try await wire.sleep(5) } catch { return }
            }
        }
    }
    /// The person is changing at GitHub what the apps may use: looks for two minutes, so the page here follows.
    public func watch() {
        waiting?.cancel()
        let wire = accounts.gitHubWire, end = wire.now() + 120
        waiting = Task { [weak self] in
            while !Task.isCancelled, wire.now() < end, let self {
                do { try await wire.sleep(4) } catch { return }
                await self.look()
            }
        }
    }
    /// One question with the token, asked once more with a renewed one when GitHub refuses it.
    private func get<T: Decodable & Sendable>(_ path: String, _ type: T.Type) async throws -> (T, Secret) {
        let t = try await accounts.githubToken()
        do { return (try await accounts.gitHubWire.get(path, t, type), t) }
        catch GitHubTrouble.tokenRefused {
            let n = try await accounts.githubToken(refused: t)
            return (try await accounts.gitHubWire.get(path, n, type), n)
        }
    }

    /// Out of every app of the team on this device. GitHub's own list keeps the sign-in until the person ends it there.
    public func signOut() throws { stop(); waiting?.cancel(); try accounts.signOutGitHub(); letIn = nil; missing = nil; reach = []; silent = nil }
}
