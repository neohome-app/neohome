import Foundation

// Mode démo, écrans de la 1.1 : planning, appareils, chaudière, électricité, météo, santé,
// activité, automatismes, scènes, comptes, assistant. Valeurs inventées mais réalistes
// (une maison à la campagne, fin octobre, chaudière fioul, ~9 kWh d'électricité par jour).

extension DemoAPI {
    // MARK: Données de départ

    static func makePrograms() -> [HeatingProgram] {
        func slots(_ list: [(String, String)]) -> [ProgramSlot] {
            list.map { ProgramSlot(at: $0.0, preset: $0.1) }
        }
        let week = slots([("06:30", "comfort"), ("08:30", "eco"), ("17:30", "comfort"), ("22:30", "night")])
        let friday = slots([("06:30", "comfort"), ("08:30", "eco"), ("17:30", "comfort"), ("23:00", "night")])
        let bedroom = slots([("06:30", "comfort"), ("08:00", "eco"), ("20:30", "comfort"), ("22:30", "night")])
        let bedroomWeekend = slots([("08:30", "comfort"), ("10:00", "eco"), ("20:30", "comfort"), ("23:00", "night")])
        let frost = slots([("00:00", "frost")])
        return [
            HeatingProgram(id: "semaine-type", name: tr("Semaine type"), days: [
                "1": week, "2": week, "3": week, "4": week, "5": friday,
                "6": slots([("08:00", "comfort"), ("23:00", "night")]),
                "7": slots([("08:00", "comfort"), ("22:30", "night")]),
            ]),
            HeatingProgram(id: "chambre", name: tr("Chambre"), days: [
                "1": bedroom, "2": bedroom, "3": bedroom, "4": bedroom, "5": bedroom, "6": bedroomWeekend, "7": bedroomWeekend,
            ]),
            HeatingProgram(id: "maison-vide", name: tr("Maison vide"), days: [
                "1": frost, "2": frost, "3": frost, "4": frost, "5": frost, "6": frost, "7": frost,
            ]),
        ]
    }

    static func makeScenes() -> [NeoScene] {
        [
            NeoScene(id: "confort", name: tr("Confort"), icon: "sun", color: "#F4892F", description: tr("Toute la maison à 19 °C"), actions: [.object(["target": .object(["type": .string("all")])])]),
            NeoScene(id: "eco", name: tr("Éco"), icon: "leaf", color: "#30A46C", description: tr("Toute la maison à 16 °C"), actions: [.object(["target": .object(["type": .string("all")])])]),
            NeoScene(id: "absence", name: tr("Absence"), icon: "suitcase", color: "#3A82F7", description: tr("Pièces principales à 10 °C, chambres de l'étage en hors-gel"), actions: []),
            NeoScene(id: "horsgel", name: tr("Hors-gel"), icon: "snowflake", color: "#5AA9E6", description: tr("Toute la maison en hors-gel"), actions: []),
        ]
    }

    func setUpPlus(now: Date) {
        let nowMs = Double(Fmt.ms(now))
        demoDevices = makeDevices(nowMs: nowMs)
        demoAutomations = [
            Automation(id: "chaudiere-defaut", name: tr("Alerte si la chaudière rate ses allumages"), description: nil, enabled: true,
                       trigger: .object(["type": .string("state"), "deviceId": .string("boiler"), "key": .string("health"), "to": .array([.string("ignition-failures")])]),
                       extraTriggers: [], conditions: [], match: "all",
                       actions: [.object(["type": .string("notify"), "message": .string(tr("Chaudière : {boilerHeadline}."))])],
                       elseActions: [], cooldownMinutes: 120, lastRunAt: nil, lastStatus: nil),
            Automation(id: "gel-chaudiere", name: tr("Gel dehors : rallumer la chaudière"), description: nil, enabled: true,
                       trigger: .object(["type": .string("threshold"), "deviceId": .string("outside"), "key": .string("temperature"), "op": .string("below"), "value": .number(5), "hysteresis": .number(1)]),
                       extraTriggers: [],
                       conditions: [.object(["type": .string("value"), "deviceId": .string("plug-chaudiere"), "key": .string("on"), "op": .string("="), "value": .bool(false)])],
                       match: "all",
                       actions: [.object(["type": .string("power"), "deviceId": .string("plug-chaudiere"), "value": .bool(true)]),
                                 .object(["type": .string("notify"), "message": .string(tr("Il fait {value} °C dehors : prise de la chaudière rallumée."))])],
                       elseActions: [], cooldownMinutes: 60, lastRunAt: nowMs - 2 * 86_400_000, lastStatus: "ok"),
            Automation(id: "confort-matin", name: tr("Confort le matin"), description: nil, enabled: false,
                       trigger: .object(["type": .string("time"), "at": .string("06:30"), "days": .array([.number(1), .number(2), .number(3), .number(4), .number(5)])]),
                       extraTriggers: [], conditions: [], match: "all",
                       actions: [.object(["type": .string("scene"), "sceneId": .string("confort")])],
                       elseActions: [], cooldownMinutes: 5, lastRunAt: nil, lastStatus: nil),
            Automation(id: "piles", name: tr("Piles à surveiller"), description: nil, enabled: true,
                       trigger: .object(["type": .string("time"), "at": .string("18:00"), "days": .array([.number(5)])]),
                       extraTriggers: [],
                       conditions: [.object(["type": .string("expr"), "expr": .string("min({trv-entree.battery}, {trv-salon.battery}) < 20")])],
                       match: "all",
                       actions: [.object(["type": .string("notify"), "message": .string(tr("Une pile est sous 20 %."))])],
                       elseActions: [], cooldownMinutes: 60, lastRunAt: nowMs - 5 * 86_400_000, lastStatus: "ok"),
        ]
        demoRuns = [
            AutomationRun(id: 3, automationId: "gel-chaudiere", at: nowMs - 2 * 86_400_000, trigger: tr("Météo extérieure : 4,2 °C"), status: "ok", detail: tr("prise rallumée, alerte envoyée")),
            AutomationRun(id: 2, automationId: "piles", at: nowMs - 5 * 86_400_000, trigger: tr("vendredi à 18 h"), status: "ok", detail: tr("alerte envoyée")),
            AutomationRun(id: 1, automationId: "piles", at: nowMs - 12 * 86_400_000, trigger: tr("vendredi à 18 h"), status: "skipped", detail: tr("condition fausse")),
        ]
        demoAccounts = [
            AccountView(id: "demo-admin", name: "Jade", email: "jade@exemple.fr", role: "admin", scope: "admin", status: "active",
                        createdAt: nowMs - 40 * 86_400_000, lastLoginAt: nowMs - 600_000, validFrom: nil, validTo: nil, rooms: [], bounds: Bounds(min: 17, max: 21), linkExpiresAt: nil),
            AccountView(id: "demo-alex", name: "Alex", email: "alex@exemple.fr", role: "member", scope: "member", status: "active",
                        createdAt: nowMs - 30 * 86_400_000, lastLoginAt: nowMs - 2 * 86_400_000, validFrom: nil, validTo: nil, rooms: [], bounds: Bounds(min: 17, max: 21), linkExpiresAt: nil),
            AccountView(id: "demo-martin", name: tr("Famille Martin"), email: "martin@exemple.fr", role: "guest", scope: "guest", status: "invited",
                        createdAt: nowMs - 3_600_000, lastLoginAt: nil, validFrom: nowMs + 86_400_000, validTo: nowMs + 4 * 86_400_000,
                        rooms: ["salon", "chambre-bleue", "chambre-verte"], bounds: Bounds(min: 17, max: 21), linkExpiresAt: nowMs + 71 * 3_600_000),
        ]
    }

