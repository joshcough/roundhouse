import XCTest
@testable import Accounts

/// Plays GitHub: codes the person answers, tokens that end, refresh tokens that work once. No test reaches the real one.
private final class FakeGitHub: @unchecked Sendable {
    private let lock = NSLock()
    var time = Date(timeIntervalSince1970: 1_800_000_000)
    var slept: [TimeInterval] = []
    var asked: [String] = []
    /// What the next polls answer, by GitHub's word; when it is empty the person has said yes.
    var polls: [String] = []
    var codeError: String?
    var offline = false
    var refreshError: String?
    /// Who let the apps in, and into which repos (none named: all of theirs).
    var letIn: [String: [String]] = ["someone": []]
    let ids = ["someone": 7, "Some-Club": 8], repoIDs = ["Some-Club/songs": 80, "someone/tunes": 70]
    var login = "someone"
    var goodTokens: Set<String> = [], goodRefresh: Set<String> = []
    private var n = 0
    /// Both renewals of a race arrive before one is answered; the loser is answered first.
    var race = 0
    private var arrived: [CheckedContinuation<Void, Never>] = []
    var onSleep: (() -> Void)?

    var wire: GitHubWire {
        var w = GitHubWire()
        w.send = { [self] r in try await answer(r) }
        w.now = { [self] in lock.withLock { time } }
        w.sleep = { [self] s in
            lock.withLock { time += s; slept.append(s) }
            onSleep?()
            await Task.yield(); try Task.checkCancellation()
        }
        return w
    }
    func give(refresh: Bool = true) -> [String: Any] {
        n += 1
        goodTokens.insert("ghu_secret\(n)"); if refresh { goodRefresh.insert("ghr_secret\(n)") }
        return ["access_token": "ghu_secret\(n)", "expires_in": 28800, "refresh_token": "ghr_secret\(n)", "refresh_token_expires_in": 15897600, "scope": "", "token_type": "bearer"]
    }
    private func answer(_ r: URLRequest) async throws -> (Int, Data) {
        let path = r.url!.path, body = r.httpBody.map { String(decoding: $0, as: UTF8.self) } ?? ""
        XCTAssertNil(r.url!.query?.range(of: "secret"), "nothing secret in an address")
        lock.withLock { asked.append(path + (body.contains("refresh_token=") ? " renew" : "")) }
        if offline { throw URLError(.notConnectedToInternet, userInfo: ["request": body + (r.value(forHTTPHeaderField: "Authorization") ?? "")]) }
        func json(_ o: [String: Any], _ s: Int = 200) -> (Int, Data) { (s, try! JSONSerialization.data(withJSONObject: o)) }
        func no(_ why: String, _ more: [String: Any] = [:]) -> (Int, Data) { json(["error": why, "error_description": "you sent \(body)"].merging(more) { $1 }) }
        switch path {
        case "/login/device/code":
            XCTAssertTrue(body.contains("client_id=id1"))
            if let e = codeError { return no(e) }
            return json(["device_code": "dev-secret", "user_code": "WDJB-MJHT", "verification_uri": "https://github.com/login/device", "expires_in": 900, "interval": 5])
        case "/login/oauth/access_token" where body.contains("grant_type=refresh_token"):
            XCTAssertFalse(body.contains("client_secret"))
            let sent = String(body.components(separatedBy: "refresh_token=").last!.prefix { $0 != "&" })
            let won = lock.withLock { goodRefresh.remove(sent) != nil }
            if race > 0 {
                await withCheckedContinuation { c in
                    let all: [CheckedContinuation<Void, Never>] = lock.withLock { arrived.append(c); race -= 1; if race == 0 { defer { arrived = [] }; return arrived }; return [] }
                    all.forEach { $0.resume() }
                }
                if won { try? await Task.sleep(nanoseconds: 60_000_000) }
            }
            if let e = refreshError { return no(e) }
            guard won else { return no("bad_refresh_token") }
            return lock.withLock { goodTokens = []; return json(give()) }
        case "/login/oauth/access_token":
            XCTAssertTrue(body.contains("device_code=dev-secret"))
            if let p = lock.withLock({ polls.isEmpty ? nil : polls.removeFirst() }) { return no(p, p == "slow_down" ? ["interval": 12] : [:]) }
            return lock.withLock { json(give()) }
        case "/user", "/user/installations":
            let t = r.value(forHTTPHeaderField: "Authorization")!.replacingOccurrences(of: "Bearer ", with: "")
            guard goodTokens.contains(t) else { return json(["message": "Bad credentials \(t)"], 401) }
            if path == "/user" { return json(["login": login, "id": ids[login] ?? 7]) }
            let all: [[String: Any]] = letIn.sorted { $0.key < $1.key }.map { who, repos in
                ["id": ids[who]! * 100, "account": ["login": who, "id": ids[who]!], "repository_selection": repos.isEmpty ? "all" : "selected", "html_url": "https://github.com/settings/installations/\(ids[who]! * 100)"]
            }
            return json(["total_count": all.count, "installations": all])
        case let p where p.hasPrefix("/user/installations/"):
            let who = ids.first { "\($0.value * 100)" == p.split(separator: "/")[2] }!.key, repos = letIn[who] ?? []
            return json(["total_count": repos.count, "repositories": repos.map { ["full_name": $0] }])
        case let p where p.hasPrefix("/users/"): return ids[r.url!.lastPathComponent].map { json(["id": $0]) } ?? json([:], 404)
        case let p where p.hasPrefix("/repos/"): return repoIDs[String(p.dropFirst(7))].map { json(["id": $0]) } ?? json([:], 404)
        default: XCTFail(path); return json([:], 404)
        }
    }
}

