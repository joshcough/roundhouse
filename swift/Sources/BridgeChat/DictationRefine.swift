import Foundation
import Observation

/// The Mac's Whisper pass over a finished dictation (#1869, plan docs/plans/2026-12-04-better-dictation.md). Apple's live words show
/// while he speaks; on Stop or Send the clip goes to the bridge (`POST /v1/transcribe`) and its text replaces the dictated part.
/// Anything that goes wrong leaves Apple's text, silently: no dialog, no line (#723).
///
/// The rule in every app (#723): on an iPhone or iPad the Mac's pass runs whenever the Mac answers; on a Mac it never
/// runs (he dictates there through Superwhisper); a Mac that is asleep, unreachable or failing leaves Apple's text without a word.
public enum DictationRefine {
    /// How long the Mac gets for a clip, upload included: 5 s + 15% of the clip, at most 60 s (review change 1, sized by step 0 on
    /// the M1 Max: 3 s clips took 0.5 s, 49 s 2.3 s, 68 s 9.7 s, 147 s 8.8 s, 479 s 37 s). A 10 s clip gets 6.5 s, 3 minutes 32 s,
    /// 10 minutes 60 s. Send waits within the same budget (it is one race).
    public static func wait(seconds clip: Double) -> Double { min(60, 5 + 0.15 * max(0, clip)) }
    /// The same through the phone relay (to-do #305): the clip goes up in pieces of 1.8 KB, one relay message each, one after
    /// another (16 kHz AAC is about 2.2 pieces a second of speech), so the wait grows with the clip: 10 s + 0.8 s a second, at
    /// most 120 s. A clip past the relay's 1 MB (about 4 minutes) is refused at once and keeps the phone's own words.
    public static func wait(seconds clip: Double, relay: Bool) -> Double { relay ? min(120, 10 + 0.8 * max(0, clip)) : wait(seconds: clip) }
    /// The probe's wait through the relay: a round trip there is a post and a pushed answer, not one request.
    public static let probeSecondsRelay = 6.0
    /// The probe on Speak (`GET /v1/jobs`): a sleeping Mac is known before Stop, not after the whole wait.
    public static let probeSeconds = 2.0
    /// Shorter clips are not worth a round trip.
    public static let minClipSeconds = 0.5

    /// `op` against a timer (review change 5: URLSession has no connect timeout, only an idle one). nil when the timer wins or
    /// `op` throws; the loser is cancelled.
    /// `sleep` is the timer; tests pass a fake so a Mac that sleeps mid-run cannot change the outcome.
    public static func race<T: Sendable>(_ seconds: Double, sleep: (@Sendable (Double) async -> Void)? = nil,
                                         _ op: @escaping @Sendable () async throws -> T) async -> T? {
        await withTaskGroup(of: T?.self) { g in
            g.addTask { try? await op() }
            if let sleep {
                g.addTask { await sleep(seconds); return nil }
            } else {
                g.addTask { try? await Task.sleep(nanoseconds: UInt64(max(0, seconds) * 1_000_000_000)); return nil }
            }
            let first = await g.next() ?? nil
            g.cancelAll()
            return first
        }
    }

    /// The Mac's own switch (review change 9). It counts only while dictation may leave the device (`macRuns`, to-do #836).
    /// Never set: off on a device that recognises speech itself, so "This iPad only" is what he gets until he picks the Mac
    /// (story #240: over the relay the Mac's pass is slow); on where Apple's servers write the words anyway.
    public static let useMacKey = "dictationUseMac"
    /// What the bridge last said about `transcribe`: true, it has the Dictation add-on; false, it has not; absent, not asked
    /// yet. The Mac's option shows only once it said true (story #240).
    public static let offeredKey = "dictationMacOffered"
    public static func useMac(_ d: UserDefaults = .standard, supportsOnDevice: Bool = DictationPrivacy.onDeviceSupported) -> Bool {
        d.object(forKey: useMacKey) as? Bool ?? !supportsOnDevice
    }
    public static func offered(_ d: UserDefaults = .standard) -> Bool? { d.object(forKey: offeredKey) as? Bool }
    /// Does a clip go to the Mac? Not while dictation is kept on the device, nor while the bridge has not said it has the
    /// add-on (the option is not shown then), else the Mac's own value. Off, nothing is recorded into a clip at all.
    public static func macRuns(_ d: UserDefaults = .standard, supportsOnDevice: Bool = DictationPrivacy.onDeviceSupported) -> Bool {
        !DictationPrivacy.keepOnDevice(d, supportsOnDevice: supportsOnDevice) && offered(d) == true && useMac(d, supportsOnDevice: supportsOnDevice)
    }

