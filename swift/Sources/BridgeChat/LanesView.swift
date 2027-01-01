import SwiftUI

/// Accessibility identifiers of the lanes (#2008).
public enum LanesID {
    /// A lane's whole column.
    public static func lane(_ l: Lane) -> String { "ai.lane.\(l.rawValue)" }
    /// The × in a lane's title line.
    public static func hide(_ l: Lane) -> String { "ai.lane.\(l.rawValue).hide" }
    /// The ⋯ menu in a lane's title line, and its items.
    public static func menu(_ l: Lane) -> String { "ai.lane.\(l.rawValue).menu" }
    public static func moveLeft(_ l: Lane) -> String { "ai.lane.\(l.rawValue).left" }
    public static func moveRight(_ l: Lane) -> String { "ai.lane.\(l.rawValue).right" }
    public static func defaultWidth(_ l: Lane) -> String { "ai.lane.\(l.rawValue).default" }
    /// A lane's button in the header (the lane bar); Chat's keeps `BridgeChatID.hideChat`.
    public static func bar(_ l: Lane) -> String { l == .chat ? BridgeChatID.hideChat : "ai.lanebar.\(l.rawValue)" }
    /// The line after a lane (it sets that lane's width); its value is the lane's width in points.
    public static func grip(_ l: Lane) -> String { "ai.grip.\(l.rawValue)" }
    /// Settings → Reset layout.
    public static let reset = "settings.lanesReset"
}

extension Lane {
    var symbol: String {
        switch self {
        case .chat: return "bubble.left.and.bubble.right"
        case .agents: return AgentsButton.symbol
        case .todos: return "checklist"
        case .mrs: return "arrow.triangle.branch"
        }
    }
}

/// A panel's title line in a lanes window draws these in place of its own collapse and close buttons.
struct LaneControlsKey: EnvironmentKey { static let defaultValue: AnyView? = nil }
extension EnvironmentValues {
    var laneControls: AnyView? {
        get { self[LaneControlsKey.self] }
        set { self[LaneControlsKey.self] = newValue }
    }
}

/// The lanes this window has: MRs only while the bridge holds changes (Q11: the home bridge has none, so no MRs lane).
@MainActor func lanesAvailable(_ model: AIWindowModel) -> [Lane] {
    [.chat, .agents, .todos] + (model.changes.available ? [.mrs] : [])
}

/// The end of a lane's title line: ⋯ (Move left, Move right, Default width) and × (not on the only lane on screen). No Wide
/// button (#2025: the grip does it); `Lanes.wide` stays a rule of the shared fixture.
struct LaneControls: View {
    let lanes: LanesStore
    let lane: Lane
    let available: [Lane]

    var body: some View {
        let l = lanes.layout
        HStack(spacing: 0) {
            ChatMenu(trailing: true) {
                ChatMenuRow("Move left", systemImage: "arrow.left") { lanes.move(lane, right: false, available: available) }
                    .disabled(Lanes.move(l, lane, right: false, available: available) == l)
                    .accessibilityIdentifier(LanesID.moveLeft(lane))
                ChatMenuRow("Move right", systemImage: "arrow.right") { lanes.move(lane, right: true, available: available) }
                    .disabled(Lanes.move(l, lane, right: true, available: available) == l)
                    .accessibilityIdentifier(LanesID.moveRight(lane))
                ChatMenuRow("Default width", systemImage: "arrow.uturn.backward") { lanes.resetWidth(lane) }
                    .disabled(l.widths[lane] == nil)
                    .accessibilityIdentifier(LanesID.defaultWidth(lane))
            } label: {
                Image(systemName: "ellipsis").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40).contentShape(Rectangle())
            }
            .accessibilityIdentifier(LanesID.menu(lane))
            .accessibilityLabel("\(lane.title) lane")
            // No × on the only lane shown (something is always on screen), nor when one lane fits (the lane bar is a tab bar then).
            if lanes.cap > 1 && Lanes.hide(l, lane, available: available) != l {
                Button { withAnimation(.easeOut(duration: 0.2)) { lanes.hide(lane, available: available) } } label: {
                    Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40)
                }
                .accessibilityIdentifier(LanesID.hide(lane))
                .accessibilityLabel("Hide \(lane.title.lowercased())")
            }
        }
    }
}

