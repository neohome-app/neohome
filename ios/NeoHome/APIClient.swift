import Foundation

/// Ce que l'app demande au serveur. Le mode démo branche ses propres données derrière ce protocole.
protocol NeoHomeAPI: AnyObject {
    var serverLabel: String { get }
    func authStatus() async throws -> AuthInfo
    func login(email: String, password: String) async throws
    func logout() async
    func home() async throws -> HomeData
    func guestHome() async throws -> GuestHomeData
    func heating() async throws -> HeatingOverview
    func roomView(_ roomId: String) async throws -> RoomHeatingView
    func setHouseMode(_ request: HouseModeRequest) async throws -> HouseModeState
    func setOverride(room: String, _ request: OverrideRequest) async throws -> RoomHeatingView
    func clearOverride(room: String) async throws -> RoomHeatingView
    func notifications() async throws -> [NeoNotification]
    func markNotificationsRead() async throws
    /// 1.3 — corbeille : efface toutes les alertes, renvoie combien ont été effacées.
    func clearNotifications() async throws -> Int
    /// Notifications de l'appli : jeton APNs de ce téléphone.
    func registerPush(token: String, environment: String) async throws
    /// Essai : une notification à tous les appareils abonnés ; renvoie combien l'ont reçue.
    func testPush() async throws -> Int

    // Photos de la télé (diaporama en fond d'écran de la box)
    func tvPhotos() async throws -> TVPhotoAlbum
    func tvPhotoData(_ id: String) async throws -> Data
    func uploadTVPhoto(_ jpeg: Data) async throws
    func deleteTVPhoto(_ id: String) async throws
    func saveSlideshow(_ settings: SlideshowSettings) async throws -> SlideshowSettings

    // 1.1 — adresse du site web (bouton « Modifier sur le site »)
    var webBase: URL { get }

    // Planning et pièces
    func savePresets(_ temps: PresetTemps) async throws
    func assignProgram(room: String, programId: String?) async throws
    func saveProgram(id: String?, _ body: ProgramBody) async throws
    func deleteProgram(_ id: String) async throws
    func sensorConfig(room: String) async throws -> SensorConfig
    func saveSensor(room: String, _ settings: SensorSettings) async throws -> RoomHeatingView
    func roomDetail(_ roomId: String, range: HistoryRange) async throws -> RoomDetail

    // Appareils
    func devices() async throws -> [NeoDevice]
    func deviceHistory(_ id: String, key: String, range: HistoryRange) async throws -> [ChartPoint]
    /// 1.26 — Manœuvres d'un volet sur 7 ou 30 jours (`days`).
    func coverMoves(_ id: String, days: Int) async throws -> CoverMoves
    func command(device: String, _ command: DeviceCommand) async throws
    func refreshDevice(_ id: String) async throws -> RefreshResult
    func ping(node: Int) async throws -> PingResult

    // 1.15 — lumières (scènes, minuterie, options) et caméras
    func lightExtras(_ id: String) async throws -> LightExtras
    func setLightExtra(_ id: String, _ body: JSONValue) async throws -> LightExtras
    func cameraInfo(_ id: String) async throws -> CameraInfo
    /// Dernière image de la caméra (JPEG). `local` : caméra pilotée en local (Wi-Fi), sinon caméra à instantané.
    func cameraFrame(_ id: String, local: Bool) async throws -> Data
    func cameraMove(_ id: String, direction: String, seq: Int) async throws
    func cameraSet(_ id: String, key: String, value: JSONValue) async throws -> CameraInfo

    // Chaudière, électricité, météo, santé, activité
    func boiler() async throws -> BoilerReport
    func saveBoilerAlert(_ alert: BoilerAlert) async throws
    func relief() async throws -> ReliefStatus
    func saveRelief(deviceId: String?) async throws -> ReliefStatus
    func linky() async throws -> LinkySummary
    func tariffs() async throws -> TariffSimulation
    func weather() async throws -> WeatherReport
    /// Chaudière Viessmann par Optolink (1.21) : liaison, défauts, bornes des réglages.
    func viessmann() async throws -> ViessmannLink
    /// Change un réglage de la chaudière ; le serveur le relit dans la chaudière avant de répondre.
    func viessmannSet(key: String, value: Double) async throws
    func health() async throws -> HealthReport
    func activity(days: Int) async throws -> [ActivityItem]

    // Réserve de fioul (1.2) : chaque écriture renvoie le rapport à jour
    func fuel() async throws -> FuelReport
    func addFuelReading(_ request: FuelReadingRequest) async throws -> FuelReport
    func deleteFuelReading(_ id: String) async throws -> FuelReport
    func saveFuelSettings(_ settings: FuelSettings) async throws -> FuelReport

    // Automatismes et scènes
    func automations() async throws -> [Automation]
    func automationRuns() async throws -> [AutomationRun]
    func automationCatalog() async throws -> AutomationCatalog
    func setAutomation(_ id: String, enabled: Bool) async throws
    func runAutomation(_ id: String) async throws -> RunResult
    func createAutomation(_ draft: JSONValue) async throws -> CreatedAutomation
    // 1.5 — écrire les scénarios dans l'appli
    func updateAutomation(_ id: String, _ draft: JSONValue) async throws
    func deleteAutomation(_ id: String) async throws
    func applyScene(_ id: String) async throws -> SceneApplyResult

    // Comptes et profil
    func users() async throws -> UsersResponse
    func invite(_ request: InviteRequest) async throws -> InviteResult
    func resendInvite(_ id: String) async throws -> InviteResult
    func revoke(_ id: String) async throws
    func rename(_ name: String) async throws
    func changePassword(current: String, new: String) async throws

    // 1.33 — mise à jour de NeoHome (administrateur)
    func systemUpdate() async throws -> SystemUpdateInfo
    func systemUpdateNotes() async throws -> SystemUpdateNotes
    func startSystemUpdate() async throws
    /// « manual » (le bouton) ou « auto » (la nuit).
    func setSystemUpdateMode(_ mode: String) async throws

