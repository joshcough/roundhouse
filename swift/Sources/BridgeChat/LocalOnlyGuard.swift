#if DEBUG
import Accounts
import Foundation
import ObjectiveC

/// For tests: while installed, a URLSession request to anywhere but this machine fails before it is sent and its host is noted in
/// `refused`. Loopback addresses (a stub server) and non-network URLs pass. Unit tests call `allowOnlyThisMachine()`
/// (BridgeChatTestSupport); a UI test sets `Seed.localOnly`, and the app stops at the first such request.
///
/// It covers URLSession.shared, PrivateWeb.session and every session made from a `.default` or `.ephemeral` configuration read after `install()`.
/// Not covered: sessions made earlier, background sessions, web views and raw sockets. Debug builds only.
public final class LocalOnlyGuard: URLProtocol {
    private static let lock = NSLock()
    nonisolated(unsafe) private static var on = false
    nonisolated(unsafe) private static var stopsApp = false
    nonisolated(unsafe) private static var hosts: [String] = []
    private static func locked<T>(_ f: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return f() }

    /// The hosts of the requests refused since `install` or `reset`, oldest first.
    public static var refused: [String] { locked { hosts } }
    public static func reset() { locked { hosts = [] } }
    static var isOn: Bool { locked { on } }

    /// `stopApp`: end the process at a refused request (a UI test cannot read `refused`, but it fails when its app dies).
    public static func install(stopApp: Bool = false) {
        _ = hookConfigurations
        reset()
        locked { on = true; stopsApp = stopApp }
        URLProtocol.registerClass(LocalOnlyGuard.self)   // URLSession.shared
        PrivateWeb.forgetSession()
    }
    public static func uninstall() {
        URLProtocol.unregisterClass(LocalOnlyGuard.self)
        locked { on = false; stopsApp = false }
    }

    /// This machine: localhost, 127.x.x.x, ::1, or a URL that is no network address (file:, data:).
    public static func isLocal(_ url: URL) -> Bool {
        guard ["http", "https", "ws", "wss"].contains(url.scheme?.lowercased() ?? "") else { return true }
        let host = (url.host ?? "").lowercased().trimmingCharacters(in: CharacterSet(charactersIn: "[]"))
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        return host == "localhost" || host == "::1" || (parts.count == 4 && parts[0] == "127" && parts.allSatisfy { UInt8($0) != nil })
    }

    /// `registerClass` reaches only the shared session: the two configuration getters are wrapped, once, to add this class while on.
    private static let hookConfigurations: Void = {
        for name in ["defaultSessionConfiguration", "ephemeralSessionConfiguration"] {
            guard let m = class_getClassMethod(URLSessionConfiguration.self, NSSelectorFromString(name)) else { fatalError("LocalOnlyGuard: no \(name)") }
            typealias Getter = @convention(c) (AnyObject, Selector) -> URLSessionConfiguration
            let original = unsafeBitCast(method_getImplementation(m), to: Getter.self)
            let wrapped: @convention(block) (AnyObject) -> URLSessionConfiguration = { cls in
                let c = original(cls, NSSelectorFromString(name))
                if isOn { c.protocolClasses = [LocalOnlyGuard.self] + (c.protocolClasses ?? []).filter { $0 != LocalOnlyGuard.self } }
                return c
            }
            method_setImplementation(m, imp_implementationWithBlock(wrapped))
        }
    }()

    public override class func canInit(with request: URLRequest) -> Bool { isOn && !(request.url.map(isLocal) ?? true) }
    public override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    public override func startLoading() {
        let host = request.url?.host ?? "?"
        let stop = Self.locked { Self.hosts.append(host); return Self.stopsApp }
        if stop { fatalError("LocalOnlyGuard: a request to \(host) would have left this machine") }
        client?.urlProtocol(self, didFailWithError: URLError(.cannotConnectToHost))
    }
    public override func stopLoading() {}
}
#endif