    // MARK: Appareils

    private func trvEntities(_ readings: [String: JSONValue], at: Double) -> [DeviceEntity] {
        [
            DeviceEntity(key: "temperature", label: tr("Température"), category: "primary", enabled: true, writable: false, type: "number", unit: "°C", value: readings["temperature"], time: at),
            DeviceEntity(key: "setpoint", label: tr("Consigne"), category: "control", enabled: true, writable: true, type: "number", unit: "°C", min: 8, max: 28, value: readings["setpoint"], time: at),
            DeviceEntity(key: "mode", label: tr("Mode"), category: "control", enabled: true, writable: true, type: "number",
                         states: ["0": tr("Arrêt"), "1": tr("Confort"), "11": tr("Éco"), "15": tr("Boost")], value: readings["mode"], time: at),
            DeviceEntity(key: "valvePosition", label: tr("Ouverture de la vanne"), category: "sensor", enabled: true, writable: false, type: "number", unit: "%", value: readings["valvePosition"], time: at),
            DeviceEntity(key: "battery", label: tr("Batterie"), category: "diagnostic", enabled: true, writable: false, type: "number", unit: "%", value: readings["battery"], time: at),
        ]
    }

    private func makeDevices(nowMs: Double) -> [NeoDevice] {
        var list: [NeoDevice] = []
        let at = nowMs - 4 * 60_000
        var node = 2.0
        for room in rooms {
            let setpoint = target(for: room, now: Date()).map { $0.frost ? temps.frost : $0.setpoint } ?? 17
            let battery: Double = room.id == "entree" ? 18 : (room.id == "chambre-bleue" ? 64 : 85)
            let readings: [String: JSONValue] = [
                "temperature": .number(((room.temperature + 2.4) * 10).rounded() / 10),
                "setpoint": .number(room.sensorName != nil ? setpoint + 1.5 : setpoint),
                "mode": .number(1),
                "valvePosition": .number(room.heating ? 40 : 0),
                "battery": .number(battery),
            ]
            list.append(NeoDevice(
                id: "trv-\(room.id)", name: tr("Radiateur \(midSentence(room.name))"), kind: "trv", room: room.id, integration: "zwave",
                nodeId: node, model: "Eurotronic Spirit", critical: false, status: "Alive", lastSeen: at,
                readings: readings, readingsAt: ["temperature": at, "setpoint": at, "battery": at],
                controls: DeviceControls(setpoint: SetpointControl(min: 8, max: 28, step: 0.5), modes: ["heat", "eco", tr("boost"), "off"], power: nil),
                profile: DeviceProfile(id: "spirit", label: "Eurotronic Spirit", modeLabels: nil,
                                       notes: [tr("Mesure la température près du radiateur : une sonde de pièce la corrige.")], externalSensor: false),
                entities: trvEntities(readings, at: at)))
            node += 1
        }
        let thermo: [String: JSONValue] = ["temperature": .number(19.8), "humidity": .number(48), "battery": .number(92)]
        list.append(NeoDevice(
            id: "th-salon", name: tr("Thermomètre salon"), kind: "sensor", room: "salon", integration: "zigbee", nodeId: nil,
            model: "Aqara T1", critical: false, status: "online", lastSeen: nowMs - 90_000,
            readings: thermo, readingsAt: ["temperature": nowMs - 90_000, "humidity": nowMs - 90_000, "battery": nowMs - 3_600_000],
            entities: [
                DeviceEntity(key: "temperature", label: tr("Température"), category: "primary", enabled: true, writable: false, type: "number", unit: "°C", value: thermo["temperature"], time: nowMs - 90_000),
                DeviceEntity(key: "humidity", label: tr("Humidité"), category: "primary", enabled: true, writable: false, type: "number", unit: "%", value: thermo["humidity"], time: nowMs - 90_000),
                DeviceEntity(key: "battery", label: tr("Batterie"), category: "diagnostic", enabled: true, writable: false, type: "number", unit: "%", value: thermo["battery"], time: nowMs - 3_600_000),
            ]))
        let plug: [String: JSONValue] = ["on": .bool(true), "powerW": .number(207), "voltage": .number(231.4), "energyKWh": .number(158.1)]
        list.append(NeoDevice(
            id: "plug-chaudiere", name: tr("Prise chaudière"), kind: "boiler-plug", room: "sous-sol", integration: "zwave", nodeId: 11,
            model: "Shelly Wave Plug S", critical: true, status: "Alive", lastSeen: nowMs - 30_000,
            readings: plug, readingsAt: ["powerW": nowMs - 30_000],
            controls: DeviceControls(setpoint: nil, modes: nil, power: true),
            entities: [
                DeviceEntity(key: "on", label: tr("Marche / arrêt"), category: "control", enabled: true, writable: true, type: "boolean", value: plug["on"], time: nowMs - 30_000),
                DeviceEntity(key: "powerW", label: tr("Puissance"), category: "primary", enabled: true, writable: false, type: "number", unit: "W", value: plug["powerW"], time: nowMs - 30_000),
                DeviceEntity(key: "voltage", label: tr("Tension"), category: "sensor", enabled: true, writable: false, type: "number", unit: "V", value: plug["voltage"], time: nowMs - 30_000),
                DeviceEntity(key: "energyKWh", label: tr("Énergie cumulée"), category: "sensor", enabled: true, writable: false, type: "number", unit: "kWh", value: plug["energyKWh"], time: nowMs - 30_000),
            ]))
        // 1.3 : une prise dans le salon, pour la carte prise de la fiche d'une pièce.
        let lamp: [String: JSONValue] = ["on": .bool(true), "powerW": .number(86.4), "voltage": .number(230.8), "energyKWh": .number(42.37)]
        list.append(NeoDevice(
            id: "plug-salon", name: tr("Prise télé"), kind: "plug", room: "salon", integration: "zwave", nodeId: 12,
            model: "Fibaro Wall Plug", critical: false, status: "Alive", lastSeen: nowMs - 20_000,
            readings: lamp, readingsAt: ["on": nowMs - 20_000, "powerW": nowMs - 20_000, "energyKWh": nowMs - 60_000],
            controls: DeviceControls(setpoint: nil, modes: nil, power: true),
            entities: [
                DeviceEntity(key: "on", label: tr("Marche / arrêt"), category: "control", enabled: true, writable: true, type: "boolean", value: lamp["on"], time: nowMs - 20_000),
                DeviceEntity(key: "powerW", label: tr("Puissance"), category: "primary", enabled: true, writable: false, type: "number", unit: "W", value: lamp["powerW"], time: nowMs - 20_000),
                DeviceEntity(key: "voltage", label: tr("Tension"), category: "sensor", enabled: true, writable: false, type: "number", unit: "V", value: lamp["voltage"], time: nowMs - 20_000),
                DeviceEntity(key: "energyKWh", label: tr("Énergie cumulée"), category: "sensor", enabled: true, writable: false, type: "number", unit: "kWh", value: lamp["energyKWh"], time: nowMs - 60_000),
            ]))
        // 1.26 : un volet roulant dans le salon, entrouvert, pour la carte volet.
        let blind: [String: JSONValue] = ["position": .number(40), "positionTarget": .number(40), "moving": .string("stopped")]
        list.append(NeoDevice(
            id: "volet-salon", name: tr("Volet salon"), kind: "cover", room: "salon", integration: "wifi", nodeId: nil,
            model: "Bubendorff · Rolling shutter", critical: false, status: "Alive", lastSeen: nowMs - 40_000,
            readings: blind, readingsAt: ["position": nowMs - 40_000, "positionTarget": nowMs - 600_000, "moving": nowMs - 40_000],
            controls: DeviceControls(setpoint: nil, modes: nil, power: nil, cover: CoverCaps(stop: true)),
            entities: [
                DeviceEntity(key: "position", label: tr("Ouverture"), category: "primary", enabled: true, writable: true, type: "number", unit: "%", value: blind["position"], time: nowMs - 40_000),
            ],
            // La baie du salon : une porte-fenêtre, dessinée haute.
            cover: CoverInfo(shape: "door", heightPct: 100, shapeSet: true, travelS: 42, live: true, motion: nil)))
        list.append(NeoDevice(
            id: "repeater-etage", name: tr("Répéteur étage"), kind: "repeater", room: "chambre-bleue", integration: "zwave", nodeId: 9,
            model: "Aeotec Range Extender 7", critical: false, status: "Alive", lastSeen: nowMs - 300_000, readings: [:], entities: []))
        return list
    }

