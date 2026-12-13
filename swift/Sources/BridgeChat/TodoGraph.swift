import Foundation
import CoreGraphics
import Observation

/// One box of the to-do graph (#1980, bridge/todos.mjs todosGraph): a to-do (`todo`, `kind`, `title`, `status` ready, blocked
/// or done), an agent (`agent`, `label`, `status` its Agents state or "gone"), a change (`change`, `label` = its ref) or any
/// wait kind a later bridge adds (`type` names it, `label`). `problem`: an agent failed, stopped or went quiet; a change was
/// closed or is gone.
public struct TodoGraphNode: Codable, Equatable, Identifiable, Sendable {
    public var id: String
    public var type: String
    public var todo: Int?
    public var kind: String?
    public var title: String?
    public var app: String?
    public var status: String?
    public var order: Int?
    public var readyAt: Double?
    public var doneAt: Double?
    public var agent: String?
    public var change: String?
    public var label: String?
    public var problem: String?

    public init(id: String, type: String, todo: Int? = nil, kind: String? = nil, title: String? = nil, status: String? = nil,
                agent: String? = nil, change: String? = nil, label: String? = nil, problem: String? = nil, order: Int? = nil) {
        self.id = id; self.type = type; self.todo = todo; self.kind = kind; self.title = title; self.status = status
        self.agent = agent; self.change = change; self.label = label; self.problem = problem; self.order = order
    }
    /// Tolerant: a field the bridge left out (or a newer one's odd value) takes its default.
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        type = ((try? c.decodeIfPresent(String.self, forKey: .type)) ?? nil) ?? "todo"
        func s(_ k: CodingKeys) -> String? { (try? c.decodeIfPresent(String.self, forKey: k)) ?? nil }
        todo = (try? c.decodeIfPresent(Int.self, forKey: .todo)) ?? nil
        kind = s(.kind); title = s(.title); app = s(.app); status = s(.status)
        order = ((try? c.decodeIfPresent(Int.self, forKey: .order)) ?? nil).flatMap { $0 > 0 ? $0 : nil }
        readyAt = (try? c.decodeIfPresent(Double.self, forKey: .readyAt)) ?? nil
        doneAt = (try? c.decodeIfPresent(Double.self, forKey: .doneAt)) ?? nil
        agent = s(.agent); change = s(.change); label = s(.label); problem = s(.problem)
    }

    public var isTodo: Bool { type == "todo" && todo != nil }
    public var isAgent: Bool { type == "agent" }
    public var isChange: Bool { type == "change" }
    public var isDone: Bool { isTodo && status == "done" }
    public var isBlocked: Bool { isTodo && status == "blocked" }
    /// The filter group a to-do belongs to: "you" (for-you and results), "claude" or "open". nil for agents and changes.
    public var group: String? {
        guard isTodo else { return nil }
        switch kind { case "for-claude": return "claude"; case "open": return "open"; default: return "you" }
    }
}

/// One arrow: from the thing waited on to the row that waits. `done`: that blocker is ticked (drawn faded). `problem`: it will
/// not end by itself (drawn orange).
public struct TodoGraphEdge: Codable, Equatable, Sendable {
    public var from: String
    public var to: String
    public var done: Bool
    public var problem: String?
    public init(from: String, to: String, done: Bool = false, problem: String? = nil) { self.from = from; self.to = to; self.done = done; self.problem = problem }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        from = try c.decode(String.self, forKey: .from)
        to = try c.decode(String.self, forKey: .to)
        done = ((try? c.decodeIfPresent(Bool.self, forKey: .done)) ?? nil) ?? false
        problem = (try? c.decodeIfPresent(String.self, forKey: .problem)) ?? nil
    }
}

