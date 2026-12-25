import Foundation
import AVFoundation
import Speech
import os
import BridgeChat

/// The request the tap feeds. Swapped when one recognition segment hands over to the next, so the
/// tap (AVFoundation's tap queue, not the render thread) never drops audio between segments.
final class RequestBox: @unchecked Sendable {
    private let lock = NSLock()
    private var request: SFSpeechAudioBufferRecognitionRequest?
    /// The live engine's input (story #281), instead of a request.
    private var sink: (@Sendable (AVAudioPCMBuffer) -> Void)?
    /// Story #323 (review 1): buffers that arrive between the audio's start and the first request or sink (hands-free hands over
    /// what it held while the voice spoke at once, inside `startDictationAudio`), given to that first target in order.
    private var holding = false
    private var pending: [AVAudioPCMBuffer] = []
    static let pendingMax = 600
    /// From now until a request or sink is set, keep what arrives (the start of a dictation).
    func hold() { lock.lock(); holding = true; pending = []; lock.unlock() }
    func set(_ r: SFSpeechAudioBufferRecognitionRequest?) { lock.lock(); defer { lock.unlock() }; request = r; sink = nil; flush() }
    func set(sink s: (@Sendable (AVAudioPCMBuffer) -> Void)?) { lock.lock(); defer { lock.unlock() }; request = nil; sink = s; flush() }
    /// Under the lock, so a buffer from the tap never overtakes the held ones.
    private func flush() {
        let held = pending; pending = []; holding = false
        for b in held { request?.append(b); sink?(b) }
    }
    func append(_ b: AVAudioPCMBuffer) {
        lock.lock(); defer { lock.unlock() }
        if request == nil, sink == nil {
            if holding, pending.count < Self.pendingMax { pending.append(b) }
            return
        }
        request?.append(b); sink?(b)
    }
}

/// Continuous dictation (#377: long speech was cut off). The recognizer ends a task on its own
/// (about a minute, sometimes after a pause), so a task is one segment: when it ends, or every
/// `segmentSeconds`, a new segment starts on the same audio tap and the text keeps growing.
/// Listening stops only on a tap, or after `DictationTimeout.silence` seconds with no new words.
/// Continuous dictation (#377): see `Dictation`. A task is one recognition segment; when it ends, a new one starts on the same tap.
@MainActor public final class SpeechDictation: Dictation {

    /// Rolled over before the recognizer's own ~1 minute limit.
    static let segmentSeconds = 50.0
    /// How long a tapped Stop waits for the last segment's final result before the tasks are let go.
    static let finishSeconds = 1.0
    /// The recognizer hints (#1320) — off since #1875 (they made partials arrive late). UserDefaults `dictationHints` true turns them
    /// back on, for an A/B on the device without a build.
    static var hints: Bool { UserDefaults.standard.bool(forKey: "dictationHints") }
    private static let log = Logger(subsystem: "BridgeChat", category: "dictation")
    /// The app's own names, for the live engine (to-do #3047; `prepare`). Only these, not the whole `words` list.
    private var names: [String] = []
    /// The largest gap seen this dictation between a word being spoken and its partial arriving (seconds; logged at stop).
    private var worstLag = 0.0
    /// Story #281: the newest spoken word's end so far (uptime), and the segments that have had a result.
    private var lastSpoken = 0.0
    private var answered: Set<Int> = []

    private var audio: DictationAudio?
    /// Kept for the life of the tasks: the recognizer owns the connection to the speech service, and a
    /// recognizer released at the end of `begin` ends its task before the first result arrives.
    private var recognizer: SFSpeechRecognizer?
    private let box = RequestBox()
    /// The same tap's audio at 16 kHz mono, for the Mac's Whisper pass (`recordsClip`, #1869).
    private let recorder = ClipRecorder()
    private var clip: DictationClip?
    private var request: SFSpeechAudioBufferRecognitionRequest?
    private var tasks: [SFSpeechRecognitionTask] = []
    private var segments: [String] = []
    private var segment = -1
    /// Which `segments` entry each recognition segment is writing (it moves on a restart, #378).
    private var slot: [Int: Int] = [:]
    private var segmentStartedAt = 0.0
    private var emptyEnds = 0
    private var starting: Task<Void, Never>?
    private var watcher: Task<Void, Never>?
    private var generation = 0
    private var startedAt = 0.0
    private var lastPartialAt: Double?
    /// The privacy switch as this dictation began; a segment also reads it again, so turning it on mid-dictation counts too.
    private var localOnly = false
    /// Story #281: the engine this dictation runs on, and the live engine's session (as closures: no iOS 26 type is stored).
    public private(set) var engine: DictationEngine = .recognizer
    private var liveFinish: (() async -> Void)?
    private var liveCancel: (() -> Void)?
    private var liveReader: Task<Void, Never>?

