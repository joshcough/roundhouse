import SwiftUI

/// Accessibility identifiers of a to-do's detail view (#1999): the expanded row (iPad, Mac) and the sheet (iPhone).
public enum TodoDetailID {
    public static func view(_ id: Int) -> String { "ai.todos.info.\(id)" }
    /// "No details were saved for this one." (an old row, or one added with --no-detail).
    public static func none(_ id: Int) -> String { "ai.todos.info.none.\(id)" }
    /// Reply (#2013; was Ask Claude about this): the row quoted above the chat's box ("Re: to-do #n"), as the long-press item does.
    public static func ask(_ id: Int) -> String { "ai.todos.info.ask.\(id)" }
    public static func kind(_ id: Int) -> String { "ai.todos.info.kind.\(id)" }
    public static func from(_ id: Int) -> String { "ai.todos.info.from.\(id)" }
    public static func agent(_ id: Int) -> String { "ai.todos.info.agent.\(id)" }
    public static func change(_ id: Int) -> String { "ai.todos.info.change.\(id)" }
    public static func branch(_ id: Int) -> String { "ai.todos.info.branch.\(id)" }
    /// "Details", closed: how it was checked, its commits, branch and paths (to-do #2666).
    public static func proof(_ id: Int) -> String { "ai.todos.proof.\(id)" }
    public static func worktree(_ id: Int) -> String { "ai.todos.info.worktree.\(id)" }
    public static func commit(_ id: Int, _ i: Int) -> String { "ai.todos.info.commit.\(id).\(i)" }
    public static func note(_ id: Int) -> String { "ai.todos.info.note.\(id)" }
    public static func wait(_ id: Int, _ i: Int) -> String { "ai.todos.info.wait.\(id).\(i)" }
    public static func unblocks(_ id: Int, _ i: Int) -> String { "ai.todos.info.unblocks.\(id).\(i)" }
    public static func why(_ id: Int) -> String { "ai.todos.why.\(id)" }
    public static func steps(_ id: Int) -> String { "ai.todos.steps.\(id)" }
    public static func doneWhen(_ id: Int) -> String { "ai.todos.donewhen.\(id)" }
    /// To-do #295: a step's checkbox, its "tells Claude" mark, an input step's field and its value once ticked (n 1-based).
    public static func stepTick(_ id: Int, _ n: Int) -> String { "ai.todos.steptick.\(id).\(n)" }
    public static func stepTell(_ id: Int, _ n: Int) -> String { "ai.todos.steptell.\(id).\(n)" }
    public static func stepInput(_ id: Int, _ n: Int) -> String { "ai.todos.stepinput.\(id).\(n)" }
    public static func stepValue(_ id: Int, _ n: Int) -> String { "ai.todos.stepvalue.\(id).\(n)" }
    public static let sheet = "ai.todos.sheet"
    public static let sheetTick = "ai.todos.sheet.tick"
    public static let sheetClose = "ai.todos.sheet.close"
}

/// Where a tap in a to-do goes (a chip, a detail link): another row, an agent's row, a change's row. On a phone the to-do
/// sheet (and a detail sheet over it) goes first and the other sheet comes up after, as the graph's boxes do.
@MainActor enum TodoNav {
    /// On a phone the open sheet swaps to that row (the panel's reveal sets it), never closing first.
    static func todo(_ store: TodosStore, _ id: Int) { store.reveal(id) }
    static func agent(_ store: TodosStore, _ a: String, wide: Bool) {
        guard let show = store.onShowAgent else { return }
        store.sheetRow = nil
        if wide { show(a); return }
        store.isOpen = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { show(a) }
    }
    static func change(_ store: TodosStore, _ id: String, wide: Bool) {
        guard let c = store.changes, c.available else { return }
        store.sheetRow = nil
        c.reveal(id)
        if wide { store.isOpen = true; return }
        store.isOpen = false
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { c.isOpen = true }
    }
    /// A served chip (to-do #195): the row its kind and id name; a kind this app does not know goes nowhere.
    static func chip(_ store: TodosStore, _ c: TodoChip, wide: Bool) {
        switch c.kind {
        case "todo": if let id = Int(c.id) { todo(store, id) }
        case "agent": agent(store, c.id, wide: wide)
        case "change": change(store, c.id, wide: wide)
        default: break
        }
    }
}

