import Foundation
@testable import NeoHome

/// Sert à retrouver le paquet des tests (et ses fichiers Fixtures/*.json).
final class FixtureBundleToken {}

enum FixtureError: Error {
    case missing(String)
}

/// Réponses JSON réelles du serveur NeoHome, capturées en mode simulateur
/// (voir ios/README.md) et copiées dans NeoHomeTests/Fixtures.
enum Fixture {
    static func data(_ name: String) throws -> Data {
        let bundle = Bundle(for: FixtureBundleToken.self)
        let url = bundle.url(forResource: name, withExtension: "json", subdirectory: "Fixtures")
            ?? bundle.url(forResource: name, withExtension: "json")
        guard let url else { throw FixtureError.missing(name) }
        return try Data(contentsOf: url)
    }

    static func decode<T: Decodable>(_ type: T.Type, _ name: String) throws -> T {
        try JSONDecoder().decode(type, from: try data(name))
    }
}

/// `#expect(x == nil)` sur un type non Equatable passe mal par la macro : on teste un Bool.
func isNil<T>(_ value: T?) -> Bool {
    value == nil
}

enum TestClock {
    static let paris = TimeZone(identifier: "Europe/Paris")!

    static func date(ms: Double) -> Date {
        Date(timeIntervalSince1970: ms / 1000)
    }
}
