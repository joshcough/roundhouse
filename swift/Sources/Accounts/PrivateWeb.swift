import Foundation

/// The one place web sessions are made (to-do #3622). A `.default` session and `URLSession.shared` keep answers in
/// Library/Caches/<app>/Cache.db, next to the headers that asked for them: a key, a password or a token in plain text.
/// A session made here keeps no answers, cookies or sign-ins anywhere. tests/private-web.test.mjs refuses any other way.
public enum PrivateWeb {
    /// Set the timeouts on it, then make the session. It does not wait for a connection: with none, a request fails at once.
    public static func configuration() -> URLSessionConfiguration {
        let c = URLSessionConfiguration.ephemeral
        c.urlCache = nil
        c.requestCachePolicy = .reloadIgnoringLocalAndRemoteCacheData
        c.httpCookieStorage = nil
        c.httpShouldSetCookies = false
        c.urlCredentialStorage = nil
        c.waitsForConnectivity = false
        return c
    }

    /// In place of `URLSession.shared`, with its time limits.
    public static var session: URLSession {
        lock.lock(); defer { lock.unlock() }
        if let s = made { return s }
        let s = URLSession(configuration: configuration())
        made = s
        return s
    }
    nonisolated(unsafe) private static var made: URLSession?
    private static let lock = NSLock()

    #if DEBUG
    /// LocalOnlyGuard sees only sessions made after it was turned on: the next `session` is a new one.
    public static func forgetSession() { lock.lock(); made = nil; lock.unlock() }
    #endif

    /// Call first thing at every start, before any request: deletes the web cache files earlier versions left, and keeps the
    /// app's shared web cache in memory only from here on, so a `URLSession.shared` anywhere in the app writes none either.
    /// It touches nothing else: not web views, cookies, settings or the app's own files.
    public static func emptyOldCaches() {
        if let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first { emptyOldCaches(in: caches) }
    }
    static func emptyOldCaches(in caches: URL) {
        URLCache.shared = URLCache(memoryCapacity: 4 << 20, diskCapacity: 0)
        deleteCacheFiles(in: caches.appendingPathComponent(cacheFolder))
    }
    /// The bundle id; a program without one uses its own name.
    static var cacheFolder: String { Bundle.main.bundleIdentifier ?? ProcessInfo.processInfo.processName }

    /// The files a URLCache keeps in its folder, by name.
    static let cacheFiles = ["Cache.db", "Cache.db-wal", "Cache.db-shm", "Cache.db-journal", "fsCachedData"]
    static func deleteCacheFiles(in folder: URL) {
        for f in cacheFiles { try? FileManager.default.removeItem(at: folder.appendingPathComponent(f)) }
    }
}
