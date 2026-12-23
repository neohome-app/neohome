import Foundation

// Réponses du serveur pour les écrans ajoutés en 1.1 : planning, sonde de pièce, historique
// d'une pièce, appareils. Même règle que Models.swift : presque tout est optionnel.

// MARK: - Points de courbe

/// Un point [horodatage en ms, valeur] tel que le serveur l'envoie.
struct ChartPoint: Decodable, Hashable {
    var t: Double
    var v: Double

    var date: Date { Fmt.date(ms: t) }

    init(t: Double, v: Double) {
        self.t = t
        self.v = v
    }

    init(from decoder: Decoder) throws {
        var container = try decoder.unkeyedContainer()
        t = try container.decode(Double.self)
        if try container.decodeNil() {
            v = 0
        } else if let number = try? container.decode(Double.self) {
            v = number
        } else {
            // Présence, ouverture… : l'historique donne vrai ou faux.
            v = (try container.decode(Bool.self)) ? 1 : 0
        }
    }
}

// MARK: - Planning (GET /api/heating, programmes)

struct ProgramSlot: Codable, Hashable {
    /// « 06:30 »
    var at: String
    /// comfort, eco, night ou frost
    var preset: String

    var presetValue: Preset { Preset(rawValue: preset) ?? .eco }
}

/// Programme de la semaine : jours « 1 » (lundi) à « 7 » (dimanche).
struct HeatingProgram: Codable, Identifiable, Equatable {
    var id: String
    var name: String
    var days: [String: [ProgramSlot]]

    func slots(_ day: Int) -> [ProgramSlot] {
        days[String(day)] ?? []
    }
}

/// PUT /api/heating/programs/:id et POST /api/heating/programs
struct ProgramBody: Encodable, Equatable {
    var name: String
    var days: [String: [ProgramSlot]]
}

/// PUT /api/heating/rooms/:room — null = réglage manuel.
struct AssignBody: Encodable, Equatable {
    var programId: String?

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(programId, forKey: .programId)
    }

    private enum CodingKeys: String, CodingKey {
        case programId
    }
}

/// Bandes colorées d'une journée et règles d'édition, comme web/src/lib/heating.ts.
enum Planning {
    static let dayNames = [tr("Lundi"), tr("Mardi"), tr("Mercredi"), tr("Jeudi"), tr("Vendredi"), tr("Samedi"), tr("Dimanche")]
    static let dayShort = [tr("Lun"), tr("Mar"), tr("Mer"), tr("Jeu"), tr("Ven"), tr("Sam"), tr("Dim")]

    struct Segment: Hashable {
        var from: Int
        var to: Int
        var preset: Preset
    }

    /// « 06:30 » → 390 (nil si l'heure n'est pas valable).
    static func minutes(_ hhmm: String) -> Int? {
        let parts = hhmm.split(separator: ":")
        guard parts.count == 2, let h = Int(parts[0]), let m = Int(parts[1]), (0...23).contains(h), (0...59).contains(m) else { return nil }
        return h * 60 + m
    }

    /// 390 → « 06:30 »
    static func hhmm(_ minutes: Int) -> String {
        let m = max(0, min(1439, minutes))
        return String(format: "%02d:%02d", m / 60, m % 60)
    }

    static func sorted(_ slots: [ProgramSlot]) -> [ProgramSlot] {
        slots.sorted { (minutes($0.at) ?? 0) < (minutes($1.at) ?? 0) }
    }

    /// Préréglage en vigueur à minuit au début du jour (le dernier de la veille, en remontant la semaine).
    static func startPreset(_ program: HeatingProgram, day: Int) -> Preset {
        for k in 1...7 {
            let d = (((day - 1 - k) % 7) + 7) % 7 + 1
            if let last = sorted(program.slots(d)).last { return last.presetValue }
        }
        return .eco
    }

    static func segments(_ program: HeatingProgram, day: Int) -> [Segment] {
        var out: [Segment] = []
        var current = startPreset(program, day: day)
        var from = 0
        for slot in sorted(program.slots(day)) {
            guard let m = minutes(slot.at) else { continue }
            if m > from { out.append(Segment(from: from, to: m, preset: current)) }
            current = slot.presetValue
            from = m
        }
        out.append(Segment(from: from, to: 1440, preset: current))
        return out.filter { $0.to > $0.from }
    }