@MainActor
final class GitHubTests: XCTestCase {
    private var hub = FakeGitHub(), store = MemoryAccountsStore(), suites: [String] = []
    override func setUp() { hub = FakeGitHub(); store = MemoryAccountsStore() }
    override func tearDown() { suites.forEach { UserDefaults.standard.removePersistentDomain(forName: $0) } }

    private func app(_ name: String = "One", client: String? = "id1") -> Accounts {
        let n = "github-test-\(UUID().uuidString)"; suites.append(n)
        let a = Accounts(store: store, words: AppWords(app: name, suite: "Test"), defaults: UserDefaults(suiteName: n)!, notice: nil)
        a.gitHubWire = hub.wire
        a.gitHubApp = client.map { GitHubApp(clientID: $0, slug: "test-apps", name: "Test Apps") }
        return a
    }
    private func until(_ what: String = "", _ ok: () -> Bool) async { for _ in 0..<2000 where !ok() { try? await Task.sleep(nanoseconds: 1_000_000) }; XCTAssertTrue(ok(), what) }
    private func finish(_ s: GitHubSignIn) async { await until("the sign-in ends") { if case .failed = s.step { return true }; return s.step == .done } }
    private func signedIn(_ name: String = "One") async -> Accounts { let a = app(name), s = GitHubSignIn(a); s.start(); await finish(s); await until { a.github?.login == "someone" }; return a }
    private func late() { hub.time += 8 * 3600 }

    // MARK: signing in

    func testTheCodeShowsThenWaitingThenSignedIn() async throws {
        hub.polls = ["authorization_pending", "authorization_pending"]
        let a = app(), s = GitHubSignIn(a)
        XCTAssertEqual(s.card, .out)
        var seen: GitHubSignIn.Step?
        hub.onSleep = { DispatchQueue.main.sync { MainActor.assumeIsolated { seen = seen ?? s.step } } }
        s.start(); XCTAssertEqual(s.step, .asking)
        await finish(s)
        XCTAssertEqual(seen, .code("WDJB-MJHT", URL(string: "https://github.com/login/device")!, ends: Date(timeIntervalSince1970: 1_800_000_900)))
        XCTAssertEqual(hub.slept, [5, 5, 5])
        await until { s.card == .signedIn("someone") && s.letIn == true }
        XCTAssertEqual(a.github?.kind, .app); XCTAssertEqual(a.github?.refreshEnds, Date(timeIntervalSince1970: 1_800_000_015 + 15897600))
        let other = app("Two"); XCTAssertEqual(GitHubSignIn(other).card, .signedIn("someone"), "another app has it at once")
    }

    func testSlowDownWaitsLongerFromThenOn() async {
        hub.polls = ["slow_down", "authorization_pending"]
        let s = GitHubSignIn(app()); s.start(); await finish(s)
        XCTAssertEqual(hub.slept, [5, 12, 12]); XCTAssertEqual(s.step, .done)
    }

