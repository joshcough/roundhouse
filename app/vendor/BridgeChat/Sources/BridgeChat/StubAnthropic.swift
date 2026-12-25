import Foundation

/// A stand-in for Anthropic's API on this machine, so the "Connect your AI" path is tested as the bridge path is: no network, no
/// account, no cost. POST /v1/messages streams the queued `StubReply`s in Anthropic's own format and refuses what the real one
/// would (key, version, required fields, a tool call without its result); GET /v1/models lists one model. It takes only the made-up
/// `key`: a real one typed by mistake is refused.
///
///     let company = StubAnthropic(); try company.start()
///     AIConnect.addressOverride = company.address
///     try AIConnect.save(.anthropic, key: StubAnthropic.key, model: StubAnthropic.model)
///     company.queue(.tool("drafts", args))
public final class StubAnthropic: Sendable {
    public static let key = "sk-test-not-real"
    public static let model = "claude-sonnet-0-0"

    private let server = StubBridge(anthropic: true)
    public init() {}

    public func start() throws { try server.start() }
    public func stop() { server.stop() }
    public func goOffline() { server.goOffline() }
    public func goOnline() throws { try server.goOnline() }
    public var url: String { server.url }
    /// The reply to the next message (default: the words "Stub reply.").
    public func queue(_ reply: StubReply) { server.queueAsk(reply) }
    public var requests: [StubBridge.Recorded] { server.requests }
    public func requests(method: String, pathPrefix: String) -> [StubBridge.Recorded] { server.requests(method: method, pathPrefix: pathPrefix) }

    /// For `AIConnect.addressOverride`: Anthropic is here; the other companies keep their own address.
    public var address: (AIProvider) -> URL? { { [url] p in p.id == AIProvider.anthropic.id ? URL(string: url) : nil } }

    /// Why the real API would refuse this request, as (status, error type, message); nil: it would answer.
    static func refusal(_ r: StubBridge.Recorded) -> (Int, String, String)? {
        guard r.headers["x-api-key"] == key else { return (401, "authentication_error", "invalid x-api-key") }
        func bad(_ m: String) -> (Int, String, String) { (400, "invalid_request_error", m) }
        guard r.headers["anthropic-version"]?.isEmpty == false else { return bad("anthropic-version: header is required") }
        guard r.method == "POST" else { return nil }
        guard let b = JSONValue.parse(r.body) else { return bad("The request body is not valid JSON") }
        guard b["model"]?.string?.isEmpty == false else { return bad("model: Field required") }
        guard let max = b["max_tokens"]?.int, max > 0 else { return bad("max_tokens: Field required") }
        guard let msgs = b["messages"]?.array, let last = msgs.last else { return bad("messages: at least one message is required") }
        guard last["role"]?.string == "user" else { return bad("The conversation must end with a user message.") }
        func ids(_ m: JSONValue?, _ type: String, _ field: String) -> [String] {
            (m?["content"]?.array ?? []).filter { $0["type"]?.string == type }.compactMap { $0[field]?.string }
        }
        for (i, m) in msgs.enumerated() where m["role"]?.string == "assistant" {
            let answered = ids(i + 1 < msgs.count ? msgs[i + 1] : nil, "tool_result", "tool_use_id")
            if let id = ids(m, "tool_use", "id").first(where: { !answered.contains($0) }) {
                return bad("messages.\(i): `tool_use` ids were found without `tool_result` blocks immediately after: \(id)")
            }
        }
        return nil
    }
}
