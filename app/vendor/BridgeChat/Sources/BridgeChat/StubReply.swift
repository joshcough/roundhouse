import Foundation

/// One scripted model reply for the test servers, written once and played in either format: the bridge's chat-completions stream
/// (`StubBridge.queueAsk`) or Anthropic's Messages stream (`StubAnthropic.queue`). Words, one tool call, or both; whole, slow, or
/// ending badly. No AI is involved.
///
///     stub.queueAsk(.tool("drafts", .object(["items": .array([])])))
///     stub.queueAsk(.tool("drafts", args).slow(pieces: 10, pause: 0.2))
///     stub.queueAsk(.tool("drafts", args).slow(pieces: 10, pause: 0.2).inPieces())
///     stub.queueAsk(.tool("drafts", args).ending(.dropped))
///     stub.queueAsk(.tool("drafts", raw: "{\"items\":["))        // a finished call whose JSON is broken
///     stub.queueAsk(.refusal)
public struct StubReply: Sendable {
    public enum Ending: Sendable {
        /// The reply as asked for.
        case whole
        /// The connection closes half way, with no last event.
        case dropped
        /// The model ran out of room half way. Anthropic's stream says so; the bridge drops the call and says it was cut off.
        case tokenLimit
        /// The model stops half way and declines.
        case refused
    }
    struct Call: Sendable { let name: String; let arguments: String }

    var text = ""
    var call: Call?
    var ending = Ending.whole
    var pieces = 2
    var pause: TimeInterval = 0
    var showsCall = false

    public static func text(_ s: String) -> StubReply { StubReply(text: s) }
    /// A call of the app's tool `name`, with some words before it when `saying` is given.
    public static func tool(_ name: String, _ arguments: JSONValue, saying: String = "") -> StubReply {
        tool(name, raw: arguments.text, saying: saying)
    }
    /// The same with the arguments sent letter for letter, valid JSON or not.
    public static func tool(_ name: String, raw: String, saying: String = "") -> StubReply {
        StubReply(text: saying, call: Call(name: name, arguments: raw))
    }
    /// The model declines at once, without a word.
    public static let refusal = StubReply(ending: .refused)

    public func ending(_ e: Ending) -> StubReply { var r = self; r.ending = e; return r }
    /// Sent as about `pieces` pieces with `pause` seconds before each one after the first.
    public func slow(pieces: Int, pause: TimeInterval) -> StubReply { var r = self; r.pieces = max(1, pieces); r.pause = pause; return r }

    /// The bridge's stream passes the call's text on while it is written, as the bridge does (`ChatHost.callGrew`), in `slow`'s
    /// number of pieces, then the whole call as always; a cut-off one stops half way. Without this: a bridge from before that.
    /// Anthropic's stream always comes in pieces.
    public func inPieces() -> StubReply { var r = self; r.showsCall = true; return r }

    // MARK: the two formats

    /// What gets out before the ending: everything, or the first half (of the call when there is one, else of the words).
    private var sentText: String { ending == .whole || call != nil ? text : Self.half(text) }
    private var sentArguments: String { call.map { ending == .whole ? $0.arguments : Self.half($0.arguments) } ?? "" }
    private static func half(_ s: String) -> String { String(s.prefix(s.count / 2)) }

    private static func split(_ s: String, _ n: Int) -> [String] {
        guard !s.isEmpty else { return [] }
        let size = max(1, (s.count + n - 1) / n)
        var out: [String] = [], rest = Substring(s)
        while !rest.isEmpty { out.append(String(rest.prefix(size))); rest = rest.dropFirst(size) }
        return out
    }

    private static func event(_ v: JSONValue, named: Bool = false) -> String {
        (named ? "event: \(v["type"]?.string ?? "")\n" : "") + "data: \(v.text)\n\n"
    }