    func testDeniedAndExpiredChangeNothing() async throws {
        let a = app(); try a.savePastedGitHub(Secret("github_pat_secret"))
        let s = GitHubSignIn(a)
        hub.polls = ["authorization_pending", "access_denied"]; s.start(); await finish(s)
        XCTAssertEqual(s.step, .failed(.denied))
        hub.polls = ["expired_token"]; s.start(); await until { s.step == .failed(.expired) }
        hub.polls = Array(repeating: "authorization_pending", count: 500); s.start()
        await until { s.step == .asking || hub.polls.count < 499 }; await until { s.step == .failed(.expired) }
        XCTAssertGreaterThan(hub.polls.count, 300, "it stops by itself when the 15 minutes are over")
        XCTAssertEqual(a.github?.token.reveal(), "github_pat_secret")
    }

    func testClosingTheSheetForgetsTheCode() async throws {
        hub.polls = Array(repeating: "authorization_pending", count: 100_000)
        let a = app(), s = GitHubSignIn(a); s.start()
        await until { if case .code = s.step { return true }; return false }
        s.stop(); hub.polls = []
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(s.step, .none); XCTAssertNil(a.github)
    }

    func testABlinkOfTheNetworkKeepsTheCode() async {
        let s = GitHubSignIn(app()); var times = 0
        hub.onSleep = { [hub] in times += 1; hub.offline = times < 3 }
        s.start(); await finish(s)
        XCTAssertEqual(s.step, .done)
    }

    func testWithoutAClientIdNothingIsAskedAndAPastedTokenWorks() async throws {
        for id in [nil, "", "$(GITHUB_CLIENT)"] {
            let a = app(client: id), s = GitHubSignIn(a)
            XCTAssertEqual(s.card, .notReady); s.start(); XCTAssertEqual(s.step, .failed(.notReady))
            try a.savePastedGitHub(Secret("ghp_secret"))
            XCTAssertEqual(s.card, .pasted("", refused: false, everywhere: true))
            let t = try await a.githubToken(); XCTAssertEqual(t.reveal(), "ghp_secret")
            try a.signOutGitHub()
        }
        XCTAssertEqual(hub.asked, [])
        XCTAssertNil(GitHubApp.read(["clientID": "", "slug": "a", "name": "A"])); XCTAssertNil(GitHubApp.read(nil))
        XCTAssertEqual(GitHubApp.read(["clientID": "id1", "slug": "a", "name": "A"])?.reposPage.absoluteString, "https://github.com/apps/a/installations/new")
    }

    func testSigningInBeforeItIsSwitchedOnAtGitHub() async {
        for e in ["device_flow_disabled", "Not Found", "incorrect_client_credentials"] {
            hub.codeError = e
            let s = GitHubSignIn(app()); s.start(); await finish(s); XCTAssertEqual(s.step, .failed(.notReady))
        }
    }

    // MARK: renewing

    func testATokenIsRenewedByItselfAndOnlyNearItsEnd() async throws {
        let a = await signedIn()
        let first = try await a.githubToken(); XCTAssertEqual(first.reveal(), "ghu_secret1")
        hub.time += 8 * 3600 - 200
        async let one = a.githubToken(); async let two = a.githubToken()
        let both = try await [one, two]
        XCTAssertEqual(both.map { $0.reveal() }, ["ghu_secret2", "ghu_secret2"])
        XCTAssertEqual(hub.asked.filter { $0.hasSuffix("renew") }.count, 1, "one renewal in one app")
        XCTAssertEqual(a.github?.login, "someone"); XCTAssertEqual(a.github?.refresh?.reveal(), "ghr_secret2")
    }

    func testAnotherAppHasRenewedAlready() async throws {
        let a = await signedIn(), b = app("Two"); late()
        _ = try await a.githubToken()
        let t = try await b.githubToken()
        XCTAssertEqual(t.reveal(), "ghu_secret2"); XCTAssertEqual(hub.asked.filter { $0.hasSuffix("renew") }.count, 1)
    }

