import Foundation
import UIKit
import WidgetKit
import BridgeChat
#if canImport(ActivityKit)
import ActivityKit
#endif

/// Story #325 (docs/plans/2026-12-18-live-activity.md): the app's half of the Lock Screen. It takes each count the bridge
/// sends (a status read while the app is open, or the bridge's background push), saves the widget's numbers and reloads it,
/// and starts, updates and ends the Live Activity itself while the app is open; the bridge updates it by push while the app
/// is closed, to the tokens this hands to the registration (`la`). The two switches live in Settings, This device.
@MainActor
final class LiveActivityHost {
    static let shared = LiveActivityHost()

    // MARK: The switches (Settings, This device)

    static let onKey = "liveActivity"            // the board's pref key, and the UserDefaults key (absent = on)
    static let detailsKey = "lockScreenDetails"  // off by default (AC4)
    let defaults: UserDefaults
    var on: Bool { defaults.object(forKey: Self.onKey) as? Bool ?? true }
    var details: Bool { defaults.bool(forKey: Self.detailsKey) }

    /// This build has the widget extension (only the dev app embeds it: Info key RHWidgets).
    var hasWidgets: Bool { Bundle.main.object(forInfoDictionaryKey: "RHWidgets") as? Bool ?? false }
    /// Live Activities here: an iPhone with the extension (iPadOS runs them too; the plan keeps them to the phone).
    var isPhone: Bool { UIDevice.current.userInterfaceIdiom == .phone }
    var offersActivity: Bool { hasWidgets && isPhone }

    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    // MARK: What the Lock Screen shows

    /// The Live Activity's content now: the names line only with the switch on (AC4).
    static func state(_ a: BridgeActivity, details: Bool, now: Date = Date()) -> WorkState {
        WorkState(working: a.working, waiting: a.waiting, detail: details ? a.detail : nil, at: a.at ?? now.timeIntervalSince1970)
    }
    static func snapshot(_ a: BridgeActivity, details: Bool, now: Date = Date()) -> WorkSnapshot {
        WorkSnapshot(working: a.working, waiting: a.waiting, cards: a.cards, questions: a.questions, forYou: a.forYou,
                     detail: details ? a.detail : nil, at: a.at ?? now.timeIntervalSince1970)
    }

    /// What to do with the activities there are, for these numbers (AC1). `running`: how many are active now; `front`: the
    /// app is in front (only then may it start one).
    enum Step: Equatable { case nothing, start, update, endAll, keepOneUpdate }
    static func step(_ s: WorkState, on: Bool, running: Int, front: Bool) -> Step {
        if !on || !s.live { return running > 0 ? .endAll : .nothing }
        if running == 0 { return front ? .start : .nothing }
        return running > 1 ? .keepOneUpdate : .update
    }

    /// The line under the Live Activity switch (AC2): how it stays right.
    enum Road: Equatable { case push, appOnly(String), offInSettings, off }
    static func road(on: Bool, enabledInSettings: Bool, push: PushStatus?, bridgePush: Bool?) -> Road {
        if !on { return .off }
        if !enabledInSettings { return .offInSettings }
        if push == .deniedInSettings { return .appOnly("To keep it right while Roundhouse is closed, turn on notifications for Roundhouse in iPhone Settings.") }
        if bridgePush == false || push == .notSetUpOnMac { return .appOnly("To keep it right while Roundhouse is closed, your Mac needs Apple notifications set up (Roundhouse docs, Push for permission cards).") }
        if bridgePush == nil { return .appOnly("Your Mac has not said yet whether it can update this while Roundhouse is closed; this changes once Roundhouse reaches it.") }
        return .push
    }
    static func words(_ r: Road) -> String {
        switch r {
        case .push: return "Stays right while Roundhouse is closed: your Mac updates it."
        case .appOnly(let why): return "Updates only while Roundhouse is open. \(why)"
        case .offInSettings: return "Off in iPhone Settings: turn on Live Activities under Roundhouse there."
        case .off: return ""
        }
    }

