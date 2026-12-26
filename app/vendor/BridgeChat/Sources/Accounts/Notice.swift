import Foundation
#if canImport(UIKit)
import UIKit
#endif

/// Tells the other apps of the team that are open that an account changed, and hears it from them. It says only "changed":
/// each app then reads the shared place itself.
protocol AccountsNotice: AnyObject {
    @MainActor func post()
    @MainActor func listen(_ heard: @escaping @MainActor () -> Void)
}

/// A Darwin notice between apps; also heard when this app comes to the front (a suspended app misses notices).
final class DarwinNotice: AccountsNotice {
    static let name = "shared.accounts.changed"
    private var heard: (@MainActor () -> Void)?
    private var active: NSObjectProtocol?

    func post() { CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), CFNotificationName(Self.name as CFString), nil, nil, true) }

    func listen(_ heard: @escaping @MainActor () -> Void) {
        guard self.heard == nil else { return }
        self.heard = heard
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque(), { _, me, _, _, _ in
            guard let me else { return }
            let notice = Unmanaged<DarwinNotice>.fromOpaque(me).takeUnretainedValue()
            DispatchQueue.main.async { [weak notice] in MainActor.assumeIsolated { notice?.heard?() } }
        }, Self.name as CFString, nil, .deliverImmediately)
        #if canImport(UIKit)
        active = NotificationCenter.default.addObserver(forName: UIApplication.didBecomeActiveNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.heard?() }
        }
        #endif
    }
    deinit {
        CFNotificationCenterRemoveEveryObserver(CFNotificationCenterGetDarwinNotifyCenter(), Unmanaged.passUnretained(self).toOpaque())
        if let active { NotificationCenter.default.removeObserver(active) }
    }
}
