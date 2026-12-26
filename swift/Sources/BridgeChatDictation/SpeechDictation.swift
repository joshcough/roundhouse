import Foundation
import AVFoundation
import Speech
import os
import BridgeChat

/// Continuous dictation (#377: long speech was cut off). The recognizer ends a task on its own
/// (about a minute, sometimes after a pause), so a task is one segment: when it ends, or every
/// `segmentSeconds`, a new segment starts on the same audio tap and the text keeps growing.
/// Listening stops only on a tap, or after `DictationTimeout.silence` seconds with no new words.
@MainActor public final class SpeechDictation: Dictation {

    /// Rolled over before the recognizer's own ~1 minute limit.
    static let segmentSeconds = 50.0
    /// To-do #2728: from this long on, a segment hands over at the first pause, so no word is cut in two.
    static let segmentPauseSeconds = 40.0, pauseSeconds = 0.8
    /// At a hand-over the next segment hears this much again (`DictationText.withoutOverlap` takes the doubled words out).
    static let overlapSeconds = 1.0
    /// How long the microphone stays on after a tapped Stop: people tap on the last word, and the sound is on its way.
    static let tailSeconds = 0.3
    /// How long a live engine may take to get ready; then the old one gets the sound kept so far.
    static let liveStartSeconds = 6.0
    /// The microphone sent nothing for this long: it was stopped (headphones, a call). It is opened again, for at most `mendSeconds`.
    static let stallSeconds = 0.8, mendSeconds = 4.0
    /// How long a tapped Stop waits for the last segment's final result before the tasks are let go.
    static let finishSeconds = 1.0
    /// The recognizer hints (#1320) — off since #1875 (they made partials arrive late). UserDefaults `dictationHints` true turns them
    /// back on, for an A/B on the device without a build.
    static var hints: Bool { UserDefaults.standard.bool(forKey: "dictationHints") }
    private static let log = Logger(subsystem: "BridgeChat", category: "dictation")
    /// The app's own names, for the live engine (to-do #3047; `prepare`), after the person's own words (`DictationOwnWords`, read at
    /// each start). Only these, not the whole `words` list.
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
    private var asking: Task<Void, Never>?
    private var connecting: Task<Void, Never>?
    private var watcher: Task<Void, Never>?
    private var generation = 0
    private var startedAt = 0.0
    private var lastPartialAt: Double?
    /// To-do #2728: is sound coming; the engine has it; how far each segment's words reach (seconds of
    /// this dictation's sound), the same for the live engine; the segments that heard the end of the one before.
    private let ear = Ear()
    private var connected = false
    private var openedAt = 0.0
    private var spokenIn: [Int: Double] = [:]
    private var liveEnd = 0.0
    private var overlaps: Set<Int> = []
    /// Segments whose last result has not come.
    private var unsettled: Set<Int> = []
    private var startMissed = false
    private var stalledAt: Double?, mendedAt = 0.0
    private var saying: Task<Void, Never>?
    /// The privacy switch as this dictation began; a segment also reads it again, so turning it on mid-dictation counts too.
    private var localOnly = false
    /// Story #281: the engine this dictation runs on, and the live engine's session .
    public private(set) var engine: DictationEngine = .recognizer
    private var live: LiveFeed?
    private var liveText = DictationLiveText()
    private var liveDeaths = 0
    private var liveReader: Task<Void, Never>?

    public static func make() -> Dictation {
        DictationPrivacy.offered = true
        let d = SpeechDictation()
        d.recognizer = SFSpeechRecognizer(locale: Locale(identifier: "en-US"))   // made here, not in the tap on Speak (to-do #2728)
        DictationPrivacy.onDeviceSupported = d.recognizer?.supportsOnDeviceRecognition ?? false
        return d
    }
    public override init() { super.init() }
    /// Is speech recognition allowed, and the question to the person; tests answer both, so no test ever asks anybody.
    var allowed: () -> SFSpeechRecognizerAuthorizationStatus = { SFSpeechRecognizer.authorizationStatus() }
    var ask: @MainActor () async -> SFSpeechRecognizerAuthorizationStatus = {
        await withCheckedContinuation { c in SFSpeechRecognizer.requestAuthorization { c.resume(returning: $0) } }
    }
    /// The live engine for one dictation, or nil (tests pass a slow or scripted one).
    var makeLive: @Sendable ([String]) async -> LiveFeed? = { names in
        if #available(iOS 26, macOS 26, *) { return await LiveSession.start(hints: names) }
        return nil
    }
    private static func now() -> Double { ProcessInfo.processInfo.systemUptime }