    // MARK: Running

    private var lastSnapshot: WorkSnapshot?
    private var lastReload = Date.distantPast
    private var lastState: WorkState?
    private var lastActivity: BridgeActivity?
    private(set) var activityToken: String?
    private(set) var startToken: String?
    private var watching = Set<String>()
    private var tokens: [String: String] = [:]   // each activity's push token, by its id
    private var keptID: String?                  // the one activity kept when two run
    private var installed = false

    /// At launch: the status reads and the registration go through here.
    func install() {
        guard !installed, hasWidgets, !ChatAppHost.hostedTests else { return }
        installed = true
        BridgePush.shared.onActivity = { [weak self] a in self?.apply(a) }
        BridgePush.shared.registrationExtra = { [weak self] in self?.registration() }
        lastSnapshot = WorkStore.load()
        #if canImport(ActivityKit)
        watchActivities()
        #endif
    }

    /// The registration's `la`: the switches and the tokens (only the live bridge gets it, BridgePush.post).
    func registration() -> [String: Any]? {
        guard hasWidgets else { return nil }
        var o: [String: Any] = ["on": on && offersActivity, "details": details, "widget": true]
        if on && offersActivity {
            if let t = activityToken { o["token"] = t }
            if let t = startToken { o["start"] = t }
        }
        return o
    }

    /// New numbers from the bridge (a status read, or the background push).
    func apply(_ a: BridgeActivity) {
        lastActivity = a
        let snap = Self.snapshot(a, details: details)
        if !snap.sameNumbers(lastSnapshot) || Date().timeIntervalSince(lastReload) > 300 {
            WorkStore.save(snap)
            lastSnapshot = snap; lastReload = Date()
            WidgetCenter.shared.reloadAllTimelines()
        }
        #if canImport(ActivityKit)
        if offersActivity { Task { await updateActivity(Self.state(a, details: details)) } }
        #endif
    }

    /// A switch moved in Settings: the Lock Screen and the bridge hear at once.
    func switchesChanged() async {
        if let a = lastActivity { apply(a) }
        else {
            #if canImport(ActivityKit)
            if !on { await endAll() }
            #endif
        }
        await BridgePush.shared.registrationChanged()
    }

    /// Settings' rows (iPhone with the extension only).
    func prefs() async -> [BoardSettings.Pref] {
        guard offersActivity else { return [] }
        var enabled = true
        #if canImport(ActivityKit)
        enabled = ActivityAuthorizationInfo().areActivitiesEnabled
        #endif
        let push: PushStatus? = BridgePush.shared.enabled ? await BridgePush.shared.status() : nil
        let road = Self.road(on: on, enabledInSettings: enabled, push: push, bridgePush: BridgePush.shared.bridgePushOn)
        return [
            .init(key: Self.onKey, label: "Live Activity on the Lock Screen",
                  help: "While workers run, the Lock Screen and the Dynamic Island show how many, and how many cards wait on you. It ends when both are zero. The widgets show the same numbers.",
                  on: on, status: Self.words(road), warn: { if case .appOnly = road { return true }; return road == .offInSettings }()),
            .init(key: Self.detailsKey, label: "Show names on the Lock Screen and widgets",
                  help: "Worker names and what a card asks. Off: numbers only.",
                  on: details, status: ""),
        ]
    }

    func set(_ key: String, _ value: Bool) async {
        defaults.set(value, forKey: key)
        await switchesChanged()
    }

    #if canImport(ActivityKit)
    private var front: Bool { UIApplication.shared.applicationState == .active }

