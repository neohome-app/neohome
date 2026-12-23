import Foundation
import Testing
@testable import NeoHome

// Tests des écrans ajoutés en 1.1 : vraies réponses du serveur (Fixtures/, voir ios/README.md),
// règles du planning, phrases des scénarios, mode démo.

@Suite("1.1 — Planning")
struct PlanningTests {
    @Test("Programmes, températures et pièces (GET /api/heating)")
    func overview() throws {
        let heating = try Fixture.decode(HeatingOverview.self, "heating-programs")
        let programs = try #require(heating.programs)
        #expect(programs.map(\.id) == ["semaine-type", "chambre", "maison-vide"])
        #expect(programs[1].slots(6).map(\.at) == ["08:30", "10:00", "20:30", "23:00"])
        #expect(heating.temps == PresetTemps(comfort: 20, eco: 17, night: 16, frost: 8))
        let rooms = try #require(heating.rooms)
        #expect(rooms.first(where: { $0.room == "chambre-rdc" })?.programId == "chambre")
        #expect(rooms.first(where: { $0.room == "technique" })?.heaters == 0)
        let saved = try Fixture.decode(HeatingProgram.self, "program-saved")
        #expect(saved.name == "Maison vide")
    }

    @Test("Bandes d'une journée : la nuit commence avec le dernier réglage de la veille")
    func segments() throws {
        let programs = try #require(try Fixture.decode(HeatingOverview.self, "heating-programs").programs)
        let week = programs[0]
        let monday = Planning.segments(week, day: 1)
        #expect(monday.map(\.from) == [0, 390, 510, 1050, 1350])
        #expect(monday.map(\.preset) == [.night, .comfort, .eco, .comfort, .night])
        #expect(monday.last?.to == 1440)
        let saturday = Planning.segments(programs[1], day: 6)
        #expect(saturday.map(\.from) == [0, 510, 600, 1230, 1380])
        let empty = Planning.segments(programs[2], day: 3)
        #expect(empty.count == 1)
        #expect(empty.first?.preset == .frost)
    }

    @Test("Édition d'une journée : tri, doublons, copie vers d'autres jours")
    func editing() {
        let slots = [ProgramSlot(at: "17:30", preset: "comfort"), ProgramSlot(at: "06:30", preset: "comfort"),
                     ProgramSlot(at: "17:30", preset: "eco"), ProgramSlot(at: "25:00", preset: "night")]
        let clean = Planning.cleaned(slots)
        #expect(clean.map(\.at) == ["06:30", "17:30"])
        let program = HeatingProgram(id: "p", name: "P", days: ["1": [], "2": []])
        let copied = Planning.applying(slots, to: [1, 3, 5], in: program)
        #expect(copied.slots(3).map(\.at) == ["06:30", "17:30"])
        #expect(copied.slots(2).isEmpty)
        #expect(Planning.minutes("06:30") == 390)
        #expect(Planning.minutes("6h") == nil)
        #expect(Planning.hhmm(1350) == "22:30")
        #expect(Planning.range(.frost) == 5...12)
    }

    @Test("Requêtes : programme, affectation, sonde")
    func requests() throws {
        let body = ProgramBody(name: "Chambre", days: ["1": [ProgramSlot(at: "07:00", preset: "comfort")]])
        let json = try #require(String(data: try JSONEncoder().encode(body), encoding: .utf8))
        #expect(json.contains("\"1\":[{"))
        let manual = try #require(String(data: try JSONEncoder().encode(AssignBody(programId: nil)), encoding: .utf8))
        #expect(manual == "{\"programId\":null}")
        let none = SensorSettings(referenceSensor: nil, correction: false, windowDetection: false)
        let sensorJSON = try #require(String(data: try JSONEncoder().encode(none), encoding: .utf8))
        #expect(sensorJSON.contains("\"referenceSensor\":null"))
        let temps = try JSONSerialization.jsonObject(with: try JSONEncoder().encode(PresetTemps(comfort: 20.5, eco: 17, night: 16, frost: 8))) as? [String: Any]
        #expect(temps?["comfort"] as? Double == 20.5)
    }

    @Test("Sonde de la pièce : réglage et choix possibles")
    func sensor() throws {
        let config = try Fixture.decode(SensorConfig.self, "room-sensor-settings")
        #expect(config.settings.referenceSensor == SensorRef(deviceId: "th-cuisine", key: "temperature"))
        #expect(config.settings.correction)
        #expect(config.candidates.filter { $0.here == true }.count == 2)
        #expect(config.candidates[0].title == "Thermomètre cuisine · 18,6\u{00A0}°C")
        #expect(config.candidates[1].title.contains("Sonde externe"))
        #expect(config.candidates[2].title.hasSuffix("(Salon)"))
    }
}

@Suite("1.1 — Pièce et appareils")
struct DeviceTests {
    @Test("Fiche d'une pièce : historique et appareils")
    func roomDetail() throws {
        let detail = try Fixture.decode(RoomDetail.self, "room-detail")
        #expect(detail.room.id == "salon")
        #expect(detail.devices.map(\.id) == ["trv-salon"])
        let history = try #require(detail.history)
        #expect(history.range == "6h")
        #expect(history.temperature.count == 38)
        #expect(history.temperature.first?.v == 19.3)
        #expect(history.setpoint?.map(\.v) == [19, 16, 19, 16])
        let burner = history.burner ?? []
        #expect(burner.count == 97)
        let end = (burner.last?.t ?? 0) + 60_000
        let bands = ChartMath.burnerBands(burner, end: end)
        #expect(!bands.isEmpty)
        #expect(bands.allSatisfy { $0.upperBound >= $0.lowerBound })
    }

    @Test("Plages du brûleur regroupées à moins de 20 min d'écart")
    func bands() {
        let m = 60_000.0
        let points = [ChartPoint(t: 0, v: 1), ChartPoint(t: 5 * m, v: 0), ChartPoint(t: 15 * m, v: 1), ChartPoint(t: 20 * m, v: 0),
                      ChartPoint(t: 60 * m, v: 1)]
        let bands = ChartMath.burnerBands(points, end: 70 * m)
        #expect(bands == [0...(20 * m), (60 * m)...(70 * m)])
        #expect(ChartMath.domain([17.2, 19.8]) == 16...21)
        #expect(ChartMath.extended([ChartPoint(t: 0, v: 19)], to: 10).last == ChartPoint(t: 10, v: 19))
    }

    @Test("Appareils : relevés, commandes, entités")
    func devices() throws {
        let list = try Fixture.decode([NeoDevice].self, "devices")
        #expect(list.count == 8)
        let salon = try #require(list.first(where: { $0.id == "trv-salon" }))
        #expect(salon.isHeater)
        #expect(salon.number("temperature") == 19.1)
        #expect(salon.currentMode == "heat")
        #expect(salon.modeLabel("eco") == "Éco")
        #expect(salon.controls?.setpoint == SetpointControl(min: 8, max: 28, step: 0.5))
        #expect(salon.controls?.modes == ["heat", "eco", "boost", "off"])
        #expect(salon.batteries == [BatteryLevel(label: "Batterie", value: 80)])
        #expect(salon.lowBattery == false)
        #expect(salon.statusLabel == "En ligne")
        #expect(salon.summary == "19,1° · consigne 19\u{00A0}°C")
        #expect(salon.profile?.notes?.first?.contains("AA") == true)
        let mode = try #require(salon.entities?.first(where: { $0.key == "mode" }))
        #expect(mode.valueText == "Confort")
        let temperature = try #require(salon.entities?.first(where: { $0.key == "temperature" }))
        #expect(temperature.valueText == "19,1\u{00A0}°C")
        let isLow = try #require(salon.entities?.first(where: { $0.key == "zw:128-0-isLow" }))
        #expect(isLow.valueText == "non")
        let plug = try #require(list.first(where: { $0.id == "plug-chaudiere" }))
        #expect(plug.critical == true)
        #expect(plug.controls?.power == true)
        #expect(plug.summary == "allumée · 63\u{00A0}W")
    }

    @Test("Historique, commande, relecture, ping")
    func actions() throws {
        let history = try Fixture.decode(DeviceHistory.self, "device-history")
        #expect(history.points.count == 145)
        #expect(history.points.first?.v == 18)
        let refresh = try Fixture.decode(RefreshResult.self, "device-refresh")
        #expect(refresh.refreshed?.contains("temperature") == true)
        #expect(try Fixture.decode(PingResult.self, "device-ping").alive == true)
        #expect(try Fixture.decode(ServerError.self, "error-confirm-power").error?.contains("Confirme") == true)
        let command = DeviceCommand(action: "setpoint", value: .number(19.5), confirm: nil)
        #expect(String(data: try JSONEncoder().encode(command), encoding: .utf8)?.contains("\"value\":19.5") == true)
        let power = try JSONSerialization.jsonObject(with: try JSONEncoder().encode(DeviceCommand(action: "power", value: .bool(false), confirm: true))) as? [String: Any]
        #expect(power?["confirm"] as? Bool == true)
        #expect(power?["value"] as? Bool == false)
    }

    @Test("Pas de consigne d'une tête : arrondi et bornes")
    func steps() {
        let control = SetpointControl(min: 8, max: 28, step: 0.5)
        #expect(DeviceRules.stepped(19, direction: 1, control: control) == 19.5)
        #expect(DeviceRules.stepped(19.2, direction: -1, control: control) == 18.5)
        #expect(DeviceRules.stepped(28, direction: 1, control: control) == 28)
        #expect(DeviceRules.stepped(8, direction: -1, control: control) == 8)
    }
}

@Suite("1.1 — Énergie, météo, santé")
struct EnergyTests {
    @Test("Chaudière (GET /api/boiler)")
    func boiler() throws {
        let r = try Fixture.decode(BoilerReport.self, "boiler")
        #expect(r.health == "short-cycling")
        #expect(r.today?.cycles == 142)
        #expect(r.lastHour?.starts?.count == 9)
        #expect(r.thresholds?.levels?.burn == 207)
        #expect(r.daily?.map(\.cycles) == [4, 145, 144, 142])
        #expect(r.powerHourStart?.v == 204)
        #expect(r.alert == BoilerAlert(enabled: true, hours: 2, onlyWhenDemand: true, noPower: true))
        #expect((r.timeline ?? []).allSatisfy { $0.end >= $0.start })
        #expect(BoilerText.duration(minutes: 535) == "8 h 55")
        #expect(BoilerText.duration(minutes: 42) == "42 min")
        #expect(BoilerText.health("short-cycling") == "Cycles courts")
    }

