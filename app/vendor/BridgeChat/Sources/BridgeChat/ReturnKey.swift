import SwiftUI

/// Which hardware-keyboard keys send from the composer (#1974). `.none` (default): Return types a newline, as on the iPad
/// and iPhone. `.commandReturn`: ⌘Return sends. `.return`: Return sends, ⌘Return too, Shift-Return types a newline (Messages,
/// Slack). The on-screen keyboard's Return is untouched by all three: it is not a hardware key press.
public enum KeyboardSend: Sendable, Equatable { case none, commandReturn, `return` }

/// What a send key press does in the focused text view. Decided here, with no UIKit, so `swift test` on the Mac covers it.
public enum ReturnKeyAction: Sendable, Equatable {
    case commit, send, newline, nothing

    /// `composing`: an input method holds marked text (Japanese, Chinese, Korean: the underlined word still being picked).
    /// Return there takes the candidate; it must never send the half-written message or type a newline (the key commands
    /// run before the text system, so the input method no longer gets Return by itself). `composerFocused`: the text view
    /// is the composer. `plainReturn`: the press was Return with no modifier, which another text view keeps as its newline.
    public static func of(composing: Bool, composerFocused: Bool, plainReturn: Bool) -> ReturnKeyAction {
        if composing { return .commit }
        if composerFocused { return .send }
        return plainReturn ? .newline : .nothing
    }
}

#if canImport(UIKit)
import UIKit

/// The composer's send keys as UIKit key commands with priority over text input (`wantsPriorityOverSystemBehavior`), on the
/// window's root view controller while the composer is on screen. The Mac build had hidden SwiftUI `.keyboardShortcut(.return)`
/// Buttons, which give the focused text view the plain Return first; it took two or more presses to send there (#1974).
/// The actions live on UITextView, so with any other first responder (Settings' address field) nothing in the chain answers
/// them and the key goes on as usual; with another text view focused, Return is its newline.
struct ReturnKeyCommands: UIViewRepresentable {
    let mode: KeyboardSend
    let active: Bool
    let send: () -> Void

    func makeUIView(context: Context) -> Anchor { Anchor() }
    func updateUIView(_ v: Anchor, context: Context) {
        ReturnKeyRouter.send = send
        ReturnKeyRouter.active = active
        v.wanted = ReturnKeyRouter.commands(mode)
    }
    static func dismantleUIView(_ v: Anchor, coordinator: ()) { v.wanted = [] }

    /// Adds its commands to whatever window it is in, and takes them off again when they are no longer wanted or it leaves.
    final class Anchor: UIView {
        private var installed: [UIKeyCommand] = []
        private weak var host: UIViewController?
        var wanted: [UIKeyCommand] = [] { didSet { sync() } }

        override init(frame: CGRect) { super.init(frame: frame); isUserInteractionEnabled = false; isHidden = true }
        required init?(coder: NSCoder) { fatalError() }
        override func didMoveToWindow() { super.didMoveToWindow(); sync() }

        private func sync() {
            let target = window?.rootViewController
            if let h = host, h !== target || wanted.isEmpty { installed.forEach(h.removeKeyCommand); installed = []; host = nil }
            guard let target, !wanted.isEmpty, installed.isEmpty else { return }
            wanted.forEach(target.addKeyCommand)
            installed = wanted
            host = target
        }
    }
}

@MainActor
enum ReturnKeyRouter {
    static var send: (() -> Void)?
    /// The composer has the focus. Another text view that has it gets Return as the newline it always was.
    static var active = false

    static func commands(_ mode: KeyboardSend) -> [UIKeyCommand] {
        func cmd(_ flags: UIKeyModifierFlags, _ action: Selector, _ input: String = "\r") -> UIKeyCommand {
            let c = UIKeyCommand(input: input, modifierFlags: flags, action: action)
            c.wantsPriorityOverSystemBehavior = true
            return c
        }
        let send = #selector(UITextView.bridgeChatSendKey(_:)), newline = #selector(UITextView.bridgeChatNewlineKey(_:))
        var all: [UIKeyCommand]
        switch mode {
        case .none: return []
        case .commandReturn: all = [cmd(.command, send)]
        case .return: all = [cmd([], send), cmd(.command, send), cmd(.shift, newline)]
        }
        // UI tests: XCUITest on the simulator never delivers Return as a key press (plain, Shift and Command all dropped,
        // measured 2026-12-09), so ⌘J stands in for the send key and ⌘⇧J for Shift-Return. Simulator DEBUG -uitest only.
        if UITestLaunch.active { all += [cmd(.command, send, "j"), cmd([.command, .shift], newline, "j")] }
        return all
    }
}

extension UITextView {
    /// A send key's action, run by the focused text view (the composer's is one).
    @objc func bridgeChatSendKey(_ sender: UIKeyCommand) {
        switch ReturnKeyAction.of(composing: markedTextRange != nil, composerFocused: ReturnKeyRouter.active, plainReturn: sender.modifierFlags.isEmpty && sender.input == "\r") {
        case .commit: unmarkText()
        case .send: ReturnKeyRouter.send?()
        case .newline: if let r = selectedTextRange { replace(r, withText: "\n") }
        case .nothing: break
        }
    }
    /// Shift-Return: the newline the text view no longer gets from Return, typed at the caret. Not `insertText`: SwiftUI's
    /// vertical TextField takes an inserted "\n" from a hardware key as Return and ends editing instead (the box lost the focus).
    @objc func bridgeChatNewlineKey(_ sender: UIKeyCommand) {
        if markedTextRange != nil { unmarkText(); return }   // an input method is composing: the key takes the candidate
        guard let r = selectedTextRange else { return }
        replace(r, withText: "\n")
    }
}
#endif