    private func updateActivity(_ s: WorkState) async {
        let running = Activity<WorkActivityAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
        let content = ActivityContent(state: s, staleDate: Date().addingTimeInterval(15 * 60))
        switch Self.step(s, on: on, running: running.count, front: front) {
        case .nothing: break
        case .endAll: await endAll()
        case .start:
            do { _ = try Activity.request(attributes: WorkActivityAttributes(), content: content, pushType: .token) }
            catch {
                // no push here (a simulator without APNs, or no aps-environment): an activity the app updates itself
                _ = try? Activity.request(attributes: WorkActivityAttributes(), content: content, pushType: nil)
            }
            lastState = s
        case .update, .keepOneUpdate:
            // at most one (plan review 4): a local start and a push start can race. One survivor, picked the same way every
            // time (code review 2); the bridge gets that one's token, never an ended one's
            let keep = survivor(running)
            for extra in running where extra.id != keep?.id { forget(extra.id); await extra.end(nil, dismissalPolicy: .immediate) }
            if let a = keep, lastState != s || a.content.state != s { await a.update(content); lastState = s }
            await adoptToken()
        }
    }

    private func endAll() async {
        for a in Activity<WorkActivityAttributes>.activities {
            await a.end(ActivityContent(state: a.content.state, staleDate: nil), dismissalPolicy: .immediate)
        }
        lastState = nil
        tokens.removeAll(); keptID = nil
        if activityToken != nil { activityToken = nil; await BridgePush.shared.registrationChanged() }
    }

    private var live: [Activity<WorkActivityAttributes>] {
        Activity<WorkActivityAttributes>.activities.filter { $0.activityState == .active || $0.activityState == .stale }
    }

    /// The one activity kept: the one kept before while it lives, else one whose push token is known, else the newest.
    private func survivor(_ running: [Activity<WorkActivityAttributes>]) -> Activity<WorkActivityAttributes>? {
        if let k = keptID, let a = running.first(where: { $0.id == k }) { return a }
        let a = running.first { tokens[$0.id] != nil } ?? running.last
        keptID = a?.id
        return a
    }

    private func forget(_ id: String) { tokens.removeValue(forKey: id); if keptID == id { keptID = nil } }

    /// The bridge's token is the survivor's (nil until it has one): it never pushes to an ended activity.
    private func adoptToken() async {
        let t = survivor(live).flatMap { tokens[$0.id] }
        if t != activityToken { activityToken = t; await BridgePush.shared.registrationChanged() }
    }

    /// Tokens: every activity's (one the bridge started by push appears only in activityUpdates; iOS wakes the app for it)
    /// and, from iOS 17.2, the push-to-start token.
    private func watchActivities() {
        for a in Activity<WorkActivityAttributes>.activities { watch(a) }
        Task { [weak self] in
            for await a in Activity<WorkActivityAttributes>.activityUpdates { self?.watch(a) }
        }
        if #available(iOS 17.2, *) {
            if let t = Activity<WorkActivityAttributes>.pushToStartToken { startToken = Self.hex(t) }
            Task { [weak self] in
                for await t in Activity<WorkActivityAttributes>.pushToStartTokenUpdates {
                    guard let self else { return }
                    let h = Self.hex(t)
                    if h != self.startToken { self.startToken = h; await BridgePush.shared.registrationChanged() }
                }
            }
        }
    }

    private func watch(_ a: Activity<WorkActivityAttributes>) {
        guard !watching.contains(a.id) else { return }
        watching.insert(a.id)
        Task { [weak self] in
            for await t in a.pushTokenUpdates {
                guard let self else { return }
                self.tokens[a.id] = Self.hex(t)
                await self.adoptToken()
            }
        }
        Task { [weak self] in
            for await st in a.activityStateUpdates where st == .ended || st == .dismissed {
                guard let self else { return }
                self.watching.remove(a.id)
                self.forget(a.id)
                await self.adoptToken()
            }
        }
    }
    #endif

    nonisolated static func hex(_ d: Data) -> String { d.map { String(format: "%02x", $0) }.joined() }

    /// A tap on the widget or the Live Activity (`roundhouse://lane/<slug>`): the lane it names, nil for any other link.
    static func action(_ url: URL) -> ShellRouter.Action? {
        switch WorkLink.from(url) {
        case .work: return .lane("agents")
        case .cards: return .cards
        case .todos: return .lane("todos")
        case nil: return nil
        }
    }
}
