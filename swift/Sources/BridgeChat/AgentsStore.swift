import Foundation
import Observation

/// One line of an agent's thread with the main session (bridge/agents.mjs `messages`).
public struct AgentMessage: Codable, Equatable, Sendable {
    public var at: Double
    /// "main" (the main session to the agent) or "agent" (back).
    public var from: String
    public var text: String
    public var fromMain: Bool { from == "main" }
}

/// What a row shows (#1702): decided once on the bridge (bridge/agents.mjs agentShow) so the app and the web panel say the
/// same words. `line` is the sentence, with time tokens the client fills because they tick ({last-ago}, {last}, {state},
/// {when}, {ship}, {stall}, {tick}).
public struct AgentShow: Codable, Equatable, Sendable {
    /// look (needs a look), working, idle (not started, paused) or finished.
    public var group: String
    /// card, stopped-early, failed, quiet, working, waiting, queued, paused, done, to-install, installed, stopped: picks the icon.
    public var kind: String
    /// green (working by itself), orange (look at this), red (failed), grey (not moving).
    public var tone: String
    public var line: String
    /// False when the row's status line would only repeat the sentence.
    public var step: Bool
    /// A batch job's count while it works (#1786): the row draws a thin bar. Nil when there is none, or a bad one.
    public var bar: AgentBar?
    /// Working's tier (#1836): 0 working now (a recent step), 1 waiting on its tests or background work, 2 grey (its report,
    /// quiet). The bridge holds a new tier 20 s before sending it, so rows do not bounce. 0 when absent (an older bridge).
    public var rank: Int

    public static let groups: Set<String> = ["look", "working", "idle", "finished"]

    public init(group: String, kind: String, tone: String, line: String, step: Bool = true, bar: AgentBar? = nil, rank: Int = 0) {
        self.group = group; self.kind = kind; self.tone = tone; self.line = line; self.step = step; self.bar = bar; self.rank = rank
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        group = try c.decode(String.self, forKey: .group)
        line = try c.decode(String.self, forKey: .line)
        kind = (try? c.decodeIfPresent(String.self, forKey: .kind)) ?? ""
        tone = (try? c.decodeIfPresent(String.self, forKey: .tone)) ?? "grey"
        step = (try? c.decodeIfPresent(Bool.self, forKey: .step)) ?? true
        bar = (try? c.decodeIfPresent(AgentBar.self, forKey: .bar)).flatMap { $0.total > 0 && $0.done >= 0 ? $0 : nil }
        rank = ((try? c.decodeIfPresent(Int.self, forKey: .rank)) ?? nil).flatMap { (0...9).contains($0) ? $0 : nil } ?? 0
    }
}

/// `show.bar` (#1786): done of total, from `--agent-progress` / nr-progress; the bridge sends it only while the row works.
public struct AgentBar: Codable, Equatable, Sendable {
    public var done: Int
    public var total: Int
    /// Every step ticked, no report yet (to-do #324): drawn grey, never a full green bar.
    public var open: Bool?
    public init(done: Int, total: Int, open: Bool? = nil) { self.done = done; self.total = total; self.open = open }
    /// 0...1 (a count past the total is full).
    public var fraction: Double { total > 0 ? min(1, max(0, Double(done) / Double(total))) : 0 }
}

/// Whether a finished builder's work is on his device (`--agent-ship`): state pending or installed.
public struct AgentShip: Codable, Equatable, Sendable {
    public var state: String
    public var text: String?
    public var at: Double?
    public init(state: String, text: String? = nil, at: Double? = nil) { self.state = state; self.text = text; self.at = at }
}

/// Files changed in the agent's folders between its start and its stop (a count, not proof of whose they are).
public struct AgentUnsaved: Codable, Equatable, Sendable {
    public var n: Int
    public var repo: String
    public init(n: Int, repo: String) { self.n = n; self.repo = repo }
    public var text: String { "Left \(n) unsaved file\(n == 1 ? "" : "s") in \(repo)." }
}

/// The open card this agent waits on (the bridge joins it onto the row).
/// A stalled row (to-do #176, bridge/agents.mjs agentStallOf): why ("waiting-permission" or "silent") and since when; the
/// line's {stall} token reads its clock.
public struct AgentStall: Codable, Equatable, Sendable {
    public var reason: String
    public var since: Double
    public init(reason: String, since: Double) { self.reason = reason; self.since = since }
}

public struct AgentAsk: Codable, Equatable, Sendable {
    public var id: String
    public var kind: String?
    public var what: String?
}