    // Assistant
    func ask(_ request: AssistantRequest) async throws -> AssistantReply
    func runActions(_ actions: [JSONValue]) async throws -> AssistantRunResult

    /// 1.8 — ce qui change dans la maison, au fil de l'eau (flux /api/stream).
    func liveEvents() -> AsyncThrowingStream<LiveEvent, Error>

    // 1.9 — ajouter un appareil (une recherche pour tout) et catalogue du matériel compatible
    func addState() async throws -> AddState
    func addStart(link: String?) async throws -> AddState
    /// 1.27 — recherche limitée à un réseau Zigbee quand la maison a plusieurs clés.
    func addStart(link: String?, zigbeeNetwork: String?) async throws -> AddState
    func zigbeeNetworks() async throws -> [ZigbeeNetworkInfo]
    /// 1.27 — tous les paramètres d'un appareil, pour ceux qui veulent aller plus loin (administrateur).
    func deviceAdvanced(_ id: String) async throws -> AdvancedInfo
    func addStop() async throws -> AddState
    func addPin(_ pin: String) async throws -> AddState
    /// 1.17 — appairage d'un appareil Matter par son code (QR « MT:… » ou 11 chiffres).
    func addMatter(code: String) async throws -> AddState
    func addAdopt(_ request: AdoptRequest) async throws -> NeoDevice
    func catalog(_ query: CatalogQuery) async throws -> CatalogPage
    func catalogFacets() async throws -> CatalogFacets
    func catalogItem(_ id: String) async throws -> CatalogDetail

    // 1.18 — niveaux de la maison, rangement de l'accueil, pas de caméra
    /// Enregistre l'ordre des niveaux et des pièces (tout l'ordre affiché).
    func saveLayout(floors: [String], rooms: [String]) async throws
    func addFloor(_ name: String) async throws
    func deleteFloor(_ name: String) async throws
    func addRoom(name: String, floor: String?) async throws
    func moveRoom(_ id: String, floor: String?) async throws
    /// Un pas de caméra : elle tourne `ms` millisecondes, puis le serveur l'arrête.
    func cameraStep(_ id: String, direction: String, seq: Int, ms: Int) async throws
}

// MARK: - En direct (1.8)

/// Une valeur qui vient de changer sur un appareil.
struct LiveReading: Decodable, Equatable {
    let deviceId: String
    let key: String
    let value: JSONValue
    let time: Double?
}

enum LiveEvent: Equatable {
    /// Le flux est ouvert : les changements arrivent tout seuls.
    case connected
    case reading(LiveReading)
    /// Autre nouvelle du serveur (alerte, réseau…) : son nom suffit, l'app relit la maison.
    case other(String)
}

/// Lit le flux ligne par ligne (« event: reading » puis « data: {…} »).
struct LiveEventParser {
    private var name = "message"

    mutating func feed(_ line: String) -> LiveEvent? {
        if line.isEmpty || line.hasPrefix(":") { return nil }
        if line.hasPrefix("event:") {
            name = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            return nil
        }
        guard line.hasPrefix("data:") else { return nil }
        let payload = String(line.dropFirst(5)).trimmingCharacters(in: .whitespaces)
        let current = name
        name = "message"
        if current == "reading" {
            guard let reading = try? JSONDecoder().decode(LiveReading.self, from: Data(payload.utf8)) else { return nil }
            return .reading(reading)
        }
        return .other(current)
    }
}

/// Dernières réponses du serveur gardées sur le téléphone : l'app s'ouvre sur les dernières
/// valeurs connues, puis les met à jour.
enum SnapshotCache {
    static let home = "home"
    static let guestHome = "guest-home"
    static let heating = "heating"
    static let devices = "devices"

    private static var folder: URL? {
        FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("snapshots", isDirectory: true)
    }

    private static func file(_ name: String) -> URL? {
        folder?.appendingPathComponent(name + ".json")
    }

    static func save(_ name: String, _ data: Data) {
        guard let dir = folder, let url = file(name) else { return }
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try? data.write(to: url, options: .atomic)
    }

    static func value<T: Decodable>(_ type: T.Type, _ name: String) -> T? {
        guard let url = file(name), let data = try? Data(contentsOf: url) else { return nil }
        return try? JSONDecoder().decode(type, from: L10n.localize(data))
    }

    /// Quand ces valeurs ont été lues sur le serveur.
    static func date(_ name: String) -> Date? {
        guard let url = file(name) else { return nil }
        let attributes = try? FileManager.default.attributesOfItem(atPath: url.path)
        return attributes?[.modificationDate] as? Date
    }

    static func clear() {
        guard let dir = folder else { return }
        try? FileManager.default.removeItem(at: dir)
    }
}

/// Dernière réponse de chaque écran, le temps que l'app reste ouverte : en revenant sur un
/// écran, ses valeurs s'affichent tout de suite et se mettent à jour derrière.
enum ScreenMemo {
    private static let lock = NSLock()
    private static var store: [String: Any] = [:]

    static func get<T>(_ key: String) -> T? {
        lock.lock()
        defer { lock.unlock() }
        return store[key] as? T
    }

    static func set(_ key: String, _ value: Any?) {
        lock.lock()
        defer { lock.unlock() }
        store[key] = value
    }

    static func clear() {
        lock.lock()
        defer { lock.unlock() }
        store = [:]
    }
}

/// Erreurs ramenées en phrases simples.
enum APIError: Error, Equatable {
    /// Session absente ou expirée : retour à l'écran de connexion.
    case unauthorized(String)
    /// Le serveur a refusé (message déjà en français, ex. « Ton compte n'a pas accès… »).
    case server(status: Int, message: String)
    /// Pas de réseau ou serveur injoignable.
    case offline
    /// Adresse en http:// (iOS n'accepte que https).
    case insecure
    /// La réponse n'est pas celle d'un serveur NeoHome.
    case notNeoHome
    case invalidAddress
    /// 1.27 — le relais répond 402 : l'accès à distance n'est pas activé pour cette maison.
    case remoteOff