    @Test("Compte à rebours de l'arrivée prévue")
    func countdown() {
        #expect(Fmt.countdown(47 * 3600) == "1 j 23 h")
        #expect(Fmt.countdown(48 * 3600) == "2 j")
        #expect(Fmt.countdown(5 * 3600 + 12 * 60) == "5 h 12 min")
        #expect(Fmt.countdown(5 * 3600 + 5 * 60) == "5 h 05 min")
        #expect(Fmt.countdown(3 * 3600) == "3 h")
        #expect(Fmt.countdown(12 * 60) == "12 min")
        #expect(Fmt.countdown(20) == "moins d'une minute")
        #expect(Fmt.countdown(-5) == "moins d'une minute")
    }

    @Test("Radiateur de décharge (GET et PUT /api/heating/relief)")
    func relief() throws {
        let json = #"{"deviceId":"trv-douche","phase":"open","active":"trv-douche","parked":null,"cutAt":null,"boilerOn":true,"text":"Radiateur douche ouvert depuis 22:10 : toutes les autres vannes sont fermées.","candidates":[{"id":"trv-douche","name":"Radiateur douche","room":"Salle de douche","battery":80},{"id":"trv-salon","name":"Radiateur salon","room":"Salon","battery":null}]}"#
        let r = try JSONDecoder().decode(ReliefStatus.self, from: Data(json.utf8))
        #expect(r.deviceId == "trv-douche")
        #expect(r.phase == "open")
        #expect(r.candidates?.map(\.id) == ["trv-douche", "trv-salon"])
        #expect(r.candidates?.first?.battery == 80)
        #expect(r.candidates?.last?.battery == nil)
        // « Aucun » envoie bien la clé à null (sinon le serveur refuse la requête).
        let body = try JSONEncoder().encode(ReliefBody(deviceId: nil))
        #expect(String(decoding: body, as: UTF8.self) == #"{"deviceId":null}"#)
    }

    @Test("Électricité : Linky relié ou pas")
    func linky() throws {
        let s = try Fixture.decode(LinkySummary.self, "linky")
        #expect(s.configured)
        #expect(s.lastDay?.kWh == 9.63)
        #expect(s.daily?.count == 61)
        #expect(s.curve?.count == 96)
        #expect(s.index?.value["Total"]?.wh == 28_282_000)
        #expect(s.trendPercent == 0)
        let empty = try Fixture.decode(LinkySummary.self, "linky-empty")
        #expect(empty.configured == false)
        #expect(empty.trendPercent == nil)
    }

    @Test("Simulation des contrats")
    func tariffs() throws {
        let sim = try Fixture.decode(TariffSimulation.self, "tariffs")
        #expect(sim.ready)
        #expect(sim.now?.best == "tempo")
        #expect(sim.now?.option("hc").total == 845.51)
        #expect(sim.tempoDays?["3"] == 10)
        let notReady = try Fixture.decode(TariffSimulation.self, "tariffs-not-ready")
        #expect(notReady.ready == false)
        #expect(notReady.reason?.contains("semaine") == true)
        #expect(Fmt.euros(837.44) == "837\u{00A0}€")
        #expect(Fmt.kwh(2492.25) == "2\u{202F}492\u{00A0}kWh")
        #expect(Fmt.kwh(9.63) == "9,6\u{00A0}kWh")
        #expect(Fmt.grouped(-12345.6) == "-12\u{202F}346")
    }

    @Test("Météo : prévisions et ce qu'elles impliquent")
    func weather() throws {
        let w = try Fixture.decode(WeatherReport.self, "weather")
        #expect(w.current.temp == 8.6)
        #expect(w.hourly.count == 50)
        #expect(w.daily.count == 8)
        #expect(w.daily[3].tmin == -3.1)
        #expect(w.outlook?.frostDays?.count == 3)
        #expect(w.outlook?.coldest?.date == "2026-11-01")
        #expect(w.outlook?.level == "watch")
        #expect(DayLabel.relative("2026-11-01", index: 0) == "Aujourd'hui")
        #expect(DayLabel.relative("2026-11-01", index: 1) == "Demain")
        #expect(DayLabel.relative("2026-11-01", index: 3) == "Dimanche 1")
    }

    @Test("Santé de l'installation")
    func health() throws {
        let r = try Fixture.decode(HealthReport.self, "health-report")
        #expect(r.level == "ok")
        #expect(r.summary == "Tout va bien")
        #expect(r.items.filter { $0.group == "systeme" }.count == 4)
        #expect(r.items.first?.href == "#/electricite")
        #expect(r.batteries?.isEmpty == true)
        #expect(r.system?.version == "0.1.0")
    }
}

@Suite("1.1 — Activité, automatismes, scènes")
struct AutomationTests {
    @Test("Activité groupée par jour, filtre par type")
    func activity() throws {
        let items = try Fixture.decode([ActivityItem].self, "activity")
        #expect(items.count == 23)
        #expect(Set(items.map(\.kind)) == ["command", "automation", "alert"])
        let commands = items.filter { ActivityFilter.command.matches($0) }
        #expect(commands.allSatisfy { $0.kind == "command" })
        #expect(items.filter { ActivityFilter.all.matches($0) }.count == 23)
        let paris = TimeZone(identifier: "Europe/Paris")!
        let days = ActivityGrouping.days(items, timeZone: paris)
        #expect(days.count == 1)
        #expect(days.first?.title == "Jeudi 29 octobre")
    }

    @Test("Scénarios en phrases (Quand / Si / Alors)")
    func describe() throws {
        let list = try Fixture.decode([Automation].self, "automations")
        let catalog = try Fixture.decode(AutomationCatalog.self, "automations-catalog")
        #expect(catalog.sources.count == 10)
        let gel = try #require(list.first(where: { $0.id == "gel-chaudiere" }))
        let s = AutomationText.describe(gel, catalog: catalog)
        #expect(s.when == "Météo extérieure : température extérieure passe sous 5 °C")
        #expect(s.ifs == ["Prise chaudière est coupée"])
        #expect(s.thens == ["rallumer la chaudière", "m'alerter"])
        let defaut = try #require(list.first(where: { $0.id == "chaudiere-defaut" }))
        #expect(AutomationText.describe(defaut, catalog: catalog).when == "Chaudière (brûleur) : état devient « allumages ratés »")
        let matin = try #require(list.first(where: { $0.id == "confort-matin" }))
        let m = AutomationText.describe(matin, catalog: catalog)
        #expect(m.when == "en semaine à 6 h 30")
        #expect(m.thens == ["scène Confort"])
        #expect(AutomationText.days([6, 7]) == "le week-end")
        #expect(AutomationText.days([1, 3]) == "lun, mer")
    }

    @Test("Journal et lancement à la main")
    func runs() throws {
        let runs = try Fixture.decode([AutomationRun].self, "automation-runs")
        #expect(runs.first?.automationId == "chaudiere-defaut")
        let run = try Fixture.decode(RunResult.self, "automation-run")
        #expect(run.status == "ok")
        #expect(run.run?.detail == "alerte envoyée")
        #expect(String(data: try JSONEncoder().encode(EnabledBody(enabled: false)), encoding: .utf8) == "{\"enabled\":false}")
    }

    @Test("Modèles prêts à l'emploi")
    func templates() throws {
        let catalog = try Fixture.decode(AutomationCatalog.self, "automations-catalog")
        let piles = try AutomationTemplates.draft("piles", catalog: catalog)
        let expr = piles["conditions"]?.array?.first?["expr"]?.string ?? ""
        #expect(expr.contains("{trv-salon.battery}"))
        #expect(expr.hasSuffix("< 20"))
        #expect(piles["trigger"]?["type"]?.string == "time")
        let empty = AutomationCatalog(sources: [], scenes: nil, rooms: nil)
        #expect(throws: (any Error).self) { try AutomationTemplates.draft("piles", catalog: empty) }
        let rouge = try AutomationTemplates.draft("rouge", catalog: nil)
        #expect(rouge["trigger"]?["colors"]?.array == [.number(3)])
    }

    @Test("Scènes et leur application")
    func scenes() throws {
        let scenes = try Fixture.decode([NeoScene].self, "scenes")
        #expect(scenes.map(\.id) == ["confort", "eco", "absence", "horsgel"])
        #expect(scenes[0].symbol == "sun.max.fill")
        #expect(scenes[0].subtitle == "Toute la maison à 19 °C")
        let home = try Fixture.decode(HomeData.self, "home-admin")
        #expect(home.scenes?.count == 4)
        #expect(home.boiler?.today?.cycles == 132)
        let result = try Fixture.decode(SceneApplyResult.self, "scene-apply")
        #expect(result.message("Éco") == "Éco : 5 appareils réglés")
    }
}

@Suite("1.1 — Comptes et assistant")
struct AccountTests {
    @Test("Liste des comptes et invitation")
    func accounts() throws {
        let r = try Fixture.decode(UsersResponse.self, "users")
        #expect(r.users.map(\.name) == ["Alex", "Sam", "Famille Martin"])
        #expect(r.users[2].roleLabel == "Invité")
        #expect(r.users[2].statusLabel == "Invité")
        #expect(r.users[2].rooms == ["salon", "chambre-rdc"])
        #expect(r.mail?.configured == false)
        #expect(r.mode == "builtin")
        let invite = try Fixture.decode(InviteResult.self, "user-invite")
        #expect(invite.link.hasPrefix("https://chalet.exemple.fr/#/invitation?jeton="))
        #expect(invite.mail?.sent == false)
        #expect(invite.user?.bounds == Bounds(min: 17, max: 21))
    }