    /// Nettoie une journée avant enregistrement : heures valables, triées, sans doublon.
    static func cleaned(_ slots: [ProgramSlot]) -> [ProgramSlot] {
        var seen = Set<String>()
        return sorted(slots.filter { minutes($0.at) != nil }).filter { seen.insert($0.at).inserted }
    }

    /// Copie une journée vers d'autres jours.
    static func applying(_ slots: [ProgramSlot], to days: [Int], in program: HeatingProgram) -> HeatingProgram {
        var copy = program
        let clean = cleaned(slots)
        for d in days { copy.days[String(d)] = clean }
        return copy
    }

    /// Bornes des quatre températures acceptées par le serveur (PresetTemps dans schedule.ts).
    static func range(_ preset: Preset) -> ClosedRange<Double> {
        switch preset {
        case .comfort: return 10...26
        case .eco, .night: return 8...24
        case .frost: return 5...12
        }
    }
}

// MARK: - Sonde de la pièce (GET/PUT /api/heating/rooms/:room/sensor)

struct SensorRef: Codable, Hashable {
    var deviceId: String
    var key: String

    var id: String { "\(deviceId)|\(key)" }
}

struct SensorSettings: Codable, Equatable {
    var referenceSensor: SensorRef?
    var correction: Bool
    var windowDetection: Bool

    /// referenceSensor est envoyé même vide (null = plus de sonde).
    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(referenceSensor, forKey: .referenceSensor)
        try container.encode(correction, forKey: .correction)
        try container.encode(windowDetection, forKey: .windowDetection)
    }

    private enum CodingKeys: String, CodingKey {
        case referenceSensor, correction, windowDetection
    }
}

struct SensorCandidate: Decodable, Identifiable, Hashable {
    var deviceId: String
    var key: String
    var name: String
    var label: String?
    var room: String?
    var roomName: String?
    var value: Double?
    var at: Double?
    var here: Bool?

    var id: String { "\(deviceId)|\(key)" }
    var ref: SensorRef { SensorRef(deviceId: deviceId, key: key) }

    /// « Thermomètre cuisine · 18,6 °C », « Thermomètre salon · 19,4 °C (Salon) »
    var title: String {
        var text = name
        if let label, label != tr("Température") { text += " · \(label)" }
        text += " · \(Fmt.temperature(value))"
        if here != true, let roomName { text += " (\(roomName))" }
        return text
    }
}

struct SensorConfig: Decodable {
    var settings: SensorSettings
    var candidates: [SensorCandidate]
}

// MARK: - Fiche d'une pièce (GET /api/rooms/:id/detail?range=…)

struct RoomHistory: Decodable {
    var range: String?
    var temperature: [ChartPoint]
    var setpoint: [ChartPoint]?
    var valve: [ChartPoint]?
    var outside: [ChartPoint]?
    var burner: [ChartPoint]?
}

struct RoomDetail: Decodable {
    var room: RoomSummary
    var devices: [NeoDevice]
    var history: RoomHistory?
}

/// Périodes de l'historique (mêmes valeurs que le serveur).
enum HistoryRange: String, CaseIterable, Identifiable {
    case h6 = "6h"
    case h24 = "24h"
    case d7 = "7d"

    var id: String { rawValue }

    var label: String {
        switch self {
        case .h6: return "6 h"
        case .h24: return "24 h"
        case .d7: return tr("Semaine")
        }
    }

    var seconds: TimeInterval {
        switch self {
        case .h6: return 6 * 3600
        case .h24: return 24 * 3600
        case .d7: return 7 * 86400
        }
    }
}

enum ChartMath {
    /// Plages où le brûleur tournait, regroupées quand moins de 20 min les séparent (burnerBands du web).
    static func burnerBands(_ points: [ChartPoint], end: Double, mergeMs: Double = 20 * 60_000) -> [ClosedRange<Double>] {
        var raw: [ClosedRange<Double>] = []
        var start: Double?
        for p in points {
            if p.v != 0, start == nil {
                start = p.t
            } else if p.v == 0, let s = start {
                if p.t > s { raw.append(s...p.t) }
                start = nil
            }
        }
        if let s = start, end > s { raw.append(s...end) }
        var merged: [ClosedRange<Double>] = []
        for band in raw {
            if let last = merged.last, band.lowerBound - last.upperBound < mergeMs {
                merged[merged.count - 1] = last.lowerBound...Swift.max(last.upperBound, band.upperBound)
            } else {
                merged.append(band)
            }
        }
        return merged
    }

