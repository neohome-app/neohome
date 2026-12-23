import Foundation
import Observation

/// Un petit message en haut de l'écran (« Mode Absent : toutes les pièces en Éco »).
struct Toast: Identifiable, Equatable {
    let id = UUID()
    var text: String
    var isError: Bool
}

/// ON ou OFF demandé à un appareil, pas encore confirmé par lui.
struct PendingPower: Equatable {
    var value: Bool
    var at: Date
}

/// Réaction immédiate (1.8) : l'écran montre tout de suite ce qu'on vient de demander.
enum Optimistic {
    /// Délai laissé à l'appareil pour confirmer ; passé ce délai, l'écran remontre son état réel.
    static let powerWindow: TimeInterval = 10

    static func shownPower(actual: Bool?, pending: PendingPower?, now: Date) -> Bool? {
        guard let pending, now.timeIntervalSince(pending.at) < powerWindow else { return actual }
        return pending.value
    }

    /// L'appareil a confirmé (ou le délai est passé) : on n'a plus besoin de la demande.
    static func settled(_ pending: PendingPower, actual: Bool?, now: Date) -> Bool {
        actual == pending.value || now.timeIntervalSince(pending.at) >= powerWindow
    }

    /// Temps à attendre avant de relire la maison après une nouvelle du flux : une petite pause
    /// pour grouper les valeurs, et pas plus d'une relecture toutes les `spacing` secondes.
    static func refreshDelay(sinceLast: TimeInterval?, pause: TimeInterval = 1.2, spacing: TimeInterval = 4) -> TimeInterval {
        guard let sinceLast else { return pause }
        return max(pause, spacing - sinceLast)
    }
}

/// Ce qu'a donné un ON / OFF.
enum PowerOutcome: Equatable {
    case done
    /// Appareil critique (la chaudière) : le serveur demande une confirmation.
    case needsConfirm(String)
    case failed
}

/// État de l'app : session, données de la maison, actions. Les vues ne parlent qu'à lui.
@MainActor
@Observable
final class AppModel {
    enum Phase: Equatable {
        case starting
        case login
        case ready
    }

    var phase: Phase = .starting
    private(set) var api: any NeoHomeAPI
    /// Maison de démonstration (lancement « -demo » des captures, ou bouton de l'écran de connexion).
    private(set) var isDemo: Bool
    /// Adresse et e-mail reçus par un lien neohome://connect (page /app ou QR code du site).
    var prefillServer: String?
    var prefillEmail: String?
    /// Les maisons auxquelles l'appli s'est déjà connectée (Réglages → Mes maisons, et écran de connexion).
    private(set) var houses: [SavedHouse] = HouseList.all

    var user: AuthUser?
    var home: HomeData?
    var guestHome: GuestHomeData?
    var heating: HeatingOverview?
    var roomViews: [String: RoomHeatingView] = [:]
    var notifications: [NeoNotification] = []
    var notificationsLoaded = false
    /// Appareils (écran Appareils et fiche d'un appareil).
    var devices: [NeoDevice] = []
    /// Dernière lecture complète des appareils sur le serveur (nil : valeurs gardées du dernier lancement).
    private(set) var devicesLoadedAt: Date?
    /// La liste mérite une relecture avant d'afficher la fiche d'un appareil.
    var devicesAreStale: Bool {
        guard let at = devicesLoadedAt else { return true }
        return Date().timeIntervalSince(at) > 20
    }

    /// Le serveur ne répond pas : on garde les dernières valeurs et on l'affiche.
    var offline = false
    var lastUpdate: Date?
    var toast: Toast?
    /// Une action est en cours (boutons grisés).
    var busy = false
    var loginError: String?

