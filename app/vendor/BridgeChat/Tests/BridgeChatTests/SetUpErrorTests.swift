import XCTest
@testable import Accounts
@testable import BridgeChat

/// Every error of the set-up, in one list (nr#195): complete, in plain words, with the next step. docs/setup-errors.md is this
/// list; after a change write it again with SETUP_ERRORS_WRITE=1.
final class SetUpErrorTests: XCTestCase {
    private typealias E = SetUpError
    private static let r = RoundhouseSetUp.standard()
    private static let lm = AIProvider.ownServer(name: "LM Studio", address: URL(string: "http://192.168.1.20:1234")!)
    /// (the error, what the person did or what happened)
    private static let groups: [(String, [(E, String)])] = [
        ("The Mac this app is on", [
            (.thisMacSilent, "\u{201C}Use this Mac\u{201D} was pressed, and Roundhouse stopped just then"),
            (.thisMacStopped(r.stopped), "This Mac is connected, and Roundhouse is not running any more"),
            (.thisMacUnknown(r.unknown), "An old Roundhouse or another program answers there"),
            (.thisMacClaudeOff(r.noClaude), "Roundhouse was set up without Claude for apps"),
            (.thisMacStillAbsent, "\u{201C}Look for Roundhouse again\u{201D} found nothing"),
        ]),
        ("An address that was typed", [
            (.noAddress(mac: true), "No address, or one that is none, for a Mac"),
            (.noAddress(mac: false), "The same for an AI server"),
            (.notAnAddress("hello"), "A word instead of an address (on a Mac)"),
            (.ownDevice("127.0.0.1", mac: true), "This very iPad or iPhone as the address of a Mac"),
            (.ownDevice("127.0.0.1", mac: false), "The same as the address of an AI server"),
            (.needsHTTPS, "An address on the internet without https"),
            (.silentHere("127.0.0.1:9999"), "This Mac, at an address where nothing runs"),
            (.silentMac("192.168.1.20:8788", onMac: true), "Another Mac that does not answer, asked from a Mac"),
            (.silentMac("192.168.1.20:8788", onMac: false), "A Mac that does not answer, asked from an iPad or iPhone"),
            (.silentServerHere("127.0.0.1:1234"), "LM Studio or Ollama on this Mac, not switched on"),
            (.silentServer("192.168.1.20", onMac: true), "An AI server that does not answer, asked from a Mac"),
            (.silentServer("192.168.1.20", onMac: false), "The same from an iPad or iPhone"),
            (.noRoundhouseThere("192.168.1.20:8080"), "Another program answers there"),
            (.noServerThere, "Another program answers there, and an AI server was meant"),
        ]),
        ("A password", [
            (.wantsPassword(whose: .thisMac), "Roundhouse on this Mac has a password"),
            (.wantsPassword(whose: .otherMac), "Roundhouse on another Mac has one"),
            (.wantsPassword(whose: .computer), "The computer in an app without Roundhouse has one"),
            (.wantsPassword(whose: .server), "The AI server has one"),
            (.wrongPassword(whose: .thisMac), "The wrong one for this Mac"),
            (.wrongPassword(whose: .otherMac), "The wrong one for another Mac"),
            (.wrongPassword(whose: .server), "The wrong one for the AI server"),
        ]),
        ("An AI server that can not answer yet", [
            (.noTalkingModel("LM Studio"), "It has no model that can talk"),
            (.noModelAnswered("LM Studio"), "It has models, and none answers a test question"),
        ]),
        ("It was set up, and does not answer now", [
            (.macAway(simple: false), "The Mac is off, asleep or not online"),
            (.macAway(simple: true), "The same in an app without Roundhouse"),
            (.macBroken(simple: false, thisMac: true), "Roundhouse on this Mac answers with an error"),
            (.macBroken(simple: false, thisMac: false), "Roundhouse on another Mac does"),
            (.macBroken(simple: true, thisMac: false), "The computer in an app without Roundhouse does"),
            (.macUnknown(simple: false), "Roundhouse on another Mac is too old, or too new"),
            (.macUnknown(simple: true), "The program on the computer is"),
            (.serverAway, "LM Studio or Ollama was closed"),
            (.serverLocked("LM Studio"), "It has a password now"),
            (.serverSays(lm, .http(500, nil)), "It answers with an error"),
            (.serverSays(lm, .badResponse), "It answers with something else"),
        ]),
        ("The way to the Mac away from home (iPad and iPhone only)", [
            (.codeUnread("iPhone"), "The device was locked when the app started, so its pairing could not be read"),
            (.codeGone("iPhone"), "The pairing was lost, or taken out here or in another app"),
            (.addressOnly, "The person chose Address only, and the Mac does not answer"),
        ]),
        ("A company's key", [
            (.noCompany, "No company is picked"),
            (.noKey, "No key is pasted"),
            (.noModels(.openai), "The key opens no AI"),
            (.companySays(.openai, .http(401, nil)), "The key is wrong"),
            (.companySays(.openai, .http(402, nil)), "The account is empty"),
            (.companySays(.openai, .http(429, nil)), "Too many questions"),
            (.companySays(.openai, .http(400, nil)), "The company does not take the question"),
            (.companySays(.openai, .http(500, nil)), "The company has trouble"),
            (.companySays(.openai, .http(418, nil)), "Any other answer"),
            (.companySays(.openai, .unreachable), "No internet"),
            (.companySays(.openai, .timeout), "It takes too long"),
            (.companySays(.openai, .interrupted), "The connection broke"),
            (.companySays(.openai, .badResponse), "It answers with something else"),
        ]),
        ("Keeping it on this device", [
            (.notSaved(AccountsError.locked), "The device is locked"),
            (.notSaved(AccountsError.busy), "Two apps save at the same moment"),
            (.notSaved(AccountsError.unreadable(.ai)), "A newer app saved it"),
            (.notSaved(AccountsError.keychain(-50)), "The device refuses"),
            (.notSaved(nil), "Anything else"),
            (.notRemoved(AccountsError.keychain(-50)), "The device refuses to take it out"),
            (.notRemoved(nil), "It could not be taken out, anything else"),
        ]),
        ("The code a Mac shows (iPad and iPhone only)", [
            (.noCamera("iPad"), "The camera was refused"),
            (.notACode, "Another code was scanned"),
            (.codeOffline("iPad"), "No internet"),
            (.codeNotSent("iPad"), "The code did not get through"),
            (.codeTooOld, "The Mac's side did not take it"),
            (.macAwayWhilePairing("iPad"), "The connection is lost while the Mac waits for the code"),
            (.codeRanOut, "Nobody typed the code at the Mac for 5 minutes, or it was refused there"),
            (.noCodes("iPad"), "A device that cannot keep the keys for it"),
        ]),
    ]
    private static let all = groups.flatMap(\.1)

