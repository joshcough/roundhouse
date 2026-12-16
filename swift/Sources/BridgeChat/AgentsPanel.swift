import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Accessibility identifiers of the Agents panel (UI tests find it by these).
public enum AgentsID {
    public static let button = "ai.agents.button"
    public static let badge = "ai.agents.badge"
    public static let panel = "ai.agents.panel"
    public static let rail = "ai.agents.rail"
    public static let close = "ai.agents.close"
    public static let collapse = "ai.agents.collapse"
    /// The column's grip (#1773): drag left or right to set the width; its value is the width in points.
    public static let handle = "ai.agents.handle"
    public static let empty = "ai.agents.empty"
    /// The ⋯ menu's Agents item (a phone's way in).
    public static let menuItem = "ai.agents.menu"
    public static func row(_ id: String) -> String { "ai.agents.row.\(id)" }
    public static func brief(_ id: String) -> String { "ai.agents.brief.\(id)" }
    public static func thread(_ id: String) -> String { "ai.agents.thread.\(id)" }
    public static func report(_ id: String) -> String { "ai.agents.report.\(id)" }
    /// The row's Pause (a running agent) and Resume (a paused one) buttons, and the "pause requested" line (#1586).
    public static func pause(_ id: String) -> String { "ai.agents.pause.\(id)" }
    /// The row's worker tag (Agent, Job, Workflow) and a job's last output lines (the Work panel).
    public static func worker(_ id: String) -> String { "ai.agents.worker.\(id)" }
    public static func tail(_ id: String) -> String { "ai.agents.tail.\(id)" }
    /// A Job or Workflow row's end word on its one line, and a failed one's last output line.
    public static func jobStatus(_ id: String) -> String { "ai.agents.jobstatus.\(id)" }
    public static func failLine(_ id: String) -> String { "ai.agents.failline.\(id)" }
    public static func resume(_ id: String) -> String { "ai.agents.resume.\(id)" }
    public static func pending(_ id: String) -> String { "ai.agents.pending.\(id)" }
    public static let actionError = "ai.agents.actionError"
    /// A row's long-press menu (#1842): Ask about this (quote it above the box), What's going on? (send at once).
    public static let askAbout = "ai.agents.askAbout"
    public static let askNow = "ai.agents.askNow"
    /// The Running and Finished tabs (#1644), the Finished tab's "Show older" button, and a finished row's date and time.
    public static let tabRunning = "ai.agents.tab.running"
    public static let tabFinished = "ai.agents.tab.finished"
    public static let older = "ai.agents.older"
    public static func finishedAt(_ id: String) -> String { "ai.agents.finishedAt.\(id)" }
    /// States (#1702): a group's heading (look, working, idle; install and finished under Finished), a row's sentence, and
    /// the Seen button of a row that needs a look.
    public static func group(_ g: String) -> String { "ai.agents.group.\(g)" }
    /// To-do #932: Now's "Show in Finished" on an agent that just finished.
    public static func justFinished(_ id: String) -> String { "ai.agents.justFinished.open.\(id)" }
    public static let justFinishedMore = "ai.agents.justFinished.all"
    public static func line(_ id: String) -> String { "ai.agents.line.\(id)" }
    public static func seen(_ id: String) -> String { "ai.agents.seen.\(id)" }
    /// A batch job's bar under the row's sentence (#1786).
    public static func progress(_ id: String) -> String { "ai.agents.progress.\(id)" }
    /// A row's pictures (#1653): the strip, and each thumbnail (a tap opens it full size).
    public static func images(_ id: String) -> String { "ai.agents.images.\(id)" }
    public static func image(_ id: String) -> String { "ai.agents.image.\(id)" }
}

/// The icon and colour of a row's kind and tone (#1702). Colour means one thing: green = working by itself, orange = look
/// at this, red = failed, grey = not moving; and never colour alone: every kind has its own icon.
enum AgentLook {
    static func color(_ tone: String, dim: Color) -> Color {
        switch tone {
        case "green": return .green
        case "orange": return .orange
        case "red": return .red
        default: return dim
        }
    }
    private static let names: [String: [String]] = [
        "card": ["hand.raised.fill", "hand.raised"], "prompt": ["keyboard"], "stopped-early": ["exclamationmark.triangle.fill"], "failed": ["xmark.circle.fill"],
        "quiet": ["exclamationmark.triangle.fill"], "working": ["circle.fill"], "waiting": ["hourglass"], "queued": ["clock"],
        "paused": ["pause.circle"], "done": ["checkmark.circle"], "to-install": ["arrow.down.circle"],
        "installed": ["checkmark.circle.fill"], "stopped": ["stop.circle"], "refused": ["nosign"], "long": ["exclamationmark.triangle.fill"],
        "stalled": ["hourglass.badge.exclamationmark", "exclamationmark.triangle.fill"],
        "orphaned": ["exclamationmark.triangle.fill"],   // a wait loop that can never end (to-do #832); its Stop is the board's
    ]
    /// A kind this app draws; any other (a newer bridge's) shows the unknown icon and offers no tap.
    static func known(_ kind: String) -> Bool { names[kind] != nil }
    /// The first name this system draws (not every runtime has every symbol), else a plain circle.
    static func symbol(_ kind: String) -> String {
        for n in names[kind] ?? ["questionmark.circle"] {
            #if canImport(UIKit)
            if UIImage(systemName: n) != nil { return n }
            #else
            return n
            #endif
        }
        return "circle"
    }
}

