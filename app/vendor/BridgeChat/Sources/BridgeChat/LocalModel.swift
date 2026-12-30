import Foundation
#if canImport(FoundationModels)
import FoundationModels
#endif

/// Whether the on-device model can answer now; `unavailable` carries the reason in words for the picker.
public enum LocalAvailability: Sendable, Equatable {
    case available
    case unavailable(String)
}

/// A model that runs on the device itself: no bridge, no network. Read-only (no tools).
/// It emits the same events the bridge stream does: `.delta` (new text only), then `.done`; a failure is `.error(words)`.
public protocol LocalBackend: Sendable {
    var availability: LocalAvailability { get }
    /// Cancelling the consuming task stops generation.
    func reply(system: String, prompt: String) -> AsyncThrowingStream<BridgeEvent, Error>
}

/// One earlier question or answer, as it goes into a local prompt.
public struct LocalTurn: Sendable, Equatable {
    public var isUser: Bool
    public var text: String
    public init(isUser: Bool, text: String) { self.isUser = isUser; self.text = text }
}

/// Builds the system text and the prompt inside the on-device window (4096 tokens, input and answer together).
/// Sizes are in characters, counted at about 3 per token so the window is never exceeded.
public enum LocalPrompt {
    public static let totalChars = 8000
    public static let helpCap = 4500
    static let contextCap = 700
    static let historyCap = 1200
    static let turnCap = 400
    static let questionCap = 600

    public static let dontKnow = "I'm not sure about that one."

    static func instructions(appName: String) -> String {
        "You are a friendly assistant inside the \(appName) app, running on this iPad. "
        + "Chat naturally: greetings, guitar, music theory, technique and practice advice are all fine to answer from what you know. "
        + "For questions about \(appName) itself (its buttons, screens, settings, how a feature works), answer only from the HELP and CURRENT STATE text below. "
        + "If that text does not cover it, say: \(dontKnow) Never invent a button, a screen or a setting. "
        + "You cannot change anything in the app; you only talk and explain. "
        + "Keep answers to 2 to 4 short sentences in plain words."
    }

    /// The characters left for the help excerpt once everything else is placed.
    public static func helpBudget(appName: String, context: String, history: [LocalTurn], question: String) -> Int {
        let fixed = instructions(appName: appName).count + 40
        let used = fixed + min(context.count, contextCap) + historyText(history).count + min(question.count, questionCap)
        return max(0, min(helpCap, totalChars - used))
    }

    public static func build(appName: String, help: String, context: String, history: [LocalTurn],
                             question: String) -> (system: String, prompt: String) {
        var system = instructions(appName: appName)
        let h = clip(help, helpBudget(appName: appName, context: context, history: history, question: question))
        if !h.isEmpty { system += "\n\nHELP:\n" + h }
        let c = clip(context, contextCap)
        if !c.isEmpty { system += "\n\nCURRENT STATE:\n" + c }
        var prompt = ""
        let past = historyText(history)
        if !past.isEmpty { prompt += "Earlier in this chat:\n" + past + "\n\n" }
        prompt += "Question: " + clip(question, questionCap)
        return (system, prompt)
    }

    /// The newest turns that fit `historyCap`, each cut to `turnCap`, oldest first.
    static func historyText(_ turns: [LocalTurn]) -> String {
        var lines: [String] = []
        var size = 0
        for t in turns.reversed() {
            let l = (t.isUser ? "User: " : "Assistant: ") + clip(t.text.replacingOccurrences(of: "\n", with: " "), turnCap)
            if size + l.count > historyCap { break }
            lines.insert(l, at: 0); size += l.count + 1
        }
        return lines.joined(separator: "\n")
    }

    /// Cut at a line break when one is near the limit, else at the limit.
    static func clip(_ s: String, _ n: Int) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count > n else { return t }
        let cut = String(t.prefix(n))
        if let nl = cut.lastIndex(of: "\n"), cut.distance(from: cut.startIndex, to: nl) > n / 2 { return String(cut[..<nl]) }
        return cut
    }
}

/// Picks the part of a markdown help page that answers a question: sections (`## `) ranked by keyword hits.
public enum HelpExcerpt {
    static let stop: Set<String> = ["the", "and", "what", "does", "how", "can", "you", "for", "with", "this", "that", "are", "was", "why",
                                    "when", "where", "which", "who", "has", "have", "not", "but", "its", "into", "from", "your", "his",
                                    "her", "use", "used", "using", "app", "mean", "means", "tell", "about", "please", "doing", "work", "works"]

