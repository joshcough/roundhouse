import Foundation

/// The web board's device-wide preferences inside the app (to-do #1273): text size, layout, dock, lanes, tabs, folds. Set
/// once, they hold on every bridge. The board keeps them in its localStorage, which is per origin; the app shows boards
/// at more than one origin (the bundled board at `nr-board://app`, and on a Mac each own bridge's page at
/// `http://127.0.0.1:<port>`), so the app holds the one copy and hands it to every page it loads (`script`). The page
/// sends each change back (`handle`, the `nrPrefs` message), and the app hands the new copy to the next load.
///
/// A bridge's own preferences (to-do list repo, plan repo, Jira list, draft, token, ...) never come here: the board keeps
/// them per bridge in its own storage (board/src/Utils/Prefs.js BRIDGE_KEYS), and this refuses them too.
///
/// The move, once: an app that has no copy yet hands the page `device: null`; the page then sends what its own storage
/// holds (`seed`), which is taken only while there is still no copy. That is the page of the live bridge, the first one
/// loaded after the update.
public enum BoardDevicePrefs {
    public static let key = "boardDevicePrefs"
    /// The message handler's name (window.webkit.messageHandlers.nrPrefs).
    public static let handler = "nrPrefs"
    /// Board/src/Utils/Prefs.js BRIDGE_KEYS: never device-wide.
    public static let bridgeKeys: Set<String> = ["token", "draft", "chatFrom", "outbox", "capture", "cardTraces", "todoRepo", "planRepo", "jiraList", "openTodos", "seenNoteT", "workHidden", "workJobFolds", "workTicketFolds", "todoGroupFolds", "jiraShowDone", "jiraEpic"]
    public static let maxEntries = 64, maxValue = 16 * 1024

    /// The copy, or nil before the first page sent its seed.
    public static func values(_ d: UserDefaults = .standard) -> [String: String]? { d.dictionary(forKey: key) as? [String: String] }

    /// A key the board may keep device-wide: a short name of letters and digits that is not a bridge's.
    public static func okKey(_ k: String) -> Bool {
        (1...40).contains(k.count) && k.first!.isLetter && k.unicodeScalars.allSatisfy { $0.isASCII && CharacterSet.alphanumerics.contains($0) } && !bridgeKeys.contains(k)
    }

    /// One `nrPrefs` message: `{key, value}` (value null: removed) or `{seed: {key: value}}`. Returns whether the copy changed.
    @discardableResult
    public static func handle(_ body: Any, _ d: UserDefaults = .standard) -> Bool {
        guard let m = body as? [String: Any] else { return false }
        if let seed = m["seed"] as? [String: Any] {
            guard values(d) == nil else { return false }   // once: a copy already there wins
            var out: [String: String] = [:]
            for (k, v) in seed { if let s = v as? String, okKey(k), s.utf8.count <= maxValue, out.count < maxEntries { out[k] = s } }
            d.set(out, forKey: key)
            return true
        }
        guard let k = m["key"] as? String, okKey(k) else { return false }
        var cur = values(d) ?? [:]
        if let s = m["value"] as? String {
            guard s.utf8.count <= maxValue, cur[k] != nil || cur.count < maxEntries, cur[k] != s else { return false }
            cur[k] = s
        } else {
            guard m["value"] is NSNull || m["value"] == nil, cur[k] != nil else { return false }
            cur[k] = nil
        }
        d.set(cur, forKey: key)
        return true
    }

    /// Run at document start, before board.js: `window.nrPrefs = {profile, device}`. `profile`: the bridge the page shows
    /// when its origin is shared by several (the bundled board: "app:<profile id>"), so the board keeps that bridge's own
    /// preferences apart; nil for a page whose origin is its bridge's.
    public static func script(profile: String?, _ d: UserDefaults = .standard) -> String {
        var o: [String: Any] = ["device": values(d).map { $0 as Any } ?? NSNull()]
        if let profile { o["profile"] = profile }
        let json = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])).flatMap { String(data: $0, encoding: .utf8) } ?? "{\"device\":null}"
        let safe = json.replacingOccurrences(of: "\u{2028}", with: "\\u2028").replacingOccurrences(of: "\u{2029}", with: "\\u2029").replacingOccurrences(of: "</", with: "<\\/")
        return "window.nrPrefs = \(safe);"
    }
}
