import Foundation
import Observation
#if canImport(Network)
import Network
#endif

/// The install banner's three states.
public enum DeployPhase: Equatable, Sendable {
    case counting(Int), held, installing
}

/// A closed permission card, collapsed to one line.
public struct AskResult: Equatable, Sendable, Identifiable {
    public var id: String
    public var text: String
    static func line(_ a: AskCard, status: String) -> String {
        let what = a.tool + (a.summary.isEmpty ? "" : " " + String(a.summary.prefix(60)))
        switch status {
        case "allowed": return "Allowed: " + what
        case "denied": return (a.isBlocked ? "Left blocked: " : "Denied: ") + what
        case "expired": return "Expired: " + what
        case "gone": return "Already finished: " + what
        default: return "Closed: " + what
        }
    }
}

/// Polls the bridge for one app: what Claude Code is doing, and the notes it sends. Runs only while `active`
/// (the app is in the foreground); tests drive `tick()` and `pollInbox()` directly.
@MainActor @Observable
public final class BridgeMonitor {
    public struct Caps: Equatable, Sendable {
        public var bridge = false, terminal = false, terminalLive = false, desk = false, deskLive = false, sessions = false
        /// The bridge serves the app's bundled board (BridgeStatus.appBoard; false for an older bridge).
        public var appBoard = false
    }
    public enum Halt: Equatable, Sendable {
        /// 401: the bridge wants its token.
        case token
    }

    public private(set) var caps = Caps()
    /// The server at this address is a bridge that takes messages for Claude: it said so, or it has been one before and is
    /// only out of reach now.
    public private(set) var takesTerminal = false
    public private(set) var now: StatusNow?
    public private(set) var recent: [StatusNow] = []
    public private(set) var quota: Quota?
    public private(set) var halt: Halt?
    /// The one AI's reader is running (nil: the bridge does not say), and when it was last seen (epoch ms).
    public private(set) var aiLive: Bool?
    public private(set) var aiState: String?
    public private(set) var aiText: AIStateText?
    public private(set) var aiSeenAt: Double?
    /// An install countdown from the bridge (`--deploy-in`): when it ends. Kept for `deployAfter` past its end, so the
    /// banner can say "Installing the update…" until the app restarts.
    public private(set) var deployUntil: Date?
    /// "Not now" is holding the install.
    public private(set) var deployHeld = false
    /// Permission cards waiting for a tap, and the one-line results of cards that closed (newest last, at most 5).
    public private(set) var asks: [AskCard] = []
    public private(set) var askResults: [AskResult] = []
    /// A decision that did not go through (shown under the cards); cleared on the next tap.
    public private(set) var askError: String?
    /// Question cards waiting for an answer (work-ready plan A2), and the error of the last answer that did not go through.
    public private(set) var questions: [QuestionCard] = []
    public private(set) var questionError: String?
    @ObservationIgnored private var answering: Set<String> = []
    @ObservationIgnored private var answeredHere: Set<String> = []
    /// Where taps that must come from this device go (the bridge's tailnet decision listener; nil: none, or not polled yet).
    /// Observed: a card shows Allow only while there is one (to-do #3071).
    public private(set) var decideUrl: String?
    @ObservationIgnored private var deciding: Set<String> = []
    /// Before the one retry of a decision the network dropped (tests: 0).
    @ObservationIgnored var decideRetryDelay: TimeInterval = 1
    public static let dismissedKey = "aiAskDismissed"
    /// The bridge did not answer on the network at the last poll (a URL that has answered before; never for a first-run guess).
    public private(set) var offline = false
    /// It answered at the last poll. Neither this nor `offline`: nobody knows yet.
    public private(set) var answered = false

    /// The AI panel is on screen: status is polled every 5 s instead of 30 s.
    public var panelVisible = false { didSet { if panelVisible != oldValue { nudge() } } }

    /// On-device-only windows: nothing ever polls the bridge.
    public var neverPolls = false

