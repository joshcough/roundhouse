import Accounts
import Foundation
import CryptoKit
import Security
import Network

/// To-do #2270: how far a long request (a picture, a file) got through the relay. Whoever starts one sets `report` for
/// its task (`UploadProgress.$report.withValue(…) { … }`); `PhoneLink.rpc(…, bytes:…)` calls it with (sent, total)
/// after the head and after each piece. The app's board shows it as a percent on the picture (BoardShell).
public enum UploadProgress {
    @TaskLocal public static var report: (@Sendable (Int, Int) -> Void)? = nil
}

/// The phone's end of the phone relay (PhoneRelay; docs/phone-approvals.md): pairing from the board's QR code, the open
/// prompts, Allow / Deny. Stores the pairing in the Keychain (this device only, after first unlock never: when unlocked).
@MainActor
public final class PhoneLink: ObservableObject {
    public struct Stored: Codable, Equatable {
        public let relay: String
        public let channel: PhoneRelay.Channel
        public let code: String
        public let deviceKey: Data   // the Secure Enclave blob (a software key's raw bytes in tests)
        public let approveKey: Data
        public let pairedAt: Date
    }
    struct Pending { let payload: PhoneRelay.Payload; let pair: (key: SymmetricKey, topic: String); let stored: Stored; var cursor: String; let since: Date }

    @Published public private(set) var paired: Stored?
    /// The saved pairing is there, or may be, and could not be read yet (to-do #3588): `paired` is nil and says nothing.
    public private(set) var unread = false
    private var watch: UnlockWatch?
    @Published public private(set) var prompts: [PhoneRelay.Prompt] = []
    @Published public private(set) var pairingCode: String?   // shown while the Mac waits for it to be typed
    @Published public var note: String = ""
    /// The last scanned code ran out before the Mac said yes.
    @Published private(set) var ranOut = false
    /// The bridge answered "Update the app" (426 update-app, or an answer in a newer protocol than this app reads): the
    /// shell says so, instead of "Bridge not answering" (to-do #333).
    @Published public private(set) var updateNeeded = false
    /// A prompt this device was showing that closed elsewhere (another paired device or the Mac answered first; to-do
    /// #341): "Allowed on iPhone". Shown under the list until the next prompt comes.
    @Published public private(set) var handledElsewhere: String?
    /// Which road failed and why, in his words (to-do #402), for the shell's strip: "Your Mac can't be reached
    /// (roundhouse-relay….workers.dev): this device has no internet connection. Trying again." or "The relay answers, but
    /// the Mac does not: …". nil while calls are answered.
    @Published public private(set) var trouble: String?
    /// The listener closed (or the network changed) and a new one is on its way: the strip says "Reconnecting…".
    @Published public private(set) var reconnecting = false

    let store: PhoneLinkStore
    let makeSigner: (_ biometry: Bool) throws -> (PhoneSigner, Data)
    let loadSigner: (Data) throws -> PhoneSigner
    let transport: (String) -> RelayTransport
    let now: () -> Date
    var pending: Pending?
    var cursor: String?
    var closed = Set<String>()
    /// The board's calls waiting for the bridge's answer (rpc), by rid; the pieces that came so far.
    struct RpcWait { let cont: CheckedContinuation<RpcAnswer, Error>; let path: String; let deadline: Date; var parts: [Int: PhoneRelay.RpcPart] = [:] }
    var rpcWaiting: [String: RpcWait] = [:]
    /// The last answer to each read (GET path), and its etag: the bridge answers "same" when it has not changed.
    var rpcCache: [String: (etag: String, answer: RpcAnswer)] = [:]
    var pumping = false
    var polling = false
    var deviceSigner: PhoneSigner?
    /// How long a board call waits for its answer, and how often the phone's topic is read meanwhile (only while no
    /// listener is open: on the Roundhouse relay the answers come over a held-open WebSocket and nothing is polled).
    public var rpcTimeout: TimeInterval = 25
    /// A picture's read (GET /v1/shots/… or /v1/images/…) may come in up to 240 pieces (to-do #321): it waits longer.
    public var rpcPictureTimeout: TimeInterval = 60
    static func isPicture(_ path: String) -> Bool { path.hasPrefix("/v1/shots/") || path.hasPrefix("/v1/images/") }
    public var rpcPollEvery: TimeInterval = 0.6

