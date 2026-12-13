import Foundation

/// The Changes panel's stub data (#1977), neutral names only: the `shop-api` stack !40 (merged) → !41 → !42 (draft), the
/// `web-app` root #18, and five merged rows, in the bridge's served order. `review: true` (#1997) adds, after his own
/// trees, one change he is asked to review (`lib-core#7`) and one open in a repo he watches (`infra#5`). Shared by the package's tests, its shot test and
/// Roundhouse's ChangesPanelUITests. Times are relative to `now` (epoch ms).
public enum ChangesFixture {
    public static func rows(now: Double, fortyMerged: Bool = true, review: Bool = false) -> [[String: Any]] {
        let m = 60_000.0, h = 3_600_000.0
        var forty: [String: Any] = ["id": "shop-api!40", "ref": "!40", "repo": "shop-api", "title": "Quota core", "state": fortyMerged ? "merged" : "open",
                                    "url": "https://forge.example/shop-api/40", "source": "feature/quota-core", "target": "main", "pipeline": "passed",
                                    "comments": ["open": 0, "total": 4], "agent": "a-quota", "agentLabel": "Quota core build", "depth": 0, "kids": ["shop-api!41"],
                                    "created": now - 30 * h, "updated": now - 2 * h]
        if fortyMerged { forty["endedAt"] = now - h }
        var fortyOne: [String: Any] = ["id": "shop-api!41", "ref": "!41", "repo": "shop-api", "title": "Add rate limiter", "state": "open",
                                       "url": "https://forge.example/shop-api/41", "source": "feature/rate-limit", "target": "feature/quota-core", "parent": "shop-api!40",
                                       "pipeline": "failed", "approvals": ["have": 0, "need": 2], "agent": "a-limit", "agentLabel": "Rate limiter build",
                                       "comments": ["open": 3, "total": 7, "latest": [
                                           ["author": "dana", "text": "This window resets on deploy, is that intended? Could we persist the counters somewhere that survives a restart?", "at": now - 20 * m, "where": "src/limit.ts:88"],
                                           ["author": "lee", "text": "Needs a test for the burst case.", "at": now - h],
                                           ["author": "dana", "text": "Rename `bucket` to `window`.", "at": now - 2 * h, "resolved": true],
                                           ["author": "sam", "text": "Nice, the limiter reads well.", "at": now - 3 * h],
                                       ]],
                                       "depth": 1, "kids": ["shop-api!42"], "then": "main", "created": now - 20 * h, "updated": now - 20 * m]
        fortyOne["look"] = fortyMerged ? ["comments", "pipeline", "retarget"] : ["comments", "pipeline"]
        fortyOne["fix"] = ["text": "Fix change shop-api!41: pipeline failed, 3 new comments"]   // served by the bridge (changeFix), never built here
        if fortyMerged { fortyOne["retarget"] = ["to": "main"] }
        var rows: [[String: Any]] = [
            forty, fortyOne,
            ["id": "shop-api!42", "ref": "!42", "repo": "shop-api", "title": "Rate limit dashboard", "state": "draft", "source": "feature/rl-dash",
             "target": "feature/rate-limit", "parent": "shop-api!41", "depth": 2, "then": "main", "created": now - 10 * h, "updated": now - 3 * h],
            ["id": "web-app#18", "ref": "#18", "repo": "web-app", "title": "Fix flaky login test", "state": "open", "url": "https://forge.example/web-app/18",
             "source": "fix/login", "target": "main", "pipeline": "passed", "approvals": ["have": 1, "need": 2], "comments": ["open": 0, "total": 2],
             "depth": 0, "created": now - 5 * h, "updated": now - 4 * h],
        ]
        if review {
            rows.append(["id": "lib-core#7", "ref": "#7", "repo": "lib-core", "title": "Parse dates in the user's zone", "state": "open", "role": "review",
                         "url": "https://forge.example/lib-core/7", "source": "fix/zones", "target": "main", "pipeline": "passed", "author": "dana",
                         "approvals": ["have": 0, "need": 1], "comments": ["open": 0, "total": 1], "depth": 0, "created": now - 6 * h, "updated": now - h])
            rows.append(["id": "infra#5", "ref": "#5", "repo": "infra", "title": "Bump the runner image", "state": "open", "role": "watch",
                         "url": "https://forge.example/infra/5", "source": "chore/runner", "target": "main", "pipeline": "running", "author": "lee",
                         "depth": 0, "created": now - 8 * h, "updated": now - 2 * h])
        }
        for k in 0..<5 {
            rows.append(["id": "shop-api!3\(k)", "ref": "!3\(k)", "repo": "shop-api", "title": ["Cache headers", "Log levels", "Retry budget", "Health check", "Docs links"][k],
                         "state": "merged", "source": "feature/old-\(k)", "target": "main", "depth": 0, "created": now - Double(50 + k) * h, "endedAt": now - Double(24 + k) * h])
        }
        return rows.map { r in r["role"] == nil ? r.merging(["role": "mine"]) { a, _ in a } : r }   // as the bridge serves them: every row names its role
    }

