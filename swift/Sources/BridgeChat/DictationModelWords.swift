import Foundation

/// A word and how it is said, in X-SAMPA phonemes (`SFCustomLanguageModelData.supportedPhonemes` lists the valid ones).
public struct DictationPronunciation: Equatable, Sendable {
    public var word: String
    public var phonemes: [String]
    public init(_ word: String, _ phonemes: [String]) { self.word = word; self.phonemes = phonemes }
}

/// What the on-device custom language model trains on (#1869 step 1, the offline fallback). Pure, so the list and its version are
/// unit-tested without the speech framework.
///
/// Review change 7: only FIXED words — the person's own (`DictationOwnWords`), the host's names (`ChatHost.dictationModelWords`), the stored user words and
/// `DictationWords.shared`. What is open now (a song's title) stays in the per-request hints; otherwise every song change would
/// change the version and recompile the model.
public enum DictationModelWords {
    /// Phrase weights: a host name counts most.
    public static let hostCount = 40, userCount = 30, sharedCount = 20
    /// Carrier sentences, so a name is expected in the places he says it.
    public static let templates = ["open {w}", "in {w}", "the {w} app", "{w} is"]
    public static let templateCount = 8

    public struct Phrase: Equatable, Sendable { public var text: String; public var count: Int }

    public static func phrases(host: [String], defaults: UserDefaults = .standard) -> [Phrase] {
        var seen = Set<String>(), out: [Phrase] = []
        func add(_ words: [String], _ n: Int) {
            for w in words {
                let t = w.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !t.isEmpty, seen.insert(t.lowercased()).inserted else { continue }
                out.append(Phrase(text: t, count: n))
            }
        }
        add(DictationOwnWords.kept(defaults).words, hostCount)
        add(host, hostCount)
        add(defaults.stringArray(forKey: DictationWords.userWordsKey) ?? [], userCount)
        add(DictationWords.shared, sharedCount)
        return out
    }

    /// The carrier sentences for the host's names (the ones that matter most).
    public static func carriers(host: [String]) -> [Phrase] {
        host.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.flatMap { w in
            templates.map { Phrase(text: $0.replacingOccurrences(of: "{w}", with: w), count: templateCount) }
        }
    }

    /// Pronunciations whose every phoneme is supported; the rest are dropped (with their reasons), never a crash.
    public static func checked(_ p: [DictationPronunciation], supported: Set<String>) -> (kept: [DictationPronunciation], dropped: [String]) {
        var kept: [DictationPronunciation] = [], dropped: [String] = []
        for x in p {
            let bad = x.phonemes.filter { !supported.contains($0) }
            if x.word.trimmingCharacters(in: .whitespaces).isEmpty || x.phonemes.isEmpty { dropped.append("\(x.word): empty"); continue }
            if bad.isEmpty { kept.append(x) } else { dropped.append("\(x.word): \(bad.joined(separator: " "))") }
        }
        return (kept, dropped)
    }

    /// The model's version: a stable hash (FNV-1a, not Swift's per-launch `Hasher`) of everything it trains on. The model is
    /// recompiled only when this changes.
    public static func version(phrases: [Phrase], pronunciations: [DictationPronunciation]) -> String {
        var h: UInt64 = 0xcbf29ce484222325
        func eat(_ s: String) { for b in s.utf8 { h ^= UInt64(b); h = h &* 0x100000001b3 }; h ^= 0x1f; h = h &* 0x100000001b3 }
        for p in phrases { eat(p.text); eat(String(p.count)) }
        for p in pronunciations { eat(p.word); eat(p.phonemes.joined(separator: " ")) }
        return String(h, radix: 16)
    }
}
