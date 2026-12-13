import SwiftUI

/// The accessibility ids of an agent row's links (#2001).
public enum AgentLinksID {
    public static func view(_ id: String) -> String { "ai.agents.links.\(id)" }
    public static func change(_ id: String) -> String { "ai.agents.links.change.\(id)" }
    public static func openMR(_ id: String) -> String { "ai.agents.links.openmr.\(id)" }
    public static func branch(_ id: String) -> String { "ai.agents.links.branch.\(id)" }
    public static func worktree(_ id: String) -> String { "ai.agents.links.worktree.\(id)" }
    public static func commit(_ id: String, _ i: Int) -> String { "ai.agents.links.commit.\(id).\(i)" }
    public static func todo(_ id: String, _ n: Int) -> String { "ai.agents.links.todo.\(id).\(n)" }
    public static func fromMsg(_ id: String) -> String { "ai.agents.links.from.\(id)" }
}

/// What an agent row links to (#2001), joined from the other stores: its change (the Changes row; title, ref and url
/// never live on the agent row) and the open to-dos that wait on it (by its own id or the Claude agent id it took).
public struct AgentLinkInfo: Equatable, Sendable {
    public var change: ChangeItem?
    /// The change's id when the Changes list does not hold it (yet): shown, not tappable.
    public var changeID: String?
    public var todos: [TodoItem]
    /// The MR's page, only an http(s) link with a host.
    public var mrURL: URL? { AgentLinkInfo.webURL(change?.url) }

    /// An http or https URL with a host, or nil (never a file:, javascript: or app link).
    public static func webURL(_ s: String?) -> URL? {
        guard let s, let u = URL(string: s.trimmingCharacters(in: .whitespaces)), let scheme = u.scheme?.lowercased(),
              scheme == "https" || scheme == "http", let host = u.host, !host.isEmpty else { return nil }
        return u
    }
}

public extension AgentRun {
    /// Whether the row names anything to link to.
    var hasLinks: Bool { repo != nil || branch != nil || worktree != nil || change != nil || !(commits ?? []).isEmpty || fromMsg != nil }
    /// The ids a to-do wait may name this row by.
    var waitIDs: Set<String> { Set([id, aka].compactMap { $0 }) }
}

@MainActor
public extension AgentsStore {
    /// The links of one row, joined now from the Changes and To-do stores.
    func links(_ a: AgentRun) -> AgentLinkInfo {
        let c = a.change.flatMap { changes?.row($0) }
        let ids = a.waitIDs
        let waiting = (todos?.todos ?? []).filter { t in !t.done && t.waits.contains { w in w.agent.map(ids.contains) ?? false } }
        return AgentLinkInfo(change: c, changeID: a.change, todos: waiting)
    }

    /// A tap on the change: the Changes panel shows that row. Wide: in the column's lower slot; a phone: the agents sheet
    /// goes first and the Changes sheet comes up after (as the to-do detail does).
    func showChange(_ id: String, wide: Bool) {
        guard let c = changes, c.available else { return }
        c.reveal(id)
        if wide { todos?.isOpen = true; return }
        mode = .closed
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { c.isOpen = true }
    }

    /// A tap on a waiting to-do: the To-do panel opens on it.
    func showTodo(_ id: Int, wide: Bool) {
        guard let t = todos else { return }
        if let c = changes, c.lower == .changes { c.lower = .todos }
        if wide { t.reveal(id); return }
        mode = .closed
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { t.reveal(id) }
    }
}

