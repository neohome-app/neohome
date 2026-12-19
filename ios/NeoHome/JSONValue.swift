import Foundation

/// Une valeur JSON quelconque : relevés d'appareils, scénarios, propositions de l'assistant…
/// Sert là où la forme varie (déclencheurs, actions) ou quand on renvoie tel quel au serveur.
enum JSONValue: Codable, Equatable, Hashable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() {
            self = .null
        } else if let value = try? container.decode(Bool.self) {
            self = .bool(value)
        } else if let value = try? container.decode(Double.self) {
            self = .number(value)
        } else if let value = try? container.decode(String.self) {
            self = .string(value)
        } else if let value = try? container.decode([JSONValue].self) {
            self = .array(value)
        } else {
            self = .object(try container.decode([String: JSONValue].self))
        }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case .null: try container.encodeNil()
        case .bool(let value): try container.encode(value)
        case .number(let value): try container.encode(value)
        case .string(let value): try container.encode(value)
        case .array(let value): try container.encode(value)
        case .object(let value): try container.encode(value)
        }
    }

    var double: Double? {
        if case .number(let value) = self { return value }
        return nil
    }

    var int: Int? {
        guard let value = double, value.isFinite else { return nil }
        return Int(value)
    }

    var string: String? {
        if case .string(let value) = self { return value }
        return nil
    }

    var bool: Bool? {
        if case .bool(let value) = self { return value }
        return nil
    }

    var array: [JSONValue]? {
        if case .array(let value) = self { return value }
        return nil
    }

    var object: [String: JSONValue]? {
        if case .object(let value) = self { return value }
        return nil
    }

    var isNull: Bool { self == .null }

    subscript(key: String) -> JSONValue? {
        object?[key]
    }

    /// Texte simple d'une valeur (« 19,5 », « oui », « Alive »).
    var display: String {
        switch self {
        case .null: return "–"
        case .bool(let value): return value ? "oui" : "non"
        case .number(let value):
            if value == value.rounded() && abs(value) < 1e9 { return String(format: "%.0f", value) }
            return Fmt.number(value)
        case .string(let value): return value
        case .array(let value): return value.map(\.display).joined(separator: ", ")
        case .object: return "…"
        }
    }
}
