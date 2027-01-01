import SwiftUI

/// The look of every drop-down of the chat: the web board's own menus (board.css `.pick-panel`) and the menus of the apps this
/// chat is part of. A raised navy panel, one thin line round it, a big soft shadow, mono 13 letters, rows a finger high. Fixed
/// colours: a menu is dark in every app, as the board's is. Nothing here is a system menu, so no iPadOS update changes it.
enum ChatMenuLook {
    static let fill = Color(red: 0x1C / 255.0, green: 0x23 / 255.0, blue: 0x40 / 255.0)        // --panel2
    static let line = Color(red: 0x24 / 255.0, green: 0x2C / 255.0, blue: 0x48 / 255.0)        // --grid
    static let pressed = Color(red: 0x16 / 255.0, green: 0x1C / 255.0, blue: 0x30 / 255.0)     // --panel, the board's .pick-row:active
    static let text = Color(red: 0xC7 / 255.0, green: 0xD0 / 255.0, blue: 0xE8 / 255.0)        // --text
    static let quiet = Color(red: 0x92 / 255.0, green: 0x9C / 255.0, blue: 0xC2 / 255.0)       // --dim lifted for small letters
    static let off = Color(red: 0x6B / 255.0, green: 0x77 / 255.0, blue: 0xA0 / 255.0)          // --dim: cannot be pressed
    static let check = Color(red: 0x7D / 255.0, green: 0x95 / 255.0, blue: 0xF0 / 255.0)       // --accent-text
    static let lit = Color(red: 0x5B / 255.0, green: 0x78 / 255.0, blue: 0xE8 / 255.0)         // --accent
    /// The style guide's `bad`, a little lighter: `bad` itself is 4.4:1 on this panel, under the 4.5 small letters need.
    static let danger = Color(red: 0xE6 / 255.0, green: 0x67 / 255.0, blue: 0x67 / 255.0)
    static let radius: CGFloat = 10, rowRadius: CGFloat = 6, padding: CGFloat = 6
    static let rowHeight: CGFloat = 44
    static let letters: CGFloat = 13, minWidth: CGFloat = 190, maxWidth: CGFloat = 420
    static let checkWidth: CGFloat = 22, iconWidth: CGFloat = 26, indent: CGFloat = 16

    /// Beside the letters: more of it for larger ones.
    static func side(_ scale: CGFloat) -> CGFloat { 10 * max(1, 1 + (scale - 1) * 0.6) }
    /// A strip's button.
    static func strip(_ scale: CGFloat) -> CGFloat { max(rowHeight, 36 * scale) }

    static func font(_ size: CGFloat, _ scale: CGFloat, weight: Font.Weight = .regular) -> Font { .system(size: size * scale, weight: weight, design: .monospaced) }

    static func width(of s: String, size: CGFloat) -> CGFloat {
        #if canImport(UIKit)
        let f = UIFont.monospacedSystemFont(ofSize: size, weight: .regular)
        #else
        let f = NSFont.monospacedSystemFont(ofSize: size, weight: .regular)
        #endif
        return s.split(separator: "\n").map { ceil((String($0) as NSString).size(withAttributes: [.font: f]).width) }.max() ?? 0
    }

    /// As wide as its longest line, within reason; a longer one wraps.
    @MainActor static func width(of lines: [ChatMenuModel.Line], scale: CGFloat, room: CGFloat) -> CGFloat {
        let widest = lines.map { l -> CGFloat in
            let it = l.item
            var w = side(scale) * 2 + l.lead * scale
            switch it.kind {
            case .divider: return 0
            case .strip: return w + CGFloat(it.children.count) * strip(scale)
            default: break
            }
            if l.checkColumn { w += checkWidth * scale }
            if l.iconColumn { w += iconWidth * scale }
            if it.kind == .submenu { w += l.iconColumn ? 12 + 12 * scale : 18 * scale }   // the triangle, and its gap when it stands at the end
            return w + width(of: it.title, size: letters * scale) + 2
        }.max() ?? 0
        return min(max(widest + padding * 2, minWidth), maxWidth * max(1, scale), room)
    }
}

extension View {
    /// The panel a menu is drawn on.
    func chatMenuSurface() -> some View {
        background(ChatMenuLook.fill, in: RoundedRectangle(cornerRadius: ChatMenuLook.radius))
            .overlay(RoundedRectangle(cornerRadius: ChatMenuLook.radius).strokeBorder(ChatMenuLook.line, lineWidth: 1).allowsHitTesting(false))
            .shadow(color: .black.opacity(0.55), radius: 17, y: 10)
    }
}

private struct ScrollSpot: Equatable { var top: CGFloat = 0, height: CGFloat = 0 }

/// The menu itself. `scale`: the reader's text size (1 = Large, the system's default).
struct ChatMenuPanel: View {
    @ObservedObject var model: ChatMenuModel
    let scale: CGFloat
    let maxHeight: CGFloat
    var onHeight: (CGFloat) -> Void = { _ in }
    @State private var spot = ScrollSpot()

