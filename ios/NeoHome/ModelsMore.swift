import Foundation

// Réponses du serveur pour les écrans ajoutés en 1.1 : chaudière, électricité, météo, santé,
// activité, automatismes, scènes, comptes, assistant.

// MARK: - Chaudière (GET /api/boiler)

struct BoilerSegment: Decodable, Hashable {
    /// off, standby, ignition, burn
    var phase: String
    var start: Double
    var end: Double
}

struct BoilerToday: Decodable {
    var cycles: Double?
    var burnMinutes: Double?
    var avgCycleMinutes: Double?
    var failedIgnitions: Double?
}

struct BoilerHourDetail: Decodable {
    var cycles: Double?
    var burnMinutes: Double?
    var dutyPct: Double?
    var starts: [Double]?
    var segments: [BoilerSegment]?
}

struct BoilerLevels: Decodable {
    var standby: Double?
    var burn: Double?
    var ignition: Double?
}

struct BoilerThresholds: Decodable {
    var offMax: Double?
    var burnMin: Double?
    var ignitionMin: Double?
    var levels: BoilerLevels?
    var calibrated: Bool?
}

struct BoilerDay: Decodable, Hashable {
    /// « 2026-10-28 »
    var day: String
    var cycles: Double
    var burnHours: Double
}

// MARK: - Radiateur de décharge (GET / PUT /api/heating/relief)

/// Tête que l'on peut désigner comme radiateur de décharge.
struct ReliefCandidate: Decodable, Identifiable, Equatable {
    var id: String
    var name: String
    var room: String?
    var battery: Double?
}

/// Radiateur de décharge : la tête qui s'ouvre quand toutes les autres sont fermées, chaudière allumée.
/// `text` dit en clair ce que fait la règle en ce moment.
struct ReliefStatus: Decodable, Equatable {
    var deviceId: String?
    var phase: String?
    var active: String?
    var parked: String?
    var boilerOn: Bool?
    var text: String?
    var candidates: [ReliefCandidate]?
}

/// Choix du radiateur de décharge ; `null` désactive la règle (la clé est toujours envoyée).
struct ReliefBody: Encodable, Equatable {
    var deviceId: String?

    func encode(to encoder: Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(deviceId, forKey: .deviceId)
    }

    private enum CodingKeys: String, CodingKey {
        case deviceId
    }
}

/// Alerte « brûleur arrêté depuis… » (PUT /api/boiler/alert).
struct BoilerAlert: Codable, Equatable {
    var enabled: Bool
    var hours: Double
    var onlyWhenDemand: Bool
    var noPower: Bool
}

struct BoilerReport: Decodable {
    var phase: String?
    var burnerOn: Bool?
    var powered: Bool?
    var health: String?
    var headline: String?
    var detail: String?
    var verdict: String?
    var watts: Double?
    var plugOn: Bool?
    var since: Double?
    var lastStartAt: Double?
    var today: BoilerToday?
    var lastHour: BoilerHourDetail?
    var thresholds: BoilerThresholds?
    var timeline: [BoilerSegment]?
    var daily: [BoilerDay]?
    var power: [ChartPoint]?
    var powerHour: [ChartPoint]?
    var powerHourStart: ChartPoint?
    var demand: Bool?
    var consumption: BoilerConsumption?
    var alert: BoilerAlert?
}

enum BoilerText {
    static func health(_ health: String?) -> String {
        switch health {
        case "ok": return tr("Normal")
        case "short-cycling": return tr("Cycles courts")
        case "no-heat": return tr("Ne démarre plus")
        case "ignition-failures": return tr("Allumages ratés")
        case "off": return tr("Sans courant")
        default: return tr("Pas de mesure")
        }
    }

    static func phase(_ phase: String) -> String {
        switch phase {
        case "off": return tr("Sans courant")
        case "standby": return tr("Brûleur inactif")
        case "ignition": return tr("Allumage")
        case "burn": return tr("Brûleur actif")
        default: return phase
        }
    }

    /// 535 → « 8 h 55 », 42 → « 42 min » (minutes() du web).
    static func duration(minutes: Double) -> String {
        if minutes < 60 { return tr("\(Int(minutes.rounded())) min") }
        let total = Int(minutes.rounded())
        return String(format: "%d h %02d", total / 60, total % 60)
    }
}

// MARK: - Électricité (GET /api/linky, GET /api/tariffs)

