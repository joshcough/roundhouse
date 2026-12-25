import Foundation
import Network

/// An in-process stand-in for the Mac's bridge: a tiny HTTP/1.1 server on 127.0.0.1 (ephemeral port) that speaks the wire
/// shapes `BridgeClient` expects. UI tests run it inside the XCUITest runner; the simulator shares the Mac's loopback, so the
/// app under test reaches it through a seeded `bridgeURL`. The app's demo mode (DemoBridge) runs the same server inside the
/// app, seeded with made-up rows, so the UI tests and the demo share one stub. It listens on loopback only.
///
/// Routes: GET /v1/status, /v1/inbox, /v1/todos, /v1/changes (`setChanges`), /v1/terminal, /v1/terminal-prefs, /v1/desk, /v1/board/notices (`queueNotice`), /v1/board/thread (the app's board), /v1/models, /v1/sessions/<key>,
/// /v1/jobs/<id>; POST /v1/chat/completions (SSE), /v1/terminal, /v1/inbox/react, /v1/terminal-prefs, /v1/app-state, /v1/shot, /v1/file,
/// /v1/sessions/<key>/compact, /v1/transcribe (`setTranscribe`), GET /v1/jobs; GET /v1/shots/<name> (what POST /v1/shot stored); DELETE /v1/jobs/<id>, /v1/sessions/<key>. Anything else answers 404 JSON.
public final class StubBridge: @unchecked Sendable {
    public struct Recorded: Sendable {
        public let method: String
        public let path: String          // with the query string
        public let headers: [String: String]   // lower-cased names
        public let body: String
        /// The raw body length (a binary upload's `body` text is lossy; this is not).
        public let bodyBytes: Int
        /// The raw body bytes (an upload's picture).
        public let rawBody: Data
    }

    private let lock = NSLock()
    private let queue = DispatchQueue(label: "StubBridge")
    private var listener: NWListener?
    private var _port: UInt16 = 0
    private var _requests: [Recorded] = []
    private var askReplies: [StubReply] = []
    private let anthropic: Bool   // StubAnthropic: this server plays Anthropic's API and has none of the bridge's routes
    private var workerReplies: [String] = []
    private var notes: [(id: Int, text: String, from: String?, t: Double, routine: Bool, images: [[String: Any]], replyTo: [String: Any]?)] = []
    /// GET /v1/images/<id>: pictures served by id (`setImage`); a delay makes a thumbnail load late, as over the network.
    private var images: [String: Data] = [:]
    private var imageDelay: TimeInterval = 0
    /// POST /v1/shot: each upload under its own name, served back by GET /v1/shots/<name> (#1542).
    private var shots: [String: Data] = [:]
    /// POST /v1/file (story #277): each file by the path answered.
    private var files: [String: Data] = [:]
    public var uploadedFiles: [String: Data] { lock.lock(); defer { lock.unlock() }; return files }
    private var noteSeq = 0
    private var _workerStatus = "Idle"
    private var _terminal = true
    private var _desk = false
    private var deskRows: [[String: Any]] = []
    private var deployEnds: Date?
    private var deployHeld = false
    private var deployApp: String?
    private var _aiLive: Bool?
    private var _aiSeenAt: Double?
    private var ackSends = false
    private var sendSeq = 0
    private var rowTicks: [(id: Int, t: Double, delivered: Bool, read: Bool)] = []
    private var rowReactions: [Int: String] = [:]
    private var otherRows: [(id: Int, t: Double, text: String, device: String)] = []
    // POST /v1/transcribe (#1869): the Mac's Whisper text, its delay, and whether the engine is "installed" (503 when not)
    private var transcribeText = "Open Kubernetes in the app."
    private var transcribeDelay: TimeInterval = 0
    private var transcribeInstalled = true
    private var agentRows: [[String: Any]] = []
    private var agentsLast = 0
    private var archivedRows: [[String: Any]] = []
    private var _decides = false
    private var usage: [String: Any]?
    private var agentActionStatus = 200
    private var todoRows: [[String: Any]] = []
    private var questionCards: [[String: Any]] = []
    private var askCards: [[String: Any]] = []
    private var relayMessages: [String: [String]] = [:]
    private var _askDecisions: [(id: String, decision: String)] = []
    private var todosLast = 0
    private var todoUnblockRefused = false
    // GET /v1/todos/graph (#1980): served as given; nil = an older bridge without the route (404).
    private var todoGraph: [String: Any]?
    // GET /v1/changes (#1977): rows served as given (already in the bridge's tree order), and the hint on /v1/todos while any
    private var changeRows: [[String: Any]] = []
    private var changesLast = 0
    private var changeNames: [String: String]?
    private var changesCheckedAt: Double?
    // POST /v1/changes/filters (#1998): nil = an older bridge (no filters key, no route); rows an ignored repo hid; the patches.
    private var changeFilters: (ignoreRepos: [String], maxAgeDays: Int)?
    private var changeHiddenRows: [[String: Any]] = []
    private var changeHiddenAge = 0
    private var changeFiltersFail = false
    private var _changeFilterPatches: [[String: Any]] = []
    // POST /v1/changes/filters/dry-run (to-do #195): the counts the test says the bridge answers, by repo name; the bodies sent.
    private var changeDryRun: [String: Int] = [:]
    private var _changeDryRuns: [[String: Any]] = []

    // GET /v1/board/notices (app-parity plan 3): queued notices, answered at once (no hold); the acks the app sent.
    private var noticeList: [[String: Any]] = []
    private var noticeSeq = 0
    private var _noticeBoot = "stubboot"
    private var _noticeAcks: [Int] = []
    private var noticesMissing = false
    // Native shell step 2: `appBoard` in the status (off unless a test turns it on); his messages' words, for the thread;
    // paths answered with a redirect (the relay must not follow one).
    private var _appBoard = false
    private var sentTexts: [(id: Int, t: Double, text: String, device: String?)] = []
    private var redirects: [String: String] = [:]

    /// Called (on the stub's queue) with the words of each `POST /v1/terminal`: the demo answers with a canned note.
    public var onSend: (@Sendable (String) -> Void)? {
        get { lock.lock(); defer { lock.unlock() }; return _onSend }
        set { lock.lock(); _onSend = newValue; lock.unlock() }
    }
    private var _onSend: (@Sendable (String) -> Void)?
    /// Called (on the stub's queue) after a permission card was decided: its id and "allow" or "deny".
    public var onDecision: (@Sendable (String, String) -> Void)? {
        get { lock.lock(); defer { lock.unlock() }; return _onDecision }
        set { lock.lock(); _onDecision = newValue; lock.unlock() }
    }
    private var _onDecision: (@Sendable (String, String) -> Void)?

    public init() { anthropic = false }
    init(anthropic: Bool) { self.anthropic = anthropic }

    /// A message he sent earlier (the thread's history), at `at` (epoch ms).
    public func addSent(_ text: String, at: Double) {
        lock.lock(); sendSeq += 1; sentTexts.append((sendSeq, at, text, nil)); lock.unlock()
    }