    /// #1998: three open changes in `old-tool`, a repo to ignore: two nobody needs, and one a to-do waits on (`waited`, so the
    /// stub keeps it with a grey "kept" tag when the repo is ignored). Put them after `rows(now:)`.
    public static func oldToolRows(now: Double) -> [[String: Any]] {
        let h = 3_600_000.0
        return [
            ["id": "old-tool!1", "ref": "!1", "repo": "old-tool", "title": "Tidy the old importer", "state": "open", "source": "tidy", "target": "main",
             "depth": 0, "created": now - 900 * h, "updated": now - 800 * h],
            ["id": "old-tool!2", "ref": "!2", "repo": "old-tool", "title": "Bump the parser", "state": "open", "source": "bump", "target": "main",
             "depth": 0, "created": now - 700 * h, "updated": now - 600 * h],
            ["id": "old-tool!3", "ref": "!3", "repo": "old-tool", "title": "Export the last report", "state": "open", "source": "export", "target": "main",
             "depth": 0, "created": now - 300 * h, "updated": now - 200 * h, "waited": true],
        ]
    }

    /// The to-dos that go with it: one for-you row waiting on !41, one ready row, and one waiting on a closed change.
    public static func todos(now: Double, closedWait: Bool = false) -> [[String: Any]] {
        var rows: [[String: Any]] = [
            ["id": 54, "title": "Check the staging dashboard", "kind": "for-you", "created": now - 7_200_000, "done": false],
            ["id": 55, "title": "Review the limiter on staging", "kind": "for-you", "created": now - 3_600_000, "done": false,
             "waits": [["change": "shop-api!41", "label": "!41"]], "depth": 1,
             "chips": [["kind": "change", "id": "shop-api!41", "role": "waits", "text": "MR !41", "tone": "plain"]]],
        ]
        if closedWait {
            rows.append(["id": 56, "title": "Ship the old quota fix", "kind": "for-you", "created": now - 1_800_000, "done": false,
                         "waits": [["change": "shop-api!29", "label": "!29", "problem": "closed"]], "depth": 1,
                         "chips": [["kind": "change", "id": "shop-api!29", "role": "waits", "text": "MR !29 \u{b7} closed", "tone": "warn"]]])
        }
        return rows
    }

    /// Two agents for the Agents panel (the rows the changes name).
    public static func agents(now: Double) -> [[String: Any]] {
        [["id": "a-limit", "label": "Rate limiter build", "state": "running", "startedAt": now - 1_800_000, "rev": 1, "lastAt": now - 60_000],
         ["id": "a-quota", "label": "Quota core build", "state": "done", "startedAt": now - 7_200_000, "endedAt": now - 3_600_000, "finishedAt": now - 3_600_000, "rev": 2]]
    }
}
