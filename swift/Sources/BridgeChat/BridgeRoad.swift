import Accounts
import Foundation
import Network

/// Which road a profile takes to its bridge (to-do #477): the bridge's address, the relay, or the address when this
/// network reaches it and the relay when it does not. The JS twin is board/src/Bridge/AppRelay.js createRoads, so a web
/// app and a native one choose the same way.
public enum RoadMode: String, Codable, CaseIterable, Sendable {
    case auto, direct, relay

    /// The live profile's choice (UserDefaults string), next to bridgeURL and the relay switch.
    public static let key = "bridgeRoad"

    /// His words for each, in the connection view's picker.
    public var label: String {
        switch self {
        case .auto: return "Automatic"
        case .direct: return "Address only"
        case .relay: return "Relay only"
        }
    }

    /// The live profile's setting, as it is shown: what the person chose, else Automatic. It depends on nothing else, not
    /// on a pairing (which may be unreadable just now, or gone) nor on an address, so nothing but a tap changes it (to-do #4034).
    public static func live(defaults: UserDefaults = .standard) -> RoadMode {
        defaults.string(forKey: key).flatMap(RoadMode.init(rawValue:)) ?? .auto
    }

    /// The setting as the calls take it. Automatic for a profile that has only its relay (the relay switch on, no address
    /// of its own) is the relay: the address the app would fall back on is the built-in one, which may be another Mac.
    public static func taken(defaults: UserDefaults = .standard, relayKey: String = "boardViaRelay") -> RoadMode {
        let m = live(defaults: defaults), url = (defaults.string(forKey: "bridgeURL") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return m == .auto && url.isEmpty && defaults.bool(forKey: relayKey) ? .relay : m
    }
}

/// The road a call takes.
public enum Road: String, Sendable { case direct, relay }

/// The one choice between the bridge's address and the relay, for every call of every app (to-do #477; BridgeClient,
/// BoardRelay). "auto": the address while it answers, else the relay. What the address did last is kept `ttl`; nothing
/// known (first call, a new address, the network changed) costs one short status probe before the call; a stale answer
/// is used at once and probed again behind it. A call that fails on the address marks it down (the next calls take the
/// relay; the caller sends a read again at once). NWPathMonitor (Wi-Fi to cellular, another Wi-Fi) forgets the answer
/// and probes again.
/// To-do #2328 ("I'm on the relay … I'm on the same WiFi"): while Automatic is on the relay because the address did not
/// answer, the address is tried again by itself in the background (each try at most `retryTimeout`, waits of
/// `retryDelay`: 2, 4, 8, 16, then every 30 s), at once when the app comes back to the front (`foreground`) or the
/// network changes, and the road goes back to the address on its first answer, with no call or relaunch needed.
public final class BridgeRoad: @unchecked Sendable {
    public static let shared = BridgeRoad()
    /// One GET /v1/status to the address, at most `timeout` seconds: any HTTP answer means it is there.
    public typealias Probe = @Sendable (_ config: BridgeConfig, _ timeout: TimeInterval) async -> Bool

    public var ttl: TimeInterval = 60
    public var probeTimeout: TimeInterval = 3
    /// A background try's own limit (to-do #2328): a LAN answers well inside it.
    public var retryTimeout: TimeInterval = 2
    /// The wait before the background try after `attempt` failed ones (to-do #2328): 2, 4, 8, 16, then 30 s.
    public static func retryDelay(_ attempt: Int) -> TimeInterval { min(30, 2 * pow(2, Double(max(0, min(attempt, 8))))) }
    /// How a background try waits (a test's own clock).
    public typealias Sleep = @Sendable (_ seconds: TimeInterval) async -> Void

    private let probe: Probe
    private let now: @Sendable () -> Date
    private let lock = NSLock()
    private var up: Bool?
    private var at: Date?
    private var base: String?
    private var last: BridgeConfig?
    private var inUse: Road?
    private var probing: Task<Bool, Never>?
    /// The address the probe in flight is asking (a probe of another address is never waited on for this one).
    private var probingKey: String?
    private var probeID = UUID()
    private var watchers: [UUID: @Sendable (Road) -> Void] = [:]
    private var pathMonitor: NWPathMonitor?
    private var pathSeen: String?
    /// The mode of the last call (only Automatic tries the address again by itself).
    private var lastMode: RoadMode?
    /// When the address was last tried (a call or a probe), for the header's "tried Direct … ago".
    private var tried: Date?
    private var tryWatchers: [UUID: @Sendable () -> Void] = [:]
    private let sleep: Sleep
    private var retryTask: Task<Void, Never>?
    private var retryID = UUID()
    private var retryAttempt = 0