    /// Bornes de l'axe des températures : un degré de marge, arrondi.
    static func domain(_ values: [Double]) -> ClosedRange<Double> {
        let finite = values.filter { $0.isFinite }
        guard let lo = finite.min(), let hi = finite.max() else { return 0...25 }
        let low = (lo - 1).rounded(.down)
        let high = (hi + 1).rounded(.up)
        return low...Swift.max(high, low + 2)
    }

    /// La consigne en marches : on prolonge la dernière valeur jusqu'à maintenant.
    static func extended(_ points: [ChartPoint], to end: Double) -> [ChartPoint] {
        guard let last = points.last, end > last.t else { return points }
        return points + [ChartPoint(t: end, v: last.v)]
    }
}

// MARK: - Appareils (GET /api/devices)

struct DeviceEntity: Decodable, Identifiable {
    var key: String
    var label: String
    /// primary, control, sensor, diagnostic, config
    var category: String?
    var enabled: Bool?
    var writable: Bool?
    var type: String?
    var unit: String?
    var min: Double?
    var max: Double?
    var states: [String: String]?
    var value: JSONValue?
    var time: Double?

    var id: String { key }

    /// « 19,1 °C », « Confort », « oui »
    var valueText: String {
        guard let value, !value.isNull else { return "–" }
        if let states {
            if let n = value.double, let s = states[JSONValue.number(n).display] { return s }
            if let s = value.string, let label = states[s] { return label }
        }
        if let b = value.bool { return b ? tr("oui") : tr("non") }
        if let n = value.double {
            let text = n == n.rounded() && abs(n) < 1e9 ? String(format: "%.0f", n) : Fmt.number(n)
            return unit.map { text + Fmt.nbsp + $0 } ?? text
        }
        return value.display
    }
}

struct SetpointControl: Decodable, Equatable {
    var min: Double
    var max: Double
    var step: Double
}

struct DeviceControls: Decodable {
    var setpoint: SetpointControl?
    /// heat, eco, boost, off
    var modes: [String]?
    var power: Bool?
    /// Lumière : ce qu'elle sait régler en plus de marche / arrêt.
    var light: LightCaps?
    /// Porte de garage ou portail : une impulsion la fait passer à l'étape suivante.
    var pulse: Bool? = nil
    /// 1.26 — Volet roulant : ouverture en % (0 = fermé, 100 = grand ouvert), et s'il sait s'arrêter en route.
    var cover: CoverCaps? = nil
}

struct CoverCaps: Decodable {
    var stop: Bool?
}

struct DeviceProfile: Decodable {
    var id: String?
    var label: String?
    var modeLabels: [String: String]?
    var notes: [String]?
    var externalSensor: Bool?
}

struct BatteryTrend: Decodable {
    var delta: Double
    var from: Double
}

struct NeoDevice: Decodable, Identifiable {
    var id: String
    var name: String
    var kind: String
    var room: String
    var integration: String?
    var nodeId: Double?
    var model: String?
    var critical: Bool?
    var status: String?
    var lastSeen: Double?
    var readings: [String: JSONValue]?
    var readingsAt: [String: Double]?
    var batteryTrend: BatteryTrend?
    var controls: DeviceControls?
    var profile: DeviceProfile?
    var entities: [DeviceEntity]?
    /// Volet : sa forme et ce que le serveur sait de sa course (mesuré, jamais inventé).
    var cover: CoverInfo?

    func number(_ key: String) -> Double? { readings?[key]?.double }
    func flag(_ key: String) -> Bool? { readings?[key]?.bool }

    var isDead: Bool { (status ?? "").lowercased().contains("dead") }