    /// Settings asks the live bridge (story #240), each time it opens: one `GET /v1/jobs`, saved as `offeredKey`, so a Mac
    /// that got the add-on (or lost it) shows the right options. No answer in time: what was saved stays. The answer, or nil.
    @discardableResult
    public static func ask(_ client: BridgeClient, _ d: UserDefaults = .standard, relay: Bool = NativeRelay.shared.isOn) async -> Bool? {
        guard let ok = await race(relay ? probeSecondsRelay : probeSeconds, { try await client.transcribeOffered() }) else { return nil }
        d.set(ok, forKey: offeredKey)
        return ok
    }

    /// Is this app running on a Mac (native, Catalyst, or an iPad app "Designed for iPad")? There the Mac's pass never runs (#723).
    public static var runsOnMac: Bool {
        #if os(macOS)
        true
        #else
        ProcessInfo.processInfo.isiOSAppOnMac || ProcessInfo.processInfo.isMacCatalystApp
        #endif
    }
}

/// One dictation's text in the box (review change 10), pure so every order of events is unit-tested. `base` is what was in the
/// box before Speak and is never touched; `shown` is the draft as dictation last wrote it (the existing edited-since guard);
/// once the Mac's text is in, Apple's late results never overwrite it.
public struct DictatedPart: Equatable, Sendable {
    public let generation: Int
    public let base: String
    public private(set) var shown: String
    public private(set) var mac: String?

    public init(generation: Int, base: String) { self.generation = generation; self.base = base; shown = base }

    /// Apple's text (live, or the late final result up to 1 s after Stop). The new draft, or nil to leave the box alone.
    public mutating func apple(_ heard: String, draft: String, ended: Bool) -> String? {
        guard mac == nil else { return nil }
        if ended, draft != shown { return nil }
        let d = DictationText.merge(base: base, partial: heard)
        shown = d
        return d
    }

    /// The Mac's (already cleaned) text for dictation `generation`. The new draft, or nil: an older dictation's answer, an empty
    /// answer, or a box he edited since (his edit wins).
    public mutating func mac(_ text: String, generation: Int, draft: String) -> String? {
        guard generation == self.generation else { return nil }
        let t = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !t.isEmpty else { return nil }
        mac = t
        guard let d = DictationText.replaceDictated(draft: draft, base: base, shown: shown, mac: t) else { return nil }
        shown = d
        return d
    }

    /// Is the box still what dictation wrote?
    public func untouched(_ draft: String) -> Bool { draft == shown }
}

public extension DictationText {
    /// The draft with its dictated part swapped for the Mac's text, or nil when he edited the box since dictation last wrote it.
    static func replaceDictated(draft: String, base: String, shown: String, mac: String) -> String? {
        draft == shown ? merge(base: base, partial: mac) : nil
    }
}

/// What a clip upload came back with.
public enum TranscribeOutcome: Equatable, Sendable {
    case text(String, clip: String?)
    /// The Mac heard nothing (its silence guard): keep Apple's text quietly.
    case empty
    /// No Whisper on that Mac (503): keep Apple's text quietly, and stop recording clips.
    case notOffered
    /// Timed out, unreachable, an error: keep Apple's text quietly (#723).
    case failed
}