struct LinkyStatus: Decodable {
    var lastAttempt: Double?
    var lastOk: Double?
    var lastError: String?
    var lastDay: String?
}

struct LinkyDay: Decodable {
    var day: String
    var kWh: Double
}

struct LinkyIndexValue: Decodable {
    var wh: Double
    var d: String?
}

struct LinkyIndex: Decodable {
    var value: [String: LinkyIndexValue]
    var time: Double?
}

struct LinkySummary: Decodable {
    var configured: Bool
    var prm: String?
    var since: String?
    var status: LinkyStatus?
    var lastDay: LinkyDay?
    var monthKWh: Double?
    var sameMonthLastYearKWh: Double?
    var yearKWh: Double?
    var daily: [ChartPoint]?
    var maxPower: [ChartPoint]?
    var curve: [ChartPoint]?
    var index: LinkyIndex?

    /// Évolution du mois sur un an, en % (nil sans base de comparaison).
    var trendPercent: Int? {
        guard let now = monthKWh, let before = sameMonthLastYearKWh, before > 0 else { return nil }
        return Int(((now - before) / before * 100).rounded())
    }
}

struct TariffOption: Decodable {
    var energyCost: Double
    var subscription: Double
    var total: Double
}

struct TariffOptions: Decodable {
    var base: TariffOption
    var hc: TariffOption
    var tempo: TariffOption

    /// Le contrat le moins cher : base, hc ou tempo.
    var best: String {
        var winner = ("base", base.total)
        if hc.total < winner.1 { winner = ("hc", hc.total) }
        if tempo.total < winner.1 { winner = ("tempo", tempo.total) }
        return winner.0
    }

    func option(_ key: String) -> TariffOption {
        switch key {
        case "hc": return hc
        case "tempo": return tempo
        default: return base
        }
    }

    static func name(_ key: String) -> String {
        switch key {
        case "hc": return tr("Heures creuses")
        case "tempo": return tr("Tempo")
        default: return tr("Base")
        }
    }
}

struct TariffBasis: Decodable {
    var days: Double?
    var from: String?
    var to: String?
    var kWh: Double?
    var annualized: Bool?
    var curveDays: Double?
}

struct TariffShares: Decodable {
    var hc: Double?
    var tempoHc: Double?
}

struct TariffSimulation: Decodable {
    var ready: Bool
    var reason: String?
    var basis: TariffBasis?
    var shares: TariffShares?
    /// « 1 » bleu, « 2 » blanc, « 3 » rouge, « unknown »
    var tempoDays: [String: Double]?
    var now: TariffOptions?
    /// Contrat saisi sur la page Électricité (prix du kWh, heures creuses).
    var settings: TariffContract?
}

struct TariffPrices: Decodable {
    var base: Double?
    var hp: Double?
    var hc: Double?
}

/// Contrat d'électricité (réglages de /api/tariffs) : de quoi estimer le prix moyen du kWh.
struct TariffContract: Decodable {
    /// base, hc ou tempo
    var option: String?
    /// Plages heures creuses, ex. [["22:00", "06:00"]]
    var hc: [[String]]?
    /// Plages de la saison haute (1er novembre → 31 mars), quand elles diffèrent.
    var hcWinter: [[String]]?
    var prices: TariffPrices?

    /// Prix moyen du kWh pour un appareil allumé en continu (même calcul que PlugCard.svelte).
    func averagePrice(month: Int) -> Double? {
        let winter = hcWinter ?? []
        let slots = (!winter.isEmpty && (month >= 11 || month <= 3)) ? winter : (hc ?? [])
        var total = 0
        for slot in slots where slot.count >= 2 {
            let span = TariffContract.minutes(slot[1]) - TariffContract.minutes(slot[0])
            total += ((span % 1440) + 1440) % 1440
        }
        let hcHours = Double(total) / 60
        if option == "hc", let hcPrice = prices?.hc, let hpPrice = prices?.hp {
            return (hcHours * hcPrice + (24 - hcHours) * hpPrice) / 24
        }
        return prices?.base
    }

    /// « 22:30 » → 1350
    static func minutes(_ text: String) -> Int {
        let chars = Array(text)
        guard chars.count >= 5 else { return 0 }
        let h = Int(String(chars[0..<2])) ?? 0
        let m = Int(String(chars[3..<5])) ?? 0
        return h * 60 + m
    }
}

