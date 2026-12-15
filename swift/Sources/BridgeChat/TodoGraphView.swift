import SwiftUI

/// Accessibility identifiers of the to-do graph (#1980).
public enum TodoGraphID {
    public static let view = "ai.todos.graph.view"
    public static let close = "ai.todos.graph.close"
    public static let counts = "ai.todos.graph.counts"
    public static let showDone = "ai.todos.graph.showDone"
    public static let zoomIn = "ai.todos.graph.zoomIn"
    public static let zoomOut = "ai.todos.graph.zoomOut"
    /// Fit the drawing to the width; its value is the zoom in percent.
    public static let fit = "ai.todos.graph.fit"
    public static let empty = "ai.todos.graph.empty"
    public static let drawing = "ai.todos.graph.drawing"
    /// The "No waits" header over the boxes with no arrow.
    public static let lone = "ai.todos.graph.lone"
    /// A kind chip: "you" (For you, with results), "claude" or "open".
    public static func kind(_ group: String) -> String { "ai.todos.graph.kind.\(group)" }
    /// A box: the bridge's node id ("t52", "a:<agent id>", "c:<change id>").
    public static func node(_ id: String) -> String { "ai.todos.graph.node.\(id)" }
}

/// The To-do panel's Graph (#1980, "at any time I can open up a full dependency graph of my to-do items and Claude to-do
/// items"): every open to-do of every kind, the agents and changes they wait on, and done blockers ticked in the last week,
/// as boxes with arrows from what is waited on to what waits. Ready rows are bright, blocked ones greyed with a dashed edge,
/// done ones faded; an agent or change that will not end by itself is orange. Tap a box: the graph closes on that row (its
/// tab in the To-do panel, its Agents row, its Changes row). Scrolls both ways; pinch or − / + to zoom, the fit button
/// fits the width. Filters: the three kinds and Show done, kept per device.
struct TodoGraphView: View {
    let store: TodosStore
    let wide: Bool
    @State private var scale: CGFloat?
    @State private var pinchFrom: CGFloat?
    @State private var memo = TodoGraphLayoutMemo()
    @Environment(\.bridgeChatTheme) private var theme