    /// To-do #2728: the microphone is opened first, in the tap itself, and every sound from then on is kept (`RequestBox.hold`);
    /// the engine gets it all when it is ready. It used to be the other way round: whatever was said while the engine loaded
    /// (0.05 to 0.4 s on a Mac, not measured on an iPad) was never recorded, so "I don't wanna" began at "wanna".
    public override func start(audio: DictationAudio) {
        guard state != .listening, !starting else { return }
        if finishing { stop() }
        partial = ""
        if state != .idle { state = .idle }   // story #323 (code review 4): a last refusal is not this start's
        say("")
        worstLag = 0
        lastSpoken = 0
        answered = []
        heard = nil
        segmentEnds = 0
        clip = nil
        recorder.reset()
        segments = []
        slot = [:]
        spokenIn = [:]
        liveEnd = 0
        overlaps = []
        unsettled = []
        segment = -1
        emptyEnds = 0
        live = nil
        liveText = DictationLiveText(names: DictationOwnWords.kept().words)
        liveDeaths = 0
        connected = false
        startMissed = false
        stalledAt = nil
        mendedAt = 0
        onAudioEnd = nil
        generation += 1
        starting = true
        let gen = generation
        if allowed() == .authorized { open(audio, gen: gen); return }
        asking = Task { [weak self] in
            guard let self else { return }
            let auth = await self.ask()
            guard gen == self.generation else { return }   // stopped while the permission sheet was up
            self.asking = nil
            guard auth == .authorized else { self.refuse(.denied); return }
            self.open(audio, gen: gen)
        }
    }

    private func refuse(_ s: State) { stop(); state = s }