/// The upload side, one per window. `begin` on Speak, `submit` on Stop or Send, `cancel` when the dictation is abandoned.
@MainActor @Observable public final class DictationRefiner {
    /// No "fell back" phase (#723): a Mac that did not answer leaves Apple's text and says nothing.
    public enum Phase: Equatable { case idle, refining }
    public private(set) var phase: Phase = .idle
    /// Bumped on every Speak: an answer for an older dictation is dropped.
    public private(set) var generation = 0
    /// The bridge's clip id when it keeps clips (BRIDGE_TRANSCRIBE_KEEP); reported back on Send.
    public private(set) var clipId: String?
    @ObservationIgnored private var task: Task<TranscribeOutcome, Never>?
    /// Read where it is saved each time: a switch of bridge profile brings that bridge's answer (story #240).
    private var offered: Bool? { DictationRefine.offered(defaults) }
    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let defaults: UserDefaults
    /// On a Mac nothing is ever recorded for the Mac's pass (#723). Tests pass false to act as an iPad.
    @ObservationIgnored private let onMac: Bool
    /// The Mac's raw text for this generation landed (the window cleans and applies it).
    @ObservationIgnored public var onText: ((Int, String) -> Void)?

    /// The race timer (tests pass a fake; the real one by default).
    @ObservationIgnored private let sleep: (@Sendable (Double) async -> Void)?

    public init(makeClient: @escaping () -> BridgeClient, defaults: UserDefaults = .standard, onMac: Bool = DictationRefine.runsOnMac,
                sleep: (@Sendable (Double) async -> Void)? = nil) {
        self.makeClient = makeClient; self.defaults = defaults; self.onMac = onMac; self.sleep = sleep
    }

    /// Speak tapped. true: record a clip (not on a Mac, the host and the setting allow it, and the Mac has not said no). Probes the
    /// bridge in the background. An upload a sent message is still waiting for (`claim`) is not touched.
    @discardableResult
    public func begin(allowed: Bool) -> Bool {
        generation += 1
        drop()
        guard allowed, !onMac, DictationRefine.macRuns(defaults) else { return false }
        let c = makeClient()
        Task { [weak self] in
            let ok = await DictationRefine.race(NativeRelay.shared.isOn ? DictationRefine.probeSecondsRelay : DictationRefine.probeSeconds) { try await c.transcribeOffered() }
            guard let self, let ok else { return }   // no answer in time: unknown, the upload finds out
            self.defaults.set(ok, forKey: DictationRefine.offeredKey)
        }
        return offered != false
    }

    /// To-do #3328: asks the bridge for the person's own words and keeps them; true when they changed. Quietly nothing when the Mac
    /// does not answer: the kept ones stay.
    public func learnWords() async -> Bool {
        let c = makeClient()
        guard let got = await DictationRefine.race(DictationRefine.probeSecondsRelay, { try await c.ownWords() }), let words = got else { return false }
        return words.keep(defaults)
    }

    /// Stop or Send: the clip goes up. Apple's text stays meanwhile; `onText` gets the Mac's when it lands in time.
    public func submit(clip: DictationClip?, apple: String, words: [String], app: String) {
        let gen = generation
        guard !onMac, let clip, clip.seconds >= DictationRefine.minClipSeconds, offered != false else { return }
        phase = .refining
        let c = makeClient(), wait = DictationRefine.wait(seconds: clip.seconds, relay: NativeRelay.shared.isOn), sleep = self.sleep
        let meta = TranscribeMeta(words: words, apple: apple, app: app, seconds: clip.seconds)
        let t = Task<TranscribeOutcome, Never> {
            let audio = await Task.detached { (try? clip.aac()) ?? clip.wav() }.value
            return await DictationRefine.race(wait, sleep: sleep) { try await c.transcribe(audio: audio, meta: meta, timeout: wait + 1) } ?? .failed
        }
        task = t
        Task { [weak self] in
            let out = await t.value
            guard let self else { return }
            if case .notOffered = out { self.defaults.set(false, forKey: DictationRefine.offeredKey) }
            guard self.generation == gen, self.task == t else { return }   // claimed by a Send, or a newer dictation
            self.task = nil
            switch out {
            case .text(let s, let clip): self.clipId = clip; self.phase = .idle; self.onText?(gen, s)
            case .empty, .notOffered, .failed: self.phase = .idle   // Apple's text stays, quietly (#723)
            }
        }
    }

