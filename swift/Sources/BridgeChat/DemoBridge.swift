import Foundation

/// The app's demo mode ("Try the demo", docs/app-store/review-notes.md): the StubBridge the UI tests use, run inside the app
/// on loopback and seeded with made-up, generic rows, so someone with no Mac (an App Store reviewer, a new user) sees every
/// tab working: the chat (a message gets a scripted answer), Work, To do, MRs and an Allow / Deny card. Nothing leaves the
/// device. The UI tests and the store screenshots run against the same seed (`seed(_:now:)`).
public final class DemoBridge: @unchecked Sendable {
    public static let shared = DemoBridge()
    /// The address it tries first, so the demo profile's address stays the same from launch to launch; any free port when
    /// that one is taken (the caller then updates the profile).
    public static let preferredPort: UInt16 = 47613

    public let stub = StubBridge()
    private let lock = NSLock()
    private var running = false

    public init() {}

    /// Starts the server (once) and seeds it; returns its address. Later calls return the same address.
    @discardableResult
    public func start() throws -> String {
        lock.lock(); defer { lock.unlock() }
        if running { return stub.url }
        do { try stub.start(port: Self.preferredPort) } catch { try stub.start() }
        Self.seed(stub, now: Date().timeIntervalSince1970 * 1000)
        running = true
        return stub.url
    }

    public var isRunning: Bool { lock.lock(); defer { lock.unlock() }; return running }

    /// What the demo answers to a message, in turn. No product or company is named (the store checks of the apps that
    /// vendor this file scan these words).
    public static let replies = [
        "This is the demo, so I am a script. On your Mac, your AI coding agent answers here: your messages go to its one session, and its notes come back to this chat.",
        "With a real Mac I could start a worker for that, add a to-do for you, or ask you to Allow a command. In the demo nothing leaves this device.",
        "Have a look at Work, To do and MRs: the agents running on the Mac, what waits for you, and the pull requests they opened.",
    ]

    /// The permission card the demo shows (a fresh id each time it comes back). No `expiresAt`: it waits as long as the
    /// demo is looked at, with no countdown.
    public static func card(_ n: Int, now: Double) -> [String: Any] {
        ["id": "demo-ask-\(n)", "kind": "permission", "tool": "Bash", "summary": "git push origin feature/rate-limit",
         "what": "Push the rate limiter branch"]
    }

