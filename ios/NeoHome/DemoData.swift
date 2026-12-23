import Foundation

/// Mode démo, activé par l'argument de lancement « -demo » (jamais en usage normal).
/// Sert aux captures d'écran de Codemagic : pas de connexion, une maison d'exemple en mémoire.
/// « -tab N » choisit l'onglet, « -openRoom salon » ouvre une pièce, « -guest » montre la vue invité,
/// « -showLogin » l'écran de connexion, « -openArrival » la fiche « Arrivée prévue ».
enum DemoMode {
    static var isActive: Bool { ProcessInfo.processInfo.arguments.contains("-demo") }

    static func flag(_ name: String) -> Bool {
        isActive && ProcessInfo.processInfo.arguments.contains(name)
    }

    /// Argument de lancement suivi d'une valeur (« -openRoom salon »)
    static func value(after flag: String) -> String? {
        let args = ProcessInfo.processInfo.arguments
        guard isActive, let i = args.firstIndex(of: flag), i + 1 < args.count else { return nil }
        return args[i + 1]
    }

    static var initialTab: Int {
        guard let raw = value(after: "-tab"), let tab = Int(raw) else { return 0 }
        return tab
    }

    static var asGuest: Bool { flag("-guest") }

    struct StartScreen {
        var tab: Int
        var path: [Route]
    }

    /// Écran de départ des captures : « -tab N » (0 maison, 1 pièces, 2 énergie, 3 plus), « -openRoom salon »,
    /// « -openDevice trv-salon », ou « -open planning » (devices, automations, scenes, boiler, fuel,
    /// weather, health, alerts, assistant, settings).
    static var startScreen: StartScreen {
        guard isActive else { return StartScreen(tab: 0, path: []) }
        if let room = value(after: "-openRoom") { return StartScreen(tab: 0, path: [.room(room)]) }
        if let device = value(after: "-openDevice") { return StartScreen(tab: AppTabs.more, path: [.devices, .device(device)]) }
        if let screen = value(after: "-open") {
            let routes: [String: Route] = [
                "planning": .planning, "devices": .devices, "automations": .automations, "scenes": .scenes,
                "boiler": .boiler, "fuel": .fuel, "weather": .weather, "health": .health, "alerts": .alerts,
                "assistant": .assistant, "settings": .settings, "rooms": .rooms, "activity": .activity,
                "add": .addDevice, "catalog": .catalog,
            ]
            if let route = routes[screen] { return StartScreen(tab: AppTabs.more, path: [route]) }
        }
        return StartScreen(tab: Swift.min(AppTabs.more, Swift.max(0, initialTab)), path: [])
    }
}

/// Une maison d'exemple, en faux : même forme de données que le serveur.
/// Les écrans ajoutés en 1.1 sont dans DemoDataPlus.swift.
final class DemoAPI: NeoHomeAPI {
    struct DemoRoom {
        var id: String
        var name: String
        var floor: String
        var sort: Double
        var temperature: Double
        var humidity: Double?
        var heating: Bool
        var programmed: Bool
        var override: RoomOverride?
        var sensorName: String?
        var programId: String? = nil
        var correction = true
        var windowDetection = true
    }

    let user: AuthUser
    var temps = PresetTemps(comfort: 20, eco: 17, night: 16, frost: 8)
    var mode = HouseModeState(mode: "home", arrival: nil, preheatMinutes: 240, since: nil, effective: "home", preheatAt: nil)
    var rooms: [DemoRoom]
    var alerts: [NeoNotification]