    // MARK: the held-open listener and the bridge's push (docs/phone-approvals.md "What it costs")
    /// The listener on the phone's topic, when the relay has one; `live` once it is up. Closed, it is opened again after
    /// 1, 2, 4 ... 60 s, and meanwhile the topic is polled as before.
    var listener: RelayListener?
    public private(set) var live = false
    var listenFails = 0
    var listenRetryAt = Date.distantPast
    /// The board's reads the phone may answer itself: the bridge pushes `changed` for these while the phone watches.
    public static let pushPaths: Set<String> = ["/v1/status", "/v1/agents", "/v1/todos", "/v1/todos/graph", "/v1/board/thread", "/v1/changes"]
    /// When the last `watch` went out (it lasts 5 min on the bridge; renewed after `watchRenew`).
    var watchSentAt = Date.distantPast
    public var watchRenew: TimeInterval = 240
    /// The cached reads (rpcCache keys) that nothing has changed since: answered here, with no request.
    var fresh = Set<String>()
    /// How many board calls went out through the relay, and how many were answered from a fresh copy (tests, the log).
    public private(set) var sentCalls = 0
    public private(set) var localAnswers = 0

    /// An answer from the bridge to one board call through the relay.
    public struct RpcAnswer: Equatable, Sendable {
        public let status: Int
        public let type: String
        public let body: Data
        public init(status: Int, type: String, body: Data) { self.status = status; self.type = type; self.body = body }
    }

    public init(store: PhoneLinkStore = KeychainPhoneLinkStore(),
                makeSigner: @escaping (Bool) throws -> (PhoneSigner, Data) = { b in let s = try EnclaveSigner.make(biometry: b); return (s, s.key.dataRepresentation) },
                loadSigner: @escaping (Data) throws -> PhoneSigner = { try EnclaveSigner.load($0) },
                transport: @escaping (String) -> RelayTransport = { PhoneRelayClient(base: $0) },
                now: @escaping () -> Date = Date.init) {
        self.store = store; self.makeSigner = makeSigner; self.loadSigner = loadSigner; self.transport = transport; self.now = now
        do { paired = try store.load() } catch {
            unread = true
            watch = UnlockWatch { [weak self] in self?.readAgain() }
        }
    }

    /// Reads the saved pairing when it could not be read before (at the unlock, and before the profiles look at it).
    public func readAgain() {
        guard unread else { return }
        do { let saved = try store.load(); known(); paired = saved } catch {}
    }
    private func known() { unread = false; watch = nil }

    /// Scanned: make the keys, send the pairing message, and show the code he must type at the Mac. The pairing is
    /// stored only when the bridge answers "paired" with this code (refresh()).
    @discardableResult
    public func pair(scanned: String, name: String) async throws -> String {
        cancelPairing(); ranOut = false   // a new scan starts over: a failed one leaves the Scan button, never an old code (msg #462)
        let p = try PhoneRelay.parsePayload(scanned)
        let x = Curve25519.KeyAgreement.PrivateKey()
        let shared = try x.sharedSecretFromKeyAgreement(with: .init(rawRepresentation: p.bridgeKey)).withUnsafeBytes { Data($0) }
        let (device, deviceBlob) = try makeSigner(false), (approve, approveBlob) = try makeSigner(true)
        let pk = PhoneRelay.pairKeys(secret: p.secret)
        let xs = PhoneRelay.b64u(x.publicKey.rawRepresentation), ds = PhoneRelay.b64u(device.publicKeyX963), aps = PhoneRelay.b64u(approve.publicKeyX963)
        let nm = String(name.unicodeScalars.filter { $0.isASCII && $0.value >= 0x20 && $0.value < 0x7f }.map(Character.init).prefix(32))
        let id = PhoneRelay.randomId(), t = PhoneRelay.nowMs()
        let asig = try approve.sign(Data(PhoneRelay.pairSigText(id: id, t: t, x: xs, device: ds, approve: aps, name: nm).utf8))
        var body: [String: Any] = ["x": xs, "device": ds, "approve": aps, "name": nm, "asig": PhoneRelay.b64u(asig)]
        if let kind = BridgeDevice.kind { body["deviceKind"] = kind }   // to-do #3047: iPad, iPhone or Mac, whatever its name says
        // pairing again with the same bridge: the bridge drops this device's old pairing, so no stale twin stays (to-do #341)
        if let old = paired, old.relay == p.relay { body["replaces"] = old.channel.pid }
        let since = String(Int(now().timeIntervalSince1970) - 5)
        try await transport(p.relay).post(pk.topic, try PhoneRelay.envelope(pk.key, type: "pair", body: body, device: device, t: t, id: id))
        let code = PhoneRelay.pairCode(x: x.publicKey.rawRepresentation, device: device.publicKeyX963, approve: approve.publicKeyX963)
        let stored = Stored(relay: p.relay, channel: PhoneRelay.channelKeys(shared: shared, secret: p.secret), code: code, deviceKey: deviceBlob, approveKey: approveBlob, pairedAt: now())
        pending = Pending(payload: p, pair: pk, stored: stored, cursor: since, since: now())
        pairingCode = code
        return code
    }