    /// Le flux en direct est ouvert : les changements arrivent sans attendre la relecture.
    private(set) var live = false
    /// ON / OFF demandés, pas encore confirmés par l'appareil.
    private(set) var pendingPower: [String: PendingPower] = [:]
    /// Mode de la maison demandé, en attente de la réponse du serveur.
    private(set) var pendingMode: HouseModeKind?
    /// Préréglage demandé pour une pièce, en attente de la réponse du serveur.
    private(set) var pendingPresets: [String: Preset] = [:]
    @ObservationIgnored private var liveRefresh: Task<Void, Never>?
    @ObservationIgnored private var lastLiveRefresh: Date?

    var isGuest: Bool { user?.isGuest ?? false }
    /// Comptes, réglages et radio Z-Wave : administrateur seulement (policy.ts côté serveur).
    var isAdmin: Bool { user?.scope == "admin" }

    var siteName: String {
        // Pendant qu'on passe d'une maison à l'autre, le titre est déjà celui de la maison demandée.
        home?.site?.name ?? guestHome?.site?.name ?? houses.first(where: { isCurrent($0) })?.name ?? "NeoHome"
    }

    var unreadCount: Int {
        Int(home?.notifications?.unread ?? 0)
    }

    var serverAddress: String {
        SessionStore.serverAddress ?? ServerAddress.defaultAddress
    }

    init(api: any NeoHomeAPI, isDemo: Bool) {
        self.api = api
        self.isDemo = isDemo
    }

    /// Démarrage : mode démo, session encore valable, ou écran de connexion.
    static func make() -> AppModel {
        if DemoMode.isActive {
            let demo = DemoAPI(guest: DemoMode.asGuest)
            let model = AppModel(api: demo, isDemo: true)
            model.user = demo.user
            model.phase = DemoMode.flag("-showLogin") ? .login : .ready
            return model
        }
        let api: any NeoHomeAPI = SessionStore.savedAPI() ?? LiveAPI(baseURL: URL(string: ServerAddress.defaultAddress)!)
        return AppModel(api: api, isDemo: false)
    }

    // MARK: Démo et lien d'ouverture

    /// « Découvrir avec une maison de démo » : rien n'est envoyé nulle part.
    func enterDemo() async {
        let demo = DemoAPI(guest: false)
        api = demo
        isDemo = true
        clearData()
        loginError = nil
        user = demo.user
        phase = .ready
        Haptics.success()
        await refresh()
    }

    /// Quitter la démo : retour à l'écran de connexion, avec le serveur enregistré s'il y en a un.
    func leaveDemo() {
        api = SessionStore.savedAPI() ?? LiveAPI(baseURL: URL(string: ServerAddress.defaultAddress)!)
        isDemo = false
        clearData()
        user = nil
        phase = .login
    }

    /// neohome://connect?server=https://…&email=… : remplit l'écran de connexion.
    /// neohome://join?server=…&token=… (1.31) : QR code d'accès, on entre directement dans la maison.
    func open(_ url: URL) {
        if let join = JoinLink(url: url) {
            Task { @MainActor in await self.join(join) }
            return
        }
        guard let link = ConnectLink(url: url) else { return }
        if phase == .ready, !isDemo {
            if ServerAddress.same(serverAddress, link.server.absoluteString) {
                show(tr("Tu es déjà connecté à cette maison."), isError: false)
                return
            }
            // Une autre maison : si elle est déjà connue on y passe, sinon on l'ajoute (la maison en cours reste dans la liste).
            if let known = houses.first(where: { ServerAddress.same($0.address, link.server.absoluteString) }) {
                Task { @MainActor in await switchHouse(known) }
                return
            }
        }
        if isDemo { leaveDemo() }
        prefillServer = link.server.absoluteString
        prefillEmail = link.email
        loginError = nil
        // Au démarrage, on laisse bootstrap() vérifier la session : l'écran de connexion
        // reprendra l'adresse s'il s'affiche.
        if phase != .starting { phase = .login }
    }

