import SwiftUI

/// Accessibility identifiers of the Changes panel (#1977). Nothing with one of these exists on screen while the bridge holds
/// no changes (home).
public enum ChangesID {
    public static let panel = "ai.changes.panel"
    public static let close = "ai.changes.close"
    public static let collapse = "ai.changes.collapse"
    public static let empty = "ai.changes.empty"
    public static let menuItem = "ai.changes.menu"
    /// The header's "n need a look" and "checked … ago".
    public static let look = "ai.changes.look"
    public static let checked = "ai.changes.checked"
    /// The lower slot's switch (To do | Changes) and its two halves.
    public static let lowerSwitch = "ai.changes.switch"
    public static let switchTodos = "ai.changes.switch.todos"
    public static let switchChanges = "ai.changes.switch.changes"
    /// The folded "Merged and closed" group's header.
    public static let endedHeader = "ai.changes.ended"
    /// The headers over the rows to review and the watched repos' rows (#1997): "ai.changes.group.review" / ".watch".
    public static func group(_ role: String) -> String { "ai.changes.group.\(role)" }
    /// The small "review" / "watch" tag on such a row.
    public static func role(_ id: String) -> String { "ai.changes.role.\(id)" }
    public static func row(_ id: String) -> String { "ai.changes.row.\(id)" }
    public static func retarget(_ id: String) -> String { "ai.changes.retarget.\(id)" }
    public static func comments(_ id: String) -> String { "ai.changes.comments.\(id)" }
    public static func open(_ id: String) -> String { "ai.changes.open.\(id)" }
    public static func agent(_ id: String) -> String { "ai.changes.agent.\(id)" }
    // #1998: the filters
    /// The header's funnel (opens the filters sheet) and the list's "3 not shown: 2 ignored, 1 old · Filters" line.
    public static let filtersButton = "ai.changes.filters"
    public static let notShown = "ai.changes.notshown"
    /// The grey "kept: a to-do waits on it" tag on a row the filters would hide.
    public static func kept(_ id: String) -> String { "ai.changes.kept.\(id)" }
    /// "Ignore <repo>" in an opened row, and its confirmation's button.
    public static func ignoreRepo(_ id: String) -> String { "ai.changes.ignore.\(id)" }
    public static let ignoreConfirm = "ai.changes.ignore.confirm"
    /// The confirmation's question ("Ignore old-tool?") and its Cancel.
    public static let ignoreAsk = "ai.changes.ignore.ask"
    public static let ignoreLeave = "ai.changes.ignore.leave"
    public static let ignoreCancel = "ai.changes.ignore.cancel"
    /// The filters section (Settings and the sheet).
    public static let filtersSheet = "ai.changes.filters.sheet"
    public static let filtersDone = "ai.changes.filters.done"
    public static let filtersTitle = "ai.changes.filters.title"
    public static let filtersAgePicker = "ai.changes.filters.age"
    public static func filtersAge(_ days: Int) -> String { "ai.changes.filters.age.\(days)" }
    public static func filtersIgnored(_ repo: String) -> String { "ai.changes.filters.ignored.\(repo)" }
    public static func filtersRemove(_ repo: String) -> String { "ai.changes.filters.remove.\(repo)" }
    public static let filtersAdd = "ai.changes.filters.add"
    public static func filtersAddRepo(_ repo: String) -> String { "ai.changes.filters.add.\(repo)" }
    public static let filtersOther = "ai.changes.filters.other"
    public static let filtersOtherField = "ai.changes.filters.other.field"
    public static let filtersOtherAdd = "ai.changes.filters.other.add"
    public static let filtersHidden = "ai.changes.filters.hidden"
    public static let filtersError = "ai.changes.filters.error"
    /// "Fix it" on a row whose pipeline failed or that has open comments (#2006), its in-row question, Send and Cancel, and
    /// the "Sent to Claude" line after.
    public static func fix(_ id: String) -> String { "ai.changes.fix.\(id)" }
    public static let fixAsk = "ai.changes.fix.ask"
    public static let fixConfirm = "ai.changes.fix.confirm"
    public static let fixCancel = "ai.changes.fix.cancel"
    public static func fixSent(_ id: String) -> String { "ai.changes.fix.sent.\(id)" }
    /// A failed send's reason in that row, and its Retry (should-fix 4: the composer's draft is never touched).
    public static func fixError(_ id: String) -> String { "ai.changes.fix.error.\(id)" }
    public static func fixRetry(_ id: String) -> String { "ai.changes.fix.retry.\(id)" }
    /// Auto-fix (story #327), the web board's ids: a row's chip, the list's "Auto-fix: on for o/r" line, the filters
    /// sheet's read-only section, a repo's state in it, its "No open PRs of yours yet." and where it is changed.
    public static func autofixChip(_ id: String) -> String { "ai.changes.autofix.chip.\(id)" }
    public static let autofixLine = "ai.changes.filtersLine"
    public static let autofixSection = "ai.changes.autofix"
    public static func autofixRepo(_ repo: String) -> String { "ai.changes.autofix.\(repo)" }
    public static let autofixNone = "ai.changes.autofix.none"
    public static let autofixReadOnly = "ai.changes.autofix.readOnly"
}