    /// false: the inbox is never polled (another window of the app owns the notes, so two cursors do not race).
    public var pollsInbox = true

    /// Foreground only. Setting it true re-arms and polls at once; false cancels the loop.
    public var active = false {
        didSet {
            guard active != oldValue, !neverPolls else { return }
            if active { rearm(); lastStatusAt = nil; lastInboxAt = nil; startLoop(); onActive?(); network.start { [weak self] in self?.networkChanged() } }
            else { loop?.cancel(); loop = nil; network.stop() }
        }
    }

    public static let statusEvery: TimeInterval = 5
    public static let statusEveryClosed: TimeInterval = 10   // an install's 20 s countdown has to be seen in time
    public static let statusEveryDeploy: TimeInterval = 2
    public static let deployAfter: TimeInterval = 90
    /// While the bridge is unreachable: look again every second, and give up on one look after 3 s, so it is seen back
    /// within ~3 s (#1640: a dead tailnet path holds a request for its whole timeout; at 5-10 s a look plus 8 s for a hung
    /// status and 8 s for a hung inbox poll, the banner stayed ~18 s after the Mac was reachable again).
    public static let statusEveryOffline: TimeInterval = 1
    public static let statusTimeoutOffline: TimeInterval = 3
    public static let statusTimeout: TimeInterval = 8
    /// While the Mac refuses the password: a look now and then, so one that went silent or took its password off is noticed.
    public static let haltEvery: TimeInterval = 10
    public static let inboxEvery: TimeInterval = 60
    public static let inboxEveryFast: TimeInterval = 5
    public static let fastWindow: TimeInterval = 15 * 60
    public static let firstPollWindow: TimeInterval = 6 * 3600
    public static let seenKey = "aiInboxSeen"
    public static let bridgeSeenKey = "aiBridgeSeen"

    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let clock: () -> Date
    @ObservationIgnored private let defaults: UserDefaults
    /// Notes the Mac sent; called on the main actor.
    @ObservationIgnored var onNotes: (([InboxNote]) -> Void)?
    /// The delivery state of the user's own messages (the inbox answer's `ticks`); called on the main actor with every inbox poll that has any.
    @ObservationIgnored var onTicks: (([RowTick]) -> Void)?
    /// The bridge came back (offline went from true to false); called on the main actor.
    @ObservationIgnored var onReachable: (() -> Void)?
    /// The app came to the front; the lists beside the chat look at once, too.
    @ObservationIgnored var onActive: (() -> Void)?
    /// Called after every status poll (the window model resumes a cut reply here).
    @ObservationIgnored var onTick: (() -> Void)?
    @ObservationIgnored private var loop: Task<Void, Never>?
    /// The loop's wait for the next look that is due.
    @ObservationIgnored private let nap = PollNap()
    /// How often the loop has woken (tests).
    @ObservationIgnored private(set) var turns = 0
    @ObservationIgnored private var fastUntil: Date?
    @ObservationIgnored private var statusNo: String?      // a bridge URL that answered 404 on /v1/status
    @ObservationIgnored private var inboxNo: String?
    @ObservationIgnored private var haltedFor: String?     // URL + token the 401 was for
    @ObservationIgnored private var haltAskedAt: Date?
    @ObservationIgnored private var lastStatusAt: Date?
    @ObservationIgnored private var lastInboxAt: Date?
    /// Every status look is numbered; an answer older than one already taken is dropped (a look stuck on a dead path
    /// that fails after a newer one answered must not bring the banner back).
    @ObservationIgnored private var tickSeq = 0
    @ObservationIgnored private var tickTaken = 0
    @ObservationIgnored private let network = NetworkWatch()

    public init(makeClient: @escaping () -> BridgeClient, clock: @escaping () -> Date = Date.init,
                defaults: UserDefaults = .standard) {
        self.makeClient = makeClient; self.clock = clock; self.defaults = defaults
    }

    public var deployPending: Bool { deployUntil != nil || deployHeld }