    /// One poll: the pairing answer while pairing, else the prompts. Errors become `note` (the list stays as it was).
    public func refresh() async {
        do {
            if var p = pending {
                // the code is void on the Mac by then, and a Mac that said no says nothing: never wait for ever
                if now().timeIntervalSince(p.since) > Self.codeLife { cancelPairing(); note = ""; ranOut = true; return }
                for m in try await transport(p.stored.relay).poll(p.pair.topic, since: p.cursor) {
                    p.cursor = m.id
                    if case .paired(let code, let pid)? = PhoneRelay.read(p.pair.key, m.message), code == p.stored.code, pid == p.stored.channel.pid {
                        try store.save(p.stored); known(); paired = p.stored; pending = nil; pairingCode = nil; cursor = nil; note = ""
                        return
                    }
                }
                pending = p; if !note.isEmpty { note = "" }
                return
            }
            startListening()
            if !live { try await pollChannel() }
            dropExpired()
            note = ""
        } catch { note = pending == nil ? Self.noConnection : SetUpError.macAwayWhilePairing(BridgeDevice.kind ?? "device").words }
    }

    /// Opens the listener on the phone's topic if the relay has one and none is open (after its back-off).
    public func startListening() {
        guard let s = paired, listener == nil, now() >= listenRetryAt else { return }
        let since = cursor ?? String(Int(now().timeIntervalSince1970) - 600)
        let token = ListenToken()
        guard let l = transport(s.relay).listen(s.channel.toPhone, since: since,
            onMessage: { id, body in Task { @MainActor [weak self] in self?.heard(id, body, token) } },
            onClose: { Task { @MainActor [weak self] in self?.lost(token) } }) else { return }
        listener = l; listenToken = token; live = true; fresh.removeAll()
        watchNetwork()
        // a listener that has not closed within a few seconds is up (its heartbeat closes it if it is not)
        if reconnecting { Task { @MainActor [weak self] in try? await Task.sleep(nanoseconds: 3_000_000_000); if let self, self.listenToken === token { self.reconnecting = false } } }
    }

    // MARK: the network moving under the listener (to-do #402)
    /// Wi-Fi to cellular (or back): the held-open socket was on the old network and may never say it died, so it is
    /// replaced at once (one request) instead of after its heartbeat finds it dead.
    var pathMonitor: NWPathMonitor?
    var pathSeen: String?
    /// Off in tests that report the network themselves (networkChanged).
    public var watchesNetwork = true
    func watchNetwork() {
        guard watchesNetwork, pathMonitor == nil else { return }
        let m = NWPathMonitor()
        m.pathUpdateHandler = { path in
            let sig = Self.pathSignature(path)
            Task { @MainActor [weak self] in self?.networkChanged(sig) }
        }
        m.start(queue: DispatchQueue(label: "roundhouse.phone-relay.path"))
        pathMonitor = m
    }
    nonisolated static func pathSignature(_ p: NWPath) -> String {
        let kinds: [(NWInterface.InterfaceType, String)] = [(.wifi, "wifi"), (.cellular, "cell"), (.wiredEthernet, "wired"), (.other, "other")]
        return "\(p.status)|" + kinds.filter { p.usesInterfaceType($0.0) }.map(\.1).joined(separator: ",") + "|" + p.availableInterfaces.map(\.name).joined(separator: ",")
    }
    /// The network's shape now; a change (never the first report) replaces the listener.
    public func networkChanged(_ signature: String) {
        defer { pathSeen = signature }
        guard let was = pathSeen, was != signature, paired != nil else { return }
        reconnecting = true
        reopenListener()
    }
    /// The app came back to the front: the listener may have died while it was away; ping it now.
    public func foreground() { listener?.probe() }
    var listenToken: ListenToken?
    final class ListenToken: @unchecked Sendable {}
    func heard(_ id: String, _ body: String, _ token: ListenToken) {
        guard token === listenToken else { return }
        listenFails = 0; reconnecting = false
        handle(id, body)
    }
    func lost(_ token: ListenToken) {
        guard token === listenToken else { return }
        listener = nil; listenToken = nil; live = false; fresh.removeAll(); reconnecting = true
        listenFails += 1
        listenRetryAt = now().addingTimeInterval(min(60, pow(2, Double(min(6, listenFails - 1)))))
    }
    func stopListening() { listener?.cancel(); listener = nil; listenToken = nil; live = false; fresh.removeAll() }
    /// The listener heard nothing for a call: closed and opened again now (no back-off: it was not refused), and every
    /// cached read is asked again (a `changed` may have been missed while it was deaf).
    public func reopenListener() {
        stopListening(); watchSentAt = .distantPast; listenRetryAt = .distantPast
        startListening()
    }