    func testTwoAppsRenewInTheSameSecondAndBothGoOn() async throws {
        let a = await signedIn(), b = app("Two"); late(); hub.race = 2
        // the loser really waits here, as it does in life
        var w = hub.wire; w.sleep = { _ in try await Task.sleep(nanoseconds: 20_000_000) }; a.gitHubWire = w; b.gitHubWire = w
        async let one = a.githubToken(); async let two = b.githubToken()
        let both = try await [one, two]
        XCTAssertEqual(both.map { $0.reveal() }, ["ghu_secret2", "ghu_secret2"])
        XCTAssertEqual(hub.asked.filter { $0.hasSuffix("renew") }.count, 2)
        XCTAssertEqual(a.github, b.github); XCTAssertEqual(GitHubSignIn(b).card, .signedIn("someone"))
    }

    func testARefusedRenewalAsksThePersonAndKeepsTheName() async {
        let a = await signedIn(), b = app("Two"); late(); hub.goodRefresh = []
        do { _ = try await a.githubToken(); XCTFail() } catch { XCTAssertEqual(error as? GitHubTrouble, .signInAgain) }
        XCTAssertEqual(GitHubSignIn(a).card, .over("someone"))
        b.reload(); XCTAssertEqual(GitHubSignIn(b).card, .over("someone"))
        let s = GitHubSignIn(b); s.start(); await finish(s); await until { s.card == .signedIn("someone") }
    }

    func testAnUnclearAnswerOrNoNetworkNeverEndsTheSignIn() async throws {
        let a = await signedIn()
        hub.time += 8 * 3600 - 200; hub.offline = true
        let old = try await a.githubToken(); XCTAssertEqual(old.reveal(), "ghu_secret1", "still good for three minutes")
        hub.time += 3600
        do { _ = try await a.githubToken(); XCTFail() } catch { XCTAssertEqual(error as? GitHubTrouble, .offline) }
        hub.offline = false; hub.refreshError = "server_mood"; let kept = hub.goodRefresh
        do { _ = try await a.githubToken(); XCTFail() } catch { XCTAssertEqual(error as? GitHubTrouble, .busy) }
        hub.goodRefresh = kept; hub.refreshError = nil
        let t = try await a.githubToken(); XCTAssertEqual(t.reveal(), "ghu_secret2")
    }

    func testATokenGitHubRefusesIsAskedForAgain() async throws {
        let a = await signedIn(); hub.goodTokens = []          // another app renewed, or it was ended at GitHub
        let s = GitHubSignIn(a); await s.look()
        XCTAssertEqual(s.card, .signedIn("someone")); XCTAssertEqual(a.github?.token.reveal(), "ghu_secret2")
        hub.goodTokens = []; hub.goodRefresh = []; await s.look()
        XCTAssertEqual(s.card, .over("someone"))
    }

    // MARK: a pasted token, and out

    /// To-do #3588: the keychain has a bad moment right after GitHub took the old refresh token. That is not "signed out".
    func testARenewalIsKeptWhenTheKeychainCannotBeReadRightAfterIt() async throws {
        final class Hiccup: AccountsStore, @unchecked Sendable {
            let inner: MemoryAccountsStore; var good = Int.max
            init(_ s: MemoryAccountsStore) { inner = s }
            func read(_ s: AccountSlot) throws -> Data? { if s == .github { good -= 1; if good < 0 { throw AccountsError.locked } }; return try inner.read(s) }
            func write(_ s: AccountSlot, _ d: Data) throws { try inner.write(s, d) }
            func remove(_ s: AccountSlot) throws { try inner.remove(s) }
        }
        _ = await signedIn()
        let h = Hiccup(store), n = "github-test-\(UUID().uuidString)"; suites.append(n)
        let a = Accounts(store: h, words: AppWords(app: "One", suite: "Test"), defaults: UserDefaults(suiteName: n)!, notice: nil)
        a.gitHubWire = hub.wire; a.gitHubApp = GitHubApp(clientID: "id1", slug: "test-apps", name: "Test Apps")
        late(); h.good = 1
        let t = try await a.githubToken()
        XCTAssertTrue(hub.goodTokens.contains(t.reveal())); h.good = .max; a.reload()
        XCTAssertEqual(a.github?.token, t); XCTAssertEqual(a.github?.login, "someone"); XCTAssertTrue(hub.goodRefresh.contains(a.github?.refresh?.reveal() ?? ""))
    }

