import Accounts
import Foundation
import os

/// Everything that can go wrong while somebody connects an app to who answers in its chat, in one list (nr#195): a page of the
/// set-up can show no error that is not a case here. Each says in plain words what to do next. docs/setup-errors.md is made
/// from the examples in SetUpErrorTests, which refuses a case without an example, a word the person cannot know, and a page that is out of date.
///
/// Words about installing Roundhouse come from `RoundhouseSetUp` and are carried in: an app without Roundhouse has none of them
/// in its file.
enum SetUpError: Equatable, Sendable {
    // The Mac this app is on
    case thisMacSilent
    case thisMacStopped(String)
    case thisMacUnknown(String)
    case thisMacClaudeOff(String)
    case thisMacStillAbsent
    // An address that was typed
    case noAddress(mac: Bool)
    case notAnAddress(String)
    case ownDevice(String, mac: Bool)
    case needsHTTPS
    case silentHere(String)
    case silentMac(String, onMac: Bool)
    case silentServerHere(String)
    case silentServer(String, onMac: Bool)
    case noRoundhouseThere(String)
    case noServerThere
    // A password
    case wantsPassword(whose: Whose)
    case wrongPassword(whose: Whose)
    // An AI server that is there and cannot answer
    case noTalkingModel(String)
    case noModelAnswered(String)
    // The one that is set up, and stopped answering
    case macAway(simple: Bool)
    case macBroken(simple: Bool, thisMac: Bool)
    case macUnknown(simple: Bool)
    case serverAway
    case serverLocked(String)
    case serverSays(AIProvider, BridgeError)
    // The way to the Mac away from home (to-do #4034)
    case codeUnread(String)
    case codeGone(String)
    case addressOnly
    // A company's key
    case noCompany, noKey
    case noModels(AIProvider)
    case companySays(AIProvider, BridgeError)
    // Keeping it on this device
    case notSaved(AccountsError?)
    case notRemoved(AccountsError?)
    // The code a Mac shows
    case codeOffline(String)
    case codeNotSent(String)
    case notACode
    case codeTooOld
    case codeRanOut
    case noCodes(String)
    case noCamera(String)
    case macAwayWhilePairing(String)

    /// Whose password it is: Claude knows one, whoever set up the computer knows the other.
    enum Whose: Equatable, Sendable { case thisMac, otherMac, computer, server }

    /// The button beside the words that does the next thing.
    enum Step: String, Sendable {
        case tryAgain = "Try again", useThisMac = "Use this Mac", copyWords = "Copy the words for Claude Code", lookAgain = "Look for Roundhouse again", connect = "Connect"
        case usePassword = "Use this password", typePassword = "Type its password", testAndSave = "Test and save", scanAgain = "Scan the code", openSettings = "Open Settings", useAutomatic = "Use Automatic"
    }

    private static let newCode = "On your Mac, press \u{201C}Pair a device\u{201D} again and scan the new code."
    private static func who(_ w: Whose) -> String {
        switch w {
        case .thisMac: return " You don't know it? Ask Claude Code on this Mac: \u{201C}What is the password of Roundhouse?\u{201D}"
        case .otherMac: return " You don't know it? Ask Claude Code on that Mac: \u{201C}What is the password of Roundhouse?\u{201D}"
        case .computer: return " You don't know it? Whoever set up that computer does."
        case .server: return " You don't know it? The program on your computer shows it, where you switched its server on."
        }
    }

