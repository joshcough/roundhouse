import Accounts
import Foundation
import Observation

/// Who answers in this app, joined with the choice all the apps of the team share (`Accounts`): the Claude on the person's
/// Mac, their own AI server, the model on the device, or a company with their key. It brings the shared key and server to
/// `AIConnect` and sets the switches the chats already read, so no chat needs to know about it.
///
/// The app makes one after its Macs were joined and calls `start()`, then `heard()` whenever `Accounts` was read again.
@MainActor @Observable
public final class SharedAnswers {
    public let accounts: Accounts
    /// Who answers here now; nil: nobody was chosen, or nobody chosen can.
    public private(set) var who: Answerer?
    @ObservationIgnored let hasMac: () -> Bool
    @ObservationIgnored let deviceAnswers: () -> Bool
    @ObservationIgnored let deviceFirst: Bool
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var applying = false

    /// False while this app's own old key could not be brought to the shared place (the device was locked): it is still used.
    @ObservationIgnored public var keyMovedIn = true
    static let modelCompanyKey = "accounts.ai.modelCompany"
    static let modelKey = "aiModel", keptModelKey = "accounts.answers.macModel"

    /// `hasMac`: this app can reach a Mac (or an address typed as one). `deviceAnswers`: the device has a model that answers
    /// here. `deviceFirst`: it answers by itself while nobody was chosen. `defaults`: where the app's chat reads its model.
    public init(accounts: Accounts, defaults: UserDefaults = .standard, hasMac: @escaping () -> Bool, deviceAnswers: @escaping () -> Bool, deviceFirst: Bool = false) {
        self.deviceFirst = deviceFirst
        self.accounts = accounts; self.defaults = defaults; self.hasMac = hasMac; self.deviceAnswers = deviceAnswers
    }

    deinit { AIConnect.ownerGone(ObjectIdentifier(self)) }

    public func start() {
        AIConnect.owner = ObjectIdentifier(self)
        AIConnect.picked = { [weak self] in self?.picked($0) }
        heard()
    }
    /// The shared place was read again, or the Macs here changed.
    public func heard() {
        bring()
        // once per app: what it used before the choice was shared (a device that answers only because nobody was chosen is no choice)
        if accounts.state != .lockedForNow, !accounts.unreadable.contains(.answers), !(AIConnect.defaults.bool(forKey: AIConnect.inUseKey) && AIConnect.keyUnreadable) { accounts.meetAnswerer(now(chosen: true)) }
        settle()
    }

    /// The person's choice on the page.
    public func choose(_ w: Answerer) throws { try accounts.choose(w); settle() }
    public func setDifferent(_ on: Bool) { accounts.answerDifferently(on, with: on ? who : nil); settle() }

    /// Can this one answer here?
    public func can(_ w: Answerer) -> Bool {
        switch w {
        case .mac: return hasMac()
        case .server: return AIConnect.server != nil
        case .device: return deviceAnswers()
        case .key: return AIConnect.saved != nil
        }
    }

    // MARK: the app's own switches

    /// Who answers by the app's switches as they are.
    private func now(chosen: Bool = false) -> Answerer? {
        if AIConnect.companyConnected != nil { return .key }
        if AIConnect.serverConnected != nil { return .server }
        if defaults.string(forKey: Self.modelKey) == BridgeConfig.onDeviceModel, deviceAnswers() { return .device }
        if hasMac() { return .mac }
        return deviceFirst && !chosen && deviceAnswers() ? .device : nil
    }

    /// The choice into the switches; one this app cannot follow leaves them as they are.
    private func settle() {
        if let w = accounts.answerer, can(w) { apply(w) }
        let n = now()
        if who != n { who = n }
    }

    private func apply(_ w: Answerer) {
        guard w != now() else { return }
        applying = true
        defer { applying = false }
        let model = defaults.string(forKey: Self.modelKey)
        if w == .device {
            if let model, model != BridgeConfig.onDeviceModel { defaults.set(model, forKey: Self.keptModelKey) }
            defaults.set(BridgeConfig.onDeviceModel, forKey: Self.modelKey)
        } else if model == BridgeConfig.onDeviceModel {   // the Mac's model as it was before the device answered
            if let kept = defaults.string(forKey: Self.keptModelKey) { defaults.set(kept, forKey: Self.modelKey) } else { defaults.removeObject(forKey: Self.modelKey) }
        }
        if w == .server { AIConnect.useServer() } else { AIConnect.setInUse(w == .key) }
    }

    /// Picked in the chat's own menu, or a key that was just tested: the switches say it already.
    private func picked(_ w: Answerer) {
        guard !applying else { return }
        try? accounts.choose(w)
        settle()
        // the menu writes its model right after this
        Task { [weak self] in self?.settle() }
    }

    /// The shared key and server, where the chats read them.
    private func bring() {
        AIConnect.owner = ObjectIdentifier(self)
        let a = accounts
        let ready = keyMovedIn && a.state == .ready || AIConnect.sharedKey != nil && a.state == .lockedForNow
        if ready {
            let ai = a.unreadable.contains(.ai) ? nil : a.ai
            // Another company's key came from another app: this app's model was the old company's.
            let d = AIConnect.defaults
            if let c = ai?.company {
                if let was = d.string(forKey: Self.modelCompanyKey) ?? d.string(forKey: AIConnect.providerKey), was != c { d.removeObject(forKey: AIConnect.modelKey) }
                d.set(c, forKey: Self.modelCompanyKey)
            }
            AIConnect.sharedKey = AIConnect.SharedKey(company: ai?.company, key: ai?.key.reveal(), save: { [weak self] p, k in
                try MainActor.assumeIsolated {
                    try a.saveAI(AIAccount(company: p.id, key: Secret(k), addedIn: a.words.app))
                    self?.bring()
                }
            }, remove: { [weak self] in
                try MainActor.assumeIsolated { try a.removeAI(); self?.bring() }
            })
        } else { AIConnect.sharedKey = nil }   // nothing shared, or not moved in yet: the app's own copy still serves
        AIConnect.server = a.server.flatMap { s in
            URL(string: s.address).map { u in
                let word = s.password.reveal()
                return .init(provider: .ownServer(name: s.name, address: u), password: word.isEmpty ? nil : word, model: s.model)
            }
        }
        AIConnectStamp.shared.bump()
    }
}