    func testAPastedTokenGetsItsNameAndSaysWhenItIsRefused() async throws {
        hub.goodTokens = ["github_pat_secret"]; installedNone()
        let a = app(); a.moveIn(OldItems([.gitHub("token", token: { "github_pat_secret" })]))
        let s = GitHubSignIn(a); await s.look()
        XCTAssertEqual(s.card, .pasted("someone", refused: false, everywhere: false)); XCTAssertNil(s.letIn)
        hub.goodTokens = []; await s.look()
        XCTAssertEqual(s.card, .pasted("someone", refused: true, everywhere: false))
        hub.goodTokens = ["github_pat_secret"]; await s.look()
        XCTAssertEqual(s.card, .pasted("someone", refused: false, everywhere: false))
        s.start(); await finish(s); await until { s.letIn == false }
        XCTAssertEqual(s.card, .signedIn("someone"), "signing in takes its place")
    }
    private func installedNone() { hub.letIn = [:] }

    func testSignOutIsForEveryAppAndARenewalDoesNotBringItBack() async throws {
        let a = await signedIn(), b = app("Two"); late()
        var w = hub.wire; let send = w.send, store = store
        w.send = { r in let x = try await send(r); try store.remove(.github); return x }   // signed out in another app while GitHub answers
        a.gitHubWire = w
        do { _ = try await a.githubToken(); XCTFail() } catch { XCTAssertEqual(error as? GitHubTrouble, .notSignedIn) }
        XCTAssertNil(try store.read(.github))
        let c = await signedIn(), s = GitHubSignIn(c); try s.signOut()
        b.reload(); XCTAssertEqual(GitHubSignIn(b).card, .out); XCTAssertEqual(s.card, .out)
    }

    // MARK: let in at GitHub

    private let page = "https://github.com/apps/test-apps/installations/new/permissions?suggested_target_id="

    func testANewPersonsPageIsForTheirOwnAccountAndTheAppNoticesByItself() async throws {
        installedNone()
        let s = GitHubSignIn(app()); s.place = .repo("someone/songs"); s.start(); await finish(s); await until { s.letIn == false }
        XCTAssertEqual(s.missing, .account("someone", own: true, repo: "someone/songs", page: URL(string: page + "7")!), "a private one GitHub does not show us")
        XCTAssertEqual(s.missing?.ticked, false, "the page begins with all of them: the person is told to press the other choice")
        let from = hub.slept.count
        hub.onSleep = { [hub] in if hub.slept.count > from + 3 { hub.letIn = ["someone": ["someone/songs"]] } }
        s.wait(); await until("nothing is tapped and no window comes to the front") { s.letIn == true }
        XCTAssertNil(s.missing); XCTAssertNil(s.tooMuch)
        XCTAssertEqual(s.reach.map(\.account), ["someone"]); XCTAssertEqual(s.reach.first?.repos.map(\.name), ["someone/songs"])
    }

    func testNothingIsAskedOfGitHubUntilAPlaceIsChosen() async {
        installedNone()
        let s = GitHubSignIn(app()); s.place = .unchosen; s.start(); await finish(s); await until { s.letIn == false }
        XCTAssertEqual(s.missing, .choice); XCTAssertNil(s.missing?.page, "no page that lets the apps in somewhere else")
        s.wait(); try? await Task.sleep(nanoseconds: 50_000_000)
        let n = hub.asked.count; try? await Task.sleep(nanoseconds: 50_000_000); XCTAssertEqual(hub.asked.count, n, "and nothing to wait for")
        hub.letIn = ["someone": ["someone/songs", "someone/other"]]; await s.look()
        XCTAssertEqual(s.reach.first?.repos.map(\.name), ["someone/songs", "someone/other"], "what can be picked"); XCTAssertEqual(s.missing, .choice)
    }

    func testAllRepositoriesWorksAndIsSeen() async {
        let s = GitHubSignIn(await signedIn()); s.place = .repo("someone/songs"); await s.look()
        XCTAssertEqual(s.letIn, true); XCTAssertEqual(s.tooMuch?.account, "someone"); XCTAssertEqual(s.tooMuch?.page.absoluteString, "https://github.com/settings/installations/700")
        hub.onSleep = { [hub] in hub.letIn = ["someone": ["someone/songs"], "Some-Club": ["Some-Club/site"]] }; s.watch(); await until("the page follows") { s.tooMuch == nil }; hub.onSleep = nil
        XCTAssertEqual(s.letIn, true); XCTAssertEqual(s.reach.flatMap(\.repos).map(\.name).sorted(), ["Some-Club/site", "someone/songs"], "everything the apps can get into, of every account")
    }

