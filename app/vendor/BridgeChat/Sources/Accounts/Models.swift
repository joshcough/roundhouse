import Foundation

/// The person's own key for an AI company.
public struct AIAccount: Codable, Equatable, Sendable {
    /// The company's id, as the app's own list of companies has it ("anthropic").
    public var company: String
    public var key: Secret
    /// The name of the app it was added in, and when.
    public var addedIn: String
    public var added: Date
    public init(company: String, key: Secret, addedIn: String, added: Date = Date()) {
        self.company = company; self.key = key; self.addedIn = addedIn; self.added = added
    }
}

public struct GitHubAccount: Codable, Equatable, Sendable {
    /// `.app`: signed in at GitHub with a code. `.pasted`: a token the person made and pasted.
    public enum Kind: String, Codable, Sendable { case app, pasted }
    /// The account's name; empty while nobody has asked GitHub (a pasted token that was moved in).
    public var login: String
    public var kind: Kind
    public var token: Secret
    public var tokenEnds: Date?
    public var refresh: Secret?
    public var refreshEnds: Date?
    public init(login: String, kind: Kind, token: Secret, tokenEnds: Date? = nil, refresh: Secret? = nil, refreshEnds: Date? = nil) {
        self.login = login; self.kind = kind; self.token = token; self.tokenEnds = tokenEnds; self.refresh = refresh; self.refreshEnds = refreshEnds
    }
}

/// One Mac the apps can talk to.
public struct MacRecord: Codable, Equatable, Identifiable, Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    public var id: UUID
    public var name: String
    public var address: String
    public var token: Secret
    /// The relay pairing as the chat library writes it. It holds keys, so it never prints either.
    public var pairing: Data?
    public var changed: Date
    /// Which Mac the pairing reaches, by the id its bridge gives. Not a secret. nil: nobody has asked it yet.
    public var mac: String?
    /// The name of the app it was added in. nil: an older version put it there.
    public var addedIn: String?
    public init(id: UUID = UUID(), name: String, address: String, token: Secret, pairing: Data? = nil, changed: Date = Date(), mac: String? = nil, addedIn: String? = nil) {
        self.id = id; self.name = name; self.address = address; self.token = token; self.pairing = pairing; self.changed = changed; self.mac = mac; self.addedIn = addedIn
    }

    public var description: String { "MacRecord(\(name), \(address), token \(token), pairing \(pairing == nil ? "none" : Secret.dots), changed \(changed))" }
    public var debugDescription: String { description }
    public var customMirror: Mirror {
        Mirror(self, children: ["id": id, "name": name, "address": address, "token": token, "pairing": pairing == nil ? "none" : Secret.dots, "changed": changed])
    }
}

/// Every Mac the apps share.
public struct MacSet: Codable, Equatable, Sendable {
    public var macs: [MacRecord]
    /// Macs taken out, and when: a marker, so another app that still has one does not bring it back.
    public var forgotten: [UUID: Date]
    /// Goes up at every write, so a writer sees that another app was there in between.
    public var count: Int
    public init(macs: [MacRecord] = [], forgotten: [UUID: Date] = [:], count: Int = 0) { self.macs = macs; self.forgotten = forgotten; self.count = count }

    static let markerLife: TimeInterval = 90 * 24 * 3600

    public mutating func forget(_ id: UUID, now: Date = Date()) {
        macs.removeAll { $0.id == id }
        forgotten[id] = now
    }

    /// Takes in one app's records. The same Mac (its id, or its address) stays one record, with the id it has here and the
    /// values that changed last. One with no address is an app's built-in entry: never shared. One forgotten since it last
    /// changed stays out.
    mutating func join(_ records: [MacRecord]) {
        for r in records where !r.address.isEmpty {
            if let i = macs.firstIndex(where: { $0.id == r.id }) ?? macs.firstIndex(where: { Self.sameAddress($0.address, r.address) }) {
                if r.changed > macs[i].changed { let was = macs[i]; macs[i] = r; macs[i].id = was.id; macs[i].addedIn = was.addedIn ?? r.addedIn }
            } else if let gone = forgotten[r.id], gone >= r.changed {
                continue
            } else {
                forgotten[r.id] = nil
                macs.append(r)
            }
        }
    }

    /// "HTTP://Desk:8787/" and "http://desk:8787" are one Mac. No address is never the same as another.
    public static func sameAddress(_ a: String, _ b: String) -> Bool {
        func plain(_ s: String) -> String {
            var t = s.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
            while t.hasSuffix("/") { t.removeLast() }
            return t
        }
        let p = plain(a)
        return !p.isEmpty && p == plain(b)
    }

    mutating func dropOldMarkers(now: Date) { forgotten = forgotten.filter { now.timeIntervalSince($0.value) < Self.markerLife } }
}

/// An AI server of the person's own that is not a Mac of theirs (LM Studio, Ollama): its address and the model it runs.
public struct ServerAccount: Codable, Equatable, Sendable {
    public var name: String
    public var address: String
    /// Empty: it asks for none.
    public var password: Secret
    public var model: String
    public var addedIn: String
    public var added: Date
    public init(name: String, address: String, password: Secret = Secret(""), model: String, addedIn: String, added: Date = Date()) {
        self.name = name; self.address = address; self.password = password; self.model = model; self.addedIn = addedIn; self.added = added
    }
}

/// Who answers in the apps.
public enum Answerer: String, Codable, CaseIterable, Sendable {
    /// The Claude on the person's Mac.
    case mac
    /// The AI server of their own (`ServerAccount`).
    case server
    /// The model built into the device.
    case device
    /// An AI company, with their own key (`AIAccount`).
    case key
}

/// The shared choice. `who` is text, so a choice a newer app made does not make the item unreadable here.
struct AnswerChoice: Codable, Equatable {
    var who: String
    var chosenIn: String
    var chosen: Date
}

/// What the app calls itself: this library names no app and no company.
public struct AppWords: Equatable, Sendable {
    /// This app's name ("Added in …", "Used by …").
    public var app: String
    /// What all the apps together are called ("Every … app on this iPad uses it").
    public var suite: String
    public init(app: String, suite: String) { self.app = app; self.suite = suite }
}