// MARK: - Météo (GET /api/weather)

struct WeatherCurrent: Decodable {
    var temp: Double
    var apparent: Double?
    var humidity: Double?
    var code: Double?
    var isDay: Bool?
    var wind: Double?
    var gust: Double?
    var pressure: Double?
}

struct WeatherHour: Decodable, Hashable {
    var t: Double
    var temp: Double
    var apparent: Double?
    var precipProb: Double?
    var precip: Double?
    var snow: Double?
    var code: Double?
    var wind: Double?
    var isDay: Bool?
}

struct WeatherDay: Decodable, Hashable {
    /// « 2026-10-29 »
    var date: String
    var code: Double?
    var tmin: Double
    var tmax: Double
    var precip: Double?
    var snow: Double?
    var precipProb: Double?
    var gust: Double?
    var sunrise: Double?
    var sunset: Double?
    /// Indice UV maximal du jour.
    var uv: Double?
    /// Durée du jour (s).
    var daylight: Double?
}

struct WeatherDayValue: Decodable {
    var date: String
    var tmin: Double?
    var gust: Double?
}

struct WeatherOutlook: Decodable {
    var frostDays: [WeatherDayValue]?
    var coldest: WeatherDayValue?
    var snowCm: Double?
    var maxGust: WeatherDayValue?
    /// none, watch, warning
    var level: String?
}

struct WeatherReport: Decodable {
    var fetchedAt: Double?
    var model: String?
    var current: WeatherCurrent
    var hourly: [WeatherHour]
    var daily: [WeatherDay]
    var outlook: WeatherOutlook?
}

enum DayLabel {
    /// « 2026-10-31 » → date à midi (heure locale).
    static func date(_ day: String) -> Date? {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone.current
        f.dateFormat = "yyyy-MM-dd HH:mm"
        return f.date(from: day + " 12:00")
    }

    /// « samedi 31 »
    static func weekday(_ day: String) -> String {
        guard let d = date(day) else { return day }
        let f = DateFormatter()
        f.locale = L10n.locale
        f.dateFormat = tr("EEEE d")
        return f.string(from: d)
    }

    /// « sam. 31 »
    static func short(_ day: String) -> String {
        guard let d = date(day) else { return day }
        let f = DateFormatter()
        f.locale = L10n.locale
        f.dateFormat = tr("EEE d")
        return f.string(from: d)
    }

    /// « mercredi 28 octobre »
    static func long(_ day: String) -> String {
        guard let d = date(day) else { return day }
        let f = DateFormatter()
        f.locale = L10n.locale
        f.dateFormat = tr("EEEE d MMMM")
        return f.string(from: d)
    }

    /// « Aujourd'hui », « Demain », puis « samedi 31 ».
    static func relative(_ day: String, index: Int) -> String {
        if index == 0 { return tr("Aujourd'hui") }
        if index == 1 { return tr("Demain") }
        return weekday(day).capitalizedFirst
    }
}

extension String {
    /// « samedi » → « Samedi »
    var capitalizedFirst: String {
        guard let first else { return self }
        return String(first).uppercased() + dropFirst()
    }
}

// MARK: - Santé (GET /api/health/report)

struct HealthItem: Decodable, Identifiable {
    var id: String
    /// appareils, liaisons, systeme
    var group: String
    /// ok, info, warn, alert
    var level: String
    var title: String
    var detail: String
    var action: String?
    var href: String?
}

struct HealthBattery: Decodable, Identifiable {
    var deviceId: String
    var name: String
    var room: String?
    var what: String?
    var value: Double
    var rechargeable: Bool?
    var urgent: Bool?

    var id: String { deviceId + (what ?? "") }
}

struct HealthSystem: Decodable {
    var version: String?
    var sha: String?
    var startedAt: Double?
    var uptimeMs: Double?
    var dbBytes: Double?
    var lastBackupAt: Double?
}

struct HealthReport: Decodable {
    var at: Double
    var level: String
    var issues: Double
    var summary: String
    var items: [HealthItem]
    var batteries: [HealthBattery]?
    var system: HealthSystem?
}

// MARK: - Activité (GET /api/activity?days=…)

struct ActivityItem: Decodable, Hashable {
    var at: Double
    /// command, automation, alert, mode, heating, account
    var kind: String
    /// ok, error, skipped, info
    var status: String
    var title: String
    var why: String?
    var link: String?
}