    var words: String {
        switch self {
        case .thisMacSilent: return "Roundhouse on this Mac stopped answering just now. This page keeps looking: as soon as it is back, \u{201C}Use this Mac\u{201D} works again. Not back after a minute? Press \u{201C}Look for Roundhouse again\u{201D}."
        case .thisMacStopped(let w), .thisMacUnknown(let w), .thisMacClaudeOff(let w): return w
        case .thisMacStillAbsent: return "Roundhouse is still not running on this Mac. If you installed it before: it starts by itself when you log in, so restarting the Mac starts it too."

        case .noAddress(true): return "Type the address of your Mac first. Roundhouse shows it when it is set up, like http://192.168.1.20:8788."
        case .noAddress(false): return "Type the address your computer shows, like http://192.168.1.20:1234."
        case .notAnAddress(let at): return "Nothing answers at \u{201C}\(at)\u{201D}. An address looks like http://192.168.1.20:8788. Roundhouse shows it when it is set up: type that one."
        case .ownDevice(let host, true): return "\(host) is this device itself, not your Mac. Ask Claude Code on your Mac: \u{201C}Which address of Roundhouse do I type on my iPad or iPhone?\u{201D} Type that one."
        case .ownDevice(let host, false): return "\(host) is this device itself. In LM Studio, turn on \u{201C}Serve on Local Network\u{201D}: it then shows an address that starts with 192.168 or 10. Type that one."
        case .needsHTTPS: return "An address outside your own network has to start with https://. Type it that way, then try again."
        case .silentHere(let at): return "No Roundhouse answers at \(at) on this Mac. Ask Claude Code on this Mac for the address of Roundhouse, then type it here."
        case .silentMac(let at, let onMac):
            return onMac ? "No Roundhouse answers at \(at). Is that Mac on, with Roundhouse running, and on the same Wi-Fi as this one? If this Mac just asked about your local network, choose Allow and try again."
                : "Nothing answers at \(at). Is Roundhouse running on that Mac, and is this device on the same Wi-Fi? If you were asked about your local network and said no, switch it on in Settings. Then try again."
        case .silentServerHere(let at): return "Nothing answers at \(at) on this Mac. Is that program open here, with its server switched on? Then try again."
        case .silentServer(let at, let onMac):
            return "Nothing answers at \(at). Is the server switched on there, and is this device on the same Wi-Fi? " + (onMac ? "If you were just asked about your local network, choose Allow and try again."
                : "If you were asked about your local network and said no, switch it on in Settings. Then try again.")
        case .noRoundhouseThere(let at): return "There is a program at \(at), but it is not Roundhouse. Check the address: Roundhouse shows it when it is set up."
        case .noServerThere: return "There is a program at that address, but it is no AI server. Check the address: the program shows it."

        case .wantsPassword(let w): return (w == .thisMac || w == .otherMac ? "Type the password of Roundhouse to connect. It is not the one you log in to the Mac with." : "Type its password to connect.") + (w == .server ? "" : Self.who(w))
        case .wrongPassword(let w): return "That password was not right. Type it again." + (w == .thisMac || w == .otherMac ? " It is not the one you log in to the Mac with." : "") + Self.who(w)

        case .noTalkingModel(let n): return "\(n) is there, but it has no model that can talk yet. Load one there, then try again."
        case .noModelAnswered(let n): return "\(n) is there, but none of its models answered a test question. Load another one there, then try again."

        case .macAway(let simple): return "Nothing is lost: \(simple ? "your computer" : "your Mac") is still set up here. Check that it is on, awake and online."
        case .macBroken(let simple, let thisMac): return "\(simple ? "Your computer" : thisMac ? "Roundhouse" : "Your Mac") is there, but something went wrong on it. Try again. If this stays, restart \(thisMac ? "this Mac" : simple ? "that computer" : "that Mac")."
        case .macUnknown(true): return "Your computer is there, but this app does not understand its answer. Update this app and the program on that computer, then try again."
        case .macUnknown(false): return "Your Mac is there, but this app does not understand its answer: one of the two is too old. Update this app, and ask Claude Code on that Mac: \u{201C}Please update Roundhouse.\u{201D} Then try again."
        case .serverAway: return "Nothing is lost: it is still set up. Is it open on your computer, with its server switched on? Then try again."
        case .serverLocked(let n): return "\(n) wants a password now. Type it, then connect again."
        case .companySays(let p, .interrupted): return "The connection to \(p.name) broke before the reply was complete. Press \u{201C}Test and save\u{201D} again."
        case .serverSays(let p, let e), .companySays(let p, let e): return e.words(for: p)

        case .codeUnread(let d): return "This \(d) could not open its saved connection to your Mac, which it needs away from home. That can happen when the app starts while the \(d) is locked. Try again. If this stays, restart this \(d). Your settings are not changed."
        case .codeGone(let d): return "Away from home the app can't reach your Mac until you pair this \(d) with it again. When you are at your Mac: open the page of Roundhouse there (Claude Code can open it for you) and press \u{201C}Pair a device\u{201D} in its Settings, under Connection. Then scan the code it shows."
        case .addressOnly: return "\u{201C}Address only\u{201D} is chosen here, so away from home the app can't reach your Mac. Press \u{201C}Use Automatic\u{201D}: it then works at home and away."

        case .noCompany: return "Pick the company first."
        case .noKey: return "Paste the key first."
        case .noModels(let p): return "\(p.name) took the key, but offers no AI for it. Make a new key on their site, or pick another company."

        case .notSaved(.unreadable), .notRemoved(.unreadable): return "Another of your apps is newer, and it already chose who answers on this device. Update this app in the App Store, then open this page again."
        case .notSaved(.locked), .notRemoved(.locked): return "This device was locked just now. Try again."
        case .notSaved(let e): return e?.errorDescription ?? "It could not be saved. Try again. If this stays, restart this device."
        case .notRemoved(.keychain): return "This device did not let the app remove it. Close the app, open it again and remove it once more."
        case .notRemoved(let e): return e?.errorDescription ?? "It could not be removed. Try again. If this stays, restart this device."

        case .codeOffline(let d): return "This \(d) is not online. Connect it to the internet, then scan the code again."
        case .codeNotSent(let d): return "The code could not be sent to your Mac. Check that this \(d) is online. \(Self.newCode)"
        case .notACode: return "That is not a code from Roundhouse, or it was not read well. \(Self.newCode)"
        case .codeTooOld: return "That code did not work. It may be too old. \(Self.newCode)"
        case .codeRanOut: return "Your Mac did not say yes in time. A code works for 5 minutes. \(Self.newCode)"
        case .noCodes(let d): return "This \(d) can't be connected with a code. Go back and type your Mac's address instead: Roundhouse shows it when it is set up."
        case .noCamera(let d): return "This app may not use the camera. Allow it in the \(d)\u{2019}s Settings, or go back and type the Mac\u{2019}s address instead."
        case .macAwayWhilePairing(let d): return "No connection to your Mac right now. Is this \(d) online? This page tries again by itself."
        }
    }

