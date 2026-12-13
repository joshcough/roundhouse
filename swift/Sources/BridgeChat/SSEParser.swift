import Foundation

/// Line-based parser for the bridge's chat-completion stream. Feed it lines as
/// `URLSession.bytes(for:).lines` yields them (`data: ...` or blank).
public struct SSEParser: Sendable {
    private struct Partial { var id = ""; var name = ""; var arguments = "" }
    private var partials: [Int: Partial] = [:]
    public private(set) var finished = false

    public init() {}

    public mutating func feed(_ line: String) -> [BridgeEvent] {
        guard line.hasPrefix("data:") else { return [] }
        var payload = String(line.dropFirst(5))
        if payload.hasPrefix(" ") { payload.removeFirst() }
        if payload == "[DONE]" {
            finished = true
            return flushCalls() + [.done]
        }
        guard let json = JSONValue.parse(payload) else { return [] }
        var out: [BridgeEvent] = []
        if let err = json["error"], json["choices"] == nil {
            out.append(.error(err["message"]?.string ?? err.string ?? "error"))
            return out
        }
        guard let choice = json["choices"]?[0] else { return out }
        if let delta = choice["delta"] {
            if let c = delta["content"]?.string, !c.isEmpty { out.append(.delta(c)) }
            if let r = delta["reasoning_content"]?.string, !r.isEmpty { out.append(.note(r)) }
            for tc in delta["tool_calls"]?.array ?? [] {
                let i = tc["index"]?.int ?? 0
                var p = partials[i] ?? Partial()
                if let id = tc["id"]?.string, !id.isEmpty { p.id = id }
                if let n = tc["function"]?["name"]?.string, !n.isEmpty { p.name = n }
                if let a = tc["function"]?["arguments"]?.string { p.arguments += a }
                partials[i] = p
            }
        }
        if let f = choice["finish_reason"]?.string, !f.isEmpty { out += flushCalls() }
        return out
    }

    private mutating func flushCalls() -> [BridgeEvent] {
        guard !partials.isEmpty else { return [] }
        let calls = partials.keys.sorted().map { i -> ToolCall in
            let p = partials[i]!
            return ToolCall(id: p.id.isEmpty ? "call_\(i)" : p.id, name: p.name,
                            arguments: p.arguments.isEmpty ? "{}" : p.arguments)
        }
        partials = [:]
        return [.toolCalls(calls)]
    }
}