    @Test("Invitation : les champs d'invité seulement pour un invité")
    func inviteRequest() throws {
        let member = InviteRequest(name: "Sam", email: "sam@exemple.fr", role: "member")
        let json = try JSONSerialization.jsonObject(with: try JSONEncoder().encode(member)) as? [String: Any]
        #expect(json?.keys.sorted() == ["email", "name", "role"])
        let guest = InviteRequest(name: "Martin", email: "m@exemple.fr", role: "guest", validFrom: 1_793_380_000_000, validTo: 1_793_600_000_000,
                                  rooms: ["salon"], min: 17, max: 21)
        let guestJSON = try #require(String(data: try JSONEncoder().encode(guest), encoding: .utf8))
        #expect(guestJSON.contains("\"validFrom\":1793380000000"))
        #expect(guestJSON.contains("\"rooms\":[\"salon\"]"))
    }

    @Test("Assistant : réponses, cartes et propositions")
    func assistant() throws {
        let text = try Fixture.decode(AssistantReply.self, "assistant-text")
        #expect(text.cards?.first?.type == "link")
        #expect(text.cards?.first?.href == "#/energie")
        let actions = try Fixture.decode(AssistantReply.self, "assistant-actions")
        #expect(actions.cards?.first?.actions?.first?["setpoint"]?.double == 20)
        #expect(actions.cards?.first?.confirm == "Faire maintenant")
        let auto = try Fixture.decode(AssistantReply.self, "assistant-auto")
        let draft = try #require(auto.cards?.first?.draft)
        #expect(draft["trigger"]?["at"]?.string == "07:00")
        // Le brouillon repart tel quel vers POST /api/automations.
        let again = try JSONDecoder().decode(JSONValue.self, from: try JSONEncoder().encode(draft))
        #expect(again == draft)
        let alert = try Fixture.decode(AssistantReply.self, "assistant-alert")
        #expect(alert.cards?.first?.alert?.hours == 2)
        let run = try Fixture.decode(AssistantRunResult.self, "assistant-run")
        #expect(run.done.count == 1)
        #expect(run.errors.isEmpty)
    }

    @Test("Valeurs JSON quelconques")
    func json() throws {
        let raw = Data("{\"a\":true,\"b\":1.5,\"c\":\"x\",\"d\":[1,null],\"e\":{\"f\":0}}".utf8)
        let v = try JSONDecoder().decode(JSONValue.self, from: raw)
        #expect(v["a"]?.bool == true)
        #expect(v["b"]?.double == 1.5)
        #expect(v["c"]?.string == "x")
        #expect(v["d"]?.array == [.number(1), .null])
        #expect(v["e"]?["f"]?.int == 0)
        #expect(JSONValue.number(19.5).display == "19,5")
        #expect(JSONValue.bool(false).display == "non")
    }
}

@Suite("1.1 — Mode démo")
struct DemoPlusTests {
    @Test("Chaque nouvel écran a ses données de démonstration")
    func screens() async throws {
        let demo = DemoAPI(guest: false)
        let heating = try await demo.heating()
        #expect(heating.programs?.count == 3)
        #expect(heating.rooms?.first(where: { $0.room == "chambre-bleue" })?.programName == "Chambre")
        let detail = try await demo.roomDetail("salon", range: .h24)
        #expect(!(detail.history?.temperature.isEmpty ?? true))
        #expect(detail.devices.contains { $0.id == "trv-salon" })
        let devices = try await demo.devices()
        #expect(devices.count >= 9)
        let boiler = try await demo.boiler()
        #expect(boiler.lastHour?.starts?.count == 4)
        let linky = try await demo.linky()
        #expect(linky.configured)
        let tariffs = try await demo.tariffs()
        #expect(tariffs.now?.best == "tempo")
        let weather = try await demo.weather()
        #expect(weather.daily.count == 7)
        let health = try await demo.health()
        #expect(health.batteries?.count == 1)
        let activity = try await demo.activity(days: 1)
        #expect(!activity.isEmpty)
        let automations = try await demo.automations()
        #expect(automations.count == 4)
        let users = try await demo.users()
        #expect(users.users.count == 3)
        let sensor = try await demo.sensorConfig(room: "salon")
        #expect(sensor.settings.referenceSensor != nil)
        let reply = try await demo.ask(AssistantRequest(text: "La chaudière fonctionne ?", previous: nil))
        #expect(reply.cards?.first?.type == "link")
        let home = try await demo.home()
        #expect(home.scenes?.count == 4)
    }

    @Test("Les actions de démo changent bien la maison")
    func actions() async throws {
        let demo = DemoAPI(guest: false)
        try await demo.assignProgram(room: "salon", programId: nil)
        let salon = try await demo.roomView("salon")
        #expect(salon.programId == nil)
        try await demo.savePresets(PresetTemps(comfort: 21, eco: 17, night: 16, frost: 8))
        let heating = try await demo.heating()
        #expect(heating.temps?.comfort == 21)
        await #expect(throws: APIError.self) {
            try await demo.command(device: "plug-chaudiere", DeviceCommand(action: "power", value: .bool(false), confirm: nil))
        }
        try await demo.command(device: "plug-chaudiere", DeviceCommand(action: "power", value: .bool(false), confirm: true))
        let devices = try await demo.devices()
        #expect(devices.first(where: { $0.id == "plug-chaudiere" })?.flag("on") == false)
        let result = try await demo.applyScene("eco")
        #expect(result.applied.count == 7)
        let home = try await demo.home()
        #expect(home.lastScene?.id == "eco")
        try await demo.setAutomation("confort-matin", enabled: true)
        let automations = try await demo.automations()
        #expect(automations.first(where: { $0.id == "confort-matin" })?.enabled == true)
        let invite = try await demo.invite(InviteRequest(name: "Léa", email: "lea@exemple.fr", role: "member"))
        #expect(invite.user?.scope == "member")
    }

    @Test("Sans « -demo », l'app démarre sur l'accueil")
    func startScreen() {
        let start = DemoMode.startScreen
        #expect(start.tab == 0)
        #expect(start.path.isEmpty)
    }
}

@Suite("1.3 — Prises, sonde de la pièce, alertes")
struct PlugSensorTests {
    @Test("Prix moyen du kWh d'après le contrat (GET /api/tariffs)")
    func price() throws {
        let sim = try Fixture.decode(TariffSimulation.self, "tariffs")
        #expect(sim.settings?.averagePrice(month: 6) == 0.2001)
        let hc = TariffContract(option: "hc", hc: [["22:00", "06:00"]], hcWinter: nil,
                                prices: TariffPrices(base: 0.2, hp: 0.24, hc: 0.12))
        let value = try #require(hc.averagePrice(month: 6))
        #expect(abs(value - (8 * 0.12 + 16 * 0.24) / 24) < 0.000001)
        #expect(TariffContract.minutes("22:30") == 1350)
    }

    @Test("Moyenne d'une prise pondérée par la durée, couleur et unités")
    func plug() {
        let now = Date()
        let end = Double(Fmt.ms(now))
        let avg = PlugMath.average([ChartPoint(t: end - 7_200_000, v: 100), ChartPoint(t: end - 3_600_000, v: 0)], now: now)
        #expect(avg?.hours == 2)
        #expect(avg?.watts == 50)
        #expect(PlugMath.average([ChartPoint(t: end, v: 1)], now: now) == nil)
        #expect(PlugMath.unit(1500) == "kW")
        #expect(PlugMath.unit(207) == "W")
        #expect(PlugMath.wattsText(207) == "207")
    }

    @Test("Thermomètre et confort de l'humidité")
    func sensor() async throws {
        #expect(SensorMath.columnTop(5) == 124)
        #expect(SensorMath.columnTop(30) == 16)
        #expect(SensorMath.columnTop(40) == 16)
        #expect(SensorMath.comfort(25) == "très sec")
        #expect(SensorMath.comfort(35) == "un peu sec")
        #expect(SensorMath.comfort(48) == "confortable")
        #expect(SensorMath.comfort(65) == "un peu humide")
        #expect(SensorMath.comfort(80) == "humide")
        let demo = DemoAPI(guest: false)
        let detail = try await demo.roomDetail("salon", range: .h24)
        #expect(detail.devices.contains { $0.isPlug })
        #expect(detail.devices.first(where: { $0.id == "th-salon" })?.number("humidity") == 48)
        #expect(try Fixture.decode(RemovedCount.self, "notifications-cleared").removed == 3)
        #expect(try await demo.clearNotifications() == 3)
        #expect(try await demo.notifications().isEmpty)
    }
}

@Suite("1.4 — Connexion sans rien taper, démo, scènes")
struct OnboardingTests {
    @Test("Lien neohome://connect : adresse https obligatoire, e-mail facultatif")
    func connectLink() throws {
        let link = try #require(ConnectLink(url: URL(string: "neohome://connect?server=https%3A%2F%2Fmaison.exemple.fr%2F&email=toi%40exemple.fr")!))
        #expect(link.server.absoluteString == "https://maison.exemple.fr")
        #expect(link.email == "toi@exemple.fr")
        #expect(ConnectLink(url: URL(string: "neohome://connect?server=maison.exemple.fr")!)?.server.absoluteString == "https://maison.exemple.fr")
        #expect(ConnectLink(url: URL(string: "neohome://connect?server=maison.exemple.fr&email=pas-un-mail")!)?.email == nil)
        #expect(ConnectLink(url: URL(string: "neohome://connect?server=http%3A%2F%2Fmaison.exemple.fr")!) == nil)
        #expect(ConnectLink(url: URL(string: "neohome://autre?server=maison.exemple.fr")!) == nil)
        #expect(ConnectLink(url: URL(string: "neohome://connect")!) == nil)
    }

    @Test("QR code d'accès (1.31) : page Rejoindre de la maison, ou lien neohome://join")
    func joinLink() throws {
        let tok = "Hxr7okkF-nA6szMk8sMRabc"
        let web = try #require(JoinLink(text: "https://21.neohome.fr/#/rejoindre?jeton=\(tok)"))
        #expect(web.server.absoluteString == "https://21.neohome.fr")
        #expect(web.token == tok)
        // Par le relais : le chemin de la maison est gardé.
        let relay = try #require(JoinLink(text: "https://relais.neohome.fr/m/abc123def456/#/rejoindre?jeton=\(tok)"))
        #expect(relay.server.absoluteString + "/api/auth/join" == "https://relais.neohome.fr/m/abc123def456/api/auth/join")
        let app = try #require(JoinLink(url: URL(string: "neohome://join?server=https%3A%2F%2F21.neohome.fr&token=\(tok)")!))
        #expect(app == web)
        #expect(JoinLink(text: "neohome://join?server=https%3A%2F%2F21.neohome.fr&token=\(tok)") == web)
        // Refusés : http (l'appli exige https), sans jeton, jeton trop court, autre QR code.
        #expect(JoinLink(text: "http://neohome.local:8080/#/rejoindre?jeton=\(tok)") == nil)
        #expect(JoinLink(text: "https://21.neohome.fr/#/rejoindre") == nil)
        #expect(JoinLink(text: "https://21.neohome.fr/#/rejoindre?jeton=abc") == nil)
        #expect(JoinLink(text: "MT:Y.K9042C00KA0648G00") == nil)
        #expect(JoinLink(url: URL(string: "neohome://connect?server=https%3A%2F%2F21.neohome.fr")!) == nil)
    }