    private var isRunningTests: Bool {
        ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    func bootstrap() async {
        if isDemo {
            await refresh()
            return
        }
        guard phase == .starting else { return }
        if isRunningTests || SessionStore.serverAddress == nil {
            phase = .login
            return
        }
        // Appli mise à jour : la maison déjà connectée entre dans la liste des maisons.
        if houses.isEmpty, let address = SessionStore.serverAddress {
            houses = HouseList.remember(address: address, name: "", email: SessionStore.lastEmail)
        }
        // Les dernières valeurs connues tout de suite : la vérification se fait derrière.
        if let cached = SessionStore.lastUser { showSnapshot(for: cached) }
        do {
            let auth = try await api.authStatus()
            if auth.loggedIn, let user = auth.user {
                signedIn(user)
                await refresh()
            } else {
                forgetSnapshot()
                if auth.error != nil { loginError = auth.error }
                phase = .login
            }
        } catch {
            // Pas de réseau : on montre les dernières infos connues plutôt qu'un écran vide.
            if let cached = SessionStore.lastUser, (error as? APIError)?.isOffline == true {
                user = cached
                offline = true
                phase = .ready
            } else {
                forgetSnapshot()
                loginError = error.userMessage
                phase = .login
            }
        }
    }

    /// Ouvre l'app sur ce qu'elle a lu la dernière fois (s'il y a quelque chose à montrer).
    private func showSnapshot(for cached: AuthUser) {
        if cached.isGuest {
            guard let saved = SnapshotCache.value(GuestHomeData.self, SnapshotCache.guestHome) else { return }
            guestHome = saved
            lastUpdate = SnapshotCache.date(SnapshotCache.guestHome)
        } else {
            guard let saved = SnapshotCache.value(HomeData.self, SnapshotCache.home) else { return }
            home = saved
            heating = SnapshotCache.value(HeatingOverview.self, SnapshotCache.heating)
            devices = SnapshotCache.value([NeoDevice].self, SnapshotCache.devices) ?? []
            lastUpdate = SnapshotCache.date(SnapshotCache.home)
        }
        user = cached
        phase = .ready
    }

    /// La session n'est plus bonne : on retire ce qui était affiché en attendant.
    private func forgetSnapshot() {
        clearData()
        SnapshotCache.clear()
        user = nil
    }

    private func signedIn(_ user: AuthUser) {
        self.user = user
        SessionStore.lastUser = user
        loginError = nil
        phase = .ready
    }

    // MARK: Connexion

    /// QR code d'accès (1.31) : sans e-mail ni mot de passe, le jeton ouvre une session longue.
    func join(_ link: JoinLink) async {
        guard !busy else { return }
        loginError = nil
        if isDemo { leaveDemo() }
        busy = true
        defer { busy = false }
        let live = LiveAPI(baseURL: link.server)
        do {
            try await live.join(token: link.token)
            let auth = try await live.authStatus()
            guard let user = auth.user, auth.loggedIn else {
                loginError = auth.error ?? tr("La connexion n'a pas abouti. Demande un nouveau QR code.")
                phase = .login
                return
            }
            api = live
            SessionStore.serverAddress = link.server.absoluteString
            houses = HouseList.remember(address: link.server.absoluteString, name: auth.site ?? "", email: user.email)
            clearData()
            SnapshotCache.clear()
            signedIn(user)
            Haptics.success()
            await refresh()
        } catch {
            loginError = error.userMessage
            if phase != .ready { phase = .login }
            Haptics.error()
        }
    }

    func login(server: String, email: String, password: String) async {
        loginError = nil
        if isDemo {
            if let demo = api as? DemoAPI { user = demo.user }
            phase = .ready
            await refresh()
            return
        }
        guard let url = ServerAddress.normalize(server) else {
            loginError = APIError.invalidAddress.message
            return
        }
        if url.scheme?.lowercased() != "https" {
            loginError = APIError.insecure.message
            return
        }
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedEmail.isEmpty, !password.isEmpty else {
            loginError = tr("Indique ton e-mail et ton mot de passe.")
            return
        }
        busy = true
        defer { busy = false }
        let live = LiveAPI(baseURL: url)
        do {
            // D'abord : est-ce bien un serveur NeoHome ? (et déjà connecté ?)
            let before = try await live.authStatus()
            if !(before.loggedIn && before.user != nil) {
                try await live.login(email: trimmedEmail, password: password)
            }
            let auth = try await live.authStatus()
            guard let user = auth.user, auth.loggedIn else {
                loginError = auth.error ?? tr("La connexion n'a pas abouti. Réessaie.")
                return
            }
            if user.role == "tablet" {
                loginError = tr("Ce compte est une tablette murale : elle se connecte avec son lien, pas ici.")
                return
            }
            api = live
            SessionStore.serverAddress = url.absoluteString
            SessionStore.lastEmail = trimmedEmail
            houses = HouseList.remember(address: url.absoluteString, name: auth.site ?? "", email: trimmedEmail)
            clearData()
            SnapshotCache.clear()
            signedIn(user)
            Haptics.success()
            await refresh()
        } catch {
            loginError = error.userMessage
            Haptics.error()
        }
    }

    /// « Mot de passe oublié ? » : nil si la demande n'a pas pu partir (raison dans loginError),
    /// sinon true quand la maison a pu envoyer l'e-mail, false quand elle ne sait pas envoyer d'e-mails.
    func forgotPassword(server: String, email: String) async -> Bool? {
        loginError = nil
        guard let url = ServerAddress.normalize(server) else {
            loginError = APIError.invalidAddress.message
            return nil
        }
        if url.scheme?.lowercased() != "https" {
            loginError = APIError.insecure.message
            return nil
        }
        let trimmedEmail = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedEmail.isEmpty else {
            loginError = tr("Indique ton e-mail : c'est là que le lien part.")
            return nil
        }
        busy = true
        defer { busy = false }
        do {
            let sent = try await LiveAPI(baseURL: url).forgotPassword(email: trimmedEmail)
            Haptics.success()
            return sent
        } catch {
            loginError = error.userMessage
            Haptics.error()
            return nil
        }
    }

    func logout() async {
        if isDemo && !DemoMode.isActive {
            leaveDemo()
            return
        }
        await api.logout()
        SessionStore.lastUser = nil
        clearData()
        SnapshotCache.clear()
        user = nil
        phase = .login
    }

    // MARK: Plusieurs maisons

    /// Passe à une autre maison déjà connue. Sa session est gardée par iOS : le mot de passe n'est
    /// redemandé que si elle a expiré.
    func switchHouse(_ house: SavedHouse) async {
        guard !isDemo, let url = ServerAddress.normalize(house.address) else { return }
        if phase == .ready, ServerAddress.same(serverAddress, house.address) { return }
        busy = true
        defer { busy = false }
        let live = LiveAPI(baseURL: url)
        api = live
        SessionStore.serverAddress = url.absoluteString
        SessionStore.lastUser = nil
        if let email = house.email { SessionStore.lastEmail = email }
        clearData()
        SnapshotCache.clear()
        user = nil
        loginError = nil
        do {
            let auth = try await live.authStatus()
            if auth.loggedIn, let user = auth.user, user.role != "tablet" {
                if let site = auth.site, !site.isEmpty { houses = HouseList.remember(address: url.absoluteString, name: site, email: house.email) }
                signedIn(user)
                await refresh()
                return
            }
        } catch {
            loginError = error.userMessage
        }
        // Session expirée ou maison injoignable : l'écran de connexion, déjà rempli pour elle.
        prefillServer = url.absoluteString
        prefillEmail = house.email
        phase = .login
    }

    /// Ouvre l'écran de connexion pour ajouter une maison ; celle en cours reste dans la liste.
    func addHouse() {
        guard !isDemo else { return }
        loginError = nil
        prefillServer = ""
        prefillEmail = SessionStore.lastEmail
        phase = .login
    }

    /// Retire une maison de la liste (sans toucher à la maison elle-même).
    func forgetHouse(_ house: SavedHouse) {
        houses = HouseList.forget(address: house.address)
    }

    /// La maison affichée en ce moment fait-elle partie de la liste ?
    func isCurrent(_ house: SavedHouse) -> Bool {
        phase == .ready && !isDemo && ServerAddress.same(serverAddress, house.address)
    }

    private func clearData() {
        home = nil
        guestHome = nil
        heating = nil
        roomViews = [:]
        notifications = []
        notificationsLoaded = false
        devices = []
        devicesLoadedAt = nil
        offline = false
        lastUpdate = nil
        pendingPower = [:]
        pendingMode = nil
        pendingPresets = [:]
        ScreenMemo.clear()
    }

    private func sessionExpired(_ message: String) {
        clearData()
        SnapshotCache.clear()
        SessionStore.lastUser = nil
        user = nil
        loginError = message.isEmpty || message == tr("Connexion requise") ? tr("Ta session a expiré : reconnecte-toi.") : message
        phase = .login
    }

    // MARK: Lecture

    /// Relit l'accueil (et le chauffage pour la famille et l'admin).
    func refresh() async {
        guard phase == .ready else { return }
        do {
            if isGuest {
                guestHome = try await api.guestHome()
            } else {
                home = try await api.home()
                // Le planning peut manquer (vieux serveur) : l'accueil reste utilisable.
                heating = try? await api.heating()
            }
            offline = false
            lastUpdate = Date()
        } catch {
            handle(error, quiet: true)
        }
    }

    func loadRoom(_ roomId: String) async {
        guard phase == .ready, !isGuest else { return }
        do {
            roomViews[roomId] = try await api.roomView(roomId)
            offline = false
        } catch {
            handle(error, quiet: true)
        }
    }

    func loadNotifications() async {
        guard phase == .ready, !isGuest else { return }
        do {
            notifications = try await api.notifications()
            notificationsLoaded = true
            offline = false
            if notifications.contains(where: { $0.read != true }) {
                try? await api.markNotificationsRead()
                if let fresh = try? await api.home() { home = fresh }
            }
        } catch {
            handle(error, quiet: true)
        }
    }

    /// Corbeille : efface toutes les alertes (définitif), puis relit l'accueil pour le badge.
    func clearNotifications() async {
        busy = true
        do {
            let removed = try await api.clearNotifications()
            busy = false
            notifications = []
            notificationsLoaded = true
            show(tr("\(removed) alerte\(removed > 1 ? "s" : "") effacée\(removed > 1 ? "s" : "")"), isError: false)
            Haptics.success()
            await refresh()
        } catch {
            busy = false
            Haptics.error()
            handle(error, quiet: false)
        }
    }

    /// Boucle de rafraîchissement, tant que l'app est au premier plan : toutes les 15 s, ou
    /// une fois par minute par sécurité quand le flux en direct fait déjà le travail.
    func pollWhileActive() async {
        while !Task.isCancelled {
            await refresh()
            try? await Task.sleep(nanoseconds: live ? 60_000_000_000 : 15_000_000_000)
        }
    }

    // MARK: En direct (1.8)

    /// Écoute ce qui change dans la maison tant que l'app est au premier plan. Si le flux se
    /// coupe, on réessaie (de plus en plus espacé) ; la relecture régulière continue de toute façon.
    func listenWhileActive() async {
        guard !isDemo, !isGuest else { return }
        var wait: UInt64 = 2
        while !Task.isCancelled {
            do {
                for try await event in api.liveEvents() {
                    wait = 2
                    received(event)
                }
            } catch {
                // Coupure du flux : rien à montrer, on retente.
            }
            live = false
            if Task.isCancelled { break }
            try? await Task.sleep(nanoseconds: wait * 1_000_000_000)
            wait = min(wait * 2, 30)
        }
        live = false
        liveRefresh?.cancel()
        liveRefresh = nil
    }

    private func received(_ event: LiveEvent) {
        switch event {
        case .connected:
            live = true
        case .reading(let reading):
            apply(reading)
            scheduleLiveRefresh()
        case .other(let name):
            if name == "notification" { scheduleLiveRefresh() }
        }
    }

    /// Reporte tout de suite la nouvelle valeur sur l'appareil (écran Appareils et sa fiche).
    func apply(_ reading: LiveReading) {
        if reading.key == "on", let pending = pendingPower[reading.deviceId],
           Optimistic.settled(pending, actual: reading.value.bool, now: Date()) {
            pendingPower[reading.deviceId] = nil
        }
        guard let index = devices.firstIndex(where: { $0.id == reading.deviceId }) else { return }
        if reading.key == "nodeStatus" {
            if let status = reading.value.string { devices[index].status = status }
            return
        }
        var readings = devices[index].readings ?? [:]
        readings[reading.key] = reading.value
        devices[index].readings = readings
        if let time = reading.time {
            var times = devices[index].readingsAt ?? [:]
            times[reading.key] = time
            devices[index].readingsAt = times
            devices[index].lastSeen = max(devices[index].lastSeen ?? 0, time)
        }
    }

    private func scheduleLiveRefresh() {
        guard liveRefresh == nil else { return }
        let delay = Optimistic.refreshDelay(sinceLast: lastLiveRefresh.map { Date().timeIntervalSince($0) })
        liveRefresh = Task { @MainActor in
            try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
            self.liveRefresh = nil
            if Task.isCancelled { return }
            self.lastLiveRefresh = Date()
            await self.refresh()
        }
    }

    // MARK: Actions

    func setMode(_ kind: HouseModeKind) async {
        let message: String
        switch kind {
        case .home: message = tr("Mode Présent : chaque pièce reprend son planning")
        case .away: message = tr("Mode Absent : toutes les pièces en Éco")
        case .frost: message = tr("Mode Hors-gel : toute la maison protégée du gel")
        }
        // Le bouton change tout de suite ; si le serveur refuse, il revient à sa place.
        guard pendingMode == nil else { return }
        pendingMode = kind
        do {
            let state = try await api.setHouseMode(HouseModeRequest(mode: kind.rawValue, arrival: nil, preheatMinutes: nil))
            heating?.mode = state
            pendingMode = nil
            show(message, isError: false)
            Haptics.success()
            await refresh()
        } catch {
            pendingMode = nil
            Haptics.error()
            handle(error, quiet: false)
        }
    }

    /// Mode à montrer : celui qu'on vient de demander, sinon celui de la maison.
    func shownMode(_ current: HouseModeKind) -> HouseModeKind {
        pendingMode ?? current
    }

    /// Arrivée prévue : la maison reste en Hors-gel (ou Absent) jusqu'au préchauffage.
    func planArrival(at date: Date, waitingIn kind: HouseModeKind, preheatHours: Double) async {
        guard date > Date() else {
            show(tr("L'heure d'arrivée est déjà passée"), isError: true)
            Haptics.error()
            return
        }
        let minutes = Int((preheatHours * 60).rounded())
        let request = HouseModeRequest(mode: kind == .away ? "away" : "frost", arrival: Fmt.ms(date), preheatMinutes: minutes)
        await perform(tr("Arrivée prévue \(Fmt.when(date)) : préchauffage \(Fmt.number(preheatHours, compact: true)) h avant")) {
            _ = try await self.api.setHouseMode(request)
        }
    }

    /// Annule l'arrivée prévue : la maison reste dans son mode d'attente, la durée de préchauffage est gardée.
    func cancelArrival(_ current: HouseModeState) async {
        let request = HouseModeRequest(mode: current.mode, arrival: nil, preheatMinutes: current.preheatMinutes.map { Int($0.rounded()) })
        await perform(tr("Arrivée annulée : la maison reste en \(current.kind.label)")) {
            _ = try await self.api.setHouseMode(request)
        }
    }

    func applyOverride(room: String, _ request: OverrideRequest, message: String) async {
        await perform(message, blocking: false) {
            let view = try await self.api.setOverride(room: room, request)
            self.roomViews[room] = view
        }
    }

    /// Confort, Éco… : le bouton s'allume tout de suite, et revient en arrière si l'envoi échoue.
    func applyPreset(room: String, _ preset: Preset) async {
        pendingPresets[room] = preset
        await perform(tr("\(preset.label) jusqu'au prochain créneau"), blocking: false) {
            let view = try await self.api.setOverride(room: room, .preset(preset))
            self.roomViews[room] = view
        }
        if pendingPresets[room] == preset { pendingPresets[room] = nil }
    }

    func backToProgram(room: String) async {
        await perform(tr("Retour au programme"), blocking: false) {
            let view = try await self.api.clearOverride(room: room)
            self.roomViews[room] = view
        }
    }

    /// État à montrer pour une prise ou un interrupteur : ce qu'on vient de demander tant que
    /// l'appareil ne l'a pas confirmé.
    func shownPower(_ deviceId: String, actual: Bool?) -> Bool? {
        Optimistic.shownPower(actual: actual, pending: pendingPower[deviceId], now: Date())
    }

    /// Allume ou coupe : l'écran change tout de suite, et revient en arrière si l'envoi échoue.
    func switchPower(device id: String, on value: Bool, confirm: Bool) async -> PowerOutcome {
        let mark = PendingPower(value: value, at: Date())
        pendingPower[id] = mark
        do {
            try await api.command(device: id, DeviceCommand(action: "power", value: .bool(value), confirm: confirm ? true : nil))
            Haptics.success()
            // L'appareil confirme juste après : on relit, puis on rend la main à son état réel.
            Task { @MainActor in
                try? await Task.sleep(nanoseconds: UInt64(Optimistic.powerWindow * 1_000_000_000))
                if self.pendingPower[id] == mark { self.pendingPower[id] = nil }
            }
            if !devices.isEmpty { await loadDevices(quiet: true) }
            await refresh()
            return .done
        } catch let APIError.server(status, message) where status == 428 {
            if pendingPower[id] == mark { pendingPower[id] = nil }
            return .needsConfirm(message)
        } catch {
            if pendingPower[id] == mark { pendingPower[id] = nil }
            Haptics.error()
            handle(error, quiet: false)
            return .failed
        }
    }

    /// Porte de garage : une impulsion (le serveur exige la confirmation que la voie est libre).
    /// Rend `true` si l'impulsion est partie (la carte anime alors la porte).
    func pulseGate(device id: String) async -> Bool {
        do {
            try await api.command(device: id, DeviceCommand(action: "pulse", value: .bool(true), confirm: true))
            Haptics.success()
            return true
        } catch {
            Haptics.error()
            handle(error, quiet: false)
            return false
        }
    }

    /// 1.26 — Volet : vers une ouverture (0 = fermé, 100 = grand ouvert), ou arrêt en route.
    /// Rend `true` si l'ordre est parti.
    func moveCover(device id: String, to position: Int? = nil, stop: Bool = false) async -> Bool {
        let value: JSONValue = stop ? .object(["stop": .bool(true)]) : .object(["position": .number(Double(min(100, max(0, position ?? 0))))])
        do {
            try await api.command(device: id, DeviceCommand(action: "cover", value: value))
            Haptics.tap()
            return true
        } catch {
            Haptics.error()
            handle(error, quiet: false)
            return false
        }
    }

    /// Lance une action, montre le résultat, vibre, puis relit la maison.
    /// `blocking` grise les boutons pendant l'envoi ; sans lui, l'écran reste utilisable.
    private func perform(_ success: String, blocking: Bool = true, _ action: @escaping @MainActor () async throws -> Void) async {
        if blocking { busy = true }
        do {
            try await action()
            if blocking { busy = false }
            show(success, isError: false)
            Haptics.success()
            await refresh()
        } catch {
            if blocking { busy = false }
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return }
            Haptics.error()
            handle(error, quiet: false)
        }
    }