    public init(probe: @escaping Probe = BridgeRoad.statusProbe, now: @escaping @Sendable () -> Date = { Date() },
                sleep: @escaping Sleep = { s in try? await Task.sleep(nanoseconds: UInt64(max(0, s) * 1_000_000_000)) }) {
        self.probe = probe; self.now = now; self.sleep = sleep
    }

    /// The road in use now (the last call's), nil before any call.
    public var road: Road? { lock.lock(); defer { lock.unlock() }; return inUse }
    /// What the address did last: true answered, false did not, nil not known.
    public var directUp: Bool? { lock.lock(); defer { lock.unlock() }; return up }
    /// When the address was last tried (a call or a probe answered or failed), nil before any try (to-do #2328).
    public var lastDirectTry: Date? { lock.lock(); defer { lock.unlock() }; return tried }
    /// Whether a background try of the address is waiting or running (to-do #2328; tests).
    public var retrying: Bool { lock.lock(); defer { lock.unlock() }; return retryTask != nil }
    /// The network's kind now, from NWPathMonitor: "wifi", "cellular", or "" not known (the header's "on this Wi-Fi").
    public var network: String { lock.lock(); defer { lock.unlock() }; return Self.networkKind(pathSeen) }
    /// "wifi" / "cellular" / "" from a path signature (PhoneLink.pathSignature: "satisfied|wifi|en0").
    public static func networkKind(_ signature: String?) -> String {
        let parts = (signature ?? "").split(separator: "|", omittingEmptySubsequences: false)
        guard parts.count >= 2 else { return "" }
        let kinds = parts[1].split(separator: ",")
        if kinds.contains("wifi") { return "wifi" }
        if kinds.contains("cell") { return "cellular" }
        return ""
    }

    /// Told every time the road in use changes (the connection view, the shell's strip). Keep the token to stop.
    @discardableResult
    public func watch(_ f: @escaping @Sendable (Road) -> Void) -> UUID {
        let id = UUID()
        lock.lock(); watchers[id] = f; lock.unlock()
        return id
    }
    public func unwatch(_ id: UUID) { lock.lock(); watchers[id] = nil; tryWatchers[id] = nil; lock.unlock() }
    /// Told after every try of the address, whatever the road (the header's "tried Direct … ago"). Stop with `unwatch`.
    @discardableResult
    public func watchTries(_ f: @escaping @Sendable () -> Void) -> UUID {
        let id = UUID()
        lock.lock(); tryWatchers[id] = f; lock.unlock()
        return id
    }

    /// The road without waiting (what the last answer says): for a decision that cannot wait, such as which cards to show.
    public func guess(_ mode: RoadMode, paired: Bool) -> Road {
        switch mode {
        case .direct: return .direct
        case .relay: return paired ? .relay : .direct
        case .auto:
            lock.lock(); defer { lock.unlock() }
            return paired && up == false ? .relay : .direct
        }
    }

    /// The road for a call to `config` now, noted as the road in use.
    public func choose(_ mode: RoadMode, paired: Bool, config: BridgeConfig) async -> Road {
        let auto = mode == .auto && paired
        lock.withLock { lastMode = auto ? .auto : mode == .relay ? .relay : .direct }   // Automatic without a pairing has the address only
        if !auto { stopRetry() }
        guard auto else { let r = guess(mode, paired: paired); use(r); return r }
        // to-do #1318: no address at all (none typed, none learned, none built in): the relay, with no probe. The choice
        // stays Automatic, so the address is taken the moment there is one.
        if config.baseURL.host == BridgeConfig.noBridgeHost { use(.relay); return .relay }
        let key = config.baseURL.absoluteString, t = now()
        let (known, fresh): (Bool?, Bool) = lock.withLock {
            last = config
            if base != key { base = key; up = nil; at = nil }   // another address: what the old one did says nothing
            return (up, at.map { t.timeIntervalSince($0) < ttl } ?? false)
        }
        if let known {
            if !fresh { _ = startProbe(config) }   // a stale answer: used now, found out again behind it
            let r: Road = known ? .direct : .relay
            use(r); return r
        }
        let ok = await startProbe(config).value
        let r: Road = ok ? .direct : .relay
        use(r); return r
    }