    @Test("1.32 : invitation sans e-mail → QR code d'accès (démo), et le QR se fabrique sur le téléphone")
    func inviteByQR() async throws {
        let demo = DemoAPI(guest: false)
        let r = try await demo.invite(InviteRequest(name: "Lucas", email: "", role: "member"))
        #expect(r.join == true)
        #expect(r.link.contains("#/rejoindre?jeton="))
        #expect(r.user?.byQR == true)
        let mail = try await demo.invite(InviteRequest(name: "Léa", email: "lea@exemple.fr", role: "member"))
        #expect(mail.join != true)
        #expect(mail.user?.byQR == false)
        #expect(QRCodeImage.make(r.link) != nil)
    }

    @Test("Absence et Hors-gel ne sont pas répétés dans les scènes (déjà en modes)")
    func scenesWithoutModes() {
        let names = ["Confort", "Éco", "Absence", "Hors-gel", "hors gel", "Absent longtemps", "Soirée"]
        let kept = names.map { NeoScene(id: $0, name: $0) }.filter { !$0.duplicatesHouseMode }.map(\.name)
        #expect(kept == ["Confort", "Éco", "Soirée"])
    }

    @Test("La démo s'ouvre et se referme depuis l'écran de connexion")
    @MainActor
    func demoRoundTrip() async {
        let model = AppModel(api: LiveAPI(baseURL: URL(string: "https://maison.exemple.fr")!), isDemo: false)
        model.phase = .login
        await model.enterDemo()
        #expect(model.isDemo && model.phase == .ready && model.user != nil)
        model.open(URL(string: "neohome://connect?server=https%3A%2F%2Fmaison.exemple.fr&email=toi%40exemple.fr")!)
        #expect(!model.isDemo && model.phase == .login)
        #expect(model.prefillServer == "https://maison.exemple.fr" && model.prefillEmail == "toi@exemple.fr")
    }
}

@Suite("1.5 — Écrire un scénario dans l'appli")
struct AutomationEditorTests {
    private static let temp = CatalogKey(key: "temperature", label: "Température", unit: "°C", type: "number", states: nil)
    private static let catalog = AutomationCatalog(
        sources: [
            CatalogSource(deviceId: "sonde-salon", name: "Sonde t° Salon", room: "Salon", kind: "sensor", keys: [temp], actions: nil),
            CatalogSource(deviceId: "trv-cuisine", name: "Radiateur cuisine", room: "Salon", kind: "trv", keys: [temp], actions: nil),
            CatalogSource(deviceId: "trv-lucas", name: "Radiateur chambre Lucas", room: "Étage", kind: "trv", keys: [temp], actions: nil),
            CatalogSource(deviceId: "outside", name: "Météo extérieure", room: "Dehors", kind: "sensor",
                          keys: [CatalogKey(key: "temperature", label: "Température extérieure", unit: "°C", type: "number", states: nil)], actions: nil),
            CatalogSource(deviceId: "plug-chaudiere", name: "Prise chaudière", room: "Technique", kind: "boiler-plug",
                          keys: [CatalogKey(key: "on", label: "Allumée", unit: nil, type: "boolean", states: nil)], actions: .object(["power": .bool(true)])),
        ],
        scenes: [CatalogScene(id: "confort", name: "Confort")],
        rooms: []
    )

    private func below(_ device: String) -> JSONValue {
        .object(["type": .string("threshold"), "deviceId": .string(device), "key": .string("temperature"), "op": .string("below"), "value": .number(7), "hysteresis": .number(1)])
    }

    private func at(_ time: String, days: [Int] = [1, 2, 3, 4, 5, 6, 7]) -> JSONValue {
        .object(["type": .string("time"), "at": .string(time), "days": .array(days.map { .number(Double($0)) })])
    }

    private func atLeast(_ device: String, _ value: Double) -> JSONValue {
        .object(["type": .string("value"), "deviceId": .string(device), "key": .string("temperature"), "op": .string(">="), "value": .number(value)])
    }

    @Test("Pièces et heures regroupées dans les phrases")
    func grouping() {
        let c = Self.catalog
        #expect(AutomationText.shortName("Sonde t° Salon") == "Salon")
        #expect(AutomationText.shortName("Radiateur chambre Lucas") == "Chambre Lucas")
        #expect(AutomationText.shortName("Prise chaudière") == "Prise chaudière")
        #expect(AutomationText.groupedTriggers([below("sonde-salon"), below("trv-cuisine"), below("trv-lucas")], c)
            == ["une pièce passe sous 7 °C (Salon, Cuisine et Chambre Lucas)"])
        #expect(AutomationText.groupedTriggers(["02:00", "06:00", "10:00", "14:00", "18:00", "22:00"].map { at($0) }, c)
            == ["toutes les 4 h (2 h, 6 h, 10 h, 14 h, 18 h et 22 h)"])
        #expect(AutomationText.groupedTriggers([at("06:30", days: [1, 2, 3, 4, 5]), at("18:00", days: [1, 2, 3, 4, 5]), at("09:00", days: [6, 7])], c)
            == ["en semaine à 6 h 30 et 18 h", "le week-end à 9 h"])
        let conditions: [JSONValue] = [
            .object(["type": .string("mode"), "is": .array([.string("frost")])]),
            atLeast("sonde-salon", 8), atLeast("trv-cuisine", 8), atLeast("trv-lucas", 9.5),
        ]
        #expect(AutomationText.groupedConditions(conditions, any: false, c)
            == ["la maison est en Hors-gel", "température : au moins 8 °C partout (Salon et Cuisine)", "Radiateur chambre Lucas : température est au moins 9,5 °C"])
    }

    @Test("Brouillon : ce qui part au serveur")
    func draftBody() throws {
        var draft = AutomationDraft()
        #expect(!draft.isValid)
        draft.name = "  Gel dans une pièce  "
        draft.triggers = [below("sonde-salon"), below("trv-cuisine")]
        draft.conditions = [AutomationDefaults.condition("value", Self.catalog)]
        draft.actions = [AutomationDefaults.action("power", Self.catalog), AutomationDefaults.action("notify", Self.catalog)]
        #expect(draft.isValid)
        let body = draft.body
        #expect(body["name"]?.string == "Gel dans une pièce")
        #expect(body["trigger"] == below("sonde-salon"))
        #expect(body["extraTriggers"]?.array == [below("trv-cuisine")])
        #expect(body["match"]?.string == "all")
        // Condition de départ : la prise est coupée ; action de départ : la rallumer.
        #expect(body["conditions"]?.array?.first?["deviceId"]?.string == "plug-chaudiere")
        #expect(body["conditions"]?.array?.first?["value"]?.bool == false)
        #expect(body["actions"]?.array?.first?["value"]?.bool == true)
        // Une alerte sans texte porte le nom du scénario.
        #expect(body["actions"]?.array?.last?["message"]?.string == "Gel dans une pièce")

        // Un scénario existant garde ce que l'appli ne sait pas régler.
        let tempo: JSONValue = .object(["type": .string("tempo"), "colors": .array([.number(3)]), "at": .string("20:00")])
        let other: JSONValue = .object(["type": .string("notify"), "message": .string("sinon")])
        let existing = Automation(id: "a1", name: "Rouge", description: nil, enabled: false, trigger: tempo, extraTriggers: nil, conditions: nil, match: "any",
                                  actions: [other], elseActions: [other], cooldownMinutes: 60, lastRunAt: nil, lastStatus: nil)
        let copy = AutomationDraft(existing).body
        #expect(copy["trigger"] == tempo)
        #expect(copy["enabled"]?.bool == false)
        #expect(copy["match"]?.string == "any")
        #expect(copy["elseActions"]?.array == [other])
        #expect(copy["cooldownMinutes"]?.double == 60)
    }

    @Test("Valeurs de départ selon les appareils de la maison")
    func defaults() {
        let c = Self.catalog
        #expect(AutomationDefaults.trigger("threshold", c)["deviceId"]?.string == "outside")
        #expect(AutomationDefaults.action("heat", c)["deviceId"]?.string == "trv-cuisine")
        #expect(AutomationDefaults.action("scene", c)["sceneId"]?.string == "confort")
        #expect(AutomationDefaults.available("power", c))
        #expect(AutomationDefaults.available("state", c))
        let empty = AutomationCatalog(sources: [], scenes: [], rooms: [])
        #expect(!AutomationDefaults.available("heat", empty))
        #expect(!AutomationDefaults.available("scene", empty))
        #expect(AutomationDefaults.available("time", empty))
        let item: JSONValue = .object(["type": .string("heat"), "setpoint": .number(19)])
        #expect(item.with("setpoint", nil).with("frost", .bool(true)) == .object(["type": .string("heat"), "frost": .bool(true)]))
        #expect(item.kind == "heat")
    }

    @Test("Démo : créer, modifier, supprimer")
    func demoRoundTrip() async throws {
        let api = DemoAPI(guest: false)
        let before = try await api.automations().count
        var draft = AutomationDraft()
        draft.name = "Essai"
        draft.actions = [AutomationDefaults.action("mode", nil)]
        let created = try await api.createAutomation(draft.body)
        let afterCreate = try await api.automations()
        #expect(afterCreate.count == before + 1)
        draft.name = "Essai modifié"
        draft.triggers.append(AutomationDefaults.trigger("mode", nil))
        try await api.updateAutomation(created.id, draft.body)
        let afterUpdate = try await api.automations()
        let saved = try #require(afterUpdate.first(where: { $0.id == created.id }))
        #expect(saved.name == "Essai modifié")
        #expect(saved.extraTriggers?.count == 1)
        try await api.deleteAutomation(created.id)
        let afterDelete = try await api.automations()
        #expect(afterDelete.count == before)
    }
}