    private func handle(_ error: Error, quiet: Bool) {
        if let api = error as? APIError {
            switch api {
            case .unauthorized(let message):
                sessionExpired(message)
                return
            case .offline:
                offline = true
                if !quiet { show(api.message, isError: true) }
                return
            default:
                break
            }
        }
        if error is CancellationError { return }
        if (error as? URLError)?.code == .cancelled { return }
        if !quiet || (home == nil && guestHome == nil) {
            show(error.userMessage, isError: true)
        }
    }

    // MARK: Écrans de la 1.1

    /// Lit les données d'un écran. nil si ça n'a pas marché : bandeau hors ligne, retour à la
    /// connexion si la session a expiré, sinon un message (sauf `quiet`, pour les relectures).
    func load<T>(quiet: Bool = false, _ read: () async throws -> T) async -> T? {
        guard phase == .ready else { return nil }
        do {
            let value = try await read()
            offline = false
            return value
        } catch {
            handle(error, quiet: quiet)
            return nil
        }
    }

    /// Une action d'un écran : message de réussite (s'il y en a un), vibration, puis relecture
    /// de la maison. Renvoie false si elle a échoué (le message d'erreur est déjà affiché).
    @discardableResult
    func act(_ success: String?, _ action: @escaping @MainActor () async throws -> Void) async -> Bool {
        busy = true
        do {
            try await action()
            busy = false
            if let success { show(success, isError: false) }
            Haptics.success()
            await refresh()
            return true
        } catch {
            busy = false
            Haptics.error()
            handle(error, quiet: false)
            return false
        }
    }

