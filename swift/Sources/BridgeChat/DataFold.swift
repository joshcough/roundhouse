import Foundation
import SwiftUI

/// A JSON object or array inside a message (a peer's raw reply, a status dump) is data, not words: it is drawn folded,
/// labelled "data" with its first keys, and a reply quote never shows it raw. Prose with braces ("use {x}") is left alone.
/// The same rules as the web board's Utils.DataFold.
enum DataFold {
    enum Seg: Equatable {
        case words(String)
        case data(summary: String, pretty: String)
    }

    static let scanMax = 100_000

    static func hasData(_ s: String) -> Bool { segments(s).contains { if case .data = $0 { return true } else { return false } } }

    /// The text cut into words and data, in order. Text with a ``` fence is only folded when the whole body is data.
    static func segments(_ s: String) -> [Seg] {
        let cs = Array(s.unicodeScalars)
        if cs.count > scanMax { return [.words(s)] }
        let trimmed = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if let d = dataOf(trimmed) { return [d] }
        if s.contains("```") { return [.words(s)] }
        var out: [Seg] = []
        var from = 0, i = 0
        func text(_ a: Int, _ b: Int) -> String { String(String.UnicodeScalarView(cs[a..<b])) }
        while i < cs.count {
            if cs[i] == "{" || cs[i] == "[", let j = close(cs, i), let d = dataOf(text(i, j + 1)) {
                let w = text(from, i)
                if !w.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.words(w)) }
                out.append(d)
                from = j + 1; i = j + 1
            } else { i += 1 }
        }
        let w = text(from, cs.count)
        if !w.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { out.append(.words(w)) }
        return out.isEmpty ? [.words(s)] : out
    }

    /// The index of the bracket closing the one at `i0` (strings and escapes respected).
    private static func close(_ cs: [Unicode.Scalar], _ i0: Int) -> Int? {
        var depth = 1, inStr = false, esc = false, i = i0 + 1
        while i < cs.count {
            let c = cs[i]
            if inStr { if esc { esc = false } else if c == "\\" { esc = true } else if c == "\"" { inStr = false } }
            else if c == "\"" { inStr = true }
            else if c == "{" || c == "[" { depth += 1 }
            else if c == "}" || c == "]" { depth -= 1; if depth == 0 { return i } }
            i += 1
        }
        return nil
    }

    /// `t` as data when it parses as a non-empty object, or an array holding an object or at least three items.
    private static func dataOf(_ t: String) -> Seg? {
        guard let f = t.first, f == "{" || f == "[", let raw = t.data(using: .utf8),
              let j = try? JSONSerialization.jsonObject(with: raw) else { return nil }
        if let o = j as? [String: Any], !o.isEmpty {
            return .data(summary: "data: " + keys(of: t), pretty: pretty(t))
        }
        if let a = j as? [Any], a.count >= 3 || a.contains(where: { $0 is [String: Any] }) {
            let first = a.first is [String: Any] ? firstObject(in: t) : nil
            let n = "\(a.count) " + (a.count == 1 ? "item" : "items")
            return .data(summary: "data: " + n + (first.map { ": " + keys(of: $0) } ?? ""), pretty: pretty(t))
        }
        return nil
    }

    /// The text of the first `{...}` in an array's text.
    private static func firstObject(in t: String) -> String? {
        let cs = Array(t.unicodeScalars)
        guard let i = cs.firstIndex(of: "{"), let j = close(cs, i) else { return nil }
        return String(String.UnicodeScalarView(cs[i...j]))
    }

    /// The first three top-level keys of an object's text, in the order written, with … when there are more.
    static func keys(of t: String) -> String {
        var out: [String] = []
        var depth = 0, inStr = false, esc = false, cur = "", more = false
        var lastStr: String?
        for c in t.unicodeScalars {
            if inStr {
                if esc { esc = false; cur.unicodeScalars.append(c) }
                else if c == "\\" { esc = true }
                else if c == "\"" { inStr = false; lastStr = cur }
                else { cur.unicodeScalars.append(c) }
                continue
            }
            switch c {
            case "\"": inStr = true; cur = ""
            case "{", "[": depth += 1
            case "}", "]": depth -= 1
            case ":": if depth == 1, let k = lastStr { if out.count < 3 { out.append(k) } else { more = true }; lastStr = nil }
            default: break
            }
        }
        return out.joined(separator: ", ") + (more ? "\u{2026}" : "")
    }

    /// The same JSON, two-space indented, in the order written.
    static func pretty(_ t: String) -> String {
        var out = "", depth = 0, inStr = false, esc = false
        func nl() { out += "\n" + String(repeating: "  ", count: depth) }
        let cs = Array(t.unicodeScalars)
        var i = 0
        while i < cs.count {
            let c = cs[i]
            if inStr {
                out.unicodeScalars.append(c)
                if esc { esc = false } else if c == "\\" { esc = true } else if c == "\"" { inStr = false }
            } else {
                switch c {
                case "\"": inStr = true; out.unicodeScalars.append(c)
                case "{", "[":
                    let closer: Unicode.Scalar = c == "{" ? "}" : "]"
                    var k = i + 1
                    while k < cs.count, cs[k] == " " || cs[k] == "\n" || cs[k] == "\t" || cs[k] == "\r" { k += 1 }
                    out.unicodeScalars.append(c)
                    if k < cs.count, cs[k] == closer { out.unicodeScalars.append(closer); i = k } else { depth += 1; nl() }
                case "}", "]": depth -= 1; nl(); out.unicodeScalars.append(c)
                case ",": out += ","; nl()
                case ":": out += ": "
                case " ", "\n", "\t", "\r": break
                default: out.unicodeScalars.append(c)
                }
            }
            i += 1
        }
        return out
    }

    /// What a reply quote shows for a source that starts with { or [: "(data)" for the data and the plain words around it,
    /// never the raw JSON (a quote cut short mid-JSON too). Any other source is as it was.
    static func quoteText(_ s: String) -> String {
        let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let f = t.first, f == "{" || f == "[" else { return s }
        if hasData(s) {
            return segments(s).map { seg -> String in
                switch seg { case .words(let w): return w.trimmingCharacters(in: .whitespacesAndNewlines); case .data: return "(data)" }
            }.joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let inner = t.dropFirst().trimmingCharacters(in: .whitespacesAndNewlines).first
        guard let c = inner, c == "\"" || c == "{" || c == "[" else { return s }
        if let r = t.lastIndex(where: { $0 == "}" || $0 == "]" }) {
            return ("(data) " + t[t.index(after: r)...]).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return "(data)"
    }
}

/// A bubble's words with any data folded: plain stretches as `Text` (links and QUESTION: lines as before), each JSON run a
/// disclosure labelled "data: id, state, ended…" that opens to the pretty-printed JSON.
struct DataFoldedText: View {
    let prefix: String
    let text: String
    let questions: Bool

    var body: some View {
        let segs = DataFold.segments(text)
        VStack(alignment: .leading, spacing: 6) {
            if case .data = segs.first, !prefix.isEmpty { Text(prefix).scaledFont(size: 17) }
            ForEach(Array(segs.enumerated()), id: \.offset) { idx, seg in
                switch seg {
                case .words(let w):
                    Text(BubbleText.attributed(prefix: idx == 0 ? prefix : "", body: w, questions: questions)).scaledFont(size: 17)
                        .fixedSize(horizontal: false, vertical: true)
                case .data(let summary, let pretty):
                    DisclosureGroup {
                        Text(pretty).font(.system(size: 12, design: .monospaced)).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    } label: {
                        Text(summary).font(.system(size: 12, design: .monospaced)).foregroundStyle(.secondary).lineLimit(2)
                    }
                    .accessibilityIdentifier("data-fold")
                }
            }
        }
    }
}
