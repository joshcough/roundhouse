import Foundation

/// The to-do graph's stub data (#1980): 12 boxes in the bridge's shapes. A store chain (#41 his app record → #42 Claude's
/// upload, which also waits on the running agent "Piano store build" → #43 the install → #44 his test), a sync chain with a
/// done blocker (#38, ticked yesterday) and a stopped agent (#45 → #46), a row waiting on a change (`shop-api!41`, the
/// Changes fixture's), and a lone open question (#48). `todos` is the same picture as `GET /v1/todos` rows (waits, blocks,
/// depth), `graph` as `GET /v1/todos/graph`, `agents` as the Agents rows. Times are relative to `now` (epoch ms).
public enum TodoGraphFixture {
    static let h = 3_600_000.0

    public static func agents(now: Double) -> [[String: Any]] {
        [["id": "w1", "label": "Piano store build", "model": "opus", "state": "running", "startedAt": now - 0.5 * h, "brief": "Build and sign the Piano app for the store.", "messages": []],
         ["id": "w2", "label": "Retro sync build", "model": "sonnet", "state": "stopped", "startedAt": now - 5 * h, "endedAt": now - 4 * h, "brief": "Sync Retro saves through iCloud.", "messages": []]]
    }

    public static func todos(now: Double) -> [[String: Any]] {
        func t(_ id: Int, _ title: String, _ kind: String, _ ago: Double, waits: [[String: Any]] = [], blocks: [Int] = [], depth: Int = 0) -> [String: Any] {
            var r: [String: Any] = ["id": id, "title": title, "kind": kind, "created": now - ago * h, "done": false]
            if !waits.isEmpty { r["waits"] = waits; r["depth"] = depth }
            if !blocks.isEmpty { r["blocks"] = blocks }
            // the chips the bridge serves (bridge/todos.mjs todoChips): one per wait, then one per row it unblocks
            let title = [41: "Create the Piano app record in App Store Connect", 42: "Upload the Piano build", 43: "Install the Piano build on your iPad",
                         44: "Test the Piano build on your iPad", 45: "Sync Retro saves through iCloud", 46: "Check your Retro saves on the iPhone"]
            let chips: [[String: Any]] = waits.map { w in
                if let n = w["todo"] as? Int { return ["kind": "todo", "id": "\(n)", "role": "waits", "text": "#\(n) " + (title[n] ?? ""), "tone": "plain"] }
                if let c = w["change"] as? String { return ["kind": "change", "id": c, "role": "waits", "text": "MR " + (w["label"] as? String ?? c), "tone": "plain"] }
                let p = w["problem"] as? String
                return ["kind": "agent", "id": w["agent"] as? String ?? "", "role": "waits", "text": "agent " + (w["label"] as? String ?? "") + (p.map { " \u{b7} " + $0 } ?? ""), "tone": p == nil ? "plain" : "warn"]
            } + blocks.map { n in ["kind": "todo", "id": "\(n)", "role": "unblocks", "text": "#\(n) " + (title[n] ?? ""), "tone": "plain"] }
            if !chips.isEmpty { r["chips"] = chips }
            return r
        }
        var done: [String: Any] = ["id": 38, "title": "Turn on iCloud for Retro on the iPhone", "kind": "for-you", "created": now - 30 * h, "done": true, "doneAt": now - 20 * h]
        done["app"] = "retro"
        return [
            t(48, "Which icon for the store listing?", "open", 1),
            t(41, "Create the Piano app record in App Store Connect", "for-you", 6, blocks: [42]),
            t(42, "Upload the Piano build", "for-claude", 5, waits: [["todo": 41, "title": "Create the Piano app record in App Store Connect"], ["agent": "w1", "label": "Piano store build"]], blocks: [43], depth: 1),
            t(45, "Sync Retro saves through iCloud", "for-claude", 4, waits: [["agent": "w2", "label": "Retro sync build", "problem": "stopped"]], blocks: [46], depth: 1),
            t(47, "Ship the rate limiter once it merges", "for-claude", 2, waits: [["change": "shop-api!41", "label": "!41"]], depth: 1),
            t(43, "Install the Piano build on your iPad", "for-claude", 5, waits: [["todo": 42, "title": "Upload the Piano build"]], blocks: [44], depth: 2),
            t(46, "Check your Retro saves on the iPhone", "for-you", 4, waits: [["todo": 45, "title": "Sync Retro saves through iCloud"]], depth: 2),
            t(44, "Test the Piano build on your iPad", "for-you", 5, waits: [["todo": 43, "title": "Install the Piano build on your iPad"]], depth: 3),
            done,
        ]
    }

    public static func graph(now: Double) -> [String: Any] {
        func n(_ id: Int, _ title: String, _ kind: String, _ status: String) -> [String: Any] {
            ["id": "t\(id)", "type": "todo", "todo": id, "kind": kind, "title": title, "status": status]
        }
        var done = n(38, "Turn on iCloud for Retro on the iPhone", "for-you", "done")
        done["doneAt"] = now - 20 * h; done["app"] = "retro"
        let nodes: [[String: Any]] = [
            n(41, "Create the Piano app record in App Store Connect", "for-you", "ready"),
            n(42, "Upload the Piano build", "for-claude", "blocked"),
            n(43, "Install the Piano build on your iPad", "for-claude", "blocked"),
            n(44, "Test the Piano build on your iPad", "for-you", "blocked"),
            n(45, "Sync Retro saves through iCloud", "for-claude", "blocked"),
            n(46, "Check your Retro saves on the iPhone", "for-you", "blocked"),
            n(47, "Ship the rate limiter once it merges", "for-claude", "blocked"),
            n(48, "Which icon for the store listing?", "open", "ready"),
            done,
            ["id": "a:w1", "type": "agent", "agent": "w1", "label": "Piano store build", "status": "running"],
            ["id": "a:w2", "type": "agent", "agent": "w2", "label": "Retro sync build", "status": "stopped", "problem": "stopped"],
            ["id": "c:shop-api!41", "type": "change", "change": "shop-api!41", "label": "!41"],
        ]
        let edges: [[String: Any]] = [
            ["from": "t41", "to": "t42"], ["from": "a:w1", "to": "t42"], ["from": "t42", "to": "t43"], ["from": "t43", "to": "t44"],
            ["from": "t38", "to": "t45", "done": true], ["from": "a:w2", "to": "t45", "problem": "stopped"], ["from": "t45", "to": "t46"],
            ["from": "c:shop-api!41", "to": "t47"],
        ]
        return ["last": 30, "days": 7, "nodes": nodes, "edges": edges]
    }
}