    /// nil: it goes on by itself, or the words say all of it.
    var step: Step? {
        switch self {
        case .thisMacSilent: return .lookAgain
        case .thisMacStopped, .thisMacUnknown, .thisMacClaudeOff: return .copyWords
        case .thisMacStillAbsent: return .lookAgain
        case .silentMac(_, let onMac), .silentServer(_, let onMac): return onMac ? .connect : .openSettings
        case .noAddress, .notAnAddress, .ownDevice, .needsHTTPS, .silentHere, .silentServerHere, .noRoundhouseThere, .noServerThere, .noTalkingModel, .noModelAnswered: return .connect
        case .wantsPassword(let w), .wrongPassword(let w): return w == .thisMac ? .useThisMac : w == .server ? .connect : .usePassword
        case .serverLocked: return .typePassword
        case .macAway, .macBroken, .macUnknown, .serverAway, .serverSays, .codeUnread: return .tryAgain
        case .addressOnly: return .useAutomatic
        case .noCompany, .noKey, .noModels, .companySays: return .testAndSave
        case .notSaved(let e), .notRemoved(let e):
            switch e {
            case .locked, .busy, nil: return .tryAgain
            default: return nil   // the app has to be updated or opened again first
            }
        case .codeOffline, .codeNotSent, .notACode, .codeTooOld, .codeRanOut, .codeGone: return .scanAgain
        case .noCamera: return .openSettings
        case .noCodes, .macAwayWhilePairing: return nil
        }
    }