    /// What the install banner says now, or nil for no banner (the web client's words).
    public func deployPhase(at t: Date) -> DeployPhase? {
        if deployHeld { return .held }
        guard let u = deployUntil else { return nil }
        let left = Int(u.timeIntervalSince(t).rounded(.up))
        if left > 0 { return .counting(left) }
        return t.timeIntervalSince(u) < Self.deployAfter ? .installing : nil
    }

    /// "Not now": pause the install until the person taps Install now.
    public func deployNotNow() async {
        guard !neverPolls else { return }
        try? await makeClient().postDeploy(inSec: 0, hold: true)
        deployHeld = true
    }

    /// "Install now": end the wait. A countdown ends at once (0 s); a held install restarts with 3 s, as on the web.
    public func deployInstallNow() async {
        guard !neverPolls else { return }
        let wasHeld = deployHeld
        try? await makeClient().postDeploy(inSec: wasHeld ? 3 : 0, hold: false)
        deployHeld = false
        deployUntil = clock().addingTimeInterval(wasHeld ? 3 : 0)
        nudge()
    }

    public var isIdle: Bool { StatusText.isIdle(now) }
    /// "Claude Code is working" on the bridge: the pulse on the app's AI button.
    public var working: Bool { caps.bridge && !isIdle }

    /// After a terminal POST: the answer is likely soon.
    public func terminalSent() { fastUntil = clock().addingTimeInterval(Self.fastWindow); nudge() }

    var fastPolling: Bool { fastUntil.map { clock() < $0 } ?? false }

    /// Forget 404 and 401 verdicts; the next poll asks again.
    public func rearm() { statusNo = nil; inboxNo = nil; unhalt() }
    private func unhalt() { haltedFor = nil; haltAskedAt = nil; if halt != nil { halt = nil } }

    private func tag(_ c: BridgeClient) -> String { c.config.baseURL.absoluteString + "|" + (c.config.token ?? "") }

    /// A changed URL or token (Settings) lifts a stop.
    private func settle(_ c: BridgeClient) {
        let url = c.config.baseURL.absoluteString
        if let n = statusNo, n != url { statusNo = nil }
        if let n = inboxNo, n != url { inboxNo = nil }
        if let h = haltedFor, h != tag(c) { rearm() }
    }

    // MARK: status

    /// The network path changed (Wi-Fi back, VPN up): look at once, without waiting for the loop or a look stuck on the old path.
    public func networkChanged() {
        guard active, !neverPolls else { return }
        haltAskedAt = nil
        Task { await tick() }
    }