/// The links section of an open agent row (#2001): its MR (a tap opens the Changes row; Open MR opens the forge page),
/// repo and branch, worktree, commits, the to-dos waiting on it and the message that started it. Copy buttons for the
/// branch, the path and each commit. Nothing when the row names nothing and nothing waits on it.
struct AgentLinksView: View {
    let store: AgentsStore
    let agent: AgentRun
    let wide: Bool
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.openURL) private var openURL

    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }
    private var dim: Color { theme.dim ?? .secondary }

    var body: some View {
        let info = store.links(agent), a = agent
        if a.hasLinks || !info.todos.isEmpty {
            VStack(alignment: .leading, spacing: 6) {
                if let cid = info.changeID {
                    fact(store.changes?.one ?? "MR") {
                        VStack(alignment: .leading, spacing: 6) {   // stacked: the narrow column keeps the MR's title readable
                            chip("arrow.triangle.pull", changeWords(info.change, id: cid), id: AgentLinksID.change(a.id), on: info.change != nil && store.changes?.available == true) {
                                store.showChange(cid, wide: wide)
                            }
                            if let u = info.mrURL {
                                Button { openURL(u) } label: {
                                    Label("Open \(store.changes?.one ?? "MR")", systemImage: "arrow.up.right.square").font(.footnote.weight(.semibold))
                                        .padding(.horizontal, 10).frame(minHeight: 32)
                                        .background(Color.accentColor.opacity(0.15), in: Capsule())
                                        .contentShape(Capsule())
                                }
                                .buttonStyle(.borderless)
                                .accessibilityIdentifier(AgentLinksID.openMR(a.id))
                            }
                        }
                    }
                }
                if a.repo != nil || a.branch != nil {
                    fact("Branch") {
                        HStack(spacing: 2) {
                            Text([a.repo, a.branch].compactMap { $0 }.joined(separator: " \u{b7} ")).font(.system(.footnote, design: .monospaced))
                                .lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                            if let b = a.branch { copyButton(b, label: "Copy branch name") }
                        }
                    }
                    .accessibilityIdentifier(AgentLinksID.branch(a.id))
                }
                if let w = a.worktree {
                    fact("Worktree") {
                        HStack(spacing: 2) {
                            Text(w).font(.system(.footnote, design: .monospaced)).lineLimit(2).truncationMode(.middle).textSelection(.enabled)
                            copyButton(w, label: "Copy worktree path")
                        }
                    }
                    .accessibilityIdentifier(AgentLinksID.worktree(a.id))
                }
                if let cs = a.commits, !cs.isEmpty {
                    fact(cs.count == 1 ? "Commit" : "Commits") {
                        WrapLayout(spacing: 6) {
                            ForEach(Array(cs.enumerated()), id: \.offset) { i, h in
                                chip("doc.on.doc", String(h.prefix(9)), id: AgentLinksID.commit(a.id, i), on: true, mono: true) { CopyText.put(h) }
                                    .accessibilityLabel("Copy commit \(h)")
                            }
                        }
                    }
                }
                if !info.todos.isEmpty {
                    fact("Waiting") {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(info.todos) { t in
                                chip("checklist", "#\(t.id) \(t.title)", id: AgentLinksID.todo(a.id, t.id), on: true) { store.showTodo(t.id, wide: wide) }
                            }
                        }
                    }
                }
                if let m = a.fromMsg {
                    fact("From") { Text(verbatim: "Message #\(m)").font(.footnote) }
                        .accessibilityIdentifier(AgentLinksID.fromMsg(a.id))
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(AgentLinksID.view(a.id))
        }
    }

    /// "!41 Add links · merged", or the bare id while the Changes list does not hold it.
    private func changeWords(_ c: ChangeItem?, id: String) -> String {
        guard let c else { return id }
        let state = c.state == "merged" || c.state == "closed" || c.state == "draft" ? " \u{b7} \(c.state)" : ""
        return "\(c.ref) \(c.title)\(state)"
    }

    private func fact<V: View>(_ label: String, @ViewBuilder _ value: () -> V) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(dim).frame(width: 64, alignment: .leading)
            value().frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
    }

    private func chip(_ icon: String, _ words: String, id: String, on: Bool, mono: Bool = false, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(spacing: 4) {
                Image(systemName: icon).font(.system(size: 11, weight: .semibold))
                Text(words).font(mono ? .system(.footnote, design: .monospaced) : .footnote.weight(.medium)).lineLimit(1).truncationMode(.tail)
            }
            .padding(.horizontal, 10).frame(minHeight: 32)
            .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
            .overlay(Capsule().stroke(line, lineWidth: 1))
            .contentShape(Capsule())
        }
        .buttonStyle(.borderless)
        .disabled(!on)
        .accessibilityIdentifier(id)
    }

    private func copyButton(_ text: String, label: String) -> some View {
        Button { CopyText.put(text) } label: {
            Image(systemName: "doc.on.doc").font(.system(size: 13)).frame(width: 36, height: 32).contentShape(Rectangle())
        }
        .buttonStyle(.borderless)
        .accessibilityLabel(label)
    }
}

/// Chips that wrap onto more lines.
private struct WrapLayout: Layout {
    var spacing: CGFloat
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let w = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, row: CGFloat = 0, widest: CGFloat = 0
        for s in subviews {
            let z = s.sizeThatFits(.unspecified)
            if x > 0 && x + z.width > w { y += row + spacing; x = 0; row = 0 }
            x += z.width + spacing; row = max(row, z.height); widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, w), height: y + row)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, row: CGFloat = 0
        for s in subviews {
            let z = s.sizeThatFits(.unspecified)
            if x > bounds.minX && x + z.width > bounds.maxX { y += row + spacing; x = bounds.minX; row = 0 }
            s.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(z))
            x += z.width + spacing; row = max(row, z.height)
        }
    }
}