    /// The demo's rows: agents, to-dos, pull requests, the chat so far and one card. `now` in epoch ms.
    public static func seed(_ stub: StubBridge, now: Double) {
        let m = 60_000.0
        stub.setAppBoard()
        stub.setDecides()
        stub.setAI(live: true, seenAt: now)
        // story #325: the Lock Screen's numbers, as the bridge counts them for these rows (three workers, the one card, two
        // For you to-dos)
        stub.setActivity(["working": 3, "waiting": 1, "cards": 1, "questions": 0, "forYou": 2, "detail": "Claude needs your OK"])
        stub.setChanges(ChangesFixture.rows(now: now, review: true), checkedAt: now - 2 * m)
        stub.setTodos([
            ["id": 51, "title": "Try the new checkout flow on staging", "kind": "for-you", "created": now - 50 * m, "done": false,
             "readyAt": now - 4 * m, "detail": "Why: the checkout build finished and its tests passed."],
            ["id": 52, "title": "Pick a name for the export setting", "kind": "for-you", "created": now - 90 * m, "done": false],
            ["id": 53, "title": "Write the release notes for 2.4", "kind": "for-claude", "created": now - 120 * m, "done": false],
        ] + ChangesFixture.todos(now: now) + [
            ["id": 57, "title": "Update the setup guide screenshots", "kind": "for-claude", "created": now - 300 * m, "done": true, "doneAt": now - 200 * m],
        ])
        stub.setAgents([
            ["id": "a-limit", "label": "Rate limiter build", "model": "opus", "state": "running",
             "show": ["group": "working", "kind": "working", "tone": "green", "line": "Working · step 4 of 5"], "startedAt": now - 31 * m, "lastAt": now - m,
             "brief": "Add a rate limiter to the API, with tests for the burst case.", "status": "Running the test suite (212 of 340)",
             "messages": [["at": now - 30 * m, "from": "agent", "text": "Reading the request pipeline."],
                          ["at": now - 12 * m, "from": "agent", "text": "Limiter added; writing the burst test."]]],
            ["id": "a-login", "label": "Flaky login test", "model": "sonnet", "state": "running",
             "show": ["group": "working", "kind": "working", "tone": "green", "line": "Working · step 2 of 4"], "startedAt": now - 9 * m, "lastAt": now - 2 * m,
             "brief": "Find why the login test fails one run in ten.", "status": "Reproducing: 3 failures in 40 runs", "messages": []],
            ["id": "a-docs", "label": "Setup guide pass", "model": "sonnet", "state": "running",
             "show": ["group": "working", "kind": "working", "tone": "green", "line": "Working · step 4 of 9"], "startedAt": now - 4 * m, "lastAt": now - m,
             "brief": "Check every step of the setup guide on a clean account.", "status": "Following the install steps on a clean account", "messages": []],
            ["id": "a-quota", "label": "Quota core build", "model": "opus", "state": "done",
             "show": ["group": "finished", "kind": "done", "tone": "green", "line": "Done · merged !40"], "startedAt": now - 140 * m, "endedAt": now - 60 * m,
             "finishedAt": now - 60 * m, "brief": "Build the quota core.", "report": "Merged !40. Tests pass; the limiter work can build on it.", "messages": []],
            ["id": "a-cache", "label": "Cache headers", "model": "sonnet", "state": "done",
             "show": ["group": "finished", "kind": "done", "tone": "green", "line": "Done"], "startedAt": now - 300 * m, "endedAt": now - 240 * m,
             "finishedAt": now - 240 * m, "brief": "Set cache headers on static files.", "report": "Done: 1 year for hashed files, no-cache for the HTML.", "messages": []],
        ])
        stub.setWorkerStatus("Watching 3 workers; the limiter's tests are running")
        stub.queueNote("Morning. Overnight the quota core merged (!40) and the cache headers change is done. Three workers are running now.", from: "terminal", at: now - 40 * m)
        stub.addSent("How are the workers doing? Is the limiter ready to review?", at: now - 6 * m)
        stub.queueNote("Three workers are running. The rate limiter is in its test run (212 of 340 passed so far); the flaky login test fails 3 times in 40, so it is a timing problem, not the code.", from: "terminal", at: now - 5 * m)
        stub.queueNote("The limiter goes up for review as !41 when its tests pass, stacked on !40. It wants to push its branch: Allow or Deny it in the card.", from: "terminal", at: now - 4 * m)
        stub.setAskCards([card(1, now: now)])

        let turn = Counter()
        stub.onSend = { [weak stub] _ in
            let n = turn.next()
            DispatchQueue.global().asyncAfter(deadline: .now() + 1.2) {
                stub?.queueNote(replies[(n - 1) % replies.count], from: "terminal")
            }
        }
        let cards = Counter(start: 1)
        stub.onDecision = { [weak stub] _, decision in
            stub?.queueNote(decision == "allow" ? "Allowed: the branch is pushed. (Demo: nothing ran.)" : "Denied: the branch stays on the Mac. (Demo: nothing ran.)",
                            from: "terminal")
            // the card comes back after a while, so the next look at the demo has one to try
            DispatchQueue.global().asyncAfter(deadline: .now() + 45) {
                stub?.setAskCards([card(cards.next(), now: Date().timeIntervalSince1970 * 1000)])
            }
        }
    }
}

/// A thread-safe count.
private final class Counter: @unchecked Sendable {
    private let lock = NSLock()
    private var n: Int
    init(start: Int = 0) { n = start }
    func next() -> Int { lock.lock(); defer { lock.unlock() }; n += 1; return n }
}
