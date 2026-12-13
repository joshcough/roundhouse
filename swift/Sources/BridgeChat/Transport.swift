import Foundation

public protocol ChatTransport: Sendable {
    /// Status is read before the body; `lines` is the body split into lines.
    func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>)
}

public struct URLSessionTransport: ChatTransport {
    private let session: URLSession

    public init() {
        let c = URLSessionConfiguration.default
        // Idle gap between bytes: Claude can stay silent well over a minute before its first delta.
        c.timeoutIntervalForRequest = 300
        // The bridge's own turn limit is 20 minutes.
        c.timeoutIntervalForResource = 25 * 60
        c.waitsForConnectivity = false
        session = URLSession(configuration: c)
    }

    public func send(_ req: URLRequest) async throws -> (status: Int, lines: AsyncThrowingStream<String, Error>) {
        let (bytes, resp) = try await session.bytes(for: req)
        guard let http = resp as? HTTPURLResponse else { throw BridgeError.badResponse }
        let lines = AsyncThrowingStream<String, Error> { cont in
            let t = Task {
                do {
                    for try await l in bytes.lines { cont.yield(l) }
                    cont.finish()
                } catch { cont.finish(throwing: error) }
            }
            cont.onTermination = { _ in t.cancel() }
        }
        return (http.statusCode, lines)
    }
}