/// GET /v1/todos/graph.
public struct TodoGraph: Codable, Equatable, Sendable {
    public var last: Int
    public var days: Int
    public var nodes: [TodoGraphNode]
    public var edges: [TodoGraphEdge]
    public init(last: Int = 0, days: Int = 7, nodes: [TodoGraphNode], edges: [TodoGraphEdge]) { self.last = last; self.days = days; self.nodes = nodes; self.edges = edges }
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        last = ((try? c.decodeIfPresent(Int.self, forKey: .last)) ?? nil) ?? 0
        days = ((try? c.decodeIfPresent(Int.self, forKey: .days)) ?? nil) ?? 7
        nodes = ((try? c.decodeIfPresent([TodoGraphNode].self, forKey: .nodes)) ?? nil) ?? []
        edges = ((try? c.decodeIfPresent([TodoGraphEdge].self, forKey: .edges)) ?? nil) ?? []
    }

    /// What the filters leave: to-dos of a shown group (done ones only with `showDone`, and only while a shown row waits on
    /// them); an agent, change or other box while a shown row waits on it; arrows with both ends shown.
    public func filtered(showDone: Bool, hidden: Set<String>) -> TodoGraph {
        let shownTodo: (TodoGraphNode) -> Bool = { n in
            guard let g = n.group, !hidden.contains(g) else { return false }
            return !n.isDone
        }
        var keep = Set(nodes.filter(shownTodo).map(\.id))
        let byId = Dictionary(nodes.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        for e in edges where keep.contains(e.to) {
            guard let n = byId[e.from] else { continue }
            if n.isTodo {
                if n.isDone, showDone, let g = n.group, !hidden.contains(g) { keep.insert(n.id) }
            } else { keep.insert(n.id) }
        }
        return TodoGraph(last: last, days: days, nodes: nodes.filter { keep.contains($0.id) },
                         edges: edges.filter { keep.contains($0.from) && keep.contains($0.to) })
    }
}

/// Where every box and arrow of the graph goes (pure; the view only draws it). A layered drawing, top to bottom: each
/// connected part alone, parts stacked (the biggest first) so it stays narrow enough for a phone; inside a part, a box sits
/// one layer below the deepest thing it waits on (so what is ready is on top); an arrow that spans layers bends through
/// slots in the layers between, so it never runs through a box; the order inside a layer comes from barycenter sweeps that
/// keep the fewest crossings. Boxes with no arrow go to a grid under the drawing ("No waits"). Every tie is broken by id:
/// the same graph always draws the same way. Bounded for big boards (code review of #1980: 200 rows drew 8,000 to 24,000 pt
/// in one Canvas): a layer wider than `maxRow` boxes wraps onto rows of its own, arrows from one box share their bends (one
/// bus, not one slot each), and the arrows are drawn in `tiles` no side of which is over `tileMax`.
public struct TodoGraphLayout: Equatable, Sendable {
    public static let boxW: CGFloat = 188
    public static let boxH: CGFloat = 72
    public static let gapX: CGFloat = 24
    public static let gapY: CGFloat = 56
    public static let partGap: CGFloat = 44
    public static let margin: CGFloat = 16
    public static let loneHeader: CGFloat = 36
    static let slotW: CGFloat = 14
    /// The most boxes side by side in one layer of a part; more wrap onto the next row (about 1,700 pt).
    public static let maxRow = 8
    /// The longest side of one arrow canvas (a Canvas past the GPU's texture size draws nothing).
    public static let tileMax: CGFloat = 2048

    /// One canvas of arrows: where it sits in the drawing and which `lines` cross it.
    public struct Tile: Equatable, Sendable {
        public var rect: CGRect
        public var lines: [Int]
    }

    public struct Line: Equatable, Sendable {
        public var from: String
        public var to: String
        /// From the bottom middle of `from` through the bend points (a bus bend in a wrapped row: two, its top and bottom) to
        /// the top middle of `to`.
        public var points: [CGPoint]
        public var done: Bool
        public var problem: Bool
        /// It points up (a hand-edited loop): drawn as a side curve.
        public var back: Bool
    }