/// The ⋯ menu's Changes item (#1977), only while the bridge holds changes: the lower slot switched to Changes on a wide
/// window, the sheet on a phone.
struct ChangesMenuItem: View {
    let store: ChangesStore
    let todos: TodosStore
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var sizeClass
    private var wide: Bool { sizeClass != .compact }
    #else
    private var wide: Bool { true }
    #endif
    var body: some View {
        if store.available {
            Button {
                if wide { store.lower = .changes; todos.isOpen = true; todos.collapsed = false } else { store.isOpen = true }
            } label: {
                Label(store.lookCount > 0 ? "\(store.many) (\(store.lookCount) \(store.lookCount == 1 ? "needs" : "need") a look)" : store.many,
                      systemImage: "arrow.triangle.branch")
            }
            .accessibilityIdentifier(ChangesID.menuItem)
        }
    }
}

/// The lower slot's switch (#1977): "To do | MRs 2", drawn in place of the panel's title while the bridge holds changes. The
/// second half carries the need-a-look count in orange. Each half is 34 pt high.
struct LowerSlotSwitch: View {
    let changes: ChangesStore
    @Environment(\.bridgeChatTheme) private var theme

    var body: some View {
        HStack(spacing: 0) {
            half(.todos, title: "To do", id: ChangesID.switchTodos)
            half(.changes, title: changes.many, id: ChangesID.switchChanges)
        }
        .padding(2)
        .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ChangesID.lowerSwitch)
    }

    private func half(_ s: LowerSlot, title: String, id: String) -> some View {
        let on = changes.lower == s, n = s == .changes ? changes.lookCount : 0
        return Button { changes.lower = s } label: {
            HStack(spacing: 4) {
                Text(title).scaledFont(size: 15, weight: on ? .semibold : .regular).lineLimit(1)
                if n > 0 { Text("\(n)").font(.caption.weight(.bold)).monospacedDigit().foregroundStyle(.orange) }
            }
            .padding(.horizontal, 12).frame(minHeight: 34)
            .foregroundStyle(on ? (theme.text ?? .primary) : (theme.dim ?? .secondary))
            .background(on ? (theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background)) : AnyShapeStyle(Color.clear), in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id)
        .accessibilityLabel(title + (n > 0 ? ", \(n) need a look" : ""))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }
}

