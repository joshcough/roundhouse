@testable import Accounts
import Network
import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// To-do #3622: a key, password or token a request carries never reaches a file through the web cache, which keeps the
/// headers of a request next to the answer (Library/Caches/<app>/Cache.db). The keys here are made up, one per run.
final class PrivateWebTests: XCTestCase {
    private let key = "made-up-key-" + UUID().uuidString
    private var server: CacheableServer!

    override func setUpWithError() throws {
        allowOnlyThisMachine()
        server = try CacheableServer()
    }
    override func tearDown() { server.stop() }

    private func request(_ path: String) -> URLRequest {
        var r = URLRequest(url: server.url.appendingPathComponent(path))
        r.setValue(key, forHTTPHeaderField: "x-api-key"); r.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        return r
    }
    /// Where this process's default sessions keep their cache.
    private var ownCaches: [URL] { [FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent(PrivateWeb.cacheFolder)] }
    private func files(_ folder: URL) -> [URL] {
        (FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)?.allObjects as? [URL]) ?? []
    }
    private func filesWithTheKey(_ folders: [URL]) -> [String] {
        folders.flatMap(files).filter { (try? Data(contentsOf: $0))?.range(of: Data(key.utf8)) != nil }.map(\.lastPathComponent)
    }

    /// A session with a disk cache, of its own in `folder`: what the library must not have.
    private func keepingSession(_ folder: URL) -> URLSession {
        let c = URLSessionConfiguration.default
        c.urlCache = URLCache(memoryCapacity: 1 << 20, diskCapacity: 10 << 20, directory: folder)
        return URLSession(configuration: c)
    }
    private func temporaryFolder() throws -> URL {
        let f = FileManager.default.temporaryDirectory.appendingPathComponent("private-web-" + UUID().uuidString)
        try FileManager.default.createDirectory(at: f, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: f) }
        return f
    }
    /// The cache writes its file some seconds after the answer.
    private func waitForTheKey(in folder: URL) async throws {
        for _ in 0..<60 where filesWithTheKey([folder]).isEmpty { try await Task.sleep(nanoseconds: 500_000_000) }
        XCTAssertNotEqual(filesWithTheKey([folder]), [], "a session with a disk cache must leave the key, or this test proves nothing")
    }

    func testNoRequestOfTheLibraryLeavesItsKeyOnDisk() async throws {
        let (status, lines) = try await URLSessionTransport().send(request("transport"))
        for try await _ in lines {}
        XCTAssertEqual(status, 200)
        var c = BridgeConfig(baseURL: server.url, sessionKey: "k"); c.token = key
        _ = try await BridgeClient(config: c).imageData(id: "picture")
        _ = try await PhoneRelayClient(base: server.url.absoluteString).poll(key, since: "0")   // the topic is the secret here
        XCTAssertEqual(server.heard.filter { $0.contains(key) }.count, 3, "each request carried the key")

        // asked last, so once its key is on disk the others' would be too
        let folder = try temporaryFolder()
        _ = try await keepingSession(folder).data(for: request("kept"))
        try await waitForTheKey(in: folder)
        try await Task.sleep(nanoseconds: 1_000_000_000)

        XCTAssertNil(URLCache.shared.cachedResponse(for: request("transport")), "kept in the app's shared cache")
        XCTAssertEqual(filesWithTheKey(ownCaches), [])
    }

    func testTheSharedConfigurationKeepsNothing() {
        let c = PrivateWeb.configuration()
        XCTAssertNil(c.urlCache); XCTAssertNil(c.httpCookieStorage); XCTAssertNil(c.urlCredentialStorage)
        XCTAssertFalse(c.httpShouldSetCookies); XCTAssertFalse(c.waitsForConnectivity)
        XCTAssertTrue(PrivateWeb.session === PrivateWeb.session)
    }

    func testTheGuardCoversTheSharedSessionMadeBeforeIt() async throws {
        LocalOnlyGuard.uninstall()
        PrivateWeb.forgetSession(); _ = PrivateWeb.session
        LocalOnlyGuard.install()
        do { _ = try await PrivateWeb.session.data(from: URL(string: "https://outside.invalid/")!); XCTFail("must fail") } catch {}
        XCTAssertEqual(LocalOnlyGuard.refused, ["outside.invalid"])
        LocalOnlyGuard.reset()   // it was meant
    }

    func testOldCacheFilesGoAndNothingElse() async throws {
        let folder = try temporaryFolder()
        _ = try await keepingSession(folder).data(for: request("kept"))
        try await waitForTheKey(in: folder)
        try FileManager.default.createDirectory(at: folder.appendingPathComponent("WebKit"), withIntermediateDirectories: true)
        for own in ["WebKit/page", "pictures.db"] { try Data("mine".utf8).write(to: folder.appendingPathComponent(own)) }

        for _ in 0..<2 {   // a second start finds nothing to delete
            PrivateWeb.deleteCacheFiles(in: folder)
            XCTAssertEqual(filesWithTheKey([folder]), [])
            XCTAssertEqual(Set(files(folder).map(\.lastPathComponent)), ["WebKit", "page", "pictures.db"])
        }
    }

    func testAfterTheStartEvenTheSystemsSharedSessionWritesNoFile() async throws {
        let was = URLCache.shared
        defer { URLCache.shared = was }
        let caches = try temporaryFolder(), old = caches.appendingPathComponent(PrivateWeb.cacheFolder)   // not this Mac's own
        try FileManager.default.createDirectory(at: old, withIntermediateDirectories: true)
        try Data(key.utf8).write(to: old.appendingPathComponent("Cache.db-wal"))
        PrivateWeb.emptyOldCaches(in: caches)
        XCTAssertEqual(files(old), [])
        XCTAssertEqual(URLCache.shared.diskCapacity, 0)
        XCTAssertTrue(URLSessionConfiguration.default.urlCache === URLCache.shared)
        _ = try await URLSession(configuration: .default).data(for: request("default"))
        let folder = try temporaryFolder()
        _ = try await keepingSession(folder).data(for: request("kept"))
        try await waitForTheKey(in: folder)
        try await Task.sleep(nanoseconds: 1_000_000_000)
        XCTAssertEqual(filesWithTheKey(ownCaches), [])
    }
}