/// One subagent of the main Claude session, as the session reported it (`--agent-start` ... `--agent-done`). Times are epoch ms.
public struct AgentRun: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var label: String
    public var model: String
    public var app: String?
    /// running, waiting, paused, done, failed or stopped.
    public var state: String
    public var startedAt: Double
    public var endedAt: Double?
    /// When it entered done, failed or stopped (#1644); an older bridge leaves it out, so `finishTime` falls back to the end.
    public var finishedAt: Double?
    public var brief: String
    public var status: String?
    public var report: String?
    /// A Pause/Resume tap the main session has not answered yet: "pause" or "resume" (#1586).
    public var pending: String?
    public var messages: [AgentMessage]
    public var rev: Int
    /// What the row shows, from the bridge; nil from an older bridge (then `fallbackShow`).
    public var show: AgentShow?
    /// Its last event, and when it entered its state (automatic rows): the sentence's ticking times.
    public var lastAt: Double?
    public var stateAt: Double?
    public var ship: AgentShip?
    public var unsaved: AgentUnsaved?
    public var ask: AgentAsk?
    /// Pictures the agent made (`--agent-image`, #1653): ids in the notes' image store, fetched from GET /v1/images/<id>.
    public var images: [NoteImage]?
    /// Where its work is (#2001), each checked on the bridge (bridge/agents.mjs agentLinks): the repo folder, the branch, the
    /// worktree path, the change it made (a Changes row id: the title, ref and url come from GET /v1/changes), the commits
    /// it pushed (short hashes) and the message that started it. `aka`: the Claude agent id a hand-made row took (a to-do
    /// may wait on either).
    public var repo: String?
    public var branch: String?
    public var worktree: String?
    public var change: String?
    public var commits: [String]?
    public var fromMsg: Int?
    public var aka: String?
    /// The Work panel: "agent" (a subagent or a hand-made row), "job" (a one-off background command), "service" (one meant to run until stopped) or "workflow"; an
    /// older bridge sends none (an agent). A job's last output lines (data) and its exit code.
    public var worker: String?
    public var tail: [String]?
    public var exit: Int?
    /// The taps the bridge takes on this row now ("seen", "pause", "resume": bridge/agents.mjs agentActions; convention
    /// audit B2). nil from an older bridge: `taps` falls back to the old rule.
    public var actions: [String]?
    /// Roundhouse's own plumbing (a system job): never listed in the app (the board hides it by default too).
    public var system: Bool = false
    /// Stalled since (to-do #176): nil for a row that is not.
    public var stall: AgentStall?
    /// The newest step tick (to-do #313): the line's {tick} token.
    public var tickAt: Double?
    /// When a timer job (a bare `sleep N`) ends (to-do #994): the line's {timer} token.
    public var timerEnd: Double?
    /// What a tap may ask: the bridge's list; an older bridge's row: Pause on a running agent, Resume on a paused one,
    /// Seen on a row that waits to be seen; a kind the app does not know: nothing.
    public var taps: [String] {
        if let actions { return actions }
        if !AgentLook.known(shown.kind) { return [] }
        var out: [String] = []
        if shown.group != "finished" && ["stopped-early", "quiet", "long"].contains(shown.kind) { out.append("seen") }
        if isAgent && running { out.append("pause") }
        if isAgent && paused { out.append("resume") }
        return out
    }
    public var isAgent: Bool { worker != "job" && worker != "service" && worker != "workflow" }
    public var workerTag: String { worker == "job" ? "Job" : worker == "service" ? "Service" : worker == "workflow" ? "Workflow" : "Agent" }
    /// A Job or Workflow row is one line until opened: how it ended ("done · exit 0", "failed · exit 3", "stopped") in
    /// place of the elapsed time, nil while it runs; a failed one's last output line, the one time it shows closed.
    public var jobEndText: String? {
        guard !isAgent, shown.group == "finished" else { return nil }
        let k = shown.kind, word = k == "failed" ? "failed" : (k == "stopped" || k == "quiet") ? "stopped" : "done"
        return exit.map { "\(word) \u{00b7} exit \($0)" } ?? word
    }
    public var jobFailLine: String? { !isAgent && shown.kind == "failed" ? tail?.last(where: { !$0.isEmpty }) : nil }
    /// Pictures the row's strip shows (#1653): the newest first, at most this many. The full-size viewer swipes the same ones.
    public static let rowImagesMax = 4
    public var rowImages: [NoteImage] { Array((images ?? []).reversed().prefix(Self.rowImagesMax)) }

    public var running: Bool { state == "running" }
    public var paused: Bool { state == "paused" }
    /// The state ended (done, failed, stopped), whatever tab the row shows under.
    public var ended: Bool { Self.finishedStates.contains(state) }
    public static let finishedStates: Set<String> = ["done", "failed", "stopped"]
    /// The Finished tab's rows (#1644, #1702): the shown group, not the state, so a row that stopped early stays under Now
    /// until it is seen.
    public var finished: Bool { shown.group == "finished" }
    /// The bridge's `show` when it is usable, else the fallback.
    public var shown: AgentShow {
        if let s = show, AgentShow.groups.contains(s.group) { return s }
        return fallbackShow
    }
    /// What a row shows when the bridge sent no usable `show`: placed by its state, but its sentence is "Unknown state", never
    /// one of the app's own (to-do #195; the bridge always sends one). web/agents.js aiAgentFallbackShow and the board's
    /// fallbackShow are the twins (tests/fixtures/parity/agents.json "old bridge" rows).
    public var fallbackShow: AgentShow {
        let line = "Unknown state"
        switch state {
        case "running": return AgentShow(group: "working", kind: "working", tone: "green", line: line)
        case "waiting": return AgentShow(group: "working", kind: "waiting", tone: "green", line: line)
        case "queued": return AgentShow(group: "idle", kind: "queued", tone: "grey", line: line)
        case "paused": return AgentShow(group: "idle", kind: "paused", tone: "grey", line: line)
        case "done": return AgentShow(group: "finished", kind: "done", tone: "grey", line: line)
        case "failed": return AgentShow(group: "finished", kind: "failed", tone: "red", line: line)
        case "stopped": return AgentShow(group: "finished", kind: "stopped", tone: "grey", line: line)
        default: return AgentShow(group: "idle", kind: "unknown", tone: "grey", line: line)
        }
    }
    /// The one time spec (TimeText; to-do #195).
    public static func spanText(_ ms: Double) -> String { TimeText.span(ms) }
    public static func agoText(_ ms: Double) -> String { TimeText.ago(ms) }
    /// The row's sentence with its time tokens filled. A token whose time the row lacks takes its " · " part of the
    /// sentence with it; in the first part it reads "a while".
    public func line(now: Date = Date(), calendar: Calendar = .current) -> String {
        let t = now.timeIntervalSince1970 * 1000
        let vals: [(String, String?)] = [
            ("last-ago", lastAt.map { Self.agoText(t - $0) }), ("last", lastAt.map { Self.spanText(t - $0) }), ("state", stateAt.map { Self.spanText(t - $0) }),
            ("when", finishTime > 0 ? Self.finishedText(finishTime, now: now, calendar: calendar) : nil),
            ("ship", (ship?.at).map { Self.finishedText($0, now: now, calendar: calendar) }),
            ("stall", (stall?.since).map { Self.clockText($0, calendar: calendar) }),
            ("tick", tickAt.map { Self.spanText(t - $0) }),
            ("timer", timerEnd.map { "\(max(1, Int(ceil(($0 - t) / 60000)))) min" }),
        ]
        var parts: [String] = []
        for (i, part) in shown.line.components(separatedBy: " \u{b7} ").enumerated() {
            var out = part, drop = false
            for (k, v) in vals where out.contains("{\(k)}") {
                if v == nil && i > 0 { drop = true; break }
                out = out.replacingOccurrences(of: "{\(k)}", with: v ?? "a while")
            }
            if !drop { parts.append(out) }
        }
        return parts.joined(separator: " \u{b7} ")
    }
    /// The Finished tab's order key: finishedAt, else the end, else the start.
    public var finishTime: Double { finishedAt ?? endedAt ?? startedAt }

    public init(id: String, label: String, model: String = "", app: String? = nil, state: String = "running", startedAt: Double,
                endedAt: Double? = nil, finishedAt: Double? = nil, brief: String = "", status: String? = nil, report: String? = nil,
                pending: String? = nil, messages: [AgentMessage] = [], rev: Int = 0, show: AgentShow? = nil, lastAt: Double? = nil,
                stateAt: Double? = nil, ship: AgentShip? = nil, unsaved: AgentUnsaved? = nil, ask: AgentAsk? = nil, images: [NoteImage]? = nil,
                repo: String? = nil, branch: String? = nil, worktree: String? = nil, change: String? = nil, commits: [String]? = nil,
                fromMsg: Int? = nil, aka: String? = nil, worker: String? = nil, tail: [String]? = nil, exit: Int? = nil) {
        self.id = id; self.label = label; self.model = model; self.app = app; self.state = state; self.startedAt = startedAt
        self.endedAt = endedAt; self.finishedAt = finishedAt; self.brief = brief; self.status = status; self.report = report
        self.pending = pending; self.messages = messages; self.rev = rev
        self.show = show; self.lastAt = lastAt; self.stateAt = stateAt; self.ship = ship; self.unsaved = unsaved; self.ask = ask
        self.images = images
        self.repo = repo; self.branch = branch; self.worktree = worktree; self.change = change; self.commits = commits
        self.fromMsg = fromMsg; self.aka = aka; self.worker = worker; self.tail = tail; self.exit = exit
    }

    /// Tolerant: a field the bridge left out takes its default, so an older or newer bridge never empties the panel.
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = (try? c.decodeIfPresent(String.self, forKey: .label)) ?? id
        model = (try? c.decodeIfPresent(String.self, forKey: .model)) ?? ""
        app = try? c.decodeIfPresent(String.self, forKey: .app)
        state = ((try? c.decodeIfPresent(String.self, forKey: .state)) ?? nil) ?? "unknown"   // a broken row with no state: unknown, never healthy work (convention audit B1)
        startedAt = (try? c.decodeIfPresent(Double.self, forKey: .startedAt)) ?? 0
        endedAt = try? c.decodeIfPresent(Double.self, forKey: .endedAt)
        finishedAt = try? c.decodeIfPresent(Double.self, forKey: .finishedAt)
        brief = (try? c.decodeIfPresent(String.self, forKey: .brief)) ?? ""
        status = try? c.decodeIfPresent(String.self, forKey: .status)
        report = try? c.decodeIfPresent(String.self, forKey: .report)
        pending = try? c.decodeIfPresent(String.self, forKey: .pending)
        messages = (try? c.decodeIfPresent([AgentMessage].self, forKey: .messages)) ?? []
        rev = (try? c.decodeIfPresent(Int.self, forKey: .rev)) ?? 0
        show = try? c.decodeIfPresent(AgentShow.self, forKey: .show)
        lastAt = try? c.decodeIfPresent(Double.self, forKey: .lastAt)
        stateAt = try? c.decodeIfPresent(Double.self, forKey: .stateAt)
        ship = try? c.decodeIfPresent(AgentShip.self, forKey: .ship)
        unsaved = try? c.decodeIfPresent(AgentUnsaved.self, forKey: .unsaved)
        ask = try? c.decodeIfPresent(AgentAsk.self, forKey: .ask)
        images = try? c.decodeIfPresent([NoteImage].self, forKey: .images)
        repo = try? c.decodeIfPresent(String.self, forKey: .repo)
        branch = try? c.decodeIfPresent(String.self, forKey: .branch)
        worktree = try? c.decodeIfPresent(String.self, forKey: .worktree)
        change = try? c.decodeIfPresent(String.self, forKey: .change)
        commits = try? c.decodeIfPresent([String].self, forKey: .commits)
        fromMsg = try? c.decodeIfPresent(Int.self, forKey: .fromMsg)
        aka = try? c.decodeIfPresent(String.self, forKey: .aka)
        worker = try? c.decodeIfPresent(String.self, forKey: .worker)
        tail = (try? c.decodeIfPresent([String].self, forKey: .tail)).flatMap { $0.map { Array($0.prefix(5)) } }
        exit = try? c.decodeIfPresent(Int.self, forKey: .exit)
        actions = (try? c.decodeIfPresent([String].self, forKey: .actions)) ?? nil
        system = ((try? c.decodeIfPresent(Bool.self, forKey: .system)) ?? nil) ?? false
        stall = (try? c.decodeIfPresent(AgentStall.self, forKey: .stall)) ?? nil
        tickAt = try? c.decodeIfPresent(Double.self, forKey: .tickAt)
        timerEnd = try? c.decodeIfPresent(Double.self, forKey: .timerEnd)
    }

    /// Seconds from start to end, or to `now` for every row that has not ended (a waiting row too: it read "0s", #1702).
    public func elapsed(now: Date) -> TimeInterval {
        let end = endedAt ?? (ended ? startedAt : now.timeIntervalSince1970 * 1000)
        return max(0, (end - startedAt) / 1000)
    }

    /// "2:05 PM": a stalled row's since (the {stall} token); the board's Utils.Time.clock (to-do #932).
    public static func clockText(_ ms: Double, calendar: Calendar = .current) -> String {
        let c = calendar.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: ms / 1000))
        let h = c.hour ?? 0, m = c.minute ?? 0
        return "\(h % 12 == 0 ? 12 : h % 12):\(String(format: "%02d", m)) \(h < 12 ? "AM" : "PM")"
    }

    /// The Work panel's one way to say a time, the board's AgentsHelpers.clockAt (to-do #925, #932): "9:22 AM" today,
    /// "Yesterday 9:22 PM", "Dec 3 9:22 PM", "Dec 3 2025 9:22 PM" (another year).
    public static func finishedText(_ ms: Double, now: Date = Date(), calendar: Calendar = .current) -> String {
        let d = Date(timeIntervalSince1970: ms / 1000)
        let hm = clockText(ms, calendar: calendar)
        if calendar.isDate(d, inSameDayAs: now) { return hm }
        if let y = calendar.date(byAdding: .day, value: -1, to: now), calendar.isDate(d, inSameDayAs: y) { return "Yesterday \(hm)" }
        let c = calendar.dateComponents([.year, .month, .day], from: d)
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        let day = "\(months[max(0, min(11, (c.month ?? 1) - 1))]) \(c.day ?? 1)"
        let year = c.year == calendar.component(.year, from: now) ? "" : " \(c.year ?? 0)"
        return "\(day)\(year) \(hm)"
    }

    /// "42s", "4m 05s", "1h 02m".
    public static func elapsedText(_ s: TimeInterval) -> String {
        let t = Int(s)
        if t < 60 { return "\(t)s" }
        if t < 3600 { return String(format: "%dm %02ds", t / 60, t % 60) }
        return String(format: "%dh %02dm", t / 3600, (t % 3600) / 60)
    }
}