    /// One read of the phone's topic: prompts, closed cards and the board's answers. One read at a time (the cursor is shared).
    func pollChannel() async throws {
        guard let s = paired, !polling else { return }
        polling = true
        defer { polling = false }
        for m in try await transport(s.relay).poll(s.channel.toPhone, since: cursor ?? String(Int(now().timeIntervalSince1970) - 600)) {
            handle(m.id, m.message)
        }
    }
    /// One message on the phone's topic, polled or pushed.
    func handle(_ id: String, _ body: String) {
        guard let s = paired else { return }
        cursor = id
        switch PhoneRelay.read(SymmetricKey(data: s.channel.key), body) {
        case .prompt(let pr)?: if !closed.contains(pr.ask) && !prompts.contains(where: { $0.ask == pr.ask }) { prompts.append(pr); handledElsewhere = nil }
        case .closed(let ask, let status, let by)?:
            // still on screen here: this device did not answer it, so say who did
            if prompts.contains(where: { $0.ask == ask }) { handledElsewhere = Self.handledText(status: status, by: by) }
            closed.insert(ask); prompts.removeAll { $0.ask == ask }
        case .rpcReply(let part)?: rpcPart(part)
        case .rpcTooNew(let rid)?:
            updateNeeded = true
            if let w = rpcWaiting.removeValue(forKey: rid) { w.cont.resume(returning: Self.updateApp) }
            else { if tooNewEarly.count >= 32 { tooNewEarly.removeAll() }; tooNewEarly.insert(rid) }   // came before its call waits
        case .changed(let paths)? where paths.contains("*"):
            fresh.removeAll(); watchSentAt = .distantPast
        case .changed(let paths)?:
            fresh = fresh.filter { key in
                let pathname = String(key.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
                return !paths.contains { pathname == $0 || pathname.hasPrefix($0 + "/") }
            }
        default: break
        }
    }

    // MARK: the app's board over the relay (rpc; bridge/phonerelay.mjs rpcCheck)

    /// One board call through the relay: signed by the device key (no Face ID: the bridge never takes a decision this way),
    /// answered in pieces on the phone's topic. A read sends the etag of the copy it holds; "same" answers that copy. A
    /// body too long for one message (a long chat message) goes in pieces (`rpc(…, bytes:type:)`).
    /// `fields`: a chat turn's song and job (NativeRelayCall.fields; the bridge takes them on POST /v1/chat/completions only).
    public func rpc(method: String, path: String, app: String, body: String?, fields: [String: String] = [:]) async throws -> RpcAnswer {
        if let body, body.utf8.count > PhoneRelay.rpcInlineMax {
            return try await rpc(method: method, path: path, app: app, bytes: Data(body.utf8), type: "application/json", fields: fields)
        }
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        if deviceSigner == nil { deviceSigner = try loadSigner(s.deviceKey) }
        startListening()
        let watching = live && now().timeIntervalSince(watchSentAt) < watchRenew
        // nothing changed since the copy was fetched (the bridge would have said so): answered here, no request
        if method == "GET", watching, fresh.contains(path), let c = rpcCache[path] { localAnswers += 1; return c.answer }
        if method != "GET" { fresh.removeAll() }   // a write may change any read: ask the bridge again
        if live && !watching {
            let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "watch", body: ["app": app], device: deviceSigner!)
            watchSentAt = now()   // first, so the board's other calls of this round do not send one each
            do { try await transport(s.relay).post(s.channel.toBridge, env) } catch { watchSentAt = .distantPast; throw relayFailed(s, error) }
        }
        sentCalls += 1
        let rid = PhoneRelay.randomId()
        var b: [String: Any] = ["rid": rid, "method": method, "path": path, "app": app, "pv": PhoneRelay.protocolVersion]
        for (k, v) in fields { b[k] = v }
        if method == "POST", let kind = BridgeDevice.kind { b["deviceKind"] = kind }   // to-do #3047; an older bridge does not read it
        if MessageOrigin.isMessage(method, path) { b.merge(MessageOrigin.fields()) { old, _ in old } }   // story #625: sealed with the message
        if let body { b["body"] = body }
        if method == "GET", let c = rpcCache[path] { b["etag"] = c.etag }
        let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "rpc", body: b, device: deviceSigner!)
        do { try await transport(s.relay).post(s.channel.toBridge, env) } catch { throw relayFailed(s, error) }
        return try await reply(rid, path: method == "GET" ? path : "")
    }

    /// A long request (a picture, a long message; bridge/phonerelay.mjs rpcAssembler): the call with the body's size,
    /// sha256 and type, then the body in pieces under 3 KB, each its own envelope signed by the device key, one after
    /// another (a relay that says "slow down" is waited out). The bridge runs it once every piece has come.
    public func rpc(method: String, path: String, app: String, bytes: Data, type: String, fields: [String: String] = [:]) async throws -> RpcAnswer {
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        if deviceSigner == nil { deviceSigner = try loadSigner(s.deviceKey) }
        let rid = PhoneRelay.randomId(), split = PhoneRelay.rpcSplit(rid: rid, data: bytes, type: type)
        var b: [String: Any] = ["rid": rid, "method": method, "path": path, "app": app, "pv": PhoneRelay.protocolVersion]
        for (k, v) in fields { b[k] = v }
        if let kind = BridgeDevice.kind { b["deviceKind"] = kind }
        if MessageOrigin.isMessage(method, path) { b.merge(MessageOrigin.fields()) { old, _ in old } }
        b.merge(split.head) { _, new in new }
        let key = SymmetricKey(data: s.channel.key), relay = transport(s.relay)
        do {
            // each piece is signed as it goes, so one sent after a wait (a "slow down") is never older than its send
            try await postPatiently(relay, s.channel.toBridge, try PhoneRelay.envelope(key, type: "rpc", body: b, device: deviceSigner!))
            let total = split.pieces.count, report = UploadProgress.report
            report?(0, total)
            for (i, p) in split.pieces.enumerated() {
                guard paired != nil else { throw PhoneRelay.Failure.notPaired }   // forgotten meanwhile
                try await postPatiently(relay, s.channel.toBridge, try PhoneRelay.envelope(key, type: "rpc-part", body: p, device: deviceSigner!))
                report?(i + 1, total)
            }
        } catch PhoneRelay.Failure.notPaired { throw PhoneRelay.Failure.notPaired } catch { throw relayFailed(s, error) }
        return try await reply(rid, path: "")
    }

    // MARK: what a person reads when it does not work

    nonisolated static let noConnection = "No connection to your Mac right now. This page tries again by itself. You can also answer on the Mac."
    /// A scanned code that did not work: what to do next, never the error's own name.
    nonisolated static func scanWords(_ error: Error, device: String = BridgeDevice.kind ?? "device") -> String { SetUpError.scan(error, device: device).words }
    /// A code's life: as long as the bridge keeps it (PAIR_MS in bridge/phonerelay.mjs).
    static let codeLife: TimeInterval = 5 * 60
    /// What stands in the way of the pairing that runs, or why the last one ended without an answer.
    var pairingTrouble: String? { ranOut ? SetUpError.codeRanOut.words : pending != nil && !note.isEmpty ? note : nil }
    /// Allow or Deny that did not arrive.
    nonisolated static let notSent = "Your answer did not get to the Mac. Try again, or answer there."

    /// A post to the relay failed: the strip says which road and why. The error goes on as it was.
    func relayFailed(_ s: Stored, _ error: Error) -> Error {
        trouble = Self.relayTrouble(host: URL(string: s.relay)?.host ?? s.relay, error)
        return error
    }
    /// The words for a relay that could not be reached (to-do #402): the road (the relay's host) and what failed, so
    /// "no internet", DNS, TLS and a refusal are never all "not answering".
    nonisolated public static func relayTrouble(host: String, _ error: Error) -> String {
        let network = "this network does not let the app through. Try another Wi-Fi, or mobile data"
        let why: String, cause: String
        if case PhoneRelay.Failure.relay(let code)? = error as? PhoneRelay.Failure {
            (why, cause) = (code == 429 ? "too much was sent in a short time. Wait a minute" : "the server between the two has a problem", "\(code)")
        } else if let u = error as? URLError {
            switch u.code {
            case .notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff: (why, cause) = ("this device has no internet connection. Connect it", "")
            case .cannotFindHost, .dnsLookupFailed: (why, cause) = (network, "DNS")
            case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
                 .serverCertificateHasUnknownRoot, .clientCertificateRejected, .clientCertificateRequired: (why, cause) = (network, "TLS")
            case .timedOut: (why, cause) = ("no answer came in time", "")
            case .networkConnectionLost: (why, cause) = ("the network changed", "")
            case .cannotConnectToHost: (why, cause) = (network, "refused")
            default: (why, cause) = ("the connection failed", "\(u.code.rawValue)")
            }
        } else { (why, cause) = ("the connection failed", "") }
        return "Your Mac can't be reached from here: \(why). It tries again by itself." + (cause.isEmpty ? "" : " (\(host): \(cause))")
    }
    /// A call the relay took but nobody answered: the relay works, so the Mac's end is the trouble.
    nonisolated public static let macSilent = "Your Mac does not answer. Is it on, awake and online? It tries again by itself."

    /// How long a "slow down" (429) from the relay is waited out before the same message is sent again, and how often.
    public var relayBusyWait: TimeInterval = 1.5
    public var relayBusyTries = 8
    func postPatiently(_ relay: RelayTransport, _ topic: String, _ body: String) async throws {
        var tries = 0
        while true {
            do { return try await relay.post(topic, body) } catch PhoneRelay.Failure.relay(429) where tries + 1 < relayBusyTries {
                tries += 1
                try await Task.sleep(nanoseconds: UInt64(relayBusyWait * 1_000_000_000))
            }
        }
    }

    /// Waits for the bridge's answer to `rid` (pump reads the phone's topic meanwhile).
    /// Pieces that came before their call was waiting for them (over a listener the answer can arrive before the post
    /// returns) are taken from `early`.
    func reply(_ rid: String, path: String) async throws -> RpcAnswer {
        try await withCheckedThrowingContinuation { cont in
            if tooNewEarly.remove(rid) != nil { return cont.resume(returning: Self.updateApp) }
            rpcWaiting[rid] = RpcWait(cont: cont, path: path, deadline: now().addingTimeInterval(Self.isPicture(path) ? rpcPictureTimeout : rpcTimeout))
            for p in early.removeValue(forKey: rid) ?? [] { rpcPart(p) }
            if rpcWaiting[rid] != nil { pump() }
        }
    }
    /// Answers to calls not yet waiting (at most 32 calls' worth; a stray one is dropped with the rest).
    var early: [String: [PhoneRelay.RpcPart]] = [:]
    /// Calls whose answer came in a protocol newer than this app reads, before the call waited for it.
    var tooNewEarly = Set<String>()
    static let updateApp = RpcAnswer(status: 426, type: "application/json", body: PhoneRelay.updateAppBody)

    /// Change the bridge's settings or restart it (to-do #290; bridge/phonerelay.mjs adminCheck): signed by the approve key,
    /// so Face ID asks first, never the device key alone. op "settings" with the change ({key: value | NSNull}), or
    /// "restart" with no args. The bridge answers on the phone's topic like a board call, and only then applies a relay
    /// change (at its restart) or restarts, so the answer always arrives.
    public func admin(op: String, args: [String: Any] = [:]) async throws -> RpcAnswer {
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        if deviceSigner == nil { deviceSigner = try loadSigner(s.deviceKey) }
        let rid = PhoneRelay.randomId()
        let body = try PhoneRelay.adminBody(pid: s.channel.pid, rid: rid, op: op, args: PhoneRelay.json(args), approve: try loadSigner(s.approveKey))
        let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "admin", body: body, device: deviceSigner!)
        do { try await transport(s.relay).post(s.channel.toBridge, env) } catch { throw relayFailed(s, error) }
        return try await reply(rid, path: "")
    }

    /// Reads the phone's topic often while a board call waits, and stops when none does. A call that times out while the
    /// listener says it is open means the listener hears nothing (it died quietly: the iPad slept, the network moved, the
    /// relay dropped it): it is closed and opened again at once, and the topic is read meanwhile (to-do #333), so the next
    /// call is answered instead of every call timing out until the app is restarted.
    func pump() {
        guard !pumping else { return }
        pumping = true
        Task { @MainActor in
            defer { pumping = false }
            while !rpcWaiting.isEmpty {
                if !live { try? await pollChannel() }
                var expired = false
                for (rid, w) in rpcWaiting where now() > w.deadline { rpcWaiting[rid] = nil; expired = true; w.cont.resume(throwing: PhoneRelay.Failure.timedOut) }
                if expired { trouble = Self.macSilent }
                if expired, live { reopenListener() }
                if rpcWaiting.isEmpty { break }
                try? await Task.sleep(nanoseconds: UInt64(rpcPollEvery * 1_000_000_000))
            }
        }
    }

    func rpcPart(_ p: PhoneRelay.RpcPart) {
        trouble = nil   // the bridge answered through the relay: both roads work
        guard var w = rpcWaiting[p.rid] else {
            if early[p.rid] == nil, early.count >= 32 { early.removeAll() }
            if (early[p.rid]?.count ?? 0) < PhoneRelay.rpcLongMaxParts { early[p.rid, default: []].append(p) }
            return
        }
        // a long answer is a picture's only, and it must be one the board asked for as a read (never a write's answer)
        if p.n > PhoneRelay.rpcMaxParts, !Self.isPicture(w.path) { rpcWaiting[p.rid] = nil; return w.cont.resume(throwing: PhoneRelay.Failure.badReply) }
        w.parts[p.i] = p
        guard w.parts.count >= p.n else { rpcWaiting[p.rid] = w; return }
        rpcWaiting[p.rid] = nil
        if p.same {
            if let c = rpcCache[w.path], c.etag == p.etag {
                let pathname = String(w.path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
                if live, Self.pushPaths.contains(pathname) { fresh.insert(w.path) }
                return w.cont.resume(returning: c.answer)
            }
            return w.cont.resume(throwing: PhoneRelay.Failure.badReply)
        }
        guard let data = PhoneRelay.rpcJoin(Array(w.parts.values)) else { return w.cont.resume(throwing: PhoneRelay.Failure.badReply) }
        let a = RpcAnswer(status: p.status, type: p.type, body: data)
        if p.status == 426 { updateNeeded = true }
        // the board's JSON reads only (never a picture), at most 32 paths
        if !w.path.isEmpty, p.status == 200, !p.etag.isEmpty, !w.path.hasPrefix("/v1/images/"), !w.path.hasPrefix("/v1/shots/") {
            if rpcCache[w.path] == nil, rpcCache.count >= 32 { rpcCache.removeAll(); fresh.removeAll() }
            rpcCache[w.path] = (p.etag, a)
            let pathname = String(w.path.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)[0])
            if live, Self.pushPaths.contains(pathname) { fresh.insert(w.path) }
        }
        w.cont.resume(returning: a)
    }
    /// The open cards the relay has not brought here (to-do #3071); one answered here, or closed, is not one of them.
    public func notHere(_ asks: [AskCard]) -> [AskCard] { asks.filter { a in !closed.contains(a.id) && !prompts.contains { $0.ask == a.id } } }
    /// Leave it on a card this device cannot allow (to-do #4150): out of its list, and nobody is told.
    public func putAway(_ ask: String) { closed.insert(ask); prompts.removeAll { $0.ask == ask } }
    func dropExpired() { let ms = Int64(now().timeIntervalSince1970 * 1000); prompts.removeAll { $0.expiresAt < ms } }

    /// His Allow or Deny (the approve key asks for Face ID here). An Allow of a prompt the phone could not show in full is refused.
    public func answer(_ prompt: PhoneRelay.Prompt, allow: Bool) async throws {
        guard let s = paired else { throw PhoneRelay.Failure.notPaired }
        guard !allow || prompt.allowable else { throw PhoneRelay.Failure.signing }
        let body = try PhoneRelay.answerBody(pid: s.channel.pid, prompt: prompt, allow: allow, approve: try loadSigner(s.approveKey))
        let env = try PhoneRelay.envelope(SymmetricKey(data: s.channel.key), type: "answer", body: body, device: try loadSigner(s.deviceKey))
        try await transport(s.relay).post(s.channel.toBridge, env)
        closed.insert(prompt.ask); prompts.removeAll { $0.ask == prompt.ask }
    }

    /// The words for a prompt that closed elsewhere: "Allowed on iPhone", "Denied on the Mac", "Expired".
    nonisolated static func handledText(status: String, by: String) -> String {
        let word = ["allowed": "Allowed", "denied": "Denied", "expired": "Expired", "gone": "Gone: Claude stopped asking"][status] ?? "Answered"
        return by.isEmpty || status == "expired" || status == "gone" ? word : word + " on " + by
    }

    /// Gives up on a pairing the Mac has not confirmed: nothing was stored, so the sheet shows "Scan" again.
    public func cancelPairing() { pending = nil; pairingCode = nil }

    /// A profile switch (BridgeProfiles, to-do #307): this pairing, or none, becomes the live one. Everything the old one
    /// held (prompts, cursor, cached reads, a pairing under way, calls waiting) goes; nothing is sent to either bridge.
    public func adopt(_ s: Stored?) throws {
        guard let s else { forget(); listenRetryAt = .distantPast; return }
        try store.save(s)   // first, over the old one: when it cannot be saved the old one stays, here and in the keychain
        drop()
        listenRetryAt = .distantPast   // the old relay's back-off is not the new one's
        paired = s
    }

    public func forget() { store.clear(); drop() }
    /// "Forget this Mac", pressed: nothing was lost, so no line asks for a new code (to-do #4034).
    public func forgetByTap() { forgotten = true; forget() }
    var forgotten = false   // until the profile has it (BridgeProfiles.capture)

    private func drop() {
        known()
        stopListening(); watchSentAt = .distantPast; early = [:]; trouble = nil; reconnecting = false
        paired = nil; pending = nil; pairingCode = nil; prompts = []; cursor = nil; rpcCache = [:]; deviceSigner = nil; updateNeeded = false
        for (_, w) in rpcWaiting { w.cont.resume(throwing: PhoneRelay.Failure.notPaired) }
        rpcWaiting = [:]
    }
}