    private var inner: CGFloat { max(0, maxHeight - ChatMenuLook.padding * 2) }
    private var height: CGFloat { spot.height == 0 ? inner : min(spot.height, inner) }
    private var scrolls: Bool { spot.height > inner + 1 }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(model.lines) { ChatMenuLine(line: $0, model: model, scale: scale).id($0.id) }
                }
                .onGeometryChange(for: ScrollSpot.self) { ScrollSpot(top: -$0.frame(in: .named("chatMenu")).minY, height: $0.size.height) } action: {
                    let grew = $0.height != spot.height
                    spot = $0
                    if grew { onHeight($0.height + ChatMenuLook.padding * 2) }
                }
            }
            .coordinateSpace(name: "chatMenu")
            .scrollDisabled(!scrolls)
            .scrollIndicators(scrolls ? .visible : .hidden)
            .scrollIndicatorsFlash(onAppear: true)
            .onAppear { if let r = model.reveal { DispatchQueue.main.async { if scrolls { proxy.scrollTo(r, anchor: .center) } } } }
            .onChange(of: model.reveal) { _, r in if let r { DispatchQueue.main.async { proxy.scrollTo(r) } } }
        }
        .frame(height: height)
        .overlay(alignment: .top) { more("chevron.up", .top, scrolls && spot.top > 4) }
        .overlay(alignment: .bottom) { more("chevron.down", .bottom, scrolls && spot.top + height < spot.height - 4) }
        .padding(ChatMenuLook.padding)
        .chatMenuSurface()
        .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { model.panelFrame = $0 }
    }

    /// There is more this way.
    private func more(_ symbol: String, _ edge: VerticalEdge, _ on: Bool) -> some View {
        Image(systemName: symbol).font(.system(size: 11, weight: .bold)).foregroundStyle(ChatMenuLook.quiet)
            .frame(maxWidth: .infinity).frame(height: 30, alignment: edge == .top ? .top : .bottom)
            .background(LinearGradient(colors: [ChatMenuLook.fill, ChatMenuLook.fill.opacity(0)],
                                       startPoint: edge == .top ? .top : .bottom, endPoint: edge == .top ? .bottom : .top))
            .opacity(on ? 1 : 0).allowsHitTesting(false).accessibilityHidden(true)
    }
}

private struct ChatMenuLine: View {
    let line: ChatMenuModel.Line
    @ObservedObject var model: ChatMenuModel
    let scale: CGFloat
    private typealias Look = ChatMenuLook

    var body: some View {
        let it = line.item
        switch it.kind {
        case .divider:
            Rectangle().fill(Look.line).frame(height: 1).padding(.horizontal, 6).padding(.vertical, 4).accessibilityHidden(true)
        case .strip:
            HStack(spacing: 0) {
                ForEach(it.children.indices, id: \.self) { i in
                    let b = it.children[i]
                    tap("\(line.id).\(i)", b, chosen: b.checked == true) {
                        Text(b.title).font(.system(size: 20 * min(scale, 2)))
                            .frame(maxWidth: .infinity, minHeight: Look.strip(scale)).contentShape(Rectangle())
                    }
                }
            }
        case .row, .submenu:
            tap(line.id, it) { row(it) }.accessibilityValue(it.kind == .submenu ? (model.open.contains(line.id) ? "expanded" : "collapsed") : "")
        }
    }

    /// One thing to press: a row, or a button of a strip.
    private func tap(_ id: String, _ it: ChatMenuItem, chosen: Bool = false, @ViewBuilder face: () -> some View) -> some View {
        Button { model.pick(id) } label: { face() }
            .buttonStyle(RowStyle(lit: model.lit == id ? model.litBy : nil, chosen: chosen))
            .disabled(it.isDisabled)
            .onGeometryChange(for: CGRect.self) { $0.frame(in: .global) } action: { model.frames[id] = $0 }
            .onDisappear { model.frames[id] = nil }
            .accessibilityLabel(it.spoken ?? it.title)
            .accessibilityAddTraits(it.checked == true ? .isSelected : [])
            .accessibilityIdentifier(it.id ?? "menu.\(it.spoken ?? it.title)")
    }