    /// Heure de la dernière température reçue.
    var temperatureAt: Date? {
        guard let t = readingsAt?["temperature"] else { return nil }
        return Fmt.date(ms: t)
    }
    var isHeater: Bool { kind == "trv" || kind == "thermostat" }
    /// Prise connectée (dont celle de la chaudière) : carte avec sa consommation et ON / OFF.
    var isPlug: Bool { kind == "plug" || kind == "boiler-plug" }
    /// Lumière que NeoHome sait régler : carte avec marche / arrêt, luminosité, blancs, couleurs.
    var isLight: Bool { kind == "light" && controls?.light != nil }
    /// Capteur de présence ou d'ambiance : carte avec la présence et une tuile par mesure.
    var isSensor: Bool { kind == "motion" || kind == "sensor" }
    var isCamera: Bool { kind == "camera" }
    /// Porte de garage ou portail commandé par impulsion (contact sec).
    var isGate: Bool { kind == "gate" && controls?.pulse == true }
    /// 1.26 — Volet roulant que NeoHome sait manœuvrer : carte avec sa position, Monter / Stop / Descendre.
    var isCover: Bool { kind == "cover" && controls?.cover != nil }
    var isZwaveNode: Bool { integration == "zwave" && nodeId != nil }

    /// En ligne, ne répond pas, ou inconnu.
    var statusLabel: String {
        if isDead { return tr("Ne répond pas") }
        return status == nil ? tr("État inconnu") : tr("En ligne")
    }

    /// Mode Z-Wave du thermostat (0 arrêt, 1 confort, 11 éco, 15 boost) → heat, eco, boost, off.
    var currentMode: String? {
        guard let m = number("mode") else { return nil }
        switch Int(m) {
        case 0: return "off"
        case 1: return "heat"
        case 11: return "eco"
        case 15: return tr("boost")
        default: return nil
        }
    }

    func modeLabel(_ mode: String) -> String {
        if let label = profile?.modeLabels?[mode] { return label }
        return DeviceText.mode(mode)
    }

    /// Batteries connues (la tête, et la pile de son capteur).
    var batteries: [BatteryLevel] {
        var out: [BatteryLevel] = []
        if let b = number("battery") { out.append(BatteryLevel(label: tr("Batterie"), value: b)) }
        if let s = number("sensorBattery") { out.append(BatteryLevel(label: tr("Pile du capteur"), value: s)) }
        return out
    }

    var lowBattery: Bool { batteries.contains { $0.value < DeviceText.batteryAlert } }

    /// Résumé d'une ligne comme la liste du web (« 19,1° · consigne 19° »).
    var summary: String {
        var parts: [String] = []
        switch kind {
        case "trv", "thermostat":
            if let t = number("temperature") { parts.append(Fmt.degrees(t)) }
            if let s = number("setpoint") { parts.append(tr("consigne \(Fmt.temperature(s, compact: true))")) }
        case "boiler-plug", "plug":
            if let on = flag("on") { parts.append(on ? tr("allumée") : tr("coupée")) }
            if let w = number("powerW") { parts.append(Fmt.watts(w)) }
        case "meter":
            if let va = number("apparentPowerVA") { parts.append(String(format: "%.0f", va) + Fmt.nbsp + "VA") }
        case "light":
            if flag("on") != nil { parts.append(LightMath.summary(LightMath.state(self))) }
        default:
            let primary = (entities ?? []).filter { $0.enabled != false && $0.category == "primary" }.prefix(2)
            parts = primary.map { "\($0.label) \($0.valueText)" }
        }
        if parts.isEmpty, let model { parts.append(model) }
        return parts.joined(separator: " · ")
    }
}

struct BatteryLevel: Hashable {
    var label: String
    var value: Double
}

enum DeviceText {
    /// Sous ce seuil, la pile est signalée partout.
    static let batteryAlert = 20.0

    static func mode(_ mode: String) -> String {
        switch mode {
        case "off": return tr("Arrêt")
        case "heat": return tr("Confort")
        case "eco": return tr("Éco")
        case "boost": return tr("Boost")
        default: return mode
        }
    }