    static let zoomRange: ClosedRange<CGFloat> = 0.4...2
    private var graph: TodoGraphStore { store.graph }
    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }
    private var dim: Color { theme.dim ?? .secondary }
    private var assistant: String { theme.assistantName ?? "Claude" }

    var body: some View {
        VStack(spacing: 0) {
            header
            Rectangle().fill(line).frame(height: 1)
            filters
            Rectangle().fill(line).frame(height: 1)
            content
        }
        .foregroundStyle(theme.text ?? .primary)
        .background(theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background))
        .task { await graph.run() }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TodoGraphID.view)
    }

    // MARK: header and filters

    private var counts: String {
        let rows = graph.shown?.nodes.filter { $0.isTodo && !$0.isDone } ?? []
        let blocked = rows.filter(\.isBlocked).count
        return "\(rows.count - blocked) ready \u{b7} \(blocked) blocked"
    }

    private var header: some View {
        HStack(spacing: 6) {
            Image(systemName: "point.3.connected.trianglepath.dotted").font(.system(size: 15, weight: .semibold)).foregroundStyle(dim).accessibilityHidden(true)
            Text("Graph").font(.system(size: 17, weight: .semibold)).lineLimit(1).fixedSize()
            if graph.graph != nil {
                Text(counts).font(.footnote).foregroundStyle(dim).lineLimit(1).minimumScaleFactor(0.8)
                    .accessibilityIdentifier(TodoGraphID.counts)
            }
            Spacer(minLength: 4)
            iconButton("minus.magnifyingglass", "Zoom out", TodoGraphID.zoomOut) { zoom(by: 1 / 1.25) }
            iconButton("plus.magnifyingglass", "Zoom in", TodoGraphID.zoomIn) { zoom(by: 1.25) }
            iconButton("arrow.left.and.right.square", "Fit to width", TodoGraphID.fit) { scale = nil }
                .accessibilityValue("\(Int(((scale ?? lastFit) * 100).rounded())) percent")
            iconButton("xmark", "Close graph", TodoGraphID.close) { graph.isOpen = false }
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 2)
    }

    private func iconButton(_ symbol: String, _ label: String, _ id: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { Image(systemName: symbol).font(.system(size: 15, weight: .semibold)).frame(width: 38, height: 40).contentShape(Rectangle()) }
            .buttonStyle(.borderless)
            .accessibilityLabel(label)
            .accessibilityIdentifier(id)
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                chip("For you", on: graph.shows("you"), id: TodoGraphID.kind("you")) { graph.toggle("you") }
                chip("For \(assistant)", on: graph.shows("claude"), id: TodoGraphID.kind("claude")) { graph.toggle("claude") }
                chip("Open", on: graph.shows("open"), id: TodoGraphID.kind("open")) { graph.toggle("open") }
                Rectangle().fill(line).frame(width: 1, height: 20).padding(.horizontal, 2)
                chip("Show done", on: graph.showDone, id: TodoGraphID.showDone) { graph.showDone.toggle() }
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
        }
    }

    private func chip(_ title: String, on: Bool, id: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) {
            HStack(spacing: 4) {
                Image(systemName: on ? "checkmark" : "circle").font(.system(size: 10, weight: .bold))
                Text(title).font(.footnote.weight(on ? .semibold : .regular)).lineLimit(1).fixedSize()
            }
            .padding(.horizontal, 12).frame(minHeight: 32)
            .background(on ? (theme.button ?? Color.secondary.opacity(0.2)) : Color.clear, in: Capsule())
            .overlay(Capsule().stroke(on ? Color.clear : line, lineWidth: 1))
            .foregroundStyle(on ? (theme.text ?? .primary) : dim)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
        .accessibilityValue(on ? "on" : "off")
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    // MARK: the drawing

    @ViewBuilder private var content: some View {
        if let g = graph.shown, !g.nodes.isEmpty {
            GeometryReader { geo in drawing(g, viewport: geo.size) }
        } else {
            Text(emptyText).font(.footnote).foregroundStyle(dim).padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .accessibilityIdentifier(TodoGraphID.empty)
        }
    }

    private var emptyText: String {
        if graph.unsupported { return "This bridge cannot draw the graph yet (update it on the Mac)." }
        if graph.unreachable && graph.graph == nil { return "The bridge is not answering." }
        if !graph.loaded { return "Loading\u{2026}" }
        if !graph.hasOpen { return "No open to-dos." }
        return "Nothing matches these filters."
    }

    /// The zoom that fits the drawing's width (TodoGraphLayoutMemo.fit); the last one worked out, for the fit button's value
    /// and the zoom buttons' start.
    @State private var lastFit: CGFloat = 1

    private func zoom(by f: CGFloat) {
        let s = (scale ?? lastFit) * f
        scale = min(max(s, Self.zoomRange.lowerBound), Self.zoomRange.upperBound)
    }

    /// Laid out once per (graph, room) at the fit zoom's room (code review of #1980); a zoom only scales it.
    private func drawing(_ g: TodoGraph, viewport: CGSize) -> some View {
        let (l, f) = memo.plan(g, viewport: viewport)
        let s = scale ?? f
        return ScrollView([.horizontal, .vertical]) {
            ZStack(alignment: .topLeading) {
                ForEach(l.tiles.indices, id: \.self) { i in
                    let t = l.tiles[i]
                    Canvas { ctx, _ in
                        ctx.translateBy(x: -t.rect.minX, y: -t.rect.minY)
                        draw(t.lines.map { l.lines[$0] }, in: &ctx)
                    }
                    .frame(width: t.rect.width, height: t.rect.height)
                    .offset(x: t.rect.minX, y: t.rect.minY)
                    .accessibilityHidden(true)
                }
                if let y = l.loneHeaderY {
                    Text("No waits").font(.system(size: 13, weight: .semibold)).foregroundStyle(dim)
                        .frame(height: TodoGraphLayout.loneHeader, alignment: .bottomLeading)
                        .offset(x: TodoGraphLayout.margin, y: y)
                        .accessibilityAddTraits(.isHeader)
                        .accessibilityIdentifier(TodoGraphID.lone)
                }
                ForEach(g.nodes) { n in
                    if let r = l.boxes[n.id] {
                        TodoGraphBox(node: n, kind: kindText(n), title: titleText(n), right: rightText(n)) { open(n) }
                            .frame(width: r.width, height: r.height)
                            .offset(x: r.minX, y: r.minY)
                    }
                }
            }
            .frame(width: l.size.width, height: l.size.height, alignment: .topLeading)
            .scaleEffect(s, anchor: .topLeading)
            .frame(width: l.size.width * s, height: l.size.height * s, alignment: .topLeading)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(TodoGraphID.drawing)
            .onAppear { lastFit = f }
            .onChange(of: f) { _, v in lastFit = v }
        }
        .simultaneousGesture(MagnifyGesture()
            .onChanged { v in
                let from = pinchFrom ?? s
                pinchFrom = from
                scale = min(max(from * v.magnification, Self.zoomRange.lowerBound), Self.zoomRange.upperBound)
            }
            .onEnded { _ in pinchFrom = nil })
    }

    /// The arrows: a curve from the bottom of what is waited on, through its bends, to the top of what waits, with a head.
    /// Done ones faded and dashed; one that will not end by itself orange.
    private func draw(_ lines: [TodoGraphLayout.Line], in ctx: inout GraphicsContext) {
        for ln in lines {
            guard let a = ln.points.first, let b = ln.points.last, ln.points.count >= 2 else { continue }
            var p = Path()
            p.move(to: a)
            var into = CGPoint(x: b.x, y: b.y - 20)
            if ln.back {
                let c1 = CGPoint(x: a.x + TodoGraphLayout.boxW * 0.7, y: a.y + 50), c2 = CGPoint(x: b.x + TodoGraphLayout.boxW * 0.7, y: b.y - 50)
                p.addCurve(to: b, control1: c1, control2: c2)
                into = c2
            } else {
                for i in 1..<ln.points.count {
                    let s = ln.points[i - 1], e = ln.points[i], dy = (e.y - s.y) / 2
                    let c1 = CGPoint(x: s.x, y: s.y + dy), c2 = CGPoint(x: e.x, y: e.y - dy)
                    p.addCurve(to: e, control1: c1, control2: c2)
                    if i == ln.points.count - 1 { into = c2 }
                }
            }
            let color: Color = ln.problem ? .orange : ln.done ? dim.opacity(0.45) : dim.opacity(0.9)
            ctx.stroke(p, with: .color(color), style: StrokeStyle(lineWidth: ln.problem ? 2 : 1.5, lineCap: .round, dash: ln.done ? [5, 4] : []))
            let dx = b.x - into.x, dy = b.y - into.y, len = max(0.001, (dx * dx + dy * dy).squareRoot())
            let u = CGPoint(x: dx / len, y: dy / len), nrm = CGPoint(x: -u.y, y: u.x)
            var head = Path()
            head.move(to: b)
            head.addLine(to: CGPoint(x: b.x - u.x * 10 + nrm.x * 5, y: b.y - u.y * 10 + nrm.y * 5))
            head.addLine(to: CGPoint(x: b.x - u.x * 10 - nrm.x * 5, y: b.y - u.y * 10 - nrm.y * 5))
            head.closeSubpath()
            ctx.fill(head, with: .color(color))
        }
    }

    // MARK: words

    private func kindText(_ n: TodoGraphNode) -> String {
        if n.isTodo {
            switch n.kind { case "for-claude": return "For \(assistant)"; case "open": return "Open"; case "result": return "Result"; default: return "For you" }
        }
        if n.isAgent { return "Agent" }
        if n.isChange { return store.changes?.one ?? "Change" }
        return n.type.prefix(1).uppercased() + n.type.dropFirst()
    }
    private func titleText(_ n: TodoGraphNode) -> String {
        if n.isTodo { return n.title ?? "" }
        if n.isChange, let id = n.change, let c = store.changes?.row(id), !c.title.isEmpty { return c.title }
        if n.isChange { return "Waiting for the merge" }
        return n.label ?? n.id
    }
    private func rightText(_ n: TodoGraphNode) -> String {
        if let t = n.todo { return "#\(t)" }
        if n.isAgent { return n.problem ?? n.status ?? "" }
        if n.isChange { return (n.label ?? "") + (n.problem.map { " \u{b7} " + $0 } ?? "") }
        return n.problem ?? ""
    }

    // MARK: taps

    /// A box: the graph closes on that row. A to-do opens in the To-do panel (its tab, open, scrolled to); an agent opens
    /// its Agents row, a change its Changes row, unfolding "Merged and closed" for an ended one (on a phone the to-do sheet
    /// goes first, as the chips do). A box with nowhere to go (a wait kind this build does not know, a change while the
    /// bridge holds none, an agent with no Agents panel) leaves the graph open (code review of #1980).
    private func open(_ n: TodoGraphNode) {
        guard let target = Self.target(n, store: store) else { return }
        graph.isOpen = false
        switch target {
        case .todo(let id):
            store.reveal(id)
        case .agent(let a):
            guard let show = store.onShowAgent else { return }
            if wide { DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { show(a) }; return }
            store.isOpen = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { show(a) }
        case .change(let id):
            guard let c = store.changes else { return }
            c.reveal(id)
            if wide { store.isOpen = true; return }
            store.isOpen = false
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.9) { c.isOpen = true }
        }
    }

    /// Where a tap on a box goes; nil: nowhere (the graph stays).
    static func target(_ n: TodoGraphNode, store: TodosStore) -> TodoGraphTarget? {
        if n.isTodo, let id = n.todo { return .todo(id) }
        if n.isAgent, let a = n.agent, store.onShowAgent != nil { return .agent(a) }
        if n.isChange, let id = n.change, let c = store.changes, c.available { return .change(id) }
        return nil
    }
}

