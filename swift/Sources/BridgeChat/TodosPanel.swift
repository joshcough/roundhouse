import SwiftUI

/// Accessibility identifiers of the To-do panel (#1856).
public enum TodosID {
    public static let button = "ai.todos.button"
    public static let badge = "ai.todos.badge"
    public static let panel = "ai.todos.panel"
    public static let close = "ai.todos.close"
    public static let collapse = "ai.todos.collapse"
    /// The divider between the Agents panel and this one: drag up or down; its value is the Agents panel's share in percent.
    public static let divider = "ai.todos.divider"
    public static let empty = "ai.todos.empty"
    public static let menuItem = "ai.todos.menu"
    public static let tabOpen = "ai.todos.tab.open"
    public static let tabClaude = "ai.todos.tab.claude"
    public static let tabLater = "ai.todos.tab.later"
    public static let tabDone = "ai.todos.tab.done"
    /// Reply (#2013; was Ask about this) in a row's long-press menu.
    public static let askAbout = "ai.todos.askAbout"
    /// Reply as a row's leading swipe (#2013).
    public static func reply(_ id: Int) -> String { "ai.todos.reply.\(id)" }
    public static let moveToYou = "ai.todos.moveToYou"
    public static let delete = "ai.todos.delete"
    public static let actionError = "ai.todos.actionError"
    public static func row(_ id: Int) -> String { "ai.todos.row.\(id)" }
    /// The round tick at the start of a row: ticks it done (For you) or puts it back (Done).
    public static func tick(_ id: Int) -> String { "ai.todos.tick.\(id)" }
    public static func detail(_ id: Int) -> String { "ai.todos.detail.\(id)" }
    public static func copy(_ id: Int, _ line: Int) -> String { "ai.todos.copy.\(id).\(line)" }
    public static func tag(_ id: Int) -> String { "ai.todos.tag.\(id)" }
    public static func stepsDone(_ id: Int) -> String { "ai.todos.stepsdone.\(id)" }
    /// "Blocked n": the header over a tab's blocked rows (#1953); a tap folds the group away (value collapsed/expanded).
    public static let blockedHeader = "ai.todos.blocked"
    /// The header's "n for you" (whole: on the header's line when it fits, else on a line of its own under it).
    public static let forYou = "ai.todos.forYou"
    /// The header's Graph button (#1980): what waits on what, drawn (TodoGraphView.swift, TodoGraphID).
    public static let graph = "ai.todos.graph"
    /// A blocked row's long-press "Move to ready": every wait goes, the row joins the ready ones.
    public static let moveToReady = "ai.todos.moveToReady"
    public static let pause = "ai.todos.pause"     // story #324
    public static let resume = "ai.todos.resume"
    public static func repeatChip(_ row: Int) -> String { "ai.todos.repeat.\(row)" }
    /// A ready row's step number (1, 2, 3 on its tab) when it has a soft order.
    public static func step(_ id: Int) -> String { "ai.todos.step.\(id)" }
    /// The i-th chip of a ready row's "unblocks" line: tap = that row.
    public static func unblocksChip(_ row: Int, _ i: Int) -> String { "ai.todos.unblocks.\(row).\(i)" }
    /// The i-th chip of a blocked row's "waits on" line: a to-do (tap: that row) or an agent (tap: its Agents row).
    public static func waitChip(_ row: Int, _ i: Int) -> String { "ai.todos.wait.\(row).\(i)" }
    /// A ready row's "unblocks #55, #56" line.
    public static func unblocksLine(_ id: Int) -> String { "ai.todos.unblocks.\(id)" }
    /// The "Now ready" tag (24 hours after a row's last wait ended).
    public static func readyTag(_ id: Int) -> String { "ai.todos.ready.\(id)" }
    /// The small "closes when …" line (#2012), or the bridge's "closed by …" note on a row it ticked.
    public static func closes(_ id: Int) -> String { "ai.todos.closes.\(id)" }
}

/// One chip of a row's "waits on" or "unblocks" line (#1953), 34 pt high (at least 32 on screen in a phone's half-height
/// sheet, which draws a little smaller): the bridge's words and tone (to-do #195); orange when it will not end the wait by
/// itself. A kind this app cannot jump to is drawn with no tap.
struct TodoWaitChip: View {
    let chip: TodoChip
    let line: Color
    let tap: () -> Void
    @Environment(\.bridgeChatTheme) private var theme