    // MARK: Courbes inventées

    /// Valeur lisse qui suit la journée (plus chaud l'après-midi).
    private func wave(_ t: Double, base: Double, amplitude: Double, phaseHours: Double = 15) -> Double {
        let hours = t / 3_600_000
        return base + amplitude * sin((hours - phaseHours + 6) / 24 * 2 * Double.pi)
    }

    private func setpointAt(_ room: DemoRoom, _ date: Date) -> Double? {
        guard let id = room.programId, let program = programs.first(where: { $0.id == id }) else { return nil }
        let calendar = Calendar.current
        let minute = calendar.component(.hour, from: date) * 60 + calendar.component(.minute, from: date)
        let day = (calendar.component(.weekday, from: date) + 5) % 7 + 1
        let segment = Planning.segments(program, day: day).first(where: { $0.from <= minute && minute < $0.to })
        return segment.map { temps.value($0.preset) }
    }

    private func roomHistory(_ room: DemoRoom, range: HistoryRange) -> RoomHistory {
        let end = Double(Fmt.ms(Date()))
        let span = range.seconds * 1000
        let step: Double = range == .d7 ? 3_600_000 : 600_000
        var temperature: [ChartPoint] = []
        var setpoint: [ChartPoint] = []
        var outside: [ChartPoint] = []
        var burner: [ChartPoint] = []
        var t = end - span
        var lastSetpoint: Double?
        while t <= end {
            let date = Fmt.date(ms: t)
            let sp = setpointAt(room, date)
            if let sp, sp != lastSetpoint {
                setpoint.append(ChartPoint(t: t, v: sp))
                lastSetpoint = sp
            }
            let target = sp ?? room.temperature
            let value = (room.temperature * 0.55 + target * 0.45) + wave(t, base: 0, amplitude: 0.6) - (end - t) / span * 0.2
            temperature.append(ChartPoint(t: t, v: (value * 10).rounded() / 10))
            outside.append(ChartPoint(t: t, v: (wave(t, base: 6, amplitude: 3.5) * 10).rounded() / 10))
            t += step
        }
        temperature.append(ChartPoint(t: end, v: room.temperature))
        // Brûleur : 9 min de flamme toutes les 25 min pendant la journée.
        var b = end - span
        while b < end {
            let hour = Calendar.current.component(.hour, from: Fmt.date(ms: b))
            if hour >= 6 && hour < 23 {
                burner.append(ChartPoint(t: b, v: 1))
                burner.append(ChartPoint(t: b + 9 * 60_000, v: 0))
            }
            b += 25 * 60_000
        }
        return RoomHistory(range: range.rawValue, temperature: temperature, setpoint: setpoint, valve: [], outside: outside, burner: burner)
    }

    // MARK: Planning et pièces

    func savePresets(_ temps: PresetTemps) async throws {
        self.temps = temps
    }