    public func tick() async {
        guard !neverPolls else { onTick?(); return }
        let c = makeClient()
        settle(c)
        lastStatusAt = clock()
        defer { onTick?(); nudge() }
        guard statusNo == nil else { return }
        if halt != nil {   // a refused password is not sent at every look, but the Mac is not forgotten either
            if let h = haltAskedAt, clock().timeIntervalSince(h) < Self.haltEvery { return }
            haltAskedAt = clock()
        }
        let url = c.config.baseURL.absoluteString
        let seen = (!c.config.noBridge || NativeRelay.shared.pairedVia != nil) && defaults.string(forKey: Self.bridgeSeenKey) == url
        if takesTerminal != seen, !(seen && caps.bridge) { takesTerminal = seen }   // before the answer: a slow or absent Mac hides nothing
        BridgePush.shared.lookAtIcon()
        await BridgePush.shared.lookAtNotices()
        await BridgePush.shared.clearStrangers()   // after the trace has seen them
        tickSeq += 1
        let seq = tickSeq
        let asked = BridgePush.shared.badgeAsk, who = BridgePush.shared.liveProfile
        let icon = BridgePush.shared.iconFound   // to-do #3415: said once a visit
        do {
            let s = try await c.status(timeout: offline ? Self.statusTimeoutOffline : Self.statusTimeout, icon: icon)
            if icon != nil { BridgePush.shared.iconFoundSaid() }
            guard seq > tickTaken else { return }
            tickTaken = seq
            // at once (to-do #3120): what follows asks iOS and the bridge more, and a short visit ends before that
            if who == BridgePush.shared.liveProfile { BridgePush.shared.statusSaid(s, asked: asked) }
            caps = Caps(bridge: true, terminal: s.terminal, terminalLive: s.terminalLive, desk: s.desk, deskLive: s.deskLive, sessions: s.sessions, appBoard: s.appBoard ?? false)
            takesTerminal = s.terminal
            now = s.now; recent = s.recent; quota = s.quota
            aiLive = s.aiLive; aiState = s.aiState; aiText = s.aiText; aiSeenAt = s.aiSeenAt
            applyDeploy(s)
            if decideUrl != s.decideUrl { decideUrl = s.decideUrl }
            if !neverPolls { let d = s.decideUrl; Task { await BridgeAppKey.shared.ensure(c, decideUrl: d) } }   // pair once, so his taps count (AppKey.swift)
            await applyAsks(s.asks, c)
            applyQuestions(s.cards)
            // the Mac he left while this was on its way decides nothing: the live one's own read does (to-do #3677)
            if who == BridgePush.shared.liveProfile { await BridgePush.shared.tick(c, wanted: !s.asks.isEmpty || !s.cards.isEmpty || panelVisible, canPush: s.push) }
            if let a = s.activity { BridgePush.shared.onActivity?(a) }   // story #325: the Live Activity and the widgets
            defaults.set(url, forKey: Self.bridgeSeenKey)
            unhalt()
            setOffline(false); answered = true
        } catch BridgeError.http(404, _) {
            guard seq > tickTaken else { return }
            tickTaken = seq
            statusNo = url
            takesTerminal = false
            unhalt()
            caps = Caps(); now = nil; recent = []; quota = nil; aiLive = nil; aiState = nil; aiText = nil; aiSeenAt = nil; asks = []; questions = []; deployUntil = nil; deployHeld = false
            setOffline(false); answered = true
        } catch BridgeError.http(401, _) {
            guard seq > tickTaken else { return }
            tickTaken = seq
            halt = .token; haltedFor = tag(c); haltAskedAt = clock()
            setOffline(false)
        } catch is CancellationError {
            // The app went to the background mid-poll (`active = false`): no verdict; the next foreground asks again.
        } catch {
            guard seq > tickTaken else { return }
            tickTaken = seq
            // Unreachable right now: keep the Terminal tab and the last numbers; messages queue on the Mac.
            var c = caps   // a change in place counts as one even when nothing changed, and the whole window was drawn again at every look
            c.terminalLive = false; c.deskLive = false
            if c != caps { caps = c }
            answered = false
            guard let e = error as? BridgeError, e == .unreachable || e == .timeout else { return }
            // it asked for its password before, so it is there on other days: now it is silent, and no password would help
            if halt != nil { unhalt(); setOffline(true) } else if defaults.string(forKey: Self.bridgeSeenKey) == url { setOffline(true) }
        }
    }

    private func applyDeploy(_ s: BridgeStatus) {
        let t = clock()
        deployHeld = s.deployHold
        if s.deployInMs > 0 { deployUntil = t.addingTimeInterval(s.deployInMs / 1000) }
        else if let u = deployUntil, u > t || t.timeIntervalSince(u) >= Self.deployAfter { deployUntil = nil }   // cancelled, or the install never came
    }

    /// New status: a card that left the list was decided (here or at the Mac) or expired; ask the bridge which, and keep a one-line result.
    private func applyAsks(_ listed: [AskCard], _ c: BridgeClient) async {
        var d = dismissed
        d = d.filter { id, _ in listed.contains { $0.id == id } }   // the bridge closed it: nothing left to hide
        if d != dismissed { dismissed = d }
        let open = listed.filter { d[$0.id] == nil }
        let gone = asks.filter { a in !open.contains { $0.id == a.id } }   // decide() may add the same line later; addResult de-dupes by id
        asks = open
        if asks.isEmpty { askError = nil }
        for a in gone {
            let reply = try? await c.ask(a.id)
            addResult(a, status: reply?.status ?? "gone")
        }
    }

