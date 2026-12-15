import Foundation
import SwiftUI

/// What a bubble shows: web addresses tappable, a note's QUESTION: lines picked out (#224).
enum BubbleText {
    /// Web addresses in the text, in order: http(s) ones, and bare ones ("github.com/x/y") as https.
    static func urls(in text: String) -> [String] {
        spans(in: text).compactMap { $0.url }
    }

    struct Span: Equatable { var text: String; var url: String? }

    /// The text cut into plain stretches and web addresses.
    static func spans(in text: String) -> [Span] {
        guard let det = try? NSDataDetector(types: NSTextCheckingResult.CheckingType.link.rawValue) else { return [Span(text: text, url: nil)] }
        let ns = text as NSString
        var out: [Span] = []
        var at = 0
        for m in det.matches(in: text, range: NSRange(location: 0, length: ns.length)) {
            guard let u = m.url, u.scheme == "http" || u.scheme == "https" else { continue }
            if m.range.location > at { out.append(Span(text: ns.substring(with: NSRange(location: at, length: m.range.location - at)), url: nil)) }
            let shown = ns.substring(with: m.range)
            // a bare address ("github.com/x/y", msg #882): the detector says http; open it as https, as the board does
            let bare = u.scheme == "http" && !shown.lowercased().hasPrefix("http://")
            out.append(Span(text: shown, url: bare ? "https://" + u.absoluteString.dropFirst("http://".count) : u.absoluteString))
            at = m.range.location + m.range.length
        }
        if at < ns.length { out.append(Span(text: ns.substring(from: at), url: nil)) }
        return out
    }

    /// `prefix` (a clock and a sender label) is plain; `body` gets links, and QUESTION: lines bold when `questions`.
    static func attributed(prefix: String = "", body: String, questions: Bool) -> AttributedString {
        var out = AttributedString(prefix)
        let parts = questions ? NoteText.split(body) : [NoteText.Part(text: body, isQuestion: false)]
        for p in parts {
            var piece = AttributedString()
            for s in spans(in: p.text) {
                var a = AttributedString(s.text)
                if let u = s.url, let url = URL(string: u) { a.link = url }
                piece += a
            }
            if p.isQuestion {
                piece.inlinePresentationIntent = .stronglyEmphasized   // bold at the bubble's own (scaled) size, never a fixed 17
                piece.backgroundColor = .yellow.opacity(0.35)
            }
            out += piece
        }
        return out
    }
}