    private func open(_ audio: DictationAudio, gen: Int) {
        guard let recognizer = recognizer ?? SFSpeechRecognizer(locale: Locale(identifier: "en-US")) else { refuse(.unavailable); return }
        self.recognizer = recognizer
        guard recognizer.isAvailable else { refuse(.unavailable); return }
        // kept on the device (B6; to-do #836: Settings' "This iPad only"): no on-device recognizer, no start, and the panel says why
        let keep = DictationPrivacy.keepOnDevice(supportsOnDevice: recognizer.supportsOnDeviceRecognition)
        if let why = DictationPrivacy.refusal(recognizer, keepOnDevice: keep) { refuse(.failed(why)); return }
        localOnly = keep || recognizer.supportsOnDeviceRecognition   // began on the device: it stays there
        let box = self.box, ear = self.ear, rec: ClipRecorder? = recordsClip ? recorder : nil
        box.hold()
        ear.open { [weak self] in Task { @MainActor in self?.hears(gen) } }
        audio.whenDictationAudioStops { [weak self] in
            guard let self, self.generation == gen, self.state == .listening || self.starting else { return }
            self.mend(gen, noticed: true)
        }
        openedAt = Self.now()
        let mono = MonoMic()   // to-do #3255: a microphone with three or more channels reached the engine as silence
        do {
            try audio.startDictationAudio { b in
                guard let b = mono.take(b) else { return }
                ear.heard(b); box.append(b); rec?.append(b)
            }
        } catch {
            Self.log.error("dictation start failed: \(String(describing: error), privacy: .public)")
            refuse(.failed(DictationError.words(for: error))); return
        }
        self.audio = audio
        connect(gen)
        watcher = Task { [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 250_000_000)
                guard let self, !Task.isCancelled, self.generation == gen else { return }
                self.watch(gen)
            }
        }
    }

    /// The first real sound is in: from here on the button may say so.
    private func hears(_ gen: Int) {
        guard gen == generation, starting else { return }
        starting = false
        startedAt = Self.now()
        lastPartialAt = nil
        state = .listening
        Self.log.info("dictation hears \(self.startedAt - self.openedAt, format: .fixed(precision: 2)) s after the tap")
    }

    private func watch(_ gen: Int) {
        let now = Self.now()
        if starting {
            if ear.lastAt == nil, now - openedAt > 3 { refuse(.failed(DictationError.busyWords)) }
            else if now - max(ear.lastAt ?? openedAt, mendedAt) > Self.stallSeconds { mend(gen, noticed: false) }
            else if ear.lastAt != nil, now - openedAt > 1.5 { hears(gen) }   // a microphone that sends only zeros: as before, he sees no words come
            return
        }
        guard state == .listening else { return }
        if DictationTimeout.shouldStop(now: now, started: startedAt, lastPartial: lastPartialAt) { finish(); return }
        if now - max(ear.lastAt ?? 0, mendedAt) > Self.stallSeconds { mend(gen, noticed: false); return }
        if connected, engine == .recognizer {
            let old = now - segmentStartedAt, quiet = now - max(lastPartialAt ?? 0, segmentStartedAt)
            if old >= Self.segmentSeconds || (old >= Self.segmentPauseSeconds && quiet >= Self.pauseSeconds) {
                startSegment(gen: gen, from: box.position - Self.overlapSeconds, overlap: true)
            }
        }
    }

    /// The system stopped the microphone: open it again; when it does not come back, stop and say so. Never a "Listening" that hears nothing.
    private func mend(_ gen: Int, noticed: Bool) {
        guard let audio else { return }
        let now = Self.now(), last = ear.lastAt ?? openedAt
        if let s = stalledAt, last > s { stalledAt = nil }   // it came back since
        if stalledAt == nil { stalledAt = last }
        do {
            try audio.restartDictationAudio()
            Self.log.notice("dictation microphone opened again after \(now - last, format: .fixed(precision: 2)) s, noticed by its source: \(noticed)")
            if !starting { say(DictationMissed.gap) }
            if connected, engine == .recognizer { startSegment(gen: gen) }   // the new hardware may have another format, which a request cannot change to
        } catch {
            Self.log.error("dictation microphone not back: \(String(describing: error), privacy: .public)")
        }
        mendedAt = now
        if now - (stalledAt ?? now) > Self.mendSeconds { say(DictationMissed.stopped); finish() }
    }

    /// The engine, while the sound is already being kept.
    private func connect(_ gen: Int) {
        connecting = Task { [weak self] in
            guard let self else { return }
            let setting = UserDefaults.standard.string(forKey: DictationEngine.settingKey)
            // Story #281: the live engine when this iOS has it and its model is here (it is always on the device); else the old one.
            let s = setting == DictationEngine.recognizer.rawValue || self.liveDeaths > 1 ? nil : await self.liveInTime()
            guard gen == self.generation else { s?.cancel(); return }   // stopped while it started
            self.connecting = nil
            self.engine = DictationEngine.pick(liveAvailable: s != nil, modelInstalled: s != nil, setting: setting)
            if let s { self.startLive(s, gen: gen) } else {
                let before = self.liveText.shown   // a live engine that died: its words come first
                self.segments = before.isEmpty ? [] : [before]
                self.startSegment(gen: gen)
            }
            self.connected = true
            if self.finishing, self.audio == nil { self.endInput() }   // stopped meanwhile: all it said is in the engine now
        }
    }

    private func liveInTime() async -> LiveFeed? {
        let make = makeLive, names = DictationWords.unique(DictationOwnWords.kept().words + self.names)
        return await withCheckedContinuation { (c: CheckedContinuation<LiveFeed?, Never>) in
            let once = Once(c)
            Task { let s = await make(names); if !once.give(s) { s?.cancel() } }
            Task { try? await Task.sleep(nanoseconds: UInt64(Self.liveStartSeconds * 1_000_000_000)); once.give(nil) }
        }
    }
    @MainActor private final class Once {
        private var c: CheckedContinuation<LiveFeed?, Never>?
        init(_ c: CheckedContinuation<LiveFeed?, Never>) { self.c = c }
        @discardableResult func give(_ s: LiveFeed?) -> Bool { guard let c else { return false }; self.c = nil; c.resume(returning: s); return true }
    }

    /// Plain words about what may be missing; they go by themselves once he has had time to read them.
    private func say(_ words: String) {
        if missed != words { missed = words }
        saying?.cancel(); saying = nil
        guard !words.isEmpty else { return }
        saying = Task { [weak self] in
            var left = 15   // seconds, counted from the end of the dictation: he looks at the box then
            while left > 0 {
                try? await Task.sleep(nanoseconds: 1_000_000_000)
                guard let self, !Task.isCancelled else { return }
                if self.state != .listening, !self.finishing { left -= 1 }
            }
            self?.missed = ""
        }
    }

    /// A new request takes the tap first, then the old one is told its audio has ended, so its
    /// final text still lands in its own segment slot.
    ///
    /// To-do #2728: `from`: it also hears the sound since then (`RequestBox`), so nothing falls between two segments; `overlap`:
    /// the one before it heard that too.
    private func startSegment(gen: Int, from: Double? = nil, overlap: Bool = false) {
        guard let recognizer, gen == generation else { return }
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
        let begins = box.set(r, from: from)
        request = r
        old?.endAudio()
        segment += 1
        segments.append("")
        slot[segment] = segments.count - 1
        segmentStartedAt = Self.now()
        if overlap { overlaps.insert(segment) }
        let seg = segment, segStart = (ear.firstAt ?? segmentStartedAt) + begins
        let task = recognizer.recognitionTask(with: r) { [weak self] result, error in
            let text = result?.bestTranscription.formattedString
            let spokenEnd = result?.bestTranscription.segments.last.map { $0.timestamp + $0.duration } ?? 0
            let ended = (result?.isFinal ?? false) || error != nil
            Task { @MainActor [weak self] in
                guard let self, self.generation == gen, let at = self.slot[seg] else { return }
                if let text, !text.isEmpty {
                    // a revision replaces the segment's text; a new utterance gets a slot right after it (#378), in spoken order (#1315)
                    DictationText.place(text, segment: seg, segments: &self.segments, slots: &self.slot)
                    self.partial = DictationText.join(self.segments, overlapped: Set(self.overlaps.compactMap { o in
                        self.slot[o].map { at in (self.slot.values.filter { $0 < at }.max() ?? -1) + 1 } }))
                    if spokenEnd > 0 { self.spokenIn[seg] = begins + spokenEnd }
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
                    let restart: Double? = seg > 0 && !self.answered.contains(seg) ? now - self.segmentStartedAt : nil
                    self.answered.insert(seg)
                    self.heard = DictationHeard(at: now, spokenEnd: spoken, restart: restart)
                }
                guard ended else { return }
                self.unsettled.remove(seg)
                // A tapped Stop (`finish`) was waiting for this, the last segment's final result (and the one before's): done.
                if self.audio == nil { if self.unsettled.isEmpty { self.stop() }; return }
                guard seg == self.segment else { return }
                // The current segment ended on its own (time limit, a pause): keep listening in a new one, which first hears what was
                // said since this one's last word (to-do #2728: a word said while it ended was heard by neither).
                // A recognizer that keeps ending at once with nothing heard is broken; give up after three.
                // (A quiet pause that ends a segment later is normal; the silence timeout covers that.)
                self.segmentEnds += 1
                if text?.isEmpty ?? true, self.segments[self.slot[seg] ?? at].isEmpty, Self.now() - self.segmentStartedAt < 1.0 { self.emptyEnds += 1 }
                if self.emptyEnds >= 3 { self.say(DictationMissed.engine); self.stop() }
                else {
                    let silent = self.segments[self.slot[seg] ?? at].isEmpty
                    if let end = self.spokenIn[seg] { self.startSegment(gen: gen, from: end + 0.1) }
                    else if silent { self.startSegment(gen: gen, from: begins) }
                    else { self.startSegment(gen: gen, from: self.box.position - Self.overlapSeconds, overlap: true) }   // no times: the last second again
                }
            }
        }
        unsettled.insert(seg)
        tasks.append(task)
        if tasks.count > 4 { tasks.removeFirst() }
    }

    /// Story #281: the live engine. One session for the whole dictation: every result (volatile while the words are said, final
    /// once the engine settles them) sets `partial` at once; no segments, so no restart after a pause.
    private func startLive(_ s: LiveFeed, gen: Int) {
        live = s
        let begins = box.set(sink: { s.append($0) })
        let audioStart = (ear.firstAt ?? Self.now()) + begins, results = s.results()
        let first = liveDeaths == 0
        liveReader = Task { @MainActor [weak self] in
            var failed = false
            do {
                for try await r in results {
                    guard let self, self.generation == gen else { return }
                    let now = Self.now()
                    if r.final, first, !self.startMissed, self.liveText.done.isEmpty, let at = r.start, at < DictationMissed.startSeconds,
                       r.text.contains(where: \.isLetter) {   // he was already talking when the microphone came on
                        self.startMissed = true
                        self.say(DictationMissed.start)
                    }
                    let shown = self.liveText.take(r.text, final: r.final, start: r.start, end: r.end)
                    guard !shown.isEmpty, shown != self.partial else { continue }
                    self.partial = shown
                    self.lastPartialAt = now
                    var spoken: Double?
                    if let end = r.end, audioStart + end > self.lastSpoken + 0.01 {
                        spoken = audioStart + end
                        self.lastSpoken = spoken!
                        self.liveEnd = begins + end
                        self.worstLag = max(self.worstLag, now - spoken!)
                    }
                    self.heard = DictationHeard(at: now, spokenEnd: spoken)
                }
            } catch {
                failed = true
                Self.log.error("live dictation results ended: \(String(describing: error), privacy: .public)")
            }
            guard let self, self.generation == gen else { return }
            // To-do #2728: the engine stopped while he talks: another one goes on where this one's words end
            if self.audio != nil {
                self.liveDeaths += 1
                self.connected = false
                self.live = nil
                self.liveText.settle()
                self.box.hold(from: self.liveEnd)
                self.say(DictationMissed.engine)
                self.connect(gen)
                return
            }
            // the results end after a Stop's last words (or on an error): done either way
            if failed { self.say(DictationMissed.end) }
            self.stop()
        }
    }

    /// A tapped Stop: the mic button turns off at once; the microphone hears `tailSeconds` more (to-do #2728: the last word was cut),
    /// then the engine gets a short, bounded time for its last (corrected) words. Callbacks of this generation still land meanwhile.
    public override func finish() {
        guard state == .listening else { stop(); audioEnded(); return }
        watcher?.cancel(); watcher = nil
        finishing = true
        state = .idle
        let gen = generation
        Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(Self.tailSeconds * 1_000_000_000))
            guard let self, self.generation == gen else { return }
            self.audio?.stopDictationAudio(); self.audio = nil
            self.clip = self.recorder.take()
            self.audioEnded()
            if self.connected { self.endInput() }   // else `connect` does it: the engine is still on its way (at most `liveStartSeconds`)
        }
    }

    /// No more sound comes: the engine settles its last words.
    private func endInput() {
        guard finishing else { return }
        if let live {
            box.set(nil)
            waitForLastWords(Self.lastWordsLimit)
            Task { await live.finish() }
        } else {
            box.set(nil)
            request?.endAudio(); request = nil
            waitForLastWords(Self.finishSeconds)
        }
    }

    /// `finishing` until the last words are in (their reader calls `stop`), at most `seconds` after the newest ones, and at most
    /// `finishMost` in all (an engine that started late still has sound to go through).
    static let finishMost = 6.0
    func waitForLastWords(_ seconds: Double) {
        let gen = generation, asked = Self.now()
        finishing = true
        state = .idle
        Task { [weak self] in
            while true {
                try? await Task.sleep(nanoseconds: 100_000_000)
                guard let self, self.generation == gen else { return }
                let now = Self.now()
                guard now - max(asked, self.lastPartialAt ?? 0) >= seconds || now - asked >= Self.finishMost else { continue }
                if self.live != nil { self.say(DictationMissed.end) }
                self.stop(); return
            }
        }
    }

    /// Idempotent. The text heard so far is kept.
    public override func stop() {
        if tasks.count > 0 || live != nil {
            Self.log.info("dictation ended: engine \(self.engine.rawValue, privacy: .public), worst partial lag \(self.worstLag, format: .fixed(precision: 1)) s, segments \(self.segment + 1), hints \(Self.hints)")
        }
        generation += 1
        asking?.cancel(); asking = nil
        connecting = nil
        if starting { starting = false }
        watcher?.cancel(); watcher = nil
        liveReader?.cancel(); liveReader = nil
        live?.cancel(); live = nil
        box.set(nil)
        request?.endAudio(); request = nil
        tasks = []
        if audio != nil { audio?.stopDictationAudio(); audio = nil; clip = recorder.take() }
        if state == .listening { state = .idle }
        if finishing { finishing = false }
    }

    public override func prepare(modelWords: [String], pronunciations: [DictationPronunciation]) {
        names = modelWords
        CustomModel.prepare(host: modelWords, pronunciations: DictationOwnWords.kept().pronunciations + pronunciations)
        if #available(iOS 26, macOS 26, *) { LiveSession.prepareModel() }
    }

    public override func takeClip() -> DictationClip? { defer { clip = nil }; return clip }
}

extension SFSpeechRecognizer: OnDeviceRecognizing {}

/// To-do #2728: what the line under the box says when some of what he said may not be in the text.
enum DictationMissed {
    static let start = "Your first word may be missing. Wait until the button says Stop, then talk."
    static let gap = "The microphone was off for a moment. A few words may be missing."
    static let stopped = "The microphone stopped. Your last words may be missing."
    static let engine = "Speech recognition started again. A few words may be missing."
    static let end = "Your last words may be missing."
    /// Speech that begins this soon after the microphone came on had begun before it.
    static let startSeconds = 0.08
}