public protocol PhoneLinkStore {
    /// nil: not paired. A pairing that is there and cannot be read now throws: never take that for "not paired".
    func load() throws -> PhoneLink.Stored?
    func save(_ s: PhoneLink.Stored) throws
    func clear()
}
/// The pairing in the Keychain: this device only, readable while unlocked, never in a backup.
/// A pairing held in memory only: another profile's, for one call to its bridge through its own relay channel (to-do
/// #329: telling a bridge that is not the live one about this device's notifications). Nothing reaches the Keychain.
public final class MemoryPhoneLinkStore: PhoneLinkStore {
    private var s: PhoneLink.Stored?
    public init(_ s: PhoneLink.Stored?) { self.s = s }
    public func load() -> PhoneLink.Stored? { s }
    public func save(_ s: PhoneLink.Stored) throws { self.s = s }
    public func clear() { s = nil }
}

public struct KeychainPhoneLinkStore: PhoneLinkStore {
    let item: KeychainItem
    public init() { self.init(keychain: SystemKeychain()) }
    init(keychain: Keychain) { item = KeychainItem(service: "roundhouse.phone-relay", account: "pairing", protection: kSecAttrAccessibleWhenUnlockedThisDeviceOnly, keychain: keychain) }
    public func load() throws -> PhoneLink.Stored? { try item.read(PhoneLink.Stored.self) }
    /// There is a pairing and it can be used now (a locked device: not now).
    public var isPaired: Bool { (try? load()) != nil }
    /// The same for the choice of a road (to-do #4034): a pairing that cannot be read now is not known, never "none". The
    /// address is then still tried first; a call that needs the relay says that it did not answer.
    public var mayBePaired: Bool { do { return try load() != nil } catch { return true } }
    public func save(_ s: PhoneLink.Stored) throws { do { try item.write(try JSONEncoder().encode(s)) } catch { throw PhoneRelay.Failure.signing } }
    public func clear() { item.remove() }
}