    private var problem: Bool { chip.warn }
    private var symbol: String {
        if chip.unblocks { return "arrow.turn.down.left" }
        switch chip.kind {
        case "change": return problem ? "exclamationmark.triangle.fill" : "arrow.triangle.branch"
        case "agent": return problem ? "exclamationmark.triangle.fill" : "person.crop.circle.badge.clock"
        case "todo": return "arrow.turn.down.right"
        default: return problem ? "exclamationmark.triangle.fill" : "questionmark.circle"
        }
    }
    private var ink: Color { problem ? Color.orange : (theme.text ?? Color.primary) }
    private var fill: Color { problem ? Color.orange.opacity(0.16) : (theme.button ?? Color.secondary.opacity(0.15)) }
    private var edge: Color { problem ? Color.orange.opacity(0.7) : line }

    var body: some View {
        Button(action: tap) {
            HStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 11, weight: .semibold))
                Text(chip.text).font(.caption.weight(.medium)).lineLimit(1).truncationMode(.tail)
            }
            .padding(.horizontal, 10)
            .frame(minHeight: 34)
            .foregroundStyle(ink)
            .background(fill, in: Capsule())
            .overlay(Capsule().stroke(edge, lineWidth: 1))
            .frame(maxWidth: 260, alignment: .leading)
            .contentShape(Capsule())
        }
        .buttonStyle(.borderless)
        .disabled(!chip.jumps)
        .accessibilityLabel((chip.unblocks ? "Unblocks " : "Waits on ") + chip.text)
    }
}

/// The count on the To-do button: the For you tab's rows (TodosStore.forYouCount, the same number as the chip).
struct TodosBadge: View {
    let store: TodosStore
    @Environment(\.bridgeChatTheme) private var theme
    var body: some View {
        let n = store.forYouCount
        if n > 0 {
            Text("\(n)").font(.system(size: 10, weight: .bold)).monospacedDigit()
                .foregroundStyle(.white)
                .padding(.horizontal, 4).frame(minWidth: 16, minHeight: 16)
                .background(theme.accent ?? .accentColor, in: Capsule())
                .accessibilityIdentifier(TodosID.badge)
        }
    }
}

/// The header's To-do button (#1856): a checklist with the open count on it. Wide windows only; a phone has the ⋯ item.
struct TodosButton: View {
    let store: TodosStore
    var body: some View {
        AgentsWide {
            Button { store.toggle() } label: {
                Image(systemName: "checklist").font(.system(size: 20))
                    .frame(width: 44, height: 44)
                    .overlay(alignment: .topTrailing) { TodosBadge(store: store).offset(x: 2, y: 3) }
            }
            .accessibilityIdentifier(TodosID.button)
            .accessibilityLabel("To do")
            .accessibilityValue(store.isOpen ? "open" : "closed")
        } compact: { EmptyView() }
    }
}

/// The ⋯ menu's To-do item (every width; the only way in on a phone).
@MainActor enum TodosMenuItem {
    static func row(_ store: TodosStore) -> ChatMenuRow {
        ChatMenuRow(store.isOpen ? "Hide to-dos" : store.forYouCount > 0 ? "To do (\(store.forYouCount))" : "To do", systemImage: "checklist") { store.toggle() }
            .accessibilityIdentifier(TodosID.menuItem)
    }
}

/// The divider between the Agents panel (above) and the To-do panel (below) in the right-hand column: a line with a pill,
/// 12 pt to touch. Dragging moves the Agents panel's share (20 to 80 percent); a double tap puts it back.
struct TodosDivider: View {
    static let thickness: CGFloat = 12
    let split: Double
    let height: CGFloat
    let drag: (Double) -> Void
    let end: () -> Void
    let reset: () -> Void
    @State private var start: Double?
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        ZStack {
            Rectangle().fill(theme.border ?? Color.secondary.opacity(0.35)).frame(height: 1)
            Capsule().fill((theme.dim ?? .secondary).opacity(0.8)).frame(width: 40, height: 4)
        }
        .frame(height: Self.thickness).frame(maxWidth: .infinity)
        .contentShape(Rectangle())
        .gesture(DragGesture(minimumDistance: 2, coordinateSpace: .global)
            .onChanged { g in
                let s = start ?? split
                start = s
                if height > 0 { drag(TodosStore.clampSplit(s + Double(g.translation.height / height))) }
            }
            .onEnded { _ in start = nil; end() })
        .onTapGesture(count: 2) { reset() }
        .accessibilityElement()
        .accessibilityLabel("Resize agents and to-dos")
        .accessibilityIdentifier(TodosID.divider)
        .accessibilityValue(String(Int((split * 100).rounded())))
        .accessibilityAdjustableAction { dir in
            switch dir {
            case .increment: drag(TodosStore.clampSplit(split + 0.1)); end()
            case .decrement: drag(TodosStore.clampSplit(split - 0.1)); end()
            @unknown default: break
            }
        }
    }
}