/// The header's lane buttons (the lane bar): one per lane in his order, filled when on screen, outlined when not, each with
/// its count. A tap only SHOWS its lane (un-hides it and gives it the last place when there is no room); hiding is the ×.
/// ⌘\ toggles Chat and ⌘1…⌘4 the lane in that place (Q9).
struct LaneBar: View {
    let model: AIWindowModel
    let available: [Lane]
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        let lanes = model.lanes
        let on = lanes.onScreen(available: available)
        let order = lanes.layout.order.filter { available.contains($0) }
        HStack(spacing: 4) {
            ForEach(order, id: \.self) { l in button(l, on: on.contains(l)) }
        }
        .background { shortcuts(order) }
    }

    private func button(_ l: Lane, on: Bool) -> some View {
        let accent = theme.accent ?? .accentColor
        let hidden = model.lanes.layout.isHidden(l)
        let ink: Color = on ? Color.white : (theme.text ?? .primary)
        let fill: Color = on ? accent : Color.clear
        let edge: Color = on ? Color.clear : (theme.border ?? Color.secondary.opacity(0.5))
        let label: String = l == .chat ? (on ? "Chat" : "Show chat") : l.title
        let value: String = on ? "on screen" : hidden ? "hidden" : "no room"
        return Button { withAnimation(.easeOut(duration: 0.2)) { model.lanes.show(l) } } label: {
            Image(systemName: l.symbol).font(.system(size: 18))
                .frame(width: 40, height: 36)
                .foregroundStyle(ink)
                .background(fill, in: RoundedRectangle(cornerRadius: 8))
                .overlay(RoundedRectangle(cornerRadius: 8).stroke(edge, lineWidth: 1))
                .overlay(alignment: .topTrailing) { badge(l).offset(x: 6, y: -6) }
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(LanesID.bar(l))
        .accessibilityLabel(label)
        .accessibilityValue(value)
    }

    @ViewBuilder private func badge(_ l: Lane) -> some View {
        switch l {
        case .chat:
            let n = model.foldedUnread
            if n > 0 { count(n, color: theme.accent ?? .accentColor).accessibilityIdentifier(BridgeChatID.chatStrip).accessibilityValue("\(n) unread") }
        case .agents: AgentsBadge(store: model.agents)
        case .todos: TodosBadge(store: model.todos)
        case .mrs:
            let n = model.changes.lookCount
            if n > 0 { count(n, color: .orange) }
        }
    }

    private func count(_ n: Int, color: Color) -> some View {
        Text("\(n)").font(.system(size: 10, weight: .bold)).monospacedDigit().foregroundStyle(.white)
            .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
            .background(color, in: Capsule())
    }

    /// The keys, on buttons nobody sees (a shortcut needs a button in the hierarchy).
    private func shortcuts(_ order: [Lane]) -> some View {
        ZStack {
            Button("") { model.lanes.toggle(.chat, available: available) }.keyboardShortcut("\\", modifiers: .command)
            ForEach(1...4, id: \.self) { n in
                Button("") { if let l = model.lanes.lane(at: n, available: available) { model.lanes.toggle(l, available: available) } }
                    .keyboardShortcut(KeyEquivalent(Character(String(n))), modifiers: .command)
            }
        }
        .frame(width: 0, height: 0).opacity(0).accessibilityHidden(true)
    }
}

/// The row of lanes: each lane at its width, the last one taking the rest, a grip between each two. `chat` is the chat
/// lane (the window's own chat stack). The Graph (Q3) takes the place of Agents, To do and MRs; Chat stays if shown.
struct LanesRow<Chat: View>: View {
    let model: AIWindowModel
    let available: [Lane]
    @ViewBuilder let chat: () -> Chat
    /// The layout while a grip is dragged; written to the store once, when the finger lifts.
    @State private var dragging: LanesLayout?
    @Environment(\.bridgeChatTheme) private var theme

    private var graph: Bool { model.todos.graph.isOpen }

