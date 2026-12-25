import Foundation

/// Anthropic's Messages wire, for a pasted Anthropic key. The chat loop keeps an OpenAI-shaped body (system first, assistant rows
/// with tool_calls, tool rows); `body` turns it into a Messages request and `AnthropicSSEParser` turns the stream back into the
/// same `BridgeEvent`s, plus `.assistantBlocks` (the model's own content blocks, thinking included) that the next tool round must
/// send back unchanged. The same conversion as the web apps' own. Never the browser-only access header: this is not a browser.
public enum AnthropicWire {
    public static let version = "2023-06-01"
    public static let maxTokens = 8192
    /// The key under which an assistant row carries the model's own blocks (never sent to an OpenAI-shaped server: `strip`).
    public static let blocksKey = "_blocks"

    public static func body(fromOpenAI b: JSONValue) -> JSONValue {
        let msgs = b["messages"]?.array ?? []
        var system = ""
        for m in msgs where m["role"]?.string == "system" { system += (system.isEmpty ? "" : "\n\n") + (m["content"]?.string ?? "") }
        var o: [String: JSONValue] = ["model": b["model"] ?? .string(""), "max_tokens": .number(Double(maxTokens)), "stream": .bool(true),
                                      "messages": .array(messages(msgs))]
        if !system.isEmpty { o["system"] = .string(system) }
        let tools = (b["tools"]?.array ?? []).map { t -> JSONValue in
            let f = t["function"] ?? t
            return .object(["name": f["name"] ?? .string(""), "description": f["description"] ?? .string(""),
                            "input_schema": f["parameters"] ?? .object(["type": .string("object")])])
        }
        if !tools.isEmpty { o["tools"] = .array(tools) }
        return .object(o)
    }

    static func messages(_ msgs: [JSONValue]) -> [JSONValue] {
        var out: [(role: String, blocks: [JSONValue])] = []
        func push(_ role: String, _ blocks: [JSONValue]) {
            guard !blocks.isEmpty else { return }
            if let last = out.last, last.role == role { out[out.count - 1].blocks += blocks } else { out.append((role, blocks)) }
        }
        for m in msgs {
            switch m["role"]?.string {
            case "system": continue
            case "tool":
                push("user", [.object(["type": .string("tool_result"), "tool_use_id": m["tool_call_id"] ?? .string(""),
                                       "content": .string(m["content"]?.string ?? m["content"]?.text ?? "")])])
            case "assistant":
                if let raw = m[blocksKey]?.array, !raw.isEmpty { push("assistant", raw); continue }
                var blocks: [JSONValue] = []
                if let t = m["content"]?.string, !t.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { blocks.append(.object(["type": .string("text"), "text": .string(t)])) }
                for c in m["tool_calls"]?.array ?? [] {
                    let f = c["function"] ?? c
                    let input = JSONValue.parse(f["arguments"]?.string ?? "{}") ?? .object([:])
                    blocks.append(.object(["type": .string("tool_use"), "id": c["id"] ?? .string(""), "name": f["name"] ?? .string(""), "input": input]))
                }
                push("assistant", blocks)
            default:
                if let t = m["content"]?.string { if !t.isEmpty { push("user", [.object(["type": .string("text"), "text": .string(t)])]) } }
                else {
                    var blocks: [JSONValue] = []
                    for c in m["content"]?.array ?? [] {
                        if c["type"]?.string == "text", let t = c["text"]?.string, !t.isEmpty { blocks.append(.object(["type": .string("text"), "text": .string(t)])) }
                        if c["type"]?.string == "image_url", let u = c["image_url"]?["url"]?.string {
                            if u.hasPrefix("data:"), let comma = u.firstIndex(of: ","), let semi = u.firstIndex(of: ";") {
                                let mime = String(u[u.index(u.startIndex, offsetBy: 5)..<semi])
                                blocks.append(.object(["type": .string("image"), "source": .object(["type": .string("base64"), "media_type": .string(mime), "data": .string(String(u[u.index(after: comma)...]))])]))
                            } else {
                                blocks.append(.object(["type": .string("image"), "source": .object(["type": .string("url"), "url": .string(u)])]))
                            }
                        }
                    }
                    push("user", blocks)
                }
            }
        }
        return out.map { .object(["role": .string($0.role), "content": .array($0.blocks)]) }
    }