    public var boxes: [String: CGRect] = [:]
    public var lines: [Line] = []
    /// The boxes with no arrow, in the grid's order.
    public var lone: [String] = []
    /// Where the "No waits" header sits (nil: no lone boxes).
    public var loneHeaderY: CGFloat?
    public var size: CGSize = .zero
    /// Arrow crossings between neighbouring layers (what the sweeps keep low).
    public var crossings = 0
    /// The arrows' canvases: each part's area cut into pieces of at most `tileMax` a side.
    public var tiles: [Tile] = []

    public init() {}

    /// `room`: the width the window has for the drawing (0: parts stacked); it also sets how many lone boxes go in a grid
    /// row, else `columns`.
    public static func make(_ g: TodoGraph, columns: Int = 3, room: CGFloat = 0, maxRow: Int = TodoGraphLayout.maxRow) -> TodoGraphLayout {
        var out = TodoGraphLayout()
        guard !g.nodes.isEmpty else { return out }
        let nodes = g.nodes.sorted { rank($0) < rank($1) }
        let ids = Set(nodes.map(\.id))
        var seen = Set<String>(), edges: [TodoGraphEdge] = []
        for e in g.edges where e.from != e.to && ids.contains(e.from) && ids.contains(e.to) && seen.insert(e.from + "\u{1}" + e.to).inserted { edges.append(e) }
        let linked = Set(edges.flatMap { [$0.from, $0.to] })
        let byId = Dictionary(nodes.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })

        // connected parts (union-find), each listed in rank order; the biggest part first
        var parent: [String: String] = [:]
        func find(_ x: String) -> String { var x = x; while let p = parent[x], p != x { x = p }; return x }
        for n in nodes where linked.contains(n.id) { parent[n.id] = n.id }
        for e in edges { let a = find(e.from), b = find(e.to); if a != b { if rank(byId[a]!) < rank(byId[b]!) { parent[b] = a } else { parent[a] = b } } }
        var parts: [[String]] = [], partOf: [String: Int] = [:]
        for n in nodes where linked.contains(n.id) {
            let r = find(n.id)
            if let i = partOf[r] { parts[i].append(n.id) } else { partOf[r] = parts.count; parts.append([n.id]) }
        }
        parts = parts.enumerated().sorted { $0.element.count != $1.element.count ? $0.element.count > $1.element.count : $0.offset < $1.offset }.map(\.element)

        // parts side by side while they fit `room` (a wide window), else stacked (a phone); each row of parts centred in the widest
        let rs = parts.map { part -> Part in let set = Set(part); return layoutPart(part, edges.filter { set.contains($0.from) }, byId, maxRow: maxRow) }
        var rows: [[Int]] = []
        var rowW: CGFloat = 0
        for (i, r) in rs.enumerated() {
            if let lastRow = rows.last, !lastRow.isEmpty, room > 0, rowW + partGap + r.size.width <= room { rows[rows.count - 1].append(i); rowW += partGap + r.size.width }
            else { rows.append([i]); rowW = r.size.width }
        }
        let widthOf: ([Int]) -> CGFloat = { row in row.map { rs[$0].size.width }.reduce(0, +) + CGFloat(max(0, row.count - 1)) * partGap }
        var width = rows.map(widthOf).max() ?? 0
        var y = margin
        var partAreas: [(CGRect, Range<Int>)] = []
        for row in rows {
            var x = margin + ((width - widthOf(row)) / 2).rounded()
            var h: CGFloat = 0
            for i in row {
                let r = rs[i]
                for (id, f) in r.boxes { out.boxes[id] = f.offsetBy(dx: x, dy: y) }
                let first = out.lines.count
                for var l in r.lines { l.points = l.points.map { CGPoint(x: $0.x + x, y: $0.y + y) }; out.lines.append(l) }
                partAreas.append((CGRect(x: x, y: y, width: r.size.width, height: r.size.height), first..<out.lines.count))
                out.crossings += r.crossings
                x += r.size.width + partGap
                h = max(h, r.size.height)
            }
            y += h + partGap
        }
        if !rows.isEmpty { y += gapY / 2 - partGap }