/// Whether this window is wide (iPad, regular width): the Agents button sits in the header and the panel beside the chat.
/// Compact (iPhone): the header has no room for another button (name, menu, Clear, gear already fill it), so Agents is an
/// item in the ⋯ menu, its badge on the ⋯, and the panel a sheet.
struct AgentsWide<Wide: View, Compact: View>: View {
    @ViewBuilder let wide: () -> Wide
    @ViewBuilder let compact: () -> Compact
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    var body: some View { if sizeClass == .compact { compact() } else { wide() } }
    #else
    var body: some View { wide() }
    #endif
}

/// The count on the Agents button: orange with the rows that need a look when there are any, else the accent colour with
/// the rows that are working (#1702).
struct AgentsBadge: View {
    let store: AgentsStore
    @Environment(\.bridgeChatTheme) private var theme
    var body: some View {
        let look = store.lookCount, n = look > 0 ? look : store.runningCount
        if n > 0 {
            Text("\(n)").font(.system(size: 10, weight: .bold)).monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                .background(look > 0 ? Color.orange : (theme.accent ?? .accentColor), in: Capsule())
                .accessibilityIdentifier(AgentsID.badge)
                .accessibilityValue(look > 0 ? "needs a look" : "working")
        }
    }
}

/// The header's Agents button (#1503): a person in a gear, with the running count on it. Wide windows only.
struct AgentsButton: View {
    let store: AgentsStore

    var body: some View {
        AgentsWide {
            Button { store.toggle() } label: {
                Image(systemName: Self.symbol).font(.system(size: 20))
                    .frame(width: 44, height: 44)
                    .overlay(alignment: .topTrailing) { AgentsBadge(store: store).offset(x: 2, y: 3) }
            }
            .accessibilityIdentifier(AgentsID.button)
            .accessibilityLabel("Work")
            .accessibilityValue(store.isOpen ? "open" : "closed")
        } compact: { EmptyView() }
    }

    /// A person in a gear. Not every runtime draws every name (person.badge.gearshape drew nothing on the iOS 26
    /// simulator), so the first one this system has.
    static let symbol: String = {
        #if canImport(UIKit)
        for n in ["person.badge.gearshape", "person.2.badge.gearshape", "gearshape.2"]
            where UIImage(systemName: n) != nil { return n }
        return "gearshape.2"
        #else
        return "person.badge.gearshape"
        #endif
    }()
}

/// The ⋯ menu's Agents item (every width; the only way in on a phone).
struct AgentsMenuItem: View {
    let store: AgentsStore
    var body: some View {
        Button { store.toggle() } label: {
            Label(store.isOpen ? "Hide work" : store.lookCount > 0 ? "Work (\(store.lookCount) \(store.lookCount == 1 ? "needs" : "need") a look)" : store.runningCount > 0 ? "Work (\(store.runningCount) working)" : "Work",
                  systemImage: AgentsButton.symbol)
        }
        .accessibilityIdentifier(AgentsID.menuItem)
    }
}

/// The running count on the ⋯ menu's icon, on a phone (where the header has no Agents button).
struct AgentsMenuBadge: View {
    let store: AgentsStore
    var body: some View { AgentsWide { EmptyView() } compact: { AgentsBadge(store: store).offset(x: 2, y: 3) } }
}

extension View {
    /// The Agents panel beside (wide windows) or over (a sheet, compact width) the chat, with the To-do panel (#1856) stacked
    /// under it in the same column when `todos` is given. Nothing when `enabled` is false. `changes` (#1977): while the bridge
    /// holds changes, the lower slot switches between To do and Changes, and a phone gets the Changes sheet.
    /// `lanes` (#2008; a window that is the whole app, wide): `self` is the lanes row (LanesView.swift), which draws the panels
    /// itself; this keeps only the polling, and the sheets for when the window goes compact.
    func agentsPanel(_ store: AgentsStore, todos: TodosStore? = nil, changes: ChangesStore? = nil, enabled: Bool, lanes: Bool = false) -> some View {
        modifier(AgentsSlot(store: store, todos: todos, changes: changes, enabled: enabled, lanes: lanes))
    }
}

/// The column's width (#1773, "I thought we were making it so I could expand or shrink the agent panel"): what he dragged it
/// to, kept per device in UserDefaults `bridgeChatAgentsWidth` (0 or absent = never dragged), held between 260 pt and half the
/// window. Never dragged, it follows the panel's own text size: 320 at the standard size, wider with bigger text (#1759).
public enum AgentsWidth {
    public static let key = "bridgeChatAgentsWidth"
    public static let minimum: CGFloat = 260

    public static func saved(_ defaults: UserDefaults = .standard) -> CGFloat? {
        let w = defaults.double(forKey: key)
        return w > 0 ? CGFloat(w) : nil
    }
    /// Nil forgets it (back to the default width).
    public static func set(_ w: CGFloat?, _ defaults: UserDefaults = .standard) {
        if let w { defaults.set(Double(w), forKey: key) } else { defaults.removeObject(forKey: key) }
    }

    public static func defaultWidth(for text: DynamicTypeSize) -> CGFloat { min(520, TextSize.scaled(320, for: text)) }

    /// 260 pt to half the window (`room`, the chat and the column together); an unmeasured room (0) only holds the minimum.
    public static func clamp(_ w: CGFloat, room: CGFloat) -> CGFloat {
        let most = room > 0 ? max(minimum, (room / 2).rounded(.down)) : .infinity
        return min(max(w.rounded(), minimum), most)
    }

    /// The width the column shows: the dragged one, else the default for its text size; clamped either way.
    public static func resolve(saved: CGFloat?, text: DynamicTypeSize, room: CGFloat) -> CGFloat {
        clamp(saved ?? defaultWidth(for: text), room: room)
    }
}