    /// Ni prix, ni lien, ni mot « abonnement » : l'app ne vend rien et ne renvoie vers aucun paiement.
    static let remoteOffMessage = tr("Accès à distance non activé pour cette maison. À la maison, sur ton Wi-Fi, NeoHome fonctionne normalement.")

    var message: String {
        switch self {
        case .unauthorized(let m): return m.isEmpty ? tr("Connexion requise") : m
        case .server(_, let m): return m
        case .offline: return tr("NeoHome ne répond pas. Vérifie ta connexion ou l'adresse du serveur.")
        case .insecure: return tr("L'adresse doit commencer par https://")
        case .notNeoHome: return tr("Cette adresse ne semble pas être un serveur NeoHome.")
        case .invalidAddress: return tr("Adresse du serveur invalide.")
        case .remoteOff: return APIError.remoteOffMessage
        }
    }

    var isOffline: Bool { self == .offline }
}

extension Error {
    /// Message à montrer, quelle que soit l'erreur.
    var userMessage: String {
        if let api = self as? APIError { return api.message }
        return tr("Quelque chose n'a pas marché. Réessaie dans un instant.")
    }
}

/// Adresse du serveur : « neohome.exemple.fr » → « https://neohome.exemple.fr ».
enum ServerAddress {
    /// Rien de propre à une maison : le nom qu'une installation NeoHome prend sur le réseau de la maison.
    static let defaultAddress = "http://neohome.local:8080"

    static func normalize(_ raw: String) -> URL? {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty { return nil }
        if !text.lowercased().hasPrefix("http://") && !text.lowercased().hasPrefix("https://") {
            text = "https://" + text
        }
        while text.hasSuffix("/") { text.removeLast() }
        guard let url = URL(string: text), let host = url.host, !host.isEmpty else { return nil }
        return url
    }

    /// Identifiant de la maison quand l'adresse passe par le relais d'accès à distance (https://relais…/m/<identifiant>).
    static func relayHouse(_ url: URL) -> String? {
        let parts = url.path.split(separator: "/")
        guard parts.count == 2, parts[0] == "m", !parts[1].isEmpty else { return nil }
        return String(parts[1])
    }

    /// Deux adresses désignent-elles la même maison ? (même hôte et même chemin, sans tenir compte de la casse ni du « / » final)
    static func same(_ a: String, _ b: String) -> Bool {
        guard let x = normalize(a), let y = normalize(b) else { return false }
        return x.absoluteString.lowercased() == y.absoluteString.lowercased()
    }
}

/// Une maison à laquelle l'appli s'est déjà connectée. La session de chacune reste gardée par iOS
/// (cookie) : passer de l'une à l'autre ne redemande pas le mot de passe.
struct SavedHouse: Codable, Equatable, Identifiable {
    var address: String
    var name: String
    var email: String?

    var id: String { address }
}

/// Les maisons connues de l'appli, gardées sur le téléphone.
enum HouseList {
    private static let key = "savedHouses"

    static var all: [SavedHouse] {
        get {
            guard let data = UserDefaults.standard.data(forKey: key) else { return [] }
            return (try? JSONDecoder().decode([SavedHouse].self, from: data)) ?? []
        }
        set {
            if let data = try? JSONEncoder().encode(newValue) { UserDefaults.standard.set(data, forKey: key) }
        }
    }

    /// Ajoute la maison, ou met à jour son nom et son e-mail si elle est déjà connue. Rend la liste.
    @discardableResult
    static func remember(address: String, name: String, email: String?) -> [SavedHouse] {
        var list = all
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        if let i = list.firstIndex(where: { ServerAddress.same($0.address, address) }) {
            if !label.isEmpty { list[i].name = label }
            if let email, !email.isEmpty { list[i].email = email }
        } else {
            list.append(SavedHouse(address: address, name: label.isEmpty ? (ServerAddress.normalize(address)?.host ?? address) : label, email: email))
        }
        all = list
        return list
    }

    @discardableResult
    static func forget(address: String) -> [SavedHouse] {
        let list = all.filter { !ServerAddress.same($0.address, address) }
        all = list
        return list
    }
}

/// Lien d'ouverture de l'appli : neohome://connect?server=https://maison.exemple.fr&email=toi@exemple.fr
/// (page /app du serveur, ou QR code de Réglages → Mon compte sur le site).
struct ConnectLink: Equatable {
    var server: URL
    var email: String?