    private func row(_ it: ChatMenuItem) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 0) {
            if line.checkColumn {
                Text(it.checked == true ? "\u{2713}" : "").font(Look.font(16, scale, weight: .bold)).foregroundStyle(Look.check).frame(width: Look.checkWidth * scale, alignment: .leading)
            }
            if it.kind == .submenu, !line.iconColumn { Text(model.open.contains(line.id) ? "\u{25BE}" : "\u{25B8}").frame(width: 18 * scale, alignment: .leading) }
            if line.iconColumn {
                Group {   // over an empty letter: every symbol stands on the middle of the words, and none makes its row taller
                    if let s = it.systemImage { Text(" ").overlay { Image(systemName: s).font(.system(size: 14 * scale)).fixedSize() } }
                    else { Text(it.checked == true && !line.checkColumn ? "\u{2713}" : "").font(Look.font(16, scale, weight: .bold)).foregroundStyle(Look.check) }
                }
                    .frame(width: Look.iconWidth * scale, alignment: .leading)
            }
            Text(it.title).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            if it.kind == .submenu, line.iconColumn { Text(model.open.contains(line.id) ? "\u{25BE}" : "\u{25B8}").foregroundStyle(Look.quiet).padding(.leading, 12) }   // icons keep their column
        }
        .font(Look.font(Look.letters, scale))
        .foregroundStyle(it.isDisabled ? Look.off : it.isDestructive ? Look.danger : Look.text)
        .padding(.horizontal, Look.side(scale)).padding(.vertical, 8).padding(.leading, line.lead * scale)
        .frame(maxWidth: .infinity, minHeight: Look.rowHeight, alignment: .leading)
        .contentShape(Rectangle())
    }

    /// Pressed: the board's darker row. A strip's button that is set: a thin blue line. Under the pointer or a dragging finger: blue. From the keyboard: blue with the board's focus ring.
    private struct RowStyle: ButtonStyle {
        let lit: ChatMenuModel.Source?
        var chosen = false
        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .background(configuration.isPressed ? Look.pressed : lit != nil ? Look.lit.opacity(0.30) : .clear, in: RoundedRectangle(cornerRadius: Look.rowRadius))
                .overlay { if chosen { RoundedRectangle(cornerRadius: Look.rowRadius).strokeBorder(Look.check, lineWidth: 1) } }
                .overlay { if lit == .keyboard { RoundedRectangle(cornerRadius: Look.rowRadius).strokeBorder(Look.lit, lineWidth: 2) } }
        }
    }
}

/// The whole window while a menu is up: the menu in its place, and everything beside it, which only closes it.
struct ChatMenuLayer: View {
    @ObservedObject var model: ChatMenuModel
    let button: CGRect
    /// Around what is held, when no button says what the menu is about (`button` is then not read).
    var ring: CGRect?
    var finger: CGPoint?
    var trailing = false
    let bounds: CGRect
    let scale: CGFloat
    @State private var height: CGFloat = 0
    @State private var shown = false
    @State private var width: CGFloat = 0
    @State private var side: Bool?
    @Environment(\.accessibilityReduceMotion) private var still

    var body: some View {
        let w = max(width, ChatMenuLook.width(of: model.lines, scale: scale, room: bounds.width))
        let size = CGSize(width: w, height: height == 0 ? 200 : height)
        let anchor = ring.map { ChatMenuPlacement.anchor(ring: $0, finger: finger, size: size, in: bounds) } ?? button
        let f = ChatMenuPlacement.frame(anchor: anchor, size: size, in: bounds, stay: side, trailing: trailing)
        let up = f.midY < anchor.midY
        ZStack(alignment: .topLeading) {
            Color.black.opacity(0.001).contentShape(Rectangle())
                .gesture(DragGesture(minimumDistance: 0).onChanged { _ in model.close() })   // the finger going down is enough, as with the board's
                .accessibilityHidden(true)
            if let ring { HeldMark(held: ring).opacity(shown ? 1 : 0).allowsHitTesting(false).accessibilityHidden(true) }
            ChatMenuPanel(model: model, scale: scale, maxHeight: height == 0 ? bounds.height : f.height) { height = $0 }
                .frame(width: f.width)
                .scaleEffect(shown || still ? 1 : 0.97, anchor: up ? .bottomLeading : .topLeading)
                .opacity(shown && height > 0 ? 1 : 0)
                .offset(x: f.minX, y: f.minY)
                .accessibilityElement(children: .contain).accessibilityIdentifier("chat-menu")
            // for VoiceOver and switches: the way out, in the largest free strip beside the menu (over the menu it would hide the rows)
            let free = ChatMenuPlacement.free(beside: f, in: bounds)
            Color.clear.frame(width: free.width, height: free.height).allowsHitTesting(false)
                .accessibilityElement().accessibilityLabel("Close the menu").accessibilityAddTraits(.isButton)
                .accessibilityAction { model.close() }.accessibilityIdentifier("menu-close").accessibilitySortPriority(-1)
                .offset(x: free.minX, y: free.minY)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .ignoresSafeArea()
        .onAppear { width = w }
        .onChange(of: w) { _, n in width = max(width, n) }   // unfolding may widen it; folding never makes it jump
        .onChange(of: height > 0) { _, on in if on { side = f.minY >= anchor.maxY ? true : f.maxY <= anchor.minY ? false : nil; withAnimation(.easeOut(duration: still ? 0.05 : 0.12)) { shown = true } } }
        .accessibilityAction(.escape) { model.close() }
        .environment(\.colorScheme, .dark)
    }
}

/// What a held menu is about: ringed and bright, all else dimmed (the menu itself often lies over the rows beside it).
private struct HeldMark: View {
    let held: CGRect
    var body: some View {
        let hole = RoundedRectangle(cornerRadius: 12)
        ZStack(alignment: .topLeading) {
            Color.black.opacity(0.35).overlay(alignment: .topLeading) { hole.frame(width: held.width, height: held.height).offset(x: held.minX, y: held.minY).blendMode(.destinationOut) }.compositingGroup()
            hole.strokeBorder(ChatMenuLook.lit, lineWidth: 2).frame(width: held.width, height: held.height).offset(x: held.minX, y: held.minY)
        }
    }
}