/// GET /v1/agents[?since=rev], or a Finished page (?finished=1&before=ms).
public struct AgentsPage: Decodable, Equatable, Sendable {
    public var last: Int
    public var agents: [AgentRun]
    /// Every finished row the bridge keeps, archived ones included (#1644); nil from an older bridge.
    public var finished: Int?
    /// A Finished page: older rows remain.
    public var more: Bool?
    /// The bridge's counts (agentsCounts): `finished` is the Finished tab's number (the rows it lists, archived ones too,
    /// no system jobs). nil from an older bridge.
    public var counts: AgentCounts?

    public init(last: Int, agents: [AgentRun], finished: Int? = nil, more: Bool? = nil, counts: AgentCounts? = nil) {
        self.last = last; self.agents = agents; self.finished = finished; self.more = more; self.counts = counts
    }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        last = try c.decode(Int.self, forKey: .last)
        agents = try c.decode([AgentRun].self, forKey: .agents)
        finished = (try? c.decodeIfPresent(Int.self, forKey: .finished)) ?? nil
        more = (try? c.decodeIfPresent(Bool.self, forKey: .more)) ?? nil
        counts = (try? c.decodeIfPresent(AgentCounts.self, forKey: .counts)) ?? nil
    }
    enum CodingKeys: String, CodingKey { case last, agents, finished, more, counts }
}