    /// The address answered a call: it is there.
    public func directWorked(_ config: BridgeConfig) { mark(true, config) }
    /// A call to the address failed on the network: the next calls take the relay until it answers again. Only an
    /// Automatic call reports one (BridgeClient, BoardRelay), so the address is tried again by itself behind it.
    public func directFailed(_ config: BridgeConfig) { lock.withLock { lastMode = .auto }; mark(false, config) }

    /// The network changed (or a test says so): forget the address's answer and probe it again.
    public func reset() {
        lock.lock(); up = nil; at = nil; retryAttempt = 0; let c = last; lock.unlock()
        if let c { _ = startProbe(c) }
    }

    /// The app came back to the front (to-do #2328): on Automatic's relay, try the address now (not at the next wait),
    /// and start the waits again from the shortest.
    public func foreground() {
        let c: BridgeConfig? = lock.withLock {
            guard lastMode == .auto, up == false, let c = last else { return nil }
            retryAttempt = 0
            return c
        }
        if let c { _ = startProbe(c, timeout: retryTimeout) }
    }

    /// The live profile's address or token changed, or another profile is live (BridgeProfiles calls it): everything
    /// known about the old address goes, so the next call probes the new one before it picks a road and a relay picked
    /// before the address existed is not kept. A probe of the old address still in flight is no longer waited on, and its
    /// answer, when it comes, says nothing about the new one.
    public func addressChanged() {
        lock.lock()
        up = nil; at = nil; base = nil; last = nil; probing = nil; probingKey = nil; probeID = UUID(); tried = nil
        lock.unlock()
        stopRetry()
    }

    /// Re-probe whenever the network changes (never on the first report). Once per process; the app's install calls it.
    public func watchNetwork() {
        lock.lock(); defer { lock.unlock() }
        guard pathMonitor == nil else { return }
        let m = NWPathMonitor()
        m.pathUpdateHandler = { [weak self] path in self?.networkChanged(PhoneLink.pathSignature(path)) }
        m.start(queue: DispatchQueue(label: "roundhouse.bridge-road.path"))
        pathMonitor = m
    }
    /// The network's shape now; a change from the last one forgets the address's answer.
    public func networkChanged(_ signature: String) {
        lock.lock(); let was = pathSeen; pathSeen = signature; lock.unlock()
        if let was, was != signature { reset() }
    }

    private func mark(_ ok: Bool, _ config: BridgeConfig) {
        lock.lock()
        let key = config.baseURL.absoluteString
        // a late answer about an address the app no longer uses (a call or probe started before the address changed)
        // says nothing about the one it uses now
        if let b = base, b != key { lock.unlock(); return }
        base = key; last = config; up = ok; at = now(); tried = at
        let tws = Array(tryWatchers.values)
        let auto = lastMode == .auto
        lock.unlock()
        use(ok ? .direct : .relay)
        if ok { stopRetry() } else if auto { startRetry() }
        for f in tws { f() }
    }

    /// The background tries while Automatic is on the relay (to-do #2328): one loop at a time; each wait is
    /// `retryDelay(attempt)`, then one short probe; it ends on an answer, a road that is no longer Automatic's relay, or
    /// `stopRetry`.
    private func startRetry() {
        lock.lock(); defer { lock.unlock() }
        guard retryTask == nil else { return }
        let id = UUID()
        retryID = id; retryAttempt = 0
        retryTask = Task { [weak self] in
            while let self, !Task.isCancelled {
                let d = self.lock.withLock { () -> TimeInterval in
                    let d = Self.retryDelay(self.retryAttempt); self.retryAttempt += 1; return d
                }
                await self.sleep(d)
                let c: BridgeConfig? = self.lock.withLock {
                    guard self.retryID == id, self.lastMode == .auto, self.up == false else { return nil }
                    return self.last
                }
                guard let c, !Task.isCancelled else { break }
                if await self.startProbe(c, timeout: self.retryTimeout).value { break }
            }
            guard let self else { return }
            self.lock.withLock { if self.retryID == id { self.retryTask = nil } }
        }
    }

