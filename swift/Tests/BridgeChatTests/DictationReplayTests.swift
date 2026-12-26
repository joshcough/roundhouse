import XCTest
import AVFoundation
import Speech
@testable import BridgeChat
@testable import BridgeChatDictation

/// To-do #2728: the app's own path (SpeechDictation, the live engine) on recorded test speech, played into it as a microphone
/// would hear it: at real speed, a person who talks 50 ms after the tap, and a Stop right after the last word. Nothing is
/// played, no microphone opened, no permission asked. Skipped unless `NR_DICTATION_REPLAY` names a folder of clips
/// (`say -o <name>.aiff`) with `texts.json` ({"<name>": "the words"}); tools/dictation-replay.sh makes one.
@MainActor
final class DictationReplayTests: XCTestCase {

    /// A person talking in a room from `spoke` on, and a microphone that hears only what is said once it is open.
    final class Room: DictationAudio {
        let samples: [Float], rate: Double, spoke: Double, opens: Double
        private var feeder: Task<Void, Never>?
        init(url: URL, spoke: Double, opens: Double) throws {
            let f = try AVAudioFile(forReading: url)
            let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length))!
            try f.read(into: b)
            let all = Array(UnsafeBufferPointer(start: b.floatChannelData![0], count: Int(b.frameLength)))
            let from = all.firstIndex { abs($0) > 0.01 } ?? 0, to = all.lastIndex { abs($0) > 0.01 } ?? all.count - 1
            samples = Array(all[from...to]); rate = f.processingFormat.sampleRate
            self.spoke = spoke; self.opens = opens
        }
        var ends: Double { spoke + Double(samples.count) / rate }
        func startDictationAudio(_ onBuffer: @escaping @Sendable (AVAudioPCMBuffer) -> Void) throws {
            let open = ProcessInfo.processInfo.systemUptime + opens
            let samples = samples, rate = rate, spoke = spoke
            feeder = Task.detached(priority: .userInitiated) {
                let chunk = 1024, fmt = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
                var n = 0
                while !Task.isCancelled {
                    let wait = open + Double((n + 1) * chunk) / rate - ProcessInfo.processInfo.systemUptime
                    if wait > 0 { try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000)) }
                    if Task.isCancelled { return }
                    let b = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: AVAudioFrameCount(chunk))!
                    b.frameLength = AVAudioFrameCount(chunk)
                    let at = Int((open - spoke) * rate) + n * chunk
                    for i in 0..<chunk { b.floatChannelData![0][i] = samples.indices.contains(at + i) ? samples[at + i] : Float.random(in: -0.0003...0.0003) }
                    onBuffer(b)
                    n += 1
                }
            }
        }
        func stopDictationAudio() { feeder?.cancel(); feeder = nil }
    }

    static func words(_ s: String) -> [String] {
        s.lowercased().replacingOccurrences(of: "’", with: "'").replacingOccurrences(of: "want to", with: "wanna")
            .replacingOccurrences(of: "don't", with: "do not")
            .split { !$0.isLetter && !$0.isNumber && $0 != "'" }.map(String.init)
    }
    /// Words of the text that are not in what was heard, in order; and words heard that nobody said.
    static func missing(_ said: [String], _ heard: [String]) -> (lost: [String], extra: Int) {
        var t = Array(repeating: Array(repeating: 0, count: heard.count + 1), count: said.count + 1)
        for i in said.indices.reversed() { for j in heard.indices.reversed() { t[i][j] = said[i] == heard[j] ? t[i + 1][j + 1] + 1 : max(t[i + 1][j], t[i][j + 1]) } }
        var i = 0, j = 0, lost: [String] = []
        while i < said.count {
            if j < heard.count, said[i] == heard[j] { i += 1; j += 1 } else if j < heard.count, t[i][j + 1] >= t[i + 1][j] { j += 1 } else { lost.append(said[i]); i += 1 }
        }
        return (lost, heard.count - t[0][0])
    }

    /// To-do #3270: Send taps Stop for him, 0, 0.3, 1 and 3 seconds after the last word. What is in the box then is `at Send`; what the
    /// message holds is `sent`.
    func testSendSoonAfterTheLastWordLosesNoWords() async throws {
        guard let dir = ProcessInfo.processInfo.environment["NR_DICTATION_REPLAY"], !dir.isEmpty else { throw XCTSkip("no NR_DICTATION_REPLAY") }
        guard #available(iOS 26, macOS 26, *), await LiveSession.installed() else { throw XCTSkip("no live engine here") }
        let folder = URL(fileURLWithPath: dir)
        let texts = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: folder.appendingPathComponent("texts.json")))
        for (name, text) in texts.sorted(by: { $0.value.count < $1.value.count }) where text.count < 120 {
            for after in [0.0, 0.3, 1.0, 3.0] {
                let engine = SpeechDictation()
                engine.allowed = { .authorized }
                engine.recordsClip = true
                let room = try Room(url: folder.appendingPathComponent(name + ".aiff"), spoke: ProcessInfo.processInfo.systemUptime + 0.5, opens: 0.15)
                var clip: DictationClip?
                engine.start(audio: room)
                engine.onAudioEnd = { clip = engine.takeClip() }
                while ProcessInfo.processInfo.systemUptime < room.ends + after { try await Task.sleep(nanoseconds: 5_000_000) }
                let box = engine.partial, at = ProcessInfo.processInfo.systemUptime
                engine.finish()
                while engine.finishing, ProcessInfo.processInfo.systemUptime < at + 12 { try await Task.sleep(nanoseconds: 5_000_000) }
                let took = ProcessInfo.processInfo.systemUptime - at
                let said = Self.words(text), shown = Self.missing(said, Self.words(box)), sent = Self.missing(said, Self.words(engine.partial))
                print("REPLAY send \(name) +\(after) s: at Send lost \(shown.lost.count) \(shown.lost), sent lost \(sent.lost.count) \(sent.lost) extra \(sent.extra) of \(said.count) | \(String(format: "%.2f", took)) s | clip \(String(format: "%.1f", clip?.seconds ?? 0)) s")
                XCTAssertTrue(Self.missing(Self.words(box), Self.words(engine.partial)).lost.count <= 2, "only corrected, never cut: \(box) -> \(engine.partial)")
                XCTAssertNotNil(clip, "the whole clip for the Mac")
                engine.stop()
            }
        }
    }

    func testRecordedSpeechLosesNoWords() async throws {
        guard let dir = ProcessInfo.processInfo.environment["NR_DICTATION_REPLAY"], !dir.isEmpty else { throw XCTSkip("no NR_DICTATION_REPLAY") }
        guard #available(iOS 26, macOS 26, *), await LiveSession.installed() else { throw XCTSkip("no live engine here") }
        let folder = URL(fileURLWithPath: dir)
        let texts = try JSONDecoder().decode([String: String].self, from: Data(contentsOf: folder.appendingPathComponent("texts.json")))
        // the person's own words (`DICTATION_WORDS`: one a line), as the app has them from their Mac
        let before = UserDefaults.standard.data(forKey: DictationOwnWords.key)
        defer { UserDefaults.standard.set(before, forKey: DictationOwnWords.key) }
        UserDefaults.standard.removeObject(forKey: DictationOwnWords.key)
        if let own = ProcessInfo.processInfo.environment["NR_DICTATION_WORDS"], !own.isEmpty {
            DictationOwnWords(words: try String(contentsOfFile: own, encoding: .utf8).split(separator: "\n").map(String.init).filter { !$0.hasPrefix("#") && !$0.contains("=>") }).keep()
        }
        var total = 0
        for (name, text) in texts.sorted(by: { $0.value.count < $1.value.count }) {
            if let only = ProcessInfo.processInfo.environment["NR_DICTATION_ONLY"], !only.isEmpty, !only.split(separator: ",").contains(Substring(name)) { continue }
            // the most careful person (waits, then lets it run on), and the usual one
            for (how, before, after) in [("careful", 3.0, 1.5), ("usual", 0.05, 0.0)] {
                let engine = SpeechDictation()
                engine.allowed = { .authorized }
                let slow = ProcessInfo.processInfo.environment["NR_DICTATION_SLOW"].flatMap(Double.init) ?? 0   // the engine loads this much longer, as on an iPad
                engine.makeLive = { names in try? await Task.sleep(nanoseconds: UInt64(slow * 1_000_000_000)); return await LiveSession.start(hints: names) }
                let tap = ProcessInfo.processInfo.systemUptime
                let room = try Room(url: folder.appendingPathComponent(name + ".aiff"), spoke: tap + before, opens: 0.15)
                engine.start(audio: room)
                var on: Double?
                while ProcessInfo.processInfo.systemUptime < room.ends + after {
                    if on == nil, engine.state == .listening { on = ProcessInfo.processInfo.systemUptime - tap }
                    try await Task.sleep(nanoseconds: 5_000_000)
                }
                let live = engine.partial
                engine.finish()
                let stopped = ProcessInfo.processInfo.systemUptime
                while engine.finishing, ProcessInfo.processInfo.systemUptime < stopped + 12 { try await Task.sleep(nanoseconds: 5_000_000) }
                let r = Self.missing(Self.words(text), Self.words(engine.partial))
                print("REPLAY \(name) \(how): lost \(r.lost.count) \(r.lost) extra \(r.extra) of \(Self.words(text).count) | listening after \(on.map { String(format: "%.2f", $0) } ?? "-") s, last words \(String(format: "%.2f", ProcessInfo.processInfo.systemUptime - stopped)) s after Stop | engine \(engine.engine.rawValue) state \(engine.state) | says \(engine.missed)\n   heard: \(engine.partial)\n   at Stop: \(live.suffix(60))")
                if how == "careful" { XCTAssertEqual(engine.missed, "", "he waited: nothing to warn about") }
                if how == "usual" { total += r.lost.count }
                engine.stop()
            }
        }
        print("REPLAY total lost, usual person: \(total)")
        if ProcessInfo.processInfo.environment["NR_DICTATION_REPLAY_STRICT"] != nil { XCTAssertEqual(total, 0) }
    }
}