        let lone = nodes.filter { !linked.contains($0.id) }.map(\.id)
        out.lone = lone
        if !lone.isEmpty {
            let cols = room > 0 ? max(1, Int((room + gapX) / (boxW + gapX))) : max(1, columns)
            out.loneHeaderY = y
            let top = y + loneHeader
            for (i, id) in lone.enumerated() {
                out.boxes[id] = CGRect(x: margin + CGFloat(i % cols) * (boxW + gapX), y: top + CGFloat(i / cols) * (boxH + gapX), width: boxW, height: boxH)
            }
            let rows = (lone.count + cols - 1) / cols
            width = max(width, CGFloat(min(cols, lone.count)) * (boxW + gapX) - gapX)
            y = top + CGFloat(rows) * (boxH + gapX) - gapX + margin
        } else if !parts.isEmpty {
            y += margin - gapY / 2
        }
        out.size = CGSize(width: (width + 2 * margin).rounded(.up), height: y.rounded(.up))
        out.tiles = tiles(out.lines, parts: partAreas, size: out.size)
        return out
    }

    /// Where an arrow can draw: its points and curve handles (a curve stays inside them), with room for the head.
    static func bounds(_ l: Line) -> CGRect {
        guard let a = l.points.first else { return .null }
        var r = CGRect(origin: a, size: .zero)
        for p in l.points { r = r.union(CGRect(origin: p, size: .zero)) }
        if l.back, let b = l.points.last {
            r = r.union(CGRect(x: a.x, y: a.y, width: boxW * 0.7, height: 50))
            r = r.union(CGRect(x: b.x, y: b.y - 50, width: boxW * 0.7, height: 50))
        }
        return r.insetBy(dx: -12, dy: -12)
    }

    /// Each part's area (and where its arrows reach) cut into tiles of at most `tileMax` a side, inside the drawing; a tile
    /// lists the arrows that cross it. A part with no arrow has no tile.
    static func tiles(_ lines: [Line], parts: [(CGRect, Range<Int>)], size: CGSize) -> [Tile] {
        let drawing = CGRect(origin: .zero, size: size)
        var out: [Tile] = []
        for (frame, range) in parts where !range.isEmpty {
            let bs = range.map { (i: $0, r: bounds(lines[$0])) }
            let area = bs.reduce(frame) { $0.union($1.r) }.intersection(drawing).integral
            guard !area.isNull, area.width > 0, area.height > 0 else { continue }
            let nx = Int((area.width / tileMax).rounded(.up)), ny = Int((area.height / tileMax).rounded(.up))
            let tw = (area.width / CGFloat(nx)).rounded(.up), th = (area.height / CGFloat(ny)).rounded(.up)
            for j in 0..<ny { for i in 0..<nx {
                let r = CGRect(x: area.minX + CGFloat(i) * tw, y: area.minY + CGFloat(j) * th, width: tw, height: th).intersection(area)
                let hit = bs.filter { $0.r.intersects(r) }.map(\.i)
                if !hit.isEmpty { out.append(Tile(rect: r, lines: hit)) }
            } }
        }
        return out
    }

    /// Ready (and done) first, then blocked; then the step; then to-dos by number, others by id.
    static func rank(_ n: TodoGraphNode) -> String {
        let s = n.isBlocked ? 1 : 0
        let o = String(format: "%05d", n.order ?? 99999)
        let k = n.todo.map { String(format: "t%09d", $0) } ?? ("x" + n.id)
        return "\(s)\(o)\(k)"
    }

    struct Part { var boxes: [(String, CGRect)]; var lines: [Line]; var size: CGSize; var crossings: Int }

    static func layoutPart(_ part: [String], _ edges: [TodoGraphEdge], _ byId: [String: TodoGraphNode], maxRow: Int = TodoGraphLayout.maxRow) -> Part {
        // layers: longest path from the part's sources; a loop is cut where it closes (visited set)
        var preds: [String: [String]] = [:]
        for e in edges { preds[e.to, default: []].append(e.from) }
        var layer: [String: Int] = [:], visiting = Set<String>()
        func depth(_ id: String) -> Int {
            if let l = layer[id] { return l }
            if visiting.contains(id) { return -1 }
            visiting.insert(id)
            var d = 0
            for p in preds[id] ?? [] { let x = depth(p); if x >= 0 { d = max(d, x + 1) } }
            visiting.remove(id)
            layer[id] = d
            return d
        }
        for id in part { _ = depth(id) }
        var count = (layer.values.max() ?? 0) + 1
        // a layer of more than `maxRow` boxes wraps onto rows of its own, in rank order (`part` is); later layers move down.
        // An arrow only ever points to a later layer, so it still points down, and the wrapped rows' arrows bend between.
        var wrapFirst: [Int: Int] = [:]   // a wrapped row after the first → the first row of its layer
        var wrapped = Set<Int>()           // every row of a wrapped layer (only there do arrows run as a bus; elsewhere the
                                           // layout stays exactly the web board's port, tests/fixtures/graph-layout.json)
        if maxRow > 0 {
            var byLayer = Array(repeating: [String](), count: count)
            for id in part { byLayer[layer[id]!].append(id) }
            var base = 0
            for ids in byLayer {
                for (i, id) in ids.enumerated() { layer[id] = base + i / maxRow }
                let rows = max(1, (ids.count + maxRow - 1) / maxRow)
                for j in 1..<max(1, rows) { wrapFirst[base + j] = base }
                if rows > 1 { for j in 0..<rows { wrapped.insert(base + j) } }
                base += rows
            }
            count = base
        }

        // slots: the boxes plus a bend slot per layer an arrow passes through
        var layers = Array(repeating: [String](), count: count)
        var slotLayer = layer
        for id in part { layers[layer[id]!].append(id) }
        var segs: [(String, String)] = []           // neighbouring-layer pieces, for ordering and crossings
        var segSeen = Set<String>()
        var slotSource: [String: String] = [:]      // a bend slot's source box: what the rows under it centre on
        var routes: [(TodoGraphEdge, [String], Bool)] = []
        for (i, e) in edges.enumerated() {
            let a = layer[e.from]!, b = layer[e.to]!
            if b <= a { routes.append((e, [], true)); continue }
            var chain = [e.from]
            // a bend slot per arrow and layer; in a wrapped layer one per source: the arrows from one box run together as a
            // bus (a wide fan-out stays narrow)
            if b - a > 1 { for k in (a + 1)..<b {
                let bus = wrapped.contains(k)
                let s = bus ? "~\(e.from)~\(k)" : "~\(i)~\(k)"
                if slotLayer[s] == nil { layers[k].append(s); slotLayer[s] = k; if bus { slotSource[s] = e.from } }
                chain.append(s)
            } }
            chain.append(e.to)
            for j in 0..<(chain.count - 1) where segSeen.insert(chain[j] + "\u{1}" + chain[j + 1]).inserted { segs.append((chain[j], chain[j + 1])) }
            routes.append((e, Array(chain.dropFirst().dropLast()), false))
        }
        var up: [String: [String]] = [:], down: [String: [String]] = [:]
        for (a, b) in segs { down[a, default: []].append(b); up[b, default: []].append(a) }

        // order: rank first (bend slots after their source's place), then barycenter sweeps; the fewest crossings wins
        var pos: [String: Double] = [:]
        func setPos() { for l in layers { for (i, s) in l.enumerated() { pos[s] = Double(i) } } }
        let key: (String) -> String = { s in byId[s].map(rank) ?? ("~" + s) }
        layers = layers.map { $0.sorted { key($0) < key($1) } }
        setPos()
        func cross() -> Int {
            var n = 0
            for li in 0..<(max(0, count - 1)) {
                let ps = segs.filter { slotLayer[$0.0] == li }.map { (pos[$0.0]!, pos[$0.1]!) }
                for i in 0..<ps.count { for j in (i + 1)..<max(i + 1, ps.count) {
                    let (a, b) = ps[i], (c, d) = ps[j]
                    if (a - c) * (b - d) < 0 { n += 1 }
                } }
            }
            return n
        }
        var best = layers, bestN = cross()
        for it in 0..<8 where bestN > 0 {
            let downward = it % 2 == 0
            let order = downward ? Array(1..<max(1, count)) : Array((0..<max(0, count - 1)).reversed())
            for li in order {
                let nb = downward ? up : down
                var keyed: [(s: String, b: Double, i: Int)] = []
                for (i, s) in layers[li].enumerated() {
                    let n = nb[s] ?? []
                    var b = pos[s] ?? 0
                    if !n.isEmpty { b = n.reduce(0.0) { $0 + (pos[$1] ?? 0) } / Double(n.count) }
                    keyed.append((s, b, i))
                }
                keyed.sort { $0.b != $1.b ? $0.b < $1.b : $0.i < $1.i }
                layers[li] = keyed.map(\.s)
                for (i, s) in layers[li].enumerated() { pos[s] = Double(i) }
            }
            let n = cross()
            if n < bestN { bestN = n; best = layers }
        }
        layers = best
        setPos()

        // x: packed, then pulled toward the middle of what each waits on (down) and what waits on it (up), order and
        // spacing kept: the mean of a left-packed and a right-packed placement keeps both
        let w: (String) -> CGFloat = { byId[$0] != nil ? boxW : slotW }
        var x: [String: CGFloat] = [:]
        for l in layers { var at: CGFloat = 0; for s in l { x[s] = at + w(s) / 2; at += w(s) + gapX } }
        func place(_ l: [String], want: [String: CGFloat]) {
            guard !l.isEmpty else { return }
            let gap: (Int) -> CGFloat = { i in w(l[i - 1]) / 2 + gapX + w(l[i]) / 2 }
            var a = l.map { want[$0]! }, b = a
            for i in 1..<l.count { a[i] = max(a[i], a[i - 1] + gap(i)) }
            for i in stride(from: l.count - 2, through: 0, by: -1) { b[i] = min(b[i], b[i + 1] - gap(i + 1)) }
            for (i, s) in l.enumerated() { x[s] = ((a[i] + b[i]) / 2).rounded() }
        }
        // a wrapped row lines up under its layer's first row: its boxes from the same left edge, the bends after them
        func align(_ l: [String], under first: [String]) {
            var at = first.filter { byId[$0] != nil }.map { x[$0]! - boxW / 2 }.min() ?? 0
            for s in l where byId[s] != nil { x[s] = at + boxW / 2; at += boxW + gapX }
            for s in l where byId[s] == nil { x[s] = at + slotW / 2; at += slotW + gapX }
        }
        for pass in 0..<4 {
            let downward = pass % 2 == 0
            let order = downward ? Array(0..<count) : Array((0..<count).reversed())
            for li in order {
                let nb = downward ? up : down
                var want: [String: CGFloat] = [:]
                // going down, a bend counts as its source box: wrapped rows centre under the source instead of drifting
                // sideways one row at a time after the previous row's bend
                let at: (String) -> CGFloat = { n in downward ? x[slotSource[n] ?? n]! : x[n]! }
                if let f = wrapFirst[li] { align(layers[li], under: layers[f]); continue }
                for s in layers[li] { let n = nb[s] ?? []; want[s] = n.isEmpty ? x[s]! : n.map(at).reduce(0, +) / CGFloat(n.count) }
                place(layers[li], want: want)
            }
        }
        for li in 0..<count { if let f = wrapFirst[li] { align(layers[li], under: layers[f]) } }   // the last pass moved first rows
        let lo = layers.flatMap { $0 }.map { x[$0]! - w($0) / 2 }.min() ?? 0
        for k in x.keys { x[k]! -= lo }
        let hi = layers.flatMap { $0 }.map { x[$0]! + w($0) / 2 }.max() ?? 0
        let top: (Int) -> CGFloat = { CGFloat($0) * (boxH + gapY) }

        var boxes: [(String, CGRect)] = []
        for l in layers { for s in l where byId[s] != nil { boxes.append((s, CGRect(x: x[s]! - boxW / 2, y: top(layer[s]!), width: boxW, height: boxH))) } }
        var lines: [Line] = []
        for (e, bends, back) in routes {
            let a = CGPoint(x: x[e.from]!, y: top(layer[e.from]!) + boxH), b = CGPoint(x: x[e.to]!, y: top(layer[e.to]!))
            // a bus bend runs straight down its wrapped row (top to bottom), so the curves between stay in the gaps between
            // rows; any other bend is one point at mid-layer
            let mids = bends.flatMap { s -> [CGPoint] in
                let k = slotLayer[s]!
                return slotSource[s] != nil ? [CGPoint(x: x[s]!, y: top(k)), CGPoint(x: x[s]!, y: top(k) + boxH)] : [CGPoint(x: x[s]!, y: top(k) + boxH / 2)]
            }
            lines.append(Line(from: e.from, to: e.to, points: [a] + mids + [b], done: e.done, problem: e.problem != nil, back: back))
        }
        return Part(boxes: boxes, lines: lines, size: CGSize(width: hi, height: top(count - 1) + boxH), crossings: bestN)
    }
}

