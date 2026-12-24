import Foundation
import SwiftUI

/// What of a note or a to-do is proof (how the work was checked, commits, paths, which worker said it): drawn folded under
/// a small "Details", closed. The board's views/details.mjs, rule for rule: tests/fixtures/parity/details-fold.json holds
/// both to one set of answers. shown and details together are the whole text.
enum DetailsFold {
    struct Fold: Equatable { var shown: String; var details: String }

    static func note(_ text: String) -> Fold { fold(text, todo: false) }
    static func todo(_ text: String) -> Fold { fold(text, todo: true) }

    private static func rx(_ p: String, _ o: NSRegularExpression.Options = []) -> NSRegularExpression { try! NSRegularExpression(pattern: p, options: o) }
    private static let label = rx(#"(^|\s)(?:[-*•]\s+)?(\(?)(?:\*\*|__)?(Proved by|Not proved|Proof|For you|Left|Not done|Next|Summary)(?:\*\*|__)?:(?:\*\*|__)?\s*"#)
    private static let evidence = rx(#"\b(?:tests?|pass(?:ed|es|ing)?|suite|PRs?|commits?|screenshots?|reviewer|merged|checked|verified|ran|builds?|built|green|logs?|CI)\b|\d+\s*(?:/|of)\s*\d+|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b|(?:^|\s)~?/\S+/"#, .caseInsensitive)
    private static let forReader = rx(#"\b(?:you|your|yours|next|tell me|I will|I'll)\b|\?"#, .caseInsensitive)
    private static let matters = rx(#"\b(?:you|your|yours|iPad|iPhone|phone|device|until|install(?:ed)?|live|released?|deployed|restart(?:ed)?|will not|won't|does not|doesn't|cannot|can't|might|still|only|missing|fail(?:s|ed)?|broken|not (?:done|fixed|finished|working))\b"#, .caseInsensitive)
    private static let bullet = rx(#"^\s*(?:[-*•]|\d+[.)])\s|^\s{2,}\S"#)
    private static let fence = rx("^\\s*```")
    private static let todoLine = rx(#"^\s*(?:[-*•]\s+)?(?:\*\*)?(?:Commits?|Paths?|Files?|Worktree|Branch|Change|Logs?|Sha)(?:\*\*)?:(?:\*\*)?\s*\S"#, .caseInsensitive)
    private static let todoBare = rx(#"^\s*(?:\(from worker .*\)|no draft|~?/[\w.@+-]+(?:/[\w.@+-]*)+|(?=[0-9a-f]*\d)[0-9a-f]{7,40})\s*$"#, .caseInsensitive)
    private static let noDraft = rx(#"^\s*no draft\s*$"#, .caseInsensitive)
    private static let todoNamed = rx(#"^\s*(?:[-*•]\s+)?(?:\*\*)?[A-Z][\w' -]{0,24}:"#)
    private static let data = rx(#"^\s*[\[{]"#)
    private static let sentence = rx(#"[\s\S]*?[.!?]+\)?(?=\s|$)\s*|[\s\S]+$"#)
    private static let tail = rx(#"[*_\s]+$"#)
    private static let bracket = rx(#"\)(?=[.!?]*$)"#)
    private static let stopped = rx(#"[.!?:;,]$"#)

    private static func all(_ s: String) -> NSRange { NSRange(location: 0, length: (s as NSString).length) }
    private static func has(_ r: NSRegularExpression, _ s: String) -> Bool { r.firstMatch(in: s, range: all(s)) != nil }
    private static func drop(_ r: NSRegularExpression, _ s: String) -> String { r.stringByReplacingMatches(in: s, range: all(s), withTemplate: "") }
    private static func trim(_ s: String) -> String { s.trimmingCharacters(in: .whitespacesAndNewlines) }
    private static func trimEnd(_ s: String) -> String { s.replacingOccurrences(of: #"\s+$"#, with: "", options: .regularExpression) }
    private static func words(_ s: String) -> String { trim(drop(tail, s)) }
    private static func sentences(_ s: String) -> [String] {
        sentence.matches(in: s, range: all(s)).map { (s as NSString).substring(with: $0.range) }.filter { !$0.isEmpty }
    }

    private struct Cut { var shown: String; var details: [String] = []; var open = false; var cut = false }

    /// One line's parts: what stays, what folds, and whether its proof goes on in the list under it ("Proved by:" alone).
    private static func cutLine(_ line: String) -> Cut {
        guard let m = label.firstMatch(in: line, range: all(line)) else { return Cut(shown: line) }
        let ns = line as NSString, name = ns.substring(with: m.range(at: 3)), lead = ns.substring(to: m.range.location)
        let rest = ns.substring(from: m.range.location + m.range.length)
        guard ["Proved by", "Proof", "Not proved"].contains(name) else {
            var r = cutLine(rest); r.shown = lead + ns.substring(with: m.range) + r.shown; return r
        }
        let n = label.firstMatch(in: rest, range: all(rest))
        let body = n.map { (rest as NSString).substring(to: $0.range.location) } ?? rest
        let after = n.map { cutLine((rest as NSString).substring(from: $0.range.location).replacingOccurrences(of: #"^\s+"#, with: "", options: .regularExpression)) } ?? Cut(shown: "")
        let ss = sentences(body), first = words(ss.first ?? ""), inBracket = m.range(at: 2).length > 0
        var k = 1
        while k < ss.count, has(evidence, ss[k]), !has(forReader, ss[k]) { k += 1 }
        func close(_ s: String) -> String { inBracket ? drop(bracket, s) : s }
        let shows = name == "Not proved" && has(matters, first)
        let folded = words(ss.prefix(k).dropFirst(shows ? 1 : 0).joined()), open = words(body).isEmpty && n == nil
        let said = shows ? "Not checked yet: " + close(first) : ""
        let before = trimEnd(lead), dot = inBracket && !before.isEmpty && !has(stopped, before) ? "." : ""
        let shown = [before + dot, said, words(ss.dropFirst(k).joined()), after.shown].filter { !trim($0).isEmpty }.joined(separator: " ")
        return Cut(shown: shown, details: (folded.isEmpty && !open ? [] : [trim(name + ": " + close(folded))]) + after.details, open: open || after.open, cut: true)
    }

    private static func fold(_ t: String, todo: Bool) -> Fold {
        let whole = Fold(shown: t, details: "")
        if has(data, t) { return whole }
        var shown: [String] = [], details: [String] = []
        var fenced = false, open = false, more = false, cut = false
        for line in t.components(separatedBy: "\n") {
            if has(fence, line) { fenced.toggle(); open = false; more = false; shown.append(line); continue }
            if fenced { shown.append(line); continue }
            if open && has(bullet, line) || more && !trim(line).isEmpty && !has(todoNamed, line) && !has(todoBare, line) { details.append(line); continue }
            open = false; more = false
            if todo && (has(todoLine, line) || has(todoBare, line)) { details.append(has(noDraft, line) ? "No message to pass on" : trim(line)); continue }
            let c = cutLine(line)
            details += c.details; open = c.open; cut = cut || c.cut
            more = todo && !c.details.isEmpty && trim(c.shown).isEmpty
            if !trim(c.shown).isEmpty || c.details.isEmpty { shown.append(c.shown) }
        }
        if details.isEmpty && !cut { return whole }
        let kept = trimEnd(shown.joined(separator: "\n").replacingOccurrences(of: #"\n{3,}"#, with: "\n\n", options: .regularExpression)
            .replacingOccurrences(of: #"^\n+"#, with: "", options: .regularExpression))
        return kept.isEmpty && !todo ? whole : Fold(shown: kept, details: details.joined(separator: "\n"))
    }
}

/// "Details", closed: the proof under a note or a to-do.
struct DetailsFoldView<Content: View>: View {
    let id: String
    @ViewBuilder let content: () -> Content
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { open.toggle() } label: {
                HStack(spacing: 4) {
                    Image(systemName: open ? "chevron.down" : "chevron.right").font(.caption2.weight(.semibold))
                    Text("Details").font(.footnote)
                }
                .foregroundStyle(.secondary).frame(minWidth: 44, minHeight: 44, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityValue(open ? "Open" : "Closed")
            .accessibilityIdentifier(id)
            if open { content() }
        }
    }
}
