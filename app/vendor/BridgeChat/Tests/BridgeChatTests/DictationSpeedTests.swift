import XCTest
@testable import BridgeChat

/// #1875 ("so so slow": words showed ~30 s late). The main-thread work done for every partial result — `place` into the segment,
/// `join`, the fix-ups, the draft merge — timed over a whole 10-minute dictation, the longest one allowed. The recognizer sends a
/// partial about every 0.2 s; this work must stay far below that, at any length.
final class DictationSpeedTests: XCTestCase {
    static let fix: [DictationText.FixUp] = [("Fred works", "Kubernetes"), ("Fredworks", "Kubernetes"), ("cooper netties", "Kubernetes"),
        ("blue moan", "Blue Moon"), ("and are chat", "NR Chat"), ("NR chat", "NR Chat"), ("agent's panel", "Agents panel")]

    /// This process's CPU time, not the wall clock: a Mac that sleeps mid-run (the nightly once stalled 726 s) adds no CPU time,
    /// and work that grows with the text still does.
    static func cpuSeconds() -> Double {
        var ts = timespec()
        clock_gettime(CLOCK_PROCESS_CPUTIME_ID, &ts)
        return Double(ts.tv_sec) + Double(ts.tv_nsec) / 1e9
    }

    func testPerPartialWorkStaysSmallOverTenMinutes() {
        let vocab = ["open", "Kubernetes", "and", "the", "night", "role", "app", "then", "push", "it", "to", "test", "flight", "please", "because",
                     "the", "bar", "lines", "are", "wrong", "in", "waltz", "again"]
        var segments: [String] = [], slots: [Int: Int] = [:]
        var times: [Double] = [], total = 0.0, n = 0
        let wordsPerSecond = 2.5, partialEvery = 0.2, segmentSeconds = 50.0
        var word = 0
        for seg in 0..<Int(DictationTimeout.total / segmentSeconds) {
            segments.append(""); slots[seg] = segments.count - 1
            var text = ""
            for _ in 0..<Int(segmentSeconds / partialEvery) {
                for _ in 0..<Int((wordsPerSecond * partialEvery).rounded(.up)) {
                    text += (text.isEmpty ? "" : " ") + vocab[word % vocab.count]; word += 1
                }
                let t0 = Self.cpuSeconds()
                DictationText.place(text, segment: seg, segments: &segments, slots: &slots)
                let partial = DictationText.join(segments)
                let shown = DictationText.merge(base: "", partial: DictationText.fixUp(partial, extra: Self.fix))
                let dt = Self.cpuSeconds() - t0
                XCTAssertFalse(shown.isEmpty)
                times.append(dt); total += dt; n += 1
            }
        }
        times.sort()
        let p99 = times[times.count * 99 / 100], worst = times.last ?? 0
        print(String(format: "per-partial main-thread work over %d partials: mean %.2f ms, p99 %.2f ms, worst %.2f ms", n, total / Double(n) * 1000, p99 * 1000, worst * 1000))
        XCTAssertLessThan(total / Double(n), 0.02, "a partial's work must stay far below the 0.2 s between partials")
        // The 99th percentile, not the single slowest: on a shared CI runner (to-do #317) one partial took 0.187 s from
        // scheduling alone while the mean stayed far under 0.02 s. Work that grows with the text moves the mean and p99.
        XCTAssertLessThan(p99, 0.15, "the slow tail (scheduling noise included, other suites run alongside)")
        XCTAssertLessThan(worst, 1.0, "no single partial stalls for a second")
    }
}