    func assignProgram(room: String, programId: String?) async throws {
        guard let i = rooms.firstIndex(where: { $0.id == room }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        rooms[i].programId = programId
        rooms[i].programmed = programId != nil
    }

    func saveProgram(id: String?, _ body: ProgramBody) async throws {
        if let id, let i = programs.firstIndex(where: { $0.id == id }) {
            programs[i].name = body.name
            programs[i].days = body.days
        } else {
            let slug = body.name.lowercased().replacingOccurrences(of: " ", with: "-")
            programs.append(HeatingProgram(id: "\(slug)-\(programs.count + 1)", name: body.name, days: body.days))
        }
    }

    func deleteProgram(_ id: String) async throws {
        programs.removeAll { $0.id == id }
        for i in rooms.indices where rooms[i].programId == id {
            rooms[i].programId = nil
            rooms[i].programmed = false
        }
    }

    func sensorConfig(room: String) async throws -> SensorConfig {
        guard let r = rooms.first(where: { $0.id == room }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        let now = Double(Fmt.ms(Date()))
        let salon = rooms.first(where: { $0.id == "salon" })
        let candidates = [SensorCandidate(deviceId: "th-salon", key: "temperature", name: tr("Thermomètre salon"), label: tr("Température"),
                                          room: "salon", roomName: tr("Salon"), value: salon?.temperature ?? 19.8, at: now - 90_000, here: room == "salon")]
        let ref = r.sensorName != nil ? SensorRef(deviceId: "th-salon", key: "temperature") : nil
        return SensorConfig(settings: SensorSettings(referenceSensor: ref, correction: ref != nil && r.correction, windowDetection: ref != nil && r.windowDetection),
                            candidates: candidates)
    }

    func saveSensor(room: String, _ settings: SensorSettings) async throws -> RoomHeatingView {
        guard let i = rooms.firstIndex(where: { $0.id == room }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        rooms[i].sensorName = settings.referenceSensor == nil ? nil : tr("Thermomètre salon")
        rooms[i].correction = settings.correction
        rooms[i].windowDetection = settings.windowDetection
        return view(for: rooms[i])
    }

    func roomDetail(_ roomId: String, range: HistoryRange) async throws -> RoomDetail {
        guard let room = rooms.first(where: { $0.id == roomId }) else { throw APIError.server(status: 404, message: tr("Pièce inconnue")) }
        return RoomDetail(room: summary(for: room), devices: demoDevices.filter { $0.room == roomId }, history: roomHistory(room, range: range))
    }

    // MARK: Appareils

    func devices() async throws -> [NeoDevice] {
        demoDevices
    }

    func coverMoves(_ id: String, days: Int) async throws -> CoverMoves {
        let now = Date()
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        let list = (0..<days).reversed().map { i -> CoverMoves.Day in
            let d = now.addingTimeInterval(-Double(i) * 86_400)
            return CoverMoves.Day(day: f.string(from: d), up: i == 0 ? 1 : 1 + (i % 4 == 2 ? 1 : 0), down: i == 0 ? 1 : 1 + (i % 3 == 1 ? 1 : 0))
        }
        let ms = { (h: Double) in Double(Fmt.ms(now.addingTimeInterval(-h * 3600))) }
        return CoverMoves(
            range: days >= 30 ? "30d" : "7d",
            today: .init(up: 1, down: 1),
            total: .init(up: list.reduce(0) { $0 + $1.up }, down: list.reduce(0) { $0 + $1.down }),
            days: list,
            recent: [
                .init(t: ms(0.7), dir: "down", from: 100, to: 40),
                .init(t: ms(9), dir: "up", from: 0, to: 100),
                .init(t: ms(15), dir: "down", from: 100, to: 0),
                .init(t: ms(33), dir: "up", from: 0, to: 100),
            ]
        )
    }

    func deviceHistory(_ id: String, key: String, range: HistoryRange) async throws -> [ChartPoint] {
        let end = Double(Fmt.ms(Date()))
        let span = range.seconds * 1000
        let step: Double = range == .d7 ? 3_600_000 : 900_000
        let device = demoDevices.first(where: { $0.id == id })
        let current = device?.number(key) ?? 0
        var out: [ChartPoint] = []
        var t = end - span
        while t <= end {
            let v: Double
            switch key {
            case "battery": v = (current + (end - t) / 86_400_000 * 0.3).rounded()
            case "powerW":
                if device?.kind == "boiler-plug" {
                    v = Int(t / 60_000) % 25 < 9 ? 207 : 65
                } else {
                    // Télé : allumée le soir, en veille le reste du temps
                    let hour = Calendar.current.component(.hour, from: Fmt.date(ms: t))
                    v = hour >= 19 && hour < 23 ? 86 : 1.2
                }
            case "setpoint", "mode": v = current
            case "on": v = 1
            default: v = (wave(t, base: current, amplitude: 0.8) * 10).rounded() / 10
            }
            out.append(ChartPoint(t: t, v: v))
            t += step
        }
        return out
    }

    func command(device: String, _ command: DeviceCommand) async throws {
        guard let i = demoDevices.firstIndex(where: { $0.id == device }) else { throw APIError.server(status: 404, message: tr("Appareil inconnu")) }
        if command.action == "power", command.value.bool == false, demoDevices[i].critical == true, command.confirm != true {
            throw APIError.server(status: 428, message: tr("Couper \(demoDevices[i].name) arrête tout le chauffage. Confirme pour continuer."))
        }
        var readings = demoDevices[i].readings ?? [:]
        switch command.action {
        case "setpoint": readings["setpoint"] = command.value
        case "mode":
            let codes = ["off": 0.0, "heat": 1, "eco": 11, "boost": 15]
            readings["mode"] = .number(codes[command.value.string ?? ""] ?? 1)
        case "cover":
            // Démo : le volet arrive aussitôt à sa nouvelle position.
            if case .object(let o) = command.value, let p = o["position"]?.double {
                readings["position"] = .number(p)
                readings["positionTarget"] = .number(p)
            }
            readings["moving"] = .string("stopped")
        case "power":
            readings["on"] = command.value
            let idle: Double = demoDevices[i].kind == "boiler-plug" ? 65 : 86.4
            readings["powerW"] = .number(command.value.bool == true ? idle : 0)
        default: break
        }
        demoDevices[i].readings = readings
    }

    func refreshDevice(_ id: String) async throws -> RefreshResult {
        RefreshResult(refreshed: ["temperature", "setpoint", "mode", "valvePosition"], skipped: nil)
    }

    func ping(node: Int) async throws -> PingResult {
        PingResult(alive: true, ms: 180)
    }

    // MARK: Chaudière

    func boiler() async throws -> BoilerReport {
        let now = Double(Fmt.ms(Date()))
        let hourAgo = now - 3_600_000
        let starts = [52.0, 38.0, 24.0, 9.0].map { now - $0 * 60_000 }
        var segments: [BoilerSegment] = []
        var powerHour: [ChartPoint] = []
        var cursor = hourAgo
        for s in starts {
            segments.append(BoilerSegment(phase: "standby", start: cursor, end: s))
            segments.append(BoilerSegment(phase: "ignition", start: s, end: s + 60_000))
            segments.append(BoilerSegment(phase: "burn", start: s + 60_000, end: Swift.min(now, s + 9 * 60_000)))
            powerHour.append(ChartPoint(t: s, v: 452))
            powerHour.append(ChartPoint(t: s + 60_000, v: 207))
            if s + 9 * 60_000 < now { powerHour.append(ChartPoint(t: s + 9 * 60_000, v: 65)) }
            cursor = Swift.min(now, s + 9 * 60_000)
        }
        if cursor < now { segments.append(BoilerSegment(phase: "standby", start: cursor, end: now)) }
        // 24 heures : allumages toutes les 25 min de 6 h à 23 h.
        var timeline: [BoilerSegment] = []
        var power: [ChartPoint] = []
        var t = now - 86_400_000
        while t < now {
            let hour = Calendar.current.component(.hour, from: Fmt.date(ms: t))
            let next = Swift.min(now, t + 25 * 60_000)
            if hour >= 6 && hour < 23 {
                let burnEnd = Swift.min(next, t + 9 * 60_000)
                timeline.append(BoilerSegment(phase: "burn", start: t, end: burnEnd))
                timeline.append(BoilerSegment(phase: "standby", start: burnEnd, end: next))
                power.append(ChartPoint(t: t, v: 207))
                power.append(ChartPoint(t: burnEnd, v: 65))
            } else {
                timeline.append(BoilerSegment(phase: "standby", start: t, end: next))
                power.append(ChartPoint(t: t, v: 64))
            }
            t = next
        }
        let calendar = Calendar.current
        let daily: [BoilerDay] = (0..<4).reversed().map { back in
            let day = calendar.date(byAdding: .day, value: -back, to: Date()) ?? Date()
            return BoilerDay(day: DemoAPI.dayString(day), cycles: back == 0 ? 38 : Double(41 - back * 2), burnHours: back == 0 ? 5.2 : 6.1 - Double(back) * 0.3)
        }
        return BoilerReport(
            phase: "burn", burnerOn: true, powered: true, health: "ok", headline: tr("Brûleur allumé"),
            detail: tr("Flamme depuis 9 min. Des cycles de 8 à 9 minutes : un rythme normal pour une chaudière fioul."),
            verdict: tr("Elle chauffe normalement : 4 allumages dans la dernière heure."),
            watts: 207, plugOn: true, since: starts.last, lastStartAt: starts.last,
            today: BoilerToday(cycles: 38, burnMinutes: 312, avgCycleMinutes: 8.2, failedIgnitions: 0),
            lastHour: BoilerHourDetail(cycles: 4, burnMinutes: 31, dutyPct: 52, starts: starts, segments: segments),
            thresholds: BoilerThresholds(offMax: 19, burnMin: 115, ignitionMin: 312, levels: BoilerLevels(standby: 64, burn: 207, ignition: 469), calibrated: true),
            timeline: timeline, daily: daily, power: power, powerHour: powerHour, powerHourStart: ChartPoint(t: hourAgo - 120_000, v: 65),
            demand: true, consumption: BoilerConsumption(idleW: 65, activeW: 207), alert: boilerAlert)
    }

    func saveBoilerAlert(_ alert: BoilerAlert) async throws {
        boilerAlert = alert
    }

    func relief() async throws -> ReliefStatus {
        let heads = demoDevices.filter { $0.kind == "trv" }
        return ReliefStatus(deviceId: demoReliefDevice, phase: "idle", active: nil, parked: nil, boilerOn: true,
                            text: demoReliefDevice == nil ? tr("Aucun radiateur désigné.") : tr("En veille : une vanne est ouverte."),
                            candidates: heads.map { ReliefCandidate(id: $0.id, name: $0.name, room: nil, battery: nil) })
    }

    func saveRelief(deviceId: String?) async throws -> ReliefStatus {
        demoReliefDevice = deviceId
        return try await relief()
    }

    static func dayString(_ date: Date) -> String {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }

    // MARK: Électricité

    func linky() async throws -> LinkySummary {
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        var daily: [ChartPoint] = []
        var peaks: [ChartPoint] = []
        for back in (1...61).reversed() {
            let day = calendar.date(byAdding: .day, value: -back, to: today) ?? today
            let t = Double(Fmt.ms(day))
            let kwh = 7.4 + Double((back * 37) % 11) * 0.42 + (back < 20 ? 1.2 : 0)
            daily.append(ChartPoint(t: t, v: (kwh * 100).rounded() / 100))
            peaks.append(ChartPoint(t: t, v: 3200 + Double((back * 53) % 17) * 120))
        }
        var curve: [ChartPoint] = []
        var t = Double(Fmt.ms(today)) - 7 * 86_400_000
        let end = Double(Fmt.ms(today))
        while t < end {
            let hour = calendar.component(.hour, from: Fmt.date(ms: t))
            let base: Double = (7..<9).contains(hour) ? 900 : (18..<22).contains(hour) ? 1200 : (hour >= 23 || hour < 6) ? 250 : 420
            curve.append(ChartPoint(t: t, v: base + Double(Int(t / 1_800_000) % 7) * 35))
            t += 1_800_000
        }
        let last = daily.last
        let month = daily.filter { calendar.isDate(Fmt.date(ms: $0.t), equalTo: today, toGranularity: .month) }.reduce(0) { $0 + $1.v }
        return LinkySummary(
            configured: true, prm: "0123 •••• •••• 45", since: "2025-09-04",
            status: LinkyStatus(lastAttempt: end + 8 * 3_600_000, lastOk: end + 8 * 3_600_000, lastError: nil, lastDay: last.map { DemoAPI.dayString($0.date) }),
            lastDay: last.map { LinkyDay(day: DemoAPI.dayString($0.date), kWh: $0.v) },
            monthKWh: (month * 10).rounded() / 10, sameMonthLastYearKWh: (month * 1.06 * 10).rounded() / 10, yearKWh: 2492.3,
            daily: daily, maxPower: peaks, curve: curve,
            index: LinkyIndex(value: ["Heures Pleines": LinkyIndexValue(wh: 18_412_000, d: nil), "Heures Creuses": LinkyIndexValue(wh: 9_870_000, d: nil),
                                      "Total": LinkyIndexValue(wh: 28_282_000, d: nil)], time: end))
    }

    func tariffs() async throws -> TariffSimulation {
        TariffSimulation(
            ready: true, reason: nil,
            basis: TariffBasis(days: 364, from: "2025-10-30", to: "2026-10-28", kWh: 3234, annualized: false, curveDays: 9),
            shares: TariffShares(hc: 0.21, tempoHc: 0.21),
            tempoDays: ["1": 314, "2": 40, "3": 10, "unknown": 0],
            now: TariffOptions(base: TariffOption(energyCost: 647.09, subscription: 190.35, total: 837.44),
                               hc: TariffOption(energyCost: 655.16, subscription: 190.35, total: 845.51),
                               tempo: TariffOption(energyCost: 564.07, subscription: 189.63, total: 753.7)),
            settings: TariffContract(option: "hc", hc: [["22:00", "06:00"]], hcWinter: nil,
                                     prices: TariffPrices(base: 0.2001, hp: 0.2142, hc: 0.1589)))
    }

    // MARK: Chaudière Viessmann (démo : pas de chaudière par port de service)

    func viessmann() async throws -> ViessmannLink {
        ViessmannLink(connected: false, model: nil, lastOk: nil, lastError: nil, clockDriftMin: nil, faults: [], settings: [])
    }

    func viessmannSet(key: String, value: Double) async throws {}

    // MARK: Météo et santé

    func weather() async throws -> WeatherReport {
        let now = Double(Fmt.ms(Date()))
        let hourStart = (now / 3_600_000).rounded(.down) * 3_600_000
        var hourly: [WeatherHour] = []
        for i in 0..<49 {
            let t = hourStart + Double(i) * 3_600_000
            let hour = Calendar.current.component(.hour, from: Fmt.date(ms: t))
            let rainy = i > 26 && i < 38
            let temp = (wave(t, base: 5.5 - Double(i) * 0.05, amplitude: 3.8) * 10).rounded() / 10
            hourly.append(WeatherHour(t: t, temp: temp, apparent: temp - 2.5, precipProb: rainy ? 65 : (i % 7 == 0 ? 20 : 5),
                                      precip: rainy ? 0.6 : 0, snow: 0, code: rainy ? 61 : (i % 5 == 0 ? 2 : 3), wind: 8 + Double(i % 6),
                                      isDay: hour >= 8 && hour < 18))
        }
        let calendar = Calendar.current
        let today = calendar.startOfDay(for: Date())
        let tmin = [1.8, 0.4, -1.2, -3.1, -0.5, 2.2, 3.0]
        let tmax = [9.4, 8.1, 6.0, 4.3, 7.2, 10.5, 11.1]
        let codes = [3.0, 61, 71, 0, 1, 2, 3]
        let probs = [10.0, 80, 65, 5, 0, 10, 30]
        var daily: [WeatherDay] = []
        for i in 0..<7 {
            let day = calendar.date(byAdding: .day, value: i, to: today) ?? today
            let ms = Double(Fmt.ms(day))
            daily.append(WeatherDay(date: DemoAPI.dayString(day), code: codes[i], tmin: tmin[i], tmax: tmax[i], precip: probs[i] > 50 ? 4 : 0,
                                    snow: i == 2 ? 1.4 : 0, precipProb: probs[i], gust: i == 2 ? 55 : 30,
                                    sunrise: ms + 8 * 3_600_000, sunset: ms + 17 * 3_600_000 + 20 * 60_000))
        }
        let frost = daily.filter { $0.tmin < 0 }.map { WeatherDayValue(date: $0.date, tmin: $0.tmin, gust: nil) }
        return WeatherReport(
            fetchedAt: now - 20 * 60_000, model: tr("Météo-France (AROME / ARPEGE), puis modèle global"),
            current: WeatherCurrent(temp: 6.7, apparent: 4.7, humidity: 82, code: 3, isDay: true, wind: 14, gust: 31),
            hourly: hourly, daily: daily,
            outlook: WeatherOutlook(frostDays: frost, coldest: WeatherDayValue(date: daily[3].date, tmin: -3.1, gust: nil), snowCm: 1.4,
                                    maxGust: WeatherDayValue(date: daily[2].date, tmin: nil, gust: 55), level: "watch"))
    }

    func health() async throws -> HealthReport {
        let now = Double(Fmt.ms(Date()))
        return HealthReport(
            at: now - 30_000, level: "warn", issues: 1, summary: tr("Une pile à changer"),
            items: [
                HealthItem(id: "battery-trv-entree", group: "appareils", level: "warn", title: tr("Radiateur entrée : pile à 18 %"),
                           detail: tr("Elle tiendra encore une à deux semaines."), action: tr("Prévois 2 piles AA pour le prochain passage."), href: "#/appareils/trv-entree"),
                HealthItem(id: "zwave", group: "liaisons", level: "ok", title: tr("Lien avec Z-Wave JS : OK"), detail: tr("NeoHome reçoit les valeurs des appareils en direct."), action: nil, href: nil),
                HealthItem(id: "linky", group: "liaisons", level: "ok", title: tr("Compteur Linky relié"), detail: tr("Dernier relevé ce matin à 8 h 12."), action: nil, href: nil),
                HealthItem(id: "backup", group: "systeme", level: "ok", title: tr("Dernière sauvegarde : cette nuit"), detail: tr("5 sauvegardes gardées sur le Pi."), action: nil, href: nil),
                HealthItem(id: "disk", group: "systeme", level: "ok", title: tr("Espace libre : 21,8 Go sur 29,1 Go"), detail: tr("Largement de quoi voir venir."), action: nil, href: nil),
            ],
            batteries: [HealthBattery(deviceId: "trv-entree", name: tr("Radiateur entrée"), room: tr("Entrée"), what: "Batterie", value: 18, rechargeable: false, urgent: false)],
            system: HealthSystem(version: "0.1.0", sha: "6b89e82", startedAt: now - 3 * 86_400_000, uptimeMs: 3 * 86_400_000, dbBytes: 48_000_000, lastBackupAt: now - 9 * 3_600_000))
    }

    // MARK: Activité

    func activity(days: Int) async throws -> [ActivityItem] {
        let now = Double(Fmt.ms(Date()))
        let m = 60_000.0
        var items: [ActivityItem] = [
            ActivityItem(at: now - 9 * m, kind: "heating", status: "ok", title: tr("Salon : consigne 21 °C envoyée"), why: tr("Dérogation de Jade jusqu'au prochain créneau"), link: "#/pieces/salon"),
            ActivityItem(at: now - 25 * m, kind: "alert", status: "info", title: tr("Fenêtre ouverte ? Chambre bleue"), why: tr("La pièce a perdu 1,2 °C en 10 min : chauffage en pause 15 min"), link: "#/pieces/chambre-bleue"),
            ActivityItem(at: now - 95 * m, kind: "command", status: "ok", title: tr("Radiateur cuisine : consigne 20 °C"), why: tr("Planning « Semaine type » : Confort"), link: "#/appareils/trv-cuisine"),
            ActivityItem(at: now - 96 * m, kind: "command", status: "ok", title: tr("Radiateur salon : consigne 21,5 °C"), why: tr("Planning « Semaine type » : Confort (corrigé par la sonde du salon)"), link: "#/appareils/trv-salon"),
            ActivityItem(at: now - 180 * m, kind: "command", status: "error", title: tr("Radiateur entrée : consigne 17 °C"), why: tr("La tête n'a pas répondu, nouvel essai dans 5 min"), link: "#/appareils/trv-entree"),
            ActivityItem(at: now - 185 * m, kind: "command", status: "ok", title: tr("Radiateur entrée : consigne 17 °C"), why: tr("Deuxième essai réussi"), link: "#/appareils/trv-entree"),
            ActivityItem(at: now - 6 * 60 * m, kind: "mode", status: "ok", title: tr("Maison en Présent"), why: tr("Jade, depuis l'iPhone"), link: nil),
            ActivityItem(at: now - 20 * 60 * m, kind: "account", status: "info", title: tr("Invitation de Famille Martin"), why: tr("Jade a invité martin@exemple.fr (Invité), lien à transmettre à la main"), link: nil),
            ActivityItem(at: now - 26 * 60 * m, kind: "alert", status: "error", title: tr("Chaudière"), why: tr("Elle a redémarré après une coupure de courant"), link: "#/energie"),
            ActivityItem(at: now - 2 * 24 * 60 * m, kind: "automation", status: "ok", title: tr("Scénario « Gel dehors : rallumer la chaudière » exécuté"), why: tr("Météo extérieure : 4,2 °C — prise rallumée, alerte envoyée"), link: "#/automatismes/gel-chaudiere"),
            ActivityItem(at: now - 5 * 24 * 60 * m, kind: "automation", status: "ok", title: tr("Scénario « Piles à surveiller » exécuté"), why: tr("vendredi à 18 h — alerte envoyée"), link: "#/automatismes/piles"),
        ]
        items.removeAll { $0.at < now - Double(days) * 86_400_000 }
        return items
    }

    // MARK: Automatismes et scènes

    func automations() async throws -> [Automation] {
        demoAutomations
    }

    func automationRuns() async throws -> [AutomationRun] {
        demoRuns
    }

    func automationCatalog() async throws -> AutomationCatalog {
        var sources: [CatalogSource] = [
            CatalogSource(deviceId: "outside", name: tr("Météo extérieure"), room: tr("Dehors"), kind: "sensor",
                          keys: [CatalogKey(key: "temperature", label: tr("Température extérieure"), unit: "°C", type: "number", states: nil)], actions: nil),
            CatalogSource(deviceId: "boiler", name: tr("Chaudière (brûleur)"), room: tr("Chaufferie"), kind: "other",
                          keys: [CatalogKey(key: "burnerOn", label: tr("Brûleur en marche"), unit: nil, type: "boolean", states: nil),
                                 CatalogKey(key: "health", label: tr("État"), unit: nil, type: "string",
                                            states: ["ok": tr("Normal"), "short-cycling": tr("Cycles courts"), "no-heat": tr("Ne démarre plus"), "ignition-failures": tr("Allumages ratés"), "off": tr("Hors tension")])],
                          actions: nil),
        ]
        for d in demoDevices {
            let keys = (d.entities ?? []).map { CatalogKey(key: $0.key, label: $0.label, unit: $0.unit, type: $0.type, states: $0.states) }
            sources.append(CatalogSource(deviceId: d.id, name: d.name, room: d.room, kind: d.kind, keys: keys, actions: nil))
        }
        return AutomationCatalog(sources: sources,
                                 scenes: demoScenes.map { CatalogScene(id: $0.id, name: $0.name) },
                                 rooms: rooms.map { CatalogRoom(id: $0.id, name: $0.name) })
    }

    func setAutomation(_ id: String, enabled: Bool) async throws {
        guard let i = demoAutomations.firstIndex(where: { $0.id == id }) else { throw APIError.server(status: 404, message: tr("Scénario inconnu")) }
        demoAutomations[i].enabled = enabled
    }

    func runAutomation(_ id: String) async throws -> RunResult {
        guard let i = demoAutomations.firstIndex(where: { $0.id == id }) else { throw APIError.server(status: 404, message: tr("Scénario inconnu")) }
        let now = Double(Fmt.ms(Date()))
        let run = AutomationRun(id: Double(demoRuns.count + 1), automationId: id, at: now, trigger: tr("lancé à la main"), status: "ok", detail: tr("actions exécutées"))
        demoRuns.insert(run, at: 0)
        demoAutomations[i].lastRunAt = now
        demoAutomations[i].lastStatus = "ok"
        return RunResult(status: "ok", run: run)
    }

    private func automation(_ id: String, from draft: JSONValue, lastRunAt: Double? = nil, lastStatus: String? = nil) -> Automation {
        Automation(id: id, name: draft["name"]?.string ?? tr("Nouveau scénario"), description: draft["description"]?.string,
                   enabled: draft["enabled"]?.bool ?? true,
                   trigger: draft["trigger"] ?? .null, extraTriggers: draft["extraTriggers"]?.array ?? [], conditions: draft["conditions"]?.array ?? [],
                   match: draft["match"]?.string ?? "all", actions: draft["actions"]?.array ?? [], elseActions: draft["elseActions"]?.array ?? [],
                   cooldownMinutes: draft["cooldownMinutes"]?.double, lastRunAt: lastRunAt, lastStatus: lastStatus)
    }

    func createAutomation(_ draft: JSONValue) async throws -> CreatedAutomation {
        let created = automation("auto-\(demoAutomations.count + 1)", from: draft)
        demoAutomations.append(created)
        return CreatedAutomation(id: created.id, name: created.name)
    }

    func updateAutomation(_ id: String, _ draft: JSONValue) async throws {
        guard let i = demoAutomations.firstIndex(where: { $0.id == id }) else { throw APIError.server(status: 404, message: tr("Scénario inconnu")) }
        demoAutomations[i] = automation(id, from: draft, lastRunAt: demoAutomations[i].lastRunAt, lastStatus: demoAutomations[i].lastStatus)
    }

    func deleteAutomation(_ id: String) async throws {
        demoAutomations.removeAll { $0.id == id }
    }

    func applyScene(_ id: String) async throws -> SceneApplyResult {
        guard let scene = demoScenes.first(where: { $0.id == id }) else { throw APIError.server(status: 404, message: tr("Scène inconnue")) }
        lastScene = LastScene(id: scene.id, at: Double(Fmt.ms(Date())))
        let applied = rooms.map { JSONValue.object(["device": .string("trv-\($0.id)"), "name": .string(tr("Radiateur \(midSentence($0.name))"))]) }
        return SceneApplyResult(applied: applied, skipped: [], failed: [])
    }

    // MARK: Comptes et profil

    func users() async throws -> UsersResponse {
        UsersResponse(users: demoAccounts, mail: MailState(configured: false), mode: "builtin")
    }

    func invite(_ request: InviteRequest) async throws -> InviteResult {
        let now = Double(Fmt.ms(Date()))
        let account = AccountView(id: "demo-\(demoAccounts.count + 1)", name: request.name, email: request.email, role: request.role,
                                  scope: request.role == "guest" ? "guest" : (request.role == "admin" ? "admin" : "member"), status: "invited",
                                  createdAt: now, lastLoginAt: nil, validFrom: request.validFrom.map { Double($0) }, validTo: request.validTo.map { Double($0) },
                                  rooms: request.rooms ?? [], bounds: Bounds(min: request.min ?? 17, max: request.max ?? 21), linkExpiresAt: now + 72 * 3_600_000)
        demoAccounts.append(account)
        if request.email.isEmpty && request.role != "admin" {
            // 1.32 — sans e-mail : un QR code d'accès.
            if let i = demoAccounts.indices.last { demoAccounts[i].email = nil; demoAccounts[i].linkExpiresAt = now + 24 * 3_600_000 }
            return InviteResult(user: demoAccounts.last, link: "https://maison.exemple.fr/#/rejoindre?jeton=demo-\(Int(now) % 100_000)",
                                expiresAt: now + 24 * 3_600_000, mail: nil, join: true, appReady: true)
        }
        return InviteResult(user: account, link: "https://maison.exemple.fr/#/invitation?jeton=demo-\(Int(now) % 100_000)",
                            expiresAt: now + 72 * 3_600_000, mail: MailResult(sent: false, error: tr("L'envoi d'e-mails n'est pas réglé")))
    }

    func resendInvite(_ id: String) async throws -> InviteResult {
        let now = Double(Fmt.ms(Date()))
        return InviteResult(user: demoAccounts.first(where: { $0.id == id }), link: "https://maison.exemple.fr/#/invitation?jeton=demo-renvoi",
                            expiresAt: now + 72 * 3_600_000, mail: MailResult(sent: false, error: tr("L'envoi d'e-mails n'est pas réglé")))
    }

    func revoke(_ id: String) async throws {
        if let i = demoAccounts.firstIndex(where: { $0.id == id }) { demoAccounts[i].status = "revoked" }
    }

    func rename(_ name: String) async throws {}

    func changePassword(current: String, new: String) async throws {}

    // MARK: Assistant

    func ask(_ request: AssistantRequest) async throws -> AssistantReply {
        let q = request.text.lowercased()
        func has(_ words: String...) -> Bool { words.contains(where: { q.contains($0) }) }
        if has("tous les", "matin", "every", "morning", "jeden", "morgen", "todos los", "todas las") {
            let draft = JSONValue.object([
                "name": .string(tr("Tous les jours à 7 h")),
                "trigger": .object(["type": .string("time"), "at": .string("07:00"), "days": .array([1, 2, 3, 4, 5, 6, 7].map { JSONValue.number(Double($0)) })]),
                "conditions": .array([]),
                "actions": .array([.object(["type": .string("heat"), "deviceId": .string("trv-salon"), "mode": .string("heat"), "setpoint": .number(20)])]),
                "cooldownMinutes": .number(5),
            ])
            return AssistantReply(text: tr("Voici le scénario que je te propose : tous les jours à 7 h, Salon à 20 °C. Ça te va ?"),
                                  cards: [AssistantCard(type: "automation", title: tr("Tous les jours à 7 h"), sentence: tr("Tous les jours à 7 h → Salon à 20 °C"), draft: draft)])
        }
        if has("brûleur", "préviens", "burner", "tell me", "warn", "brenner", "sag mir", "quemador", "avísame") {
            return AssistantReply(text: tr("Je te préviendrai si le brûleur n'a pas démarré depuis 2 h, quand une pièce demande de la chaleur."),
                                  cards: [AssistantCard(type: "boiler-alert", title: tr("Alerte chaudière"), alert: BoilerAlert(enabled: true, hours: 2, onlyWhenDemand: true, noPower: true))])
        }
        if has("chaudière", "boiler", "heizkessel", "heizung", "caldera") {
            return AssistantReply(text: tr("Elle fonctionne : 4 allumages dans la dernière heure. Brûleur actif en ce moment (207 W), courant sur la prise : oui. Aujourd'hui : 38 allumages, 5 h 12 de flamme."),
                                  cards: [AssistantCard(type: "link", label: tr("Voir la chaudière"), href: "#/energie")])
        }
        if has("mets", "degré", "set ", "degree", "stell", "grad", "pon ", "grado") {
            return AssistantReply(text: tr("Je fais ça : Salon à 20 °C ?"),
                                  cards: [AssistantCard(type: "actions", title: tr("Salon à 20 °C"), confirm: tr("Faire maintenant"), danger: false,
                                                        actions: [.object(["type": .string("heat"), "deviceId": .string("trv-salon"), "mode": .string("heat"), "setpoint": .number(20)])])])
        }
        if has("température", "salon", "temperature", "living", "temperatur", "wohnzimmer", "temperatura", "salón") {
            return AssistantReply(text: tr("Salon : 19,8 °C (consigne 21 °C, ça chauffe). Dehors : 6,7 °C."))
        }
        return AssistantReply(text: tr("Je n'ai pas compris. Essaie une phrase simple, par exemple :"),
                              suggestions: [tr("La chaudière fonctionne ?"), tr("Mets la cuisine à 20 degrés")])
    }

    func runActions(_ actions: [JSONValue]) async throws -> AssistantRunResult {
        AssistantRunResult(done: actions.map { _ in tr("Radiateur salon : mode heat, 20 °C") }, errors: [])
    }

    var webBase: URL { URL(string: ServerAddress.defaultAddress)! }
}
