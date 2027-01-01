import SwiftUI

/// What an open menu knows: its lines, which one is lit, which submenus are unfolded. No drawing and no UIKit, so the Mac's `swift test` covers it.
@MainActor final class ChatMenuModel: ObservableObject {
    struct Line: Identifiable {
        let id: String              // the index path, "2.0"
        let item: ChatMenuItem
        let depth: Int
        let checkColumn: Bool, iconColumn: Bool   // a neighbour has one, so every label starts at the same x
        let lead: CGFloat                         // how far in the line starts (at the standard text size)
    }
    enum Source { case keyboard, pointer, drag }

    @Published private(set) var lines: [Line] = []
    @Published private(set) var lit: String?
    @Published private(set) var litBy: Source = .pointer
    @Published private(set) var open: Set<String> = []
    /// Where the list should scroll to; the panel follows it.
    @Published private(set) var reveal: String?

    /// The lines' frames in the menu window, kept by the panel for a finger that drags over them.
    var frames: [String: CGRect] = [:]
    var panelFrame: CGRect = .zero
    /// The menu goes away; the row's action (nil = nothing was picked) runs after it.
    var onClose: ((_ action: (() -> Void)?) -> Void)?

    private let content: () -> [ChatMenuItem]
    private var typed = "", typedAt = Date.distantPast
    private var edge = 0, edgeTask: Task<Void, Never>?

    init(content: @escaping () -> [ChatMenuItem]) {
        self.content = content
        rebuild()
        reveal = lines.first { $0.item.checked == true }?.id
    }

    /// Reads the content again, as when a submenu folds.
    func rebuild() {
        var out: [Line] = []
        func add(_ items: [ChatMenuItem], path: String, depth: Int, labels: CGFloat) {
            let icons = items.contains { $0.systemImage != nil }
            // where no row has both, a ✓ stands in the icons' column: two half-empty columns push every label in
            let checks = items.contains { $0.checked != nil && (!icons || $0.systemImage != nil) }
            let columns = (checks ? ChatMenuLook.checkWidth : 0) + (icons ? ChatMenuLook.iconWidth : 0)
            let lead = depth == 0 ? 0 : max(0, labels + ChatMenuLook.indent - columns)   // a submenu's labels start further in than its own
            for (i, it) in Self.tidy(items).enumerated() {
                let id = path.isEmpty ? "\(i)" : "\(path).\(i)"
                out.append(Line(id: id, item: it, depth: depth, checkColumn: checks, iconColumn: icons, lead: lead))
                if it.kind == .submenu, open.contains(id) { add(it.children, path: id, depth: depth + 1, labels: lead + columns) }
            }
        }
        add(content(), path: "", depth: 0, labels: 0)
        lines = out
        if let l = lit, item(l)?.isPickable != true { lit = nil }
    }

    /// A line, or a button of a strip ("2.0" of the strip "2").
    private func item(_ id: String) -> ChatMenuItem? {
        if let l = lines.first(where: { $0.id == id }) { return l.item }
        return strip(of: id).flatMap { s in Int(id.dropFirst(s.id.count + 1)).flatMap { s.item.children.indices.contains($0) ? s.item.children[$0] : nil } }
    }
    private func strip(of id: String?) -> Line? { id.flatMap { id in lines.first { $0.item.kind == .strip && id.hasPrefix($0.id + ".") } } }
    /// What ↑ and ↓ go by: the rows, and a strip as one.
    private var stops: [Line] { lines.filter { $0.item.isPickable || ($0.item.kind == .strip && !$0.item.children.isEmpty) } }
    /// The row itself; of a strip its button that is set, else its first.
    private func landing(_ l: Line) -> String { l.item.kind == .strip ? "\(l.id).\(l.item.children.firstIndex { $0.checked == true } ?? 0)" : l.id }

    /// No line at the top or the bottom, and never two in a row.
    static func tidy(_ items: [ChatMenuItem]) -> [ChatMenuItem] {
        var out: [ChatMenuItem] = []
        for it in items where it.kind != .divider || !(out.isEmpty || out.last?.kind == .divider) { out.append(it) }
        if out.last?.kind == .divider { out.removeLast() }
        return out
    }

    // MARK: picking

    func pick(_ id: String) {
        guard let item = item(id), item.isPickable else { return }
        if item.kind == .submenu { fold(id); return }
        stopEdge()
        onClose?(item.action)
    }
    func close() { stopEdge(); onClose?(nil) }

