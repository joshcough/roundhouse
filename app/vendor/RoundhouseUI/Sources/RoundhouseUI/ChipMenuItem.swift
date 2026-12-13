import Foundation

/// One entry of a ChipMenu: a pickable row, a divider, or a group that drills in.
public indirect enum ChipMenuItem {
    /// `key` is the stable part of the row's accessibility identifier (`<chip id>.row.<key ?? label>`): pass the stored
    /// raw value, because the visible label is what gets renamed.
    case item(_ label: String, key: String? = nil, selected: Bool = false, enabled: Bool = true, action: () -> Void)
    case divider
    case group(_ label: String, key: String? = nil, _ children: [ChipMenuItem])

    /// Group indices to push (outermost first) so the first selected item is on screen,
    /// or nil when nothing is selected. `[]` means the selection is on the top page.
    public static func pathToSelected(in items: [ChipMenuItem]) -> [Int]? {
        for (i, it) in items.enumerated() {
            switch it {
            case .item(_, _, let selected, _, _):
                if selected { return [] }
            case .group(_, _, let kids):
                if let sub = pathToSelected(in: kids) { return [i] + sub }
            case .divider:
                break
            }
        }
        return nil
    }

    /// The page reached by pushing `path` (group indices); stops early at a bad index.
    public static func page(at path: [Int], in items: [ChipMenuItem]) -> (title: String?, items: [ChipMenuItem]) {
        var cur = items
        var title: String? = nil
        for i in path {
            guard cur.indices.contains(i), case .group(let label, _, let kids) = cur[i] else { break }
            title = label
            cur = kids
        }
        return (title, cur)
    }

    /// True when this entry, or anything inside it, is the selected item.
    public var containsSelection: Bool {
        switch self {
        case .item(_, _, let selected, _, _): return selected
        case .group(_, _, let kids): return kids.contains { $0.containsSelection }
        case .divider: return false
        }
    }
}
