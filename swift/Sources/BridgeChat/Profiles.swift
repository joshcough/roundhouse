import Accounts
import Combine
import Foundation
import Security
import SwiftUI

/// One bridge the app can talk to (to-do #307): one Mac through the relay, another straight over Tailscale.
/// A profile holds everything that says which bridge and how: the address and token (Settings' bridgeURL and
/// bridgeToken), whether the board goes through the relay, and the relay pairing with its own device and approve keys.
public struct BridgeProfile: Codable, Equatable, Identifiable {
    public var id: UUID
    public var name: String
    public var url: String
    public var token: String
    public var viaRelay: Bool
    public var pairing: PhoneLink.Stored? { didSet { if pairing != nil || oldValue != nil { hadPairing = true } } }
    /// It was paired through a relay once: with no pairing now, one was lost or taken out, and the app says so (`RoadTrouble`).
    public fileprivate(set) var hadPairing: Bool?
    /// Notifications from this bridge on this device (to-do #329; Settings › Profiles). On unless he turned it off: every
    /// profile's bridge keeps pushing, each push labelled with the profile's name.
    public var push: Bool
    /// The road he chose (to-do #477); nil: none chosen, which is Automatic.
    public var road: RoadMode?
    /// What this bridge said about the Dictation add-on (story #240, `DictationPrivacy.profileKeys`); nil: never captured
    /// (a new bridge has not been asked yet). Before to-do #1273 it also held the dictation choice, which is now
    /// device-wide (`BridgeProfiles.moveDictationChoiceOut`).
    public var dictation: [String: Bool]?
    /// The address this bridge last said it listens at on its network (to-do #1318, `BridgeProfiles.learnAddress`); nil:
    /// never told. While `url` is empty or this one, the next answer may replace it; an address he typed is never touched.
    public var lan: String?

    public init(id: UUID = UUID(), name: String, url: String = "", token: String = "", viaRelay: Bool = false, pairing: PhoneLink.Stored? = nil, push: Bool = true,
                road: RoadMode? = nil, dictation: [String: Bool]? = nil, lan: String? = nil) {
        hadPairing = pairing == nil ? nil : true
        self.id = id; self.name = name; self.url = url; self.token = token; self.viaRelay = viaRelay; self.pairing = pairing; self.push = push
        self.road = road; self.dictation = dictation; self.lan = lan
    }

    /// This profile's setting, as RoadMode.live reads the live one's: his choice, else Automatic.
    public var mode: RoadMode { road ?? .auto }

    enum CodingKeys: String, CodingKey { case id, name, url, token, viaRelay, pairing, push, road, dictation, lan, hadPairing }
    /// A list saved before to-do #329 has no `push`: on.
    public init(from d: Decoder) throws {
        let c = try d.container(keyedBy: CodingKeys.self)
        id = try c.decode(UUID.self, forKey: .id); name = try c.decode(String.self, forKey: .name)
        url = try c.decode(String.self, forKey: .url); token = try c.decode(String.self, forKey: .token)
        viaRelay = try c.decode(Bool.self, forKey: .viaRelay); pairing = try c.decodeIfPresent(PhoneLink.Stored.self, forKey: .pairing)
        push = try c.decodeIfPresent(Bool.self, forKey: .push) ?? true
        road = try c.decodeIfPresent(RoadMode.self, forKey: .road)   // a list saved before to-do #477: implied
        dictation = try c.decodeIfPresent([String: Bool].self, forKey: .dictation)   // before story #240: the next capture fills it
        lan = try c.decodeIfPresent(String.self, forKey: .lan)   // before to-do #1318: never told
        hadPairing = pairing != nil ? true : try c.decodeIfPresent(Bool.self, forKey: .hadPairing)   // before to-do #4034: not known
    }

    /// What push registration says about this profile (BridgePush.profile): its id, name, switch and road.
    public var pushProfile: PushProfile { PushProfile(id: id.uuidString, label: name, on: push, relay: viaRelay) }

    /// How the board reaches this bridge, in his words: "Relay · ntfy.sh", "Direct · mac.tail1234.ts.net", "Relay · not paired yet".
    public var summary: String {
        if mode == .auto, !(viaRelay && url.isEmpty), let p = pairing {   // to-do #477: "Auto · mac.tail1234.ts.net, else relay ntfy.sh"
            let host = URL(string: url)?.host ?? (url.isEmpty ? "built-in address" : url)
            return "Auto · " + host + ", else relay " + (URL(string: p.relay)?.host ?? p.relay)
        }
        if viaRelay { return "Relay · " + (pairing.flatMap { URL(string: $0.relay)?.host } ?? "not paired yet") }
        let host = URL(string: url)?.host ?? (url.isEmpty ? "built-in address" : url)
        return "Direct · " + host + (pairing != nil ? " · approvals by relay" : "")
    }
}

