import SwiftUI

/// The chip every drop-down uses: "Title: value" on a quaternary rounded background.
public struct ChipLabel: View {
    let text: String
    public init(_ text: String) { self.text = text }
    public var body: some View {
        Text(text).font(.system(size: 20, weight: .semibold))
            .lineLimit(1).fixedSize()
            .padding(.horizontal, 14).padding(.vertical, 8)
            .background(.quaternary, in: RoundedRectangle(cornerRadius: 10))
    }
}

/// A chip that opens a popover holding any content; `content` gets a dismiss closure.
public struct ChipPopover<Content: View>: View {
    let text: String
    var id: String?
    var rawValue: String?
    var width: CGFloat
    var compactSheet: Bool
    let content: (_ dismiss: @escaping () -> Void) -> Content
    @State private var open = false
    @Environment(\.horizontalSizeClass) private var sizeClass

    /// `id` is the chip button's accessibility identifier; `rawValue` its accessibility value (the stored selection,
    /// not the display text).
    public init(_ text: String, id: String? = nil, rawValue: String? = nil, width: CGFloat = 360, compactSheet: Bool = false,
                @ViewBuilder content: @escaping (_ dismiss: @escaping () -> Void) -> Content) {
        self.text = text
        self.id = id
        self.rawValue = rawValue
        self.width = max(width, 320)
        self.compactSheet = compactSheet
        self.content = content
    }

    public var body: some View {
        Button { open = true } label: { ChipLabel(text) }
            .buttonStyle(.plain)
            .accessibilityIdentifier(id ?? "")
            .accessibilityValue(rawValue ?? "")
            .popover(isPresented: $open) {
                content { open = false }
                    .frame(width: (compactSheet && sizeClass != .regular) ? nil : width)
                    .presentationCompactAdaptation(compactSheet ? .sheet : .popover)
            }
    }
}

/// A drop-down chip over a tree of items (rows, dividers, drill-in groups).
public struct ChipMenu: View {
    let title: String
    let value: String
    let items: [ChipMenuItem]
    let id: String
    let rawValue: String?

    /// `id` defaults to `chip.<title lowercased>`; `rawValue` is the stored selection (defaults to `value`).
    public init(_ title: String, value: String, id: String? = nil, rawValue: String? = nil, items: [ChipMenuItem]) {
        self.title = title
        self.value = value
        self.id = id ?? RoundhouseUIID.chip(title)
        self.rawValue = rawValue
        self.items = items
    }

    public var body: some View {
        ChipPopover("\(title): \(value)", id: id, rawValue: rawValue ?? value) { dismiss in
            ChipMenuList(items: items, id: id, dismiss: dismiss)
        }
    }
}

/// The popover body: the current page of the tree, a Back header when pushed into a group.
struct ChipMenuList: View {
    let items: [ChipMenuItem]
    let id: String
    let dismiss: () -> Void
    @State private var path: [Int]

    init(items: [ChipMenuItem], id: String, dismiss: @escaping () -> Void) {
        self.items = items
        self.id = id
        self.dismiss = dismiss
        _path = State(initialValue: ChipMenuItem.pathToSelected(in: items) ?? [])
    }

    var body: some View {
        let page = ChipMenuItem.page(at: path, in: items)
        VStack(spacing: 0) {
            if let title = page.title {
                Button { withAnimation(.easeInOut(duration: 0.2)) { _ = path.popLast() } } label: {
                    HStack(spacing: 8) {
                        Image(systemName: "chevron.left").font(.system(size: 19, weight: .semibold))
                        Text("Back").font(.system(size: 19, weight: .semibold))
                        Spacer()
                        Text(title).font(.system(size: 19)).foregroundStyle(.secondary).lineLimit(1)
                    }
                    .padding(.horizontal, 16)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier(RoundhouseUIID.back(id))
                Divider()
            }
            ChipScrollList(id: id, scrollTo: page.items.firstIndex { $0.containsSelection }) {
                ForEach(Array(page.items.enumerated()), id: \.offset) { i, it in
                    row(i, it)
                }
            }
            .id(path)
        }
    }

    @ViewBuilder
    private func row(_ i: Int, _ it: ChipMenuItem) -> some View {
        switch it {
        case .item(let label, let key, let selected, let enabled, let action):
            ChipRow(label, id: RoundhouseUIID.row(id, key ?? label), selected: selected, enabled: enabled) {
                action()
                dismiss()
            }
            .id(i)
        case .group(let label, let key, _):
            ChipRow(label, id: RoundhouseUIID.group(id, key ?? label), selected: it.containsSelection, chevron: true) {
                withAnimation(.easeInOut(duration: 0.2)) { path.append(i) }
            }
            .id(i)
        case .divider:
            Divider().padding(.vertical, 4)
        }
    }
}

/// One tappable row: 48 pt high, 19 pt text, a checkmark and accent tint when selected.
public struct ChipRow<Leading: View>: View {
    let label: String
    var id: String?
    let selected: Bool
    var enabled: Bool
    var detail: String?
    var chevron: Bool
    let leading: Leading
    let action: () -> Void

    public init(_ label: String, id: String? = nil, selected: Bool = false, enabled: Bool = true, detail: String? = nil,
                chevron: Bool = false, @ViewBuilder leading: () -> Leading, action: @escaping () -> Void) {
        self.label = label
        self.id = id
        self.selected = selected
        self.enabled = enabled
        self.detail = detail
        self.chevron = chevron
        self.leading = leading()
        self.action = action
    }

    public var body: some View {
        Button(action: action) {
            HStack(spacing: 12) {
                Image(systemName: "checkmark").font(.system(size: 19, weight: .bold))
                    .opacity(selected && !chevron ? 1 : 0)
                leading
                Text(label).font(.system(size: 19, weight: selected ? .semibold : .regular))
                    .lineLimit(1)
                Spacer(minLength: 12)
                if let detail { Text(detail).font(.system(size: 17).monospaced()).foregroundStyle(.secondary).lineLimit(1) }
                if chevron { Image(systemName: "chevron.right").font(.system(size: 17, weight: .semibold)).foregroundStyle(.secondary) }
            }
            .padding(.horizontal, 16)
            .frame(maxWidth: .infinity, minHeight: 48)
            .foregroundStyle(selected ? Color.accentColor : Color.primary)
            .background(selected ? Color.accentColor.opacity(0.14) : Color.clear, in: RoundedRectangle(cornerRadius: 10))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier(id ?? "")
        .accessibilityValue(selected && !chevron ? "selected" : "")
        .disabled(!enabled)
        .opacity(enabled ? 1 : 0.4)
    }
}

extension ChipRow where Leading == EmptyView {
    public init(_ label: String, id: String? = nil, selected: Bool = false, enabled: Bool = true, detail: String? = nil,
                chevron: Bool = false, action: @escaping () -> Void) {
        self.init(label, id: id, selected: selected, enabled: enabled, detail: detail, chevron: chevron,
                  leading: { EmptyView() }, action: action)
    }
}