    static func kind(_ kind: String) -> String {
        switch kind {
        case "trv": return tr("Vanne thermostatique")
        case "thermostat": return tr("Thermostat")
        case "boiler-plug": return tr("Prise chaudière")
        case "plug": return tr("Prise")
        case "switch": return tr("Interrupteur")
        case "light": return tr("Éclairage")
        case "sensor": return tr("Capteur")
        case "contact": return tr("Ouverture")
        case "motion": return tr("Mouvement")
        case "leak": return tr("Fuite d'eau")
        case "smoke": return tr("Fumée")
        case "repeater": return tr("Répéteur")
        case "controller": return tr("Contrôleur")
        case "camera": return tr("Caméra")
        case "meter": return tr("Compteur électrique")
        case "ev-charger": return tr("Borne de recharge")
        case "home-battery": return tr("Batterie solaire")
        case "gate": return tr("Porte de garage")
        case "button": return tr("Bouton sans fil")
        case "cover": return tr("Volet roulant")
        default: return tr("Autre")
        }
    }

    static func symbol(_ kind: String) -> String {
        switch kind {
        case "trv", "thermostat": return "heater.vertical.fill"
        case "boiler-plug": return "flame.fill"
        case "plug", "switch": return "powerplug.fill"
        case "light": return "lightbulb.fill"
        case "sensor": return "thermometer.medium"
        case "contact": return "door.left.hand.open"
        case "motion": return "figure.walk.motion"
        case "leak": return "drop.fill"
        case "smoke": return "smoke.fill"
        case "repeater": return "dot.radiowaves.left.and.right"
        case "controller": return "cpu"
        case "camera": return "video.fill"
        case "meter": return "bolt.fill"
        case "ev-charger": return "car.fill"
        case "home-battery": return "battery.100.bolt"
        case "gate": return "door.garage.closed"
        case "button": return "smallcircle.filled.circle"
        case "cover": return "blinds.horizontal.closed"
        default: return "square.grid.2x2"
        }
    }

    static func category(_ category: String?) -> String {
        switch category {
        case "primary": return tr("Essentiel")
        case "control": return tr("Commandes")
        case "sensor": return tr("Mesures")
        case "diagnostic": return tr("Diagnostic")
        case "config": return tr("Paramètres de l'appareil")
        default: return category ?? tr("Autres")
        }
    }

    static func protocolName(_ integration: String?) -> String {
        switch integration {
        case "zwave": return "Z-Wave"
        case "zigbee": return "Zigbee"
        case "wifi": return "Wi-Fi"
        case .some(let other): return other
        case .none: return "–"
        }
    }
}

/// POST /api/devices/:id/command — { action, value, confirm? }
struct DeviceCommand: Encodable, Equatable {
    var action: String
    var value: JSONValue
    var confirm: Bool?
}

/// Volet, vu par le serveur : forme de l'ouverture (« door », « window », « small »), temps de course complet
/// mesuré entre ordres et arrivées, positions de passage déjà reçues, mouvement en cours.
struct CoverInfo: Decodable, Equatable {
    var shape: String?
    /// Hauteur de l'ouverture, en % de la plus haute de la maison (d'après les temps de course).
    var heightPct: Double?
    var shapeSet: Bool?
    var travelS: Double?
    var live: Bool?
    var motion: String?
}

/// 1.26 — Combien de fois un volet est monté et descendu (compté par le serveur d'après sa position).
struct CoverMoves: Decodable, Equatable {
    struct Count: Decodable, Equatable {
        var up: Int
        var down: Int
    }
    struct Day: Decodable, Equatable, Identifiable {
        var day: String
        var up: Int
        var down: Int
        var id: String { day }
    }
    struct Move: Decodable, Equatable, Identifiable {
        var t: Double
        var dir: String
        var from: Int
        var to: Int
        var id: Double { t }
        var up: Bool { dir == "up" }
        /// « Monté, ouvert en grand », « Descendu de 100 à 40 % ».
        var text: String {
            if up { return to >= 100 ? tr("Monté, ouvert en grand") : tr("Monté de \(from) à \(to) %") }
            return to <= 0 ? tr("Descendu, fermé") : tr("Descendu de \(from) à \(to) %")
        }
    }
    var range: String?
    var today: Count
    var total: Count
    var days: [Day]
    var recent: [Move]
}

struct DeviceHistory: Decodable {
    var key: String?
    var range: String?
    var points: [ChartPoint]
}

struct RefreshResult: Decodable {
    var refreshed: [String]?
    var skipped: String?
}

struct PingResult: Decodable {
    var alive: Bool?
    var ms: Double?
}
