import Foundation
#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Runs `again` when the device was unlocked and when the app comes to the front, for as long as it is kept: what the
/// keychain refused at a start in the background can be read then (to-do #3588).
final class UnlockWatch {
    #if canImport(UIKit)
    static let names = [UIApplication.protectedDataDidBecomeAvailableNotification, UIApplication.willEnterForegroundNotification, UIApplication.didBecomeActiveNotification]
    #else
    static let names = [NSApplication.didBecomeActiveNotification]
    #endif
    private var tokens: [NSObjectProtocol] = []
    init(_ again: @escaping @MainActor () -> Void) {
        tokens = Self.names.map { NotificationCenter.default.addObserver(forName: $0, object: nil, queue: .main) { _ in MainActor.assumeIsolated { again() } } }
    }
    deinit { for t in tokens { NotificationCenter.default.removeObserver(t) } }
}