    /// A failure to keep or remove something on this device.
    static func notSaved(_ e: Error) -> SetUpError { .notSaved(Self.accounts(e)) }
    static func notRemoved(_ e: Error) -> SetUpError { .notRemoved(Self.accounts(e)) }
    private static func accounts(_ e: Error) -> AccountsError? {
        let a = e as? AccountsError ?? (e as? AIKeyError).map { $0.status == errSecInteractionNotAllowed ? AccountsError.locked : .keychain($0.status) }
        if let c = a?.code { log.error("the device refused to keep or remove something: \(c, privacy: .public)") }   // the number is for us, not for the page
        return a
    }
    private static let log = Logger(subsystem: "BridgeChat", category: "set-up")

    /// A scanned code that did not work.
    static func scan(_ error: Error, device: String) -> SetUpError {
        if let u = error as? URLError { return u.code == .notConnectedToInternet || u.code == .dataNotAllowed ? .codeOffline(device) : .codeNotSent(device) }
        switch error as? PhoneRelay.Failure {
        case .badCode, .badURL: return .notACode
        case .noSecureEnclave, .signing: return .noCodes(device)
        default: return .codeTooOld
        }
    }
}

// MARK: the list

extension SetUpError {
    /// The cases without what they carry: a new case does not compile until it is here, and the test asks for its example.
    enum Kind: String, CaseIterable {
        case thisMacSilent, thisMacStopped, thisMacUnknown, thisMacClaudeOff, thisMacStillAbsent
        case noAddress, notAnAddress, ownDevice, needsHTTPS, silentHere, silentMac, silentServerHere, silentServer, noRoundhouseThere, noServerThere
        case wantsPassword, wrongPassword, noTalkingModel, noModelAnswered
        case macAway, macBroken, macUnknown, serverAway, serverLocked, serverSays
        case codeUnread, codeGone, addressOnly
        case noCompany, noKey, noModels, companySays, notSaved, notRemoved
        case codeOffline, codeNotSent, notACode, codeTooOld, codeRanOut, noCodes, noCamera, macAwayWhilePairing
    }
    var kind: Kind {
        switch self {
        case .thisMacSilent: return .thisMacSilent
        case .thisMacStopped: return .thisMacStopped
        case .thisMacUnknown: return .thisMacUnknown
        case .thisMacClaudeOff: return .thisMacClaudeOff
        case .thisMacStillAbsent: return .thisMacStillAbsent
        case .noAddress: return .noAddress
        case .notAnAddress: return .notAnAddress
        case .ownDevice: return .ownDevice
        case .needsHTTPS: return .needsHTTPS
        case .silentHere: return .silentHere
        case .silentMac: return .silentMac
        case .silentServerHere: return .silentServerHere
        case .silentServer: return .silentServer
        case .noRoundhouseThere: return .noRoundhouseThere
        case .noServerThere: return .noServerThere
        case .wantsPassword: return .wantsPassword
        case .wrongPassword: return .wrongPassword
        case .noTalkingModel: return .noTalkingModel
        case .noModelAnswered: return .noModelAnswered
        case .macAway: return .macAway
        case .macBroken: return .macBroken
        case .macUnknown: return .macUnknown
        case .serverAway: return .serverAway
        case .serverLocked: return .serverLocked
        case .serverSays: return .serverSays
        case .codeUnread: return .codeUnread
        case .codeGone: return .codeGone
        case .addressOnly: return .addressOnly
        case .noCompany: return .noCompany
        case .noKey: return .noKey
        case .noModels: return .noModels
        case .companySays: return .companySays
        case .notSaved: return .notSaved
        case .notRemoved: return .notRemoved
        case .codeOffline: return .codeOffline
        case .codeNotSent: return .codeNotSent
        case .notACode: return .notACode
        case .codeTooOld: return .codeTooOld
        case .codeRanOut: return .codeRanOut
        case .noCodes: return .noCodes
        case .noCamera: return .noCamera
        case .macAwayWhilePairing: return .macAwayWhilePairing
        }
    }
}

extension RoadTrouble {
    var error: SetUpError {
        switch self {
        case .locked: return .codeUnread(BridgeDevice.kind ?? "device")
        case .unpaired: return .codeGone(BridgeDevice.kind ?? "device")
        case .addressOnly: return .addressOnly
        }
    }
    public var words: String { error.words }
    /// What the one button says.
    public var button: String { error.step?.rawValue ?? "" }
}