    /// Whether the status says `appBoard: true` (the bridge serves the app's bundled board). Default off: the key is absent.
    public func setAppBoard(_ on: Bool = true) { lock.lock(); _appBoard = on; lock.unlock() }
    /// Story #325: the status's `activity` (bridge/activity.mjs's shape). Default none: the key is absent, like an older bridge.
    public func setActivity(_ a: [String: Any]?) { lock.lock(); _activity = a; lock.unlock() }
    private var _activity: [String: Any]?
    /// The headers (lower-cased names) of the last request to `path` (its pathname, query left off), or nil when none came.
    public func lastHeaders(path: String) -> [String: String]? {
        requests.last { String($0.path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0]) == path }?.headers
    }
    /// Answer `path` (its pathname) with a 302 to `location`.
    public func setRedirect(_ path: String, to location: String) { lock.lock(); redirects[path] = location; lock.unlock() }

    /// Queues one notice ({kind, agent?, title, body, ask?, app?, pushed?}); it gets the next `n`. Returns that n.
    @discardableResult
    public func queueNotice(_ o: [String: Any]) -> Int {
        lock.lock(); defer { lock.unlock() }
        noticeSeq += 1
        noticeList.append(o.merging(["n": noticeSeq, "at": Date().timeIntervalSince1970 * 1000]) { _, b in b })
        return noticeSeq
    }
    /// A new bridge start: numbers begin again under another boot.
    public func restartNotices(boot: String) { lock.lock(); _noticeBoot = boot; noticeSeq = 0; noticeList = []; lock.unlock() }
    /// An older bridge without the route (404).
    public func setNoticesMissing(_ on: Bool = true) { lock.lock(); noticesMissing = on; lock.unlock() }
    /// Every `ack` the app sent with this boot, oldest first.
    public var noticeAcks: [Int] { lock.lock(); defer { lock.unlock() }; return _noticeAcks }
    public var noticeBoot: String { lock.lock(); defer { lock.unlock() }; return _noticeBoot }

    /// The bridge address to seed (`NR_BRIDGE_URL`): valid after `start()`.
    public var url: String { "http://127.0.0.1:\(port)" }
    public var port: UInt16 { lock.lock(); defer { lock.unlock() }; return _port }

    /// What `--deploy-in` does on the real bridge: the status now reports a countdown.
    public func startDeploy(inSec: Int, hold: Bool = false) {
        lock.lock(); deployEnds = Date().addingTimeInterval(Double(inSec)); deployHeld = hold; lock.unlock()
    }
    /// The install state the app last posted: (seconds left, held, the app it named).
    public var deployState: (secLeft: Int, held: Bool, app: String?) {
        lock.lock(); defer { lock.unlock() }
        return (max(0, Int((deployEnds?.timeIntervalSinceNow ?? 0).rounded(.up))), deployHeld, deployApp)
    }

    // MARK: lifecycle

    /// Starts on an ephemeral port (the first time) or on the same port again (after `goOffline()`).
    public func start(port fixed: UInt16? = nil) throws {
        if let fixed { lock.lock(); _port = fixed; lock.unlock() }
        let params = NWParameters.tcp
        params.allowLocalEndpointReuse = true
        let want = port
        params.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: want == 0 ? .any : NWEndpoint.Port(rawValue: want)!)
        let l = try NWListener(using: params)
        let ready = DispatchSemaphore(value: 0)
        var failure: NWError?
        l.stateUpdateHandler = { state in
            switch state {
            case .ready: ready.signal()
            case .failed(let e): failure = e; ready.signal()
            default: break
            }
        }
        l.newConnectionHandler = { [weak self] c in self?.handle(c) }
        l.start(queue: queue)
        guard ready.wait(timeout: .now() + 10) == .success, failure == nil, let p = l.port?.rawValue else {
            l.cancel()
            if fixed != nil { lock.lock(); _port = 0; lock.unlock() }   // taken: the caller may try any port next
            throw failure ?? NWError.posix(.ETIMEDOUT)
        }
        lock.lock(); listener = l; _port = p; lock.unlock()
    }

    /// Stops listening (connections are refused); `goOnline()` listens again on the same port.
    public func goOffline() { lock.lock(); let l = listener; listener = nil; lock.unlock(); l?.cancel() }
    public func goOnline() throws { try start() }
    public func stop() { goOffline() }

    // MARK: test API

    /// Everything the app sent, oldest first.
    public var requests: [Recorded] { lock.lock(); defer { lock.unlock() }; return _requests }
    public func requests(method: String, pathPrefix: String) -> [Recorded] {
        requests.filter { $0.method == method && $0.path.hasPrefix(pathPrefix) }
    }
    /// The text the next `POST /v1/chat/completions` streams back (default "Stub reply.").
    public func queueAskReply(_ text: String) { queueAsk(.text(text)) }
    /// The same for any scripted reply: a tool call with arguments of the test's own, a slow one, a cut-off one, a refusal (`StubReply`).
    public func queueAsk(_ reply: StubReply) { lock.lock(); askReplies.append(reply); lock.unlock() }
    /// A note from the Worker, delivered on the app's next inbox poll (shows in the Worker tab).
    public func queueWorkerReply(_ text: String) { queueNote(text, from: "terminal") }
    /// A note delivered on the next inbox poll. `from` nil / "terminal" = the Worker tab.
    /// `images`: `[["id": "pic1", "w": 600, "h": 400]]`, served from `setImage`. `replyTo`: the bridge's quote (#1448/#1779),
    /// `["kind": "msg", "id": 2, "snippet": "..."]` = an answer to his row #2 (the ids POST /v1/terminal handed out, from 1).
    /// `at`: the note's time (epoch ms), for history; now when nil.
    public func queueNote(_ text: String, from: String? = nil, images: [[String: Any]] = [], replyTo: [String: Any]? = nil, at: Double? = nil) {
        lock.lock(); noteSeq += 1; notes.append((noteSeq, text, from, at ?? Date().timeIntervalSince1970 * 1000, false, images, replyTo)); lock.unlock()
    }
    /// A screenshot already on the "Mac" for GET /v1/shots/<name>: an old message's picture the device has no copy of.
    public func setShot(_ name: String, _ data: Data) { lock.lock(); shots[name] = data; lock.unlock() }
    /// A picture for GET /v1/images/<id>, answered after `delay` seconds.
    public func setImage(_ id: String, _ data: Data, delay: TimeInterval = 0) { lock.lock(); images[id] = data; imageDelay = delay; lock.unlock() }
    /// What Claude Code is "doing" (the line at the top of the Worker tab).
    public func setWorkerStatus(_ text: String) { lock.lock(); _workerStatus = text; lock.unlock() }
    /// Whether the status answer offers the Worker tab / the Front Desk thread (defaults: Worker yes, Front Desk no).
    public func setCapabilities(terminal: Bool = true, desk: Bool = false) { lock.lock(); _terminal = terminal; _desk = desk; lock.unlock() }
    /// What the status says about the one AI's reader (`aiLive`, `aiSeenAt` in epoch ms). Unset: the keys are absent, like an older bridge.
    public func setAI(live: Bool?, seenAt: Double? = nil) { lock.lock(); _aiLive = live; _aiSeenAt = seenAt; lock.unlock() }
    /// Like the bridge's instant reply: every POST /v1/terminal also queues a routine "Got it (#n)." note (hidden by the chat) and a one-tick row in the inbox's `ticks`.
    public func ackTerminalSends(_ on: Bool = true) { lock.lock(); ackSends = on; lock.unlock() }
    /// The AI's tapback on his row `row` (#1817), carried in the inbox's `ticks` like `--react n ❤️`; nil takes it off.
    public func setRowReaction(_ row: Int, _ emoji: String?) { lock.lock(); rowReactions[row] = emoji; lock.unlock() }
    /// A message he sent from another device or the web board (web board review R3): the next inbox poll's `ticks` carry its
    /// words and device, as the bridge does; it takes the next row id.
    public func addMessageFromOtherDevice(_ text: String, device: String = "board") {
        lock.lock(); sendSeq += 1; otherRows.append((sendSeq, Date().timeIntervalSince1970 * 1000, text, device)); lock.unlock()
    }
    /// Steps every sent message's tick (after `ackTerminalSends`): delivered = two grey, read = two blue.
    public func setTicks(delivered: Bool, read: Bool = false) {
        lock.lock(); rowTicks = rowTicks.map { ($0.id, $0.t, delivered, read) }; lock.unlock()
    }
    /// The agents `GET /v1/agents` lists (bridge/agents.mjs's shape: id, label, model, state, startedAt, brief, status, report,
    /// messages [{at, from, text}]). Each call stamps every row with a new rev, so the app's next `?since=` poll sees them all.
    public func setAgents(_ rows: [[String: Any]]) {
        lock.lock(); agentsLast += 1; let rev = agentsLast; agentRows = rows.map { var r = $0; r["rev"] = rev; return r }; lock.unlock()
    }
    /// The Work tab's counts as the bridge serves them in `GET /v1/agents` (`counts`; bridge/agents.mjs agentsCounts and
    /// agentsNow), counted from the served rows alone: `show.group` (else the state), `worker` ("agent" when absent),
    /// `system`, `parent` and `aka`. tests/fixtures/parity/agent-counts.json holds both to the same numbers. `now` in epoch ms.
    public static func agentCounts(_ all: [[String: Any]], archived: Int = 0, now: Double, calendar: Calendar = .current) -> [String: Any] {
        func num(_ a: [String: Any], _ k: String) -> Double { (a[k] as? NSNumber)?.doubleValue ?? 0 }
        func text(_ a: [String: Any], _ k: String) -> String { a[k] as? String ?? "" }
        func group(_ a: [String: Any]) -> String {
            if let g = (a["show"] as? [String: Any])?["group"] as? String { return g }
            return ["done", "failed", "stopped"].contains(text(a, "state")) ? "finished" : "working"
        }
        func task(_ a: [String: Any]) -> Bool { !["", "agent"].contains(text(a, "worker")) }
        func system(_ a: [String: Any]) -> Bool { a["system"] as? Bool == true }
        func service(_ a: [String: Any]) -> Bool { text(a, "worker") == "service" && text(a, "parent").isEmpty }   // a top-level service
        func finishTime(_ a: [String: Any]) -> Double {
            ["finishedAt", "endedAt", "stateAt", "lastAt", "startedAt"].lazy.map { num(a, $0) }.first { $0 > 0 } ?? 0
        }
        let done = all.filter { group($0) == "finished" }
        let day = calendar.startOfDay(for: Date(timeIntervalSince1970: now / 1000)).timeIntervalSince1970 * 1000
        let rows = all.filter { !system($0) }, open = rows.filter { group($0) != "finished" }
        var listed = Set<String>()
        for a in open where !task(a) { listed.insert(text(a, "id")); if !text(a, "aka").isEmpty { listed.insert(text(a, "aka")) } }
        let jobs = open.filter { task($0) && !service($0) }
        let under = jobs.filter { group($0) != "look" && !text($0, "parent").isEmpty && listed.contains(text($0, "parent")) }.count
        let services = open.filter(service)
        let failed = rows.filter { a in
            service(a) && text(a, "state") == "failed" && now - finishTime(a) < 24 * 60 * 60 * 1000
                && !rows.contains { b in service(b) && text(b, "id") != text(a, "id") && text(b, "label") == text(a, "label") && num(b, "startedAt") > num(a, "startedAt") }
        }
        let top: ([String: Any]) -> Bool = { !task($0) && text($0, "parent").isEmpty }
        return [
            "finished": done.filter { !system($0) }.count + archived, "finishedAll": done.count + archived,
            "finishedToday": done.filter { top($0) && finishTime($0) >= day }.count,
            "now": ["agents": all.filter { top($0) && ["running", "waiting", "paused"].contains(text($0, "state")) }.count,
                    "queued": all.filter { top($0) && text($0, "state") == "queued" }.count,
                    "needsYou": open.filter { group($0) == "look" }.count,
                    "jobsOwn": jobs.count - under, "jobsUnder": under,
                    "services": services.count, "servicesDown": services.filter { group($0) == "look" }.count + failed.count] as [String: Any],
        ]
    }
    /// Finished rows the bridge has archived (#1644): left out of `?since=` polls, served only by `?finished=1&before=` pages
    /// (with the rows from `setAgents` that are finished), and counted in every answer's `finished`.
    public func setArchivedAgents(_ rows: [[String: Any]]) { lock.lock(); archivedRows = rows; lock.unlock() }
    /// Whether the status names a decision listener (`decideUrl`: this stub itself), where Pause/Resume taps go. Default: none.
    /// GET /v1/usage's answer (#2006): nil (the default) = 404, as an older bridge.
    public func setUsage(_ o: [String: Any]?) { lock.lock(); usage = o; lock.unlock() }
    public func setDecides(_ on: Bool = true) { lock.lock(); _decides = on; lock.unlock() }
    /// What `POST /v1/agents/<id>/action` answers (200: the row gets `pending`, like the bridge; else that status).
    public func setAgentActionStatus(_ status: Int) { lock.lock(); agentActionStatus = status; lock.unlock() }
    /// The to-dos `GET /v1/todos` lists (bridge/todos.mjs's shape: id, title, detail, kind, app, note, created, done, doneAt).
    /// `POST /v1/todos/<id>/action` ticks, un-ticks or deletes them as the bridge does.
    public func setTodos(_ rows: [[String: Any]]) { lock.lock(); todosLast += 1; todoRows = rows; lock.unlock() }
    /// Question cards the status lists in `cards` (the bridge's shape: id, kind "question", questions [{question, header,
    /// multiSelect, options [{label, description}]}], app, expiresAt). `POST /v1/asks/<id>` with {answers} closes one, as the bridge does.
    public func setQuestionCards(_ cards: [[String: Any]]) { lock.lock(); questionCards = cards; lock.unlock() }
    /// To-do #3071: this stub is a relay too: what a device reads on `topic` (sealed messages, as the bridge posts them).
    public func setRelayMessages(_ topic: String, _ bodies: [String]) { lock.lock(); relayMessages[topic] = bodies; lock.unlock() }
    /// Open permission cards (the status answer's `asks`: [{id, kind: "permission"|"blocked", tool, summary, what?, expiresAt}]):
    /// the window's Allow/Deny cards, drawn as the bridge would list them. Nothing here decides one.
    public func setAskCards(_ cards: [[String: Any]]) { lock.lock(); askCards = cards; lock.unlock() }
    /// Decisions taken (`POST /v1/asks/<id>` {decision: allow|deny} for a listed permission card, as the bridge's decision
    /// listener does: the card closes; the same id again is 409, an id never listed 404), oldest first.
    public var askDecisions: [(id: String, decision: String)] { lock.lock(); defer { lock.unlock() }; return _askDecisions }
    public var openQuestionCards: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return questionCards }
    /// The to-dos as they stand (after the app's ticks and deletes).
    public var todos: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return todoRows }
    /// What `GET /v1/todos/graph` answers (#1980, bridge/todos.mjs todosGraph's shape: {last, days, nodes, edges}); nil (the
    /// default): 404, an older bridge.
    public func setTodoGraph(_ g: [String: Any]?) { lock.lock(); todoGraph = g; lock.unlock() }
    /// A loopback bridge (no tailnet decision listener) keeps Move to ready (`unblock`) to the Mac: 403 from the apps.
    public func refuseTodoUnblock(_ on: Bool = true) { lock.lock(); todoUnblockRefused = on; lock.unlock() }
    /// The changes `GET /v1/changes` lists (#1977, bridge/changes.mjs's served shape: id, ref, title, state, depth, kids, then,
    /// retarget, look, comments, ...), in the order given. While any are set, `GET /v1/todos` carries the `changes` hint on
    /// both answer shapes; an empty list takes it away (home: no hint, so the app must send no `/v1/changes` request).
    public func setChanges(_ rows: [[String: Any]], names: (one: String, many: String)? = nil, checkedAt: Double? = nil) {
        lock.lock(); changesLast += 1; changeRows = rows; changeNames = names.map { ["one": $0.one, "many": $0.many] }; changesCheckedAt = checkedAt
        todosLast += 1; lock.unlock()
    }
    /// The changes as they stand.
    public var changes: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return changeRows }
    /// The Changes filters (#1998): served with every full `GET /v1/changes` from now on, and `POST /v1/changes/filters`
    /// answers. `hiddenAge`: how many the age rule keeps out. Ignoring a repo here moves its rows that no pin keeps (no
    /// `waited`, `agent` or `keep`) out of the list and counts them; a pinned one stays with `pin` and `filtered`; stopping
    /// restores them (a kept row's tag stays: the stub does not recompute it).
    public func setChangeFilters(ignoreRepos: [String] = [], maxAgeDays: Int = 365, hiddenAge: Int = 0) {
        lock.lock(); changeFilters = (ignoreRepos, maxAgeDays); changeHiddenAge = hiddenAge; changesLast += 1; todosLast += 1; lock.unlock()
    }
    /// What the dry run answers for ignoring each repo (lowercased name → rows that leave). The stub holds no match rule:
    /// the bridge's own is tested against tests/fixtures/change-filters.json. A repo not named here answers 0.
    public func setChangeDryRun(_ leave: [String: Int]) { lock.lock(); changeDryRun = leave; lock.unlock() }
    /// Every dry-run body the app sent, in order.
    public var changeDryRuns: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return _changeDryRuns }
    /// The filters route answers 503 (the bridge unreachable for that write): the app must put its control back.
    public func failChangeFilters(_ on: Bool = true) { lock.lock(); changeFiltersFail = on; lock.unlock() }
    /// Every filters patch the app sent, in order (the decoded body).
    public var changeFilterPatches: [[String: Any]] { lock.lock(); defer { lock.unlock() }; return _changeFilterPatches }
    /// The stub's filters now (ignored repos, days).
    public var changeFiltersNow: (ignoreRepos: [String], maxAgeDays: Int)? { lock.lock(); defer { lock.unlock() }; return changeFilters }
    private var changesHiddenRepo: Int { changeHiddenRows.count }
    private func changesPage() -> [String: Any] {   // the caller holds the lock
        var page: [String: Any] = ["last": changesLast, "changes": changeRows]
        if let c = changesCheckedAt { page["checkedAt"] = c }
        if let n = changeNames { page["names"] = n }
        if let f = changeFilters {
            page["filters"] = ["ignoreRepos": f.ignoreRepos, "maxAgeDays": f.maxAgeDays]
            var h: [String: Int] = [:]
            if changesHiddenRepo > 0 { h["repo"] = changesHiddenRepo }
            if changeHiddenAge > 0 { h["age"] = changeHiddenAge }
            if !h.isEmpty { page["hidden"] = h }
        }
        return page
    }
    /// What the bridge does when the coordinator reports a merge: the row turns merged (its look and retarget go), each open
    /// child gets "Ready to retarget to <the parent's then or target>", and every to-do wait on it ends (a row with none
    /// left is ready, "Now ready").
    public func markChangeMerged(_ id: String) {
        lock.lock(); defer { lock.unlock() }
        guard let i = changeRows.firstIndex(where: { $0["id"] as? String == id }) else { return }
        let now = Date().timeIntervalSince1970 * 1000
        changeRows[i]["state"] = "merged"; changeRows[i]["look"] = nil; changeRows[i]["retarget"] = nil; changeRows[i]["endedAt"] = now
        let to = (changeRows[i]["then"] as? String) ?? (changeRows[i]["target"] as? String)
        for k in (changeRows[i]["kids"] as? [String]) ?? [] {
            guard let j = changeRows.firstIndex(where: { $0["id"] as? String == k }) else { continue }
            let st = changeRows[j]["state"] as? String
            guard st == "open" || st == "draft" else { continue }
            changeRows[j]["retarget"] = to.map { ["to": $0] } ?? [:]
            var look = (changeRows[j]["look"] as? [String]) ?? []
            if !look.contains("retarget") { look.append("retarget") }
            changeRows[j]["look"] = look
        }
        changesLast += 1
        for j in todoRows.indices {
            guard var w = todoRows[j]["waits"] as? [[String: Any]] else { continue }
            let before = w.count
            w.removeAll { $0["change"] as? String == id }
            guard w.count != before else { continue }
            if w.isEmpty { todoRows[j]["waits"] = nil; todoRows[j]["depth"] = nil; todoRows[j]["readyAt"] = now } else { todoRows[j]["waits"] = w }
        }
        todosLast += 1
    }
    /// Front Desk rows `GET /v1/desk` returns (`kind`, `id`, `t`, `text`, ...).
    public func setDeskRows(_ rows: [[String: Any]]) { lock.lock(); deskRows = rows; lock.unlock() }

    /// What POST /v1/transcribe answers: `text` after `delay` seconds; `installed` false = 503 and GET /v1/jobs `transcribe: false`.
    public func setTranscribe(text: String? = nil, delay: TimeInterval? = nil, installed: Bool? = nil) {
        lock.lock()
        if let text { transcribeText = text }
        if let delay { transcribeDelay = delay }
        if let installed { transcribeInstalled = installed }
        lock.unlock()
    }

    // MARK: HTTP

    private func handle(_ c: NWConnection) {
        c.start(queue: queue)
        read(c, Data())
    }

    private func read(_ c: NWConnection, _ buf: Data) {
        c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 20) { [weak self] data, _, done, err in
            guard let self else { return c.cancel() }
            var all = buf
            if let data { all.append(data) }
            if let req = Self.parse(all) {
                self.reply(c, req)
            } else if done || err != nil {
                c.cancel()
            } else {
                self.read(c, all)
            }
        }
    }

    /// nil until the whole request (head + Content-Length body) has arrived.
    private static func parse(_ d: Data) -> Recorded? {
        guard let range = d.range(of: Data("\r\n\r\n".utf8)) else { return nil }
        let head = String(decoding: d[..<range.lowerBound], as: UTF8.self)
        var lines = head.components(separatedBy: "\r\n")
        let first = lines.removeFirst().split(separator: " ")
        guard first.count >= 2 else { return nil }
        var headers: [String: String] = [:]
        for l in lines { if let i = l.firstIndex(of: ":") { headers[l[..<i].lowercased()] = l[l.index(after: i)...].trimmingCharacters(in: .whitespaces) } }
        let need = Int(headers["content-length"] ?? "0") ?? 0
        let body = d[range.upperBound...]
        guard body.count >= need else { return nil }
        return Recorded(method: String(first[0]), path: String(first[1]), headers: headers,
                        body: String(decoding: body.prefix(need), as: UTF8.self), bodyBytes: need, rawBody: Data(body.prefix(need)))
    }

    private func reply(_ c: NWConnection, _ r: Recorded) {
        lock.lock(); _requests.append(r); let redirect = redirects[String(r.path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])]; lock.unlock()
        if let redirect {
            let head = "HTTP/1.1 302 Found\r\nLocation: \(redirect)\r\nContent-Type: application/json\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
            return c.send(content: Data(head.utf8), completion: .contentProcessed { _ in c.cancel() })
        }
        let path = String(r.path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
        let refused = anthropic ? StubAnthropic.refusal(r) : nil
        if r.method == "POST", path == (anthropic ? "/v1/messages" : "/v1/chat/completions"), refused == nil {
            lock.lock()
            let said = askReplies.isEmpty ? StubReply.text("Stub reply.") : askReplies.removeFirst()
            let n = _requests.count
            lock.unlock()
            let events = anthropic ? said.anthropicEvents(model: JSONValue.parse(r.body)?["model"]?.string ?? "", n: n)
                : said.bridgeEvents(job: r.headers["x-nr-job"] ?? "stub\(n)")
            // no Content-Length: the body ends when the connection does, so a cut-off reply looks like a lost one
            let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n"
            return c.send(content: Data(head.utf8), completion: .contentProcessed { [weak self] e in
                if e == nil { self?.play(c, events[...], pause: said.pause) } else { c.cancel() }
            })
        }
        let (status, type, body) = anthropic ? Self.anthropicRoute(r.method, path, refused) : imageRoute(r) ?? { let (s, t, b) = route(r); return (s, t, Data(b.utf8)) }()
        let head = "HTTP/1.1 \(status) \(status == 200 ? "OK" : "Not Found")\r\nContent-Type: \(type)\r\nContent-Length: \(body.count)\r\nConnection: close\r\n\r\n"
        lock.lock(); let delay = r.path.hasPrefix("/v1/images/") ? imageDelay : r.path.hasPrefix("/v1/transcribe") ? transcribeDelay : 0; lock.unlock()
        queue.asyncAfter(deadline: .now() + delay) { c.send(content: Data(head.utf8) + body, completion: .contentProcessed { _ in c.cancel() }) }
    }

    /// Sends the events one by one, `pause` seconds apart; stops when the app hangs up.
    private func play(_ c: NWConnection, _ events: ArraySlice<String>, pause: TimeInterval) {
        guard let first = events.first else {
            return c.send(content: nil, contentContext: .finalMessage, isComplete: true, completion: .contentProcessed { _ in c.cancel() })
        }
        c.send(content: Data(first.utf8), completion: .contentProcessed { [weak self] e in
            guard e == nil, let self else { return c.cancel() }
            let rest = events.dropFirst()
            if pause > 0, !rest.isEmpty { self.queue.asyncAfter(deadline: .now() + pause) { self.play(c, rest, pause: pause) } }
            else { self.play(c, rest, pause: pause) }
        })
    }

    /// Everything of Anthropic's but the message stream: the model list, and its error shape.
    private static func anthropicRoute(_ method: String, _ path: String, _ refused: (Int, String, String)?) -> (Int, String, Data) {
        if refused == nil, method == "GET", path == "/v1/models" {
            let m: [String: Any] = ["type": "model", "id": StubAnthropic.model, "display_name": "Stub", "created_at": "2026-01-01T00:00:00Z"]
            return (200, "application/json", Data(json(["data": [m], "has_more": false, "first_id": StubAnthropic.model, "last_id": StubAnthropic.model]).utf8))
        }
        let (status, type, message) = refused ?? (404, "not_found_error", "Not found")
        return (status, "application/json", Data(json(["type": "error", "error": ["type": type, "message": message], "request_id": "req_stub"]).utf8))
    }

    private static func json(_ o: Any) -> String {
        String(decoding: (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{}".utf8), as: UTF8.self)
    }

    private func route(_ r: Recorded) -> (Int, String, String) {
        let path = String(r.path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
        let query = r.path.contains("?") ? String(r.path.split(separator: "?", maxSplits: 1)[1]) : ""
        let ok = "application/json"
        lock.lock(); let questionPost = path.hasPrefix("/v1/asks/") && questionCards.contains { $0["id"] as? String == String(path.dropFirst(9)) }; lock.unlock()
        switch (r.method, path) {
        case ("GET", _) where path.hasSuffix("/json") && !path.hasPrefix("/v1/"):   // a relay's poll (setRelayMessages)
            lock.lock(); defer { lock.unlock() }
            let topic = String(path.dropFirst().dropLast(5)), since = query.split(separator: "&").first { $0.hasPrefix("since=") }.flatMap { Int($0.dropFirst(6)) } ?? 0
            let rows = (relayMessages[topic] ?? []).enumerated().filter { since > 1_000_000_000 || $0.offset + 1 > since }
            return (200, ok, rows.map { Self.json(["id": String($0.offset + 1), "event": "message", "message": $0.element]) }.joined(separator: "\n"))
        case ("GET", "/v1/status"):
            lock.lock(); defer { lock.unlock() }
            var st: [String: Any] = ["now": ["text": _workerStatus, "t": Date().timeIntervalSince1970 * 1000], "recent": [],
                                     "terminal": _terminal, "terminalLive": _terminal, "desk": _desk, "deskLive": _desk,
                                     "sessions": true]
            if let e = deployEnds, e > Date() { st["deployInMs"] = Int(e.timeIntervalSinceNow * 1000) }
            if deployHeld { st["deployHold"] = true }
            if let l = _aiLive { st["aiLive"] = l }
            if let s = _aiSeenAt { st["aiSeenAt"] = s }
            if _decides { st["decideUrl"] = "http://127.0.0.1:\(_port)" }
            if !questionCards.isEmpty { st["cards"] = questionCards }
            if !askCards.isEmpty { st["asks"] = askCards }
            if _appBoard { st["appBoard"] = true }
            if let a = _activity { st["activity"] = a }
            return (200, ok, Self.json(st))
        case ("GET", "/v1/board/thread"):   // bridge/board.mjs boardThread's shape: his messages and the notes by time, with a rev
            lock.lock(); defer { lock.unlock() }
            let msgs: [[String: Any]] = sentTexts.map { m in
                var d: [String: Any] = ["kind": "msg", "id": m.id, "t": m.t, "text": m.text, "receivedAt": m.t]
                if let dev = m.device { d["device"] = dev }
                return d
            }
            let ns: [[String: Any]] = notes.map { n in
                var d: [String: Any] = ["kind": "note", "id": n.id, "t": n.t, "from": n.from ?? "terminal", "text": n.text]
                if n.routine { d["routine"] = true }
                if !n.images.isEmpty { d["images"] = n.images }
                if let r = n.replyTo { d["replyTo"] = r }
                return d
            }
            let rows = (msgs + ns).sorted { ($0["t"] as? Double ?? 0) < ($1["t"] as? Double ?? 0) }
            let rev = "r\(sentTexts.count)-\(notes.count)-\(noteSeq)"
            let since = query.split(separator: "&").compactMap { $0.hasPrefix("since=") ? String($0.dropFirst(6)) : nil }.first
            if since == rev { return (200, ok, Self.json(["unchanged": true, "rev": rev, "build": ""])) }
            return (200, ok, Self.json(["rev": rev, "rows": rows, "more": false, "build": ""]))
        case ("POST", _) where questionPost:
            lock.lock(); defer { lock.unlock() }
            let id = String(path.dropFirst(9))
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            guard let a = b["answers"] as? [String: Any], !a.isEmpty else { return (400, ok, Self.json(["error": ["message": "answers required"]])) }
            questionCards.removeAll { $0["id"] as? String == id }
            let flat = a.mapValues { v -> String in (v as? [String])?.joined(separator: ", ") ?? (v as? String ?? "") }
            return (200, ok, Self.json(["id": id, "status": "answered", "decision": NSNull(), "answers": flat]))
        case ("POST", _) where path.hasPrefix("/v1/asks/") && !questionPost:
            lock.lock(); defer { lock.unlock() }
            let id = String(path.dropFirst(9))
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            guard let d = b["decision"] as? String, d == "allow" || d == "deny" else { return (400, ok, Self.json(["error": ["message": "decision must be allow or deny"]])) }
            if _askDecisions.contains(where: { $0.id == id }) { return (409, ok, Self.json(["error": ["message": "already decided"]])) }
            guard askCards.contains(where: { $0["id"] as? String == id }) else { return (404, ok, Self.json(["error": ["message": "no such card"]])) }
            askCards.removeAll { $0["id"] as? String == id }
            _askDecisions.append((id, d))
            if let f = _onDecision { queue.async { f(id, d) } }
            return (200, ok, Self.json(["id": id, "status": d == "allow" ? "allowed" : "denied", "decision": d]))
        case ("POST", "/v1/deploy"):   // like the bridge: hold applies on its own, inSec 0 cancels the countdown
            lock.lock(); defer { lock.unlock() }
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            if let h = b["hold"] as? Bool { deployHeld = h }
            let sec = max(0, min(120, (b["inSec"] as? Int) ?? 0))
            deployEnds = sec > 0 ? Date().addingTimeInterval(Double(sec)) : nil
            deployApp = b["app"] as? String
            return (200, ok, Self.json(["inSec": sec, "hold": deployHeld]))
        case ("GET", "/v1/inbox"):
            lock.lock(); defer { lock.unlock() }
            let since = Int(query.split(separator: "&").compactMap { $0.hasPrefix("since=") ? Int($0.dropFirst(6)) : nil }.first ?? 0)
            let fresh = notes.filter { $0.id > since }
            let list: [[String: Any]] = fresh.map { n in
                var d: [String: Any] = ["id": n.id, "text": n.text, "t": n.t]
                if let f = n.from { d["from"] = f }
                if n.routine { d["routine"] = true }
                if !n.images.isEmpty { d["images"] = n.images }
                if let r = n.replyTo { d["replyTo"] = r }
                return d
            }
            var out: [String: Any] = ["last": noteSeq, "notes": list]
            if !rowTicks.isEmpty || !otherRows.isEmpty { out["ticks"] = rowTicks.map { r -> [String: Any] in
                var d: [String: Any] = ["id": r.id, "t": r.t, "receivedAt": r.t]
                if r.delivered || r.read { d["deliveredAt"] = r.t + 1 }
                if r.read { d["readAt"] = r.t + 2 }
                if let e = rowReactions[r.id] { d["reaction"] = e }
                return d } + otherRows.map { ["id": $0.id, "t": $0.t, "receivedAt": $0.t, "text": $0.text, "device": $0.device] } }
            return (200, ok, Self.json(out))
        case ("GET", "/v1/usage"):
            lock.lock(); defer { lock.unlock() }
            guard let u = usage else { return (404, ok, Self.json(["error": ["message": "stub: no usage"]])) }
            return (200, ok, Self.json(u))
        case ("GET", "/v1/terminal"):
            return (200, ok, Self.json(["messages": []]))
        case ("POST", "/v1/inbox/react"):   // his tapback (#1814): taken, like the bridge; the test reads it from `requests`
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            return (200, ok, Self.json(["ok": true, "note": b["note"] ?? 0, "reaction": b["emoji"] ?? ""]))
        case ("POST", "/v1/terminal"):
            lock.lock(); defer { lock.unlock() }
            sendSeq += 1
            let sent = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any]
            sentTexts.append((sendSeq, Date().timeIntervalSince1970 * 1000, sent?["text"] as? String ?? "", r.headers["x-nr-device"]))
            if ackSends {
                noteSeq += 1
                notes.append((noteSeq, "Got it (#\(sendSeq)).", "terminal", Date().timeIntervalSince1970 * 1000, true, [], nil))
                rowTicks.append((sendSeq, Date().timeIntervalSince1970 * 1000, false, false))
            }
            if let f = _onSend { let words = sent?["text"] as? String ?? ""; queue.async { f(words) } }
            return (200, ok, Self.json(["id": sendSeq, "now": ["text": _workerStatus, "t": Date().timeIntervalSince1970 * 1000]]))
        case (_, "/v1/terminal-prefs"):
            return (200, ok, Self.json(["advisor": "opus", "builder": "sonnet"]))
        case ("GET", "/v1/agents"):
            lock.lock(); defer { lock.unlock() }
            func param(_ k: String) -> String? { query.split(separator: "&").compactMap { $0.hasPrefix(k + "=") ? String($0.dropFirst(k.count + 1)) : nil }.first }
            let isFinished: ([String: Any]) -> Bool = { ["done", "failed", "stopped"].contains($0["state"] as? String ?? "") }
            let at: ([String: Any]) -> Double = { ($0["finishedAt"] as? Double) ?? ($0["endedAt"] as? Double) ?? ($0["startedAt"] as? Double) ?? 0 }
            let total = agentRows.filter(isFinished).count + archivedRows.count
            let counts = Self.agentCounts(agentRows, archived: archivedRows.count, now: Date().timeIntervalSince1970 * 1000)
            if param("finished") == "1" {
                let before = Double(param("before") ?? "") ?? 0, limit = Int(param("limit") ?? "") ?? 50
                let rows = (agentRows.filter(isFinished) + archivedRows).filter { before == 0 || at($0) < before }.sorted { at($0) > at($1) }
                return (200, ok, Self.json(["last": agentsLast, "agents": Array(rows.prefix(limit)), "more": rows.count > limit, "finished": total, "counts": counts]))
            }
            let since = Int(param("since") ?? "") ?? 0
            return (200, ok, Self.json(["last": agentsLast, "agents": agentRows.filter { ($0["rev"] as? Int ?? 0) > since }, "finished": total, "counts": counts]))
        case ("GET", "/v1/todos/graph"):
            lock.lock(); defer { lock.unlock() }
            guard let g = todoGraph else { return (404, ok, Self.json(["error": ["message": "not found"]])) }
            return (200, ok, Self.json(g))
        case ("GET", "/v1/todos"):
            lock.lock(); defer { lock.unlock() }
            let since = query.split(separator: "&").compactMap { $0.hasPrefix("since=") ? Int($0.dropFirst(6)) : nil }.first
            let hint: [String: Any] = changeRows.isEmpty && changesHiddenRepo + changeHiddenAge == 0 ? [:] : ["changes": changesLast]   // #1977: only while changes exist (#1998: or the filters hide some)
            if since == todosLast { return (200, ok, Self.json(["last": todosLast, "unchanged": true].merging(hint) { a, _ in a })) }
            return (200, ok, Self.json(["last": todosLast, "todos": todoRows].merging(hint) { a, _ in a }))
        case ("GET", "/v1/changes"):
            lock.lock(); defer { lock.unlock() }
            let since = query.split(separator: "&").compactMap { $0.hasPrefix("since=") ? Int($0.dropFirst(6)) : nil }.first
            if since == changesLast {
                var page: [String: Any] = ["last": changesLast, "unchanged": true]
                if let c = changesCheckedAt { page["checkedAt"] = c }
                return (200, ok, Self.json(page))
            }
            return (200, ok, Self.json(changesPage()))
        case ("POST", "/v1/changes/filters/dry-run"):   // to-do #195: the counts the test set, one per patch; nothing changes
            lock.lock(); defer { lock.unlock() }
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            _changeDryRuns.append(b)
            let patches = b["patches"] as? [[String: Any]] ?? []
            if patches.isEmpty { return (400, ok, Self.json(["error": ["message": "a dry run is {patches: [...]}"]])) }
            let leave: [[String: Any]] = patches.map { p in
                let n = ((p["ignoreAdd"] as? [String]) ?? []).reduce(0) { $0 + (changeDryRun[$1.lowercased()] ?? 0) }
                return ["leave": n, "repo": n, "age": 0, "ids": [String]()]
            }
            return (200, ok, Self.json(["last": changesLast, "leave": leave]))
        case ("POST", "/v1/changes/filters"):   // #1998: a patch, like the bridge (remove, add, age); answers the whole list
            lock.lock(); defer { lock.unlock() }
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            _changeFilterPatches.append(b)
            guard var f = changeFilters else { return (404, ok, Self.json(["error": ["message": "not found"]])) }
            if changeFiltersFail { return (503, ok, Self.json(["error": ["message": "the bridge is busy"]])) }
            let lc = { (x: Any?) in ((x as? String) ?? "").lowercased() }
            for e in (b["ignoreRemove"] as? [String]) ?? [] {
                f.ignoreRepos.removeAll { $0.lowercased() == e.lowercased() }
                let back = changeHiddenRows.filter { lc($0["repo"]) == e.lowercased() }
                changeHiddenRows.removeAll { lc($0["repo"]) == e.lowercased() }
                changeRows += back
            }
            for e in (b["ignoreAdd"] as? [String]) ?? [] where !f.ignoreRepos.contains(where: { $0.lowercased() == e.lowercased() }) {
                f.ignoreRepos.append(e)
                for (i, row) in changeRows.enumerated() where lc(row["repo"]) == e.lowercased() {
                    let pin: String? = row["waited"] != nil ? "wait" : row["agent"] != nil ? "agent" : row["keep"] != nil ? "keep" : nil   // `waited: true`: a to-do waits on it
                    if let pin { changeRows[i]["pin"] = pin; changeRows[i]["filtered"] = "repo" }
                }
                let gone = changeRows.filter { lc($0["repo"]) == e.lowercased() && $0["pin"] == nil }
                changeHiddenRows += gone
                changeRows.removeAll { lc($0["repo"]) == e.lowercased() && $0["pin"] == nil }
            }
            if let d = b["maxAgeDays"] as? Int { f.maxAgeDays = d }
            changeFilters = f
            changesLast += 1; todosLast += 1
            return (200, ok, Self.json(changesPage()))
        case ("GET", "/v1/board/notices"):   // like the bridge, but never held: no since, or another boot, is the head
            lock.lock(); defer { lock.unlock() }
            if noticesMissing { return (404, ok, Self.json(["error": ["message": "not found"]])) }
            func param(_ k: String) -> String? { query.split(separator: "&").compactMap { $0.hasPrefix(k + "=") ? String($0.dropFirst(k.count + 1)) : nil }.first }
            let sameBoot = param("boot") == _noticeBoot
            if sameBoot, let a = param("ack").flatMap({ Int($0) }) { _noticeAcks.append(a) }
            let since = sameBoot ? param("since").flatMap { Int($0) } : nil
            let list = since.map { s in noticeList.filter { ($0["n"] as? Int ?? 0) > s } } ?? []
            return (200, ok, Self.json(["last": noticeSeq, "boot": _noticeBoot, "notices": list]))
        case ("GET", "/v1/desk"):
            lock.lock(); defer { lock.unlock() }
            return (200, ok, Self.json(["last": deskRows.compactMap { $0["t"] as? Double }.max() ?? 0, "rows": deskRows]))
        case ("GET", "/v1/models"):
            return (200, ok, Self.json(["data": BridgeModels.ids.map { ["id": $0] }]))
        case ("POST", "/v1/app-state"):
            return (200, ok, "{}")
        case ("GET", "/v1/jobs"):
            lock.lock(); defer { lock.unlock() }
            return (200, ok, Self.json(["ok": true, "running": 0, "terminal": _terminal, "transcribe": transcribeInstalled]))
        case ("POST", "/v1/transcribe"):
            lock.lock(); defer { lock.unlock() }
            guard transcribeInstalled else { return (503, ok, Self.json(["error": ["message": "transcription engine not installed"], "install": true])) }
            return (200, ok, Self.json(["text": transcribeText, "engine": "whisper-large-v3-turbo", "ms": 5]))
        case ("POST", "/v1/shot"):
            lock.lock(); defer { lock.unlock() }
            // a name in the bridge's own form (the board draws only those as thumbnails, story #277 review)
            let name = "2026-12-11T10-20-30-123Z" + (shots.isEmpty ? "" : "-\(min(shots.count, 99))") + ".png"
            shots[name] = r.rawBody
            return (200, ok, Self.json(["path": "/tmp/" + name]))
        case ("POST", "/v1/file"):   // story #277: any file, as bridge/files.mjs answers it (no file is written)
            lock.lock(); defer { lock.unlock() }
            guard !r.rawBody.isEmpty else { return (400, ok, Self.json(["error": ["message": "an empty file"]])) }
            guard r.rawBody.count <= BoardRelay.fileMax else { return (413, ok, Self.json(["error": ["message": "too big: a file is at most 10 MB"]])) }
            let raw = query.split(separator: "&").first { $0.hasPrefix("name=") }.map { String($0.dropFirst(5)).removingPercentEncoding ?? "" } ?? ""
            let name = raw.isEmpty ? "file" : raw
            let ext = (name as NSString).pathExtension.lowercased()
            let p = "/tmp/stub-files/\(files.count + 1)" + (ext.isEmpty ? ".bin" : "." + ext)
            files[p] = r.rawBody
            let n = r.rawBody.count, size = n < 1024 ? "\(n) B" : n < 1024 * 1024 ? "\(Int((Double(n) / 1024).rounded())) KB" : String(format: "%.1f MB", Double(n) / 1_048_576)
            return (200, ok, Self.json(["path": p, "name": name, "size": n, "line": "(file: \(p), \(name), \(size))"]))
        default:
            break
        }
        if r.method == "POST", path.hasPrefix("/v1/agents/"), path.hasSuffix("/action") {   // the panel's Pause/Resume (#1586)
            lock.lock(); defer { lock.unlock() }
            if agentActionStatus != 200 { return (agentActionStatus, ok, Self.json(["error": ["message": "stub refused"]])) }
            let id = String(path.dropFirst("/v1/agents/".count).dropLast("/action".count)).removingPercentEncoding ?? ""
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            guard let i = agentRows.firstIndex(where: { $0["id"] as? String == id }) else { return (404, ok, Self.json(["error": ["message": "no such agent"]])) }
            agentsLast += 1
            if b["action"] as? String == "seen" {   // the bridge marks the row itself (#1702): it moves to Finished
                agentRows[i]["show"] = ["group": "finished", "kind": "stopped", "tone": "grey", "line": "Stopped early \u{b7} {when}", "step": false] as [String: Any]
            } else { agentRows[i]["pending"] = b["action"] as? String }
            agentRows[i]["rev"] = agentsLast
            return (200, ok, Self.json(["last": agentsLast, "agent": agentRows[i], "queued": true]))
        }
        if r.method == "POST", path.hasPrefix("/v1/todos/"), path.hasSuffix("/action") {   // the To-do panel's tick and swipe (#1856)
            lock.lock(); defer { lock.unlock() }
            let id = Int(path.dropFirst("/v1/todos/".count).dropLast("/action".count)) ?? -1
            let b = (try? JSONSerialization.jsonObject(with: Data(r.body.utf8))) as? [String: Any] ?? [:]
            guard let i = todoRows.firstIndex(where: { $0["id"] as? Int == id }) else { return (404, ok, Self.json(["error": ["message": "no such to-do"]])) }
            // bridge/todos.mjs todosAct: an issue or plan row, and a question card's row, are never ticked, un-ticked, deleted or
            // moved by hand (400, the bridge's words).
            let src = todoRows[i]["source"] as? String ?? "quick", act = b["action"] as? String ?? ""
            if ["done", "undo", "delete", "foryou"].contains(act) {
                if src == "issue" || src == "plan" {
                    return (400, ok, Self.json(["error": ["message": "#\(id) comes from its \(src) (\(todoRows[i]["repo"] as? String ?? "?")); it is done when the \(src) says so, not by hand"]]))
                }
                if src == "question", let a = todoRows[i]["ask"] as? String, !a.isEmpty {
                    return (400, ok, Self.json(["error": ["message": "#\(id) is a question card: answer it in the chat card (or on the row); it leaves the list when the card closes"]]))
                }
            }
            if b["action"] as? String == "unblock" && todoUnblockRefused { return (403, ok, Self.json(["error": ["message": "agent reports are taken only from this Mac (127.0.0.1)"]])) }
            todosLast += 1
            switch b["action"] as? String {
            case "delete": todoRows.remove(at: i); return (200, ok, Self.json(["last": todosLast, "todo": NSNull()]))
            case "foryou": todoRows[i]["kind"] = "for-you"
            case "done":
                let now = Date().timeIntervalSince1970 * 1000
                todoRows[i]["done"] = true; todoRows[i]["doneAt"] = now
                todoRows[i]["blocks"] = nil
                for j in todoRows.indices {   // the bridge's settle (#1953): a wait on it is over; a row with none left is ready
                    if var bl = todoRows[j]["blocks"] as? [Int] { bl.removeAll { $0 == id }; todoRows[j]["blocks"] = bl.isEmpty ? nil : bl }
                    guard var w = todoRows[j]["waits"] as? [[String: Any]] else { continue }
                    w.removeAll { $0["todo"] as? Int == id }
                    if w.isEmpty { todoRows[j]["waits"] = nil; todoRows[j]["depth"] = nil; todoRows[j]["readyAt"] = now }
                    else { todoRows[j]["waits"] = w }
                }
            case "undo": todoRows[i]["done"] = false; todoRows[i]["doneAt"] = nil
            case "unblock":   // Move to ready (build 2): every wait goes; the rows it waited on no longer list it
                todoRows[i]["waits"] = nil; todoRows[i]["depth"] = nil; todoRows[i]["readyAt"] = Date().timeIntervalSince1970 * 1000
                for j in todoRows.indices { if var bl = todoRows[j]["blocks"] as? [Int] { bl.removeAll { $0 == id }; todoRows[j]["blocks"] = bl.isEmpty ? nil : bl } }
            case "order": let n = b["order"] as? Int ?? 0; todoRows[i]["order"] = n > 0 ? n : nil
            default: return (400, ok, Self.json(["error": ["message": "bad action"]]))
            }
            return (200, ok, Self.json(["last": todosLast, "todo": todoRows[i]]))
        }
        if path.hasPrefix("/v1/sessions/") {
            if r.method == "GET" { return (200, ok, Self.json(["turns": 0, "tokens": 0, "cost": 0])) }
            if r.method == "DELETE" { return (200, ok, "{}") }
            if r.method == "POST", path.hasSuffix("/compact") {
                return (200, ok, Self.json(["turnsBefore": 0, "turnsAfter": 0, "tokensBefore": 0, "tokensAfter": 0]))
            }
        }
        if path.hasPrefix("/v1/jobs/") {
            if r.method == "DELETE" { return (200, ok, "{}") }
            return (404, ok, Self.json(["error": ["message": "no such job"]]))   // GET: nothing to resume
        }
        return (404, ok, Self.json(["error": ["message": "stub: no route \(r.method) \(path)"]]))
    }

    private func imageRoute(_ r: Recorded) -> (Int, String, Data)? {
        guard r.method == "GET", r.path.hasPrefix("/v1/images/") || r.path.hasPrefix("/v1/shots/") else { return nil }
        let shot = r.path.hasPrefix("/v1/shots/")
        let id = String(r.path.dropFirst((shot ? "/v1/shots/" : "/v1/images/").count)).removingPercentEncoding ?? ""
        lock.lock(); let d = shot ? shots[id] : images[id]; lock.unlock()
        guard let d else { return (404, "application/json", Data(#"{"error":{"message":"no such image"}}"#.utf8)) }
        return (200, "image/png", d)
    }
}

enum BridgeModels { static let ids = ["claude-code-sonnet", "claude-code-opus", "claude-code-haiku", "claude-code-fable"] }