    /// New status: the open question cards, less the ones answered here that the bridge still lists for a moment.
    private func applyQuestions(_ listed: [QuestionCard]) {
        answeredHere = answeredHere.filter { id in listed.contains { $0.id == id } }   // the bridge closed it: nothing left to hide
        questions = listed.filter { !answeredHere.contains($0.id) }
        if questions.isEmpty { questionError = nil }
    }

    /// The person answered a question card: question → the labels picked, or the text typed under Other. The card closes
    /// once the bridge takes it (or says it is already closed); an answer that did not go through leaves it up with a line.
    public func answer(_ card: QuestionCard, _ answers: [String: [String]]) async {
        var byIndex: [Int: [String]] = [:]   // question words → the first question with them
        for (q, v) in answers { if let i = card.questions.firstIndex(where: { $0.question == q }) { byIndex[i] = v } }
        await answer(card, byIndex: byIndex)
    }

    /// The same, keyed by the question's index (the card's own view): two questions with the same words are each answered.
    public func answer(_ card: QuestionCard, byIndex answers: [Int: [String]]) async {
        guard !answering.contains(card.id), !answers.isEmpty else { return }
        answering.insert(card.id); questionError = nil
        defer { answering.remove(card.id) }
        let closeHere = { self.answeredHere.insert(card.id); self.questions.removeAll { $0.id == card.id } }   // a status already on its way may still list it
        do {
            _ = try await makeClient().answer(card, byIndex: answers)
            closeHere()
        } catch BridgeError.http(409, _), BridgeError.http(404, _) {
            closeHere()   // answered elsewhere, timed out or gone: nothing left to answer
        } catch BridgeError.http(400, _) {
            questionError = "This bridge did not take that answer. Answer at the Mac."   // an older bridge
        } catch {
            do { try await Task.sleep(nanoseconds: UInt64(decideRetryDelay * 1e9)); _ = try await makeClient().answer(card, byIndex: answers); closeHere() }   // one retry: a repeat is safe, the first answer wins
            catch BridgeError.http(409, _) { closeHere() }
            catch { questionError = "Could not reach the Mac to send that. Try again." }
        }
    }

    private func addResult(_ a: AskCard, status: String) {
        askResults.removeAll { $0.id == a.id }
        askResults.append(AskResult(id: a.id, text: AskResult.line(a, status: status)))
        if askResults.count > 5 { askResults.removeFirst(askResults.count - 5) }
    }

    /// Cards closed on this device whose close the bridge may not have taken yet: id → when to forget it (epoch s).
    /// Kept in defaults so a relaunch does not bring a dismissed card back while the bridge still lists it.
    private var dismissed: [String: Double] {
        get { (defaults.dictionary(forKey: Self.dismissedKey) as? [String: Double]) ?? [:] }
        set { defaults.set(newValue, forKey: Self.dismissedKey) }
    }

    /// The cards put away on this device that the bridge may still list (to-do #3071: the board hides them too).
    public var putAway: [String] { dismissed.keys.sorted() }

    /// Leave it where nothing can be decided (to-do #3071): put away on this device, and nobody is told.
    public func hide(_ card: AskCard) { close(card, status: "denied") }

    /// The same for a card that came through the relay, which the last status may not list yet (to-do #4150).
    public func hide(id: String) {
        if let c = asks.first(where: { $0.id == id }) { return hide(c) }
        dismissed[id] = clock().timeIntervalSince1970 + 3600
    }

    private func close(_ card: AskCard, status: String) {
        let now = clock().timeIntervalSince1970
        var d = dismissed.filter { $0.value > now }
        d[card.id] = max(now, (card.expiresAt ?? 0) / 1000) + 3600
        dismissed = d
        asks.removeAll { $0.id == card.id }
        addResult(card, status: status)
        if asks.isEmpty { askError = nil }
    }