    func testEveryErrorIsInTheList() {
        XCTAssertEqual(Set(E.Kind.allCases).subtracting(Self.all.map(\.0.kind)), [], "a case without an example")
    }

    /// Words a person who never heard of any of this cannot act on.
    private static let never = #"\b(builds?|built|sign(ed|ing|ature)|places?|entitlements?|provision\w*|keychain|group|sandbox|bridge|token|ports?|relay|daemon|HTTP|QR|JSON|null|nil|optional|errSec\w*|status|loopback|localhost)\b|Error Domain"#
    func testEveryErrorIsPlainAndSaysWhatToDo() {
        let next = #"\b(again|type|check|copy|paste|update|ask|pick|make|scan|press|restart\w*|unlock|load|allow|switch(ed)? on|add|close)\b"#
        for (e, _) in Self.all {
            let w = e.words.replacingOccurrences(of: #"https?://"#, with: "", options: .regularExpression)
            XCTAssertNil(w.range(of: Self.never, options: [.regularExpression, .caseInsensitive]), "\(e.kind): \(w)")
            XCTAssertNil(w.range(of: #"\bcode -?\d"#, options: [.regularExpression, .caseInsensitive]), "a number nobody can use, \(e.kind): \(w)")
            XCTAssertNotNil(w.range(of: next, options: [.regularExpression, .caseInsensitive]), "no next step, \(e.kind): \(w)")
        }
        XCTAssertNil(Self.r.wordsForClaude("One", "iPad").range(of: #"\b(sign(ed|ing)|entitlement|builds?)\b"#, options: .regularExpression))
    }

    /// No page of the set-up writes an error of its own beside the list.
    func testThePagesTakeTheirErrorsFromTheList() throws {
        let sources = Self.root.appendingPathComponent("swift/Sources/BridgeChat")
        let own = try NSRegularExpression(pattern: #"(problem = |trouble = (?!\"accounts)|\.failed, |Trouble\(error: )\s*\(?""#)
        for f in ["AccountsModel", "AccountsView", "AccountsPage", "ConnectAIView", "OwnServer", "PhoneApprovalsView"] {
            let s = try String(contentsOf: sources.appendingPathComponent(f + ".swift"), encoding: .utf8)
            for m in own.matches(in: s, range: NSRange(s.startIndex..., in: s)) { XCTFail("\(f): \(s[Range(m.range, in: s)!])\u{2026} is not in SetUpError") }
        }
    }

    func testTheListInTheDocsIsThisOne() throws {
        var out = "# Every error the set-up can show\n\nMade from `SetUpError` by `SetUpErrorTests`; do not edit it here. After a change: `cd swift && SETUP_ERRORS_WRITE=1 swift test --filter SetUpErrorTests`.\n\n\u{201C}Next\u{201D} is the button that does the next thing; none: it goes on by itself, or the words say all of it.\n"
        for (title, list) in Self.groups {
            out += "\n## \(title)\n\n| When | What it says | Next | In the code |\n|---|---|---|---|\n"
            for (e, when) in list { out += "| \(when) | \(e.words) | \(e.step?.rawValue ?? "") | `\(e.kind.rawValue)` |\n" }
        }
        #if os(macOS)
        let file = Self.root.appendingPathComponent("docs/setup-errors.md")
        if ProcessInfo.processInfo.environment["SETUP_ERRORS_WRITE"] == "1" { try out.write(to: file, atomically: true, encoding: .utf8) }
        XCTAssertEqual(try? String(contentsOf: file, encoding: .utf8), out, "write docs/setup-errors.md again: SETUP_ERRORS_WRITE=1")
        #endif
    }

    private static let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
}