/// The Changes panel (#1977): the merge requests / pull requests the coordinator tracks, as the bridge serves them, in tree
/// order (a change that targets another is indented under it, 14 pt a level, four levels at most on screen). A row: a dot
/// (orange = needs a look, green = open and clean, grey ring = draft, tick = merged, cross = closed), the ref and title,
/// orange tags ("Ready to retarget to main", "Parent closed"), the branches, pipeline, comment counts, approvals and the
/// agent on it. A tap opens it: the newest comments and "Open in browser". Trees that are all merged or closed fold into
/// "Merged and closed" at the bottom. The app never changes a change; every row is the forge as last seen.
/// In the lower slot (`slot` given) its open, collapsed and divider state are the To-do panel's; in a sheet, its own.
struct ChangesPanel: View {
    let store: ChangesStore
    /// The lower slot's owner (wide): close and collapse act on it. Nil: the sheet.
    var slot: TodosStore? = nil
    let wide: Bool
    var stacked = false
    var lead: AnyView? = nil
    /// False only for a still image (ImageRenderer draws no ScrollView content): the list is laid out flat.
    var scrolls = true
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.openURL) private var openURL
    @State private var showFilters = false
    /// Story #327: the read-only auto-fix sheet, from the list's "Auto-fix: … · Details" line.
    @State private var showAutofix = false
    /// The opened row whose "Ignore <repo>" waits for the confirmation (#1998): drawn in that row, never a system dialog.
    @State private var ignoring: ChangeItem?
    /// The row whose "Fix it" waits for the confirmation (#2006): drawn in that row, never a system dialog.
    @State private var fixing: String?
    @Environment(\.laneControls) private var laneControls

    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }
    private var dim: Color { theme.dim ?? .secondary }
    private var collapsed: Bool { stacked && (slot?.collapsed ?? false) }

    static let indentStep: CGFloat = 14
    static let maxIndent = 4

    var body: some View {
        VStack(spacing: 0) {
            header
            if !collapsed {
                Rectangle().fill(line).frame(height: 1)
                content
            }
        }
        .foregroundStyle(theme.text ?? .primary)
        .background(theme.background.map { AnyShapeStyle($0) } ?? AnyShapeStyle(.background))
        .onAppear { store.visible = true }
        .onDisappear { store.visible = false }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ChangesID.panel)
        .sheet(isPresented: $showFilters) { ChangesFiltersSheet(store: store) }
        .sheet(isPresented: $showAutofix) { ChangesAutofixSheet(store: store) }
    }

    private var lookText: some View {
        Text("\(store.lookCount) \(store.lookCount == 1 ? "needs" : "need") a look").font(.footnote.weight(.semibold)).foregroundStyle(.orange)
            .lineLimit(1).accessibilityIdentifier(ChangesID.look)
    }
    private var checked: some View {
        TimelineView(.periodic(from: .now, by: 30)) { ctx in
            if let t = store.checkedText(now: ctx.date) {
                Text(t).font(.caption).foregroundStyle(store.stale(now: ctx.date) ? Color.orange : dim).lineLimit(1)
                    .accessibilityIdentifier(ChangesID.checked)
            }
        }
    }

    /// With the lower slot's switch as the lead, the column has no room beside it: the look count and "checked … ago" go on
    /// a second line (collapsed: left out).
    private var header: some View {
        VStack(alignment: .leading, spacing: 0) {
            headerLine
            if lead != nil && !collapsed {
                HStack(spacing: 6) {
                    if store.lookCount > 0 { lookText }
                    Spacer(minLength: 4)
                    checked
                }
                .padding(.leading, 14).padding(.trailing, 14).padding(.bottom, 6)
            }
        }
    }

    private var headerLine: some View {
        HStack(spacing: 6) {
            if let lead { lead } else {
                Image(systemName: "arrow.triangle.branch").font(.system(size: 15, weight: .semibold)).foregroundStyle(dim).accessibilityHidden(true)
                Text(store.many).scaledFont(size: 17, weight: .semibold).lineLimit(1).fixedSize()
                if store.lookCount > 0 { lookText }
            }
            Spacer(minLength: 4)
            if lead == nil { checked }
            if store.filters != nil {   // #1998: a bridge that knows the filters
                Button { showFilters = true } label: {
                    Image(systemName: store.hidden.total > 0 ? "line.3.horizontal.decrease.circle.fill" : "line.3.horizontal.decrease.circle")
                        .font(.system(size: 16, weight: .semibold)).frame(width: 40, height: 40)
                }
                .accessibilityIdentifier(ChangesID.filtersButton)
                .accessibilityLabel("\(store.many) filters")
            }
            if wide && stacked, let slot {
                Button { slot.collapsed.toggle() } label: {
                    Image(systemName: slot.collapsed ? "chevron.up" : "chevron.down").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40)
                }
                .accessibilityIdentifier(ChangesID.collapse)
                .accessibilityLabel(slot.collapsed ? "Expand \(store.many)" : "Collapse \(store.many)")
            }
            if let laneControls { laneControls } else {   // a lanes window (#2008): ⋯ and ×, which never touch `isOpen`
                Button { if let slot { slot.isOpen = false } else { store.isOpen = false } } label: {
                    Image(systemName: "xmark").font(.system(size: 15, weight: .semibold)).frame(width: 40, height: 40)
                }
                .accessibilityIdentifier(ChangesID.close).accessibilityLabel("Close \(store.many)")
            }
        }
        .padding(.leading, 14).padding(.trailing, 6).padding(.vertical, 2)
        .contentShape(Rectangle())
        .onTapGesture { if collapsed { slot?.collapsed = false } }
    }

    private var emptyText: String {
        if store.unreachable && !store.loaded { return "The bridge is not answering." }
        if !store.loaded { return "Loading\u{2026}" }
        return "No open \(store.many.lowercased()) right now."
    }

    /// "3 not shown: 2 ignored, 1 old · Filters" (#1998), last in the list whenever the filters keep some out; a tap opens
    /// the filters. With no rows left it is the panel's empty text.
    @ViewBuilder private var notShown: some View {
        if let t = store.hiddenText {
            Button { showFilters = true } label: {
                (Text(t) + Text(" \u{b7} ") + Text("Filters").foregroundColor(.accentColor))
                    .font(.footnote).foregroundStyle(dim).multilineTextAlignment(.leading)
                    .padding(14).frame(maxWidth: .infinity, alignment: .leading).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(ChangesID.notShown)
        }
    }

    @ViewBuilder private var content: some View {
        let t = store.trees
        if t.active.isEmpty && t.ended.isEmpty {
            if store.loaded && store.hiddenText != nil {
                notShown.frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
            } else {
                Text(emptyText).font(.footnote).foregroundStyle(dim).padding(14)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .accessibilityIdentifier(ChangesID.empty)
            }
        } else if scrolls {
            ScrollViewReader { proxy in
                ScrollView { rows(t) }
                    .onAppear { scrollToRevealed(proxy) }
                    .onChange(of: store.revealed) { _, _ in scrollToRevealed(proxy) }
            }
        } else {
            rows(t).frame(maxHeight: .infinity, alignment: .top)
        }
    }

    private func rows(_ t: (active: [ChangeItem], ended: [ChangeItem])) -> some View {
        LazyVStack(alignment: .leading, spacing: 0) {
            if t.active.isEmpty {
                Text(emptyText).font(.footnote).foregroundStyle(dim).padding(14)
                    .accessibilityIdentifier(ChangesID.empty)
            }
            autofixLine
            ForEach(store.groups, id: \.role) { g in
                if let h = store.header(g.role) { groupHeader(h, role: g.role, count: g.rows.filter { $0.depth == 0 }.count) }
                ForEach(g.rows) { c in row(c).id(c.id); Rectangle().fill(line.opacity(0.6)).frame(height: 1) }
            }
            if !t.ended.isEmpty {
                endedHeader
                if !store.endedCollapsed { ForEach(t.ended) { c in row(c).id(c.id); Rectangle().fill(line.opacity(0.6)).frame(height: 1) } }
            }
            notShown
        }
    }

    /// The graph's tapped change: scroll to it once the list has it, then forget it.
    private func scrollToRevealed(_ proxy: ScrollViewProxy) {
        guard let id = store.revealed else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
            withAnimation(.easeOut(duration: 0.2)) { proxy.scrollTo(id, anchor: .center) }
            if store.revealed == id { store.revealed = nil }
        }
    }

    /// "To review 2" / "Watching 1" (#1997): a plain header over that group's trees (not foldable).
    private func groupHeader(_ title: String, role: String, count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title).font(.footnote.weight(.semibold))
            Text("\(count)").font(.footnote).monospacedDigit()
            Spacer(minLength: 0)
        }
        .foregroundStyle(dim)
        .padding(.horizontal, 14).padding(.top, 12).padding(.bottom, 2)
        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(title) \(count)")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(ChangesID.group(role))
    }

    private var endedHeader: some View {
        Button { withAnimation(.easeOut(duration: 0.2)) { store.endedCollapsed.toggle() } } label: {
            HStack(spacing: 6) {
                Image(systemName: store.endedCollapsed ? "chevron.right" : "chevron.down").font(.system(size: 11, weight: .semibold))
                Text("Merged and closed").font(.footnote.weight(.semibold))
                Text("\(store.endedCount)").font(.footnote).monospacedDigit()
                Spacer(minLength: 0)
            }
            .foregroundStyle(dim)
            .padding(.horizontal, 14).padding(.top, 8)
            .frame(maxWidth: .infinity, minHeight: 36, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Merged and closed \(store.endedCount)")
        .accessibilityValue(store.endedCollapsed ? "collapsed" : "expanded")
        .accessibilityAddTraits(.isHeader)
        .accessibilityIdentifier(ChangesID.endedHeader)
    }

    private func indent(_ c: ChangeItem) -> CGFloat { CGFloat(min(c.depth, Self.maxIndent)) * Self.indentStep }

    @ViewBuilder private func row(_ c: ChangeItem) -> some View {
        let open = store.expanded.contains(c.id)
        VStack(alignment: .leading, spacing: 4) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    dot(c)
                    Text(c.ref).scaledFont(size: 15, weight: .semibold).monospacedDigit()
                        .foregroundStyle(c.isLive ? (theme.text ?? .primary) : dim)
                    Text(c.title).scaledFont(size: 15, weight: .semibold)
                        .foregroundStyle(c.isLive ? (theme.text ?? .primary) : dim)
                        .lineLimit(open ? nil : 2).fixedSize(horizontal: false, vertical: true)
                        .multilineTextAlignment(.leading)
                    Spacer(minLength: 4)
                    if c.isReview || c.isWatch { roleTag(c) }
                    if !c.isLive { Text(c.state).font(.caption).foregroundStyle(dim) }
                }
                tags(c)
                if let k = store.keptText(c) {   // #1998: grey, never orange (nothing is wrong: something depends on it)
                    Text(k).font(.caption2.weight(.semibold))
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .overlay(Capsule().stroke(dim.opacity(0.7), lineWidth: 1))
                        .foregroundStyle(dim).lineLimit(1)
                        .accessibilityIdentifier(ChangesID.kept(c.id))
                }
                branches(c)
                facts(c)
                if c.isReview || c.isWatch, let by = c.author {
                    Text("by \(by)").font(.caption).foregroundStyle(dim).lineLimit(1)
                }
                if let a = store.agentText(c) {
                    Label(a, systemImage: "person.crop.circle").font(.caption).foregroundStyle(dim).lineLimit(1)
                        .accessibilityIdentifier(ChangesID.agent(c.id))
                }
            }
            .padding(.top, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .onTapGesture { store.setExpanded(c.id, !open) }
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier(ChangesID.row(c.id))
            .accessibilityValue(open ? "expanded" : "collapsed")
            .accessibilityAddTraits(.isButton)
            autofixChip(c)
            fixLine(c)
            if open { detail(c) }
        }
        .padding(.leading, 14 + indent(c)).padding(.trailing, 14).padding(.bottom, 10)
    }

    /// Orange = needs a look, green = open and clean, grey ring = draft, tick = merged, grey cross = closed. Never colour
    /// alone: each has its own shape.
    @ViewBuilder private func dot(_ c: ChangeItem) -> some View {
        Group {
            switch c.state {
            case "merged": Image(systemName: "checkmark.circle.fill").foregroundStyle(dim)
            case "closed": Image(systemName: "xmark.circle").foregroundStyle(dim)
            default:
                if c.needsLook { Image(systemName: "exclamationmark.circle.fill").foregroundStyle(.orange) }
                else if c.isDraft { Image(systemName: "circle.dashed").foregroundStyle(dim) }
                else { Image(systemName: "circle.fill").foregroundStyle(.green) }
            }
        }
        .font(.system(size: 12, weight: .semibold))
        .accessibilityLabel(c.needsLook ? "needs a look" : c.state)
    }

    @ViewBuilder private func tags(_ c: ChangeItem) -> some View {
        if c.retarget || c.parentClosed {
            HStack(spacing: 6) {
                if c.retarget {
                    tag(c.retargetTo.map { "Ready to retarget to \($0)" } ?? "Ready to retarget")
                        .accessibilityIdentifier(ChangesID.retarget(c.id))
                }
                if c.parentClosed { tag("Parent closed") }
            }
        }
    }

    /// "review" / "watch" (#1997): grey, small, never orange (it is who the change is for, not something wrong).
    private func roleTag(_ c: ChangeItem) -> some View {
        Text(c.role).font(.caption2.weight(.semibold))
            .padding(.horizontal, 6).padding(.vertical, 1)
            .overlay(Capsule().stroke(dim.opacity(0.7), lineWidth: 1))
            .foregroundStyle(dim)
            .fixedSize()
            .accessibilityIdentifier(ChangesID.role(c.id))
    }

    private func tag(_ s: String) -> some View {
        Text(s).font(.caption.weight(.semibold))
            .padding(.horizontal, 8).padding(.vertical, 2)
            .background(Color.orange.opacity(0.16), in: Capsule())
            .overlay(Capsule().stroke(Color.orange.opacity(0.7), lineWidth: 1))
            .foregroundStyle(Color.orange)
    }

    /// "shop-api  feature/rate-limit → !40, then main" (a row under a tracked parent), or "source → target".
    @ViewBuilder private func branches(_ c: ChangeItem) -> some View {
        let to: String? = {
            if let p = store.parentRef(c) { return p + (c.then.map { ", then " + $0 } ?? "") }
            if let o = c.orphan { return ChangeItem.defaultRef(o) + (c.target.map { " (" + $0 + ")" } ?? "") }
            return c.target
        }()
        if c.repo != nil || c.source != nil || to != nil {
            HStack(spacing: 6) {
                if let r = c.repo { Text(r).font(.caption).foregroundStyle(dim).lineLimit(1).fixedSize() }
                Text([c.source, to].compactMap { $0 }.joined(separator: " \u{2192} "))
                    .font(.caption).foregroundStyle(dim).lineLimit(1).truncationMode(.middle)
            }
        }
    }

    /// "pipeline failed  3 open / 7  approvals 1/2", and "conflicts".
    @ViewBuilder private func facts(_ c: ChangeItem) -> some View {
        let p = c.pipeline.flatMap { $0 == "none" ? nil : $0 }
        if p != nil || c.comments != nil || c.approvals != nil || c.conflicts {
            HStack(spacing: 10) {
                if let p { Text("pipeline \(p)").foregroundStyle(p == "failed" && c.isLive ? Color.orange : dim) }
                if let m = c.comments { Text("\(m.open) open / \(m.total)").monospacedDigit().foregroundStyle(m.open > 0 && c.isLive ? Color.orange : dim) }
                if let a = c.approvals { Text("approvals \(a.have)" + (a.need.map { "/\($0)" } ?? "")).monospacedDigit().foregroundStyle(dim) }
                if c.conflicts { Text("conflicts").foregroundStyle(c.isLive ? Color.orange : dim) }
            }
            .font(.caption).lineLimit(1)
        }
    }

    /// The opened row: the newest comments (author, age, where; the text up to 4 lines, a tap for all of it; resolved ones
    /// dim), how many are shown, and "Open in browser".
    @ViewBuilder private func detail(_ c: ChangeItem) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Rectangle().fill(line).frame(height: 1)
            if let m = c.comments {
                Text("Comments (\(m.open) open of \(m.total)" + (m.latest.isEmpty ? ")" : ", newest \(m.latest.count) shown)"))
                    .font(.caption.weight(.semibold)).foregroundStyle(dim)
                ForEach(Array(m.latest.enumerated()), id: \.offset) { _, k in CommentView(comment: k) }
            } else {
                Text("No comments seen.").font(.caption).foregroundStyle(dim)
            }
            HStack(spacing: 8) {
                if let u = c.url, let url = URL(string: u) {
                    Button { openURL(url) } label: {
                        Label("Open in browser", systemImage: "safari").font(.footnote.weight(.medium))
                            .padding(.horizontal, 12).frame(minHeight: 34)
                            .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(ChangesID.open(c.id))
                }
                if store.filters != nil, let r = c.repo, !(store.filters?.ignoreRepos.contains { $0.lowercased() == r.lowercased() } ?? false) {
                    Button { ignoring = c } label: {
                        Label("Ignore \(r)", systemImage: "eye.slash").font(.footnote.weight(.medium)).lineLimit(1)
                            .padding(.horizontal, 12).frame(minHeight: 34)
                            .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
                            .contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(ChangesID.ignoreRepo(c.id))
                }
            }
            if ignoring?.id == c.id, let r = c.repo { ignoreConfirm(repo: r) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(ChangesID.comments(c.id))
    }
}

extension ChangesPanel {
    #if os(iOS)
    static let touchHeight: CGFloat = 44   // the style guide's touch target
    #else
    static let touchHeight: CGFloat = 36
    #endif

    /// "Auto-fix: on for o/r · Details" (story #327), first in the list while the bridge serves auto-fix: a tap opens the
    /// read-only auto-fix sheet (each repo's state in words). The switch itself is the Mac's board's.
    @ViewBuilder var autofixLine: some View {
        if let t = store.autofixSummary {
            Button { showAutofix = true } label: {
                (Text(t) + Text(" \u{b7} ") + Text(store.autofix?.repos.isEmpty == false ? "Details" : "What is this?").foregroundColor(.accentColor))
                    .font(.footnote).foregroundStyle(theme.dim ?? .secondary).multilineTextAlignment(.leading)
                    .padding(.horizontal, 14).frame(maxWidth: .infinity, minHeight: Self.touchHeight, alignment: .leading)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(ChangesID.autofixLine)
            .accessibilityHint("Shows which repos auto-fix is on for")
        }
    }

    /// The auto-fix chip (story #327): a Secondary button, words that carry the state (queued, running, gave up) with a
    /// symbol; gave-up in warn. A tap opens its to-do in To do.
    @ViewBuilder func autofixChip(_ c: ChangeItem) -> some View {
        if let a = c.autofix {
            let warn = Color(red: 0xE8 / 255, green: 0x9A / 255, blue: 0x4B / 255)   // tokens.json `warn`
            let icon = a.gaveUp ? "exclamationmark.triangle" : a.state == "running" ? "hammer" : "clock"
            Button { store.openAutofixTodo(c) } label: {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Image(systemName: icon).accessibilityHidden(true)
                    Text(a.text).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 4)
                    if store.openTodo != nil {   // a tap opens the to-do (review round 1: say it can be tapped)
                        Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).accessibilityHidden(true)
                    }
                }
                .font(.footnote.weight(.medium))
                .foregroundStyle(a.gaveUp ? warn : (theme.text ?? .primary))
                .padding(.horizontal, 12).padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: Self.touchHeight, alignment: .leading)
                .background(theme.button ?? Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 10))
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(a.gaveUp ? warn.opacity(0.8) : (theme.border ?? Color.secondary.opacity(0.35)), lineWidth: 1))
                .contentShape(RoundedRectangle(cornerRadius: 10))
            }
            .buttonStyle(.plain)
            .disabled(store.openTodo == nil)
            .accessibilityIdentifier(ChangesID.autofixChip(c.id))
            .accessibilityHint(store.openTodo == nil ? "" : "Opens to-do \(a.todo)")
        }
    }

    /// "Fix it" (#2006): one chat message to the coordinator naming the change and why ("Fix change shop/api!41: pipeline
    /// failed"). A tap asks in the row first (Cancel first, so a second tap in the same place cannot send); nothing starts
    /// by itself. After the send: "Sent to Claude" until the reason changes.
    @ViewBuilder func fixLine(_ c: ChangeItem) -> some View {
        if store.canFix(c), let m = ChangesStore.fixMessage(c) {
            if fixing == c.id {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Send Claude this?").font(.footnote.weight(.semibold)).accessibilityIdentifier(ChangesID.fixAsk)
                    Text(m).font(.footnote.monospaced()).foregroundStyle(theme.dim ?? .secondary).fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 8) {
                        Button { fixing = nil } label: {
                            Text("Cancel").font(.footnote.weight(.medium)).padding(.horizontal, 14).frame(minHeight: 40)
                                .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule()).contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(ChangesID.fixCancel)
                        Button { fixing = nil; Task { await store.fix(c.id) } } label: {
                            Text("Send").font(.footnote.weight(.semibold)).padding(.horizontal, 14).frame(minHeight: 40)
                                .foregroundStyle(.white).background(Color.accentColor, in: Capsule()).contentShape(Capsule())
                        }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier(ChangesID.fixConfirm)
                    }
                }
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .overlay(RoundedRectangle(cornerRadius: 10).stroke(theme.border ?? Color.secondary.opacity(0.35), lineWidth: 1))
            } else if let why = store.fixError[c.id], !store.fixSending.contains(c.id) {
                // A failed send (should-fix 4): the reason and a Retry in this row; the composer's draft is never touched.
                HStack(spacing: 8) {
                    Text("Not sent: " + why).font(.caption).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier(ChangesID.fixError(c.id))
                    Button { Task { await store.fix(c.id) } } label: {
                        Text("Retry").font(.footnote.weight(.medium)).padding(.horizontal, 12).frame(minHeight: 34)
                            .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule()).contentShape(Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier(ChangesID.fixRetry(c.id))
                }
            } else {
                Button { fixing = c.id } label: {
                    Label(store.fixSending.contains(c.id) ? "Sending..." : "Fix it", systemImage: "wrench.and.screwdriver")
                        .font(.footnote.weight(.medium)).lineLimit(1)
                        .padding(.horizontal, 12).frame(minHeight: 34)
                        .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.fixSending.contains(c.id))
                .accessibilityIdentifier(ChangesID.fix(c.id))
            }
        } else if let sent = store.fixSent[c.id], sent == ChangesStore.fixMessage(c) {
            Label("Sent to Claude", systemImage: "checkmark").font(.caption).foregroundStyle(dim)
                .accessibilityIdentifier(ChangesID.fixSent(c.id))
        }
    }

    /// "Ignore old-tool? Its 2 MRs leave the list" with Cancel and Ignore, in the opened row (no native dialog: the
    /// library's rule). It opens on its own line under the button that asked, Cancel first, so a second tap in the same
    /// place cannot confirm.
    func ignoreConfirm(repo r: String) -> some View {
        let n = store.leaveCount(r)   // the bridge's dry run (to-do #195); nil until it answers
        return VStack(alignment: .leading, spacing: 8) {
            Text("Ignore \(r)?").font(.footnote.weight(.semibold)).accessibilityIdentifier(ChangesID.ignoreAsk)
            Text((n.map { "Its \($0) \($0 == 1 ? store.one : store.many) \($0 == 1 ? "leaves" : "leave") the list" } ?? "Its \(store.many) leave the list")
                 + " (every repo with that name). Undo in Settings.")
                .font(.footnote).foregroundStyle(theme.dim ?? .secondary).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(ChangesID.ignoreLeave)
            HStack(spacing: 8) {
                Button { ignoring = nil } label: {
                    Text("Cancel").font(.footnote.weight(.medium)).padding(.horizontal, 14).frame(minHeight: 40)
                        .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule()).contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(ChangesID.ignoreCancel)
                Button { ignoring = nil; Task { await store.setFilters(ChangeFiltersPatch(ignoreAdd: [r])) } } label: {
                    Text("Ignore").font(.footnote.weight(.semibold)).padding(.horizontal, 14).frame(minHeight: 40)
                        .foregroundStyle(.white).background(Color.accentColor, in: Capsule()).contentShape(Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(ChangesID.ignoreConfirm)
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(RoundedRectangle(cornerRadius: 10).stroke(theme.border ?? Color.secondary.opacity(0.35), lineWidth: 1))
        .task(id: r) { await store.loadLeave(r) }
    }
}

/// One comment: "dana · 20m ago · src/limit.ts:88", then the text (4 lines; a tap shows all of it). Resolved ones dim.
private struct CommentView: View {
    let comment: ChangeComment
    @State private var full = false
    @Environment(\.bridgeChatTheme) private var theme
    private var dim: Color { theme.dim ?? .secondary }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(([comment.author] + [comment.at.map { ChangesStore.age($0) }, comment.where, comment.resolved ? "resolved" : nil].compactMap { $0 })
                .joined(separator: " \u{b7} "))
                .font(.caption.weight(.semibold)).foregroundStyle(dim).lineLimit(1).truncationMode(.middle)
            Text(comment.text).font(.footnote)
                .foregroundStyle(comment.resolved ? dim : (theme.text ?? .primary))
                .lineLimit(full ? nil : 4).fixedSize(horizontal: false, vertical: true)
                .padding(.leading, 10)
        }
        .contentShape(Rectangle())
        .onTapGesture { full.toggle() }
    }
}