    // Données des écrans de la 1.1 (remplies dans DemoDataPlus.swift)
    var programs: [HeatingProgram] = DemoAPI.makePrograms()
    var demoDevices: [NeoDevice] = []
    /// 1.9 — recherche d'un appareil en cours (« -searching » pour les captures).
    var demoSearching = DemoMode.flag("-searching")
    var demoAutomations: [Automation] = []
    var demoRuns: [AutomationRun] = []
    var boilerAlert = BoilerAlert(enabled: true, hours: 2, onlyWhenDemand: true, noPower: true)
    var demoReliefDevice: String?
    /// Mise à jour de démonstration (1.33) : quand elle a été lancée.
    var demoUpdateStart: Date?
    var demoUpdateMode = "manual"
    var demoAccounts: [AccountView] = []
    var demoScenes: [NeoScene] = DemoAPI.makeScenes()
    var lastScene: LastScene?
    // Réserve de fioul (1.2, DemoDataFuel.swift)
    var demoFuelReadings: [FuelReading] = DemoAPI.makeFuelReadings(now: Date())
    var demoFuelSettings = FuelSettings(capacity: 2000, reserve: 100, alertDays: 15, rateOverride: nil)

    init(guest: Bool) {
        let now = Date()
        let nowMs = Double(Fmt.ms(now))
        if guest {
            user = AuthUser(id: "demo-invite", name: tr("Famille Martin"), email: "invites@exemple.fr", role: "guest", scope: "guest",
                            rooms: ["chambre-bleue", "chambre-verte", "salon"], bounds: Bounds(min: 17, max: 21),
                            validFrom: nowMs - 86_400_000, validTo: nowMs + 4 * 86_400_000)
        } else {
            user = AuthUser(id: "demo-admin", name: "Jade", email: "jade@exemple.fr", role: "admin", scope: "admin",
                            rooms: [], bounds: Bounds(min: 17, max: 21), validFrom: nil, validTo: nil)
        }
        rooms = [
            DemoRoom(id: "cuisine", name: tr("Cuisine"), floor: tr("Rez-de-chaussée"), sort: 1, temperature: 19.4, humidity: 52, heating: false, programmed: true, override: nil, sensorName: nil),
            DemoRoom(id: "salon", name: tr("Salon"), floor: tr("Rez-de-chaussée"), sort: 2, temperature: 19.8, humidity: 48, heating: true, programmed: true, override: nil, sensorName: tr("Thermomètre salon")),
            DemoRoom(id: "entree", name: tr("Entrée"), floor: tr("Rez-de-chaussée"), sort: 3, temperature: 17.2, humidity: nil, heating: false, programmed: true, override: nil, sensorName: nil),
            DemoRoom(id: "chambre-rdc", name: tr("Chambre RDC"), floor: tr("Rez-de-chaussée"), sort: 4, temperature: 18.1, humidity: 55, heating: false, programmed: true, override: nil, sensorName: nil),
            DemoRoom(id: "sous-sol", name: tr("Sous-sol"), floor: tr("Sous-sol"), sort: 5, temperature: 12.8, humidity: 71, heating: false, programmed: false, override: nil, sensorName: nil),
            DemoRoom(id: "chambre-bleue", name: tr("Chambre bleue"), floor: tr("Étage", "démo"), sort: 6, temperature: 18.6, humidity: 50, heating: true, programmed: true, override: nil, sensorName: nil),
            DemoRoom(id: "chambre-verte", name: tr("Chambre verte"), floor: tr("Étage", "démo"), sort: 7, temperature: 17.9, humidity: 51, heating: false, programmed: true, override: nil, sensorName: nil),
        ]
        // Les chambres suivent le programme « Chambre », les autres pièces la « Semaine type ».
        for i in rooms.indices where rooms[i].programmed {
            rooms[i].programId = rooms[i].id.hasPrefix("chambre") ? "chambre" : "semaine-type"
        }
        alerts = [
            NeoNotification(at: nowMs - 25 * 60_000, title: tr("Fenêtre ouverte ?"), message: tr("Chambre bleue : la température est tombée de 19,4 à 18,2 °C en 10 min. Chauffage en pause 15 min, il reprend tout seul."), source: "heating", level: "info", read: false),
            NeoNotification(at: nowMs - 3 * 3_600_000, title: tr("Pile faible"), message: tr("Radiateur entrée : pile à 18 %, à changer bientôt."), source: "battery", level: "warning", read: true),
            NeoNotification(at: nowMs - 26 * 3_600_000, title: tr("Chaudière"), message: tr("Elle a redémarré après une coupure de courant."), source: "boiler", level: "alert", read: true),
        ]
        // Le salon a une dérogation en cours : on voit « Revenir au programme » sur sa fiche.
        if let i = rooms.firstIndex(where: { $0.id == "salon" }) {
            let next = programState(rooms[i], at: now)?.nextAt ?? now.addingTimeInterval(3 * 3600)
            rooms[i].override = RoomOverride(preset: "comfort", setpoint: nil, until: Double(Fmt.ms(next)), at: nowMs - 20 * 60_000)
        }
        setUpPlus(now: now)
    }

