import Foundation

// Réponses du serveur NeoHome (src/http/*.ts). Les nombres sont tous lus en Double :
// le serveur envoie parfois des horodatages à virgule (ex. lastStartAt). Presque tout est
// optionnel pour qu'un champ ajouté ou retiré côté serveur ne casse pas l'app.

// MARK: - Compte (GET /api/auth)

struct Bounds: Codable, Equatable {
    var min: Double
    var max: Double
}

struct AuthUser: Codable, Equatable {
    var id: String
    var name: String
    var email: String?
    /// admin, member, guest ou tablet
    var role: String
    /// Ce que le compte peut faire : admin, member ou guest
    var scope: String
    var rooms: [String]?
    var bounds: Bounds?
    var validFrom: Double?
    var validTo: Double?

    var isGuest: Bool { scope == "guest" }

    var roleLabel: String {
        switch role {
        case "admin": return tr("Administrateur")
        case "member": return tr("Famille")
        case "guest": return tr("Invité")
        case "tablet": return tr("Tablette")
        default: return role
        }
    }
}

struct AuthInfo: Decodable {
    var mode: String?
    var loggedIn: Bool
    var setupDone: Bool?
    var needsAdmin: Bool?
    var site: String?
    var user: AuthUser?
    var error: String?
}

struct LoginRequest: Encodable {
    var email: String
    var password: String
}

/// Corps d'erreur du serveur : { "error": "…", "details": [...] }
struct ServerError: Decodable {
    var error: String?
    var details: [String]?
}

// MARK: - Accueil (GET /api/home, famille et admin)

struct SiteInfo: Decodable {
    var name: String?
}

struct Outside: Decodable {
    var temperature: Double?
    var humidity: Double?
    var apparent: Double?
    var code: Double?
    var isDay: Bool?
    var at: Double?

    var weatherCode: Int? { code.map { Int($0) } }
}

struct TodayForecast: Decodable {
    var tmin: Double?
    var tmax: Double?
    var code: Double?
    var precipProb: Double?
}

struct BoilerHour: Decodable {
    var cycles: Double?
    var burnMinutes: Double?
    var dutyPct: Double?
    var starts: [Double]?
}

struct BoilerConsumption: Decodable {
    var idleW: Double?
    var activeW: Double?
}

struct BoilerSummary: Decodable {
    var phase: String?
    var burnerOn: Bool?
    var powered: Bool?
    var verdict: String?
    var lastStartAt: Double?
    /// ok, short-cycling, no-heat, ignition-failures, off, unknown
    var health: String?
    var headline: String?
    var detail: String?
    var watts: Double?
    var plugOn: Bool?
    var since: Double?
    var lastHour: BoilerHour?
    var consumption: BoilerConsumption?
    var today: BoilerToday?

    /// Même règle que la carte du web : pas de courant, pas de chaleur ou allumages ratés.
    var needsAttention: Bool {
        health == "no-heat" || health == "ignition-failures" || powered == false
    }

    var startsLastHour: Int {
        if let starts = lastHour?.starts { return starts.count }
        return Int(lastHour?.cycles ?? 0)
    }
}

struct RoomIssue: Decodable, Hashable {
    var device: String?
    var name: String?
    /// dead ou battery
    var kind: String?
}

/// Un appareil en un coup d'œil, pour la carte de sa pièce (1.18, serveur récent).
struct Glance: Decodable, Identifiable, Hashable {
    var id: String
    var name: String
    /// Famille d'icône : light, plug, camera, presence, sensor, heat, cover, door, leak, other.
    var icon: String
    /// Allumé, quelqu'un, ouvert, en chauffe… ; absent quand l'appareil n'a pas d'état de ce genre.
    var on: Bool?
    var offline: Bool?
    /// Se commande d'un appui depuis la carte.
    var toggle: Bool?
    /// Toujours sous tension par nature (prise de la chaudière) : ne compte pas parmi « ce qui est allumé ».
    var steady: Bool?
    var text: String?
}