    /// Is an upload in flight for the current dictation?
    public var refining: Bool { task != nil }

    /// Send while refining (review change 2): the upload now belongs to the sent message, not to the box. The closure waits for it
    /// (at most its own race, `DictationRefine.wait`) and gives the Mac's text and clip id, or nil (use Apple's). A new Speak, a tab
    /// change or a closed panel no longer touch it.
    public func claim() -> (@MainActor () async -> (text: String, clip: String?)?)? {
        guard let t = task else { return nil }
        task = nil
        phase = .idle
        return {
            guard case .text(let s, let clip) = await t.value else { return nil }
            let x = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return x.isEmpty ? nil : (x, clip)
        }
    }

    /// An abandoned dictation (tab change, panel closed, Paste): its clip is never uploaded, an upload in flight is dropped.
    public func cancel() {
        generation += 1
        drop()
    }

    private func drop() {
        task?.cancel(); task = nil
        phase = .idle; clipId = nil
    }

    /// The message with the Mac's text went out: the bridge keeps that clip for the corpus (only when it was told to keep any).
    public func reportSent(final: String, engine: String, clip: String? = nil) {
        guard let id = clip ?? clipId else { return }
        if clip == nil { clipId = nil }
        let c = makeClient()
        Task { try? await c.transcribeSent(clip: id, final: final, engine: engine) }
    }
}

public struct TranscribeMeta: Codable, Sendable, Equatable {
    public var words: [String]
    public var apple: String
    public var app: String
    public var seconds: Double
}

public extension BridgeClient {
    /// The upload body (wire contract, docs/transcribe.md): one JSON line, "\n", then the audio. Words travel in the JSON, never in a
    /// header (header values must be ASCII and song titles are not, review change 4).
    static func transcribeBody(audio: Data, meta: TranscribeMeta) -> Data {
        let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
        var d = (try? enc.encode(meta)) ?? Data("{}".utf8)
        d.append(0x0A)
        d.append(audio)
        return d
    }

    /// POST /v1/transcribe.
    func transcribe(audio: Data, meta: TranscribeMeta, timeout: TimeInterval) async throws -> TranscribeOutcome {
        let req = request("POST", "/v1/transcribe", body: Self.transcribeBody(audio: audio, meta: meta), timeout: timeout,
                          contentType: "application/x-nr-dictation")
        let (status, t) = try await exchange(req)
        if status == 503, JSONValue.parse(t)?["install"]?.bool == true || (Self.message(t) ?? "").lowercased().contains("install") { return .notOffered }
        if status == 404 { return .notOffered }   // an older bridge without the route
        guard status == 200, let j = JSONValue.parse(t) else { return .failed }
        let text = j["text"]?.string ?? ""
        return text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? .empty : .text(text, clip: j["clip"]?.string)
    }

    /// GET /v1/jobs → its `transcribe` flag (false when absent: an older bridge).
    func transcribeOffered() async throws -> Bool {
        let (status, t) = try await exchange(request("GET", "/v1/jobs", timeout: DictationRefine.probeSecondsRelay))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        return JSONValue.parse(t)?["transcribe"]?.bool ?? false
    }

    /// POST /v1/transcribe/<clip>/sent {final, engine}: keep this clip (the text was sent).
    func transcribeSent(clip: String, final: String, engine: String) async throws {
        let enc = JSONEncoder(); enc.outputFormatting = .sortedKeys
        let body = try enc.encode(["final": final, "engine": engine])
        _ = try await exchange(request("POST", "/v1/transcribe/\(clip)/sent", body: body, timeout: 10))
    }
}