    /// An OpenAI-shaped body without the Anthropic-only field, for a server that is not Anthropic.
    public static func strip(_ b: JSONValue) -> JSONValue {
        guard var o = b.object, let msgs = o["messages"]?.array else { return b }
        o["messages"] = .array(msgs.map { m in
            guard var mo = m.object, mo[blocksKey] != nil else { return m }
            mo[blocksKey] = nil
            return .object(mo)
        })
        return .object(o)
    }
}

/// Line parser for Anthropic's Messages stream (`event:` / `data:` lines; every data payload carries its own `type`).
public struct AnthropicSSEParser: Sendable {
    private var blocks: [Int: [String: JSONValue]] = [:]
    private var json: [Int: String] = [:]
    public private(set) var finished = false
    public private(set) var stopReason: String?
    private var sawText = false

    public init() {}

    public mutating func feed(_ line: String) -> [BridgeEvent] {
        guard line.hasPrefix("data:") else { return [] }
        var payload = String(line.dropFirst(5))
        if payload.hasPrefix(" ") { payload.removeFirst() }
        guard let j = JSONValue.parse(payload) else { return [] }
        let i = j["index"]?.int ?? 0
        switch j["type"]?.string {
        case "content_block_start":
            guard let b = j["content_block"]?.object else { return [] }
            blocks[i] = b
            if b["type"]?.string == "tool_use" { json[i] = "" }
            if b["type"]?.string == "text", let t = b["text"]?.string, !t.isEmpty { sawText = true; return [.delta(t)] }
        case "content_block_delta":
            guard var b = blocks[i], let d = j["delta"] else { return [] }
            var out: [BridgeEvent] = []
            switch d["type"]?.string {
            case "text_delta":
                let t = d["text"]?.string ?? ""
                b["text"] = .string((b["text"]?.string ?? "") + t)
                if !t.isEmpty { sawText = true; out.append(.delta(t)) }
            case "input_json_delta":
                let t = d["partial_json"]?.string ?? ""
                json[i, default: ""] += t
                if !t.isEmpty { out.append(.toolCallPiece(ToolCallPiece(index: i, id: b["id"]?.string ?? "", name: b["name"]?.string ?? "", arguments: t))) }
            case "thinking_delta": b["thinking"] = .string((b["thinking"]?.string ?? "") + (d["thinking"]?.string ?? ""))
            case "signature_delta": b["signature"] = .string((b["signature"]?.string ?? "") + (d["signature"]?.string ?? ""))
            default: break
            }
            blocks[i] = b
            return out
        case "message_delta":
            if let s = j["delta"]?["stop_reason"]?.string { stopReason = s }
        case "message_stop":
            finished = true
            var out: [BridgeEvent] = []
            var calls: [ToolCall] = []
            for (i, b) in blocks.sorted(by: { $0.key < $1.key }) where b["type"]?.string == "tool_use" {
                let raw = json[i] ?? ""
                let input = raw.isEmpty ? (b["input"] ?? .object([:])) : JSONValue.parse(raw)
                blocks[i]?["input"] = input ?? .object([:])   // sent back with the result, and there it must be an object
                calls.append(ToolCall(id: b["id"]?.string ?? "", name: b["name"]?.string ?? "", arguments: input?.text ?? raw))   // broken JSON: as written
            }
            // Anthropic's rule: a call is complete, and may run, only when the reply stopped for it. Any other reason
            // (max_tokens, refusal, ...) can leave half a call, even one whose text parses.
            if !calls.isEmpty && stopReason == "tool_use" {
                out.append(.assistantBlocks(.array(blocks.keys.sorted().compactMap { blocks[$0].map { JSONValue.object($0) } })))
                out.append(.toolCalls(calls))
            }
            if stopReason == "refusal" { if !sawText || !calls.isEmpty { out.append(.error(BridgeEvent.declinedWords)) } }
            else if !calls.isEmpty && stopReason != "tool_use" { out.append(.error(BridgeEvent.cutOffWords)) }
            out.append(.done)
            return out
        case "error":
            finished = true
            return [.error(j["error"]?["message"]?.string ?? "The AI company reported an error."), .done]
        default: break
        }
        return []
    }
}
