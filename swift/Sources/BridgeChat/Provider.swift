import Foundation

/// The AI companies a person can paste their own key for ("Connect your AI"). The same four, in the same order, with the same
/// addresses as the web apps' own table. Every one is reached straight from the device with the person's own key: nothing
/// goes through a server of ours (no bridge, no relay). Anthropic is spoken in its own Messages wire (`AnthropicWire`); the others speak the
/// OpenAI chat-completions wire the bridge speaks. Nothing per company beyond the address, the auth, the key and price pages and
/// a preferred-model pattern: the model list is the company's own, read at Test time.
public struct AIProvider: Sendable, Equatable, Identifiable {
    public enum Wire: String, Sendable { case openai, anthropic }
    public let id: String
    public let name: String
    public let url: String
    public let hosts: [String]
    public let wire: Wire
    public let keyPage: URL
    public let pricePage: URL
    public let keyHint: String
    let prefer: [String]
    let avoid: String

    /// The name people know it by, with the company's own: "ChatGPT (OpenAI)".
    public var knownAs: String {
        switch id {
        case "anthropic": return "Claude (\(name))"
        case "openai": return "ChatGPT (\(name))"
        case "google": return "Gemini (\(name))"
        default: return name
        }
    }

    static let ownServerId = "own-server"
    /// The person's own AI server (LM Studio, Ollama), spoken to like a company: straight from the device, in the OpenAI wire,
    /// with none of the bridge's headers. It is in no list of companies.
    public static func ownServer(name: String, address: URL) -> AIProvider {
        AIProvider(id: ownServerId, name: name, url: address.absoluteString, hosts: [], wire: .openai, keyPage: address, pricePage: address, keyHint: "", prefer: [], avoid: "")
    }
    public var isOwnServer: Bool { id == Self.ownServerId }

    public static let anthropic = AIProvider(id: "anthropic", name: "Anthropic", url: "https://api.anthropic.com", hosts: ["api.anthropic.com"], wire: .anthropic,
        keyPage: URL(string: "https://console.anthropic.com/settings/keys")!, pricePage: URL(string: "https://www.anthropic.com/pricing#api")!, keyHint: "sk-ant-\u{2026}",
        prefer: ["^claude-sonnet-", "^claude-opus-", "^claude-haiku-"], avoid: "")
    public static let openai = AIProvider(id: "openai", name: "OpenAI", url: "https://api.openai.com/v1", hosts: ["api.openai.com"], wire: .openai,
        keyPage: URL(string: "https://platform.openai.com/api-keys")!, pricePage: URL(string: "https://openai.com/api/pricing/")!, keyHint: "sk-\u{2026}",
        prefer: ["^gpt-[\\d.]+-mini$", "^gpt-[\\d.]+$", "^gpt-"], avoid: "audio|realtime|transcribe|tts|image|search|codex|instruct|embed|moderation|nano|chat-latest|\\d{4}-\\d\\d-\\d\\d")
    public static let google = AIProvider(id: "google", name: "Google", url: "https://generativelanguage.googleapis.com/v1beta/openai", hosts: ["generativelanguage.googleapis.com"], wire: .openai,
        keyPage: URL(string: "https://aistudio.google.com/apikey")!, pricePage: URL(string: "https://ai.google.dev/gemini-api/docs/pricing")!, keyHint: "AIza\u{2026}",
        prefer: ["^gemini-[\\d.]+-flash$", "^gemini-[\\d.]+-pro$", "^gemini-"], avoid: "lite|image|tts|live|embed|aqa|audio|robotics|computer")
    public static let openrouter = AIProvider(id: "openrouter", name: "OpenRouter", url: "https://openrouter.ai/api/v1", hosts: ["openrouter.ai"], wire: .openai,
        keyPage: URL(string: "https://openrouter.ai/keys")!, pricePage: URL(string: "https://openrouter.ai/models")!, keyHint: "sk-or-\u{2026}",
        prefer: ["^anthropic/claude-sonnet-", "^openai/gpt-[\\d.]+-mini$", "^google/gemini-[\\d.]+-flash$"], avoid: ":free|:beta|:thinking|:extended")

    public static let all: [AIProvider] = [.anthropic, .openai, .google, .openrouter]
    public static func byId(_ id: String?) -> AIProvider? { all.first { $0.id == id } }

    /// base + "/v1/…", unless the base already ends in its version segment (Google's ".../v1beta/openai", a pasted ".../v1").
    public static func apiURL(_ base: URL, _ path: String) -> URL {
        var s = base.absoluteString
        while s.hasSuffix("/") { s.removeLast() }
        let last = URL(string: s)?.path.split(separator: "/").last.map(String.init) ?? ""
        let versioned = last == "openai" || last.range(of: "^v\\d+[a-z0-9]*$", options: [.regularExpression, .caseInsensitive]) != nil
        let p = versioned && path.hasPrefix("/v1/") ? String(path.dropFirst(3)) : path
        return URL(string: s + p) ?? base
    }

    /// Google lists "models/gemini-…"; the chat wants the bare id.
    public func modelId(_ id: String) -> String { self.id == "google" && id.hasPrefix("models/") ? String(id.dropFirst(7)) : id }

    /// The saved model when the company still lists it, else the newest id matching the first preferred pattern, else any chat-looking id.
    public func pick(_ ids: [String], saved: String?) -> String {
        if let saved, ids.contains(saved) { return saved }
        let sorted = ids.sorted { $0.compare($1, options: [.numeric, .caseInsensitive]) == .orderedDescending }
        let ok = sorted.filter { id in
            id.range(of: "embed", options: .caseInsensitive) == nil
                && (avoid.isEmpty || id.range(of: avoid, options: [.regularExpression, .caseInsensitive]) == nil)
        }
        for pat in prefer {
            if let hit = ok.first(where: { $0.range(of: pat, options: [.regularExpression, .caseInsensitive]) != nil }) { return hit }
        }
        return ok.first ?? ids.first ?? ""
    }

    /// One line per failure, the next step in the same line. `status` 0 = no answer at all.
    public func words(status: Int, message: String?) -> String {
        if isOwnServer {
            switch status {
            case 401, 403: return "\(name) wants a password. Set it in Settings, where you chose it."
            case 404: return "\(name) does not have that model now. Pick one it has in Settings, where you chose it."
            default: return "\(name) is there, but it could not answer (\(message ?? "error \(status)")). Try again. If this stays, switch its server off and on."
            }
        }
        switch status {
        case 401, 403: return "\(name) refused that key. Check it was pasted whole, or make a new one."
        case 402: return "\(name) says the account has no credit left. Add some on their site, then tap Test and save again."
        case 429:
            if let m = message, m.range(of: "quota|credit|billing|balance", options: [.regularExpression, .caseInsensitive]) != nil {
                return "\(name) says the account is out of credit. Add some on their site, then tap Test and save again."
            }
            return "\(name) says too many requests right now. Wait a minute and try again."
        case 404: return "\(name) did not find that model. Tap Test and save to pick one it offers."
        case 400: return "\(name) did not accept the question" + (message.map { ": \($0)" } ?? ".") + " Try again. If this stays, pick another company or make a new key."
        case 500...599: return "\(name) is having trouble right now (\(status)). Try again in a minute."
        default: return "\(name) could not answer (\(message ?? "error \(status)")). Try again. If this stays, pick another company."
        }
    }
}