    public static func make() -> Dictation {
        DictationPrivacy.offered = true
        DictationPrivacy.onDeviceSupported = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))?.supportsOnDeviceRecognition ?? false
        return SpeechDictation()
    }
    public override init() { super.init() }
    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    public override func start(audio: DictationAudio) {
        guard state != .listening, starting == nil else { return }
        partial = ""
        if finishing { finishing = false }
        if state != .idle { state = .idle }   // story #323 (code review 4): a last refusal is not this start's
        worstLag = 0
        lastSpoken = 0
        answered = []
        heard = nil
        segmentEnds = 0
        clip = nil
        recorder.reset()
        segments = []
        slot = [:]
        segment = -1
        emptyEnds = 0
        generation += 1
        let gen = generation
        starting = Task { [weak self] in
            await self?.begin(audio: audio, gen: gen)
        }
    }

    private func begin(audio: DictationAudio, gen: Int) async {
        defer { if gen == generation { starting = nil } }
        guard let recognizer = recognizer ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else {
            state = .unavailable; return
        }
        self.recognizer = recognizer
        let auth = await withCheckedContinuation { (c: CheckedContinuation<SFSpeechRecognizerAuthorizationStatus, Never>) in
            SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) }
        }
        guard gen == generation else { return }   // stopped while the permission sheet was up
        guard auth == .authorized else { state = .denied; return }
        guard recognizer.isAvailable else { state = .unavailable; return }
        // kept on the device (B6; to-do #836: Settings' "This iPad only"): no on-device recognizer, no start, and the panel says why
        let keep = DictationPrivacy.keepOnDevice(supportsOnDevice: recognizer.supportsOnDeviceRecognition)
        if let why = DictationPrivacy.refusal(recognizer, keepOnDevice: keep) { state = .failed(why); return }
        localOnly = keep || recognizer.supportsOnDeviceRecognition   // began on the device: it stays there
        // Story #281: the live engine when this iOS has it and its model is here (it is always on the device); else the old one.
        var live: AnyObject?
        if #available(iOS 26, macOS 26, *), UserDefaults.standard.string(forKey: DictationEngine.settingKey) != DictationEngine.recognizer.rawValue {
            let s = await LiveSession.start(hints: names)
            guard gen == generation else { s?.cancel(); return }   // stopped while it started
            live = s
        }
        engine = DictationEngine.pick(liveAvailable: live != nil, modelInstalled: live != nil,
                                      setting: UserDefaults.standard.string(forKey: DictationEngine.settingKey))
        let box = self.box, rec: ClipRecorder? = recordsClip ? recorder : nil
        box.hold()   // story #323: what the audio hands over at once waits for the first request
        do {
            try audio.startDictationAudio { box.append($0); rec?.append($0) }
        } catch {
            Self.log.error("dictation start failed: \(String(describing: error), privacy: .public)")
            if #available(iOS 26, macOS 26, *) { (live as? LiveSession)?.cancel() }
            state = .failed(DictationError.words(for: error)); return
        }
        self.audio = audio
        startedAt = Self.now()
        lastPartialAt = nil
        state = .listening
        if #available(iOS 26, macOS 26, *), let s = live as? LiveSession { startLive(s, gen: gen) } else { startSegment(gen: gen) }
        watcher = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, self.state == .listening, self.generation == gen else { return }
                let now = Self.now()
                if DictationTimeout.shouldStop(now: now, started: self.startedAt, lastPartial: self.lastPartialAt) {
                    self.stop(); return
                }
                if self.engine == .recognizer, now - self.segmentStartedAt >= Self.segmentSeconds { self.startSegment(gen: gen) }
            }
        }
    }

    /// A new request takes the tap first, then the old one is told its audio has ended, so its
    /// final text still lands in its own segment slot.
    private func startSegment(gen: Int) {
        guard let recognizer, state == .listening, gen == generation else { return }
        let r = SFSpeechAudioBufferRecognitionRequest()
        r.shouldReportPartialResults = true
        // the switch on: every segment stays on the device, so a recognizer that loses on-device support mid-dictation fails
        // closed instead of sending the rest to Apple's servers (code review of batch 2)
        r.requiresOnDeviceRecognition = DictationPrivacy.requiresOnDevice(recognizer, localOnly: localOnly || DictationPrivacy.keepOnDevice())
        r.addsPunctuation = true
        // No `contextualStrings` and no `taskHint = .dictation` (#1875: words showed ~30 s late once Roundhouse's own word list made the
        // hint list twice as long). This is the request that ran live for a month before #1320; the per-partial work here measures
        // ~9 ms (DictationSpeedTests), so the lag was the recognizer's. Names are fixed by the fix-ups and, next, the Mac's Whisper.
        if Self.hints { r.taskHint = .dictation; r.contextualStrings = words }
        // The custom language model (#1869 step 1), compiled once at launch and reused by every segment (review change 7). It works
        // only on-device. UserDefaults `dictationModel` false leaves it off, for the with/without check.
        if r.requiresOnDeviceRecognition, UserDefaults.standard.object(forKey: "dictationModel") as? Bool ?? true, let cfg = CustomModel.config {
            r.customizedLanguageModel = cfg
        }
        let old = request
        box.set(r)
        request = r
        old?.endAudio()
        segment += 1
        segments.append("")
        slot[segment] = segments.count - 1
        segmentStartedAt = Self.now()
        let seg = segment, segStart = segmentStartedAt
        let task = recognizer.recognitionTask(with: r) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let spokenEnd = result?.bestTranscription.segments.last.map { $0.timestamp + $0.duration } ?? 0
            let ended = (result?.isFinal ?? false) || error != nil
            Task { @MainActor [weak self] in
                guard let self, self.generation == gen, let at = self.slot[seg] else { return }
                if let text, !text.isEmpty {
                    // a revision replaces the segment's text; a new utterance gets a slot right after it (#378), in spoken order (#1315)
                    DictationText.place(text, segment: seg, segments: &self.segments, slots: &self.slot)
                    self.partial = DictationText.join(self.segments)
                    self.lastPartialAt = Self.now()
                    self.emptyEnds = 0
                    let now = Self.now()
                    // story #281: lag only for a result whose newest word is new (a revision or a final after a pause is not lag)
                    var spoken: Double?
                    if spokenEnd > 0, segStart + spokenEnd > self.lastSpoken + 0.01 {
                        spoken = segStart + spokenEnd
                        self.lastSpoken = segStart + spokenEnd
                        self.worstLag = max(self.worstLag, now - (segStart + spokenEnd))
                    }
                    let restart: Double? = seg > 0 && !self.answered.contains(seg) ? now - segStart : nil
                    self.answered.insert(seg)
                    self.heard = DictationHeard(at: now, spokenEnd: spoken, restart: restart)
                }
                // A tapped Stop (`finish`) was waiting for this, the last segment's final result: done.
                if ended, seg == self.segment, self.state != .listening { self.stop(); return }
                // The current segment ended on its own (time limit, a pause): keep listening in a new one.
                // A recognizer that keeps ending at once with nothing heard is broken; give up after three.
                // (A quiet pause that ends a segment later is normal; the silence timeout covers that.)
                if ended, seg == self.segment, self.state == .listening {
                    self.segmentEnds += 1
                    if text?.isEmpty ?? true, self.segments[self.slot[seg] ?? at].isEmpty, Self.now() - self.segmentStartedAt < 1.0 { self.emptyEnds += 1 }
                    if self.emptyEnds >= 3 { self.stop() } else { self.startSegment(gen: gen) }
                }
            }
        }
        tasks.append(task)
        if tasks.count > 4 { tasks.removeFirst() }
    }

    /// Story #281: the live engine. One session for the whole dictation: every result (volatile while the words are said, final
    /// once the engine settles them) sets `partial` at once; no segments, so no restart after a pause.
    @available(iOS 26, macOS 26, *)
    private func startLive(_ s: LiveSession, gen: Int) {
        box.set(sink: { s.append($0) })
        liveFinish = { await s.finish() }
        liveCancel = { s.cancel() }
        let results = s.transcriber.results, audioStart = Self.now()
        liveReader = Task { @MainActor [weak self] in
            var text = DictationLiveText()
            do {
                for try await r in results {
                    guard let self, self.generation == gen else { return }
                    let shown = text.take(String(r.text.characters), final: r.isFinal)
                    guard !shown.isEmpty, shown != self.partial else { continue }
                    self.partial = shown
                    let now = Self.now()
                    self.lastPartialAt = now
                    var spoken: Double?
                    if r.range.end.isNumeric, audioStart + r.range.end.seconds > self.lastSpoken + 0.01 {
                        spoken = audioStart + r.range.end.seconds
                        self.lastSpoken = spoken!
                        self.worstLag = max(self.worstLag, now - spoken!)
                    }
                    self.heard = DictationHeard(at: now, spokenEnd: spoken)
                }
            } catch {
                Self.log.error("live dictation results ended: \(String(describing: error), privacy: .public)")
            }
            // the results end after a Stop's last words (or on an error): done either way
            guard let self, self.generation == gen else { return }
            self.stop()
        }
    }

    /// A tapped Stop: no more audio, the mic button turns off at once, and the last segment gets up to `finishSeconds` to send
    /// its final (corrected) result before `stop` lets the tasks go. Callbacks of this generation still land meanwhile.
    public override func finish() {
        if state == .listening, let done = liveFinish {
            let gen = generation
            watcher?.cancel(); watcher = nil
            box.set(nil)
            if audio != nil { audio?.stopDictationAudio(); audio = nil; clip = recorder.take() }
            finishing = true
            state = .idle
            liveFinish = nil
            Task { await done() }
            Task { [weak self] in
                try? await Task.sleep(nanoseconds: UInt64((Self.finishSeconds + 1) * 1_000_000_000))
                guard let self, self.generation == gen else { return }
                self.stop()
            }
            return
        }
        guard state == .listening, let request else { stop(); return }
        let gen = generation
        watcher?.cancel(); watcher = nil
        box.set(nil)
        request.endAudio(); self.request = nil
        if audio != nil { audio?.stopDictationAudio(); audio = nil; clip = recorder.take() }
        finishing = true
        state = .idle
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.finishSeconds * 1_000_000_000))
            guard let self, self.generation == gen else { return }
            self.stop()
        }
    }

    /// Idempotent. The text heard so far is kept.
    public override func stop() {
        if tasks.count > 0 || liveCancel != nil {
            Self.log.info("dictation ended: engine \(self.engine.rawValue, privacy: .public), worst partial lag \(self.worstLag, format: .fixed(precision: 1)) s, segments \(self.segment + 1), hints \(Self.hints)")
        }
        generation += 1
        starting = nil
        watcher?.cancel(); watcher = nil
        liveReader?.cancel(); liveReader = nil
        liveCancel?(); liveCancel = nil; liveFinish = nil
        box.set(nil)
        request?.endAudio(); request = nil
        tasks = []
        if audio != nil { audio?.stopDictationAudio(); audio = nil; clip = recorder.take() }
        if state == .listening { state = .idle }
        if finishing { finishing = false }
    }

    public override func prepare(modelWords: [String], pronunciations: [DictationPronunciation]) {
        names = modelWords
        CustomModel.prepare(host: modelWords, pronunciations: pronunciations)
        if #available(iOS 26, macOS 26, *) { LiveSession.prepareModel() }
    }

    public override func takeClip() -> DictationClip? { defer { clip = nil }; return clip }
}

extension SFSpeechRecognizer: OnDeviceRecognizing {}