    var serverLabel: String { tr("démo") }

    // MARK: Programmes

    struct ProgramState {
        var preset: Preset
        var nextAt: Date
        var nextPreset: Preset
    }

    /// Préréglage en cours, prochain changement et préréglage suivant, selon le programme de la pièce.
    func programState(_ room: DemoRoom, at date: Date) -> ProgramState? {
        guard let id = room.programId, let program = programs.first(where: { $0.id == id }) else { return nil }
        let calendar = Calendar.current
        let startOfDay = calendar.startOfDay(for: date)
        let minute = Int(date.timeIntervalSince(startOfDay) / 60)
        // Calendar : dimanche = 1 ; programme : lundi = 1.
        let day = (calendar.component(.weekday, from: date) + 5) % 7 + 1
        let today = Planning.segments(program, day: day)
        let currentIndex = today.firstIndex(where: { $0.from <= minute && minute < $0.to }) ?? 0
        let current = today.isEmpty ? Preset.eco : today[currentIndex].preset
        if let next = today.dropFirst(currentIndex + 1).first(where: { $0.preset != current }) {
            return ProgramState(preset: current, nextAt: startOfDay.addingTimeInterval(Double(next.from) * 60), nextPreset: next.preset)
        }
        let tomorrow = Planning.segments(program, day: day % 7 + 1)
        if let next = tomorrow.first(where: { $0.preset != current }) {
            return ProgramState(preset: current, nextAt: startOfDay.addingTimeInterval(86_400 + Double(next.from) * 60), nextPreset: next.preset)
        }
        return ProgramState(preset: current, nextAt: startOfDay.addingTimeInterval(2 * 86_400), nextPreset: current)
    }

    func target(for room: DemoRoom, now: Date) -> HeatingTarget? {
        let nowMs = Double(Fmt.ms(now))
        let program = programState(room, at: now)
        if let o = room.override, o.until > nowMs {
            let preset = o.preset.flatMap { Preset(rawValue: $0) }
            let setpoint = o.setpoint ?? preset.map { temps.value($0) } ?? temps.comfort
            let next = program.map { NextSlot(at: o.until, preset: $0.nextPreset.rawValue, setpoint: temps.value($0.nextPreset)) }
            return HeatingTarget(source: "override", preset: o.preset, setpoint: setpoint, frost: preset == .frost, since: o.at, next: next)
        }
        if mode.kind != .home {
            let preset: Preset = mode.kind == .away ? .eco : .frost
            let next = mode.preheatAt.map { NextSlot(at: $0, preset: "comfort", setpoint: temps.comfort) }
            return HeatingTarget(source: "mode", preset: preset.rawValue, setpoint: temps.value(preset), frost: preset == .frost, since: mode.since, next: next)
        }
        guard let program else { return nil }
        return HeatingTarget(source: "program", preset: program.preset.rawValue, setpoint: temps.value(program.preset), frost: program.preset == .frost,
                             since: nil, next: NextSlot(at: Double(Fmt.ms(program.nextAt)), preset: program.nextPreset.rawValue, setpoint: temps.value(program.nextPreset)))
    }