extension BridgeClient {
    /// GET /v1/todos/graph?days=: what waits on what. A bridge without the route throws `.http(404, …)`.
    public func todoGraph(days: Int = 7) async throws -> TodoGraph {
        let (status, t) = try await exchange(request("GET", "/v1/todos/graph?days=\(days)", timeout: 8))
        guard status == 200 else { throw BridgeError.http(status, Self.message(t)) }
        guard let v = try? JSONDecoder().decode(TodoGraph.self, from: Data(t.utf8)) else { throw BridgeError.badResponse }
        return v
    }
}

/// The Graph button's data (#1980): fetched when the graph opens and every 5 s while it is on screen and the app is active
/// (`isActive`, the To-do store's own: never in the background, never for an on-device-only host). Whether it is open, Show
/// done and the hidden kinds are kept in UserDefaults (#441: it comes back with the panel).
@MainActor @Observable
public final class TodoGraphStore {
    public static let openKey = "BridgeChat.todosGraphOpen"
    public static let showDoneKey = "BridgeChat.todosGraphShowDone"
    public static let hiddenKey = "BridgeChat.todosGraphHidden"
    public static let every: TimeInterval = 5
    /// The filter chips, in order: For you (with results), For Claude, Open.
    public static let groups = ["you", "claude", "open"]