/// Every profile and which one is live.
public struct BridgeProfileList: Codable, Equatable {
    public var profiles: [BridgeProfile]
    public var active: UUID
    public init(profiles: [BridgeProfile], active: UUID) { self.profiles = profiles; self.active = active }
}

public protocol BridgeProfileStore {
    /// nil: nothing was ever saved. A list that is there and cannot be read now throws: never take that for "no Macs".
    func load() throws -> BridgeProfileList?
    func save(_ l: BridgeProfileList) throws
}

/// The profiles in the Keychain (tokens and pairing keys are secrets): this device only, readable while unlocked, never
/// in a backup. The live profile's pairing also sits where PhoneLink reads it (KeychainPhoneLinkStore).
public struct KeychainBridgeProfileStore: BridgeProfileStore {
    let item: KeychainItem
    public init() { self.init(keychain: SystemKeychain()) }
    init(keychain: Keychain) { item = KeychainItem(service: "roundhouse.profiles", account: "profiles", protection: kSecAttrAccessibleWhenUnlockedThisDeviceOnly, keychain: keychain) }
    public func load() throws -> BridgeProfileList? { try item.read(BridgeProfileList.self) }
    public func save(_ l: BridgeProfileList) throws { try item.write(try JSONEncoder().encode(l)) }
    public func clear() { item.remove() }
}

/// The app's profiles (to-do #307). The live profile's settings are where the rest of the app already reads them
/// (UserDefaults bridgeURL, bridgeToken and the relay switch; the PhoneLink's pairing), so nothing else changes: those are
/// the truth for the live profile, and the list keeps a copy that `capture()` refreshes. A switch keeps the live
/// settings in the profile it leaves, then puts the other profile's in their place; the caller reloads its page.
/// The first run makes one profile from what was there (migration), so nothing he set up is lost. Of dictation, only what
/// the bridge said about the add-on is a profile's (story #240); the choice is the device's (to-do #1273).
///
/// To-do #3588: iOS can start the app while the device is locked, and then the saved list cannot be read. `unread` says so;
/// until it was read (`readAgain`: at the unlock, when the app comes to the front, before every change) a stand-in is
/// shown, no other profile can become live and nothing is saved.
@MainActor
public final class BridgeProfiles: ObservableObject {
    @Published public private(set) var list: BridgeProfileList
    @Published public private(set) var error: String?
    /// The saved list is there, or may be, and could not be read yet: `list` is a stand-in.
    public private(set) var unread = false
    /// The saved list was read after all: every profile may be another now, the live one too.
    public let wasRead = PassthroughSubject<Void, Never>()
    private var standIn: UUID?
    private var watch: UnlockWatch?

    let store: BridgeProfileStore
    let defaults: UserDefaults
    let link: PhoneLink
    let relayKey: String
    public static let urlKey = "bridgeURL", tokenKey = "bridgeToken"

    /// `relayKey`: the app's "Use the relay for the board" switch (UserDefaults bool).
    public init(store: BridgeProfileStore = KeychainBridgeProfileStore(), defaults: UserDefaults = .standard, link: PhoneLink, relayKey: String = "boardViaRelay") {
        self.store = store; self.defaults = defaults; self.link = link; self.relayKey = relayKey
        let first = BridgeProfile(name: Self.firstName(url: defaults.string(forKey: Self.urlKey) ?? "", paired: link.paired != nil), url: "")
        list = BridgeProfileList(profiles: [first], active: first.id)   // migration: the one connection and pairing there was become the first profile
        do { adopt(try store.load()) } catch {
            unread = true; standIn = first.id
            watch = UnlockWatch { [weak self] in self?.readAgain() }
        }
        capture()
    }

    /// What was saved, in the place of the stand-in.
    private func adopt(_ saved: BridgeProfileList?) {
        if let l = saved {
            if l.profiles.contains(where: { $0.id == l.active }) {
                // one added while the list could not be read goes along
                list = BridgeProfileList(profiles: l.profiles + (standIn == nil ? [] : list.profiles.filter { $0.id != standIn }), active: l.active)
                Self.restoreLive(list, defaults, relayKey: relayKey)
            } else { list.profiles = l.profiles + list.profiles }   // it names no live one: its Macs stay all the same
        }
        Self.moveDictationChoiceOut(&list, defaults)
    }

