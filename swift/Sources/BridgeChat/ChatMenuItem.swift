import SwiftUI

/// One line of a chat menu, as a value: what it says, how it looks and what it does. Written with `ChatMenuRow`, `ChatMenuChoices`,
/// `ChatMenuStrip`, `ChatSubmenu` and `ChatMenuDivider` inside a `ChatMenu { }`.
struct ChatMenuItem {
    enum Kind { case row, submenu, strip, divider }
    var kind: Kind
    var title = ""
    var systemImage: String?
    /// What VoiceOver says instead of the title (a strip's emoji).
    var spoken: String?
    /// nil = this row has no ✓ to show; its neighbours' ✓ column still indents it.
    var checked: Bool?
    var isDisabled = false
    var isDestructive = false
    var id: String?
    var children: [ChatMenuItem] = []
    var action: () -> Void = {}

    /// Rows a finger, the keyboard and a drag can land on (of a strip: each of its buttons, never the strip).
    var isPickable: Bool { !isDisabled && (kind == .row || kind == .submenu) }
}

/// Anything that can stand in a `ChatMenu { }`.
protocol ChatMenuContent { var menuItems: [ChatMenuItem] { get } }
extension ChatMenuItem: ChatMenuContent { var menuItems: [ChatMenuItem] { [self] } }

@resultBuilder enum ChatMenuBuilder {
    static func buildExpression(_ c: any ChatMenuContent) -> [ChatMenuItem] { c.menuItems }
    static func buildExpression(_ items: [ChatMenuItem]) -> [ChatMenuItem] { items }
    static func buildBlock(_ parts: [ChatMenuItem]...) -> [ChatMenuItem] { parts.flatMap { $0 } }
    static func buildOptional(_ part: [ChatMenuItem]?) -> [ChatMenuItem] { part ?? [] }
    static func buildEither(first: [ChatMenuItem]) -> [ChatMenuItem] { first }
    static func buildEither(second: [ChatMenuItem]) -> [ChatMenuItem] { second }
    static func buildArray(_ parts: [[ChatMenuItem]]) -> [ChatMenuItem] { parts.flatMap { $0 } }
}

/// SwiftUI's `Button` in a menu. `checked` nil = a plain command; true / false = one of a set, with the ✓ column.
struct ChatMenuRow: ChatMenuContent {
    var item: ChatMenuItem
    init(_ title: String, systemImage: String? = nil, role: ButtonRole? = nil, checked: Bool? = nil, action: @escaping () -> Void) {
        item = ChatMenuItem(kind: .row, title: title, systemImage: systemImage, checked: checked, isDestructive: role == .destructive, action: action)
    }
    var menuItems: [ChatMenuItem] { [item] }
    func disabled(_ off: Bool) -> ChatMenuRow { var c = self; c.item.isDisabled = off; return c }
    func accessibilityIdentifier(_ id: String) -> ChatMenuRow { var c = self; c.item.id = id; return c }
}

/// A few small buttons in one line (the tapbacks), as a system menu's palette. ← and → go along it.
struct ChatMenuStrip: ChatMenuContent {
    let menuItems: [ChatMenuItem]
    init(_ buttons: [(title: String, spoken: String, checked: Bool)], pick: @escaping (String) -> Void) {
        menuItems = [ChatMenuItem(kind: .strip, children: buttons.map { b in
            ChatMenuItem(kind: .row, title: b.title, spoken: b.spoken, checked: b.checked, action: { pick(b.title) })
        })]
    }
}

/// SwiftUI's `Picker` in a menu: one row per option, a ✓ at the one that is set.
struct ChatMenuChoices: ChatMenuContent {
    let menuItems: [ChatMenuItem]
    /// `id`: the start of each row's accessibility id, `<id>.<label>`.
    init<V: Hashable>(selection: Binding<V>, options: [(value: V, label: String)], id: String? = nil) {
        menuItems = options.map { o in
            ChatMenuItem(kind: .row, title: o.label, checked: selection.wrappedValue == o.value, id: id.map { "\($0).\(o.label)" },
                              action: { selection.wrappedValue = o.value })
        }
    }
}

/// A menu in the menu: its rows unfold under it (the web's View ▾), so it needs no room beside the menu and no steady hand.
struct ChatSubmenu: ChatMenuContent {
    var item: ChatMenuItem
    init(_ title: String, systemImage: String? = nil, @ChatMenuBuilder content: () -> [ChatMenuItem]) {
        item = ChatMenuItem(kind: .submenu, title: title, systemImage: systemImage, children: content())
    }
    var menuItems: [ChatMenuItem] { [item] }
    func disabled(_ off: Bool) -> ChatSubmenu { var c = self; c.item.isDisabled = off; return c }
    func accessibilityIdentifier(_ id: String) -> ChatSubmenu { var c = self; c.item.id = id; return c }
}

struct ChatMenuDivider: ChatMenuContent {
    init() {}
    var menuItems: [ChatMenuItem] { [ChatMenuItem(kind: .divider)] }
}