@Suite("1.7 — Accueil")
struct HomeTextTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    @Test("La chaudière en une ligne : brûleur, puissance, allumages")
    func boilerLine() throws {
        let idle = try decode(BoilerSummary.self, #"{"burnerOn":false,"powered":true,"watts":63,"health":"ok","lastHour":{"starts":[1,2,3,4]}}"#)
        #expect(HomeText.boiler(idle) == "Brûleur à l'arrêt · \(Fmt.watts(63)) · 4 allumages dans l'heure")
        let burning = try decode(BoilerSummary.self, #"{"burnerOn":true,"powered":true,"watts":207,"health":"ok","lastHour":{"starts":[1]}}"#)
        #expect(HomeText.boiler(burning) == "Brûleur allumé · \(Fmt.watts(207)) · 1 allumage dans l'heure")
        let bad = try decode(BoilerSummary.self, #"{"burnerOn":false,"powered":true,"health":"no-heat","verdict":"Le brûleur ne démarre plus.","headline":"Brûleur à l'arrêt"}"#)
        #expect(HomeText.boiler(bad) == "Le brûleur ne démarre plus.")
    }

    @Test("Ce qui demande un coup d'œil : la chaudière d'abord, puis les appareils")
    func attention() throws {
        let home = try decode(HomeData.self, #"""
        {"boiler":{"health":"no-heat","headline":"Brûleur à l'arrêt"},
         "rooms":[{"id":"entree","name":"Entrée","issues":[{"device":"trv-entree","name":"Radiateur entrée","kind":"battery"}]},
                  {"id":"couloir","name":"Couloir","issues":[{"device":"rep","name":"Répéteur","kind":"dead"}]}]}
        """#)
        #expect(HomeText.attention(home) == ["Brûleur à l'arrêt", "Radiateur entrée pile faible", "Répéteur ne répond pas"])
        let calm = try decode(HomeData.self, #"{"rooms":[{"id":"salon","name":"Salon","active":["Prise PC"]}]}"#)
        #expect(HomeText.attention(calm).isEmpty)
        #expect(calm.rooms[0].active == ["Prise PC"])
    }

    @Test("Ce qui est en marche dans une pièce")
    func active() {
        #expect(HomeText.active(nil) == nil)
        #expect(HomeText.active([]) == nil)
        #expect(HomeText.active(["Prise PC"]) == "Prise PC en marche")
        #expect(HomeText.active(["Prise PC", "Lampe"]) == "2 appareils en marche")
    }

    @Test("Démo : le salon a une prise en marche, la barre a quatre onglets")
    func demo() async throws {
        let home = try await DemoAPI(guest: false).home()
        #expect(home.rooms.first(where: { $0.id == "salon" })?.active == ["Prise télé"])
        #expect(AppTabs.more == 3)
    }
}

@Suite("1.8 — Réaction immédiate et direct")
struct FluidityTests {
    private let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    @Test("ON / OFF : l'écran montre la demande jusqu'à la confirmation, puis l'état réel")
    func shownPower() {
        let asked = PendingPower(value: true, at: t0)
        #expect(Optimistic.shownPower(actual: false, pending: nil, now: t0) == false)
        #expect(Optimistic.shownPower(actual: false, pending: asked, now: t0.addingTimeInterval(2)) == true)
        #expect(Optimistic.shownPower(actual: nil, pending: asked, now: t0.addingTimeInterval(2)) == true)
        // Sans confirmation au bout du délai, on remontre ce que dit l'appareil.
        #expect(Optimistic.shownPower(actual: false, pending: asked, now: t0.addingTimeInterval(Optimistic.powerWindow + 1)) == false)
        #expect(!Optimistic.settled(asked, actual: false, now: t0.addingTimeInterval(2)))
        #expect(Optimistic.settled(asked, actual: true, now: t0.addingTimeInterval(2)))
        #expect(Optimistic.settled(asked, actual: false, now: t0.addingTimeInterval(Optimistic.powerWindow)))
    }

    @Test("Direct : les nouvelles sont groupées, pas plus d'une relecture toutes les 4 s")
    func refreshDelay() {
        #expect(Optimistic.refreshDelay(sinceLast: nil) == 1.2)
        #expect(Optimistic.refreshDelay(sinceLast: 30) == 1.2)
        #expect(Optimistic.refreshDelay(sinceLast: 1) == 3)
    }

    @Test("Flux du serveur : « event: reading » puis « data: {…} »")
    func parser() {
        var parser = LiveEventParser()
        #expect(parser.feed(": connecté") == nil)
        #expect(parser.feed("event: reading") == nil)
        let reading = parser.feed(#"data: {"deviceId":"plug-salon","key":"on","value":true,"time":1795200000000,"source":"zwave"}"#)
        #expect(reading == .reading(LiveReading(deviceId: "plug-salon", key: "on", value: .bool(true), time: 1_795_200_000_000)))
        #expect(parser.feed("") == nil)
        #expect(parser.feed("event: notification") == nil)
        #expect(parser.feed(#"data: {"title":"Chaudière"}"#) == .other("notification"))
        // Une ligne « data » sans nom d'événement, ou illisible, ne casse rien.
        #expect(parser.feed("data: 1") == .other("message"))
        #expect(parser.feed("event: reading") == nil)
        #expect(parser.feed("data: pas du JSON") == nil)
    }

    @Test("Une valeur reçue en direct est reportée sur l'appareil")
    @MainActor
    func applyReading() async {
        let model = AppModel(api: DemoAPI(guest: false), isDemo: true)
        model.phase = .ready
        await model.loadDevices()
        #expect(model.device("plug-salon") != nil)
        model.apply(LiveReading(deviceId: "plug-salon", key: "powerW", value: .number(123), time: 1_795_200_000_000))
        #expect(model.device("plug-salon")?.number("powerW") == 123)
        #expect(model.device("plug-salon")?.readingsAt?["powerW"] == 1_795_200_000_000)
        model.apply(LiveReading(deviceId: "plug-salon", key: "nodeStatus", value: .string("dead"), time: nil))
        #expect(model.device("plug-salon")?.isDead == true)
        // Un appareil inconnu est ignoré.
        model.apply(LiveReading(deviceId: "inconnu", key: "on", value: .bool(true), time: nil))
    }

    @Test("Couper une prise : fait tout de suite ; la chaudière demande une confirmation")
    @MainActor
    func switchPower() async {
        let model = AppModel(api: DemoAPI(guest: false), isDemo: true)
        model.phase = .ready
        await model.loadDevices()
        let cut = await model.switchPower(device: "plug-salon", on: false, confirm: false)
        #expect(cut == .done)
        #expect(model.device("plug-salon")?.flag("on") == false)
        #expect(model.shownPower("plug-salon", actual: model.device("plug-salon")?.flag("on")) == false)
        let outcome = await model.switchPower(device: "plug-chaudiere", on: false, confirm: false)
        if case .needsConfirm = outcome {} else { Issue.record("La chaudière doit demander une confirmation") }
        // Rien n'a changé à l'écran tant qu'on n'a pas confirmé.
        #expect(model.shownPower("plug-chaudiere", actual: true) == true)
    }

    @Test("Mode de la maison : le bouton touché s'allume, puis c'est l'état du serveur")
    @MainActor
    func mode() async {
        let model = AppModel(api: DemoAPI(guest: false), isDemo: true)
        model.phase = .ready
        await model.refresh()
        #expect(model.shownMode(.home) == .home)
        await model.setMode(.away)
        #expect(model.pendingMode == nil)
        #expect(model.heating?.mode.kind == .away)
    }

    @Test("Mémoire d'un écran : la dernière réponse revient tout de suite")
    func screenMemo() {
        ScreenMemo.set("essai", [1, 2, 3])
        let back: [Int]? = ScreenMemo.get("essai")
        #expect(back == [1, 2, 3])
        let other: String? = ScreenMemo.get("essai")
        #expect(other == nil)
        ScreenMemo.clear()
        let gone: [Int]? = ScreenMemo.get("essai")
        #expect(gone == nil)
    }
}

@Suite("1.9 — Ajouter un appareil et catalogue")
struct AddDeviceTests {
    private func decode<T: Decodable>(_ type: T.Type, _ json: String) throws -> T {
        try JSONDecoder().decode(type, from: Data(json.utf8))
    }

    @Test("Capteur de présence et d'ambiance : présence, mots simples, dernier passage")
    func sensorCard() throws {
        let zwave = try decode(NeoDevice.self, #"{"id":"c1","name":"MultiSensor","kind":"sensor","room":"amis","readings":{"motion":8,"temperature":22.9,"illuminance":4}}"#)
        let zigbee = try decode(NeoDevice.self, #"{"id":"c2","name":"Présence","kind":"motion","room":"amis","readings":{"occupancy":false}}"#)
        let plain = try decode(NeoDevice.self, #"{"id":"c3","name":"Thermomètre","kind":"sensor","room":"amis","readings":{"temperature":19}}"#)
        #expect(zwave.isSensor && zigbee.isSensor && plain.isSensor)
        #expect(PresenceMath.present(zwave) && !PresenceMath.present(zigbee) && !PresenceMath.present(plain))
        #expect(PresenceMath.hasMotion(zwave) && PresenceMath.hasMotion(zigbee) && !PresenceMath.hasMotion(plain))
        #expect(PresenceMath.motionKey(zwave) == "motion" && PresenceMath.motionKey(zigbee) == "occupancy" && PresenceMath.motionKey(plain) == nil)
        #expect(PresenceMath.lightWord(4).word == "Nuit" && PresenceMath.lightWord(120).word == "Éclairé" && PresenceMath.lightWord(900).word == "Grand jour")
        #expect(PresenceMath.humidityWord(30) == "Sec" && PresenceMath.humidityWord(50) == "Confortable" && PresenceMath.humidityWord(70) == "Humide")
        // L'historique d'une présence Zigbee donne vrai / faux, celui du Z-Wave des nombres.
        let history = try decode(DeviceHistory.self, #"{"key":"occupancy","range":"24h","points":[[1000,true],[2000,false],[3000,8],[4000,0],[5000,null]]}"#)
        #expect(history.points.map(\.v) == [1, 0, 8, 0, 0])
        #expect(PresenceMath.lastSeen(history.points)?.timeIntervalSince1970 == 3)
        #expect(PresenceMath.lastSeen([]) == nil)
    }

    @Test("Code Matter : QR « MT:… » ou 11 chiffres")
    func matterCode() {
        #expect(MatterCode.parse("MT:Y.K9042C00KA0648G00") == "MT:Y.K9042C00KA0648G00")
        #expect(MatterCode.parse(" mt:y.k9042c00ka0648g00\n") == "MT:Y.K9042C00KA0648G00")
        #expect(MatterCode.parse("3497-011-2332") == "34970112332")
        #expect(MatterCode.parse("3497 011 2332") == "34970112332")
        #expect(MatterCode.parse("1234") == nil)
        #expect(MatterCode.parse("https://www.ikea.com/fr") == nil)
        #expect(MatterCode.parse("MT:court") == nil)
        #expect(MatterCode.fromQR("34970112332") == nil)
        #expect(MatterCode.fromQR("MT:Y.K9042C00KA0648G00") == "MT:Y.K9042C00KA0648G00")
        // 1.28 — le QR code d'une boîte IKEA est une adresse web qui contient le code Matter.
        #expect(MatterCode.fromQR("https://matter.ikea.com/v1/add/?r=LED2407G8%2CMT%3AY.K9042C00KA0648G00") == "MT:Y.K9042C00KA0648G00")
        #expect(MatterCode.fromQR("https://exemple.fr/ajout?code=mt:y.k9042c00ka0648g00&lang=fr") == "MT:Y.K9042C00KA0648G00")
        #expect(MatterCode.fromQR("https://www.ikea.com/fr") == nil)
        #expect(MatterCode.fromQR("https://exemple.fr/?heure=GMT:1234567890ABC") == nil)
        #expect(MatterCode.fromQR("https://exemple.fr/?r=MT%3Acourt") == nil)
        #expect(MatterCode.fromQR("WIFI:S:maison;T:WPA;P:motdepasse;;") == nil)
        #expect(AddText.linkLabel("matter") == "Matter")
    }

    @Test("1.28 — scanner Matter : grossissement compté à partir du grand-angle, jamais jusqu'au téléobjectif")
    func scanZoom() {
        // iPhone à trois objectifs (15 Pro) : « 1 » est l'ultra grand-angle, le grand-angle est à 2, le téléobjectif à 6.
        let pro: [CGFloat] = [2, 6]
        #expect(ScanZoom.wideFactor(startsUltraWide: true, switchOvers: pro) == 2)
        let proCeiling = ScanZoom.ceiling(startsUltraWide: true, switchOvers: pro, maximum: 123)
        #expect(proCeiling == 5.9)
        #expect(ScanZoom.factor(for: 1, wideFactor: 2, minimum: 1, maximum: proCeiling) == 2)
        #expect(ScanZoom.factor(for: 2, wideFactor: 2, minimum: 1, maximum: proCeiling) == 4)
        // ×3 donnerait 6, le téléobjectif, qui ne fait pas le point de près : on s'arrête juste avant.
        #expect(ScanZoom.factor(for: 3, wideFactor: 2, minimum: 1, maximum: proCeiling) == 5.9)

        // iPhone à deux objectifs, ultra grand-angle et grand-angle : pas de téléobjectif, pas de plafond en plus.
        #expect(ScanZoom.wideFactor(startsUltraWide: true, switchOvers: [2]) == 2)
        #expect(ScanZoom.ceiling(startsUltraWide: true, switchOvers: [2], maximum: 16) == 16)
        #expect(ScanZoom.factor(for: 3, wideFactor: 2, minimum: 1, maximum: 16) == 6)

        // iPad ou iPhone à un seul objectif : le grand-angle est à 1.
        #expect(ScanZoom.wideFactor(startsUltraWide: false, switchOvers: []) == 1)
        #expect(ScanZoom.ceiling(startsUltraWide: false, switchOvers: [], maximum: 5) == 5)
        #expect(ScanZoom.factor(for: 2, wideFactor: 1, minimum: 1, maximum: 5) == 2)
        // Une caméra qui grossit peu : on prend ce qu'elle accepte, sans jamais sortir de ses bornes.
        #expect(ScanZoom.factor(for: 3, wideFactor: 1, minimum: 1, maximum: 2) == 2)
        #expect(ScanZoom.factor(for: 0, wideFactor: 0, minimum: 1, maximum: 5) == 1)
        #expect(ScanZoom.factor(for: 2, wideFactor: 1, minimum: 1, maximum: 0.5) == 1)

        #expect(ScanZoom.steps.contains(ScanZoom.initial))
        #expect(ScanZoom.label(2) == "×2")
    }

    @Test("1.29 — code Matter d'un appareil déjà relié : la réponse de NeoHome reste affichée")
    func matterNote() throws {
        // NeoHome refuse l'appairage (409) et dit lequel c'est : ce n'est pas une panne, la phrase reste sous le code.
        let linked = "Cet appareil est déjà relié à NeoHome : c'est « Lampe du sous-sol ». Il n'y a rien à appairer."
        #expect(MatterNote.afterRefusal(APIError.server(status: 409, message: linked)) == linked)
        // Les vraies erreurs restent des erreurs (message fugitif habituel).
        #expect(MatterNote.afterRefusal(APIError.server(status: 400, message: "Ce code Matter n'est pas valide.")) == nil)
        #expect(MatterNote.afterRefusal(APIError.server(status: 503, message: "Le serveur Matter ne répond pas.")) == nil)
        #expect(MatterNote.afterRefusal(APIError.server(status: 409, message: "")) == nil)
        #expect(MatterNote.afterRefusal(URLError(.timedOut)) == nil)

        // Appairage lancé avec une remarque (un appareil du même modèle attend déjà dans la liste).
        let withNotice = try decode(AddState.self, #"""
        {"active":true,"startedAt":1795200000000,"endsAt":1795200180000,
         "radios":{"matter":{"available":true,"listening":true,"error":null}},
         "needsPin":false,"found":[],
         "notice":"Un appareil de ce modèle est déjà relié à NeoHome et attend dans la liste (KAJPLATS E27 WS globe)."}
        """#)
        #expect(MatterNote.afterStart(withNotice) == "Un appareil de ce modèle est déjà relié à NeoHome et attend dans la liste (KAJPLATS E27 WS globe).")
        // Rien à dire, ou un NeoHome plus ancien qui n'envoie pas ce champ : pas de mot.
        let silent = try decode(AddState.self, #"{"active":true,"startedAt":null,"endsAt":null,"radios":{},"needsPin":false,"found":[],"notice":null}"#)
        let older = try decode(AddState.self, #"{"active":true,"startedAt":null,"endsAt":null,"radios":{},"needsPin":false,"found":[]}"#)
        #expect(MatterNote.afterStart(silent) == nil)
        #expect(MatterNote.afterStart(older) == nil)
    }

    @Test("État de la recherche (GET /api/add)")
    func state() throws {
        let state = try decode(AddState.self, #"""
        {"active":true,"startedAt":1795200000000,"endsAt":1795200240000,
         "radios":{"zwave":{"available":true,"listening":true,"error":null},
                   "zigbee":{"available":true,"listening":false,"error":"La clé Zigbee ne répond pas."},
                   "wifi":{"available":false,"listening":false,"error":null}},
         "needsPin":true,
         "found":[{"ref":"zwave:22","protocol":"zwave","title":"Fibaro Wall Plug","kind":"plug","kindLabel":"Prise","suggestedName":"Prise 22",
                   "ready":false,"fresh":true,"catalog":{"id":"zwave:010f:0602:1001","level":"verified"},"note":"Il se présente à NeoHome."},
                  {"ref":"zigbee:0x00124b0000000002","protocol":"zigbee","title":"SONOFF SNZB-02D","kind":"sensor","kindLabel":"Capteur","suggestedName":"Capteur",
                   "ready":true,"fresh":false,"catalog":null,"note":null}]}
        """#)
        #expect(state.active && state.needsPin)
        #expect(state.fresh.map(\.ref) == ["zwave:22"])
        #expect(state.waiting.map(\.link) == ["zigbee"])
        #expect(state.fresh[0].isVerified && !state.waiting[0].isVerified)
        #expect(state.errors == ["La clé Zigbee ne répond pas."])
        #expect(state.listeningNames == ["Z-Wave"])
        #expect(state.secondsLeft(now: Date(timeIntervalSince1970: 1_795_200_053)) == 187)
        #expect(state.secondsLeft(now: Date(timeIntervalSince1970: 1_795_209_999)) == 0)
        #expect(AddText.subtitle(state.fresh[0]) == "Prise · Il se présente à NeoHome.")
        #expect(AddText.subtitle(state.waiting[0]) == "Capteur")
    }

    @Test("Compte à rebours et consigne pendant l'écoute")
    func texts() throws {
        #expect(AddText.countdown(187) == "3:07")
        #expect(AddText.countdown(60) == "1:00")
        #expect(AddText.countdown(-4) == "0:00")
        #expect(AddText.lead(nil) == AddText.generic)
        let plug = try decode(CatalogDetail.self, #"""
        {"id":"zwave:010f:0602:1001","protocol":"zwave","brand":"Fibaro","model":"FGWP-102","description":"Metered Wall Plug Switch","type":"plug","typeLabel":"Prise",
         "level":"verified","capabilities":[],"pairing":{"steps":["Appuie sur « Ajouter cet appareil ».","Appuie 3 fois sur son bouton."],"ours":"Appuie 3 fois sur le bouton B.","manufacturer":"Triple click the B-button."},
         "notes":"Prise avec mesure.","verifiedSince":"2026-11-20"}
        """#)
        #expect(plug.isVerified && plug.link == "zwave")
        #expect(plug.howTo == ["Appuie sur « Ajouter cet appareil ».", "Appuie 3 fois sur le bouton B."])
        #expect(AddText.lead(plug) == "Fibaro FGWP-102 : Appuie 3 fois sur le bouton B.")
        let bulb = try decode(CatalogDetail.self, #"""
        {"id":"zigbee:ikea:led1545g12","protocol":"zigbee","brand":"IKEA","model":"LED1545G12","description":"TRADFRI bulb","type":"light","typeLabel":"Éclairage",
         "level":"compatible","capabilities":["Marche / arrêt","Variation"],"pairing":{"steps":["Un.","Deux.","Trois."],"ours":null,"manufacturer":null},"notes":null,"verifiedSince":null}
        """#)
        #expect(bulb.howTo.count == 3 && !bulb.isVerified)
        #expect(AddText.lead(bulb) == "IKEA LED1545G12 : Deux.")
        #expect(AddText.count(8215).hasSuffix("modèles") && AddText.count(1).hasSuffix("modèle"))
    }

    @Test("Adresse d'une recherche dans le catalogue")
    func query() {
        #expect(CatalogQuery().queryString == "offset=0&limit=30")
        let q = CatalogQuery(text: " prise ikea & co ", type: "plug", verifiedOnly: true, offset: 30)
        #expect(q.queryString == "offset=30&limit=30&q=prise%20ikea%20%26%20co&type=plug&verified=1")
        #expect(CatalogQuery.escape("zigbee:sonoff:snzb-02d") == "zigbee:sonoff:snzb-02d")
    }

    @Test("Demande d'ajout : le type n'est envoyé que s'il a été corrigé")
    func adoptBody() throws {
        let kept = try JSONEncoder().encode(AdoptRequest(ref: "zwave:22", name: "Prise bureau", room: "bureau", kind: nil))
        #expect(!String(decoding: kept, as: UTF8.self).contains("kind"))
        let start = try JSONEncoder().encode(AddStartBody(protocolName: "zigbee"))
        #expect(String(decoding: start, as: UTF8.self) == #"{"protocol":"zigbee"}"#)
        let all = try JSONEncoder().encode(AddStartBody(protocolName: nil))
        #expect(String(decoding: all, as: UTF8.self) == "{}")
    }

    @Test("Démo : chercher, trouver, ranger dans une pièce")
    @MainActor
    func demoFlow() async throws {
        let api = DemoAPI(guest: false)
        api.demoSearching = false
        let idle = try await api.addState()
        #expect(!idle.active && idle.found.isEmpty)
        let searching = try await api.addStart(link: nil)
        #expect(searching.active && searching.fresh.count == 1)
        let found = searching.fresh[0]
        let device = try await api.addAdopt(AdoptRequest(ref: found.ref, name: found.suggestedName, room: "salon", kind: nil))
        #expect(device.name == "Prise bureau" && device.kind == "plug" && device.room == "salon")
        let after = try await api.addState()
        #expect(!after.active && after.found.isEmpty)
        let devices = try await api.devices()
        #expect(devices.contains(where: { $0.id == device.id }))
    }

    @Test("Démo : le catalogue se cherche et se filtre")
    func demoCatalog() async throws {
        let api = DemoAPI(guest: false)
        let all = try await api.catalog(CatalogQuery())
        #expect(all.total == 6)
        let plugs = try await api.catalog(CatalogQuery(type: "plug"))
        #expect(plugs.items.map(\.brand) == ["Fibaro", "IKEA"])
        let verified = try await api.catalog(CatalogQuery(text: "sonoff", verifiedOnly: true))
        #expect(verified.items.map(\.model) == ["SNZB-02D"])
        let item = try await api.catalogItem("zigbee:sonoff:snzb-02d")
        #expect(item.capabilities == ["Température", "Humidité", "Pile"])
    }
}

@Suite("1.11 — iPad : tableau et mode mural")
struct PadTests {
    @Test("Mode mural : retour au tableau après deux minutes sans toucher")
    func idleReturn() {
        #expect(!PadRules.shouldReturn(idle: 119, wall: true, atBoard: false))
        #expect(PadRules.shouldReturn(idle: 120, wall: true, atBoard: false))
        #expect(!PadRules.shouldReturn(idle: 600, wall: true, atBoard: true))
        #expect(!PadRules.shouldReturn(idle: 600, wall: false, atBoard: false))
    }

    @Test("Mode mural : écran assombri seulement la nuit, sur le tableau, au repos")
    func nightDim() {
        #expect(PadRules.isNight(hour: 23) && PadRules.isNight(hour: 2) && !PadRules.isNight(hour: 6) && !PadRules.isNight(hour: 22))
        #expect(PadRules.shouldDim(idle: 60, wall: true, atBoard: true, hour: 1))
        #expect(!PadRules.shouldDim(idle: 59, wall: true, atBoard: true, hour: 1))
        #expect(!PadRules.shouldDim(idle: 600, wall: true, atBoard: true, hour: 14))
        #expect(!PadRules.shouldDim(idle: 600, wall: true, atBoard: false, hour: 1))
        #expect(!PadRules.shouldDim(idle: 600, wall: false, atBoard: true, hour: 1))
    }

    @Test("Tableau : côte à côte en paysage, empilé en portrait ; pièces chauffées d'abord")
    func layout() async throws {
        #expect(PadRules.sideBySide(width: 1100) && !PadRules.sideBySide(width: 740))
        // iPad 13" debout (~940 pt utiles) : deux colonnes de pièces ; couché : trois.
        #expect(PadRules.roomColumns(width: 940) == 2 && PadRules.roomColumns(width: 1290) == 3)
        let home = try await DemoAPI(guest: false).home()
        let ordered = PadRules.ordered(home.rooms)
        #expect(ordered.count == home.rooms.count)
        let firstCold = ordered.firstIndex(where: { $0.temperature == nil }) ?? ordered.count
        #expect(ordered[firstCold...].allSatisfy { $0.temperature == nil })
    }

    @Test("Menu de la tablette : les rangs d'onglets de l'iPhone mènent au bon écran")
    func sections() {
        #expect(PadSection.forTab(AppTabs.home) == .board)
        #expect(PadSection.forTab(AppTabs.rooms) == .rooms)
        #expect(PadSection.forTab(AppTabs.energy) == .energy)
        #expect(PadSection.forTab(AppTabs.more) == .more)
        #expect(PadSection.allCases.map(\.title) == ["Tableau", "Pièces", "Énergie", "Météo", "Scénarios", "Plus"])
    }
}

@Suite("1.12 — iPad : prises et météo sur le tableau")
struct PadBoardExtrasTests {
    @Test("Prises du tableau : ce qui se pilote, jamais la chaudière")
    func switchable() async throws {
        let devices = try await DemoAPI(guest: false).devices()
        let list = PadRules.switchable(devices)
        #expect(list.contains(where: { $0.id == "plug-salon" }))
        #expect(!list.contains(where: { $0.id == "plug-chaudiere" }))
        #expect(list.allSatisfy { ["plug", "switch", "light"].contains($0.kind) && $0.critical != true })
    }

    @Test("Météo à venir : nom du jour et ce qui tombe")
    func forecast() {
        let rain = WeatherDay(date: "2026-11-22", code: 63, tmin: 2, tmax: 9, precip: 3.4, snow: 0, precipProb: 80, gust: 30, sunrise: nil, sunset: nil)
        let snow = WeatherDay(date: "2026-11-23", code: 73, tmin: -3, tmax: 1, precip: 6, snow: 4.2, precipProb: 90, gust: 20, sunrise: nil, sunset: nil)
        let dry = WeatherDay(date: "2026-11-24", code: 1, tmin: -1, tmax: 6, precip: 0.1, snow: nil, precipProb: 5, gust: 10, sunrise: nil, sunset: nil)
        #expect(PadRules.dayLabel(rain, index: 0) == "Aujourd'hui")
        #expect(PadRules.dayLabel(rain, index: 1) == "Dim. 22")
        #expect(PadRules.fall(rain) == "3 mm")
        #expect(PadRules.fall(snow) == "4 cm de neige")
        #expect(PadRules.fall(dry) == nil)
    }
}

@Suite("1.13 — iPad : pages en vignettes")
struct PadWideTests {
    @Test("Les pages en vignettes prennent la largeur, les autres gardent une colonne lisible")
    func wide() {
        #expect(PadRules.wide(section: .board, top: nil))
        #expect(PadRules.wide(section: .rooms, top: nil))
        #expect(PadRules.wide(section: .energy, top: nil))
        #expect(PadRules.wide(section: .scenarios, top: nil))
        #expect(!PadRules.wide(section: .more, top: nil))
        #expect(PadRules.wide(section: .rooms, top: .room("salon")))
        #expect(PadRules.wide(section: .more, top: .devices))
        #expect(PadRules.wide(section: .more, top: .automations))
        #expect(!PadRules.wide(section: .energy, top: .boiler))
        #expect(!PadRules.wide(section: .more, top: .settings))
    }
}

@Suite("Plusieurs maisons")
struct HousesTests {
    @Test("Adresse par le relais : la maison est dans le chemin, deux maisons du relais ne se confondent pas")
    func relayAddresses() throws {
        let a = try #require(ServerAddress.normalize("https://relais.neohome.fr/m/abc123def456/"))
        #expect(a.absoluteString == "https://relais.neohome.fr/m/abc123def456")
        #expect(ServerAddress.relayHouse(a) == "abc123def456")
        #expect(ServerAddress.relayHouse(URL(string: "https://chalet.exemple.fr")!) == nil)
        #expect(ServerAddress.relayHouse(URL(string: "https://exemple.fr/m/x/y")!) == nil)
        #expect(ServerAddress.same("https://relais.neohome.fr/m/abc123def456/", "relais.neohome.fr/m/ABC123def456"))
        #expect(!ServerAddress.same("https://relais.neohome.fr/m/abc123def456", "https://relais.neohome.fr/m/zzz999zzz999"))
        #expect(!ServerAddress.same("https://chalet.exemple.fr", "https://relais.neohome.fr/m/abc123def456"))
        // Les requêtes gardent le chemin de la maison devant /api.
        let link = try #require(ConnectLink(url: URL(string: "neohome://connect?server=https%3A%2F%2Frelais.neohome.fr%2Fm%2Fabc123def456&email=toi%40exemple.fr")!))
        #expect(link.server.absoluteString + "/api/home" == "https://relais.neohome.fr/m/abc123def456/api/home")
    }

    @Test("Liste des maisons : ajout, mise à jour du nom, retrait")
    func list() {
        let before = HouseList.all
        defer { HouseList.all = before }
        HouseList.all = []
        HouseList.remember(address: "https://chalet.exemple.fr", name: "", email: "toi@exemple.fr")
        #expect(HouseList.all == [SavedHouse(address: "https://chalet.exemple.fr", name: "chalet.exemple.fr", email: "toi@exemple.fr")])
        HouseList.remember(address: "https://chalet.exemple.fr/", name: "Le Chalet", email: nil)
        HouseList.remember(address: "https://relais.neohome.fr/m/abc123def456", name: "La Grange", email: "toi@exemple.fr")
        #expect(HouseList.all.map(\.name) == ["Le Chalet", "La Grange"])
        #expect(HouseList.all.first?.email == "toi@exemple.fr")
        #expect(HouseList.forget(address: "chalet.exemple.fr").map(\.name) == ["La Grange"])
    }
}

// 1.18 : niveaux de la maison, cartes de pièces vivantes, pas de caméra.
@Suite("1.18 — Niveaux, cartes de pièces, caméra")
struct LevelsAndCardsTests {
    private static let home = """
    {"site":{"name":"La Grange"},"now":1796800000000,"floors":["Étage","Rez-de-chaussée","Sous-sol"],
     "rooms":[
      {"id":"amis","name":"Chambre d'amis","floor":"Étage","sort":0,"devices":1,"temperature":19.4,"presence":true,
       "glance":[{"id":"multi","name":"MultiSensor","icon":"presence","on":true,"offline":false,"toggle":false,"steady":false,"text":"quelqu'un"}]},
      {"id":"salon","name":"Salon","floor":"Rez-de-chaussée","sort":1,"devices":4,"presence":null,
       "glance":[{"id":"ambiance","name":"Ambiance canapé","icon":"light","on":true,"offline":false,"toggle":true,"steady":false,"text":"allumée, 60 %"},
                 {"id":"tele","name":"Lampe télé","icon":"plug","on":true,"offline":false,"toggle":true,"steady":false,"text":"allumée"},
                 {"id":"abat","name":"Abat-jour","icon":"plug","on":false,"offline":false,"toggle":true,"steady":false,"text":"coupée"},
                 {"id":"cam","name":"Caméra","icon":"camera","on":true,"offline":false,"toggle":false,"steady":false,"text":"filme"}]},
      {"id":"entree","name":"Entrée","floor":"Rez-de-chaussée","sort":2,"devices":0,"glance":[]},
      {"id":"buanderie","name":"Buanderie","floor":"Sous-sol","sort":3,"devices":0,"glance":[]},
      {"id":"abri","name":"Abri","floor":null,"sort":4,"devices":1,
       "glance":[{"id":"chaud","name":"Prise chaudière","icon":"plug","on":true,"offline":false,"toggle":false,"steady":true,"text":"allumée"}]}
     ]}
    """

    private func decoded() throws -> HomeData {
        try JSONDecoder().decode(HomeData.self, from: Data(Self.home.utf8))
    }

    @Test("Serveur récent : les niveaux et les pièces gardent l'ordre choisi")
    func serverOrder() throws {
        let home = try decoded()
        let levels = HomeLayout.levels(rooms: home.rooms, floors: home.floors)
        #expect(levels.map(\.name) == ["Étage", "Rez-de-chaussée", "Sous-sol", ""])
        #expect(levels[1].rooms.map(\.id) == ["salon", "entree"])
        #expect(levels[3].rooms.map(\.id) == ["abri"])
    }

    @Test("Accueil : ni les pièces sans appareil, ni les niveaux alors vides")
    func furnished() throws {
        let home = try decoded()
        let shown = HomeLayout.furnished(HomeLayout.levels(rooms: home.rooms, floors: home.floors))
        #expect(shown.map(\.name) == ["Étage", "Rez-de-chaussée", ""])
        #expect(shown[1].rooms.map(\.id) == ["salon"])
        #expect(HomeLayout.title("", count: shown.count) == "Autres pièces")
        #expect(HomeLayout.title("", count: 1) == "Pièces")
    }

    @Test("Serveur plus ancien : pas de liste de niveaux, les pièces chauffées d'abord comme avant")
    func olderServer() {
        let rooms = [
            RoomSummary(id: "tech", name: "Technique", floor: "RDC", sort: 0),
            RoomSummary(id: "salon", name: "Salon", floor: "RDC", sort: 1, temperature: 19),
            RoomSummary(id: "cave", name: "Cave", floor: "Sous-sol", sort: 2, temperature: 12),
        ]
        let levels = HomeLayout.levels(rooms: rooms, floors: nil)
        #expect(levels.map(\.name) == ["RDC", "Sous-sol"])
        #expect(levels[0].rooms.map(\.id) == ["salon", "tech"])
        // Sans compte d'appareils (vieux serveur), rien n'est masqué.
        #expect(HomeLayout.furnished(levels).count == 2)
    }

    @Test("Ce qui est allumé dans une pièce, en une phrase")
    func lit() throws {
        let home = try decoded()
        let salon = try #require(home.rooms.first(where: { $0.id == "salon" })?.glance)
        #expect(HomeLayout.lit(salon) == "1 lumière et 1 prise allumées")
        #expect(HomeLayout.isLit(salon))
        // La prise de la chaudière, toujours sous tension, ne « s'allume » pas.
        let abri = try #require(home.rooms.first(where: { $0.id == "abri" })?.glance)
        #expect(isNil(HomeLayout.lit(abri)))
        #expect(!HomeLayout.isLit(abri))
        let off = [Glance(id: "a", name: "Chevet", icon: "light", on: false, offline: false, toggle: true, steady: false, text: "éteinte")]
        #expect(HomeLayout.lit(off) == "Tout est éteint")
        #expect(home.rooms.first?.presence == true)
        #expect(HomeLayout.symbol(salon[3]) == "video.fill")
        #expect(HomeLayout.shortName("Prise cafetière") == "cafetière")
        #expect(HomeLayout.shortName("Lampe télé") == "Lampe télé")
    }

    @Test("Rangées de cartes : deux par deux, la dernière peut être incomplète")
    func rows() {
        #expect(HomeLayout.rows([1, 2, 3, 4, 5], size: 2) == [[1, 2], [3, 4], [5]])
        #expect(HomeLayout.rows([Int](), size: 2).isEmpty)
    }

    @Test("Caméra : un pas porte sa durée, une rotation continue non")
    func cameraBodies() throws {
        let step = try JSONSerialization.jsonObject(with: JSONEncoder().encode(CameraMoveBody(direction: "left", seq: 7, ms: 500))) as? [String: Any]
        #expect(step?["ms"] as? Int == 500)
        let turn = try JSONSerialization.jsonObject(with: JSONEncoder().encode(CameraMoveBody(direction: "left", seq: 8))) as? [String: Any]
        #expect(isNil(turn?["ms"]))
        #expect(turn?["direction"] as? String == "left")
        let layout = try JSONSerialization.jsonObject(with: JSONEncoder().encode(LayoutBody(floors: ["Étage"], rooms: ["amis", "salon"]))) as? [String: Any]
        #expect(layout?["rooms"] as? [String] == ["amis", "salon"])
    }
}

@Suite("1.33 — Mise à jour de NeoHome")
@MainActor
struct SystemUpdateTests {
    private func info(_ json: String) throws -> SystemUpdateInfo {
        try JSONDecoder().decode(SystemUpdateInfo.self, from: Data(json.utf8))
    }

    @Test("GET /api/update : disponible, sous Docker, en cours")
    func decoding() throws {
        let ready = try info(#"{"current":"0.1.0+202612211840.dbb9889","channel":"test","arch":"armhf","latest":"0.1.0+202612221823.b44d0f7","updateAvailable":true,"status":{"phase":"ok","at":1},"canApply":true,"mode":"manual","autoHour":4}"#)
        #expect(ready.isReady)
        #expect(SystemUpdateInfo.short(ready.current) == "dbb9889")
        let docker = try info(#"{"current":"0.1.0","channel":"stable","arch":"arm64","latest":null,"updateAvailable":false,"error":"dépôt injoignable","status":{"phase":"idle"},"canApply":false,"mode":"manual","autoHour":4}"#)
        #expect(!docker.isReady)
        #expect(SystemUpdateInfo.short(docker.current) == "0.1.0")
        let running = try info(#"{"current":"0.1.0+1.a","latest":"0.1.0+2.b","updateAvailable":true,"status":{"phase":"updating","step":"install"},"canApply":true}"#)
        #expect(running.inProgress)
        #expect(!running.isReady)
    }

    @Test("Étapes : le silence du redémarrage en est une, et la barre ne recule pas")
    func stages() throws {
        let install = try info(#"{"current":"a","updateAvailable":true,"status":{"phase":"updating","step":"install"}}"#)
        let done = try info(#"{"current":"b","updateAvailable":false,"status":{"phase":"ok"}}"#)
        #expect(UpdateStage.current(install, reached: nil) == .install)
        #expect(UpdateStage.current(nil, reached: .install) == .restart)
        #expect(UpdateStage.current(install, reached: .restart) == .restart)
        #expect(UpdateStage.current(done, reached: .check) == nil)
    }

    @Test("Suivi jusqu'au bout, silence compris")
    func following() async throws {
        let api = DemoAPI(guest: false)
        let updater = SystemUpdater()
        await updater.refresh(api)
        #expect(updater.info?.isReady == true)
        api.demoUpdateStart = Date().addingTimeInterval(-13.5)
        #expect(await updater.follow(api, every: 0.2, tries: 60) == .done)
        #expect(updater.info?.updateAvailable == false)
        #expect(updater.stage == nil)
    }

    @Test("NeoHome qui ne revient pas : on le dit, sans annoncer une réussite")
    func silent() async throws {
        let api = DemoAPI(guest: false)
        let updater = SystemUpdater()
        await updater.refresh(api)
        api.demoUpdateStart = Date().addingTimeInterval(-10.5)
        #expect(await updater.follow(api, every: 0.05, tries: 3) == .unknown)
    }
}