    func fold(_ id: String, _ want: Bool? = nil) {
        let now = open.contains(id)
        guard want != now else { return }
        if now { open = open.filter { $0 != id && !$0.hasPrefix(id + ".") } } else { open.insert(id) }
        rebuild()
        if !now { reveal = lines.last { $0.id.hasPrefix(id + ".") }?.id }
    }

    func light(_ id: String?, by source: Source) {
        guard lit != id || litBy != source else { return }
        lit = id; litBy = source
    }

    // MARK: keyboard

    func move(_ step: Int, by source: Source = .keyboard) {
        let rows = stops
        guard !rows.isEmpty else { return }
        let line = strip(of: lit)?.id ?? lit
        let at = rows.firstIndex { $0.id == line }
        let next = at.map { min(max($0 + step, 0), rows.count - 1) } ?? (step > 0 ? rows.firstIndex { $0.item.checked == true } ?? 0 : rows.count - 1)
        if rows[next].id == line { return }   // at the end already (in a strip: the button stays)
        light(landing(rows[next]), by: source)
        reveal = rows[next].id
    }
    func moveToEnd(_ last: Bool) {
        guard let row = last ? stops.last : stops.first else { return }
        light(landing(row), by: .keyboard); reveal = row.id
    }
    func pickLit() { if let lit { pick(lit) } }
    /// → unfolds a submenu; ← folds it, or the one the lit row is in. In a strip both go to the button beside.
    func unfoldLit() { if along(1) { return }; if let lit, lines.first(where: { $0.id == lit })?.item.kind == .submenu { fold(lit, true) } }
    func foldLit() {
        guard let lit, !along(-1) else { return }
        if open.contains(lit) { fold(lit, false); return }
        guard let dot = lit.lastIndex(of: ".") else { return }
        let parent = String(lit[..<dot])
        fold(parent, false); light(parent, by: .keyboard); reveal = parent
    }

    private func along(_ step: Int) -> Bool {
        guard let lit, let s = strip(of: lit), let at = Int(lit.dropFirst(s.id.count + 1)) else { return false }
        light("\(s.id).\(min(max(at + step, 0), s.item.children.count - 1))", by: .keyboard)
        return true
    }

    /// Type to find: letters within a second make one word; the same letter again goes to the next row that starts with it.
    func type(_ letters: String, at now: Date = Date()) {
        let fold: (String) -> String = { $0.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil) }
        if now.timeIntervalSince(typedAt) > 1 { typed = "" }
        typedAt = now
        let again = !typed.isEmpty && typed.allSatisfy { String($0) == fold(letters) }
        if !again { typed += fold(letters) }
        let rows = lines.filter(\.item.isPickable)
        guard !rows.isEmpty else { return }
        let at = rows.firstIndex { $0.id == lit } ?? -1
        let from = typed.count == 1 ? at + 1 : max(at, 0)
        for k in 0..<rows.count {
            let r = rows[(from + k) % rows.count]
            if fold(r.item.title).hasPrefix(typed) { light(r.id, by: .keyboard); reveal = r.id; return }
        }
    }

    // MARK: pointer; press, drag, release

    private func row(at p: CGPoint) -> String? {
        panelFrame.contains(p) ? frames.first { id, f in f.contains(p) && item(id)?.isPickable == true }?.key : nil
    }
    /// A trackpad's or mouse's pointer over the menu; nil = it left. A pointer at rest does not take the light from the keyboard.
    func point(at p: CGPoint?) {
        let over = p.flatMap(row(at:))
        if over != nil || litBy == .pointer { light(over, by: .pointer) }
    }

    /// The finger that opened the menu, still down. At the top or bottom edge of a list with more in it, the list moves on.
    func drag(to p: CGPoint) {
        let over = row(at: p)
        let room: CGFloat = 26
        let hidden = { (id: String?) in id.flatMap { self.frames[$0] }.map { !self.panelFrame.insetBy(dx: 0, dy: -1).contains($0) } ?? false }
        let inX = p.x >= panelFrame.minX && p.x <= panelFrame.maxX
        if inX, panelFrame.height > room * 4, p.y > panelFrame.maxY - room, p.y < panelFrame.maxY + room, hidden(lines.last?.id) { startEdge(1) }
        else if inX, panelFrame.height > room * 4, p.y < panelFrame.minY + room, p.y > panelFrame.minY - room, hidden(lines.first?.id) { startEdge(-1) }
        else { stopEdge(); light(over, by: .drag) }
    }
    /// Lifted: over a row it is picked; anywhere else the menu stays, for a tap.
    func release() {
        let onRow = edge == 0 && litBy == .drag
        stopEdge()
        guard onRow, let id = lit else { return }
        pick(id)
        if open.contains(id) { light(nil, by: .drag) }
    }
    private func startEdge(_ way: Int) {
        guard edge != way else { return }
        stopEdge(); edge = way
        edgeTask = Task { [weak self] in
            while !Task.isCancelled {
                self?.move(way, by: .drag)
                try? await Task.sleep(nanoseconds: 110_000_000)
            }
        }
    }
    private func stopEdge() { edge = 0; edgeTask?.cancel(); edgeTask = nil }
}

