import Foundation

/// Back to the Mac's address after it moved (to-do #1954: "my laptop IP changed [and] I'm on the relay"): a new hotel or a
/// new Wi-Fi lease gives the Mac another address, the saved one stops answering and "Automatic" takes the relay. While
/// the app is on the relay it asks the bridge, through the relay (GET /v1/status?lan=1, end-to-end encrypted, only the
/// paired phone is told: bridge/phonerelay.mjs lanUrls), every address it listens on now, tries each one straight from
/// here with the profile's token, and keeps the first that answers, so the next call goes direct and so does the next
/// launch. None answers (another network): the relay stays. No pairing again, nothing to type.
public enum DirectRediscovery {
    /// How often the app asks while it is on the relay, and otherwise (an empty or learned address only).
    public static let relayEvery: TimeInterval = 60
    public static let idleEvery: TimeInterval = 300
    /// A forced ask (the road just switched to the relay, a new pairing) still waits this long after the last one.
    public static let forcedFloor: TimeInterval = 10
    /// Each address's own probe: a LAN answers well inside this.
    public static let probeTimeout: TimeInterval = 2

    public typealias Probe = @Sendable (_ config: BridgeConfig, _ timeout: TimeInterval) async -> Bool

    /// Whether to ask the bridge again now.
    public static func due(now: Date, last: Date?, onRelay: Bool, force: Bool = false) -> Bool {
        guard let last else { return true }
        let gap = now.timeIntervalSince(last)
        if force { return gap >= forcedFloor }
        return gap >= (onRelay ? relayEvery : idleEvery)
    }

    /// The bridge's addresses in the order to try: `prefer` (the saved address) first when the bridge still lists it, so
    /// a working address is never swapped for another of the same Mac's.
    public static func order(_ urls: [String], prefer: String?) -> [String] {
        var seen = Set<String>(), out: [String] = []
        let p = prefer?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        for u in (urls.contains(p) ? [p] : []) + urls where seen.insert(u).inserted && usable(u) { out.append(u) }
        return out
    }

    /// An http(s) address with a host.
    public static func usable(_ s: String) -> Bool {
        guard let u = URL(string: s), let h = u.host, !h.isEmpty else { return false }
        return ["http", "https"].contains(u.scheme?.lowercased() ?? "")
    }

    /// Probes every address at once (each at most `timeout`) and returns the first in `urls`' order that answered, as soon
    /// as every one before it has failed; nil when none did.
    public static func pick(urls: [String], token: String, prefer: String? = nil, appId: String = "chat",
                            timeout: TimeInterval = probeTimeout, probe: @escaping Probe = verifiedProbe) async -> String? {
        let list = order(urls, prefer: prefer)
        guard !list.isEmpty else { return nil }
        let t = token.trimmingCharacters(in: .whitespacesAndNewlines)
        return await withTaskGroup(of: (Int, Bool).self) { g in
            for (i, s) in list.enumerated() {
                var c = BridgeConfig(baseURL: URL(string: s)!, token: t.isEmpty ? nil : t, sessionKey: "rediscover")
                c.appId = appId
                g.addTask { (i, await probe(c, timeout)) }
            }
            var result = [Bool?](repeating: nil, count: list.count)
            for await (i, up) in g {
                result[i] = up
                // the earliest address not known to have failed: done when it answered, keep waiting while it is pending
                if let first = result.firstIndex(where: { $0 != false }), result[first] == true { g.cancelAll(); return list[first] }
            }
            return nil
        }
    }

    /// GET /v1/status straight to the address (never the relay) with the profile's own token, as every direct call
    /// sends it: only an HTTP 200 with a JSON object counts (a 401 is another bridge or a token that changed; a captive
    /// portal's page is not JSON).
    public static let verifiedProbe: Probe = { config, timeout in
        var r = BridgeClient(config: config, direct: true).request("GET", "/v1/status?app=\(config.appId)", timeout: timeout)
        r.cachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        let c = URLSessionConfiguration.ephemeral
        c.timeoutIntervalForRequest = timeout; c.timeoutIntervalForResource = timeout; c.waitsForConnectivity = false
        let s = URLSession(configuration: c)
        defer { s.finishTasksAndInvalidate() }
        guard let (data, resp) = try? await s.data(for: r), (resp as? HTTPURLResponse)?.statusCode == 200 else { return false }
        return (try? JSONSerialization.jsonObject(with: data)) is [String: Any]
    }

    /// Whether a saved address is a bare LAN address (a private IPv4, an IPv6 unique-local or link-local one): one the
    /// Mac's next lease replaces, so a verified new address may take its place even when he typed it. A host name or a
    /// Tailscale (100.64.0.0/10) address stays his.
    public static func lanLiteral(_ s: String) -> Bool {
        guard let u = URL(string: s.trimmingCharacters(in: .whitespacesAndNewlines)), var h = u.host?.lowercased() else { return false }
        if h.hasPrefix("[") && h.hasSuffix("]") { h = String(h.dropFirst().dropLast()) }
        let parts = h.split(separator: ".", omittingEmptySubsequences: false)
        if parts.count == 4 {
            let n = parts.compactMap { Int($0) }
            guard n.count == 4, n.allSatisfy({ (0...255).contains($0) }) else { return false }
            return n[0] == 10 || (n[0] == 192 && n[1] == 168) || (n[0] == 172 && (16...31).contains(n[1])) || (n[0] == 169 && n[1] == 254)
        }
        guard h.contains(":"), h.allSatisfy({ $0.isHexDigit || $0 == ":" || $0 == "." || $0 == "%" }) else { return false }
        return h.hasPrefix("fc") || h.hasPrefix("fd") || h.hasPrefix("fe8") || h.hasPrefix("fe9") || h.hasPrefix("fea") || h.hasPrefix("feb")
    }
}