struct RoomSummary: Decodable, Identifiable {
    var id: String
    var name: String
    var floor: String?
    var sort: Double?
    var icon: String?
    var temperature: Double?
    var temperatureAt: Double?
    var setpoint: Double?
    var humidity: Double?
    var heating: Bool?
    var valve: Double?
    var devices: Double?
    var heaters: Double?
    var issues: [RoomIssue]?
    var stale: Bool?
    /// Noms des appareils en marche dans la pièce (prises, lumières).
    var active: [String]?
    /// 1.18 — chaque appareil de la pièce en un coup d'œil, et la présence (absente sans détecteur).
    var glance: [Glance]?
    var presence: Bool?
}

struct NeoNotification: Decodable, Identifiable, Hashable {
    var at: Double
    var title: String
    var message: String
    var source: String?
    var level: String?
    var read: Bool?

    var id: String { "\(at)|\(title)|\(message)" }
}

/// DELETE /api/notifications — { removed }
struct RemovedCount: Decodable {
    var removed: Double
}

struct NotificationSummary: Decodable {
    var unread: Double?
    var latest: [NeoNotification]?
}

struct ControlInfo: Decodable {
    var enabled: Bool?
    var zwave: String?
}

struct HomeData: Decodable {
    var site: SiteInfo?
    var now: Double?
    var outside: Outside?
    var today: TodayForecast?
    var boiler: BoilerSummary?
    var indoor: Double?
    var rooms: [RoomSummary]
    var notifications: NotificationSummary?
    var control: ControlInfo?
    var scenes: [NeoScene]?
    var lastScene: LastScene?
    /// 1.18 — les niveaux de la maison dans l'ordre choisi ; les pièces arrivent alors déjà rangées.
    /// Absent sur un serveur plus ancien.
    var floors: [String]?

    /// « Dedans » : la moyenne des pièces chauffées que donne le serveur. 1.26 — une maison sans
    /// radiateur piloté par NeoHome (plancher chauffant, chaudière seule) n'en a pas : on prend alors
    /// la moyenne des pièces dont le thermomètre répond encore, au lieu d'afficher un tiret.
    var insideTemperature: Double? {
        if let indoor { return indoor }
        return HomeData.average(rooms)
    }

    static func average(_ rooms: [RoomSummary]) -> Double? {
        let temps = rooms.filter { $0.stale != true }.compactMap(\.temperature)
        guard !temps.isEmpty else { return nil }
        return (temps.reduce(0, +) / Double(temps.count) * 10).rounded() / 10
    }
}

// MARK: - Accueil d'un invité (GET /api/home, portée « guest »)

struct GuestOverride: Decodable {
    var until: Double
    var setpoint: Double?
    var preset: String?
}

struct GuestRoom: Decodable, Identifiable {
    var id: String
    var name: String
    var icon: String?
    var temperature: Double?
    var temperatureAt: Double?
    var humidity: Double?
    var heating: Bool?
    var setpoint: Double?
    var preset: String?
    var override: GuestOverride?
}

struct GuestPresets: Decodable {
    var comfort: Double
    var eco: Double
}

struct GuestHomeData: Decodable {
    var guest: Bool?
    var site: SiteInfo?
    var now: Double?
    var outside: Outside?
    var rooms: [GuestRoom]
    var bounds: Bounds
    var presets: GuestPresets?
    var validFrom: Double?
    var validTo: Double?
    var control: Bool?
}

// MARK: - Chauffage (GET /api/heating, GET /api/heating/rooms/:room)

/// comfort, eco, night, frost
enum Preset: String, CaseIterable, Codable, Identifiable {
    case comfort, eco, night, frost

    var id: String { rawValue }

    var label: String {
        switch self {
        case .comfort: return tr("Confort")
        case .eco: return tr("Éco")
        case .night: return tr("Nuit")
        case .frost: return tr("Hors-gel")
        }
    }

    var symbol: String {
        switch self {
        case .comfort: return "sun.max.fill"
        case .eco: return "leaf.fill"
        case .night: return "moon.fill"
        case .frost: return "snowflake"
        }
    }

    static func label(for raw: String?) -> String {
        guard let raw, let preset = Preset(rawValue: raw) else { return raw ?? "" }
        return preset.label
    }
}