/// The right-hand column (wide windows): the Agents panel on top and the To-do panel (#1856) under it, a draggable divider
/// between them (TodosStore.split, kept). Either may be shown alone; the To-do panel collapses to its header under the
/// Agents panel. Collapsing the Agents panel while the To-do panel shows leaves its rail at the trailing edge.
private struct AgentsSlot: ViewModifier {
    let store: AgentsStore
    let todos: TodosStore?
    var changes: ChangesStore? = nil
    let enabled: Bool
    var lanes = false
    /// The divider's share while a drag is under way; written to the store when the finger lifts.
    @State private var dragSplit: Double?
    @Environment(\.dynamicTypeSize) private var dts
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.todoGraphCards) private var cards   // a phone's sheet draws the window's Allow/Deny cards on top
    @AppStorage(TextSize.key) private var chatStep = TextSize.standard.rawValue
    @AppStorage(AgentsTextSize.key) private var agentsStep = AgentsTextSize.same
    @AppStorage(AgentsWidth.key) private var savedWidth: Double = 0
    /// The width while a drag is under way; written to `savedWidth` when the finger lifts, not on every tick.
    @State private var dragWidth: CGFloat?
    /// The chat and the column together, for the half-the-window limit.
    @State private var room: CGFloat = 0
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var wide: Bool { sizeClass != .compact }
    #else
    private var wide: Bool { true }
    #endif

    private var panelText: DynamicTypeSize { AgentsTextSize.resolve(step: agentsStep, chatStep: chatStep, device: TextSize.device(fallback: dts)) }
    private var width: CGFloat { dragWidth ?? AgentsWidth.resolve(saved: savedWidth > 0 ? savedWidth : nil, text: panelText, room: room) }

    private var todosShown: Bool { todos?.isOpen ?? false }

    func body(content: Content) -> some View {
        HStack(spacing: 0) {
            if lanes && wide {
                content
            } else {
            content
            if enabled && wide && (store.mode == .open || todosShown) {
                let w = width
                AgentsGrip(width: w,
                           drag: { dragWidth = AgentsWidth.clamp($0, room: room) },
                           end: { if let d = dragWidth { savedWidth = Double(d) }; dragWidth = nil },
                           reset: { savedWidth = 0 })
                column.frame(width: w)
                    .bridgeChatAgentsTextSize()
                    .transition(.move(edge: .trailing))
            }
            if enabled && wide && store.mode == .collapsed {
                Rectangle().fill(theme.border ?? Color.secondary.opacity(0.35)).frame(width: 1)
                rail
            }
            }
        }
        .background(GeometryReader { g in
            Color.clear.onAppear { room = g.size.width }.onChange(of: g.size.width) { _, w in room = w }
        })
        .animation(.easeOut(duration: 0.2), value: store.mode)
        .animation(.easeOut(duration: 0.2), value: todosShown)
        .background {
            if let todos {
                Color.clear
                    .task(id: enabled) { if enabled { await todos.run() } }
                    .sheet(isPresented: Binding(get: { enabled && !wide && todos.isOpen }, set: { if !$0 && !wide { todos.isOpen = false } })) {
                        TodosPanel(store: todos, wide: false)
                            .sheetCards(cards)
                            .presentationDetents([.medium, .large])
                            .environment(\.bridgeChatTheme, theme)
                            .bridgeChatAgentsTextSize()
                    }
            }
        }
        .background {
            if let changes {   // #1977: polls only once the bridge has said it holds changes; the sheet is a phone's way in
                Color.clear
                    .task(id: enabled) { if enabled { await changes.run() } }
                    .sheet(isPresented: Binding(get: { enabled && !wide && changes.available && changes.isOpen }, set: { if !$0 && !wide { changes.isOpen = false } })) {
                        ChangesPanel(store: changes, wide: false)
                            .sheetCards(cards)
                            .presentationDetents([.medium, .large])
                            .environment(\.bridgeChatTheme, theme)
                            .bridgeChatAgentsTextSize()
                    }
            }
        }
        .task(id: enabled) { if enabled { await store.run() } }   // polls while the window is on screen (the badge needs it closed too)
        .sheet(isPresented: Binding(get: { enabled && !wide && store.isOpen }, set: { if !$0 && !wide { store.mode = .closed } })) {
            AgentsPanel(store: store, wide: false)
                .sheetCards(cards)
                .presentationDetents([.medium, .large])
                .environment(\.bridgeChatTheme, theme)
                .bridgeChatAgentsTextSize()
        }
    }

    /// The column's contents. While the bridge holds changes (#1977), the lower slot switches between To do and Changes;
    /// with none (home), exactly the two-panel column below.
    @ViewBuilder private var column: some View {
        if let changes, changes.available, let todos { switched(todos, changes) } else { twoPanels }
    }

    /// The column with the lower slot behind a To do | Changes switch: the same layout, open, collapsed and divider state as
    /// `twoPanels` (all the To-do store's); only what the lower slot draws differs.
    @ViewBuilder private func switched(_ todos: TodosStore, _ changes: ChangesStore) -> some View {
        let agentsOpen = store.mode == .open
        if todos.isOpen {
            if !agentsOpen {
                lower(todos, changes, stacked: false)
            } else if todos.collapsed {
                VStack(spacing: 0) {
                    AgentsPanel(store: store, wide: true)
                    Rectangle().fill(theme.border ?? Color.secondary.opacity(0.35)).frame(height: 1)
                    lower(todos, changes, stacked: true)
                }
            } else {
                GeometryReader { g in
                    let split = dragSplit ?? todos.split
                    let usable = max(0, g.size.height - TodosDivider.thickness)
                    VStack(spacing: 0) {
                        AgentsPanel(store: store, wide: true).frame(height: (usable * split).rounded())
                        TodosDivider(split: split, height: usable,
                                     drag: { dragSplit = $0 },
                                     end: { if let d = dragSplit { todos.split = d }; dragSplit = nil },
                                     reset: { todos.split = TodosStore.defaultSplit })
                        lower(todos, changes, stacked: true).frame(maxHeight: .infinity)
                    }
                }
            }
        } else {
            AgentsPanel(store: store, wide: true)
        }
    }

    @ViewBuilder private func lower(_ todos: TodosStore, _ changes: ChangesStore, stacked: Bool) -> some View {
        let lead = AnyView(LowerSlotSwitch(changes: changes))
        if changes.lower == .changes {
            ChangesPanel(store: changes, slot: todos, wide: true, stacked: stacked, lead: lead)
        } else {
            TodosPanel(store: todos, wide: true, stacked: stacked, lead: lead)
        }
    }

    /// The column's contents with no changes: Agents, To do, or both with the divider between (the To-do panel's header alone
    /// when collapsed).
    @ViewBuilder private var twoPanels: some View {
        let agentsOpen = store.mode == .open
        if let todos, todos.isOpen {
            if !agentsOpen {
                TodosPanel(store: todos, wide: true)
            } else if todos.collapsed {
                VStack(spacing: 0) {
                    AgentsPanel(store: store, wide: true)
                    Rectangle().fill(theme.border ?? Color.secondary.opacity(0.35)).frame(height: 1)
                    TodosPanel(store: todos, wide: true, stacked: true)
                }
            } else {
                GeometryReader { g in
                    let split = dragSplit ?? todos.split
                    let usable = max(0, g.size.height - TodosDivider.thickness)
                    VStack(spacing: 0) {
                        AgentsPanel(store: store, wide: true).frame(height: (usable * split).rounded())
                        TodosDivider(split: split, height: usable,
                                     drag: { dragSplit = $0 },
                                     end: { if let d = dragSplit { todos.split = d }; dragSplit = nil },
                                     reset: { todos.split = TodosStore.defaultSplit })
                        TodosPanel(store: todos, wide: true, stacked: true).frame(maxHeight: .infinity)
                    }
                }
            }
        } else {
            AgentsPanel(store: store, wide: true)
        }
    }

    /// Collapsed: a thin strip with the icon and the running count; a tap opens the panel again.
    private var rail: some View {
        Button { store.mode = .open } label: {
            VStack(spacing: 8) {
                Image(systemName: "chevron.left.2").font(.system(size: 14, weight: .semibold))
                Image(systemName: AgentsButton.symbol).font(.system(size: 18))
                if store.lookCount > 0 {
                    Text("\(store.lookCount)").font(.system(size: 12, weight: .bold)).monospacedDigit().foregroundStyle(.orange)
                } else if store.runningCount > 0 {
                    Text("\(store.runningCount)").font(.system(size: 12, weight: .bold)).monospacedDigit()
                }
                Spacer()
            }
            .padding(.top, 14).frame(width: 36).frame(maxHeight: .infinity)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .foregroundStyle(theme.dim ?? .secondary)
        .background(theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background))
        .accessibilityIdentifier(AgentsID.rail)
        .accessibilityLabel("Show agents")
    }
}