    /// Reads the saved list when it could not be read before. Returns whether it has been read: only then is anything saved.
    @discardableResult
    public func readAgain() -> Bool {
        link.readAgain()
        guard unread else { return true }
        let saved: BridgeProfileList?
        do { saved = try store.load() } catch { return false }
        unread = false; watch = nil; error = nil
        adopt(saved)
        standIn = nil
        capture()
        NativeRelay.shared.road.addressChanged()
        wasRead.send()
        return true
    }
    private static let unreadWords = "Your saved Macs could not be read from the Keychain, so nothing is changed. Unlock this device and try again."

    /// To-do #1318: the app was deleted and installed again. Its settings went with it, but the profiles (Keychain) and
    /// the pairing stayed; `capture()` would copy the empty settings over the live profile, losing its address, token
    /// and road (the relay switch among them). When none of the live settings is there at all, the live profile's own
    /// are put back first, so no install ever changes them.
    static func restoreLive(_ list: BridgeProfileList, _ defaults: UserDefaults, relayKey: String) {
        guard [urlKey, tokenKey, relayKey, RoadMode.key].allSatisfy({ defaults.object(forKey: $0) == nil }),
              let p = list.profiles.first(where: { $0.id == list.active }) else { return }
        if !p.url.isEmpty { defaults.set(p.url, forKey: urlKey) }
        if !p.token.isEmpty { defaults.set(p.token, forKey: tokenKey) }
        defaults.set(p.viaRelay, forKey: relayKey)
        if let r = p.road { defaults.set(r.rawValue, forKey: RoadMode.key) }
    }

    /// To-do #1273, once: before it every profile kept its own dictation choice. The device keeps one now, the live
    /// profile's: the live keys already hold it (a switch put them there), and a key missing there is taken from the live
    /// profile's copy. Every profile's copy then drops the choice, so this finds nothing to do the next time.
    static func moveDictationChoiceOut(_ list: inout BridgeProfileList, _ defaults: UserDefaults) {
        let old = DictationPrivacy.deviceKeys
        guard list.profiles.contains(where: { p in old.contains { p.dictation?[$0] != nil } }) else { return }
        if let live = list.profiles.first(where: { $0.id == list.active })?.dictation {
            for k in old where defaults.object(forKey: k) == nil { if let v = live[k] { defaults.set(v, forKey: k) } }
        }
        for i in list.profiles.indices { for k in old { list.profiles[i].dictation?.removeValue(forKey: k) } }
    }

    /// The migrated profile's name: the Mac's short host name ("mac" of mac.tail1234.ts.net), else Relay or My Mac.
    static func firstName(url: String, paired: Bool) -> String {
        if let h = URL(string: url.trimmingCharacters(in: .whitespaces))?.host, let first = h.split(separator: ".").first, !first.isEmpty,
           Double(String(first)) == nil { return String(first) }
        return paired && url.isEmpty ? "Relay" : "My Mac"
    }

    /// After a switch, with the profile just left (story #325: the app tells that bridge to stop pushing the Live Activity).
    public var onSwitch: ((_ left: BridgeProfile) -> Void)?

    /// The list was changed in this app, and which profile was deleted when one was (SharedMacs). nil: nobody shares it.
    var onEdit: ((_ deleted: UUID?) -> Void)?

    /// What came from the person's other apps (SharedMacs). The live profile stays the live one; its new address, token or
    /// pairing go where the app reads them. Never told to `onEdit`.
    /// False: it could not be kept (the device was locked), and nothing changed.
    @discardableResult
    func take(_ edit: (inout BridgeProfileList) -> Void) -> Bool {
        guard readAgain() else { return false }
        let was = active
        var next = list
        edit(&next)
        next.active = was.id
        guard next != list, let p = next.profiles.first(where: { $0.id == was.id }) else { return true }
        if p.pairing != was.pairing { do { try link.adopt(p.pairing) } catch { self.error = Self.pairingWords(p); return false } }
        list = next
        if p.url != was.url { set(Self.urlKey, p.url) }
        if p.token != was.token { set(Self.tokenKey, p.token) }
        save()
        if (p.url, p.token) != (was.url, was.token) { NativeRelay.shared.road.addressChanged() }
        return true
    }
    private static func pairingWords(_ p: BridgeProfile) -> String { "The pairing for \(p.name) could not be saved to the Keychain. Try again." }