    public static func keywords(_ question: String) -> [String] {
        var seen = Set<String>(), out: [String] = []
        let words = question.lowercased().split(whereSeparator: { !$0.isLetter && !$0.isNumber }).map(String.init)
        for var w in words where w.count >= 3 && !stop.contains(w) {
            if w.count > 4, w.hasSuffix("s") { w.removeLast() }
            if seen.insert(w).inserted { out.append(w) }
        }
        return out
    }

    static func sections(_ text: String) -> [(title: String, body: String)] {
        var out: [(String, String)] = []
        var title: String?, lines: [String] = []
        func flush() { if let t = title { out.append((t, lines.joined(separator: "\n"))) } }
        for l in text.components(separatedBy: "\n") {
            if l.hasPrefix("## ") { flush(); title = String(l.dropFirst(3)); lines = [l] }
            else if title != nil { lines.append(l) }
        }
        flush()
        return out
    }

    /// Best-matching sections in page order, at most `maxChars`. No keyword hits: the page's opening sections.
    public static func pick(from text: String, question: String, maxChars: Int) -> String {
        guard maxChars > 0 else { return "" }
        let secs = sections(text)
        guard !secs.isEmpty else { return LocalPrompt.clip(text, maxChars) }
        let keys = keywords(question)
        let scored: [(Int, Int)] = secs.enumerated().map { i, s in
            let title = s.title.lowercased(), body = s.body.lowercased()
            var score = 0
            for k in keys {
                if title.contains(k) { score += 5 }
                score += min(body.components(separatedBy: k).count - 1, 4)
            }
            return (i, score)
        }
        var ranked = scored.filter { $0.1 > 0 }.sorted { $0.1 != $1.1 ? $0.1 > $1.1 : $0.0 < $1.0 }
        if ranked.isEmpty { ranked = scored }
        var chosen: [Int] = [], left = maxChars
        for (i, _) in ranked {
            let len = secs[i].body.count + 2
            if len <= left { chosen.append(i); left -= len }
            else if chosen.isEmpty { chosen.append(i); left = 0 }
        }
        let joined = chosen.sorted().map { secs[$0].body }.joined(separator: "\n\n")
        return LocalPrompt.clip(joined, maxChars)
    }
}

/// Foundation Models streams the whole reply so far each time; the chat wants only the new text.
enum LocalStream {
    /// The text to add for a new snapshot. If the model rewrote text already sent, only what follows the common prefix is added.
    static func delta(previous: String, snapshot: String) -> String? {
        if snapshot.hasPrefix(previous) {
            return snapshot.count > previous.count ? String(snapshot.dropFirst(previous.count)) : nil
        }
        var n = 0
        for (a, b) in zip(previous, snapshot) { if a != b { break }; n += 1 }
        let rest = String(snapshot.dropFirst(n))
        return rest.isEmpty ? nil : rest
    }

    static let loopNotice = "\n\n(Stopped: the answer started repeating.)"

    private static func words(_ line: String) -> [String] {
        line.lowercased().split { !($0.isLetter || $0.isNumber) }.map(String.init)
    }

    /// Two lines repeat each other when they share at least 5 leading words covering 70% of the shorter one.
    private static func nearDuplicate(_ a: [String], _ b: [String]) -> Bool {
        let shorter = min(a.count, b.count)
        guard shorter >= 6 else { return false }
        var n = 0
        for (x, y) in zip(a, b) { if x != y { break }; n += 1 }
        return n >= 5 && Double(n) >= 0.7 * Double(shorter)
    }

    /// Where the first line of a repeated run ends (4 or more near-identical lines), or nil when nothing repeats.
    static func loopCutoff(_ text: String) -> String.Index? {
        var lines: [(end: String.Index, words: [String])] = []
        var start = text.startIndex
        while start < text.endIndex {
            let end = text[start...].firstIndex(of: "\n") ?? text.endIndex
            let w = words(String(text[start..<end]))
            if !w.isEmpty { lines.append((end, w)) }
            start = end < text.endIndex ? text.index(after: end) : end
        }
        for i in lines.indices {
            let dups = lines[i...].filter { nearDuplicate(lines[i].words, $0.words) }.count
            if dups >= 4 { return lines[i].end }
        }
        return nil
    }

