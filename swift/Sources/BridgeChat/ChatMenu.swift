import SwiftUI

/// Finds the button on the screen when it is time to open its menu.
@MainActor final class ChatMenuHandle: ObservableObject {
    #if canImport(UIKit)
    weak var probe: ChatMenuProbe?
    func open() { probe?.open() }
    #else
    @Published var isOpen = false
    func open() { isOpen = true }
    #endif
}

/// A list's row, for a menu held open on a part of it.
@MainActor final class ChatMenuMark: ObservableObject {
    #if canImport(UIKit)
    weak var view: UIView?
    #endif
}
private struct ChatMenuMarkKey: EnvironmentKey { static let defaultValue: ChatMenuMark? = nil }
private extension EnvironmentValues {
    var chatMenuMark: ChatMenuMark? { get { self[ChatMenuMarkKey.self] } set { self[ChatMenuMarkKey.self] = newValue } }
}
private struct MarkedRow: ViewModifier {
    @StateObject private var mark = ChatMenuMark()
    func body(content: Content) -> some View {
        #if canImport(UIKit)
        content.environment(\.chatMenuMark, mark).background { MarkView(mark: mark).accessibilityHidden(true) }
        #else
        content
        #endif
    }
}

#if canImport(UIKit)
private struct MarkView: UIViewRepresentable {
    let mark: ChatMenuMark
    func makeUIView(context: Context) -> UIView { let v = UIView(); v.isUserInteractionEnabled = false; v.backgroundColor = .clear; mark.view = v; return v }
    func updateUIView(_ v: UIView, context: Context) { mark.view = v }
}
private struct ProbeView: UIViewRepresentable {
    let handle: ChatMenuHandle
    let use: ChatMenuProbe.Use
    var trailing = false
    let content: () -> [ChatMenuItem]
    var closed: (() -> Void)?
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var textSize
    @Environment(\.chatMenuMark) private var mark

    func makeUIView(context: Context) -> ChatMenuProbe { let v = ChatMenuProbe(); set(v); return v }
    func updateUIView(_ v: ChatMenuProbe, context: Context) { set(v) }
    private func set(_ v: ChatMenuProbe) { v.use = use; v.content = content; v.active = enabled; v.closed = closed; v.textSize = textSize; v.trailing = trailing; v.mark = mark; handle.probe = v }
}
#endif

private extension View {
    @ViewBuilder func menuProbe(_ handle: ChatMenuHandle, held: Bool, trailing: Bool = false, closed: (() -> Void)? = nil, content: @escaping () -> [ChatMenuItem]) -> some View {
        #if canImport(UIKit)
        overlay { ProbeView(handle: handle, use: held ? .held : .button, trailing: trailing, content: content, closed: closed).accessibilityHidden(true) }
        #else
        modifier(MacMenu(handle: handle, held: held, content: content))
        #endif
    }
}

#if !canImport(UIKit)
/// No app of the chat is built for the Mac itself (they run there as iPad apps, with everything above); this keeps the package
/// whole there: the same panel, in a popover.
private struct MacMenu: ViewModifier {
    @ObservedObject var handle: ChatMenuHandle
    let held: Bool
    let content: () -> [ChatMenuItem]
    func body(content view: Content) -> some View {
        view.overlay { if held { RightClick { if !content().isEmpty { handle.open() } } } }
            .popover(isPresented: $handle.isOpen) { MacPanel(content: content) { action in handle.isOpen = false; action?() } }
    }
    /// Takes the right button only; every other press goes through.
    private struct RightClick: NSViewRepresentable {
        let open: () -> Void
        final class Catcher: NSView {
            var open: () -> Void = {}
            override func hitTest(_ p: NSPoint) -> NSView? { NSApp.currentEvent?.type == .rightMouseDown ? super.hitTest(p) : nil }
            override func rightMouseDown(with event: NSEvent) { open() }
        }
        func makeNSView(context: Context) -> Catcher { let v = Catcher(); v.open = open; return v }
        func updateNSView(_ v: Catcher, context: Context) { v.open = open }
    }
    private struct MacPanel: View {
        @StateObject private var model: ChatMenuModel
        init(content: @escaping () -> [ChatMenuItem], close: @escaping ((() -> Void)?) -> Void) {
            _model = StateObject(wrappedValue: { let m = ChatMenuModel(content: content); m.onClose = close; return m }())
        }
        var body: some View {
            ChatMenuPanel(model: model, scale: 1, maxHeight: 600).frame(width: ChatMenuLook.width(of: model.lines, scale: 1, room: 600))
        }
    }
}
#endif