/// Where a menu goes: under its button; above it when there is no room below; always whole on the screen, or as tall as fits and scrolling.
enum ChatMenuPlacement {
    static let gap: CGFloat = 4
    /// `bounds`: the part of the window a menu may use (inside the safe area and above the on-screen keyboard).
    /// `stay`: the side it opened on (true = below), so a submenu that unfolds never makes the menu jump over its button.
    /// `trailing`: it hangs from the button's right side (a button at the right end of its column or sheet, so the menu stays in there).
    static func frame(anchor real: CGRect, size: CGSize, in bounds: CGRect, stay: Bool? = nil, trailing: Bool = false) -> CGRect {
        // a button half off the screen counts where it can be seen
        let top = min(max(real.minY, bounds.minY), bounds.maxY), bottom = min(max(real.maxY, bounds.minY), bounds.maxY)
        let anchor = CGRect(x: real.minX, y: top, width: real.width, height: bottom - top)
        let w = min(size.width, bounds.width)
        var x = anchor.minX
        if trailing || x + w > bounds.maxX { x = anchor.maxX - w }   // hangs from the button's right side
        x = min(max(x, bounds.minX), bounds.maxX - w)
        let below = bounds.maxY - anchor.maxY - gap, above = anchor.minY - gap - bounds.minY
        let h: CGFloat, y: CGFloat
        if let stay, (stay ? below : above) >= 120 {
            h = min(size.height, stay ? below : above); y = stay ? anchor.maxY + gap : anchor.minY - gap - h
        } else if size.height <= below { h = size.height; y = anchor.maxY + gap }
        else if size.height <= above { h = size.height; y = anchor.minY - gap - h }
        else if max(above, below) >= min(220, bounds.height * 0.5) {
            h = min(size.height, max(above, below))
            y = below >= above ? anchor.maxY + gap : anchor.minY - gap - h
        } else {   // the thing it belongs to fills the screen: over it
            h = min(size.height, bounds.height); y = min(max(anchor.maxY + gap, bounds.minY), bounds.maxY - h)
        }
        return CGRect(x: x, y: min(max(y, bounds.minY), bounds.maxY - h), width: w, height: h)
    }

    /// The roomiest strip of the screen the menu leaves free.
    static func free(beside f: CGRect, in b: CGRect) -> CGRect {
        [CGRect(x: b.minX, y: b.minY, width: b.width, height: max(0, f.minY - b.minY)), CGRect(x: b.minX, y: f.maxY, width: b.width, height: max(0, b.maxY - f.maxY)),
         CGRect(x: b.minX, y: b.minY, width: max(0, f.minX - b.minX), height: b.height), CGRect(x: f.maxX, y: b.minY, width: max(0, b.maxX - f.maxX), height: b.height)]
            .max { min($0.width, $0.height) < min($1.width, $1.height) } ?? .zero
    }

    /// The ring around what is held: a little off a thing that stands free (a note, a chip), just inside a `wholeRow`, whose sides are its
    /// list's. Never past `visible`, the part of the window its list shows.
    static func ring(held: CGRect, wholeRow: Bool, visible: CGRect) -> CGRect {
        let r = (wholeRow ? held.insetBy(dx: 4, dy: 0) : held.insetBy(dx: -4, dy: -4)).intersection(visible.insetBy(dx: 2, dy: 2))
        return r.isEmpty ? held : r
    }

    /// What a held thing's menu hangs from: the whole ring, so the gap to it is a button's gap and it never hides what it is about. From a
    /// wide one it starts at the finger. Only one that leaves no room above or below it has the menu over it, at the finger.
    static func anchor(ring: CGRect, finger: CGPoint?, size: CGSize, in bounds: CGRect) -> CGRect {
        guard let finger else { return ring }
        let room = max(bounds.maxY - ring.maxY, ring.minY - bounds.minY) - gap
        let over = ring.height > 240 && room < size.height, wide = ring.width > 300
        return CGRect(x: wide ? finger.x - 20 : ring.minX, y: over ? finger.y - 14 : ring.minY, width: wide ? 40 : ring.width, height: over ? 28 : ring.height)
    }
}