    /// The bridge's stream (bridge/server.mjs, POST /v1/chat/completions). It holds a tool call back until the run is over, with only
    /// progress notes meanwhile (`inPieces`: with its text as it grows, a preview), and then sends it in one piece. A call that was cut off it does not send at all: the reply ends as
    /// an error with `BridgeEvent.cutOffWords` (tests/fixtures/cut-off-call.json, held to the bridge itself).
    func bridgeEvents(job: String) -> [String] {
        func chunk(_ delta: [String: JSONValue], _ finish: String? = nil) -> String {
            Self.event(.object(["id": .string("chatcmpl-" + job), "object": .string("chat.completion.chunk"), "created": .number(1_790_000_000), "model": .string("stub"),
                                "choices": .array([.object(["index": .number(0), "delta": .object(delta), "finish_reason": finish.map { .string($0) } ?? .null])])]))
        }
        func toolCall(_ c: Call, _ args: String) -> [String: JSONValue] {
            ["tool_calls": .array([.object(["index": .number(0), "id": .string("call_" + job), "type": .string("function"),
                                            "function": .object(["name": .string(c.name), "arguments": .string(args)])])])]
        }
        func failed(_ words: String) -> String { Self.event(.object(["error": .object(["message": .string(words)])])) }
        let done = "data: [DONE]\n\n"
        var out = Self.split(sentText, pieces).map { chunk(["content": .string($0)]) }
        if let call {
            if showsCall {
                out += Self.split(sentArguments, pieces).map { chunk(["tool_call_piece": .object([
                    "index": .number(0), "id": .string("call_" + job), "name": .string(call.name), "arguments": .string($0)])]) }
            } else if pause > 0 { out += (1..<max(2, pieces)).map { _ in chunk(["reasoning_content": .string("working\u{2026} ")]) } }
            if ending == .whole { out.append(chunk(toolCall(call, call.arguments), "tool_calls")) }
        }
        switch ending {
        case .whole: out += call == nil ? [chunk([:], "stop"), done] : [done]
        case .dropped: break
        case .tokenLimit: out += [call == nil ? chunk([:], "length") : failed(BridgeEvent.cutOffWords), done]
        case .refused: out += [failed(BridgeEvent.declinedWords), done]
        }
        return out
    }

    /// Anthropic's stream, from the public documentation (platform.claude.com: "Streaming messages", "Stop reasons and fallback").
    func anthropicEvents(model: String, n: Int) -> [String] {
        func ev(_ type: String, _ o: [String: JSONValue]) -> String { Self.event(.object(o.merging(["type": .string(type)]) { a, _ in a }), named: true) }
        func usage(_ o: [String: Double]) -> JSONValue { .object(o.mapValues { .number($0) }) }
        var out = [ev("message_start", ["message": .object([
            "id": .string("msg_stub\(n)"), "type": .string("message"), "role": .string("assistant"), "model": .string(model), "content": .array([]),
            "stop_reason": .null, "stop_sequence": .null, "usage": usage(["input_tokens": 25, "output_tokens": 1])])])]
        var index = 0.0
        func block(_ start: [String: JSONValue], _ deltas: [[String: JSONValue]], open: Bool) {
            out.append(ev("content_block_start", ["index": .number(index), "content_block": .object(start)]))
            if index == 0 { out.append(ev("ping", [:])) }
            out += deltas.map { ev("content_block_delta", ["index": .number(index), "delta": .object($0)]) }
            if !open { out.append(ev("content_block_stop", ["index": .number(index)])) }
            index += 1
        }
        if !sentText.isEmpty {
            block(["type": .string("text"), "text": .string("")],
                  Self.split(sentText, pieces).map { ["type": .string("text_delta"), "text": .string($0)] }, open: ending == .dropped && call == nil)
        }
        if let call {
            block(["type": .string("tool_use"), "id": .string("toolu_stub\(n)"), "name": .string(call.name), "input": .object([:])],
                  ([""] + Self.split(sentArguments, pieces)).map { ["type": .string("input_json_delta"), "partial_json": .string($0)] }, open: ending == .dropped)
        }
        if ending == .dropped { return out }
        let reason = switch ending { case .tokenLimit: "max_tokens"; case .refused: "refusal"; default: call == nil ? "end_turn" : "tool_use" }
        out.append(ev("message_delta", ["delta": .object([
            "stop_reason": .string(reason), "stop_sequence": .null,
            "stop_details": ending == .refused ? .object(["type": .string("refusal"), "category": .null, "explanation": .null]) : .null]),
            "usage": usage(["output_tokens": 15])]))
        return out + [ev("message_stop", [:])]
    }
}