/// The column's leading edge (#1773), the host app's AI panel grip (its SideDivider): a line with a pill on it,
/// 12 pt to touch. Dragging left widens the column, right narrows it; a double tap goes back to the default width.
private struct AgentsGrip: View {
    static let thickness: CGFloat = 12
    let width: CGFloat
    let drag: (CGFloat) -> Void
    let end: () -> Void
    let reset: () -> Void
    @State private var start: CGFloat?
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        ZStack {
            Rectangle().fill(theme.border ?? Color.secondary.opacity(0.35)).frame(width: 1)
            Capsule().fill((theme.dim ?? .secondary).opacity(0.8)).frame(width: 4, height: 40)
        }
        .frame(width: Self.thickness).frame(maxHeight: .infinity)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
            .onChanged { g in
                let s = start ?? width
                start = s
                drag(s - g.translation.width)
            }
            .onEnded { _ in start = nil; end() })
        .onTapGesture(count: 2) { reset() }
        .accessibilityElement()
        .accessibilityLabel("Resize agents")
        .accessibilityIdentifier(AgentsID.handle)
        .accessibilityValue(String(Int(width)))
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: drag(width + 40); end()
            case .decrement: drag(width - 40); end()
            @unknown default: break
            }
        }
    }
}

/// Two tabs (#1644, #1702). Now: the rows that are not finished, in headed groups (empty ones hidden): Needs a look,
/// Working, Paused, Queued, then Just finished (to-do #932). Finished: work not on his device yet first, then the newest finish. Each row has an icon and
/// a sentence from the bridge's `show` (AgentRun.shown), never colour alone. A row opens to the brief (four lines, a tap for
/// all of it), the thread between the main session and the agent, and the report.
struct AgentsPanel: View {
    let store: AgentsStore
    let wide: Bool
    /// False only for a still image (ImageRenderer draws no ScrollView content): the list is laid out flat.
    var scrolls = true
    /// The row at the top of the list (its panelKey), tracked to save each tab's place (#441).
    @State private var top: String?
    /// The saved place has been scrolled back to (or there was none); until then the top row is not saved, so the list's
    /// first draw cannot overwrite it.
    @State private var restored = false
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.dynamicTypeSize) private var dts
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.laneControls) private var laneControls

    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }
    private var dim: Color { theme.dim ?? .secondary }

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Text("Work").scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize()
                if store.lookCount > 0 {
                    Text("\(store.lookCount) \(store.lookCount == 1 ? "needs" : "need") a look").font(.footnote.weight(.semibold)).foregroundStyle(.orange)
                } else if store.runningCount > 0 {
                    Text("\(store.runningCount) working").font(.footnote).foregroundStyle(dim)
                }
                Spacer()
                if let laneControls {
                    laneControls   // a lanes window (#2008): ⋯ and ×, which never touch `mode`
                } else {
                    if wide {
                        Button { store.mode = .collapsed } label: { Image(systemName: "chevron.right.2").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40) }
                            .accessibilityIdentifier(AgentsID.collapse).accessibilityLabel("Collapse agents")
                    }
                    Button { store.mode = .closed } label: { Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40) }
                        .accessibilityIdentifier(AgentsID.close).accessibilityLabel("Close agents")
                }
            }
            .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 2)
            Rectangle().fill(line).frame(height: 1)
            tabs
            Rectangle().fill(line).frame(height: 1)
            if let e = store.actionError {
                Text(e).font(.footnote).foregroundStyle(.red).padding(.horizontal, 14).padding(.vertical, 6)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier(AgentsID.actionError)
            }
            listBox {
                LazyVStack(alignment: .leading, spacing: 0) {
                    let shown = store.tab == .finished ? store.finishedAgents : store.liveAgents
                    if shown.isEmpty {
                        Text(emptyText).font(.footnote).foregroundStyle(dim).padding(14)
                            .accessibilityIdentifier(AgentsID.empty)
                    }
                    if store.tab == .finished {
                        let install = shown.filter { $0.shown.kind == "to-install" }
                        if !install.isEmpty {
                            group("Not on your iPad yet", id: "install", rows: install, alarm: true)
                            group("Finished", id: "finished", rows: shown.filter { $0.shown.kind != "to-install" })
                        } else {
                            rows(shown)
                        }
                    } else {
                        group(AgentsStore.groupTitle("look"), id: "look", rows: store.lookAgents, alarm: true)
                        group(AgentsStore.groupTitle("working"), id: "working", rows: AgentsStore.workingOrder(store.workingAgents, held: store.held))
                        group(AgentsStore.groupTitle("paused"), id: "paused", rows: store.pausedAgents)
                        group(AgentsStore.groupTitle("idle"), id: "idle", rows: store.idleAgents)
                        justFinished
                    }
                    if store.tab == .finished && store.hasOlder {
                        Button { Task { await store.loadOlder() } } label: {
                            Text(store.loadingOlder ? "Loading\u{2026}" : "Show older").font(.footnote.weight(.semibold))
                                .foregroundStyle(theme.accent ?? .accentColor)
                                .frame(maxWidth: .infinity, minHeight: 44)
                        }
                        .buttonStyle(.plain)
                        .disabled(store.loadingOlder)
                        .accessibilityIdentifier(AgentsID.older)
                    }
                }
                // A row that changes tier glides to its place (#1836), never jumps; still for Reduce Motion.
                .scrollTargetLayout()
                .animation(reduceMotion ? nil : .easeInOut(duration: 0.35), value: AgentsStore.workingOrder(store.workingAgents, held: store.held).map(\.id))
            }
        }
        .foregroundStyle(theme.text ?? .primary)
        .background(theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(AgentsID.panel)
    }

    @ViewBuilder private func listBox<C: View>(@ViewBuilder _ c: () -> C) -> some View {
        let content = c()
        if scrolls {
            ScrollViewReader { proxy in
                ScrollView { content }
                    .scrollPosition(id: $top, anchor: .top)
                    .onAppear { restore(proxy) }
                    .onChange(of: store.loaded) { _, _ in restore(proxy) }
                    .onChange(of: top) { _, k in
                        if restored, let k { store.setTopRow(String(k.prefix { $0 != "\u{1}" }), for: store.tab) }
                    }
            }
        } else {
            content.frame(maxHeight: .infinity, alignment: .top)
        }
    }

    /// The rows of the tab showing, top to bottom.
    private var shownRows: [AgentRun] {
        store.tab == .finished ? store.finishedAgents
            : store.lookAgents + AgentsStore.workingOrder(store.workingAgents, held: store.held) + store.pausedAgents + store.idleAgents
    }

    /// Once rows are in: back to the tab's saved top row (#441). The first row needs no scroll (the group heading above it
    /// stays in view).
    private func restore(_ proxy: ScrollViewProxy) {
        guard !restored, store.loaded else { return }
        restored = true
        let rows = shownRows
        guard let id = store.topRow(store.tab), id != rows.first?.id, let a = rows.first(where: { $0.id == id }) else { return }
        DispatchQueue.main.async { proxy.scrollTo(a.panelKey, anchor: .top) }
    }

    private var emptyText: String {
        if store.unsupported { return "This bridge does not report agents yet (update it on the Mac)." }
        if store.unreachable && !store.loaded { return "The bridge is not answering." }
        if !store.loaded { return "Loading\u{2026}" }
        if store.tab == .finished { return "No finished agents yet. An agent moves here when it finishes." }
        if !store.finishedAgents.isEmpty { return "Nothing going on now. Finished agents are under Finished." }
        return "No agents yet. When Claude on the Mac starts a subagent, it shows here."
    }

    /// To-do #932: an agent that just left Now (stopped, done, failed) says where it went, with a way there.
    @ViewBuilder private var justFinished: some View {
        let ended = store.justFinished()
        if !ended.isEmpty {
            Text("JUST FINISHED").font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(dim)
                .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 2)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(AgentsID.group("justFinished"))
            ForEach(Array(ended.prefix(3)), id: \.panelKey) { a in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(a.label).font(.subheadline.weight(.semibold))
                        Text(AgentsStore.endedText(a)).font(.footnote).foregroundStyle(dim)
                    }
                    Spacer(minLength: 8)
                    Button("Show in Finished") { store.reveal(a.id) }
                        .buttonStyle(.bordered).frame(minHeight: 44)
                        .accessibilityIdentifier(AgentsID.justFinished(a.id))
                }
                .padding(.horizontal, 14).padding(.vertical, 6)
            }
            if ended.count > 3 {
                HStack(spacing: 8) {
                    Text("\(ended.count - 3) more just finished").font(.footnote).foregroundStyle(dim)
                    Spacer(minLength: 8)
                    Button("Show Finished") { store.tab = .finished }.buttonStyle(.bordered).frame(minHeight: 44)
                        .accessibilityIdentifier(AgentsID.justFinishedMore)
                }
                .padding(.horizontal, 14).padding(.vertical, 6)
            }
        }
    }

    /// One headed group of rows; nothing at all when it is empty.
    @ViewBuilder private func group(_ title: String, id: String, rows list: [AgentRun], alarm: Bool = false) -> some View {
        if !list.isEmpty {
            Text(title.uppercased()).font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(alarm ? Color.orange : dim)
                .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 2)
                .accessibilityAddTraits(.isHeader)
                .accessibilityIdentifier(AgentsID.group(id))
            rows(list)
        }
    }

    @ViewBuilder private func rows(_ list: [AgentRun]) -> some View {
        // Keyed by id AND group: a row that changes group (Seen, a finish) is a new view. Keyed by id alone, the list kept
        // drawing the old row, Seen button and all, under its new heading (seen on the simulator, 2026-12-04).
        // One view per row (row and its rule together) so the scroll position names a row (#441).
        ForEach(list, id: \.panelKey) { a in
            VStack(spacing: 0) {
                row(a)
                Rectangle().fill(line.opacity(0.6)).frame(height: 1)
            }
        }
    }

    /// Now 6 · 2 need a look | Finished 61. The short title ("Now 6 ⚠2") when the long one does not fit (a narrow phone,
    /// large text). The choice is kept across launches (AgentsStore.tab).
    private var tabs: some View {
        ViewThatFits(in: .horizontal) {
            tabRow(short: false)
            tabRow(short: true)
        }
        .padding(.horizontal, 10).padding(.vertical, 6)
    }

    private func tabRow(short: Bool) -> some View {
        HStack(spacing: 6) {
            tabButton(.running, title: store.nowTitle(short: short), id: AgentsID.tabRunning)
            tabButton(.finished, title: store.finishedTitle, id: AgentsID.tabFinished)
            Spacer(minLength: 0)
        }
    }

    private func tabButton(_ t: AgentsTab, title: String, id: String) -> some View {
        let on = store.tab == t
        let fill: Color = on ? (theme.button ?? Color.secondary.opacity(0.2)) : Color.clear
        let edge: Color = on ? Color.clear : line
        let ink: Color = t == .running && store.lookCount > 0 ? Color.orange : on ? (theme.text ?? .primary) : dim
        let traits: AccessibilityTraits = on ? [.isButton, .isSelected] : .isButton
        return Button { store.tab = t } label: {
            Text(title).font(.footnote.weight(on ? .semibold : .regular)).monospacedDigit()
                .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                .padding(.horizontal, 12).frame(minHeight: 32)
                .background(fill, in: Capsule())
                .overlay(Capsule().stroke(edge, lineWidth: 1))
                .foregroundStyle(ink)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
        .accessibilityAddTraits(traits)
    }

    private static let indent: CGFloat = 24

    @ViewBuilder private func row(_ a: AgentRun) -> some View {
        let open = store.expanded.contains(a.id), show = a.shown, tint = AgentLook.color(show.tone, dim: dim)
        VStack(alignment: .leading, spacing: 8) {
          HStack(alignment: .top, spacing: 2) {
                VStack(alignment: .leading, spacing: 3) {
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Image(systemName: AgentLook.symbol(show.kind)).font(.system(size: 13, weight: .semibold)).foregroundStyle(tint)
                            .frame(width: 17).accessibilityHidden(true)
                        Text(a.workerTag).font(.caption2.weight(.semibold)).foregroundStyle(dim)
                            .padding(.horizontal, 5).overlay(Capsule().stroke(dim.opacity(0.5)))
                            .accessibilityIdentifier(AgentsID.worker(a.id))
                        Text(a.label).scaledFont(size: 15, weight: .semibold).lineLimit(open ? nil : 1).fixedSize(horizontal: false, vertical: open)
                        Spacer(minLength: 4)
                        if let end = a.jobEndText {
                            Text(end).font(.caption).monospacedDigit().foregroundStyle(show.tone == "red" ? tint : dim).accessibilityIdentifier(AgentsID.jobStatus(a.id))
                        } else if show.kind != "queued" { elapsed(a) }
                        Image(systemName: open ? "chevron.up" : "chevron.down").font(.system(size: 11, weight: .semibold)).foregroundStyle(dim)
                    }
                    if !a.isAgent && !open {   // a Job or Workflow row is one line until opened; a failed one adds its last output line
                        if let l = a.jobFailLine {
                            Text(l).font(.caption.monospaced()).foregroundStyle(dim).lineLimit(1).truncationMode(.tail)
                                .padding(.leading, Self.indent).accessibilityIdentifier(AgentsID.failLine(a.id))
                        }
                    } else {
                        sentence(a, show: show)
                        if let bar = show.bar, show.group != "finished" {   // right under the count it draws (#1786)
                            AgentProgressBar(bar: bar, tint: bar.open == true ? Color.secondary : tint, track: theme.button ?? Color.secondary.opacity(0.2))
                                .padding(.leading, Self.indent).padding(.vertical, 3)
                                .accessibilityIdentifier(AgentsID.progress(a.id))
                        }
                        if let tail = a.tail, !tail.isEmpty {   // a job's last output lines (the Work panel), as plain text: open only
                            Text(tail.joined(separator: "\n")).font(.caption.monospaced()).foregroundStyle(dim).lineLimit(5)
                                .padding(.leading, Self.indent).accessibilityIdentifier(AgentsID.tail(a.id))
                        }
                        if show.step, let s = a.status, !s.isEmpty {
                            Text(s).font(.footnote).foregroundStyle(dim).lineLimit(2).padding(.leading, Self.indent)
                        }
                        if !a.model.isEmpty {
                            Text(a.model).font(.caption.weight(.medium)).padding(.horizontal, 6).padding(.vertical, 1).background(theme.button ?? Color.secondary.opacity(0.2), in: Capsule())
                                .padding(.leading, Self.indent)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .contentShape(Rectangle())
                .modifier(AgentRowTaps(toggle: { store.setExpanded(a.id, !open, rank: show.rank) },
                                       ask: store.onAsk.map { onAsk in { now in
                                           onAsk(a, now)
                                           if !wide { store.mode = .closed }   // the phone's sheet covers the box he is about to type in
                                       } }))
                .accessibilityIdentifier(AgentsID.row(a.id))
                .accessibilityValue(open ? "expanded" : "collapsed")
            control(a)
          }
            pending(a)
            pictures(a)
            if open { details(a) }
        }
        .padding(.horizontal, 14).padding(.vertical, 10)
    }

    /// The pictures the agent made (#1653), always on the row: the newest four first as small thumbnails, a tap opens one
    /// full size (swipe between them). Outside the row's tap area, so a thumbnail's tap never also opens or closes the row.
    @ViewBuilder private func pictures(_ a: AgentRun) -> some View {
        #if canImport(UIKit)
        let ims = a.rowImages
        if !ims.isEmpty {
            NoteImageStrip(images: ims, fetch: { [store] id in try await store.imageData(id) },
                           label: "Picture from \(a.label)", side: 64, ident: { AgentsID.image($0.id) })
                .padding(.leading, Self.indent)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(AgentsID.images(a.id))
        }
        #endif
    }

    /// The title line's height at this text size (15 pt semibold), so an inline button centres on it.
    private var titleLine: CGFloat { (TextSize.scaled(15, for: dts) * 1.25).rounded() }

    /// The row's sentence, always drawn (#1703: the one good state had no words). It wraps; a row that is not finished
    /// redraws it as its times tick.
    @ViewBuilder private func sentence(_ a: AgentRun, show: AgentShow) -> some View {
        let color: Color = show.tone == "orange" || show.tone == "red" ? AgentLook.color(show.tone, dim: dim) : (theme.text ?? .primary)
        let text = { (now: Date) in
            Text(a.line(now: now)).font(.footnote).monospacedDigit().foregroundStyle(color)
                .fixedSize(horizontal: false, vertical: true).multilineTextAlignment(.leading)
                .padding(.leading, Self.indent)
                .accessibilityIdentifier(show.group == "finished" ? AgentsID.finishedAt(a.id) : AgentsID.line(a.id))
        }
        if show.group == "finished" || !scrolls { text(Date()) } else { TimelineView(.periodic(from: .now, by: 15)) { ctx in text(ctx.date) } }
    }

    private func pendingAsk(_ a: AgentRun) -> String? {
        guard let p = a.pending, (p == "pause" && a.running) || (p == "resume" && a.paused) else { return nil }
        return p
    }

    /// "Pause requested…" under the title while the main session has not answered (#1586).
    @ViewBuilder private func pending(_ a: AgentRun) -> some View {
        if let p = pendingAsk(a) {
            Text(p == "pause" ? "Pause requested\u{2026}" : "Resume requested\u{2026}")
                .font(.footnote.italic()).foregroundStyle(dim).padding(.leading, Self.indent)
                .accessibilityIdentifier(AgentsID.pending(a.id))
        }
    }

    /// Seen on a row that needs a look and that no card explains (the bridge answers by itself, #1702); Pause on a working
    /// row, Resume on a paused one (#1586: a tap asks the main session, and the row says so until it answers by setting the
    /// state). No Stop: the user asks for that in the chat. An icon at the end of the title line (#1794: a whole row for Pause
    /// made every working agent a line taller).
    @ViewBuilder private func control(_ a: AgentRun) -> some View {
        if pendingAsk(a) != nil {
            EmptyView()
        } else if a.taps.contains("seen") {
            rowButton("Seen", symbol: "eye", id: AgentsID.seen(a.id), busy: store.sending.contains(a.id)) { Task { await store.request(.seen, for: a.id) } }
        } else if a.taps.contains("pause") || a.taps.contains("resume") {   // the bridge's `actions`: a background job has no Pause
            let action: AgentAction = a.taps.contains("pause") ? .pause : .resume
            rowButton(action == .pause ? "Pause" : "Resume", symbol: action == .pause ? "pause.fill" : "play.fill", id: action == .pause ? AgentsID.pause(a.id) : AgentsID.resume(a.id),
                      busy: store.sending.contains(a.id)) { Task { await store.request(action, for: a.id) } }
        }
    }

    /// A round icon button, 44 pt to touch, centred on the title line without making the line taller.
    private func rowButton(_ title: String, symbol: String, id: String, busy: Bool, _ tap: @escaping () -> Void) -> some View {
        let overhang = max(0, (44 - titleLine) / 2)
        return Button(action: tap) {
            Image(systemName: symbol).scaledFont(size: 12, weight: .semibold)
                .padding(7)
                .background(theme.button ?? Color.secondary.opacity(0.2), in: Circle())
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(busy)
        .accessibilityLabel(title)
        .accessibilityIdentifier(id)
        .padding(.vertical, -overhang)
    }

    /// Ticks every second while the row has not ended (a waiting row too); an ended agent's time is fixed.
    @ViewBuilder private func elapsed(_ a: AgentRun) -> some View {
        if a.endedAt == nil && !a.ended && scrolls {
            TimelineView(.periodic(from: .now, by: 1)) { ctx in
                Text(AgentRun.elapsedText(a.elapsed(now: ctx.date))).font(.caption).monospacedDigit().foregroundStyle(dim)
            }
        } else {
            Text(AgentRun.elapsedText(a.elapsed(now: Date()))).font(.caption).monospacedDigit().foregroundStyle(dim)
        }
    }

    @ViewBuilder private func details(_ a: AgentRun) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            if let u = a.unsaved, u.n > 0, a.shown.kind != "stopped-early" { Text(u.text).font(.footnote).foregroundStyle(.orange) }
            AgentLinksView(store: store, agent: a, wide: wide)   // its MR, branch, worktree, commits, waiting to-dos (#2001)
            if !a.brief.isEmpty { AgentBrief(text: a.brief, id: a.id) }
            if !a.messages.isEmpty {
                section("Messages")
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(a.messages.enumerated()), id: \.offset) { _, m in
                        VStack(alignment: .leading, spacing: 2) {
                            Text(m.fromMain ? "Main \u{2192} agent" : "Agent \u{2192} main").font(.caption2.weight(.semibold)).foregroundStyle(dim)
                            Text(m.text).font(.footnote).textSelection(.enabled)
                        }
                        .padding(8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(m.fromMain ? (theme.userBubble ?? Color.accentColor.opacity(0.15)) : (theme.noteBubble ?? Color.clear), in: RoundedRectangle(cornerRadius: 8))
                        .overlay(RoundedRectangle(cornerRadius: 8).stroke(line, lineWidth: 1))
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(AgentsID.thread(a.id))
            }
            if let r = a.report, !r.isEmpty {
                section("Report")
                Text(r).font(.footnote).textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier(AgentsID.report(a.id))
            }
        }
        .padding(.leading, Self.indent)
    }

    private func section(_ s: String) -> some View {
        Text(s.uppercased()).font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(dim)
    }
}

/// A row's touches (#1842): a tap opens or closes it; long-press → Ask about this (the row quoted above the chat's box);
/// double-tap asks "What's going on with …?" at once. With a double-tap on offer, the single tap waits for the second one to
/// be ruled out, so a double-tap never also opens and closes the row. `ask` nil: the tap alone, at once.
private struct AgentRowTaps: ViewModifier {
    let toggle: @MainActor () -> Void
    let ask: (@MainActor (Bool) -> Void)?

    func body(content: Content) -> some View {
        if let ask {
            content
                .onTapGesture(count: 2) { ask(true) }
                .onTapGesture(perform: toggle)
                .contextMenu {
                    Button { ask(false) } label: { Label("Ask about this", systemImage: "questionmark.bubble") }
                        .accessibilityIdentifier(AgentsID.askAbout)
                    Button { ask(true) } label: { Label("What's going on?", systemImage: "paperplane") }
                        .accessibilityIdentifier(AgentsID.askNow)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction(.default, toggle)
                .accessibilityAction(named: "Ask about this") { ask(false) }
                .accessibilityAction(named: "Ask what's going on") { ask(true) }
        } else {
            content
                .onTapGesture(perform: toggle)
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.isButton)
                .accessibilityAction(.default, toggle)
        }
    }
}

private extension AgentRun {
    var panelKey: String { id + "\u{1}" + shown.group }
}

/// The brief, four lines until tapped.
/// A batch job's count as a thin bar (#1786). Its height follows the text size (4 pt at the standard size), so it reads at
/// every Text size. Inside the row's combined element, so VoiceOver (and a UI test) reads "Progress 37 of 120" in the row.
struct AgentProgressBar: View {
    let bar: AgentBar
    let tint: Color
    let track: Color
    @Environment(\.dynamicTypeSize) private var dts

    var body: some View {
        let h = max(4, TextSize.scaled(4, for: dts))
        GeometryReader { g in
            ZStack(alignment: .leading) {
                Capsule().fill(track)
                Capsule().fill(tint).frame(width: bar.done > 0 ? max(h, g.size.width * bar.fraction) : 0)
            }
        }
        .frame(height: h)
        .accessibilityElement()
        .accessibilityLabel("Progress \(bar.done) of \(bar.total)")
    }
}

private struct AgentBrief: View {
    let text: String
    let id: String
    @State private var full = false
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("BRIEF").font(.caption2.weight(.semibold)).tracking(1).foregroundStyle(theme.dim ?? .secondary)
            Text(text).font(.footnote).lineLimit(full ? nil : 4)
                .frame(maxWidth: .infinity, alignment: .leading)
            Text(full ? "Show less" : "Show all").font(.caption.weight(.semibold)).foregroundStyle(theme.accent ?? .accentColor)
        }
        .contentShape(Rectangle())
        .onTapGesture { full.toggle() }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(AgentsID.brief(id))
        .accessibilityAddTraits(.isButton)
    }
}