    var body: some View {
        let store = model.lanes
        let layout = dragging ?? store.layout
        let lanes = LanesRow.drawn(layout, cap: store.cap, available: available, graph: graph)
        let ws = Lanes.widths(layout, lanes: lanes, width: store.width, grip: LanesStore.grip)
        HStack(spacing: 0) {
            if store.width > 0 {
                ForEach(Array(lanes.enumerated()), id: \.element) { i, l in
                    let last = i == lanes.count - 1
                    // Every lane at its width, the last included (rule 3 sums to the room): a lane taking its content's
                    // ideal width (To do's tab row) pushed the window past the screen on both sides in portrait.
                    lane(l)
                        .frame(width: CGFloat(max(0, ws[i])), alignment: .leading)
                        .frame(maxHeight: .infinity)
                        .clipped()
                    if !last {
                        LaneGrip(lane: l, width: CGFloat(ws[i]),
                                 drag: { dragging = Lanes.drag(store.layout, l, to: $0, lanes: lanes, width: store.width, grip: LanesStore.grip) },
                                 end: { if let d = dragging { store.set(d) }; dragging = nil },
                                 reset: { store.resetWidth(l) })
                            .zIndex(1)   // above the lanes: a lane's content wider than its lane never covers the line
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .animation(.easeOut(duration: 0.2), value: lanes)
        // With the Graph too: opening it in a two-lane window leaves `lanes` as it was (Chat and the Graph's place).
        .onChange(of: LanesPolling(lanes: lanes, graph: graph), initial: true) { _, p in
            model.agents.laneVisible = p.agents
            model.todos.laneVisible = p.todos
        }
        .onChange(of: store.layout) { dragging = nil }   // a hide, a move or a reset wins over a drag that never ended
        .onAppear { store.active = true; model.lanesDrawn() }
        .onDisappear {
            store.active = false
            model.agents.laneVisible = false; model.todos.laneVisible = false
        }
    }

    /// The lanes drawn: with the Graph open, Chat (when shown and there is room for two) and the Graph in `.agents`'s place.
    static func drawn(_ l: LanesLayout, cap: Int, available: [Lane], graph: Bool) -> [Lane] {
        guard graph else { return Lanes.onScreen(l, capacity: cap, available: available) }
        return !l.isHidden(.chat) && cap > 1 ? [.chat, .agents] : [.agents]
    }

    @ViewBuilder private func lane(_ l: Lane) -> some View {
        let controls = AnyView(LaneControls(lanes: model.lanes, lane: l, available: available))
        Group {
            switch l {
            case .chat:
                chat().environment(\.laneControls, controls)
            case .agents where graph:
                TodoGraphView(store: model.todos, wide: true).bridgeChatAgentsTextSize()
            case .agents:
                AgentsPanel(store: model.agents, wide: true).bridgeChatAgentsTextSize()
            case .todos:
                TodosPanel(store: model.todos, wide: true).bridgeChatAgentsTextSize()
            case .mrs:
                ChangesPanel(store: model.changes, wide: true).bridgeChatAgentsTextSize()
            }
        }
        .environment(\.laneControls, controls)
        // The lane's id on a leaf behind it, the lane's size: on the lane itself it would replace the panel's own id
        // (AgentsID.panel, TodoGraphID.view), which tests and VoiceOver reach the panel by.
        .background {
            Color.clear.accessibilityElement().accessibilityLabel("\(l.title) lane")
                .accessibilityIdentifier(graph && l == .agents ? "ai.lane.graph" : LanesID.lane(l))
        }
    }
}

/// Which panels the lanes row draws, for their polling: Agents in its lane; To do in its lane or as the Graph.
struct LanesPolling: Equatable {
    let agents: Bool
    let todos: Bool
    init(lanes: [Lane], graph: Bool) {
        agents = !graph && lanes.contains(.agents)
        todos = graph || lanes.contains(.todos)
    }
}

/// The line between two lanes: 12 pt to touch, a pill on a 1 pt line. Dragging sets the width of the lane on its left;
/// a double tap forgets it; VoiceOver's adjust moves it 24 pt.
struct LaneGrip: View {
    let lane: Lane
    let width: CGFloat
    let drag: (CGFloat) -> Void
    let end: () -> Void
    let reset: () -> Void
    @State private var start: CGFloat?
    /// True while a finger is on the line; the system puts it back to false when the drag ends OR is taken away (a rotation,
    /// the app switcher), which `onEnded` never hears of.
    @GestureState private var held = false
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        ZStack {
            Rectangle().fill(theme.border ?? Color.secondary.opacity(0.35)).frame(width: 1)
            Capsule().fill((theme.dim ?? .secondary).opacity(start == nil ? 0.8 : 1)).frame(width: 4, height: 40)
        }
        .frame(width: LanesStore.grip).frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
            .updating($held) { _, h, _ in h = true }
            .onChanged { g in
                let s = start ?? width
                start = s
                drag(s + g.translation.width)
            }
            .onEnded { g in
                drag((start ?? width) + g.translation.width)   // the last movement: onChanged may not have seen it
                start = nil; end()
            })
        .onChange(of: held) { _, h in if !h && start != nil { start = nil; end() } }   // a drag taken away: what it reached is kept
        .onTapGesture(count: 2) { reset() }
        .accessibilityElement()
        .accessibilityLabel("Resize \(lane.title.lowercased())")
        .accessibilityIdentifier(LanesID.grip(lane))
        .accessibilityValue(String(Int(width)))
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: drag(width + 24); end()
            case .decrement: drag(width - 24); end()
            @unknown default: break
            }
        }
    }
}