enum ActivityFilter: String, CaseIterable, Identifiable {
    case all, command, automation, alert, account

    var id: String { rawValue }

    var label: String {
        switch self {
        case .all: return tr("Tout")
        case .command: return tr("Réglages")
        case .automation: return tr("Scénarios")
        case .alert: return tr("Alertes")
        case .account: return tr("Comptes")
        }
    }

    func matches(_ item: ActivityItem) -> Bool {
        switch self {
        case .all: return true
        case .command: return item.kind == "command" || item.kind == "mode" || item.kind == "heating"
        default: return item.kind == rawValue
        }
    }
}

enum ActivityGrouping {
    struct Day: Identifiable {
        var id: String { title }
        var title: String
        var items: [ActivityItem]
    }

    /// Regroupe par jour (« jeudi 29 octobre »), dans l'ordre reçu (le plus récent d'abord).
    static func days(_ items: [ActivityItem], timeZone: TimeZone = .current) -> [Day] {
        let f = DateFormatter()
        f.locale = L10n.locale
        f.timeZone = timeZone
        f.dateFormat = tr("EEEE d MMMM")
        var out: [Day] = []
        for item in items {
            let title = f.string(from: Fmt.date(ms: item.at)).capitalizedFirst
            if let last = out.last, last.title == title {
                out[out.count - 1].items.append(item)
            } else {
                out.append(Day(title: title, items: [item]))
            }
        }
        return out
    }
}

// MARK: - Automatismes (GET /api/automations, /runs, /catalog)

struct Automation: Decodable, Identifiable {
    var id: String
    var name: String
    var description: String?
    var enabled: Bool
    var trigger: JSONValue
    var extraTriggers: [JSONValue]?
    var conditions: [JSONValue]?
    var match: String?
    var actions: [JSONValue]
    var elseActions: [JSONValue]?
    var cooldownMinutes: Double?
    var lastRunAt: Double?
    var lastStatus: String?
}

struct AutomationRun: Decodable, Identifiable {
    var id: Double
    var automationId: String
    var at: Double
    var trigger: String?
    /// ok, partial, error, skipped
    var status: String
    var detail: String?
}

struct RunResult: Decodable {
    var status: String
    var run: AutomationRun?
}

struct CatalogKey: Decodable {
    var key: String
    var label: String?
    var unit: String?
    var type: String?
    var states: [String: String]?
}

struct CatalogSource: Decodable {
    var deviceId: String
    var name: String
    var room: String?
    var kind: String?
    var keys: [CatalogKey]
    var actions: JSONValue?
}

struct CatalogScene: Decodable {
    var id: String
    var name: String
}

struct CatalogRoom: Decodable {
    var id: String
    var name: String
}

struct AutomationCatalog: Decodable {
    var sources: [CatalogSource]
    var scenes: [CatalogScene]?
    var rooms: [CatalogRoom]?
}

struct EnabledBody: Encodable, Equatable {
    var enabled: Bool
}

// MARK: - Scènes (dans GET /api/home, POST /api/scenes/:id/apply)

struct NeoScene: Decodable, Identifiable {
    var id: String
    var name: String
    var icon: String?
    var color: String?
    var description: String?
    var actions: [JSONValue]?

    /// « Absence », « Hors-gel » : déjà là en modes de la maison, inutile en double dans les scènes.
    var duplicatesHouseMode: Bool {
        let n = name.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "fr_FR"))
            .trimmingCharacters(in: .whitespaces)
        return ["absen", "away", "abwesen", "ausen"].contains(where: n.hasPrefix) || n.range(of: #"^(hors[- ]?gel|frost|antihielo)"#, options: .regularExpression) != nil
    }

    /// Icône SF Symbols pour les icônes du web (lucide).
    var symbol: String {
        switch icon {
        case "sun": return "sun.max.fill"
        case "leaf": return "leaf.fill"
        case "suitcase": return "suitcase.fill"
        case "snowflake": return "snowflake"
        case "moon": return "moon.fill"
        case "flame": return "flame.fill"
        case "house", "home": return "house.fill"
        case "bed": return "bed.double.fill"
        case "zap": return "bolt.fill"
        default: return "sparkles"
        }
    }

    var subtitle: String {
        if let description, !description.isEmpty { return description }
        let n = actions?.count ?? 0
        return tr("\(n) réglage\(n > 1 ? "s" : "")")
    }
}