    func testGitHubsPageForANewRepoIsFilledIn() {
        XCTAssertEqual(GitHubPages.newRepo(owner: "someone", name: "my-songs", about: "Songs & more", isPrivate: true).absoluteString,
                       "https://github.com/new?owner=someone&name=my-songs&description=Songs%20%26%20more&visibility=private")
        XCTAssertTrue(GitHubPages.newRepo(owner: "", name: "a", about: "", isPrivate: false).absoluteString.hasSuffix("new?name=a&visibility=public"))
    }

    func testWaitingHasAnEnd() async {
        installedNone()
        let s = GitHubSignIn(app()); s.place = .repo("someone/songs"); s.start(); await finish(s); await until { s.letIn == false }
        let from = hub.time; s.wait()
        await until { self.hub.time.timeIntervalSince(from) >= 1200 }
        try? await Task.sleep(nanoseconds: 50_000_000)
        let n = hub.asked.count; try? await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertEqual(hub.asked.count, n); XCTAssertEqual(s.letIn, false)
    }

    func testAnOrganizationsRepoNeedsTheOrganization() async {
        let s = GitHubSignIn(await signedIn()); await s.look(); XCTAssertEqual(s.letIn, true, "let into the person's own account")
        s.place = .repo("Some-Club/songs"); XCTAssertNil(s.letIn, "another place: not known yet")
        hub.offline = true; await s.look(); XCTAssertNil(s.letIn); XCTAssertEqual(s.silent, .offline); hub.offline = false
        await s.look()
        XCTAssertEqual(s.missing, .account("Some-Club", own: false, repo: "Some-Club/songs", page: URL(string: page + "8&repository_ids%5B%5D=80")!))
        hub.onSleep = { [hub] in hub.letIn["Some-Club"] = ["Some-Club/songs"] }   // installed while GitHub's page is open
        s.wait(); await until { s.letIn == true }
        hub.onSleep = nil; hub.letIn["Some-Club"] = ["Some-Club/other"]; await s.look()
        XCTAssertEqual(s.missing, .repo("Some-Club/songs", page: URL(string: "https://github.com/settings/installations/800")!))
        s.place = .repo("nobody/nothing"); await s.look()
        XCTAssertEqual(s.missing?.page?.absoluteString, "https://github.com/apps/test-apps/installations/new", "an account GitHub does not know: the page that asks")
    }

    /// Two pages ask at once, each about its own place: this used to go round for ever.
    func testTwoLooksAtDifferentPlacesBothEnd() async {
        let s = GitHubSignIn(await signedIn())
        s.place = .unchosen
        async let one: Void = s.look(); async let two: Void = s.look(); await Task.yield()
        s.place = .repo("Some-Club/songs")
        async let three: Void = s.look(); async let four: Void = s.look()
        _ = await (one, two, three, four)
        await s.look(); XCTAssertEqual(s.letIn, false)
    }

    // MARK: nothing secret is ever said

    func testNoSecretInAnyErrorOrText() async throws {
        var said: [Any] = []
        func fails(_ s: GitHubSignIn) async { await finish(s); said += [s.step, s] }
        let a = app(), s = GitHubSignIn(a)
        for e in ["access_denied", "expired_token", "some_new_reason"] { hub.polls = [e]; s.start(); await until { if case .failed = s.step { return true }; return false }; await fails(s); s.stop() }
        hub.offline = true; s.start(); await fails(s); s.stop(); hub.offline = false
        s.start(); await finish(s); await until { a.github?.login == "someone" }; said += [s, a, a.github as Any]
        late(); hub.offline = true
        do { _ = try await a.githubToken(); XCTFail() } catch { said += [error, error.localizedDescription, error as NSError, (error as NSError).userInfo] }
        hub.offline = false; hub.goodRefresh = []
        do { _ = try await a.githubToken(); XCTFail() } catch { said += [error, error.localizedDescription, error as NSError, (error as NSError).userInfo] }
        said += [GitHubTrouble.odd(418), a.github as Any]
        for v in said {
            var d = ""; dump(v, to: &d)
            for t in ["\(v)", String(reflecting: v), d] { XCTAssertFalse(t.contains("secret"), t) }
        }
        let settings = "\(UserDefaults.standard.persistentDomain(forName: suites[0]) ?? [:])"; XCTAssertFalse(settings.contains("secret"))
    }
}
