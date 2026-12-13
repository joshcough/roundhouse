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

    /// The repos in the panel now, one tap each; "Other…" opens a text field.
    private var addMenu: some View {
        Menu {
            ForEach(store.reposToIgnore, id: \.self) { r in
                Button(r) { Task { await store.setFilters(ChangeFiltersPatch(ignoreAdd: [r])) } }
                    .accessibilityIdentifier(ChangesID.filtersAddRepo(r))
            }
            Button("Other\u{2026}") { typing = true }.accessibilityIdentifier(ChangesID.filtersOther)
        } label: {
            Label("Ignore a repo", systemImage: "plus.circle").font(.subheadline.weight(.medium))
                .frame(minHeight: 40)
        }
        .accessibilityIdentifier(ChangesID.filtersAdd)
    }
}

/// The funnel sheet: the same section, from the panel's header or its "not shown" line.
struct ChangesFiltersSheet: View {
    let store: ChangesStore
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            ScrollView { ChangesFiltersSection(store: store, showsTitle: false).padding() }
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