struct LastScene: Decodable {
    var id: String
    var at: Double
}

struct SceneApplyResult: Decodable {
    var applied: [JSONValue]
    var skipped: [JSONValue]?
    var failed: [JSONValue]?

    /// « Éco : 5 appareils réglés, 1 en échec »
    func message(_ name: String) -> String {
        let a = applied.count
        var text = tr("\(name) : \(a) appareil\(a > 1 ? "s" : "") réglé\(a > 1 ? "s" : "")")
        let f = failed?.count ?? 0
        let s = skipped?.count ?? 0
        if f > 0 { text += tr(", \(f) en échec") }
        if s > 0 { text += tr(", \(s) sauté\(s > 1 ? "s" : "")") }
        return text
    }
}

// MARK: - Comptes (GET /api/users, POST /api/users, …)

struct AccountView: Decodable, Identifiable {
    var id: String
    var name: String
    var email: String?
    var role: String
    var scope: String
    /// invited, active, expired, revoked
    var status: String
    var createdAt: Double?
    var lastLoginAt: Double?
    var validFrom: Double?
    var validTo: Double?
    var rooms: [String]?
    var bounds: Bounds?
    var linkExpiresAt: Double?

    var roleLabel: String {
        switch role {
        case "admin": return tr("Administrateur")
        case "member": return tr("Famille")
        case "guest": return tr("Invité")
        case "tablet": return tr("Tablette")
        default: return role
        }
    }

    var statusLabel: String {
        switch status {
        case "invited": return tr("Invité")
        case "active": return tr("Actif")
        case "expired": return tr("Expiré")
        case "revoked": return tr("Révoqué")
        default: return status
        }
    }

    var isClosed: Bool { status == "revoked" || status == "expired" }
}

struct MailState: Decodable {
    var configured: Bool
}

struct UsersResponse: Decodable {
    var users: [AccountView]
    var mail: MailState?
    /// builtin ou proxy
    var mode: String?
}

/// POST /api/users — les champs d'invité seulement pour un invité.
struct InviteRequest: Encodable, Equatable {
    var name: String
    var email: String
    /// member, guest ou admin
    var role: String
    var validFrom: Int64?
    var validTo: Int64?
    var rooms: [String]?
    var min: Double?
    var max: Double?
}

struct MailResult: Decodable {
    var sent: Bool
    var error: String?
}

struct InviteResult: Decodable {
    var user: AccountView?
    var link: String
    var expiresAt: Double
    var mail: MailResult?
    /// 1.32 — invitation sans e-mail : un QR code d'accès (24 h, une seule fois) à faire scanner.
    var join: Bool?
    /// Le QR code porte une adresse https (accès à distance) : l'appli NeoHome peut l'utiliser.
    var appReady: Bool?
}

struct NameBody: Encodable, Equatable {
    var name: String
}

struct PasswordBody: Encodable, Equatable {
    var current: String
    var password: String
}

// MARK: - Assistant (POST /api/assistant)

struct AssistantRequest: Encodable, Equatable {
    var text: String
    var previous: String?
    /// Cartes que l'appli sait afficher en plus des classiques (1.21 : « gate », la porte de garage).
    var cards: [String]? = ["gate"]
}

struct AssistantCard: Decodable {
    /// automation, actions, boiler-alert, link, gate
    var type: String
    /// Porte de garage (« gate ») : l'appareil à actionner.
    var deviceId: String?
    var name: String?
    var title: String?
    var label: String?
    var href: String?
    var sentence: String?
    var confirm: String?
    var danger: Bool?
    var draft: JSONValue?
    var actions: [JSONValue]?
    var alert: BoilerAlert?
}

struct AssistantReply: Decodable {
    var text: String
    var cards: [AssistantCard]?
    var suggestions: [String]?
    var pending: String?
    var ai: Bool?
}

struct AssistantRunBody: Encodable {
    var actions: [JSONValue]
}

struct AssistantRunResult: Decodable {
    var done: [String]
    var errors: [String]
}

struct CreatedAutomation: Decodable {
    var id: String
    var name: String
}

extension AccountView {
    /// 1.32 — une personne entrée par QR code : pas d'e-mail (et pas une tablette).
    var byQR: Bool { email == nil && role != "tablet" }
}
