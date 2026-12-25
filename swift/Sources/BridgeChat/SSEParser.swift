import Foundation

/// Line-based parser for the bridge's chat-completion stream. Feed it lines as
/// `URLSession.bytes(for:).lines` yields them (`data: ...` or blank).
public struct SSEParser: Sendable {
    private struct Partial { var id = ""; var name = ""; var arguments = "" }
    private var partials: [Int: Partial] = [:]
    /// The calls the bridge sends in pieces: their closing `tool_calls` is the whole once more, not a piece.
    private var inPieces: Set<Int> = []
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
            if let p = delta["tool_call_piece"], let a = p["arguments"]?.string, !a.isEmpty {
                let i = p["index"]?.int ?? 0
                inPieces.insert(i)
                out.append(.toolCallPiece(ToolCallPiece(index: i, id: Self.id(p["id"]?.string, i), name: p["name"]?.string ?? "", arguments: a)))
            }
            for tc in delta["tool_calls"]?.array ?? [] {
                // No index (Google's OpenAI-shaped stream sends each call whole, unnumbered): a new id is a new call, else the last one continues.
                var i = tc["index"]?.int ?? -1
                if i < 0 {
                    let last = partials.keys.max()
                    if let last, let id = tc["id"]?.string, !id.isEmpty, let lp = partials[last], !lp.id.isEmpty, lp.id != id { i = last + 1 }
                    else { i = last ?? 0 }
                }
                var p = partials[i] ?? Partial()
                if let id = tc["id"]?.string, !id.isEmpty { p.id = id }
                if let n = tc["function"]?["name"]?.string, !n.isEmpty { p.name = n }
                if let a = tc["function"]?["arguments"]?.string {
                    p.arguments += a
                    if !a.isEmpty, !inPieces.contains(i) { out.append(.toolCallPiece(ToolCallPiece(index: i, id: Self.id(p.id, i), name: p.name, arguments: a))) }
                }
                partials[i] = p
            }
        }
        if let f = choice["finish_reason"]?.string, !f.isEmpty {
            if !partials.isEmpty, f == "length" || f == "content_filter" {   // the model stopped inside a call: never run half of one
                partials = [:]
                out.append(.error(f == "length" ? BridgeEvent.cutOffWords : BridgeEvent.declinedWords))
            }
            out += flushCalls()
        }
        return out
    }

    private static func id(_ s: String?, _ i: Int) -> String { s.flatMap { $0.isEmpty ? nil : $0 } ?? "call_\(i)" }

    private mutating func flushCalls() -> [BridgeEvent] {
        guard !partials.isEmpty else { return [] }
        let calls = partials.keys.sorted().map { i -> ToolCall in
            let p = partials[i]!
            return ToolCall(id: Self.id(p.id, i), name: p.name,
                            arguments: p.arguments.isEmpty ? "{}" : p.arguments)
        }
        partials = [:]
        return [.toolCalls(calls)]
    }
}
