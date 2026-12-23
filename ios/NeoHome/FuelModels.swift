import Foundation

// Réserve de fioul (GET /api/fuel, depuis la 1.2) : la cuve suivie à partir du temps de marche
// du brûleur. Le serveur fait tous les calculs ; l'app affiche et envoie les relevés.

/// Un relevé de jauge (« reading ») ou une livraison (« refill » : niveau après le plein).
struct FuelReading: Codable, Hashable, Identifiable {
    var id: String
    var at: Double
    var liters: Double
    var kind: String
    var note: String?

    var isRefill: Bool { kind == "refill" }
    var date: Date { Fmt.date(ms: at) }
}

struct FuelLevel: Decodable, Hashable {
    var liters: Double
    /// Pourcentage de la cuve (si sa contenance est connue).
    var pct: Double?
    /// Dernier relevé ou dernière livraison, point de départ de l'estimation.
    var anchor: FuelReading
    var burnHoursSince: Double?
}

struct FuelLearnedRate: Decodable, Hashable {
    var value: Double
    var from: Double
    var to: Double
    var liters: Double
    var hours: Double
}

struct FuelRate: Decodable, Hashable {
    /// L/h, nil tant que le débit n'est ni appris ni réglé.
    var value: Double?
    /// learned, override ou none
    var source: String
    var learned: FuelLearnedRate?
}

struct FuelPerDay: Decodable, Hashable {
    var d3: Double?
    var d7: Double?
}

struct FuelDays: Decodable, Hashable {
    var reserve: Double?
    var empty: Double?
}

struct FuelWeather: Decodable, Hashable {
    var used: Bool
    var k: Double?
    var indoorC: Double?
    var days: Double?
    var forecastDays: Double?
    var note: String?
}

struct FuelSeries: Decodable {
    /// Niveau estimé (90 derniers jours), [t, litres].
    var estimate: [ChartPoint]
    /// Prévision jour par jour, en pointillés.
    var projection: [ChartPoint]
}

struct FuelDay: Decodable, Hashable {
    var day: String
    var burnHours: Double
    var liters: Double?
}

/// Réglages de la cuve. Les valeurs vides partent en `null` (pour effacer un débit manuel).
struct FuelSettings: Codable, Equatable {
    var capacity: Double?
    var reserve: Double
    var alertDays: Int
    var rateOverride: Double?

    enum CodingKeys: String, CodingKey {
        case capacity, reserve, alertDays, rateOverride
    }

    init(capacity: Double?, reserve: Double, alertDays: Int, rateOverride: Double?) {
        self.capacity = capacity
        self.reserve = reserve
        self.alertDays = alertDays
        self.rateOverride = rateOverride
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        capacity = try c.decodeIfPresent(Double.self, forKey: .capacity)
        reserve = try c.decodeIfPresent(Double.self, forKey: .reserve) ?? 100
        alertDays = Int((try c.decodeIfPresent(Double.self, forKey: .alertDays) ?? 15).rounded())
        rateOverride = try c.decodeIfPresent(Double.self, forKey: .rateOverride)
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let capacity { try c.encode(capacity, forKey: .capacity) } else { try c.encodeNil(forKey: .capacity) }
        try c.encode(reserve, forKey: .reserve)
        try c.encode(alertDays, forKey: .alertDays)
        if let rateOverride { try c.encode(rateOverride, forKey: .rateOverride) } else { try c.encodeNil(forKey: .rateOverride) }
    }
}

struct FuelReport: Decodable {
    var now: Double?
    /// empty, no-rate, ok, soon (réserve dans moins de N jours) ou reserve (atteinte)
    var status: String
    /// « Réserve atteinte vers le 2 décembre (32 jours). »
    var summary: String
    var level: FuelLevel?
    var rate: FuelRate?
    var perDay: FuelPerDay?
    var daysLeft: FuelDays?
    var dates: FuelDays?
    var weather: FuelWeather?
    var series: FuelSeries?
    var daily: [FuelDay]?
    /// Du plus récent au plus ancien.
    var readings: [FuelReading]
    var settings: FuelSettings
    var lastEntryAt: Double?
    var stale: Bool?
    var burnerSince: Double?

    var isEmpty: Bool { level == nil }
    var needsAttention: Bool { status == "soon" || status == "reserve" }
}

/// POST /api/fuel/readings
struct FuelReadingRequest: Encodable {
    var liters: Double
    var at: Int64
    /// reading ou refill
    var kind: String
    var note: String?
}

enum FuelText {
    /// 1 gallon américain = 3,785 L (le débit gravé sur les gicleurs est en USgal/h).
    static let usGallon = 3.785

    /// Gicleur 0,85 USgal/h → 3,22 L/h.
    static func litersPerHour(nozzleUSGal: Double) -> Double {
        (nozzleUSGal * usGallon * 100).rounded() / 100
    }

    /// « 1 409 L »
    static func liters(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "–" }
        return Fmt.grouped(value) + Fmt.nbsp + "L"
    }

    /// « 3,45 L/h » (deux décimales au plus)
    static func rate(_ value: Double) -> String {
        decimal(value, digits: 2) + Fmt.nbsp + "L/h"
    }

    /// « ≈ 18 L/jour »
    static func perDay(_ value: Double) -> String {
        "≈" + Fmt.nbsp + Fmt.number(value, compact: true) + Fmt.nbsp + tr("L/jour")
    }

    /// 3.4 → « 3,4 », 3.456 → « 3,46 », 3 → « 3 »
    static func decimal(_ value: Double, digits: Int) -> String {
        var text = String(format: "%.\(digits)f", value)
        while text.contains(".") && (text.hasSuffix("0") || text.hasSuffix(".")) {
            text.removeLast()
        }
        return text.replacingOccurrences(of: ".", with: Fmt.decimalSeparator)
    }

    /// Saisie au clavier français : « 0,85 », « 1 500 » → nombre.
    static func parse(_ text: String) -> Double? {
        let clean = text
            .replacingOccurrences(of: ",", with: ".")
            .replacingOccurrences(of: " ", with: "")
            .replacingOccurrences(of: "\u{00A0}", with: "")
            .replacingOccurrences(of: "\u{202F}", with: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !clean.isEmpty, let value = Double(clean), value.isFinite else { return nil }
        return value
    }

    static func status(_ status: String) -> String? {
        switch status {
        case "soon": return tr("Pense à commander")
        case "reserve": return tr("Réserve atteinte")
        case "no-rate": return tr("Débit à apprendre")
        default: return nil
        }
    }
}
