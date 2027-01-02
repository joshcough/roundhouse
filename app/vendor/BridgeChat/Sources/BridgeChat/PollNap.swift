import Foundation

/// A poll loop's wait until its next look is due. `wake` ends it: something happened after which a look may be due sooner.
/// The loops woke twice a second to see whether it was time (to-do #3995).
@MainActor
final class PollNap {
    private var naps: [Int: Task<Void, Never>] = [:], n = 0
    /// While nobody sees the app: coming back wakes the loop, this is only for a host that does not say so.
    static let away: TimeInterval = 5

    func wait(_ seconds: TimeInterval) async {
        let t = Task { _ = try? await Task.sleep(nanoseconds: UInt64(max(0.01, seconds) * 1_000_000_000)) }
        n += 1
        let id = n
        naps[id] = t
        await withTaskCancellationHandler { await t.value } onCancel: { t.cancel() }
        naps[id] = nil
    }
    func wake() { for t in naps.values { t.cancel() } }
}