    func view(for room: DemoRoom) -> RoomHeatingView {
        let now = Date()
        let target = self.target(for: room, now: now)
        var calibration: Calibration?
        if let sensorName = room.sensorName {
            let wanted: Double? = (target?.frost ?? true) || !room.correction ? nil : target?.setpoint
            let sent = wanted.map { $0 + 1.5 }
            calibration = Calibration(
                sensor: CalibrationSensor(deviceId: "th-\(room.id)", key: "temperature", name: sensorName, label: tr("Température")),
                correction: room.correction, windowDetection: room.windowDetection,
                room: CalibrationRoom(value: room.temperature, last: room.temperature, at: Double(Fmt.ms(now)) - 120_000),
                wanted: wanted,
                valves: [CalibrationValve(deviceId: "trv-\(room.id)", name: tr("Radiateur \(midSentence(room.name))"), corrected: room.correction, skipped: nil,
                                          temperature: room.temperature + 2.4, next: sent, sent: sent, issue: nil)],
                window: nil, fallback: nil)
        }
        let override: RoomOverride? = (room.override?.until ?? 0) > Double(Fmt.ms(now)) ? room.override : nil
        let programName = room.programId.flatMap { id in programs.first(where: { $0.id == id })?.name }
        return RoomHeatingView(room: room.id, name: room.name, heaters: 1, programId: room.programId,
                               programName: programName, override: override, target: target,
                               lastError: nil, calibration: calibration)
    }

    func summary(for room: DemoRoom) -> RoomSummary {
        let now = Date()
        let setpoint = target(for: room, now: now).map { $0.frost ? temps.frost : $0.setpoint }
        return RoomSummary(id: room.id, name: room.name, floor: room.floor, sort: room.sort, icon: nil,
                           temperature: room.temperature, temperatureAt: Double(Fmt.ms(now)) - 4 * 60_000, setpoint: setpoint,
                           humidity: room.humidity, heating: room.heating, valve: room.heating ? 40 : 0, devices: 1, heaters: 1,
                           issues: room.id == "entree" ? [RoomIssue(device: "trv-entree", name: tr("Radiateur entrée"), kind: "battery")] : [],
                           stale: false, active: room.id == "salon" ? [tr("Prise télé")] : [])
    }

    // MARK: NeoHomeAPI

    func authStatus() async throws -> AuthInfo {
        AuthInfo(mode: "builtin", loggedIn: true, setupDone: true, needsAdmin: false, site: tr("Ma maison"), user: user, error: nil)
    }

    func login(email: String, password: String) async throws {}

    func logout() async {}

    func home() async throws -> HomeData {
        let now = Date()
        let nowMs = Double(Fmt.ms(now))
        let summaries = rooms.map { summary(for: $0) }
        let heated = summaries.compactMap { $0.temperature }
        let indoor: Double? = heated.isEmpty ? nil : ((heated.reduce(0, +) / Double(heated.count)) * 10).rounded() / 10
        let starts = [52.0, 38.0, 24.0, 9.0].map { nowMs - $0 * 60_000 }
        let boiler = BoilerSummary(phase: "burn", burnerOn: true, powered: true,
                                   verdict: tr("Elle chauffe normalement : 4 allumages dans la dernière heure."),
                                   lastStartAt: starts.last, health: "ok", headline: tr("Brûleur allumé"),
                                   detail: tr("Flamme depuis 9 min."), watts: 207, plugOn: true, since: starts.last,
                                   lastHour: BoilerHour(cycles: 4, burnMinutes: 31, dutyPct: 52, starts: starts),
                                   consumption: BoilerConsumption(idleW: 65, activeW: 207),
                                   today: BoilerToday(cycles: 38, burnMinutes: 312, avgCycleMinutes: 8.2, failedIgnitions: 0))
        return HomeData(site: SiteInfo(name: tr("Ma maison")), now: nowMs,
                        outside: Outside(temperature: 6.7, humidity: 82, apparent: 4.7, code: 3, isDay: true, at: nowMs - 600_000),
                        today: TodayForecast(tmin: 2.1, tmax: 9.4, code: 3, precipProb: 20),
                        boiler: boiler, indoor: indoor, rooms: summaries,
                        notifications: NotificationSummary(unread: Double(alerts.filter { $0.read != true }.count), latest: Array(alerts.prefix(5))),
                        control: ControlInfo(enabled: true, zwave: "direct"),
                        scenes: demoScenes, lastScene: lastScene)
    }