    /// True when the reply so far is the same sentence over and over (the on-device model's failure mode).
    static func isLooping(_ text: String) -> Bool { loopCutoff(text) != nil }
}

/// Apple's on-device model (Foundation Models, iPadOS 26). On an OS or SDK without it: unavailable, with the reason.
public enum SystemLocalModel {
    public static func backend() -> LocalBackend {
        #if DEBUG
        if ProcessInfo.processInfo.environment["NR_DEMO_DEVICE_AI"] == "no" { return UnavailableBackend(reason: DeviceAIWords.cannot()) }
        #endif
        #if canImport(FoundationModels)
        if #available(iOS 26.0, macOS 26.0, *) { return FoundationModelsBackend() }
        #endif
        return UnavailableBackend(reason: DeviceAIWords.tooOld())
    }
}

/// Why the AI built into this device does not answer, and what to do: the device by its own name.
enum DeviceAIWords {
    static func cannot(_ device: String = AccountsModel.device) -> String { "This \(device) can't run Apple Intelligence. Choose another AI in Settings." }
    static func off(_ device: String = AccountsModel.device) -> String { "Turn on Apple Intelligence in \(device == "Mac" ? "System Settings" : "the \(device)'s Settings") to ask questions here." }
    static func notReady(_ device: String = AccountsModel.device) -> String { "The AI built into this \(device) is still getting ready. Try again later." }
    static func other(_ device: String = AccountsModel.device) -> String { "The AI built into this \(device) does not answer right now. Try again later, or choose another AI in Settings." }
    static func tooOld(_ device: String = AccountsModel.device) -> String { "The AI built into this \(device) needs \(["Mac": "macOS", "iPhone": "iOS"][device] ?? "iPadOS") 26 or later. Update the \(device), or choose another AI in Settings." }
}

struct UnavailableBackend: LocalBackend {
    let reason: String
    var availability: LocalAvailability { .unavailable(reason) }
    func reply(system: String, prompt: String) -> AsyncThrowingStream<BridgeEvent, Error> {
        AsyncThrowingStream { c in c.yield(.error(reason)); c.finish() }
    }
}

#if canImport(FoundationModels)
@available(iOS 26.0, macOS 26.0, *)
struct FoundationModelsBackend: LocalBackend {
    var availability: LocalAvailability {
        switch SystemLanguageModel.default.availability {
        case .available: return .available
        case .unavailable(let why):
            switch why {
            case .deviceNotEligible: return .unavailable(DeviceAIWords.cannot())
            case .appleIntelligenceNotEnabled: return .unavailable(DeviceAIWords.off())
            case .modelNotReady: return .unavailable(DeviceAIWords.notReady())
            @unknown default: return .unavailable(DeviceAIWords.other())
            }
        }
    }

    func reply(system: String, prompt: String) -> AsyncThrowingStream<BridgeEvent, Error> {
        AsyncThrowingStream { cont in
            let t = Task {
                do {
                    let session = LanguageModelSession(instructions: system)
                    var sent = ""
                    let options = GenerationOptions(temperature: 0.5, maximumResponseTokens: 500)
                    for try await snap in session.streamResponse(to: prompt, options: options) {
                        let now = snap.content
                        if LocalStream.isLooping(now) {
                            // Deltas already sent cannot be taken back; stop here and say so.
                            cont.yield(.delta(LocalStream.loopNotice))
                            break
                        }
                        if let d = LocalStream.delta(previous: sent, snapshot: now) { cont.yield(.delta(d)) }
                        sent = now
                    }
                    cont.yield(.done)
                    cont.finish()
                } catch is CancellationError {
                    cont.finish(throwing: CancellationError())
                } catch let e as LanguageModelSession.GenerationError {
                    switch e {
                    case .exceededContextWindowSize: cont.yield(.error("That was too long for the on-device model. Try a shorter question."))
                    case .guardrailViolation, .refusal: cont.yield(.error("The on-device model declined that question."))
                    default: cont.yield(.error("The AI built into this device could not answer. Try again, or choose another one in Settings."))
                    }
                    cont.finish()
                } catch {
                    cont.yield(.error("The AI built into this device could not answer. Try again, or choose another one in Settings."))
                    cont.finish()
                }
            }
            cont.onTermination = { _ in t.cancel() }
        }
    }
}
#endif