    init?(url: URL) {
        guard url.scheme?.lowercased() == "neohome", url.host?.lowercased() == "connect",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let raw = items.first(where: { $0.name == "server" })?.value,
              let server = ServerAddress.normalize(raw), server.scheme?.lowercased() == "https"
        else { return nil }
        self.server = server
        let mail = items.first(where: { $0.name == "email" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        email = mail.contains("@") && mail.count <= 200 ? mail : nil
    }
}

/// QR code d'accès (1.31) : la maison et un jeton à usage unique, sans e-mail ni mot de passe.
/// Deux formes : l'adresse du QR code (https://…/#/rejoindre?jeton=…), lue par le scanner de l'appli,
/// et neohome://join?server=…&token=… (bouton « Ouvrir dans l'appli » de la page Rejoindre).
struct JoinLink: Equatable {
    var server: URL
    var token: String

    init?(url: URL) {
        if url.scheme?.lowercased() == "neohome" {
            guard url.host?.lowercased() == "join",
                  let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
                  let raw = items.first(where: { $0.name == "server" })?.value,
                  let token = items.first(where: { $0.name == "token" })?.value
            else { return nil }
            self.init(server: raw, token: token)
            return
        }
        self.init(text: url.absoluteString)
    }

    /// Texte lu dans un QR code : l'adresse de la page « Rejoindre » d'une maison.
    init?(text: String) {
        let raw = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if raw.lowercased().hasPrefix("neohome://"), let url = URL(string: raw) {
            self.init(url: url)
            return
        }
        guard let hash = raw.range(of: "#/rejoindre?") else { return nil }
        let server = String(raw[..<hash.lowerBound])
        let query = URLComponents(string: "x://y?" + String(raw[hash.upperBound...]))?.queryItems
        guard let token = query?.first(where: { $0.name == "jeton" })?.value else { return nil }
        self.init(server: server, token: token)
    }

    private init?(server raw: String, token: String) {
        let token = token.trimmingCharacters(in: .whitespacesAndNewlines)
        guard (10...200).contains(token.count),
              let server = ServerAddress.normalize(raw), server.scheme?.lowercased() == "https"
        else { return nil }
        self.server = server
        self.token = token
    }
}

/// Client du vrai serveur. La session est le cookie posé par /api/auth/login,
/// gardé par iOS dans HTTPCookieStorage.shared (il survit au redémarrage de l'app).
extension NeoHomeAPI {
    func registerPush(token: String, environment: String) async throws {}
    func lightExtras(_ id: String) async throws -> LightExtras { LightExtras.none }
    func setLightExtra(_ id: String, _ body: JSONValue) async throws -> LightExtras { LightExtras.none }
    func cameraInfo(_ id: String) async throws -> CameraInfo { CameraInfo() }
    func cameraFrame(_ id: String, local: Bool) async throws -> Data { Data() }
    func cameraMove(_ id: String, direction: String, seq: Int) async throws {}
    func cameraStep(_ id: String, direction: String, seq: Int, ms: Int) async throws {}
    func saveLayout(floors: [String], rooms: [String]) async throws {}
    func addFloor(_ name: String) async throws {}
    func deleteFloor(_ name: String) async throws {}
    func addRoom(name: String, floor: String?) async throws {}
    func moveRoom(_ id: String, floor: String?) async throws {}
    func cameraSet(_ id: String, key: String, value: JSONValue) async throws -> CameraInfo { CameraInfo() }
    func testPush() async throws -> Int { 0 }
    func tvPhotos() async throws -> TVPhotoAlbum { TVPhotoAlbum(photos: [], settings: SlideshowSettings()) }
    func tvPhotoData(_ id: String) async throws -> Data { Data() }
    func uploadTVPhoto(_ jpeg: Data) async throws {}
    func deleteTVPhoto(_ id: String) async throws {}
    func saveSlideshow(_ settings: SlideshowSettings) async throws -> SlideshowSettings { settings }
    func updateAutomation(_ id: String, _ draft: JSONValue) async throws {}
    func deleteAutomation(_ id: String) async throws {}
    func addStart(link: String?, zigbeeNetwork: String?) async throws -> AddState { try await addStart(link: link) }
    func zigbeeNetworks() async throws -> [ZigbeeNetworkInfo] { [] }
    func deviceAdvanced(_ id: String) async throws -> AdvancedInfo { AdvancedInfo.demo(id) }
    /// Sans serveur (démo, tests) : pas de flux, l'app relit à intervalle régulier.
    func liveEvents() -> AsyncThrowingStream<LiveEvent, Error> {
        AsyncThrowingStream { $0.finish() }
    }
}

/// Une photo du diaporama de la box.
struct TVPhoto: Decodable, Identifiable, Hashable {
    let id: String
    let at: Double
    let by: String?
    let bytes: Int
}

/// Réglages du diaporama : actif, secondes par photo, ordre au hasard.
struct SlideshowSettings: Codable, Equatable {
    var enabled: Bool = true
    var interval: Int = 20
    var shuffle: Bool = true
}

struct TVPhotoAlbum: Decodable {
    let photos: [TVPhoto]
    let settings: SlideshowSettings
}

private struct PushTestResult: Decodable {
    let sent: Int
}

private struct PushRegistration: Encodable {
    let token: String
    let environment: String
    let label: String
}

final class LiveAPI: NeoHomeAPI {
    let baseURL: URL
    private let session: URLSession
    /// Le flux en direct reste ouvert : il lui faut plus de patience entre deux nouvelles.
    private let streamSession: URLSession
    private let decoder = JSONDecoder()
    private let encoder = JSONEncoder()

    init(baseURL: URL) {
        self.baseURL = baseURL
        let config = URLSessionConfiguration.default
        config.httpCookieStorage = HTTPCookieStorage.shared
        config.httpCookieAcceptPolicy = .always
        config.httpShouldSetCookies = true
        config.timeoutIntervalForRequest = 15
        config.waitsForConnectivity = false
        self.session = URLSession(configuration: config)
        let streaming = URLSessionConfiguration.default
        streaming.httpCookieStorage = HTTPCookieStorage.shared
        streaming.httpCookieAcceptPolicy = .always
        streaming.httpShouldSetCookies = true
        streaming.timeoutIntervalForRequest = 75
        streaming.waitsForConnectivity = false
        self.streamSession = URLSession(configuration: streaming)
    }

    var serverLabel: String { baseURL.host ?? baseURL.absoluteString }

    // MARK: Transport

    private func url(_ path: String) -> URL {
        URL(string: baseURL.absoluteString + path) ?? baseURL
    }

    private func send(_ method: String, _ path: String, body: Data? = nil, contentType: String = "application/json") async throws -> Data {
        var request = URLRequest(url: url(path))
        request.httpMethod = method
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        if let body {
            request.httpBody = body
            request.setValue(contentType, forHTTPHeaderField: "Content-Type")
        }
        if contentType.hasPrefix("image/") { request.timeoutInterval = 120 }
        let result: (Data, URLResponse)
        do {
            result = try await session.data(for: request)
        } catch let error as URLError {
            if error.code == .appTransportSecurityRequiresSecureConnection { throw APIError.insecure }
            if error.code == .cancelled { throw error }
            throw APIError.offline
        }
        let data = result.0
        let response = result.1
        guard let http = response as? HTTPURLResponse else { throw APIError.notNeoHome }
        if (200..<300).contains(http.statusCode) { return data }
        let serverMessage = (try? decoder.decode(ServerError.self, from: L10n.localize(data)))?.error
        if http.statusCode == 401 { throw APIError.unauthorized(serverMessage ?? "") }
        // 1.27 — le relais Neovation refuse l'accès hors de la maison : un message neutre, toujours le même,
        // sans prix ni lien, quel que soit le texte reçu (règle 3.1.3 de l'App Store).
        if http.statusCode == 402 { throw APIError.remoteOff }
        if let serverMessage { throw APIError.server(status: http.statusCode, message: serverMessage) }
        if http.statusCode == 404 || http.statusCode == 405 { throw APIError.notNeoHome }
        if http.statusCode >= 500 { throw APIError.server(status: http.statusCode, message: tr("Le serveur NeoHome a un souci (erreur \(http.statusCode)). Réessaie dans un instant.")) }
        throw APIError.server(status: http.statusCode, message: tr("Erreur \(http.statusCode)"))
    }

    private func decode<T: Decodable>(_ type: T.Type, _ data: Data) throws -> T {
        do {
            return try decoder.decode(type, from: L10n.localize(data))
        } catch {
            throw APIError.notNeoHome
        }
    }

    private func get<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        try decode(type, try await send("GET", path))
    }

    /// Lecture gardée sur le téléphone (accueil, chauffage, appareils) pour le prochain lancement.
    private func getKeeping<T: Decodable>(_ path: String, as type: T.Type, snapshot: String) async throws -> T {
        let data = try await send("GET", path)
        let value = try decode(type, data)
        SnapshotCache.save(snapshot, data)
        return value
    }

    func liveEvents() -> AsyncThrowingStream<LiveEvent, Error> {
        var request = URLRequest(url: url("/api/stream"))
        request.setValue("text/event-stream", forHTTPHeaderField: "Accept")
        request.timeoutInterval = 75
        let streamRequest = request
        let session = streamSession
        return AsyncThrowingStream { continuation in
            let task = Task {
                do {
                    let (bytes, response) = try await session.bytes(for: streamRequest)
                    guard let http = response as? HTTPURLResponse, http.statusCode == 200 else {
                        throw APIError.offline
                    }
                    continuation.yield(.connected)
                    var parser = LiveEventParser()
                    for try await line in bytes.lines {
                        if let event = parser.feed(line) { continuation.yield(event) }
                    }
                    continuation.finish()
                } catch {
                    continuation.finish(throwing: error)
                }
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }

    private func delete<T: Decodable>(_ path: String, as type: T.Type) async throws -> T {
        try decode(type, try await send("DELETE", path))
    }

    private func jsonBody<B: Encodable>(_ body: B) throws -> Data {
        try encoder.encode(body)
    }

    private func pathComponent(_ id: String) -> String {
        id.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? id
    }

    // MARK: NeoHomeAPI

    func authStatus() async throws -> AuthInfo {
        try await get("/api/auth", as: AuthInfo.self)
    }

    func login(email: String, password: String) async throws {
        let body = try jsonBody(LoginRequest(email: email, password: password))
        do {
            _ = try await send("POST", "/api/auth/login", body: body)
        } catch APIError.unauthorized(let message) {
            // Ici un 401 veut dire « mauvais identifiants », pas « session expirée ».
            throw APIError.server(status: 401, message: message.isEmpty ? tr("Email ou mot de passe incorrect") : message)
        }
    }

    /// « Mot de passe oublié ? » : la maison envoie un lien d'une heure si elle sait envoyer des e-mails.
    /// Même réponse que l'adresse ait un compte ou non ; renvoie si un e-mail a pu partir.
    func forgotPassword(email: String) async throws -> Bool {
        func ask(_ fields: [String: String]) async throws -> Data {
            try await send("POST", "/api/auth/forgot", body: try JSONSerialization.data(withJSONObject: fields))
        }
        let data: Data
        do {
            data = try await ask(["email": email, "langue": L10n.lang])
        } catch APIError.server(status: 400, _) {
            // Maison pas encore à jour : elle refuse une langue qu'elle ne connaît pas (l'espagnol). Sans langue, elle répond.
            data = try await ask(["email": email])
        }
        let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        return json?["envoi"] as? Bool ?? false
    }

    /// QR code d'accès : le jeton (une seule fois) devient une session longue (cookie).
    func join(token: String) async throws {
        let body = try JSONSerialization.data(withJSONObject: ["token": token])
        do {
            _ = try await send("POST", "/api/auth/join", body: body)
        } catch APIError.unauthorized(let message) {
            throw APIError.server(status: 401, message: message.isEmpty ? tr("Ce QR code n'est plus valable.") : message)
        }
    }

    func logout() async {
        _ = try? await send("POST", "/api/auth/logout", body: Data("{}".utf8))
        // Par le relais, plusieurs maisons partagent le même hôte : on ne retire que les cookies de celle-ci.
        let prefix = ServerAddress.relayHouse(baseURL).map { "nh_\($0)_" }
        if let cookies = HTTPCookieStorage.shared.cookies(for: baseURL) {
            for cookie in cookies where prefix == nil || cookie.name.hasPrefix(prefix!) {
                HTTPCookieStorage.shared.deleteCookie(cookie)
            }
        }
    }

    func home() async throws -> HomeData {
        try await getKeeping("/api/home", as: HomeData.self, snapshot: SnapshotCache.home)
    }

    func guestHome() async throws -> GuestHomeData {
        try await getKeeping("/api/home", as: GuestHomeData.self, snapshot: SnapshotCache.guestHome)
    }

    func heating() async throws -> HeatingOverview {
        try await getKeeping("/api/heating", as: HeatingOverview.self, snapshot: SnapshotCache.heating)
    }

    func roomView(_ roomId: String) async throws -> RoomHeatingView {
        try await get("/api/heating/rooms/\(pathComponent(roomId))", as: RoomHeatingView.self)
    }

    func setHouseMode(_ request: HouseModeRequest) async throws -> HouseModeState {
        let data = try await send("PUT", "/api/heating/mode", body: try jsonBody(request))
        return try decode(HouseModeState.self, data)
    }

    func setOverride(room: String, _ request: OverrideRequest) async throws -> RoomHeatingView {
        let data = try await send("POST", "/api/heating/rooms/\(pathComponent(room))/override", body: try jsonBody(request))
        return try decode(RoomHeatingView.self, data)
    }

    func clearOverride(room: String) async throws -> RoomHeatingView {
        let data = try await send("DELETE", "/api/heating/rooms/\(pathComponent(room))/override")
        return try decode(RoomHeatingView.self, data)
    }

    func notifications() async throws -> [NeoNotification] {
        try await get("/api/notifications", as: [NeoNotification].self)
    }

    func markNotificationsRead() async throws {
        _ = try await send("POST", "/api/notifications/read", body: Data("{}".utf8))
    }

    func clearNotifications() async throws -> Int {
        let result = try await delete("/api/notifications", as: RemovedCount.self)
        return Int(result.removed)
    }

    // MARK: 1.1

    var webBase: URL { baseURL }

    func registerPush(token: String, environment: String) async throws {
        _ = try await send("POST", "/api/push/apns", body: try jsonBody(PushRegistration(token: token, environment: environment, label: tr("iPhone (appli)"))))
    }

    func testPush() async throws -> Int {
        let data = try await send("POST", "/api/push/test", body: Data("{}".utf8))
        return try decoder.decode(PushTestResult.self, from: data).sent
    }

    func tvPhotos() async throws -> TVPhotoAlbum {
        try decode(TVPhotoAlbum.self, try await send("GET", "/api/photos"))
    }

    func tvPhotoData(_ id: String) async throws -> Data {
        try await send("GET", "/api/photos/\(pathComponent(id))")
    }

    func uploadTVPhoto(_ jpeg: Data) async throws {
        _ = try await send("POST", "/api/photos", body: jpeg, contentType: "image/jpeg")
    }

    func deleteTVPhoto(_ id: String) async throws {
        _ = try await send("DELETE", "/api/photos/\(pathComponent(id))")
    }

    func saveSlideshow(_ settings: SlideshowSettings) async throws -> SlideshowSettings {
        try decode(SlideshowSettings.self, try await send("PUT", "/api/photos/settings", body: try jsonBody(settings)))
    }

    private func post<B: Encodable, T: Decodable>(_ path: String, _ body: B, as type: T.Type) async throws -> T {
        try decode(type, try await send("POST", path, body: try jsonBody(body)))
    }

    private func emptyPost(_ path: String) async throws -> Data {
        try await send("POST", path, body: Data("{}".utf8))
    }

    // MARK: Ajouter un appareil, catalogue (1.9)

    func addState() async throws -> AddState {
        try await get("/api/add", as: AddState.self)
    }

    func addStart(link: String?) async throws -> AddState {
        try await post("/api/add/start", AddStartBody(protocolName: link), as: AddState.self)
    }

    func addStart(link: String?, zigbeeNetwork: String?) async throws -> AddState {
        try await post("/api/add/start", AddStartBody(protocolName: link, zigbeeNetwork: zigbeeNetwork), as: AddState.self)
    }

    func zigbeeNetworks() async throws -> [ZigbeeNetworkInfo] {
        try await get("/api/zigbee", as: ZigbeeOverview.self).networks
    }

    func deviceAdvanced(_ id: String) async throws -> AdvancedInfo {
        try await get("/api/devices/\(CatalogQuery.escape(id))/advanced", as: AdvancedInfo.self)
    }

    func addStop() async throws -> AddState {
        try decode(AddState.self, try await emptyPost("/api/add/stop"))
    }

    func addPin(_ pin: String) async throws -> AddState {
        try await post("/api/add/pin", AddPinBody(pin: pin), as: AddState.self)
    }

    func addMatter(code: String) async throws -> AddState {
        try await post("/api/add/matter", AddMatterBody(code: code), as: AddState.self)
    }

    func addAdopt(_ request: AdoptRequest) async throws -> NeoDevice {
        try await post("/api/add/adopt", request, as: NeoDevice.self)
    }

    func catalog(_ query: CatalogQuery) async throws -> CatalogPage {
        try await get("/api/catalog?\(query.queryString)", as: CatalogPage.self)
    }

    func catalogFacets() async throws -> CatalogFacets {
        try await get("/api/catalog/facets", as: CatalogFacets.self)
    }

    func catalogItem(_ id: String) async throws -> CatalogDetail {
        try await get("/api/catalog/item?id=\(CatalogQuery.escape(id))", as: CatalogDetail.self)
    }

    func savePresets(_ temps: PresetTemps) async throws {
        _ = try await send("PUT", "/api/heating/presets", body: try jsonBody(temps))
    }

    func assignProgram(room: String, programId: String?) async throws {
        _ = try await send("PUT", "/api/heating/rooms/\(pathComponent(room))", body: try jsonBody(AssignBody(programId: programId)))
    }

    func saveProgram(id: String?, _ body: ProgramBody) async throws {
        if let id {
            _ = try await send("PUT", "/api/heating/programs/\(pathComponent(id))", body: try jsonBody(body))
        } else {
            _ = try await send("POST", "/api/heating/programs", body: try jsonBody(body))
        }
    }

    func deleteProgram(_ id: String) async throws {
        _ = try await send("DELETE", "/api/heating/programs/\(pathComponent(id))")
    }

    func sensorConfig(room: String) async throws -> SensorConfig {
        try await get("/api/heating/rooms/\(pathComponent(room))/sensor", as: SensorConfig.self)
    }

    func saveSensor(room: String, _ settings: SensorSettings) async throws -> RoomHeatingView {
        let data = try await send("PUT", "/api/heating/rooms/\(pathComponent(room))/sensor", body: try jsonBody(settings))
        return try decode(RoomHeatingView.self, data)
    }

    func roomDetail(_ roomId: String, range: HistoryRange) async throws -> RoomDetail {
        try await get("/api/rooms/\(pathComponent(roomId))/detail?range=\(range.rawValue)", as: RoomDetail.self)
    }

    func devices() async throws -> [NeoDevice] {
        try await getKeeping("/api/devices", as: [NeoDevice].self, snapshot: SnapshotCache.devices)
    }

    func deviceHistory(_ id: String, key: String, range: HistoryRange) async throws -> [ChartPoint] {
        let k = key.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? key
        return try await get("/api/devices/\(pathComponent(id))/history?key=\(k)&range=\(range.rawValue)", as: DeviceHistory.self).points
    }

    func coverMoves(_ id: String, days: Int) async throws -> CoverMoves {
        try await get("/api/devices/\(pathComponent(id))/moves?range=\(days >= 30 ? "30d" : "7d")", as: CoverMoves.self)
    }

    func command(device: String, _ command: DeviceCommand) async throws {
        _ = try await send("POST", "/api/devices/\(pathComponent(device))/command", body: try jsonBody(command))
    }

    func refreshDevice(_ id: String) async throws -> RefreshResult {
        try decode(RefreshResult.self, try await emptyPost("/api/devices/\(pathComponent(id))/refresh"))
    }

    func lightExtras(_ id: String) async throws -> LightExtras {
        try await get("/api/devices/\(pathComponent(id))/light", as: LightExtras.self)
    }

    func setLightExtra(_ id: String, _ body: JSONValue) async throws -> LightExtras {
        try await post("/api/devices/\(pathComponent(id))/light", body, as: LightExtras.self)
    }

    func cameraInfo(_ id: String) async throws -> CameraInfo {
        try await get("/api/devices/\(pathComponent(id))/camera", as: CameraInfo.self)
    }

    func cameraFrame(_ id: String, local: Bool) async throws -> Data {
        try await send("GET", local ? "/api/devices/\(pathComponent(id))/camera/frame" : "/api/cameras/\(pathComponent(id))/snapshot")
    }

    func cameraMove(_ id: String, direction: String, seq: Int) async throws {
        _ = try await send("POST", "/api/devices/\(pathComponent(id))/camera/move", body: try jsonBody(CameraMoveBody(direction: direction, seq: seq)))
    }

    func cameraStep(_ id: String, direction: String, seq: Int, ms: Int) async throws {
        _ = try await send("POST", "/api/devices/\(pathComponent(id))/camera/move", body: try jsonBody(CameraMoveBody(direction: direction, seq: seq, ms: ms)))
    }

    func cameraSet(_ id: String, key: String, value: JSONValue) async throws -> CameraInfo {
        try await post("/api/devices/\(pathComponent(id))/camera/settings", CameraSetBody(key: key, value: value), as: CameraInfo.self)
    }

    // MARK: Niveaux et rangement (1.18)

    func saveLayout(floors: [String], rooms: [String]) async throws {
        _ = try await send("PUT", "/api/layout", body: try jsonBody(LayoutBody(floors: floors, rooms: rooms)))
    }

    func addFloor(_ name: String) async throws {
        _ = try await send("POST", "/api/floors", body: try jsonBody(FloorBody(name: name)))
    }

    func deleteFloor(_ name: String) async throws {
        _ = try await send("DELETE", "/api/floors/\(pathComponent(name))")
    }

    func addRoom(name: String, floor: String?) async throws {
        _ = try await send("POST", "/api/rooms", body: try jsonBody(NewRoomBody(name: name, floor: floor)))
    }

    func moveRoom(_ id: String, floor: String?) async throws {
        _ = try await send("PATCH", "/api/rooms/\(pathComponent(id))", body: try jsonBody(RoomFloorBody(floor: floor ?? "")))
    }

    func ping(node: Int) async throws -> PingResult {
        try decode(PingResult.self, try await emptyPost("/api/zwave/nodes/\(node)/ping"))
    }

    func boiler() async throws -> BoilerReport {
        try await get("/api/boiler", as: BoilerReport.self)
    }

    func saveBoilerAlert(_ alert: BoilerAlert) async throws {
        _ = try await send("PUT", "/api/boiler/alert", body: try jsonBody(alert))
    }

    func relief() async throws -> ReliefStatus {
        try await get("/api/heating/relief", as: ReliefStatus.self)
    }

    func saveRelief(deviceId: String?) async throws -> ReliefStatus {
        try decode(ReliefStatus.self, try await send("PUT", "/api/heating/relief", body: try jsonBody(ReliefBody(deviceId: deviceId))))
    }

    func linky() async throws -> LinkySummary {
        try await get("/api/linky", as: LinkySummary.self)
    }

    func tariffs() async throws -> TariffSimulation {
        try await get("/api/tariffs", as: TariffSimulation.self)
    }

    func weather() async throws -> WeatherReport {
        try await get("/api/weather", as: WeatherReport.self)
    }

    func viessmann() async throws -> ViessmannLink {
        try await get("/api/viessmann", as: ViessmannLink.self)
    }

    func viessmannSet(key: String, value: Double) async throws {
        _ = try await post("/api/viessmann/set", ViessmannSetBody(key: key, value: value), as: JSONValue.self)
    }

    func fuel() async throws -> FuelReport {
        try await get("/api/fuel", as: FuelReport.self)
    }

    func addFuelReading(_ request: FuelReadingRequest) async throws -> FuelReport {
        try await post("/api/fuel/readings", request, as: FuelReport.self)
    }

    func deleteFuelReading(_ id: String) async throws -> FuelReport {
        try decode(FuelReport.self, try await send("DELETE", "/api/fuel/readings/\(pathComponent(id))"))
    }

    func saveFuelSettings(_ settings: FuelSettings) async throws -> FuelReport {
        try decode(FuelReport.self, try await send("PUT", "/api/fuel/settings", body: try jsonBody(settings)))
    }

    func health() async throws -> HealthReport {
        try await get("/api/health/report", as: HealthReport.self)
    }

    func activity(days: Int) async throws -> [ActivityItem] {
        try await get("/api/activity?days=\(days)", as: [ActivityItem].self)
    }

    func automations() async throws -> [Automation] {
        try await get("/api/automations", as: [Automation].self)
    }

    func automationRuns() async throws -> [AutomationRun] {
        try await get("/api/automations/runs", as: [AutomationRun].self)
    }

    func automationCatalog() async throws -> AutomationCatalog {
        try await get("/api/automations/catalog", as: AutomationCatalog.self)
    }

    func setAutomation(_ id: String, enabled: Bool) async throws {
        _ = try await send("POST", "/api/automations/\(pathComponent(id))/enabled", body: try jsonBody(EnabledBody(enabled: enabled)))
    }

    func runAutomation(_ id: String) async throws -> RunResult {
        try decode(RunResult.self, try await emptyPost("/api/automations/\(pathComponent(id))/run"))
    }

    func createAutomation(_ draft: JSONValue) async throws -> CreatedAutomation {
        try await post("/api/automations", draft, as: CreatedAutomation.self)
    }

    func updateAutomation(_ id: String, _ draft: JSONValue) async throws {
        _ = try await send("PUT", "/api/automations/\(pathComponent(id))", body: try jsonBody(draft))
    }

    func deleteAutomation(_ id: String) async throws {
        _ = try await send("DELETE", "/api/automations/\(pathComponent(id))")
    }

    func applyScene(_ id: String) async throws -> SceneApplyResult {
        try decode(SceneApplyResult.self, try await emptyPost("/api/scenes/\(pathComponent(id))/apply"))
    }

    func users() async throws -> UsersResponse {
        try await get("/api/users", as: UsersResponse.self)
    }

    func invite(_ request: InviteRequest) async throws -> InviteResult {
        try await post("/api/users", request, as: InviteResult.self)
    }

    func resendInvite(_ id: String) async throws -> InviteResult {
        try decode(InviteResult.self, try await emptyPost("/api/users/\(pathComponent(id))/resend"))
    }

    func revoke(_ id: String) async throws {
        _ = try await emptyPost("/api/users/\(pathComponent(id))/revoke")
    }

    func systemUpdate() async throws -> SystemUpdateInfo {
        try await get("/api/update", as: SystemUpdateInfo.self)
    }

    func systemUpdateNotes() async throws -> SystemUpdateNotes {
        try await get("/api/update/notes?lang=\(L10n.lang)", as: SystemUpdateNotes.self)
    }

    func startSystemUpdate() async throws {
        _ = try await send("POST", "/api/update")
    }

    func setSystemUpdateMode(_ mode: String) async throws {
        _ = try await send("PUT", "/api/update/mode", body: try jsonBody(UpdateModeBody(mode: mode)))
    }

    func rename(_ name: String) async throws {
        _ = try await send("PUT", "/api/me", body: try jsonBody(NameBody(name: name)))
    }

    func changePassword(current: String, new: String) async throws {
        do {
            _ = try await send("POST", "/api/me/password", body: try jsonBody(PasswordBody(current: current, password: new)))
        } catch APIError.unauthorized(let message) {
            // Ici un 401 veut dire « mot de passe actuel incorrect », pas « session expirée ».
            throw APIError.server(status: 401, message: message.isEmpty ? tr("Mot de passe actuel incorrect") : message)
        }
    }

    func ask(_ request: AssistantRequest) async throws -> AssistantReply {
        try await post("/api/assistant", request, as: AssistantReply.self)
    }

    func runActions(_ actions: [JSONValue]) async throws -> AssistantRunResult {
        try await post("/api/assistant/run", AssistantRunBody(actions: actions), as: AssistantRunResult.self)
    }
}

/// Ce que l'app garde entre deux lancements (jamais le mot de passe : la session est un cookie).
enum SessionStore {
    private static let serverKey = "serverAddress"
    private static let emailKey = "lastEmail"
    private static let userKey = "lastUser"

    static var serverAddress: String? {
        get { UserDefaults.standard.string(forKey: serverKey) }
        set { UserDefaults.standard.set(newValue, forKey: serverKey) }
    }

    static var lastEmail: String? {
        get { UserDefaults.standard.string(forKey: emailKey) }
        set { UserDefaults.standard.set(newValue, forKey: emailKey) }
    }

    static var lastUser: AuthUser? {
        get {
            guard let data = UserDefaults.standard.data(forKey: userKey) else { return nil }
            return try? JSONDecoder().decode(AuthUser.self, from: data)
        }
        set {
            if let newValue, let data = try? JSONEncoder().encode(newValue) {
                UserDefaults.standard.set(data, forKey: userKey)
            } else {
                UserDefaults.standard.removeObject(forKey: userKey)
            }
        }
    }

    /// Client du serveur enregistré (pour les raccourcis Siri), ou nil si on ne s'est jamais connecté.
    static func savedAPI() -> LiveAPI? {
        guard let address = serverAddress, let url = ServerAddress.normalize(address) else { return nil }
        return LiveAPI(baseURL: url)
    }
}
