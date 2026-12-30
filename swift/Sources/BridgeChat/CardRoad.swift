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
    public func waiting(relay: Bool, asks: [String], prompts: [String]) -> Int {
        switch self {
        case .direct, .none: return asks.count
        case .paired: return relay ? prompts.count : Set(asks).union(prompts).count
        }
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
    /// The same on a paired device, for a card whose prompt has not come through the relay.
    public static let notHereYet = "It is still on its way to this device. If it does not come, answer it on the Mac. \"Leave it\" only hides this card here."
}