struct PresetTemps: Codable, Equatable {
    var comfort: Double
    var eco: Double
    var night: Double
    var frost: Double

    func value(_ preset: Preset) -> Double {
        switch preset {
        case .comfort: return comfort
        case .eco: return eco
        case .night: return night
        case .frost: return frost
        }
    }

    func with(_ preset: Preset, _ value: Double) -> PresetTemps {
        var copy = self
        switch preset {
        case .comfort: copy.comfort = value
        case .eco: copy.eco = value
        case .night: copy.night = value
        case .frost: copy.frost = value
        }
        return copy
    }
}

/// home, away, frost
enum HouseModeKind: String, CaseIterable, Identifiable {
    case home, away, frost

    var id: String { rawValue }

    var label: String {
        switch self {
        case .home: return tr("Présent")
        case .away: return tr("Absent")
        case .frost: return tr("Hors-gel")
        }
    }

    var symbol: String {
        switch self {
        case .home: return "house.fill"
        case .away: return "figure.walk"
        case .frost: return "snowflake"
        }
    }
}

struct HouseModeState: Decodable {
    var mode: String
    var arrival: Double?
    var preheatMinutes: Double?
    var since: Double?
    var effective: String?
    var preheatAt: Double?
    /// Heure d'arrivée pendant le préchauffage (la maison est déjà repassée en Présent).
    var arrivingAt: Double?

    var kind: HouseModeKind { HouseModeKind(rawValue: mode) ?? .home }
}

struct NextSlot: Decodable {
    var at: Double
    var preset: String
    var setpoint: Double
}

struct HeatingTarget: Decodable {
    /// program, override, mode ou arrival
    var source: String
    var preset: String?
    var setpoint: Double
    var frost: Bool
    var since: Double?
    var next: NextSlot?
}

struct RoomOverride: Decodable {
    var preset: String?
    var setpoint: Double?
    var until: Double
    var at: Double?
}

struct CalibrationSensor: Decodable {
    var deviceId: String
    var key: String
    var name: String?
    var label: String?
}

struct CalibrationRoom: Decodable {
    var value: Double
    var last: Double?
    var at: Double?
}

struct CalibrationValve: Decodable, Identifiable {
    var deviceId: String
    var name: String?
    var corrected: Bool?
    /// external ou kind
    var skipped: String?
    var temperature: Double?
    var next: Double?
    var sent: Double?
    var issue: String?

    var id: String { deviceId }
}

struct CalibrationWindow: Decodable {
    /// open ou settling
    var phase: String
    var since: Double?
    var until: Double?
    var from: Double?
    var to: Double?
}

struct Calibration: Decodable {
    var sensor: CalibrationSensor?
    var correction: Bool?
    var windowDetection: Bool?
    var room: CalibrationRoom?
    var wanted: Double?
    var valves: [CalibrationValve]?
    var window: CalibrationWindow?
    var fallback: String?
}

struct RoomHeatingView: Decodable {
    var room: String
    var name: String?
    var heaters: Double?
    var programId: String?
    var programName: String?
    var override: RoomOverride?
    var target: HeatingTarget?
    var lastError: String?
    var calibration: Calibration?
}

struct HeatingOverview: Decodable {
    var mode: HouseModeState
    var temps: PresetTemps?
    var programs: [HeatingProgram]?
    var rooms: [RoomHeatingView]?
}

// MARK: - Requêtes

/// PUT /api/heating/mode — arrival en millisecondes (entier), preheatMinutes en minutes (entier).
struct HouseModeRequest: Encodable, Equatable {
    var mode: String
    var arrival: Int64?
    var preheatMinutes: Int?
}

/// POST /api/heating/rooms/:room/override — jusqu'au prochain créneau du programme.
struct OverrideRequest: Encodable, Equatable {
    var preset: String?
    var setpoint: Double?
    var until: String = "next"

    static func preset(_ preset: Preset) -> OverrideRequest {
        OverrideRequest(preset: preset.rawValue, setpoint: nil)
    }

    static func setpoint(_ value: Double) -> OverrideRequest {
        OverrideRequest(preset: nil, setpoint: value)
    }
}