/// The To-do panel (#1856, #1857): things only the person can do by hand, and investigation results (with a small tag), kept
/// where the chat cannot scroll them away. Four tabs: For you (what must be done now; the default), For Claude (what the assistant owes), Open (undecided or future questions; a long-press moves one to For you) and Done. A tap opens any row (#1999):
/// in place on a wide window, in a sheet on a phone (TodoDetail.swift: the detail with links and copy buttons, where it
/// came from, its repo, branch and change; "No details were saved" with Reply for a bare one); the round tick moves it to Done (and back); a swipe deletes it; a long-press offers Reply
/// (the row quoted above the chat's box) and Delete. Rows that wait on something (#1953) sit greyed under a "Blocked n"
/// header at the bottom of their tab, with a "waits on" line of chips; a ready row others wait on says "unblocks #n".
struct TodosPanel: View {
    let store: TodosStore
    let wide: Bool
    /// The Agents panel is open above it: the header offers Collapse (the header alone stays, under the Agents panel).
    var stacked = false
    /// The lower slot's To do | Changes switch (#1977), drawn in place of the title; nil (no changes on the bridge): the title.
    var lead: AnyView? = nil
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.todoGraphCards) private var cards   // passed to a to-do's detail sheet (it covers the window's cards)
    @Environment(\.laneControls) private var laneControls

    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }
    private var dim: Color { theme.dim ?? .secondary }

    var body: some View {
        VStack(spacing: 0) {
            header
            if !(stacked && store.collapsed) {
                Rectangle().fill(line).frame(height: 1)
                tabs
                Rectangle().fill(line).frame(height: 1)
                if let e = store.actionError {
                    Text(e).font(.footnote).foregroundStyle(.red).padding(.horizontal, 14).padding(.vertical, 6)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier(TodosID.actionError)
                }
                list
            }
        }
        .foregroundStyle(theme.text ?? .primary)
        .background(theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TodosID.panel)
        .todoGraphCover(store, wide: wide)
        .sheet(isPresented: Binding(get: { !wide && store.sheetRow != nil }, set: { if !$0 { store.sheetRow = nil } })) {
            if let id = store.sheetRow { TodoDetailSheet(store: store, id: id).environment(\.todoGraphCards, cards) }
        }
    }

    /// "n for you" is never cut (the iPad's column with both panels and the To do | MRs switch cut it to "1 for…"): on the
    /// header's line when it fits whole, else on a line of its own under it, as the Changes header does.
    private var header: some View {
        ViewThatFits(in: .horizontal) {
            headerLine(count: true)
            VStack(alignment: .leading, spacing: 0) {
                headerLine(count: false)
                if store.forYouCount > 0 && !(stacked && store.collapsed) {
                    forYou.padding(.leading, 14).padding(.bottom, 6).frame(maxWidth: .infinity, alignment: .leading)
                }
            }
        }
        .contentShape(Rectangle())
        .onTapGesture { if stacked && store.collapsed { store.collapsed = false } }
    }

    private var forYou: some View {
        Text("\(store.forYouCount) for you").font(.footnote).foregroundStyle(dim).lineLimit(1).fixedSize()
            .accessibilityIdentifier(TodosID.forYou)
    }

    private func headerLine(count: Bool) -> some View {
        HStack(spacing: 6) {
            if let lead { lead } else {
                Image(systemName: "checklist").font(.system(size: 15, weight: .semibold)).foregroundStyle(dim).accessibilityHidden(true)
                Text("To do").scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize()
            }
            if count && store.forYouCount > 0 { forYou }
            Spacer(minLength: 4)
            if !(stacked && store.collapsed) { TodoGraphButton(store: store, iconOnly: wide) }
            if wide && stacked {
                Button { store.collapsed.toggle() } label: {
                    Image(systemName: store.collapsed ? "chevron.up" : "chevron.down").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40)
                }
                .accessibilityIdentifier(TodosID.collapse)
                .accessibilityLabel(store.collapsed ? "Expand to-dos" : "Collapse to-dos")
            }
            if let laneControls { laneControls } else {   // a lanes window (#2008): ⋯ and ×, which never touch `isOpen`
                Button { store.isOpen = false } label: { Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40) }
                    .accessibilityIdentifier(TodosID.close).accessibilityLabel("Close to-dos")
            }
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 2)
    }

    /// The four tabs scroll sideways when the panel is narrower than they are (a 280 pt lane, large text). They are never
    /// squeezed, and never make the panel wider than its place: in a lane that cut the Done tab, the lane's × and the right
    /// end of every row off (code review of #2008).
    private var tabs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                tabButton(.open, title: store.openTitle, id: TodosID.tabOpen)
                tabButton(.claude, title: store.claudeTitle(assistant), id: TodosID.tabClaude)
                tabButton(.later, title: store.laterTitle, id: TodosID.tabLater)
                tabButton(.done, title: store.doneTitle, id: TodosID.tabDone)
            }
            .padding(.horizontal, 10).padding(.vertical, 6)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func tabButton(_ t: TodosTab, title: String, id: String) -> some View {
        let on = store.tab == t
        return Button { store.tab = t } label: {
            Text(title).font(.footnote.weight(on ? .semibold : .regular)).monospacedDigit()
                .lineLimit(1).fixedSize(horizontal: true, vertical: false)
                .padding(.horizontal, 12).frame(minHeight: 32)
                .background(on ? (theme.button ?? Color.secondary.opacity(0.2)) : Color.clear, in: Capsule())
                .overlay(Capsule().stroke(on ? Color.clear : line, lineWidth: 1))
                .foregroundStyle(on ? (theme.text ?? .primary) : dim)
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    private var assistant: String { theme.assistantName ?? "Claude" }

    private var emptyText: String {
        if store.unsupported { return "This bridge does not keep to-dos yet (update it on the Mac)." }
        if store.unreachable && !store.loaded { return "The bridge is not answering." }
        if !store.loaded { return "Loading\u{2026}" }
        if store.tab == .done { return "Nothing done yet. A to-do you mark done moves here." }
        if store.tab == .later { return "No open questions. Undecided or future ones show here, apart from what you must do now." }
        if store.tab == .claude { return "Nothing owed by \(assistant) right now. Parked or waiting work shows here." }
        return "Nothing for you right now. When Claude needs you to do something by hand, it shows here."
    }

    /// The tab's ready rows, then (#1953) a plain "Blocked n" header and the blocked rows, greyed. The empty text shows only
    /// when the tab has neither.
    @ViewBuilder private var list: some View {
        let ready = store.ready(store.tab), blocked = store.blocked(store.tab)
        if ready.isEmpty && blocked.isEmpty {
            Text(emptyText).font(.footnote).foregroundStyle(dim).padding(14)
                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                .accessibilityIdentifier(TodosID.empty)
        } else {
            ScrollViewReader { proxy in
                List {
                    ForEach(ready) { t in item(t) }
                    if !blocked.isEmpty {
                        blockedHeader(blocked.count)
                        if !store.blockedCollapsed { ForEach(blocked) { t in item(t) } }
                    }
                }
                .listStyle(.plain)
                .scrollContentBackground(.hidden)
                .environment(\.defaultMinListRowHeight, 1)
                .onAppear { scrollToRevealed(proxy) }
                .onChange(of: store.revealed) { _, _ in scrollToRevealed(proxy) }
            }
        }
    }

    /// "Blocked n" with a chevron: a tap folds the blocked rows away (or back), on every tab, kept across launches.
    private func blockedHeader(_ n: Int) -> some View {
        Button { withAnimation(.easeOut(duration: 0.2)) { store.blockedCollapsed.toggle() } } label: {
            HStack(spacing: 6) {
                Text("Blocked \(n)").font(.footnote.weight(.semibold)).monospacedDigit()
                Image(systemName: store.blockedCollapsed ? "chevron.right" : "chevron.down").font(.system(size: 11, weight: .semibold))
                Spacer(minLength: 0)
            }
            .foregroundStyle(dim)
            .padding(.horizontal, 14).padding(.top, 8)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .listRowInsets(EdgeInsets())
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
        .accessibilityLabel("Blocked \(n)")
        .accessibilityValue(store.blockedCollapsed ? "collapsed" : "expanded")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(TodosID.blockedHeader)
    }

    /// A tapped "waits on" chip or quote: scroll to that row once the tab's list has it, then forget it.
    private func scrollToRevealed(_ proxy: ScrollViewProxy) {
        guard let id = store.revealed else { return }
        if !wide { store.sheetRow = id }   // a phone opens rows in a sheet (#1999): a chip or a quote opens that one
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            if store.revealed == id { store.revealed = nil }
        }
    }

    private func item(_ t: TodoItem) -> some View {
        row(t)
            .id(t.id)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
            .listRowSeparatorTint(line.opacity(0.6))
            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                if t.handActions.contains("delete") {   // only a tap the bridge takes (todoActions)
                    Button(role: .destructive) { Task { await store.act(.delete, t.id) } } label: { Label("Delete", systemImage: "trash") }
                }
            }
            .swipeActions(edge: .leading, allowsFullSwipe: true) {   // #2013: swipe right to reply, as in Messages
                if let onAsk = store.onAsk {
                    Button { onAsk(t); if !wide { store.isOpen = false } } label: { Label("Reply", systemImage: "arrowshape.turn.up.left") }
                        .tint(theme.accent ?? .accentColor)
                        .accessibilityIdentifier(TodosID.reply(t.id))
                }
            }
    }

    private static let indent: CGFloat = 36

    @ViewBuilder private func row(_ t: TodoItem) -> some View {
        let open = store.expanded.contains(t.id)
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 4) {
                tick(t)
                rowMain(t, open: open)
            }
            if let r = t.chips.first(where: \.repeats) { repeatLine(t, r) }   // story #324
            if t.isBlocked && !(t.repeating && !t.chips.contains { !$0.unblocks && !$0.repeats }) { waitsLine(t) }
            else if !t.done && !t.blocks.isEmpty { unblocksLine(t) }
            if wide && open { TodoDetailView(store: store, t: t, wide: true).padding(.leading, Self.indent + 10) }
        }
        .padding(.trailing, 14).padding(.bottom, 10)
        .chatMenuRow()
    }

    /// The row's step number in the accent circle.
    private func stepBadge(_ t: TodoItem, _ n: Int) -> some View {
        Text("\(n)").font(.caption.weight(.bold)).monospacedDigit()
            .foregroundStyle(.white)
            .frame(minWidth: 20, minHeight: 20)
            .background(theme.accent ?? .accentColor, in: Circle())
            .accessibilityLabel("Step \(n)")
            .accessibilityIdentifier(TodosID.step(t.id))
    }

    /// The row's top line: step, title, chevron.
    private func rowTitle(_ t: TodoItem, open: Bool) -> some View {
        let color: Color = t.done || t.isBlocked ? dim : (theme.text ?? .primary)
        let chevron: String = !wide ? "chevron.right" : open ? "chevron.up" : "chevron.down"
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            if let n = store.step(t, in: store.tab) { stepBadge(t, n) }
            Text(t.title).scaledFont(size: 15, weight: .semibold)
                .strikethrough(t.done, color: dim)
                .foregroundStyle(color)
                .lineLimit(open ? nil : 2).fixedSize(horizontal: false, vertical: true)
                .multilineTextAlignment(.leading)
            Spacer(minLength: 4)
            // every row opens (#1999): its detail, or what is known about where it came from
            Image(systemName: chevron).font(.system(size: 11, weight: .semibold)).foregroundStyle(dim)
        }
    }

    /// The row's long-press menu.
    @ChatMenuBuilder private func rowMenu(_ t: TodoItem) -> [ChatMenuItem] {
        if let onAsk = store.onAsk {
            ChatMenuRow("Reply", systemImage: "arrowshape.turn.up.left") { onAsk(t); if !wide { store.isOpen = false } }
                .accessibilityIdentifier(TodosID.askAbout)
        }
        if t.isBlocked && !t.repeatPaused {
            ChatMenuRow(t.repeating ? "Run it now" : "Move to ready", systemImage: "arrow.up.to.line") { Task { await store.act(.unblock, t.id) } }
                .accessibilityIdentifier(TodosID.moveToReady)
        }
        if t.handActions.contains("pause") {   // story #324
            ChatMenuRow("Pause", systemImage: "pause.circle") { Task { await store.act(.pause, t.id) } }
                .accessibilityIdentifier(TodosID.pause)
        }
        if t.handActions.contains("resume") {
            ChatMenuRow("Resume", systemImage: "play.circle") { Task { await store.act(.resume, t.id) } }
                .accessibilityIdentifier(TodosID.resume)
        }
        if t.isOpenItem && t.handActions.contains("foryou") {
            ChatMenuRow("Move to For you", systemImage: "arrow.up.circle") { Task { await store.act(.foryou, t.id) } }
                .accessibilityIdentifier(TodosID.moveToYou)
        }
        if t.handActions.contains("delete") {
            if store.onAsk != nil { ChatMenuDivider() }
            ChatMenuRow("Delete", systemImage: "trash", role: .destructive) { Task { await store.act(.delete, t.id) } }
                .accessibilityIdentifier(TodosID.delete)
        }
    }

    /// The row's text block: title line, tags, the "closes" line; tap opens it.
    private func rowMain(_ t: TodoItem, open: Bool) -> some View {
        let shown: Bool = wide ? open : store.sheetRow == t.id
        let canForYou: Bool = t.isOpenItem && t.handActions.contains("foryou")
        let canDelete: Bool = t.handActions.contains("delete")
        return VStack(alignment: .leading, spacing: 3) {
            rowTitle(t, open: open)
            tags(t)
            if let c = t.closesLine {
                Text(c).font(.caption).foregroundStyle(dim).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(TodosID.closes(t.id))
            }
        }
        .padding(.top, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .onTapGesture { if wide { store.setExpanded(t.id, !open) } else { store.sheetRow = t.id } }
        .chatContextMenu { rowMenu(t) }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(TodosID.row(t.id))
        .accessibilityValue(shown ? "expanded" : "collapsed")
        .accessibilityAddTraits(.isButton)
        .accessibilityAction(named: "Reply") { store.onAsk?(t) }
        .accessibilityAction(named: "Move to ready") { if t.isBlocked { Task { await store.act(.unblock, t.id) } } }
        .accessibilityAction(named: "Move to For you") { if canForYou { Task { await store.act(.foryou, t.id) } } }
        .accessibilityAction(named: "Delete") { if canDelete { Task { await store.act(.delete, t.id) } } }
    }

    /// A blocked row's "waits on" line (#1953): one chip per wait, 34 pt (at least 32 pt on screen). A to-do chip opens that row (its tab, open,
    /// scrolled to); an agent chip opens the Agents panel on that agent. An agent that failed, was stopped or went quiet will
    /// not end the wait by itself: its chip is orange and says so.
    private func waitsLine(_ t: TodoItem) -> some View {
        FlowRow(spacing: 6) {
            Text("waits on").font(.caption).foregroundStyle(dim).frame(minHeight: 34)
            ForEach(Array(t.chips.filter { !$0.unblocks && !$0.repeats }.enumerated()), id: \.offset) { i, c in
                TodoWaitChip(chip: c, line: line) { follow(c) }
                    .accessibilityIdentifier(TodosID.waitChip(t.id, i))
            }
        }
        .padding(.leading, Self.indent + 10)
    }

    /// A recurring row's line (story #324): "repeats" and its schedule with the next time (or "paused", "due since …").
    private func repeatLine(_ t: TodoItem, _ c: TodoChip) -> some View {
        FlowRow(spacing: 6) {
            Text("repeats").font(.caption).foregroundStyle(dim).frame(minHeight: 34)
            TodoWaitChip(chip: c, line: line) {}
                .accessibilityIdentifier(TodosID.repeatChip(t.id))
        }
        .padding(.leading, Self.indent + 10)
    }

    /// A ready row others wait on: "unblocks" and a chip per waiting row ("#55 Upload the build"); a tap opens that row.
    private func unblocksLine(_ t: TodoItem) -> some View {
        FlowRow(spacing: 6) {
            Text("unblocks").font(.caption).foregroundStyle(dim).frame(minHeight: 34)
            ForEach(Array(t.chips.filter(\.unblocks).enumerated()), id: \.offset) { i, c in
                TodoWaitChip(chip: c, line: line) { follow(c) }
                    .accessibilityIdentifier(TodosID.unblocksChip(t.id, i))
            }
        }
        .padding(.leading, Self.indent + 10)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TodosID.unblocksLine(t.id))
    }

    /// A to-do chip opens that row; an agent chip its Agents row; a change chip its Changes row (#1999). On a phone the
    /// to-do sheet goes first, then the other sheet comes up (TodoNav).
    private func follow(_ c: TodoChip) { TodoNav.chip(store, c, wide: wide) }

    /// The round tick, 44 pt to touch: an empty circle on For you (tick it done), a filled check on Done (put it back).
    /// An issue, plan or question-card row is never ticked by hand (the bridge refuses it): a plain mark where the box is,
    /// "?" for a card (answer it in Chat), "↗" for an issue, "¶" for a plan (docs/plans/2026-12-11-app-parity.md).
    @ViewBuilder private func tick(_ t: TodoItem) -> some View {
        if t.canHandAct { tickBox(t) } else if t.repeating || t.runOf != nil {   // story #324: not due yet, or a finished run (a record)
            Image(systemName: t.runOf != nil ? "checkmark" : t.repeatPaused ? "pause" : "clock").font(.system(size: 15, weight: .semibold))
                .foregroundStyle(dim)
                .frame(width: 44, height: 44)
                .padding(.leading, 2)
                .accessibilityLabel(t.runOf != nil ? "A finished run of to-do \(t.runOf ?? 0)" : t.repeatPaused ? "Paused: Resume it to bring it back" : "Not due yet: it comes back by itself")
                .accessibilityIdentifier(TodosID.tick(t.id))
        } else {
            Text(t.isCardQuestion || t.source == "unknown" ? "?" : t.source == "issue" || t.source == "ci" ? "\u{2197}" : "\u{b6}").font(.system(size: 17, weight: .semibold))
                .foregroundStyle(dim)
                .frame(width: 44, height: 44)
                .padding(.leading, 2)
                .accessibilityLabel(t.isCardQuestion ? "A question: answer it in Chat" : t.source == "unknown" ? "From a source this app does not know: no tick" : "Done when its source says so")
                .accessibilityIdentifier(TodosID.tick(t.id))
        }
    }

    private func tickBox(_ t: TodoItem) -> some View {
        Button { Task { await store.act(t.done ? .undo : .done, t.id) } } label: {
            Image(systemName: t.done ? "checkmark.circle.fill" : "circle").font(.system(size: 20))
                .foregroundStyle(t.done ? (theme.accent ?? .accentColor) : dim)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .padding(.leading, 2)
        .accessibilityLabel(t.done ? "Not done" : "Done")
        .accessibilityIdentifier(TodosID.tick(t.id))
    }

    @ViewBuilder private func tags(_ t: TodoItem) -> some View {
        let note = t.note.map { "note #\($0)" }
        let nowReady = t.nowReady()
        let steps = t.done ? nil : t.stepsProgress   // to-do #295: "2/4 steps"
        if t.isResult || t.app != nil || note != nil || t.done || nowReady || steps != nil {
            HStack(spacing: 6) {
                if let steps {
                    Text(steps + " steps").font(.caption2.monospacedDigit().weight(.semibold)).foregroundStyle(dim)
                        .accessibilityIdentifier(TodosID.stepsDone(t.id))
                }
                if nowReady {
                    Text("Now ready").font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Color.green.opacity(0.18), in: Capsule())
                        .foregroundStyle(Color.green)
                        .accessibilityIdentifier(TodosID.readyTag(t.id))
                }
                if t.isResult {
                    Text("Result").font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background((theme.accent ?? .accentColor).opacity(0.18), in: Capsule())
                        .foregroundStyle(theme.accent ?? .accentColor)
                        .accessibilityIdentifier(TodosID.tag(t.id))
                }
                if let a = t.app { Text(a).font(.caption).foregroundStyle(dim) }
                if let note { Text(note).font(.caption).foregroundStyle(dim) }
                if t.done, let at = t.doneAt { Text(AgentRun.finishedText(at)).font(.caption).foregroundStyle(dim) }
            }
        }
    }
}
