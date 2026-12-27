import SwiftUI

/// The Changes filters (#1998, the changes-panel plan "Filters" and its review): hide changes
/// not updated in a while, and repos he ignores. One view, in two places: the MRs panel's funnel sheet and Settings (only
/// while the bridge has changes). The values are the bridge's (saved on the Mac, every device agrees); nothing here is kept
/// on the device. A change sends a patch at once; a write that fails puts the control back and says why.
public struct ChangesFiltersSection: View {
    let store: ChangesStore
    /// Settings draws its own title over it; the sheet has one in its bar.
    var showsTitle = true
    @State private var other = ""
    @State private var typing = false
    @Environment(\.bridgeChatTheme) private var theme
    private var dim: Color { theme.dim ?? .secondary }

    public init(store: ChangesStore, showsTitle: Bool = true) { self.store = store; self.showsTitle = showsTitle }

    private var filters: ChangeFilters { store.filters ?? ChangeFilters() }
    private var ageChoices: [(days: Int, label: String)] {
        let c = ChangeFilters.ageChoices
        return c.contains { $0.days == filters.maxAgeDays } ? c : c + [(filters.maxAgeDays, ChangeFilters.ageLabel(filters.maxAgeDays))]   // a value the CLI set
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if showsTitle { Text(store.many).font(.headline).accessibilityIdentifier(ChangesID.filtersTitle) }
            Text("Hide if not updated in").font(.subheadline.weight(.semibold))
            Picker("Hide if not updated in", selection: Binding(get: { filters.maxAgeDays }, set: { d in
                guard d != filters.maxAgeDays else { return }
                Task { await store.setFilters(ChangeFiltersPatch(maxAgeDays: d)) }
            })) {
                ForEach(ageChoices, id: \.days) { Text($0.label).tag($0.days).accessibilityIdentifier(ChangesID.filtersAge($0.days)) }
            }
            .pickerStyle(.segmented)
            .labelsHidden()
            .accessibilityIdentifier(ChangesID.filtersAgePicker)

            Text("Ignored repos").font(.subheadline.weight(.semibold)).padding(.top, 4)
            if filters.ignoreRepos.isEmpty {
                Text("None").font(.footnote).foregroundStyle(dim)
            }
            ForEach(filters.ignoreRepos, id: \.self) { r in
                HStack {
                    Text(r).font(.body).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 8)
                    Button { Task { await store.setFilters(ChangeFiltersPatch(ignoreRemove: [r])) } } label: {
                        Image(systemName: "xmark.circle.fill").font(.system(size: 18)).foregroundStyle(dim).frame(width: 40, height: 40)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Stop ignoring \(r)")
                    .accessibilityIdentifier(ChangesID.filtersRemove(r))
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(ChangesID.filtersIgnored(r))
            }
            addMenu
            if typing {
                HStack {
                    TextField("owner/repo or repo", text: $other)
                        .textFieldStyle(.roundedBorder)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .accessibilityIdentifier(ChangesID.filtersOtherField)
                    Button("Ignore") {
                        let r = other.trimmingCharacters(in: .whitespaces)
                        guard !r.isEmpty else { return }
                        other = ""; typing = false
                        Task { await store.setFilters(ChangeFiltersPatch(ignoreAdd: [r])) }
                    }
                    .buttonStyle(.bordered)
                    .accessibilityIdentifier(ChangesID.filtersOtherAdd)
                }
            }

            if let line = nowLine {
                Text(line).font(.footnote).foregroundStyle(dim).fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier(ChangesID.filtersHidden)
            }
            Text("Saved on the Mac. Applies to every device. Rows come back within 15 minutes.")
                .font(.footnote).foregroundStyle(dim).fixedSize(horizontal: false, vertical: true)
            if let e = store.filtersError {
                Text(e).font(.footnote).foregroundStyle(.orange).accessibilityIdentifier(ChangesID.filtersError)
            }
        }
    }

    /// "3 hidden now: 2 ignored, 1 old.   1 kept: a to-do waits on it."
    private var nowLine: String? {
        var parts: [String] = []
        if store.hidden.total > 0 { parts.append("\(store.hidden.total) hidden now: \(store.hidden.reasons).") }
        let kept = store.changes.filter { $0.pin != nil }
        if let first = kept.first, let why = store.keptText(first) {
            parts.append(kept.count == 1 ? "1 \(why)." : "\(kept.count) kept (\(why.replacingOccurrences(of: "kept: ", with: "")), …).")
        }
        return parts.isEmpty ? nil : parts.joined(separator: "   ")
    }