/// Where a tapped graph box leads (TodoGraphView.target).
enum TodoGraphTarget: Equatable { case todo(Int), agent(String), change(String) }

/// One box: the kind and the id (or an agent's state) on top, the title under it in two lines. Ready: bright with the accent
/// edge; blocked: greyed with a dashed edge; done: faded with a check; a problem: an orange edge.
struct TodoGraphBox: View {
    let node: TodoGraphNode
    let kind: String
    let title: String
    let right: String
    let tap: () -> Void
    @Environment(\.bridgeChatTheme) private var theme

    private var dim: Color { theme.dim ?? .secondary }
    private var problem: Bool { node.problem != nil }
    private var symbol: String {
        if problem { return "exclamationmark.triangle.fill" }
        if node.isAgent { return "person.crop.circle.badge.clock" }
        if node.isChange { return "arrow.triangle.branch" }
        if !node.isTodo { return "square.dashed" }
        if node.isDone { return "checkmark.circle.fill" }
        if node.isBlocked { return "hourglass" }
        return "circle"
    }
    private var edge: Color {
        if problem { return .orange }
        if node.isTodo && !node.isBlocked && !node.isDone { return theme.accent ?? .accentColor }
        return theme.border ?? Color.secondary.opacity(0.5)
    }
    private var fill: Color {
        if node.isTodo && !node.isBlocked && !node.isDone { return (theme.accent ?? .accentColor).opacity(0.12) }
        if problem { return Color.orange.opacity(0.12) }
        return theme.button ?? Color.secondary.opacity(0.12)
    }
    private var status: String {
        if node.isDone { return "done" }
        if node.isBlocked { return "blocked" }
        if node.isTodo { return "ready" }
        return node.problem ?? node.status ?? ""
    }