    func guestHome() async throws -> GuestHomeData {
        let bounds = user.bounds ?? Bounds(min: 17, max: 21)
        let allowed = user.rooms ?? []
        let now = Date()
        let guestRooms: [GuestRoom] = rooms.filter { allowed.contains($0.id) }.map { (room: DemoRoom) -> GuestRoom in
            let target = self.target(for: room, now: now)
            let override = room.override.flatMap { o -> GuestOverride? in
                o.until > Double(Fmt.ms(now)) ? GuestOverride(until: o.until, setpoint: o.setpoint, preset: o.preset) : nil
            }
            return GuestRoom(id: room.id, name: room.name, icon: nil, temperature: room.temperature, temperatureAt: Double(Fmt.ms(now)) - 240_000,
                             humidity: room.humidity, heating: room.heating, setpoint: target?.setpoint, preset: target?.preset, override: override)
        }
        return GuestHomeData(guest: true, site: SiteInfo(name: tr("Ma maison")), now: Double(Fmt.ms(now)),
                             outside: Outside(temperature: 6.7, humidity: nil, apparent: nil, code: 3, isDay: true, at: nil),
                             rooms: guestRooms, bounds: bounds,
                             presets: GuestPresets(comfort: GuestRules.clamp(temps.comfort, bounds: bounds), eco: GuestRules.clamp(temps.eco, bounds: bounds)),
                             validFrom: user.validFrom, validTo: user.validTo, control: true)
    }

    func heating() async throws -> HeatingOverview {
        HeatingOverview(mode: mode, temps: temps, programs: programs, rooms: rooms.map { view(for: $0) })
    }

    func roomView(_ roomId: String) async throws -> RoomHeatingView {
        guard let room = rooms.first(where: { $0.id == roomId }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        return view(for: room)
    }

    func setHouseMode(_ request: HouseModeRequest) async throws -> HouseModeState {
        let nowMs = Double(Fmt.ms(Date()))
        let arrival = request.arrival.map { Double($0) }
        if let arrival, arrival <= nowMs { throw APIError.server(status: 400, message: tr("L'heure d'arrivée est déjà passée")) }
        let preheat = Double(request.preheatMinutes ?? 240)
        mode = HouseModeState(mode: request.mode, arrival: arrival, preheatMinutes: preheat, since: nowMs, effective: request.mode,
                              preheatAt: arrival.map { $0 - preheat * 60_000 })
        for i in rooms.indices { rooms[i].override = nil }
        return mode
    }

    func setOverride(room: String, _ request: OverrideRequest) async throws -> RoomHeatingView {
        guard let i = rooms.firstIndex(where: { $0.id == room }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        var setpoint = request.setpoint
        var preset = request.preset
        if user.isGuest {
            let bounds = user.bounds ?? Bounds(min: 17, max: 21)
            if let value = setpoint, !GuestRules.isAllowed(value, bounds: bounds) {
                throw APIError.server(status: 400, message: tr("La température doit rester entre \(Fmt.number(bounds.min, compact: true)) et \(Fmt.number(bounds.max, compact: true)) °C"))
            }
            if setpoint == nil, let p = preset.flatMap({ Preset(rawValue: $0) }) {
                setpoint = GuestRules.clamp(temps.value(p), bounds: bounds)
            } else {
                preset = nil
            }
        }
        let now = Date()
        let until = programState(rooms[i], at: now)?.nextAt ?? now.addingTimeInterval(3 * 3600)
        rooms[i].override = RoomOverride(preset: preset, setpoint: setpoint, until: Double(Fmt.ms(until)), at: Double(Fmt.ms(now)))
        return view(for: rooms[i])
    }

    func clearOverride(room: String) async throws -> RoomHeatingView {
        guard let i = rooms.firstIndex(where: { $0.id == room }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        rooms[i].override = nil
        return view(for: rooms[i])
    }

    func notifications() async throws -> [NeoNotification] {
        alerts
    }

    func markNotificationsRead() async throws {
        for i in alerts.indices { alerts[i].read = true }
    }

    func clearNotifications() async throws -> Int {
        let removed = alerts.count
        alerts = []
        return removed
    }
}