    /// The repos in the panel now, one tap each; "Other…" (first) opens a text field.
    private var addMenu: some View {
        ChatMenu {
            ChatMenuRow("Other\u{2026}") { typing = true }.accessibilityIdentifier(ChangesID.filtersOther)
            if !store.reposToIgnore.isEmpty { ChatMenuDivider() }   // the list is long: "Other…" stands before it
            for r in store.reposToIgnore {
                ChatMenuRow(r) { Task { await store.setFilters(ChangeFiltersPatch(ignoreAdd: [r])) } }
                    .accessibilityIdentifier(ChangesID.filtersAddRepo(r))
            }
        } label: {
            Label("Ignore a repo", systemImage: "plus.circle").font(.subheadline.weight(.medium))
                .frame(minHeight: 40)
        }
        .accessibilityIdentifier(ChangesID.filtersAdd)
    }
}

/// Auto-fix (story #327), read-only: what it does, and each repo of his own open changes (plus the ones that are on) with
/// its state in words. Changed only on the Mac's board or through Claude (the plan's decision 2: a switch that spends
/// tokens is the Mac's), so there is no control here, only where to change it.
public struct ChangesAutofixSection: View {
    let store: ChangesStore
    @Environment(\.bridgeChatTheme) private var theme
    private var dim: Color { theme.dim ?? .secondary }

    public init(store: ChangesStore) { self.store = store }

    public var body: some View {
        if let a = store.autofix {
            VStack(alignment: .leading, spacing: 10) {
                Text("Auto-fix").font(.subheadline.weight(.semibold))
                VStack(alignment: .leading, spacing: 6) {
                    Text("When one of your own PRs fails its checks or gets a new review comment, Claude gets a to-do to fix it and starts by itself.")
                    Text("Each fix uses Claude's tokens. At most \(a.max) tries a PR, then a to-do tells you it gave up.")
                    Text("Nothing is merged. PRs you review or watch are never touched.")
                }
                .font(.footnote).foregroundStyle(dim).fixedSize(horizontal: false, vertical: true)
                Label("You can't change this on the phone. Use the Mac's board, or ask Claude.", systemImage: "lock")
                    .font(.footnote.weight(.medium)).foregroundStyle(theme.text ?? .primary).fixedSize(horizontal: false, vertical: true)
                    .padding(.top, 4)
                    .accessibilityIdentifier(ChangesID.autofixReadOnly)
                let repos = store.autofixRepos
                if repos.isEmpty {
                    Text("No open PRs of yours yet.").font(.footnote).foregroundStyle(dim)
                        .accessibilityIdentifier(ChangesID.autofixNone)
                }
                ForEach(repos, id: \.self) { r in
                    let on = store.autofixOn(r)
                    HStack(spacing: 8) {
                        Text(r).font(.body.monospaced()).lineLimit(1).truncationMode(.middle)
                        Spacer(minLength: 8)
                        Text(on ? "On" : "Off")   // a word, no circle: nothing here looks like a control (review round 1)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(on ? (theme.text ?? .primary) : dim)
                    }
                    .frame(minHeight: 40)
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel("\(r): auto-fix \(on ? "on" : "off")")
                    .accessibilityIdentifier(ChangesID.autofixRepo(r))
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier(ChangesID.autofixSection)
        }
    }
}

/// The phone's Changes panel laid out flat (no ScrollView: ImageRenderer draws none), for a host's picture tests on a
/// simulator (the Roundhouse app's AutofixShotTests, to-do #1694). Never on screen.
public struct ChangesPanelStill: View {
    let store: ChangesStore
    public init(store: ChangesStore) { self.store = store }
    public var body: some View { ChangesPanel(store: store, wide: false, scrolls: false) }
}

/// The auto-fix sheet: the read-only section alone, from the list's "Auto-fix: on for … · Details" line.
struct ChangesAutofixSheet: View {
    let store: ChangesStore
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView { ChangesAutofixSection(store: store).padding() }
                .navigationTitle("Auto-fix")
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.accessibilityIdentifier(ChangesID.filtersDone) } }
        }
        .bridgeChatTextSize()
    }
}

/// The funnel sheet: the same section, from the panel's header or its "not shown" line.
struct ChangesFiltersSheet: View {
    let store: ChangesStore
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    ChangesFiltersSection(store: store, showsTitle: false)
                    ChangesAutofixSection(store: store)
                }
                .padding()
            }
                .navigationTitle("\(store.many) filters")
                #if os(iOS)
                .navigationBarTitleDisplayMode(.inline)
                #endif
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() }.accessibilityIdentifier(ChangesID.filtersDone) } }
        }
        .accessibilityIdentifier(ChangesID.filtersSheet)
        .bridgeChatTextSize()
    }
}