    /// Ready to start: bright with the accent edge.
    private var ready: Bool { node.isTodo && !node.isBlocked && !node.isDone }
    private var symbolColor: Color {
        if problem { return Color.orange }
        if ready { return theme.accent ?? .accentColor }
        return dim
    }
    private var backdrop: AnyShapeStyle { theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background) }
    private var stroke: StrokeStyle {
        let width: CGFloat = problem || ready ? 1.5 : 1
        let dash: [CGFloat] = node.isBlocked ? [4, 3] : []
        return StrokeStyle(lineWidth: width, dash: dash)
    }
    private var boxOpacity: Double {
        if node.isDone { return 0.45 }
        if node.isBlocked { return 0.62 }
        return 1
    }
    private var label: String {
        let id: String = node.todo.map { " #\($0)" } ?? ""
        return kind + id + ", " + title
    }

    private var header: some View {
        HStack(spacing: 4) {
            Image(systemName: symbol).font(.system(size: 11, weight: .semibold)).foregroundStyle(symbolColor)
            Text(kind).font(.system(size: 11, weight: .semibold)).lineLimit(1)
            Spacer(minLength: 2)
            Text(right).font(.system(size: 11).monospacedDigit()).foregroundStyle(problem ? Color.orange : dim).lineLimit(1)
        }
    }

    private var content: some View {
        VStack(alignment: .leading, spacing: 3) {
            header
            Text(title).font(.system(size: 13)).lineLimit(2).multilineTextAlignment(.leading)
                .strikethrough(node.isDone, color: dim)
                .frame(maxWidth: .infinity, alignment: .leading)
            Spacer(minLength: 0)
        }
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 10)
        return Button(action: tap) {
            content
                .padding(.horizontal, 9).padding(.vertical, 7)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .background(backdrop, in: shape)
                .background(fill, in: shape)
                .overlay(shape.stroke(edge, style: stroke))
                .opacity(boxOpacity)
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(TodoGraphID.node(node.id))
        .accessibilityLabel(label)
        .accessibilityValue(status)
    }
}