public struct AgentCounts: Decodable, Equatable, Sendable {
    public var finished: Int
    public var finishedAll: Int?
    /// Top-level agents that finished since the bridge's midnight; nil from an older bridge.
    public var finishedToday: Int?
    /// The Work tab's headline and pills as the bridge counted them; nil from an older bridge.
    public var now: AgentNowCounts?
    public init(finished: Int, finishedAll: Int? = nil, finishedToday: Int? = nil, now: AgentNowCounts? = nil) { self.finished = finished; self.finishedAll = finishedAll; self.finishedToday = finishedToday; self.now = now }
}

/// `counts.now` on GET /v1/agents (bridge/agents.mjs agentsCounts): live top-level workers (the worker limit's own count),
/// workers not started, rows of any kind under Needs a look, jobs no listed agent started, jobs drawn under their agent,
/// services, services that are down. The board prints the same numbers.
public struct AgentNowCounts: Decodable, Equatable, Sendable {
    public var agents: Int, queued: Int, needsYou: Int, jobsOwn: Int, jobsUnder: Int, services: Int, servicesDown: Int
    public init(agents: Int, queued: Int = 0, needsYou: Int = 0, jobsOwn: Int = 0, jobsUnder: Int = 0, services: Int = 0, servicesDown: Int = 0) {
        self.agents = agents; self.queued = queued; self.needsYou = needsYou; self.jobsOwn = jobsOwn; self.jobsUnder = jobsUnder; self.services = services; self.servicesDown = servicesDown
    }
    /// "Now · 4 agents · 1 needs you · 2 queued" ("Now · 4 ⚠1" when narrow); "Now · idle" when nothing is live.
    public func title(short: Bool = false) -> String {
        var parts: [String] = []
        if agents > 0 { parts.append(short ? "\(agents)" : "\(agents) \(agents == 1 ? "agent" : "agents")") }
        if needsYou > 0 { parts.append(short ? "\u{26A0}\(needsYou)" : "\(needsYou) \(needsYou == 1 ? "needs" : "need") you") }
        if queued > 0 && !short { parts.append("\(queued) queued") }
        if parts.isEmpty { return "Now \u{b7} idle" }
        return "Now \u{b7} " + parts.joined(separator: short ? " " : " \u{b7} ")
    }
}

