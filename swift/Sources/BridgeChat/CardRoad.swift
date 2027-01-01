import Foundation

/// To-do #3071: where a card is answered on this device, so every Allow, Deny and Retry (the bar's button, the card in
/// Chat, the cards sheet) leads to the one place that takes it. It only picks the place: who may approve and how an
/// answer is signed are the bridge's and PhoneLink's, as before.
public enum CardRoad: String, Sendable {
    /// The bridge names a decision listener (`decideUrl`): the card's own Allow.
    case direct
    /// The paired approvals (PhoneApprovalsView): signed behind Face ID, through the relay.
    case paired
    /// Neither: the card says where it can be answered.
    case none

    /// `relay`: the app is on the relay now, which never reaches the decision listener.
    public static func of(relay: Bool, decides: Bool, paired: Bool) -> CardRoad {
        if relay { return .paired }
        if decides { return .direct }
        return paired ? .paired : .none
    }

    /// The one count: each card once, whether the status, the relay or both brought it. On the relay the status is read
    /// every 2 minutes, so there the prompts alone count; on the direct listener the status alone does.
    /// `here`: those this device can answer as its button says; `mac`: those it cannot allow (to-do #4150), from either source.
    public func waiting(relay: Bool, asks: [AskCard], prompts: [PhoneRelay.Prompt], now: Date = Date()) -> Waiting {
        guard self == .paired else { return Waiting(here: asks.count, mac: 0) }
        let sent = Set(prompts.map(\.ask)), rest = asks.filter { !sent.contains($0.id) }
        let whole = prompts.filter(\.allowable).count, over = rest.filter { $0.limit(now: now) != nil }.count
        return Waiting(here: whole + (relay ? 0 : rest.count - over), mac: prompts.count - whole + over)
    }
    public struct Waiting: Equatable, Sendable {
        public var here: Int
        public var mac: Int
        public init(here: Int, mac: Int = 0) { self.here = here; self.mac = mac }
    }
}

extension AskCard {
    /// The line on a card this app cannot allow (the board's card in Chat says the same: ChatPanel cannotAnswer).
    public static func cannot(paired: Bool = false, device: String? = BridgeDevice.kind) -> String {
        if paired { return "Answer it in Device approvals, in the connection settings, or on the Mac." }
        let d = device ?? "device"
        if d == "Mac" { return "This app can't allow it. Answer it on the board of the Mac that runs the bridge." }
        return "This \(d) isn't paired, so it can't allow this. Answer it on the Mac, or pair this \(d): on the Mac's board open Settings, Connection, Pair a device. \"Leave it\" only hides this card here."
    }
    /// Why a paired device cannot allow this card (to-do #4150; the board's card in Chat says the same: HoldHelpers whyNot).
    public enum Limit: Equatable, Sendable {
        /// Its text was cut for this device, which may deny it, never allow it.
        case tooLong
        /// This device's time to answer is over; the Mac still can.
        case timeOver

        public func words(device: String? = BridgeDevice.kind) -> String {
            let d = device ?? "device"
            switch self {
            case .tooLong: return "This is too long to read in full on this \(d), so it can be allowed on the Mac only."
            case .timeOver: return "Your time to answer on this \(d) is over. Answer it on the Mac."
            }
        }
    }
    public static let leaveWords = "\"Leave it\" only hides this card here."
    public func limit(now: Date = Date()) -> Limit? {
        guard let p = phone else { return nil }
        if let u = p.until, now.timeIntervalSince1970 * 1000 > u { return .timeOver }
        return p.cut == true ? .tooLong : nil
    }
    /// The line on a card that is not among this device's prompts: too late or too long for it, else still on its way.
    public func notHereWords(now: Date = Date()) -> String { limit(now: now).map { $0.words() + " " + Self.leaveWords } ?? Self.notHereYet }
    /// The same on a paired device, for a card whose prompt has not come through the relay.
    public static let notHereYet = "It is still on its way to this device. If it does not come, answer it on the Mac. \"Leave it\" only hides this card here."
}