    /// One POST, plus one retry when the network dropped it (a repeat is safe: the first decision wins, a second is 409).
    private func send(_ id: String, allow: Bool, _ url: String) async throws -> AskReply {
        try await Self.decideSending(makeClient, id, allow: allow, url, retryDelay: decideRetryDelay)
    }

    /// The one decision path (the in-app card and the notification's Allow / Deny, 2026-12-09 plan O1): POST to the decision
    /// listener, and once more after `retryDelay` when the network dropped it.
    static func decideSending(_ makeClient: () -> BridgeClient, _ id: String, allow: Bool, _ url: String, retryDelay: TimeInterval) async throws -> AskReply {
        do { return try await makeClient().decide(id, allow: allow, decideUrl: url) }
        catch let e as BridgeError where e == .unreachable || e == .timeout || e == .interrupted {   // .interrupted: a kept-alive socket the listener had closed
            if retryDelay > 0 { try? await Task.sleep(nanoseconds: UInt64(retryDelay * 1e9)) }
            return try await makeClient().decide(id, allow: allow, decideUrl: url)
        }
    }

    /// The app icon's badge from one status answer (O5): the bridge's own count, or (an older bridge) the open cards.
    public static func badge(_ s: BridgeStatus) -> Int { max(0, s.badge ?? (s.asks.count + s.cards.count)) }

    /// The person tapped Allow, or Deny / Leave it. Deny and Leave it always close the card here at once (a deny the
    /// Mac never hears is still a deny: nothing is granted and the asker times out), then tell the bridge if it can.
    /// Allow keeps the card until the bridge takes it; a card the bridge says is finished (409, 404) closes.
    public func decide(_ card: AskCard, allow: Bool) async {
        guard !deciding.contains(card.id) else { return }
        if !allow {
            close(card, status: "denied")
            guard let url = decideUrl else { return }
            deciding.insert(card.id); defer { deciding.remove(card.id) }
            _ = try? await send(card.id, allow: false, url)
            return
        }
        guard let url = decideUrl else { askError = AskCard.cannot(); return }   // no card offers Allow then (PermissionCardView)
        deciding.insert(card.id); askError = nil
        defer { deciding.remove(card.id) }
        do {
            let r = try await send(card.id, allow: true, url)
            close(card, status: r.status)
        } catch BridgeError.http(409, _) {
            close(card, status: (try? await makeClient().ask(card.id))?.status ?? "gone")
        } catch BridgeError.http(404, _), BridgeError.http(410, _) {
            close(card, status: "gone")   // the bridge no longer has it: the asker finished, or the bridge restarted
        } catch BridgeError.http(403, _) {
            askError = "This device may not approve."
        } catch {
            if let e = card.expiresAt, clock().timeIntervalSince1970 * 1000 >= e { close(card, status: "expired"); return }
            askError = "Could not reach the Mac to send that. Try again, or Leave it."
        }
    }

    private func setOffline(_ on: Bool) {
        guard offline != on else { return }
        offline = on
        if !on { lastInboxAt = nil; onReachable?() }   // the inbox was not polled while offline: poll it on the next turn
    }

    // MARK: inbox

    public func pollInbox() async {
        guard !neverPolls, pollsInbox else { return }
        let c = makeClient()
        settle(c)
        lastInboxAt = clock()
        guard inboxNo == nil, halt == nil else { return }
        let stored = defaults.object(forKey: Self.seenKey) as? Int
        let box: Inbox
        do { box = try await c.inbox(since: stored ?? 0) }
        catch BridgeError.http(404, _) { inboxNo = c.config.baseURL.absoluteString; return }
        catch BridgeError.http(401, _) { halt = .token; haltedFor = tag(c); haltAskedAt = clock(); return }
        catch { return }
        if !box.ticks.isEmpty { onTicks?(box.ticks) }
        var notes = box.notes.filter { !$0.text.isEmpty }
        if stored == nil {   // a fresh install takes only the last few hours, then keeps up
            let cutoff = clock().timeIntervalSince1970 * 1000 - Self.firstPollWindow * 1000
            notes = notes.filter { ($0.t ?? 0) >= cutoff }
        }
        if notes.isEmpty {
            if box.last != 0 { defaults.set(box.last, forKey: Self.seenKey) }
            return
        }
        onNotes?(notes)
        defaults.set(box.last != 0 ? box.last : (notes.last?.id ?? 0), forKey: Self.seenKey)
    }