/// A to-do opened (#1999, #2000): its detail with links, or "No details were saved for this one.", and Reply (#2013);
/// then what it is and when it was made, where it came from (the message, the agent, the app), the repo, branch, worktree,
/// change, link, commits and files it names, what it waits on and unblocks (the sheet only: the row shows those chips
/// already) and its note. Every link is a tap to that row; nothing here runs anything.
struct TodoDetailView: View {
    let store: TodosStore
    let t: TodoItem
    let wide: Bool
    /// The sheet: the waits and unblocks chips are drawn here too.
    var inSheet = false
    @Environment(\.bridgeChatTheme) private var theme
    /// To-do #295: input steps' fields as typed, by step number.
    @State private var drafts: [Int: String] = [:]
    @FocusState private var focused: Int?

    private var line: Color { theme.border ?? Color.secondary.opacity(0.35) }
    private var dim: Color { theme.dim ?? .secondary }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if t.hasParts { parts } else if t.hasDetail { if !told.shown.isEmpty { lines(told.shown) } } else { none }
            replyButton
            facts
            if hasProof { DetailsFoldView(id: TodoDetailID.proof(t.id)) { proof } }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TodoDetailID.view(t.id))
    }

    // MARK: the proof, folded (to-do #2666)

    /// The words he reads and the ones that wait under Details: how the work was checked, commits, paths, the worker.
    private var told: DetailsFold.Fold { DetailsFold.todo((t.hasParts ? t.why : t.detail) ?? "") }

    private var hasProof: Bool {
        !told.details.isEmpty || t.from?.repo != nil || t.from?.branch != nil || t.from?.worktree != nil
            || !(t.from?.commits ?? []).isEmpty || !(t.from?.files ?? []).isEmpty
    }

    // MARK: the detail, or nothing saved

    private func lines(_ d: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(Array(TodoItem.lines(d).enumerated()), id: \.offset) { i, l in
                if l.command {
                    HStack(alignment: .top, spacing: 4) {
                        Text(l.text).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        copyButton(l.text, label: "Copy command").accessibilityIdentifier(TodosID.copy(t.id, i))
                    }
                    .padding(.leading, 8).padding(.vertical, 2)
                    .background(theme.button ?? Color.secondary.opacity(0.15), in: RoundedRectangle(cornerRadius: 6))
                } else {
                    Text(l.text.isEmpty ? AttributedString(" ") : TodoText.inline(l.text))
                        .font(.footnote).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TodosID.detail(t.id))
    }

    /// To-do #283: a short Why line, the steps as a numbered list, a Done-when line.
    private var parts: some View {
        VStack(alignment: .leading, spacing: 6) {
            if t.why != nil, !told.shown.isEmpty { part("Why", told.shown).accessibilityIdentifier(TodoDetailID.why(t.id)) }
            if !t.steps.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(t.steps.enumerated()), id: \.offset) { i, s in
                        if t.stepTicks { checkStep(i, s) } else {
                            HStack(alignment: .firstTextBaseline, spacing: 6) {
                                Text("\(i + 1).").font(.footnote.monospacedDigit().weight(.semibold)).foregroundStyle(dim)
                                    .frame(minWidth: 18, alignment: .trailing)
                                Text(TodoText.inline(s)).font(.footnote).textSelection(.enabled)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(TodoDetailID.steps(t.id))
            }
            if let d = t.doneWhen { part("Done when", d).accessibilityIdentifier(TodoDetailID.doneWhen(t.id)) }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(TodosID.detail(t.id))
    }

    /// To-do #295: a step with its checkbox. Ticking the last unticked one closes the row; a tell step's tick messages
    /// Claude. An input step has a one-line field (never for a password or a key): its box waits for a value, and Return
    /// in the field (or leaving it) ticks the step with that value, which goes to Claude.
    private func checkStep(_ i: Int, _ s: String) -> some View {
        let n = i + 1, st = t.stepAt(i)
        let draft = drafts[n] ?? ""
        let waiting = !st.done && st.input != nil && draft.trimmingCharacters(in: .whitespaces).isEmpty
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            Button {
                Task { await store.tickStep(t.id, step: n, done: !st.done, value: st.done ? nil : drafts[n]) }
            } label: {
                Image(systemName: st.done ? "checkmark.square.fill" : "square").font(.body)
                    .frame(minWidth: 28, minHeight: 28).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(waiting)
            .accessibilityLabel(st.done ? "Mark step \(n) not done" : "Mark step \(n) done")
            .accessibilityValue(st.done ? "done" : "not done")
            .accessibilityIdentifier(TodoDetailID.stepTick(t.id, n))
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("\(n).").font(.footnote.monospacedDigit().weight(.semibold)).foregroundStyle(dim)
                    Text(TodoText.inline(s)).font(.footnote).textSelection(.enabled)
                        .strikethrough(st.done, color: dim).foregroundStyle(st.done ? dim : .primary)
                        .fixedSize(horizontal: false, vertical: true)
                    if st.tell {
                        Text("tells Claude").font(.caption2).foregroundStyle(dim)
                            .padding(.horizontal, 6).overlay(Capsule().stroke(line))
                            .accessibilityIdentifier(TodoDetailID.stepTell(t.id, n))
                    }
                }
                if let label = st.input {
                    if st.done {
                        (Text(label + ": ").foregroundStyle(dim) + Text(st.value ?? "").font(.footnote.monospaced()))
                            .font(.footnote).textSelection(.enabled)
                            .accessibilityIdentifier(TodoDetailID.stepValue(t.id, n))
                    } else {
                        TextField(label + " (not for passwords or keys)", text: Binding(get: { drafts[n] ?? "" }, set: { drafts[n] = $0 }))
                            .textFieldStyle(.roundedBorder).font(.footnote)
                            .autocorrectionDisabled()
                            .focused($focused, equals: n)
                            .onSubmit { commit(n) }
                            .onChange(of: focused) { was, now in if was == n && now != n { commit(n) } }
                            .frame(maxWidth: 360)
                            .accessibilityIdentifier(TodoDetailID.stepInput(t.id, n))
                    }
                }
            }
        }
    }

    /// Return in (or leaving) an input step's field: the step ticks with the value, when there is one.
    private func commit(_ n: Int) {
        let v = (drafts[n] ?? "").trimmingCharacters(in: .whitespaces)
        guard !v.isEmpty, !t.stepAt(n - 1).done else { return }
        Task { await store.tickStep(t.id, step: n, done: true, value: v); drafts[n] = nil }
    }

    private func part(_ label: String, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label).font(.footnote.weight(.semibold)).foregroundStyle(dim)
            Text(TodoText.inline(text)).font(.footnote).textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    private var none: some View {
        Text("No details were saved for this one.").font(.footnote).foregroundStyle(dim)
            .accessibilityIdentifier(TodoDetailID.none(t.id))
    }

    /// Reply (#2013): on every row's detail, not only a bare one. The chat's box with "Re: to-do #n" over it; he asks a
    /// question about it or says "start this", and the send carries the row's number.
    @ViewBuilder private var replyButton: some View {
        if let onAsk = store.onAsk {
            Button {
                store.sheetRow = nil
                onAsk(t)
                if !wide { store.isOpen = false }
            } label: {
                Label("Reply", systemImage: "arrowshape.turn.up.left").font(.footnote.weight(.semibold))
                    .padding(.horizontal, 12).frame(minHeight: 36)
                    .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
                    .contentShape(Capsule())
            }
            .buttonStyle(.borderless)
            .accessibilityLabel("Reply to to-do \(t.id)")
            .accessibilityHint("Ask about it or say what to do, in the chat")
            .accessibilityIdentifier(TodoDetailID.ask(t.id))
        }
    }

    private var proof: some View {
        let f = t.from
        return VStack(alignment: .leading, spacing: 6) {
            if !told.details.isEmpty {
                Text(TodoText.inline(told.details)).font(.footnote).foregroundStyle(dim).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let f, f.repo != nil || f.branch != nil {
                fact("Branch") {
                    Text([f.repo, f.branch].compactMap { $0 }.joined(separator: " \u{b7} ")).font(.system(.footnote, design: .monospaced))
                        .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }
                .accessibilityIdentifier(TodoDetailID.branch(t.id))
            }
            if let w = f?.worktree {
                fact("Worktree") {
                    HStack(alignment: .top, spacing: 4) {
                        Text(w).font(.system(.footnote, design: .monospaced)).textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                        copyButton(w, label: "Copy worktree path")
                    }
                }
                .accessibilityIdentifier(TodoDetailID.worktree(t.id))
            }
            if let cs = f?.commits, !cs.isEmpty {
                fact(cs.count == 1 ? "Commit" : "Commits") {
                    FlowRow(spacing: 6) {
                        ForEach(Array(cs.enumerated()), id: \.offset) { i, sha in
                            Button { CopyText.put(sha) } label: {
                                Text(TodoFrom.short(sha)).font(.system(.footnote, design: .monospaced))
                                    .padding(.horizontal, 8).frame(minHeight: 30)
                                    .overlay(Capsule().stroke(line, lineWidth: 1)).contentShape(Capsule())
                            }
                            .buttonStyle(.borderless)
                            .accessibilityLabel("Copy commit \(TodoFrom.short(sha))")
                            .accessibilityIdentifier(TodoDetailID.commit(t.id, i))
                        }
                    }
                }
            }
            if let fs = f?.files, !fs.isEmpty {
                fact("Files") {
                    VStack(alignment: .leading, spacing: 2) {
                        ForEach(Array(fs.enumerated()), id: \.offset) { _, p in
                            Text(p).font(.system(.caption, design: .monospaced)).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    // MARK: the facts

    @ViewBuilder private var facts: some View {
        let f = t.from
        VStack(alignment: .leading, spacing: 6) {
            fact("Kind") {
                Text(kindText + " \u{b7} made " + Self.when(t.created)).font(.footnote)
            }
            .accessibilityIdentifier(TodoDetailID.kind(t.id))
            if let f, f.msg != nil || f.agent != nil || f.app != nil {
                fact("From") {
                    FlowRow(spacing: 6) {
                        if let m = f.msg { Text("message #\(m)").font(.footnote) }
                        if let a = f.agent {
                            linkChip("person.crop.circle", "agent " + (f.label ?? a), id: TodoDetailID.agent(t.id), on: store.onShowAgent != nil) {
                                TodoNav.agent(store, a, wide: wide)
                            }
                        }
                        if let app = f.app { Text("in " + app).font(.footnote).foregroundStyle(dim) }
                    }
                }
                .accessibilityIdentifier(TodoDetailID.from(t.id))
            }
            if let c = store.changeID(t) {
                fact("Change") {
                    if store.changeGone(c) {   // pruned or removed: plain words, never a chip that leads nowhere
                        Text(store.changeLinkText(c) + " \u{b7} gone").font(.footnote).foregroundStyle(dim)
                            .accessibilityIdentifier(TodoDetailID.change(t.id))
                    } else {
                        linkChip("arrow.triangle.branch", store.changeLinkText(c), id: TodoDetailID.change(t.id), on: store.changes?.available == true) {
                            TodoNav.change(store, c, wide: wide)
                        }
                    }
                }
            }
            if let u = f?.url, let url = URL(string: u) {
                fact("Link") { Link(u, destination: url).font(.footnote).lineLimit(2).truncationMode(.middle) }
            }
            let waitChips = t.chips.filter { !$0.unblocks }, unblockChips = t.chips.filter(\.unblocks)
            if inSheet && !waitChips.isEmpty {
                fact("Waits on") {
                    FlowRow(spacing: 6) {
                        ForEach(Array(waitChips.enumerated()), id: \.offset) { i, c in
                            TodoWaitChip(chip: c, line: line) { TodoNav.chip(store, c, wide: wide) }
                                .accessibilityIdentifier(TodoDetailID.wait(t.id, i))
                        }
                    }
                }
            }
            if inSheet && !t.done && !unblockChips.isEmpty {
                fact("Unblocks") {
                    FlowRow(spacing: 6) {
                        ForEach(Array(unblockChips.enumerated()), id: \.offset) { i, c in
                            TodoWaitChip(chip: c, line: line) { TodoNav.chip(store, c, wide: wide) }
                                .accessibilityIdentifier(TodoDetailID.unblocks(t.id, i))
                        }
                    }
                }
            }
            if let n = t.note {
                fact("Note") { Text("note #\(n)").font(.footnote) }.accessibilityIdentifier(TodoDetailID.note(t.id))
            }
        }
    }

    private var kindText: String {
        switch t.kind {
        case "result": return "Result"
        case "for-claude": return "For " + (theme.assistantName ?? "Claude")
        case "open": return "Open question"
        default: return "For you"
        }
    }

    /// "2:02 PM", "Yesterday 9:10 AM", "Dec 9 2:02 PM" (the Agents panel's words); nothing known: "at an unknown time".
    static func when(_ ms: Double, now: Date = Date()) -> String {
        ms > 0 ? AgentRun.finishedText(ms, now: now) : "at an unknown time"
    }

    private func fact<V: View>(_ label: String, @ViewBuilder _ value: () -> V) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label).font(.caption.weight(.semibold)).foregroundStyle(dim).frame(width: 70, alignment: .leading)
            value().frame(maxWidth: .infinity, alignment: .leading)
        }
        .accessibilityElement(children: .contain)
    }

    private func linkChip(_ icon: String, _ words: String, id: String, on: Bool, tap: @escaping () -> Void) -> some View {
        Button(action: tap) {
            HStack(spacing: 4) {
                Image(systemName: icon).font(.system(size: 11, weight: .semibold))
                Text(words).font(.footnote.weight(.medium)).lineLimit(1).truncationMode(.tail)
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

/// The phone's detail sheet (#1999): the title, the tick (Done, and Not done to undo), Close, then the detail view.
struct TodoDetailSheet: View {
    let store: TodosStore
    let id: Int
    @Environment(\.bridgeChatTheme) private var theme
    @Environment(\.todoGraphCards) private var cards

    var body: some View {
        let t = store.todos.first { $0.id == id }
        VStack(spacing: 0) {
        cards   // the window's Allow/Deny and question cards: this sheet covers them, so it draws them on top (as the Graph cover)
        NavigationStack {
            ScrollView {
                if let t {
                    VStack(alignment: .leading, spacing: 12) {
                        Text(t.title).scaledFont(size: 17, weight: .semibold).fixedSize(horizontal: false, vertical: true)
                            .strikethrough(t.done)
                        Button { Task { await store.act(t.done ? .undo : .done, t.id) } } label: {
                            Label(t.done ? "Not done (put it back)" : "Done", systemImage: t.done ? "arrow.uturn.backward.circle" : "checkmark.circle")
                                .font(.footnote.weight(.semibold))
                                .padding(.horizontal, 12).frame(minHeight: 36)
                                .background(theme.button ?? Color.secondary.opacity(0.15), in: Capsule())
                                .contentShape(Capsule())
                        }
                        .buttonStyle(.borderless)
                        .accessibilityIdentifier(TodoDetailID.sheetTick)
                        .accessibilityValue(t.done ? "done" : "open")
                        if let e = store.actionError { Text(e).font(.footnote).foregroundStyle(.red) }
                        TodoDetailView(store: store, t: t, wide: false, inSheet: true)
                    }
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                } else {
                    Text("This to-do is gone.").font(.footnote).foregroundStyle(theme.dim ?? .secondary).padding(16)
                }
            }
            .navigationTitle("To-do #\(id)")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Close") { store.sheetRow = nil }.accessibilityIdentifier(TodoDetailID.sheetClose)
                }
            }
        }
        }
        .foregroundStyle(theme.text ?? .primary)
        .accessibilityIdentifier(TodoDetailID.sheet)
        .presentationDetents([.medium, .large])
    }
}

/// A to-do's words (to-do #283): text in backticks monospaced, http(s) links tappable, never anything else.
enum TodoText {
    static func inline(_ s: String) -> AttributedString {
        var out = AttributedString()
        let pieces = s.components(separatedBy: "`")
        for (i, p) in pieces.enumerated() where !p.isEmpty {
            if i % 2 == 1 && i < pieces.count - 1 {   // between a pair of backticks; an unpaired one stays as words
                var a = AttributedString(p)
                a.inlinePresentationIntent = .code
                out += a
            } else {
                out += BubbleText.attributed(body: (i % 2 == 1 ? "`" : "") + p, questions: false)
            }
        }
        return out
    }
}