/// SwiftUI's `Menu`, drawn as the board draws its menus. Its label is a `Button`, so `.buttonStyle`, `.disabled` and the accessibility
/// modifiers work on it. A tap opens it; so does a hold, and then the finger may slide to a row and lift.
struct ChatMenu<Label: View>: View {
    private let content: () -> [ChatMenuItem]
    private let label: Label
    private let trailing: Bool
    @StateObject private var handle = ChatMenuHandle()
    @AccessibilityFocusState private var here: Bool

    /// `trailing`: the button stands at the right end of its column, so the menu hangs from its right side.
    init(trailing: Bool = false, @ChatMenuBuilder content: @escaping () -> [ChatMenuItem], @ViewBuilder label: () -> Label) {
        self.trailing = trailing; self.content = content; self.label = label()
    }

    var body: some View {
        Button { handle.open() } label: { label }
            .accessibilityHint("Opens a menu")
            .accessibilityFocused($here)
            .menuProbe(handle, held: false, trailing: trailing, closed: { here = true }, content: content)
    }
}

private struct HeldMenu: ViewModifier {
    let items: () -> [ChatMenuItem]
    @StateObject private var handle = ChatMenuHandle()
    func body(content: Content) -> some View {
        content.accessibilityAction(named: Text("Open the menu")) { handle.open() }
            .menuProbe(handle, held: true, content: items)
    }
}

extension View {
    /// SwiftUI's `.contextMenu`: a hold or a right-click opens it. No items = nothing opens.
    func chatContextMenu(@ChatMenuBuilder _ items: @escaping () -> [ChatMenuItem]) -> some View { modifier(HeldMenu(items: items)) }
    /// A list's row that opens a menu when a part of it is held: the ring then goes around the whole row, its circle and buttons too.
    func chatMenuRow() -> some View { modifier(MarkedRow()) }
}

/// SwiftUI's `Picker` in its menu style: a box with the value and a ▾. A form's row, the title at the left.
struct ChatMenuPicker<Value: Hashable>: View {
    private let title: String
    @Binding private var selection: Value
    private let options: [(value: Value, label: String)]
    private let id: String
    @StateObject private var handle = ChatMenuHandle()
    @AccessibilityFocusState private var here: Bool
    @Environment(\.isEnabled) private var enabled
    @Environment(\.dynamicTypeSize) private var textSize

    /// `id`: the box's accessibility id; a row of its menu is `<id>.<label>`.
    init(_ title: String, selection: Binding<Value>, options: [(value: Value, label: String)], id: String) {
        self.title = title; _selection = selection; self.options = options; self.id = id
    }

    var body: some View {
        let now = options.first { $0.value == selection }?.label ?? ""
        Button { handle.open() } label: {
            let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
            row {
                Text(title).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
                HStack(spacing: 12) {
                    Text(now).scaledFont(size: 15).lineLimit(1)
                    Image(systemName: "chevron.down").font(.system(size: 10, weight: .semibold)).foregroundStyle(ChatMenuLook.quiet)
                }
                .foregroundStyle(enabled ? ChatMenuLook.text : ChatMenuLook.off)   // the style guide's Disabled: dim words, never only faded
                .padding(.horizontal, 12).frame(minHeight: 36)
                .background(ChatMenuLook.fill, in: RoundedRectangle(cornerRadius: ChatMenuLook.radius))
                .overlay(RoundedRectangle(cornerRadius: ChatMenuLook.radius).strokeBorder(ChatMenuLook.line, lineWidth: 1))
                .menuProbe(handle, held: false, trailing: true, closed: { here = true }) { ChatMenuChoices(selection: $selection, options: options, id: id).menuItems }
                .frame(minHeight: 44)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .ignore).accessibilityAddTraits(.isButton)
        .accessibilityLabel(title).accessibilityValue(now).accessibilityHint("Opens a menu")
        .accessibilityAction { handle.open() }
        .accessibilityFocused($here)
        .accessibilityIdentifier(id)
    }
}