    public private(set) var graph: TodoGraph?
    public private(set) var loaded = false
    public private(set) var unsupported = false
    public private(set) var unreachable = false

    public var isOpen: Bool { didSet { if isOpen != oldValue { defaults.set(isOpen, forKey: Self.openKey) } } }
    public var showDone: Bool { didSet { if showDone != oldValue { defaults.set(showDone, forKey: Self.showDoneKey) } } }
    public private(set) var hidden: Set<String> { didSet { if hidden != oldValue { defaults.set(hidden.sorted(), forKey: Self.hiddenKey) } } }

    @ObservationIgnored private let makeClient: () -> BridgeClient
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private let isActive: @MainActor () -> Bool
    @ObservationIgnored private var nextPoll = Date.distantPast

    public init(makeClient: @escaping () -> BridgeClient, defaults: UserDefaults = .standard, isActive: @escaping @MainActor () -> Bool = { true }) {
        self.makeClient = makeClient; self.defaults = defaults; self.isActive = isActive
        isOpen = defaults.bool(forKey: Self.openKey)
        showDone = defaults.object(forKey: Self.showDoneKey) as? Bool ?? true
        hidden = Set((defaults.array(forKey: Self.hiddenKey) as? [String]) ?? []).intersection(Self.groups)
    }

    public func toggle(_ group: String) { if hidden.contains(group) { hidden.remove(group) } else { hidden.insert(group) } }
    public func shows(_ group: String) -> Bool { !hidden.contains(group) }

