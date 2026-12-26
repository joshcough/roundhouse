import Foundation

/// A key or a token. It prints as "•••" in any text, log, dump or debugger; `reveal()` is the only way to its value.
/// Encoding it gives the real value (that is how an item is stored), so encode an account for an `AccountsStore` only.
public struct Secret: Sendable, Equatable, Codable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    static let dots = "•••"
    private let value: String
    public init(_ value: String) { self.value = value }
    public func reveal() -> String { value }

    public init(from d: Decoder) throws { value = try d.singleValueContainer().decode(String.self) }
    public func encode(to e: Encoder) throws { var c = e.singleValueContainer(); try c.encode(value) }

    public var description: String { Self.dots }
    public var debugDescription: String { Self.dots }
    public var customMirror: Mirror { Mirror(self, children: EmptyCollection<Mirror.Child>()) }
}
