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

    /// A profile with no choice saved (every profile from before to-do #477): one with no pairing keeps its one road; a
    /// direct profile with a pairing is automatic (its address, else its relay); a relay profile is automatic only when
    /// it has its own address (an empty one would be the app's built-in address, which may be another Mac).
    public static func implied(viaRelay: Bool, paired: Bool, hasURL: Bool) -> RoadMode {
        guard paired else { return viaRelay ? .relay : .direct }
        return viaRelay && !hasURL ? .relay : .auto
    }

    /// The live profile's road as the app reads it now: the saved choice, else `implied` from its settings.
    public static func live(defaults: UserDefaults = .standard, relayKey: String = "boardViaRelay", paired: Bool) -> RoadMode {
        if let s = defaults.string(forKey: key), let m = RoadMode(rawValue: s) { return m }
        let url = (defaults.string(forKey: "bridgeURL") ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        return implied(viaRelay: defaults.bool(forKey: relayKey), paired: paired, hasURL: !url.isEmpty)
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
public final class BridgeRoad: @unchecked Sendable {
    public static let shared = BridgeRoad()
    /// One GET /v1/status to the address, at most `timeout` seconds: any HTTP answer means it is there.
    public typealias Probe = @Sendable (_ config: BridgeConfig, _ timeout: TimeInterval) async -> Bool

    public var ttl: TimeInterval = 60
    public var probeTimeout: TimeInterval = 3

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

    public init(probe: @escaping Probe = BridgeRoad.statusProbe, now: @escaping @Sendable () -> Date = { Date() }) {
        self.probe = probe; self.now = now
    }

    /// The road in use now (the last call's), nil before any call.
    public var road: Road? { lock.lock(); defer { lock.unlock() }; return inUse }
    /// What the address did last: true answered, false did not, nil not known.
    public var directUp: Bool? { lock.lock(); defer { lock.unlock() }; return up }

    /// Told every time the road in use changes (the connection view, the shell's strip). Keep the token to stop.
    @discardableResult
    public func watch(_ f: @escaping @Sendable (Road) -> Void) -> UUID {
        let id = UUID()
        lock.lock(); watchers[id] = f; lock.unlock()
        return id
    }
    public func unwatch(_ id: UUID) { lock.lock(); watchers[id] = nil; lock.unlock() }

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
        guard mode == .auto, paired else { let r = guess(mode, paired: paired); use(r); return r }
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
    /// A call to the address failed on the network: the next calls take the relay until it answers again.
    public func directFailed(_ config: BridgeConfig) { mark(false, config) }

    /// The network changed (or a test says so): forget the address's answer and probe it again.
    public func reset() {
        lock.lock(); up = nil; at = nil; let c = last; lock.unlock()
        if let c { _ = startProbe(c) }
    }

    /// The live profile's address or token changed, or another profile is live (BridgeProfiles calls it): everything
    /// known about the old address goes, so the next call probes the new one before it picks a road and a relay picked
    /// before the address existed is not kept. A probe of the old address still in flight is no longer waited on, and its
    /// answer, when it comes, says nothing about the new one.
    public func addressChanged() {
        lock.lock()
        up = nil; at = nil; base = nil; last = nil; probing = nil; probingKey = nil; probeID = UUID()
        lock.unlock()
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
        base = key; last = config; up = ok; at = now()
        lock.unlock()
        use(ok ? .direct : .relay)
    }

    private func use(_ r: Road) {
        lock.lock()
        let changed = inUse != r
        inUse = r
        let fs = changed ? Array(watchers.values) : []
        lock.unlock()
        for f in fs { f(r) }
    }

    private func startProbe(_ config: BridgeConfig) -> Task<Bool, Never> {
        lock.lock(); defer { lock.unlock() }
        let key = config.baseURL.absoluteString
        if let p = probing, probingKey == key { return p }   // one probe per address: never another address's answer
        let probe = self.probe, timeout = probeTimeout, id = UUID()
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
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = timeout; c.timeoutIntervalForResource = timeout; c.waitsForConnectivity = false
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

    /// His words for the road in use: "Using the address (this network reaches the Mac)", "Using the relay…".
    nonisolated public static func words(_ road: Road?, mode: RoadMode) -> String {
        switch (mode, road) {
        case (.direct, _): return "Using the Mac's address."
        case (.relay, _): return "Using the relay."
        case (.auto, .direct?): return "Using the Mac's address: this network reaches it. Away from it, the relay."
        case (.auto, .relay?): return "Using the relay: the Mac's address does not answer on this network."
        case (.auto, nil): return "The Mac's address when this network reaches it, else the relay."
        }
    }
}