    /// The graph after the filters.
    public var shown: TodoGraph? { graph?.filtered(showDone: showDone, hidden: hidden) }
    /// The bridge has open to-dos at all (else the empty text says so, not "nothing matches").
    public var hasOpen: Bool { graph?.nodes.contains { $0.isTodo && !$0.isDone } ?? false }

    public func load() async {
        do {
            let g = try await makeClient().todoGraph()
            if g != graph { graph = g }
            unsupported = false; unreachable = false; loaded = true
        } catch BridgeError.http(404, _) {
            unsupported = true; loaded = true
        } catch {
            // the graph closed (or the app left) mid-request: not an unreachable bridge (code review of #1980)
            if Task.isCancelled || BridgeClient.isCancellation(error) { return }
            unreachable = true; loaded = true
        }
    }

    /// Runs for as long as the calling task (the graph's own view): loads now, then every 5 s, only while the app is active
    /// (the first tick after it comes back loads at once).
    public func run() async {
        nextPoll = .distantPast
        while !Task.isCancelled {
            if isActive() {
                if Date() >= nextPoll { await load(); nextPoll = Date().addingTimeInterval(Self.every) }
            } else { nextPoll = .distantPast }
            try? await Task.sleep(nanoseconds: 500_000_000)
        }
    }
}