    public var profiles: [BridgeProfile] { list.profiles }
    public var activeID: UUID { list.active }
    public var active: BridgeProfile { list.profiles.first { $0.id == list.active } ?? list.profiles[0] }

    /// The live settings into the live profile's copy (and the Keychain). Call it whenever Settings or the relay sheet may
    /// have changed them; a switch calls it first.
    public func capture() {
        readAgain()
        guard let i = list.profiles.firstIndex(where: { $0.id == list.active }) else { return }
        var p = list.profiles[i]
        p.url = (defaults.string(forKey: Self.urlKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        p.token = (defaults.string(forKey: Self.tokenKey) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        p.viaRelay = defaults.bool(forKey: relayKey)
        if !link.unread {
            p.pairing = link.paired
            if link.forgotten { if link.paired == nil { p.hadPairing = false }; link.forgotten = false }
        }
        // No choice in the settings is none made there: it never erases the one this profile has (to-do #4034).
        if let r = defaults.string(forKey: RoadMode.key).flatMap(RoadMode.init(rawValue:)) { p.road = r }
        else if let r = p.road { defaults.set(r.rawValue, forKey: RoadMode.key) }
        p.dictation = DictationPrivacy.profileValues(defaults)
        // a new address or token (Settings, the board's Edit): the automatic road probes it at the next call instead of
        // keeping a relay it picked before the address existed
        if (p.url, p.token) != (list.profiles[i].url, list.profiles[i].token) { NativeRelay.shared.road.addressChanged() }
        if p != list.profiles[i] { list.profiles[i] = p; if !unread { persist() } }
        else if !unread, isSavedOtherwise { persist() }
    }

    /// The keychain holds another list than this one (or none). One that cannot be read now says nothing.
    private var isSavedOtherwise: Bool { do { return try store.load() != list } catch { return false } }

    /// Makes `id` live: the address, token, relay switch and pairing in place of the old ones. No restart: the caller
    /// reloads its page and decides its window again. Returns whether the live profile changed.
    @discardableResult
    public func switchTo(_ id: UUID) -> Bool {
        guard readAgain() else { error = Self.unreadWords; return false }
        guard id != list.active, let p = list.profiles.first(where: { $0.id == id }) else { return false }
        capture()
        let left = active
        // Locked just now: a switch kept only in part would put this profile's settings on the other one at the next start.
        do { try store.save(BridgeProfileList(profiles: list.profiles, active: id)) }
        catch let e as KeychainFailure where e.isLocked { error = Self.unreadWords; return false }
        catch {}
        do { try link.adopt(p.pairing) } catch { self.error = Self.pairingWords(p); try? store.save(list); return false }
        set(Self.urlKey, p.url); set(Self.tokenKey, p.token)
        defaults.set(p.viaRelay, forKey: relayKey)
        if let r = p.road { defaults.set(r.rawValue, forKey: RoadMode.key) } else { defaults.removeObject(forKey: RoadMode.key) }
        DictationPrivacy.adoptProfileValues(p.dictation, defaults)   // what that bridge said about the add-on (story #240)
        list.active = id
        persist()
        NativeRelay.shared.road.addressChanged()   // another bridge: what the old address did says nothing
        onSwitch?(left)
        return true
    }

    /// A profile that talks to the bridge at this address; it becomes live.
    @discardableResult
    public func addDirect(name: String, url: String, token: String = "") -> BridgeProfile {
        let p = BridgeProfile(name: uniqueName(name, fallback: "Mac"), url: url.trimmingCharacters(in: .whitespacesAndNewlines),
                              token: token.trimmingCharacters(in: .whitespacesAndNewlines))
        capture(); list.profiles.append(p); persist(); switchTo(p.id)
        return p
    }

    /// A profile for a bridge reached through the relay; it becomes live with no pairing yet, so the relay sheet's Scan
    /// pairs it (the other profiles keep their own pairings).
    @discardableResult
    public func addRelay(name: String) -> BridgeProfile {
        let p = BridgeProfile(name: uniqueName(name, fallback: "Relay"), viaRelay: true)
        capture(); list.profiles.append(p); persist(); switchTo(p.id)
        return p
    }

    /// The live profile's road (to-do #477): where the app reads it (UserDefaults), then into its copy. The relay switch
    /// follows ("Relay only" is the old switch on), so code that reads only the switch still agrees.
    public func setRoad(_ m: RoadMode) {
        defaults.set(m.rawValue, forKey: RoadMode.key)
        // Automatic with the relay as its only way stays on it (RoadMode.taken)
        defaults.set(m == .relay || (m == .auto && active.viaRelay && (defaults.string(forKey: Self.urlKey) ?? "").isEmpty), forKey: relayKey)
        capture()
    }
    /// Any profile's road (to-do #544, Settings › Connection): the live one's as `setRoad(_:)`, another's in its copy,
    /// its relay switch following the same way.
    public func setRoad(_ id: UUID, _ m: RoadMode) {
        readAgain()
        if id == list.active { setRoad(m); return }
        guard let i = list.profiles.firstIndex(where: { $0.id == id }) else { return }
        list.profiles[i].road = m
        list.profiles[i].viaRelay = m == .relay || (m == .auto && list.profiles[i].viaRelay && list.profiles[i].url.isEmpty)
        persist()
    }
    /// The relay is the only way a profile has (its address was taken away), or no longer (it got one). The road the person
    /// chose is theirs and stays as it is (to-do #4034).
    public func setRelayOnly(_ id: UUID, _ on: Bool) {
        readAgain()
        guard let i = list.profiles.firstIndex(where: { $0.id == id }), on || list.profiles[i].mode == .auto else { return }
        if id == list.active { defaults.set(on, forKey: relayKey); capture(); return }
        list.profiles[i].viaRelay = on; persist()
    }
    /// The live profile's setting, as shown.
    public var liveMode: RoadMode { RoadMode.live(defaults: defaults) }
    /// What keeps the live profile off its relay, for the connection line; nil: nothing does, or it never had one.
    public var roadTrouble: RoadTrouble? {
        if liveMode == .direct { return link.paired != nil ? .addressOnly : nil }
        if link.unread { return unread || active.hadPairing == true ? .locked : nil }
        return link.paired == nil && active.hadPairing == true && !link.forgotten ? .unpaired : nil
    }

    /// To-do #1318: the live bridge's answer to "where do you listen on your network?" (GET /v1/status?lan=1 through the
    /// relay; `lanAddress(status:)`) becomes the live profile's address and token, so "Automatic" takes it on the same
    /// Wi-Fi and the relay elsewhere. Only for a paired profile whose address is empty or the one learned before (a new
    /// Wi-Fi lease moves it); an address he typed is his. The road he chose is never touched. Returns whether the live address or token changed.
    /// To-do #1954: `verified` (the app reached the bridge at `url` with `token` just now, DirectRediscovery) may also
    /// replace a typed address that is a bare LAN address (DirectRediscovery.lanLiteral: the Mac's next lease moves it);
    /// a typed host name or Tailscale address stays his.
    @discardableResult
    public func learnAddress(_ url: String, token: String, verified: Bool = false) -> Bool {
        capture()
        guard !unread, let i = list.profiles.firstIndex(where: { $0.id == list.active }), list.profiles[i].pairing != nil else { return false }
        let u = url.trimmingCharacters(in: .whitespacesAndNewlines), t = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parsed = URL(string: u), parsed.host != nil, ["http", "https"].contains(parsed.scheme ?? "") else { return false }
        let p = list.profiles[i]
        guard p.url.isEmpty || p.url == p.lan || (verified && DirectRediscovery.lanLiteral(p.url)) else { return false }
        list.profiles[i].lan = u
        set(Self.urlKey, u); set(Self.tokenKey, t)
        capture()   // persists, and a new address makes the road probe it (addressChanged)
        return (p.url, p.token) != (u, t)
    }

    /// The `lan` part of a status answer (bridge/phonerelay.mjs lanUrls): its first http(s) address and the token, nil
    /// when the bridge listens on no address another machine reaches.
    nonisolated public static func lanAddress(status: Data) -> (url: String, token: String)? {
        guard let all = lanAddresses(status: status), let u = all.urls.first else { return nil }
        return (u, all.token)
    }
    /// To-do #1954: every usable address of the `lan` part, in the bridge's order (private IPv4 first), and the token; nil
    /// when there is none.
    nonisolated public static func lanAddresses(status: Data) -> (urls: [String], token: String)? {
        guard let o = try? JSONSerialization.jsonObject(with: status) as? [String: Any], let lan = o["lan"] as? [String: Any],
              let urls = lan["urls"] as? [String] else { return nil }
        let ok = urls.filter { s in URL(string: s).map { $0.host != nil && ["http", "https"].contains($0.scheme ?? "") } ?? false }
        return ok.isEmpty ? nil : (ok, lan["token"] as? String ?? "")
    }

    /// A profile's notifications switch (to-do #329). Returns whether it changed (the caller tells that bridge).
    @discardableResult
    public func setPush(_ id: UUID, on: Bool) -> Bool {
        readAgain()
        guard let i = list.profiles.firstIndex(where: { $0.id == id }), list.profiles[i].push != on else { return false }
        list.profiles[i].push = on; persist()
        return true
    }

    /// A profile's own bridge address and token, for a call to a direct profile that is not the live one (Allow from its
    /// notification, its push registration); nil for a relay profile (only its pairing reaches it) or one with no address.
    public func directConfig(_ id: UUID, appId: String = "chat") -> BridgeConfig? {
        list.profiles.first { $0.id == id }.flatMap { Self.directConfig(of: $0, appId: appId) }
    }
    static func directConfig(of p: BridgeProfile, appId: String) -> BridgeConfig? {
        guard !p.viaRelay, let u = URL(string: p.url), u.host != nil else { return nil }
        var c = BridgeConfig(baseURL: u, token: p.token.isEmpty ? nil : p.token, sessionKey: "push")
        c.appId = appId
        return c
    }

    public func rename(_ id: UUID, to name: String) {
        readAgain()
        guard let i = list.profiles.firstIndex(where: { $0.id == id }) else { return }
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !n.isEmpty, n != list.profiles[i].name else { return }
        list.profiles[i].name = uniqueName(n, fallback: n, except: id); persist()
    }

    /// Deletes a profile that is not live (switch first); its pairing keys go with it.
    public func remove(_ id: UUID) {
        readAgain()
        guard id != list.active else { return }
        list.profiles.removeAll { $0.id == id }; persist(deleted: id)
    }

    /// The board's Edit (to-do #352): a new name, and for a direct profile a new address and token (nil keeps each).
    /// The live profile's address and token go where the app reads them (UserDefaults), then into its copy. Returns
    /// whether the live profile's address or token changed (the caller reloads its page).
    @discardableResult
    public func update(_ id: UUID, name: String?, url: String?, token: String?) -> Bool {
        readAgain()
        guard let i = list.profiles.firstIndex(where: { $0.id == id }) else { return false }
        if let name { rename(id, to: name) }
        let u = url?.trimmingCharacters(in: .whitespacesAndNewlines), t = token?.trimmingCharacters(in: .whitespacesAndNewlines)
        if id == list.active {
            capture()
            let before = (list.profiles[i].url, list.profiles[i].token)
            if let u { set(Self.urlKey, u) }
            if let t { set(Self.tokenKey, t) }
            capture()
            return before != (list.profiles[i].url, list.profiles[i].token)   // capture() told the road
        }
        if let u { list.profiles[i].url = u }
        if let t { list.profiles[i].token = t }
        persist()
        return false
    }

    func uniqueName(_ name: String, fallback: String, except: UUID? = nil, among: [BridgeProfile]? = nil) -> String {
        let base = name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? fallback : name.trimmingCharacters(in: .whitespacesAndNewlines)
        let taken = Set((among ?? list.profiles).filter { $0.id != except }.map { $0.name.lowercased() })
        var n = base, k = 2
        while taken.contains(n.lowercased()) { n = "\(base) \(k)"; k += 1 }
        return n
    }

    private func set(_ key: String, _ v: String) { if v.isEmpty { defaults.removeObject(forKey: key) } else { defaults.set(v, forKey: key) } }
    private func persist(deleted: UUID? = nil) { save(); onEdit?(deleted) }
    private func save() {
        guard !unread else { error = Self.unreadWords; return }   // never over a list nobody has seen
        do { try store.save(list); error = nil } catch {
            self.error = "Profiles not saved to the Keychain (\((error as? KeychainFailure).map { Int($0.status) } ?? (error as NSError).code)): they last until the app quits."
        }
    }
}

/// Settings › Profiles (to-do #307): which bridge is live, a tap to switch, Add (relay pairing or a direct address),
/// rename and delete from a row's menu. `switched` runs after the live profile changed (the app reloads its page);
/// `pairRelay` opens the app's relay sheet for a new relay profile's Scan.
public struct ProfilesView: View {
    @ObservedObject var profiles: BridgeProfiles
    let switched: () -> Void
    let pairRelay: () -> Void
    enum Adding: Equatable { case none, choose, direct, relay }
    @State private var adding = Adding.none
    @State private var name = ""
    @State private var url = ""
    @State private var token = ""
    @State private var renaming: UUID?
    @State private var deleting: UUID?

    public init(profiles: BridgeProfiles, switched: @escaping () -> Void, pairRelay: @escaping () -> Void) {
        self.profiles = profiles; self.switched = switched; self.pairRelay = pairRelay
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Your Macs").font(.headline)
            ForEach(profiles.profiles) { p in row(p) }
            addSection
            if let e = profiles.error { Text(e).font(.footnote).foregroundStyle(.red) }
        }
        .padding(.bottom, 8)
        .onChange(of: profiles.activeID) { _, now in if deleting == now { deleting = nil } }   // the Mac in use cannot be deleted: the question is gone, not waiting
    }

    /// A held Mac's menu.
    @ChatMenuBuilder static func menu(of p: BridgeProfile, in profiles: BridgeProfiles, rename: @escaping () -> Void, ask: @escaping () -> Void) -> [ChatMenuItem] {
        ChatMenuRow("Rename", systemImage: "pencil", action: rename)
        if p.id != profiles.activeID { ChatMenuDivider(); ChatMenuRow("Delete", systemImage: "trash", role: .destructive, action: ask) }
    }

    /// The web board's words (ConnectionSettings.purs).
    static func deleteQuestion(_ p: BridgeProfile) -> String {
        "Delete \(p.name)? This device stops reaching that Mac." + (p.pairing == nil ? "" : " To use it again, pair again.")
    }

    /// What Delete asks, in the row's place: nothing is deleted before the answer.
    private func deleteAsk(_ p: BridgeProfile) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(Self.deleteQuestion(p)).font(.body).fixedSize(horizontal: false, vertical: true)
                .accessibilityIdentifier(BridgeChatID.profileDeleteAsk)
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { deleteAnswers(p) }
                VStack(alignment: .leading, spacing: 10) { deleteAnswers(p) }
            }
        }
        .padding(.vertical, 8)
    }
    @ViewBuilder private func deleteAnswers(_ p: BridgeProfile) -> some View {
        Button("Cancel") { deleting = nil }
            .buttonStyle(NightButton()).accessibilityIdentifier(BridgeChatID.profileDeleteKeep)
        Button("Delete \(p.name)", role: .destructive) { deleting = nil; profiles.remove(p.id) }
            .buttonStyle(NightButton(kind: .destructive)).accessibilityIdentifier(BridgeChatID.profileDeleteConfirm)
    }

    @ViewBuilder private func row(_ p: BridgeProfile) -> some View {
        let live = p.id == profiles.activeID
        if renaming == p.id {
            HStack {
                TextField("Name", text: $name).textFieldStyle(.roundedBorder).autocorrectionDisabled()
                    .accessibilityIdentifier(BridgeChatID.profileRename)
                    .onSubmit { profiles.rename(p.id, to: name); renaming = nil }
                Button("Save") { profiles.rename(p.id, to: name); renaming = nil }.buttonStyle(.bordered)
            }
        } else if deleting == p.id, !live {
            deleteAsk(p)
        } else {
            Button {
                if profiles.switchTo(p.id) { switched() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: live ? "checkmark.circle.fill" : "circle").foregroundStyle(live ? Color.accentColor : .secondary)
                    VStack(alignment: .leading, spacing: 2) {
                        Text(p.name).font(.body.weight(live ? .semibold : .regular))
                        Text(live ? "In use · " + p.summary : p.summary).font(.footnote).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
                .frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier(BridgeChatID.profileRow(p.name))
            .accessibilityValue(live ? "in use" : "")
            .chatContextMenu { Self.menu(of: p, in: profiles, rename: { name = p.name; renaming = p.id; deleting = nil }, ask: { renaming = nil; deleting = p.id }) }
        }
    }

    @ViewBuilder private var addSection: some View {
        switch adding {
        case .none:
            Button("Add a Mac") { name = ""; url = ""; token = ""; adding = .choose }
                .buttonStyle(.bordered).accessibilityIdentifier(BridgeChatID.profileAdd)
        case .choose:
            HStack {
                if !ThisMac.here {   // nobody holds a Mac's camera over a code
                    Button("Scan its code") { adding = .relay }.buttonStyle(.bordered)
                        .accessibilityIdentifier(BridgeChatID.profileAddRelay)
                }
                Button("Type its address") { adding = .direct }.buttonStyle(.bordered)
                    .accessibilityIdentifier(BridgeChatID.profileAddDirect)
                Button("Cancel") { adding = .none }
            }
            Text("Hold a Mac to rename or delete it.").font(.caption).foregroundStyle(.secondary)
        case .direct, .relay:
            TextField(adding == .relay ? "Name (e.g. Work)" : "Name (e.g. Home)", text: $name)
                .textFieldStyle(.roundedBorder).autocorrectionDisabled()
                .accessibilityIdentifier(BridgeChatID.profileName)
            if adding == .direct {
                TextField("http://192.168.1.20:8788", text: $url)
                    .textFieldStyle(.roundedBorder).autocorrectionDisabled()
                    #if os(iOS)
                    .textInputAutocapitalization(.never).keyboardType(.URL)
                    #endif
                    .accessibilityIdentifier(BridgeChatID.profileURL)
                SecureField("Password, if it has one", text: $token).textFieldStyle(.roundedBorder)
                    .accessibilityIdentifier(BridgeChatID.profileToken)
            } else {
                Text("Then press \"Pair a device\" on the page of Roundhouse on that Mac and scan the code. Your other Macs stay connected.")
                    .font(.footnote).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            HStack {
                Button(adding == .relay ? "Add and scan" : "Add and switch") {
                    if adding == .relay { profiles.addRelay(name: name); adding = .none; switched(); pairRelay() }
                    else { profiles.addDirect(name: name, url: url, token: token); adding = .none; switched() }
                }
                .buttonStyle(.borderedProminent)
                .disabled(adding == .direct && URL(string: url.trimmingCharacters(in: .whitespaces))?.host == nil)
                .accessibilityIdentifier(BridgeChatID.profileSave)
                Button("Cancel") { adding = .none }
            }
        }
    }
}

extension BridgeProfiles {
    /// The road to a profile's bridge for its push registration when it is not the live one (to-do #329): through its
    /// own relay pairing (a one-off channel held in memory, closed after the call) or straight to its own address (never
    /// the live profile's relay). nil when it has neither. The live profile registers on its own poll (BridgePush.tick).
    public func pushRoad(_ id: UUID, app: String = "chat",
                         makeLink: @escaping @MainActor (PhoneLink.Stored) -> PhoneLink = { PhoneLink(store: MemoryPhoneLinkStore($0)) },
                         transport: @escaping @Sendable () -> ChatTransport = { URLSessionTransport() }) -> ((Data) async throws -> (ok: Bool, push: Bool?))? {
        list.profiles.first { $0.id == id }.flatMap { Self.pushRoad(of: $0, app: app, makeLink: makeLink, transport: transport) }
    }
    /// The same from the profile itself, so a deleted one's bridge can still be told (to-do #3120: it was looked up in the
    /// list after it had left it, so that bridge never heard and kept pushing its number to the icon). A profile that picks
    /// its road by itself and whose address does not answer here goes through its pairing.
    public static func pushRoad(of p: BridgeProfile, app: String = "chat",
                                makeLink: @escaping @MainActor (PhoneLink.Stored) -> PhoneLink = { PhoneLink(store: MemoryPhoneLinkStore($0)) },
                                transport: @escaping @Sendable () -> ChatTransport = { URLSessionTransport() }) -> ((Data) async throws -> (ok: Bool, push: Bool?))? {
        let relay: ((Data) async throws -> (ok: Bool, push: Bool?))? = p.pairing.map { s in
            { body in
                let l = await makeLink(s)
                defer { Task { @MainActor in l.forget() } }   // its listener closes; the store is memory only
                let a = try await l.rpc(method: "POST", path: "/v1/apns/register", app: app, body: String(decoding: body, as: UTF8.self))
                return (a.status == 200, a.status == 200 ? JSONValue.parse(String(decoding: a.body, as: UTF8.self))?["push"]?.bool : nil)
            }
        }
        if p.viaRelay { return relay }
        guard let c = directConfig(of: p, appId: app) else { return nil }
        return { body in
            do { return try await BridgeClient(config: c, transport: transport(), direct: true).registerPush(body) }
            catch { if p.mode == .auto, let relay { return try await relay(body) }; throw error }
        }
    }
}