/// The Agents panel's two tabs (#1644). `running` is the Now tab (#1702); its raw value stays so the saved tab still opens.
public enum AgentsTab: String, Sendable { case running, finished }

extension BridgeClient {
    /// GET /v1/agents?since=: the agents changed after `since` (all of them for 0). A bridge without the route throws `.http(404, …)`.
    public func agents(since: Int) async throws -> AgentsPage {
        let (status, t) = try await exchange(request("GET", "/v1/agents?since=\(since)", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(AgentsPage.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    /// GET /v1/agents?finished=1&before=: finished rows that finished before `before` (epoch ms; 0 = the newest), newest first.
    public func finishedAgents(before: Double, limit: Int = 50) async throws -> AgentsPage {
        let (status, t) = try await exchange(request("GET", "/v1/agents?finished=1&before=\(Int64(before))&limit=\(limit)", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(AgentsPage.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }

    /// POST /v1/agents/<id>/action {action} to the bridge's decision listener (`decideUrl`), never the proxy: like a card
    /// decision, only the approver's device may ask. It asks; the main session on the Mac decides (#1586).
    public func agentAction(_ id: String, action: AgentAction, decideUrl: String) async throws -> AgentRun {
        var base = decideUrl
        while base.hasSuffix("/") { base.removeLast() }
        let path = "/v1/agents/" + Self.escape(id) + "/action"
        var r = request("POST", path, body: Data(JSONValue.object(["action": .string(action.rawValue)]).text.utf8), timeout: 8)
        guard let u = URL(string: base + path) else { throw BridgeError.badResponse }
        r.url = u
        let (status, t) = try await exchange(r)
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        struct Reply: Decodable { var agent: AgentRun }
        guard let v = try? JSONDecoder().decode(Reply.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v.agent
    }
}

/// What the panel's row button asks the main session for.
/// `seen` (#1702) is answered by the bridge itself: the row needed a look, and he has looked.
public enum AgentAction: String, Sendable { case pause, resume, seen }

/// Where the Agents panel is: closed (no panel), collapsed (a thin rail at the trailing edge, wide windows only) or open.
public enum AgentsPanelMode: String, Sendable { case closed, collapsed, open }

/// The Agents panel's data (#1503): the main session's subagents from the bridge, polled every 3 s while the panel is
/// open and every 30 s while it is not (for the running-count badge), only while the app is in front. The panel's mode and
/// its tab (Running or Finished, #1644), its open rows and each tab's top row (#441) are kept in UserDefaults so a relaunch
/// reopens what was open. Finished rows are
/// kept for good: the poll brings the newest the bridge holds, and "Show older" pages back through the rest.
@MainActor @Observable
public final class AgentsStore {
    public static let modeKey = "BridgeChat.agentsPanel"
    public static let tabKey = "BridgeChat.agentsTab"
    public static let expandedKey = "BridgeChat.agentsExpanded"
    public static let heldKey = "BridgeChat.agentsHeld"
    public static let scrollKey = "BridgeChat.agentsScroll"
    public static let olderPage = 50
    public static let everyOpen: TimeInterval = 3
    public static let everyClosed: TimeInterval = 30

    public private(set) var agents: [AgentRun] = []
    public private(set) var last = 0
    /// The bridge has no /v1/agents (an older one): the panel says so instead of an empty list.
    public private(set) var unsupported = false
    /// The last poll could not reach the bridge.
    public private(set) var unreachable = false
    public private(set) var loaded = false
    public var mode: AgentsPanelMode {
        didSet { if mode != oldValue { defaults.set(mode.rawValue, forKey: Self.modeKey); if mode == .open { nextPoll = .distantPast } } }
    }
    public var tab: AgentsTab {
        didSet { if tab != oldValue { defaults.set(tab.rawValue, forKey: Self.tabKey) } }
    }
    /// The open rows and their held Working tier (#1836), kept across launches (#441: what was open comes back). Ids the
    /// bridge no longer has are dropped when a page comes in.
    public private(set) var expanded: Set<String> {
        didSet { if expanded != oldValue { defaults.set(expanded.sorted(), forKey: Self.expandedKey) } }
    }
    public private(set) var held: [String: Int] {
        didSet { if held != oldValue { defaults.set(held, forKey: Self.heldKey) } }
    }
    /// Each tab's top row (tab → row id), so a relaunch scrolls back to it. Not observed: it changes while he scrolls.
    @ObservationIgnored private var tops: [String: String] {
        didSet { if tops != oldValue { defaults.set(tops, forKey: Self.scrollKey) } }
    }
    public var isOpen: Bool { mode == .open }
    /// The lanes window draws this panel now (#2008): the 3 s cadence, as when open. A hidden lane polls every 30 s (its badge).
    @ObservationIgnored public var laneVisible = false { didSet { if laneVisible && !oldValue { nextPoll = .distantPast } } }
    /// Set by the window: shows the Agents lane when the lanes are drawn (true), else nil / false and the panel opens as before.
    @ObservationIgnored public var showLane: (@MainActor () -> Bool)?
    /// Rows working by themselves (a waiting row too): the badge when nothing needs a look.
    public var runningCount: Int { workingAgents.count }
    /// The Now tab: every row not under Finished, the newest start first.
    public var liveAgents: [AgentRun] { agents.filter { !$0.finished } }
    /// A just-finished agent's words on Now, the Finished row's own word: "stopped 10:12 AM", "failed 10:12 AM", "done 10:12 AM" (the board's
    /// AgentsHelpers.endedText).
    public static func endedText(_ a: AgentRun, now: Date = Date(), calendar: Calendar = .current) -> String {
        let word = a.shown.kind == "stopped" ? "stopped" : a.shown.kind == "failed" ? "failed" : "done"
        return "\(word) \(AgentRun.finishedText(a.finishTime, now: now, calendar: calendar))"
    }
    /// Now's headed groups in order, their ids and titles. To-do #980: the queued rows say "Queued", as the board's
    /// AgentsHelpers.groups and its Now tab ("1 queued"); they said "Not started" here. tests/agents-group-titles.test.mjs
    /// holds the two lists equal. To-do #1054: no "Needs a look" group; a row that needs him (the bridge's "look": a
    /// card, a prompt, a refusal) is drawn first under Working (lookAgents, then workingAgents).
    public static let nowGroups: [(id: String, title: String)] = [("working", "Working"), ("paused", "Paused"), ("idle", "Queued")]
    public static func groupTitle(_ id: String) -> String { nowGroups.first { $0.id == id }?.title ?? id }
    /// Now's groups (#1702): needs a look, working, paused, queued. To-do #932: a paused agent has its own group (the
    /// bridge serves it in "idle"; it sat under the queued rows saying "started 9:49 AM"), as the board's AgentsHelpers.groupOf.
    public var lookAgents: [AgentRun] { agents.filter { $0.shown.group == "look" } }
    public var workingAgents: [AgentRun] { agents.filter { $0.shown.group == "working" } }
    public var pausedAgents: [AgentRun] { agents.filter { $0.shown.group == "idle" && $0.shown.kind == "paused" } }
    public var idleAgents: [AgentRun] { agents.filter { $0.shown.group == "idle" && $0.shown.kind != "paused" } }
    /// To-do #932: the agents that finished in the last 10 minutes (newest first; the panel draws 3 and says how many
    /// more), so Now can say where an agent that just left it went (the board's AgentsHelpers.justFinished).
    public func justFinished(now: Date = Date()) -> [AgentRun] {
        let t = now.timeIntervalSince1970 * 1000
        return finishedAgents.filter { $0.isAgent && $0.finishTime > 0 && t - $0.finishTime <= 600_000 }
            .sorted { $0.finishTime > $1.finishTime }
    }
    public var lookCount: Int { lookAgents.count }
    /// The Finished tab: work not on his device yet first, then the newest finish.
    public var finishedAgents: [AgentRun] { agents.filter(\.finished) }
    /// "Finished n": the bridge's total (archived rows included; it counts by state, so a row that ended but still shows
    /// under Now is taken off), never less than what is loaded here.
    public var finishedCount: Int {
        if let n = servedFinished { return Swift.max(n, finishedAgents.count) }   // the bridge's count (agentsCounts)
        return Swift.max((finishedTotal ?? 0) - agents.filter { $0.ended && !$0.finished }.count, finishedAgents.count)
    }
    /// The tab titles: "Now 6 · 2 need a look" ("Now 6 ⚠2" when narrow), "Now 6", "Now"; "Finished 61".
    public func nowTitle(short: Bool = false) -> String {
        if let c = servedNow { return c.title(short: short) }   // the bridge's counts: agents only, as the board prints them
        let n = liveAgents.count, look = lookCount
        var t = "Now" + (n > 0 ? " \(n)" : "")
        if look > 0 { t += short ? " \u{26A0}\(look)" : " \u{b7} \(look) \(look == 1 ? "needs" : "need") a look" }
        return t
    }
    public var finishedTitle: String { servedNow == nil ? "Finished \(finishedCount)" : "Finished" }
    /// The bridge's Work counts (nil from an older bridge: the titles then count the rows loaded here).
    public private(set) var servedNow: AgentNowCounts?
    /// Older finished rows remain on the bridge (the "Show older" button).
    public var hasOlder: Bool { olderMore ?? (finishedCount > finishedAgents.count) }
    public private(set) var loadingOlder = false
    private var finishedTotal: Int?
    private var servedFinished: Int?
    private var olderMore: Bool?
    /// A Pause/Resume tap that did not go through (shown at the top of the panel); cleared on the next tap.
    public private(set) var actionError: String?
    /// Agent ids with a Pause/Resume POST in flight (the row's button waits).
    public private(set) var sending: Set<String> = []

    /// Ask the main session about a row (#1842): long-press → Ask about this (`now` false: the quote waits above the box),
    /// double-tap (`now` true: the stock question goes at once). The chat window sets it; nil offers neither.
    @ObservationIgnored public var onAsk: (@MainActor (AgentRun, _ now: Bool) -> Void)?
    /// The other panels a row's links join and open (#2001): its change's ref, title and url, the to-dos waiting on it.
    @ObservationIgnored public weak var changes: ChangesStore?
    @ObservationIgnored public weak var todos: TodosStore?

    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let isActive: @MainActor () -> Bool
    @ObservationIgnored private let decideUrl: @MainActor () -> String?
    @ObservationIgnored private var nextPoll = Date.distantPast { didSet { if nextPoll == .distantPast { nap.wake() } } }
    @ObservationIgnored let nap = PollNap()
    /// How often the loop has woken (tests).
    @ObservationIgnored private(set) var turns = 0
    @ObservationIgnored private var polling = false

    public init(makeClient: @escaping () -> BridgeClient, defaults: UserDefaults = .standard, isActive: @escaping @MainActor () -> Bool = { true },
                decideUrl: @escaping @MainActor () -> String? = { nil }) {
        self.makeClient = makeClient; self.defaults = defaults; self.isActive = isActive; self.decideUrl = decideUrl
        mode = AgentsPanelMode(rawValue: defaults.string(forKey: Self.modeKey) ?? "") ?? .closed
        tab = AgentsTab(rawValue: defaults.string(forKey: Self.tabKey) ?? "") ?? .running
        expanded = Set(defaults.stringArray(forKey: Self.expandedKey) ?? [])
        held = (defaults.dictionary(forKey: Self.heldKey) as? [String: Int]) ?? [:]
        tops = (defaults.dictionary(forKey: Self.scrollKey) as? [String: String]) ?? [:]
    }

    /// A row picture's bytes (#1653): the same store and cache as a note's pictures.
    public func imageData(_ id: String) async throws -> Data { try await makeClient().imageData(id: id) }

    /// The toolbar button: open, or close from open or collapsed.
    public func toggle() { mode = mode == .closed ? .open : .closed }

    /// A row's tap: open it (holding its Working tier, #1836) or close it.
    public func setExpanded(_ id: String, _ open: Bool, rank: Int) {
        if open { expanded.insert(id); held[id] = rank } else { expanded.remove(id); held[id] = nil }
    }

    /// A tapped agent quote (#1842): the panel opens on that row's tab with the row open. An id the list no longer has
    /// just opens the panel.
    public func reveal(_ id: String) {
        if showLane?() != true { mode = .open }   // a lanes window shows the lane; mode is the sheet's and the column's
        guard let a = agents.first(where: { $0.id == id }) else { return }
        tab = a.finished ? .finished : .running
        if !expanded.contains(id) { setExpanded(id, true, rank: a.shown.rank) }
    }

    /// The row at the top of a tab's list, as last scrolled.
    public func topRow(_ t: AgentsTab) -> String? { tops[t.rawValue] }
    public func setTopRow(_ id: String?, for t: AgentsTab) { tops[t.rawValue] = id }

    /// Forgets open rows, holds and top rows the bridge no longer has.
    private func prune() {
        let ids = Set(agents.map(\.id))
        expanded = expanded.intersection(ids)
        held = held.filter { ids.contains($0.key) }
        tops = tops.filter { ids.contains($0.value) }
    }

    /// Folds a page in: changed agents replace their old rows; live first (the newest start), then the finished ones (the
    /// newest finish). Nothing is capped: finished rows stay (#1644).
    public func apply(_ page: AgentsPage) {
        if page.last < last { agents = []; last = 0; olderMore = nil }   // the bridge's file started over: take the page as the whole list
        merge(page.agents)
        if let n = page.finished { finishedTotal = n }
        if let n = page.counts?.finished { servedFinished = n }
        if let c = page.counts { servedNow = c.now }
        last = Swift.max(last, page.last)
        loaded = true
        prune()
    }

    private func merge(_ rows: [AgentRun], keepNewer: Bool = false) {
        var byId = Dictionary(agents.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for a in rows {
            if a.system { byId[a.id] = nil; continue }   // system jobs are not listed in the app
            if keepNewer, let old = byId[a.id], old.rev > a.rev || !old.ended { continue }   // an older page never overwrites a fresher poll
            byId[a.id] = a
        }
        agents = Self.ordered(Array(byId.values))
    }

    /// Now's rows first (Working's tier, #1836, then the newest start); then the finished rows: work not on his device yet,
    /// then the newest finish.
    public static func ordered(_ list: [AgentRun]) -> [AgentRun] {
        list.sorted { a, b in
            if a.finished != b.finished { return !a.finished }
            if a.finished {
                let ia = a.shown.kind == "to-install", ib = b.shown.kind == "to-install"
                if ia != ib { return ia }
                return a.finishTime != b.finishTime ? a.finishTime > b.finishTime : a.id < b.id
            }
            if a.shown.rank != b.shown.rank { return a.shown.rank < b.shown.rank }
            return a.startedAt > b.startedAt
        }
    }

    /// Working with an open row kept at the tier it had when he opened it (#1836: never move the row he is reading).
    /// held: id → rank, set by the tap that opens a row and cleared by the one that closes it.
    public static func workingOrder(_ rows: [AgentRun], held: [String: Int]) -> [AgentRun] {
        let rank = { (a: AgentRun) in held[a.id] ?? a.shown.rank }
        return rows.enumerated().sorted { p, q in
            let rp = rank(p.element), rq = rank(q.element)
            if rp != rq { return rp < rq }
            if p.element.startedAt != q.element.startedAt { return p.element.startedAt > q.element.startedAt }
            return p.offset < q.offset
        }.map(\.element)
    }

    /// The Finished tab's "Show older": the next page before the oldest finished row loaded here.
    public func loadOlder() async {
        guard !loadingOlder else { return }
        loadingOlder = true; defer { loadingOlder = false }
        let before = finishedAgents.last?.finishTime ?? 0
        do {
            let page = try await makeClient().finishedAgents(before: before, limit: Self.olderPage)
            merge(page.agents, keepNewer: true)
            if let n = page.finished { finishedTotal = n }
            if let n = page.counts?.finished { servedFinished = n }
            olderMore = page.more ?? false
        } catch {
            olderMore = nil
        }
    }

    /// The row's Pause or Resume (#1586): asks the bridge, which queues the request for the main session. The row shows
    /// "pause requested" from the answer until the main session sets the state. Only a person's tap calls this.
    public func request(_ action: AgentAction, for id: String) async {
        guard !sending.contains(id) else { return }
        sending.insert(id); actionError = nil
        defer { sending.remove(id) }
        let c = makeClient()
        var url = decideUrl()
        if url == nil { url = (try? await c.status())?.decideUrl }   // the monitor has not polled yet (or this host has none)
        guard let url else { actionError = "This bridge takes no requests from here."; return }
        do {
            let a = try await c.agentAction(id, action: action, decideUrl: url)
            if let i = agents.firstIndex(where: { $0.id == a.id }) { agents[i] = a; agents = Self.ordered(agents) }
        } catch BridgeError.http(409, _) {
            actionError = nil; nextPoll = .distantPast   // the state moved on: the next poll shows it
        } catch BridgeError.http(_, let message) where !(message ?? "").isEmpty {
            actionError = message   // the bridge's words (to-do #195: errors carry a code and a message; the app adds none of its own)
        } catch {
            actionError = "Could not reach the Mac. Try again."
        }
    }

    /// One GET; a bridge that went back in time (a new agents.json) is read whole on the next one.
    public func poll() async {
        guard !polling else { return }
        polling = true; defer { polling = false }
        let c = makeClient()
        do {
            let page = try await c.agents(since: last)
            if page.last < last { last = 0; apply(try await c.agents(since: 0)) } else { apply(page) }
            unsupported = false; unreachable = false
        } catch BridgeError.http(404, _) {
            unsupported = true; loaded = true
        } catch {
            if Task.isCancelled || BridgeClient.isCancellation(error) { return }   // the view went away: not unreachable
            unreachable = true; loaded = true
        }
    }

    /// Runs for as long as the calling task (the toolbar button's `.task`): polls on the open/closed cadence while the app is active.
    public func run() async {
        while !Task.isCancelled {
            turns += 1
            await tick(at: Date())
            await nap.wait(isActive() ? nextPoll.timeIntervalSinceNow : PollNap.away)
        }
    }

    /// One turn of `run`'s loop at `now`: polls when due and sets the next due time from the cadence. Tests drive it with
    /// their own times, so the cadence is checked without sleeping (to-do #399: a timed test flaked on a loaded runner).
    func tick(at now: Date) async {
        guard isActive() && now >= nextPoll else { return }
        await poll()
        nextPoll = now.addingTimeInterval(isOpen || laneVisible ? Self.everyOpen : Self.everyClosed)
    }
}