/// The graph's layouts by (graph, room), the last few kept (code review of #1980): a body pass, a poll with nothing new and a
/// zoom all reuse the one laid out; the room is rounded to the point.
@MainActor
final class TodoGraphLayoutMemo {
    private struct Key: Equatable { var graph: TodoGraph; var room: CGFloat }
    private var kept: [(key: Key, layout: TodoGraphLayout)] = []
    static let keep = 4
    /// How many layouts were worked out (tests).
    private(set) var builds = 0

    func layout(_ g: TodoGraph, room: CGFloat) -> TodoGraphLayout {
        let k = Key(graph: g, room: room.rounded())
        if let i = kept.firstIndex(where: { $0.key == k }) {
            let hit = kept.remove(at: i); kept.insert(hit, at: 0)
            return hit.layout
        }
        builds += 1
        let l = TodoGraphLayout.make(g, room: k.room)
        kept.insert((k, l), at: 0)
        if kept.count > Self.keep { kept.removeLast() }
        return l
    }

    /// What the view draws at `viewport`: the zoom that fits the width, and the layout at the room that zoom gives. Zoom
    /// (pinch or − / +) only scales this layout: the boxes never reflow mid-pinch.
    func plan(_ g: TodoGraph, viewport: CGSize) -> (layout: TodoGraphLayout, fit: CGFloat) {
        let inner = { (w: CGFloat) in max(0, w - 2 * TodoGraphLayout.margin) }
        let first = layout(g, room: inner(viewport.width))
        let f = Self.fit(first.size.width, viewport)
        return (f == 1 ? first : layout(g, room: inner(viewport.width / f)), f)
    }

    /// The zoom that fits the drawing's width: never under 60 percent, never over 100.
    static func fit(_ width: CGFloat, _ viewport: CGSize) -> CGFloat {
        guard width > 0, viewport.width > 0 else { return 1 }
        return min(1, max(0.6, (viewport.width - 8) / width))
    }
}