    private func stopRetry() {
        lock.lock(); let t = retryTask; retryTask = nil; retryID = UUID(); lock.unlock()
        t?.cancel()
    }

    private func use(_ r: Road) {
        lock.lock()
        let changed = inUse != r
        inUse = r
        let fs = changed ? Array(watchers.values) : []
        lock.unlock()
        for f in fs { f(r) }
    }

    private func startProbe(_ config: BridgeConfig, timeout: TimeInterval? = nil) -> Task<Bool, Never> {
        lock.lock(); defer { lock.unlock() }
        let key = config.baseURL.absoluteString
        if let p = probing, probingKey == key { return p }   // one probe per address: never another address's answer
        let probe = self.probe, timeout = timeout ?? probeTimeout, id = UUID()
        let t = Task<Bool, Never> { [weak self] in
            let ok = await probe(config, timeout)
            guard let self else { return ok }
            let mine = self.lock.withLock { () -> Bool in
                guard self.probeID == id else { return false }   // forgotten (addressChanged) or replaced meanwhile
                self.probing = nil; self.probingKey = nil
                return true
            }
            if mine { self.mark(ok, config) }
            return ok
        }
        probing = t; probingKey = key; probeID = id
        return t
    }

    /// GET /v1/status?app=<app> to the config's own address, never the relay; any HTTP answer is "there".
    public static let statusProbe: Probe = { config, timeout in
        var r = BridgeClient(config: config, direct: true).request("GET", "/v1/status?app=\(config.appId)", timeout: timeout)
        r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let c = PrivateWeb.configuration()
        c.timeoutIntervalForRequest = timeout; c.timeoutIntervalForResource = timeout
        let s = URLSession(configuration: c)
        defer { s.finishTasksAndInvalidate() }
        guard let (_, resp) = try? await s.data(for: r) else { return false }
        return resp is HTTPURLResponse
    }
}

/// The road in use, for a view (the connection view, Roundhouse's strip): BridgeRoad.shared's, on the main actor.
@MainActor
public final class RoadWatch: ObservableObject {
    public static let shared = RoadWatch(BridgeRoad.shared)
    @Published public private(set) var road: Road?

    public init(_ r: BridgeRoad) {
        road = r.road
        r.watch { [weak self] n in Task { @MainActor in self?.road = n } }
    }

    /// Why the road is the relay (to-do #2328; the board's header says it in words, ConnHelpers.relayLine): "chosen"
    /// (Relay only), "noAddress" (no address to try), "noAnswer" (the address did not answer); "" on the address.
    nonisolated public static func relayWhy(_ road: String, mode: RoadMode, host: String?) -> String {
        guard road == Road.relay.rawValue else { return "" }
        if mode == .relay { return "chosen" }
        if (host ?? "").isEmpty || host == BridgeConfig.noBridgeHost { return "noAddress" }
        return "noAnswer"
    }

    /// His words for the road in use: "Using the address (this network reaches the Mac)", "Using the relay…".
    nonisolated public static func words(_ road: Road?, mode: RoadMode, trouble: RoadTrouble? = nil) -> String {
        if trouble == .locked, mode != .direct { return mode == .auto ? "Using the Mac's address only: the relay can't be used right now." : "The relay can't be used right now." }
        switch (mode, road) {
        case (.direct, _): return "Using the Mac's address only. Away from home the app can't reach your Mac: for that, choose Automatic."
        case (.relay, _): return "Using the relay."
        case (.auto, .direct?): return "Using the Mac's address: this network reaches it. Away from it, the relay."
        case (.auto, .relay?): return "Using the relay: the Mac's address does not answer on this network."
        case (.auto, nil): return "The Mac's address when this network reaches it, else the relay."
        }
    }
}

/// Why the relay cannot be used, or is not (to-do #4034). The connection line says it and has the one button that mends it;
/// the setting itself is never changed for it. The words are SetUpError's (native pages) and board ConnHelpers.roadFix.
public enum RoadTrouble: String, Sendable {
    /// The pairing is there, or may be, and could not be read just now (a locked device). It is read again by itself.
    case locked
    /// There was a pairing with this Mac, and there is none any more.
    case unpaired
    /// "Address only" is chosen, on a paired device: worth saying only while the Mac does not answer.
    case addressOnly
}