    /// Montre une erreur survenue dans un écran (session expirée, hors ligne, refus du serveur).
    func report(_ error: Error) {
        Haptics.error()
        handle(error, quiet: false)
    }

    func loadDevices(quiet: Bool = false) async {
        if let list = await load(quiet: quiet, { try await api.devices() }) {
            devices = list
            devicesLoadedAt = Date()
            // Ce que les appareils ont confirmé n'a plus besoin d'être « en attente ».
            let now = Date()
            for (id, pending) in pendingPower {
                let actual = list.first(where: { $0.id == id })?.flag("on")
                if Optimistic.settled(pending, actual: actual, now: now) { pendingPower[id] = nil }
            }
        }
    }

    func device(_ id: String) -> NeoDevice? {
        devices.first(where: { $0.id == id })
    }

    func applyScene(_ scene: NeoScene) async {
        busy = true
        do {
            let result = try await api.applyScene(scene.id)
            busy = false
            let failed = (result.failed ?? []).count
            show(result.message(scene.name), isError: failed > 0)
            if failed > 0 { Haptics.error() } else { Haptics.success() }
            await refresh()
        } catch {
            busy = false
            Haptics.error()
            handle(error, quiet: false)
        }
    }

    /// Adresse d'une page du site web (« #/automatismes/… »), pour « Modifier sur le site ».
    func webURL(_ route: String) -> URL? {
        var base = api.webBase.absoluteString
        while base.hasSuffix("/") { base.removeLast() }
        return URL(string: base + "/" + route)
    }

    func show(_ text: String, isError: Bool) {
        let toast = Toast(text: text, isError: isError)
        self.toast = toast
        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 4_000_000_000)
            if self.toast?.id == toast.id { self.toast = nil }
        }
    }

    // MARK: Aides pour les vues

    func room(_ id: String) -> RoomSummary? {
        home?.rooms.first(where: { $0.id == id })
    }

    func heatingView(_ id: String) -> RoomHeatingView? {
        roomViews[id] ?? heating?.rooms?.first(where: { $0.room == id })
    }
}
