import Foundation
import SwiftUI

/// The message box's size: normal (4 to 10 lines) or tall (about 60% of the panel). The choice is kept in
/// UserDefaults `aiComposerTall`.
public enum ComposerSize {
    public static let key = "aiComposerTall"
    public static let minLines = 4
    public static let maxLines = 10
    static let tallShare: CGFloat = 0.6
    static let normalListening: CGFloat = 180
    /// The composer's buttons (Speak, Paste, Send/Stop) stop growing here: at accessibility sizes they overflowed a side
    /// panel and pushed Send off the bottom. The words stay readable; the 44pt target is kept.
    public static let buttonCap: DynamicTypeSize = .xxxLarge
    /// The empty box's height in lines: two at accessibility sizes (four such lines filled half a side panel), else four.
    public static func minLines(_ size: DynamicTypeSize) -> Int { size.isAccessibilitySize ? 2 : minLines }

    /// The fixed height of the box while listening or expanded.
    public static func height(tall: Bool, panel: CGFloat) -> CGFloat { tall ? max(200, panel * tallShare) : normalListening }

    public static func isTall(_ defaults: UserDefaults = .standard) -> Bool { defaults.bool(forKey: key) }
    public static func setTall(_ on: Bool, _ defaults: UserDefaults = .standard) { defaults.set(on, forKey: key) }
}

/// Where the empty chat's "Connect your AI" button goes: under the log, above the composer, from the largest standard
/// size up (the greeting fills a side panel's log there and the button at its end was cut by the composer, seen at
/// xxxLarge); at the end of the greeting below that.
public enum ConnectPin {
    public static func pinned(_ size: DynamicTypeSize) -> Bool { size >= .xxxLarge }
}

/// Whether the chat is so low (docked, with the keyboard up) that a banner over it has to be one line.
#if canImport(UIKit)
import UIKit
#endif
/// Puts the on-screen keyboard away, whoever has it: what comes next on the page (an answer, a question, what went wrong) is read, not typed.
@MainActor enum KeysAway {
    static func now() {
        #if os(iOS)
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        #endif
    }
}

enum BannerRoom {
    static func tight(_ panel: CGFloat) -> Bool { panel < 520 }
}
