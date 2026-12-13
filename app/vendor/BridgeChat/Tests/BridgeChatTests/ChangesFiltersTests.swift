import XCTest
@testable import BridgeChat
import BridgeChatTestSupport

/// The Changes filters (#1998): decoding `filters`, `hidden`, `pin`, `filtered`; the patch the store sends and its rollback
/// when the write fails; the "not shown" words and the panel that stays while everything is hidden; the "kept" tags.
@MainActor
final class ChangesFiltersTests: XCTestCase {
    private func defaults() -> UserDefaults {
        let name = "changes-filters-tests-\(UUID().uuidString)"
        let d = UserDefaults(suiteName: name)!
        d.removePersistentDomain(forName: name)
        return d
    }
    private func client(_ url: String) -> BridgeClient { BridgeClient(config: BridgeConfig(baseURL: URL(string: url)!, sessionKey: "k")) }

    func testDecodesFiltersHiddenPinAndFiltered() throws {
        let p = try JSONDecoder().decode(ChangesPage.self, from: Data(#"""
            {"last": 4, "changes": [{"id": "old-tool!3", "title": "T", "state": "open", "repo": "old-tool", "pin": "wait", "filtered": "repo"},
                                    {"id": "a!1", "title": "A", "state": "open"}],
             "filters": {"ignoreRepos": ["old-tool", "group/sub/x"], "maxAgeDays": 730}, "hidden": {"repo": 2, "age": 1}}
            """#.utf8))
        XCTAssertEqual(p.filters, ChangeFilters(ignoreRepos: ["old-tool", "group/sub/x"], maxAgeDays: 730))
        XCTAssertEqual(p.hidden, ChangeHidden(repo: 2, age: 1)); XCTAssertEqual(p.hidden?.reasons, "2 ignored, 1 old")
        XCTAssertEqual([p.changes?[0].pin, p.changes?[0].filtered], ["wait", "repo"])
        XCTAssertNil(p.changes?[1].pin); XCTAssertNil(p.changes?[1].filtered)
        let old = try JSONDecoder().decode(ChangesPage.self, from: Data(#"{"last": 1, "changes": []}"#.utf8))
        XCTAssertNil(old.filters, "an older bridge serves none: no funnel"); XCTAssertNil(old.hidden)
        let odd = try JSONDecoder().decode(ChangesPage.self, from: Data(#"{"last": 1, "changes": [], "filters": {"maxAgeDays": "x"}, "hidden": {"repo": -3}}"#.utf8))
        XCTAssertEqual(odd.filters, ChangeFilters(ignoreRepos: [], maxAgeDays: 365)); XCTAssertEqual(odd.hidden?.total, 0)
        XCTAssertEqual(ChangeFilters.ageLabel(730), "2 years"); XCTAssertEqual(ChangeFilters.ageLabel(100), "100 days")
        let patch = ChangeFiltersPatch(ignoreAdd: ["New", "OLD-tool"], ignoreRemove: ["old-tool"], maxAgeDays: 0)
        XCTAssertEqual(patch.applied(to: p.filters!), ChangeFilters(ignoreRepos: ["group/sub/x", "New", "OLD-tool"], maxAgeDays: 0), "remove, then add, then age")
    }

    func testNotShownWordsKeptTagsAndThePanelStaysWhenEverythingIsHidden() throws {
        let s = ChangesStore(makeClient: { self.client("http://127.0.0.1:9") }, defaults: defaults())
        s.setHint(3)
        let page = { (o: [String: Any]) in try JSONDecoder().decode(ChangesPage.self, from: JSONSerialization.data(withJSONObject: o)) }
        s.apply(try page(["last": 3, "changes": [
            ["id": "web-app!1", "ref": "!1", "title": "old base", "state": "open", "kids": ["web-app!2"], "pin": "kids", "filtered": "age"],
            ["id": "web-app!2", "ref": "!2", "title": "fresh", "state": "open", "depth": 1],
            ["id": "old-tool!3", "ref": "!3", "repo": "old-tool", "title": "waited", "state": "open", "pin": "wait", "filtered": "repo"],
            ["id": "x!4", "title": "agent", "state": "open", "pin": "agent", "filtered": "repo"], ["id": "x!5", "title": "kept", "state": "open", "pin": "keep", "filtered": "repo"],
        ], "filters": ["ignoreRepos": ["old-tool"], "maxAgeDays": 365], "hidden": ["repo": 2, "age": 1]]))
        XCTAssertEqual(s.hiddenText, "3 not shown: 2 ignored, 1 old")
        XCTAssertEqual(s.keptText(s.row("web-app!1")!), "kept: !2 targets it")
        XCTAssertEqual(s.keptText(s.row("old-tool!3")!), "kept: a to-do waits on it")
        XCTAssertEqual(s.keptText(s.row("x!4")!), "kept: an agent is on it"); XCTAssertEqual(s.keptText(s.row("x!5")!), "kept: pinned")
        XCTAssertNil(s.keptText(s.row("web-app!2")!)); XCTAssertEqual(s.keptCount, 4)
        // everything hidden: the panel stays (the hint stays) so it can say why
        s.apply(try page(["last": 4, "changes": [], "filters": ["ignoreRepos": ["old-tool"], "maxAgeDays": 365], "hidden": ["age": 3]]))
        XCTAssertTrue(s.available); XCTAssertEqual(s.hiddenText, "3 not shown: 3 old")
        // nothing hidden and no rows: gone, as before
        s.apply(try page(["last": 5, "changes": [], "filters": ["ignoreRepos": [], "maxAgeDays": 365]]))
        XCTAssertFalse(s.available); XCTAssertNil(s.hiddenText); XCTAssertNil(s.filters)
    }

    /// Settings / the funnel: each control sends one patch; the stub (like the bridge) answers the swept list. A write that
    /// fails puts the control back and says why.
    func testPatchesAndRollback() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let now = Date().timeIntervalSince1970 * 1000
        stub.setChanges(ChangesFixture.rows(now: now) + ChangesFixture.oldToolRows(now: now), names: (one: "MR", many: "MRs"))
        stub.setChangeFilters(hiddenAge: 1)
        let s = ChangesStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        s.setHint(1); await s.poll()
        XCTAssertEqual(s.filters, ChangeFilters(ignoreRepos: [], maxAgeDays: 365)); XCTAssertEqual(s.hiddenText, "1 not shown: 1 old")
        XCTAssertEqual(s.reposToIgnore, ["old-tool", "shop-api", "web-app"], "the repos in the panel, for the one-tap menu")
        XCTAssertNil(s.leaveCount("old-tool"), "no count until the bridge's dry run answers")
        stub.setChangeDryRun(["old-tool": 2])
        await s.loadLeave("old-tool")
        XCTAssertEqual(s.leaveCount("old-tool"), 2, "the bridge's count (its pins: the to-do's wait keeps one)")
        XCTAssertEqual(stub.changeDryRuns.map { $0 as NSDictionary }, [["patches": [["ignoreAdd": ["old-tool"]]]]] as [NSDictionary])
        XCTAssertEqual(stub.changeFilterPatches.count, 0, "a dry run changes nothing")
        await s.setFilters(ChangeFiltersPatch(maxAgeDays: 730))
        await s.setFilters(ChangeFiltersPatch(ignoreAdd: ["old-tool"]))
        XCTAssertEqual(stub.changeFilterPatches.map { $0 as NSDictionary }, [["maxAgeDays": 730], ["ignoreAdd": ["old-tool"]]] as [NSDictionary])
        XCTAssertEqual(s.filters, ChangeFilters(ignoreRepos: ["old-tool"], maxAgeDays: 730))
        XCTAssertEqual(s.hiddenText, "3 not shown: 2 ignored, 1 old")
        XCTAssertEqual(s.changes.filter { $0.repo == "old-tool" }.map(\.id), ["old-tool!3"], "the waited one stays")
        XCTAssertEqual(s.keptText(s.row("old-tool!3")!), "kept: a to-do waits on it")
        XCTAssertFalse(s.reposToIgnore.contains("old-tool"))
        // the write fails: the control goes back, the words say why
        stub.failChangeFilters()
        await s.setFilters(ChangeFiltersPatch(maxAgeDays: 0))
        XCTAssertEqual(s.filters?.maxAgeDays, 730, "put back"); XCTAssertNotNil(s.filtersError)
        stub.failChangeFilters(false)
        await s.setFilters(ChangeFiltersPatch(ignoreRemove: ["old-tool"]))
        XCTAssertNil(s.filtersError); XCTAssertEqual(s.filters?.ignoreRepos, [])
        XCTAssertEqual(Set(s.changes.filter { $0.repo == "old-tool" }.map(\.id)), ["old-tool!1", "old-tool!2", "old-tool!3"], "back")
        XCTAssertEqual(s.hiddenText, "1 not shown: 1 old")
    }

    /// Settings with no store (every host but the AI window's) or no hint (home): no section, and nothing is sent.
    func testHomeSendsNoFiltersRequest() async throws {
        let stub = StubBridge(); try stub.start(); defer { stub.stop() }
        let s = ChangesStore(makeClient: { self.client(stub.url) }, defaults: defaults())
        await s.poll()
        await s.setFilters(ChangeFiltersPatch())   // an empty patch: nothing to send
        XCTAssertFalse(s.available)
        XCTAssertEqual(stub.requests(method: "POST", pathPrefix: "/v1/changes").count, 0)
        XCTAssertEqual(stub.requests(method: "GET", pathPrefix: "/v1/changes").count, 0)
    }
}
