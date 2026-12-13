import SwiftUI
#if canImport(UIKit)
import UIKit
#else
import AppKit
#endif

/// Puts words on the pasteboard. Writing never asks the person anything; the package never reads the pasteboard
/// (Paste is the system PasteButton). This is the one file the lint lets mention the pasteboard type.
enum CopyText {
    static func put(_ text: String) {
        #if canImport(UIKit)
        UIPasteboard.general.string = text
        #else
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}