/// A server on this machine whose every answer may be kept for an hour.
private final class CacheableServer: @unchecked Sendable {
    let url: URL
    private let listener: NWListener
    private let lock = NSLock()
    private var heads: [String] = []
    /// The head (first line and headers) of each request.
    var heard: [String] { lock.lock(); defer { lock.unlock() }; return heads }

    init() throws {
        let p = NWParameters.tcp
        p.requiredLocalEndpoint = .hostPort(host: "127.0.0.1", port: .any)
        listener = try NWListener(using: p)
        let ready = DispatchSemaphore(value: 0)
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        let box = Box()
        listener.newConnectionHandler = { c in
            c.start(queue: .global())
            c.receive(minimumIncompleteLength: 1, maximumLength: 1 << 16) { d, _, _, _ in
                box.server?.note(String(decoding: d ?? Data(), as: UTF8.self))
                let head = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nCache-Control: max-age=3600\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}"
                c.send(content: Data(head.utf8), completion: .contentProcessed { _ in c.cancel() })
            }
        }
        listener.start(queue: .global())
        guard ready.wait(timeout: .now() + 5) == .success, let port = listener.port else { throw URLError(.cannotConnectToHost) }
        url = URL(string: "http://127.0.0.1:\(port.rawValue)")!
        box.server = self
    }
    private final class Box: @unchecked Sendable { weak var server: CacheableServer? }
    private func note(_ head: String) { lock.lock(); heads.append(head); lock.unlock() }
    func stop() { listener.cancel() }
}