    // MARK: the loop

    private func startLoop() {
        loop?.cancel()
        loop = Task { [weak self, nap] in
            while !Task.isCancelled {
                await self?.turn()
                guard let wait = self?.untilNext else { return }
                await nap.wait(wait)
            }
        }
    }

    /// Something happened after which a look may be due sooner: the loop works its wait out again.
    private func nudge() { nap.wake() }

    /// 2 s while a countdown runs (the Mac may cancel or shorten it); a hold waits on this person's own tap, at the usual rate
    private var lookEvery: TimeInterval {
        offline ? Self.statusEveryOffline : deployUntil != nil ? Self.statusEveryDeploy : panelVisible || !asks.isEmpty || !questions.isEmpty ? Self.statusEvery : Self.statusEveryClosed
    }
    private var inboxLookEvery: TimeInterval { fastPolling ? Self.inboxEveryFast : Self.inboxEvery }

    /// One turn of the loop: the looks that are due; then it waits until the next one is (`untilNext`). It woke every 2 s before (to-do
    /// #3995); the looks still keep that beat, so nothing comes later and the bridge is asked as often.
    private func turn() async {
        turns += 1
        let t = clock()
        if lastStatusAt.map({ t.timeIntervalSince($0) >= lookEvery }) ?? true { await tick() }
        // offline: no inbox poll (it would hold the loop on the dead path for its whole timeout); it runs as soon as the bridge answers
        if !offline, lastInboxAt.map({ t.timeIntervalSince($0) >= inboxLookEvery }) ?? true { await pollInbox() }
    }
    private var untilNext: TimeInterval {
        Self.wait(now: clock(), status: lastStatusAt, every: lookEvery, inbox: lastInboxAt, inboxEvery: offline || !pollsInbox ? nil : inboxLookEvery, beat: offline ? 0.5 : 2)
    }

    /// Seconds until the next look: each comes a whole number of beats after its last one. One that is late already (a slow
    /// answer) comes a beat from now.
    nonisolated static func wait(now: Date, status: Date?, every: TimeInterval, inbox: Date?, inboxEvery: TimeInterval?, beat: TimeInterval) -> TimeInterval {
        func left(_ last: Date?, _ every: TimeInterval) -> TimeInterval {
            let s = last.map { (every / beat).rounded(.up) * beat - now.timeIntervalSince($0) } ?? 0
            return s > 0 ? s : beat
        }
        return min(left(status, every), inboxEvery.map { left(inbox, $0) } ?? .infinity)
    }
}

/// Calls back on the main actor when the device's network path changes (not for the first path, which `start` already
/// has: the caller looks at once when it starts). Nothing on platforms without the Network framework.
@MainActor
final class NetworkWatch {
    #if canImport(Network)
    private var monitor: NWPathMonitor?
    #endif
    private var seenFirst = false

    func start(_ changed: @escaping @MainActor () -> Void) {
        #if canImport(Network)
        guard monitor == nil else { return }
        let m = NWPathMonitor()
        seenFirst = false
        m.pathUpdateHandler = { [weak self] path in   // on the main queue (start below)
            let up = path.status == .satisfied
            MainActor.assumeIsolated {
                guard let self else { return }
                let first = !self.seenFirst
                self.seenFirst = true
                if !first, up { changed() }
            }
        }
        m.start(queue: .main)
        monitor = m
        #endif
    }

    func stop() {
        #if canImport(Network)
        monitor?.cancel(); monitor = nil
        #endif
    }
}