/// The To-do panel's Graph button: opens the graph over everything (a full-screen cover on iPhone and iPad, a sheet on a Mac).
/// In the iPad's column (`iconOnly`) the icon alone, so the header's "n for you" keeps its room; the phone's sheet has room
/// for the word.
struct TodoGraphButton: View {
    let store: TodosStore
    var iconOnly = false
    @Environment(\.bridgeChatTheme) private var theme
    var body: some View {
        Button { store.graph.isOpen = true } label: {
            HStack(spacing: 4) {
                Image(systemName: "point.3.connected.trianglepath.dotted").font(.system(size: iconOnly ? 15 : 13, weight: .semibold))
                if !iconOnly { Text("Graph").font(.footnote.weight(.medium)).lineLimit(1).fixedSize() }
            }
            .padding(.horizontal, iconOnly ? 0 : 10).frame(minWidth: iconOnly ? 40 : nil, minHeight: iconOnly ? 40 : 32)
            .overlay { if !iconOnly { Capsule().stroke(theme.border ?? Color.secondary.opacity(0.35), lineWidth: 1) } }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .frame(minHeight: 40)
        .accessibilityIdentifier(TodosID.graph)
        .accessibilityLabel("Graph")
        .accessibilityHint("Shows what waits on what")
    }
}

extension View {
    /// Presents the to-do graph while `store.graph.isOpen` (kept across launches, #441).
    func todoGraphCover(_ store: TodosStore, wide: Bool) -> some View { modifier(TodoGraphCover(store: store, wide: wide)) }
}

extension View {
    /// A phone's sheet (To-do, Agents, MRs) covers the window's Allow/Deny and question cards, so it draws them on top, as
    /// the Graph cover does; nil (the window has none to give, or an on-device-only window) draws nothing.
    func sheetCards(_ cards: AnyView?) -> some View {
        VStack(spacing: 0) { cards; self }.environment(\.todoGraphCards, cards)
    }
}

extension EnvironmentValues {
    /// The Graph is drawn in place by the window (Hide chat, #1988), so the To-do panel puts up no cover or sheet for it.
    @Entry var todoGraphInline = false
    /// The window's Allow/Deny and question cards: a Graph cover shows them on top, so it never hides one (code review of
    /// #1988).
    @Entry var todoGraphCards: AnyView? = nil
}

private struct TodoGraphCover: ViewModifier {
    let store: TodosStore
    let wide: Bool
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.todoGraphInline) private var inline
    @Environment(\.todoGraphCards) private var cards
    func body(content: Content) -> some View {
        let shown = Binding(get: { store.graph.isOpen && !inline }, set: { if !inline { store.graph.isOpen = $0 } })
        #if os(iOS)
        content.fullScreenCover(isPresented: shown) {
            VStack(spacing: 0) { cards; TodoGraphView(store: store, wide: wide) }.environment(\.bridgeChatTheme, theme)
        }
        #else
        content.sheet(isPresented: shown) {
            VStack(spacing: 0) { cards; TodoGraphView(store: store, wide: wide) }.environment(\.bridgeChatTheme, theme).frame(minWidth: 720, minHeight: 540)
        }
        #endif
    }
}
