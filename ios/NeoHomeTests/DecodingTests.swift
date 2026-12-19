import Foundation
import Testing
@testable import NeoHome

@Suite("Lecture des réponses du serveur")
struct DecodingTests {
    @Test("Accueil complet (famille / admin)")
    func homeAdmin() throws {
        let home = try Fixture.decode(HomeData.self, "home-admin")
        #expect(home.site?.name == "La Grange")
        #expect(home.rooms.count == 7)
        #expect(home.indoor == 17.2)
        let cuisine = try #require(home.rooms.first(where: { $0.id == "cuisine" }))
        #expect(cuisine.temperature == 18.4)
        #expect(cuisine.setpoint == 20)
        #expect(cuisine.heating == true)
        let technique = try #require(home.rooms.first(where: { $0.id == "technique" }))
        #expect(technique.temperature == nil)
        #expect(home.outside?.temperature == 6.7)
        #expect(home.outside?.weatherCode == 3)
        #expect(isNil(home.today))
        #expect(home.notifications?.unread == 1)
        #expect(home.control?.enabled == true)
    }

    @Test("Dedans : sans radiateur piloté, la moyenne des pièces dont le thermomètre répond")
    func insideWithoutHeaters() throws {
        let json = """
        {"indoor": null, "rooms": [
          {"id": "a", "name": "Chambre A", "temperature": 20.5, "heaters": 0, "stale": true},
          {"id": "b", "name": "Salon", "temperature": 19.5, "heaters": 0, "stale": false},
          {"id": "c", "name": "Cuisine", "temperature": 20.1, "heaters": 0},
          {"id": "d", "name": "Garage", "temperature": null, "heaters": 0}
        ]}
        """
        let home = try JSONDecoder().decode(HomeData.self, from: Data(json.utf8))
        #expect(home.indoor == nil)
        #expect(home.insideTemperature == 19.8)
        let served = try Fixture.decode(HomeData.self, "home-admin")
        #expect(served.insideTemperature == 17.2)
    }

    @Test("Volet : position permanente, « En montée / En descente » pendant qu'il bouge")
    func coverState() {
        let still = CoverState(position: 19, target: 19, moving: "stopped")
        #expect(still.motion == .still)
        #expect(still.headline == "19 %")
        #expect(still.label == "Entrouvert")
        #expect(still.summary == "Ouvert à 19 %")
        #expect(CoverState(position: 0, target: 0, moving: "stopped").headline == "Fermé")
        #expect(CoverState(position: 100, target: 100, moving: nil).label == "Volet levé")
        // Le volet annonce son mouvement.
        #expect(CoverState(position: 30, target: 100, moving: "opening").label == "En montée…")
        #expect(CoverState(position: 70, target: 40, moving: "closing").label == "En descente jusqu'à 40 %…")
        // Il ne l'annonce pas : un ordre pas encore atteint en tient lieu.
        #expect(CoverState(position: 30, target: 0, moving: nil).motion == .down)
        // 1.26 : la vignette dit la position ; le mouvement, c'est le dessin qui le montre.
        #expect(CoverState(position: 30, target: 0, moving: nil).summary == "Ouvert à 30 %")
        // Le dessin va vers la destination d'un ordre en cours, sinon reste à la position.
        #expect(CoverState(position: 30, target: 0, moving: "closing").goal == 0)
        #expect(CoverState(position: 30, target: 0, moving: "stopped").goal == 30)
        #expect(CoverState(position: nil, target: nil, moving: nil).goal == 100)
        // Il bouge sans destination connue (télécommande) : il ondule dans son sens.
        #expect(CoverState(position: 30, target: 30, moving: "opening").wanders == .up)
        #expect(CoverState(position: 30, target: 100, moving: "opening").wanders == nil)
        // Il dit « arrêté » : on le croit, sauf juste après un ordre.
        #expect(CoverState(position: 30, target: 100, moving: "stopped").motion == .still)
        #expect(CoverState(position: 30, target: 100, moving: "stopped", targetFresh: true).motion == .up)
        // Valeurs hors bornes ramenées entre 0 et 100.
        #expect(CoverState(position: 104.2, target: nil, moving: nil).headline == "Ouvert")
    }

    @Test("Volet : manœuvres comptées par le serveur")
    func coverMoves() throws {
        let json = """
        {"device": "v1", "range": "7d", "today": {"up": 1, "down": 2}, "total": {"up": 5, "down": 6},
         "days": [{"day": "2026-12-12", "up": 1, "down": 1}, {"day": "2026-12-13", "up": 1, "down": 2}],
         "recent": [{"t": 1797160000000, "dir": "down", "from": 100, "to": 0}, {"t": 1797150000000, "dir": "down", "from": 100, "to": 40},
                    {"t": 1797140000000, "dir": "up", "from": 0, "to": 100}, {"t": 1797130000000, "dir": "up", "from": 0, "to": 30}]}
        """
        let m = try JSONDecoder().decode(CoverMoves.self, from: Data(json.utf8))
        #expect(m.today == .init(up: 1, down: 2))
        #expect(m.days.last?.down == 2)
        #expect(m.recent.map(\.text) == ["Descendu, fermé", "Descendu de 100 à 40 %", "Monté, ouvert en grand", "Monté de 0 à 30 %"])
    }

    @Test("Volet : forme et course données par le serveur, forme devinée sinon")
    func coverInfo() throws {
        let json = """
        {"id": "porte-fenetre", "name": "Volet Porte-fenêtre", "kind": "cover", "room": "cuisine",
         "readings": {"moving": "stopped", "position": 100, "positionTarget": 100},
         "controls": {"cover": {"stop": true}},
         "cover": {"shape": "door", "heightPct": 100, "shapeSet": false, "travelS": 45, "live": false, "motion": null}}
        """
        let d = try JSONDecoder().decode(NeoDevice.self, from: Data(json.utf8))
        let s = CoverState(d)
        #expect(s.shape == .door)
        #expect(s.travelS == 45)
        #expect(s.heightPct == 100)
        // Plus la course est longue, plus la vitre est haute (même largeur pour deux fenêtres).
        let tall = ShutterGeometry.of(.window, heightPct: 90), short = ShutterGeometry.of(.window, heightPct: 50)
        #expect(tall.glass.height > short.glass.height)
        #expect(tall.glass.width == short.glass.width)
        #expect(s.live == false)
        #expect(CoverState.guessShape(name: "Volet roulant", room: "wc") == .small)
        #expect(CoverState.guessShape(name: "Volet Porte-fenêtre", room: "cuisine") == .door)
        #expect(CoverState.guessShape(name: "Volet fenêtre évier", room: "cuisine") == .window)
        #expect(DeviceText.kind("cover") == "Volet roulant")
    }

    @Test("Scénario : action volets lisible (créée sur le site)")
    func coverActionText() throws {
        let all: JSONValue = .object(["type": .string("cover"), "all": .bool(true), "position": .number(0)])
        let some: JSONValue = .object(["type": .string("cover"), "deviceIds": .array([.string("a"), .string("b"), .string("c")]), "position": .number(100)])
        let part: JSONValue = .object(["type": .string("cover"), "deviceIds": .array([.string("a"), .string("b")]), "position": .number(40)])
        #expect(AutomationText.action(all, nil) == "fermer tous les volets")
        #expect(AutomationText.action(some, nil) == "ouvrir 3 volets")
        #expect(AutomationText.action(part, nil) == "ouvrir 2 volets à 40 %")
    }

    @Test("Volet : commandes lues du serveur")
    func coverControls() throws {
        let json = """
        {"id": "porte-fenetre", "name": "Volet Porte-fenêtre", "kind": "cover", "room": "cuisine",
         "readings": {"moving": "stopped", "position": 19, "positionTarget": 19},
         "controls": {"cover": {"stop": true}}}
        """
        let d = try JSONDecoder().decode(NeoDevice.self, from: Data(json.utf8))
        #expect(d.isCover)
        #expect(d.controls?.cover?.stop == true)
        #expect(CoverState(d).headline == "19 %")
    }

    @Test("Chaudière : horodatages à virgule et allumages de la dernière heure")
    func boiler() throws {
        let home = try Fixture.decode(HomeData.self, "home-admin")
        let boiler = try #require(home.boiler)
        #expect(boiler.health == "short-cycling")
        #expect(boiler.powered == true)
        #expect(boiler.burnerOn == false)
        #expect(boiler.watts == 63)
        #expect(boiler.lastStartAt != nil)
        #expect(boiler.startsLastHour == 9)
        #expect(boiler.consumption?.idleW == 65)
        #expect(boiler.consumption?.activeW == 207)
        #expect(boiler.needsAttention == false)
    }

    @Test("Accueil d'un invité : ses pièces, sa fourchette, ses préréglages")
    func homeGuest() throws {
        let home = try Fixture.decode(GuestHomeData.self, "home-guest")
        #expect(home.guest == true)
        #expect(home.rooms.map(\.id) == ["salon", "chambre-rdc"])
        #expect(home.bounds == Bounds(min: 17, max: 21))
        #expect(home.presets?.comfort == 20)
        #expect(home.presets?.eco == 17)
        let chambre = try #require(home.rooms.first(where: { $0.id == "chambre-rdc" }))
        #expect(chambre.override?.setpoint == 20.5)
        #expect(chambre.override?.preset == nil)
        #expect(home.outside?.temperature == 6.7)
    }

    @Test("La réponse invité ne passe pas pour un accueil complet (et inversement)")
    func homeShapesDiffer() {
        #expect(throws: (any Error).self) { try Fixture.decode(GuestHomeData.self, "home-admin") }
        #expect(throws: (any Error).self) { try Fixture.decode(HomeData.self, "home-guest") }
    }

    @Test("Vue d'ensemble du chauffage")
    func heatingOverview() throws {
        let heating = try Fixture.decode(HeatingOverview.self, "heating")
        #expect(heating.mode.kind == .home)
        #expect(heating.mode.arrival == nil)
        #expect(heating.temps?.comfort == 20)
        #expect(heating.temps?.frost == 8)
        let salon = try #require(heating.rooms?.first(where: { $0.room == "salon" }))
        #expect(salon.override?.preset == "comfort")
        #expect(salon.target?.source == "override")
        let entree = try #require(heating.rooms?.first(where: { $0.room == "entree" }))
        #expect(isNil(entree.target))
    }

    @Test("Arrivée prévue")
    func arrival() throws {
        let heating = try Fixture.decode(HeatingOverview.self, "heating-arrival")
        #expect(heating.mode.kind == .frost)
        #expect(heating.mode.arrival == 1_793_478_643_205)
        #expect(heating.mode.preheatAt == 1_793_464_243_205)
        let mode = try Fixture.decode(HouseModeState.self, "mode-arrival")
        #expect(mode.mode == "frost")
        #expect(mode.preheatMinutes == 240)
    }

    @Test("Pièce : programme, dérogation, réglage manuel")
    func roomViews() throws {
        let program = try Fixture.decode(RoomHeatingView.self, "room-program")
        #expect(program.programName == "Semaine type")
        #expect(isNil(program.override))
        #expect(program.target?.preset == "comfort")
        #expect(program.target?.next?.preset == "night")
        #expect(program.target?.next?.setpoint == 16)

        let override = try Fixture.decode(RoomHeatingView.self, "room-override")
        #expect(override.override?.until == 1_793_309_400_000)
        #expect(override.target?.source == "override")

        let guest = try Fixture.decode(RoomHeatingView.self, "room-guest-override")
        #expect(guest.target?.preset == nil)
        #expect(guest.target?.setpoint == 20.5)

        let manual = try Fixture.decode(RoomHeatingView.self, "room-manual")
        #expect(isNil(manual.target))
        #expect(manual.programId == nil)
        #expect(isNil(manual.calibration?.sensor))
    }

    @Test("Sonde de la pièce et fenêtre ouverte")
    func calibration() throws {
        let view = try Fixture.decode(RoomHeatingView.self, "room-sensor")
        let cal = try #require(view.calibration)
        #expect(cal.sensor?.name == "Thermomètre cuisine")
        #expect(cal.correction == true)
        #expect(cal.room?.value == 18.6)
        #expect(cal.wanted == 20)
        #expect(cal.valves?.first?.sent == 22)
        #expect(cal.window?.phase == "open")
    }

    @Test("Comptes : anonyme, admin, famille, invité")
    func auth() throws {
        let anonymous = try Fixture.decode(AuthInfo.self, "auth-anonymous")
        #expect(anonymous.loggedIn == false)
        #expect(anonymous.user == nil)

        let admin = try Fixture.decode(AuthInfo.self, "auth-admin")
        #expect(admin.user?.scope == "admin")
        #expect(admin.user?.isGuest == false)
        #expect(admin.user?.roleLabel == "Administrateur")

        let member = try Fixture.decode(AuthInfo.self, "auth-member")
        #expect(member.user?.roleLabel == "Famille")

        let guest = try Fixture.decode(AuthInfo.self, "auth-guest")
        #expect(guest.user?.isGuest == true)
        #expect(guest.user?.rooms == ["chambre-rdc", "salon"])
        #expect(guest.user?.bounds == Bounds(min: 17, max: 21))
        #expect(guest.user?.validTo != nil)
    }

    @Test("Alertes")
    func notifications() throws {
        let list = try Fixture.decode([NeoNotification].self, "notifications")
        #expect(list.count == 1)
        #expect(list.first?.title == "Test")
        #expect(list.first?.level == "info")
        #expect(list.first?.read == nil)
    }

    @Test("Messages d'erreur du serveur, déjà en français")
    func errors() throws {
        #expect(try Fixture.decode(ServerError.self, "error-login").error == "Email ou mot de passe incorrect")
        #expect(try Fixture.decode(ServerError.self, "error-guest-bounds").error == "La température doit rester entre 17 et 21 °C")
        #expect(try Fixture.decode(ServerError.self, "error-forbidden").error == "Ton compte n'a pas accès à cette partie de NeoHome")
    }

    @Test("Requêtes envoyées : arrivée en millisecondes entières, dérogation jusqu'au prochain créneau")
    func requests() throws {
        let mode = HouseModeRequest(mode: "frost", arrival: 1_793_478_643_205, preheatMinutes: 240)
        let modeJSON = try #require(String(data: try JSONEncoder().encode(mode), encoding: .utf8))
        #expect(modeJSON.contains("\"arrival\":1793478643205"))
        #expect(modeJSON.contains("\"preheatMinutes\":240"))

        let plain = HouseModeRequest(mode: "away", arrival: nil, preheatMinutes: nil)
        let plainJSON = try #require(String(data: try JSONEncoder().encode(plain), encoding: .utf8))
        #expect(plainJSON == "{\"mode\":\"away\"}")

        let preset = try JSONSerialization.jsonObject(with: try JSONEncoder().encode(OverrideRequest.preset(.eco))) as? [String: Any]
        #expect(preset?["preset"] as? String == "eco")
        #expect(preset?["until"] as? String == "next")
        #expect(preset?.keys.contains("setpoint") == false)

        let setpoint = try JSONSerialization.jsonObject(with: try JSONEncoder().encode(OverrideRequest.setpoint(20.5))) as? [String: Any]
        #expect(setpoint?["setpoint"] as? Double == 20.5)
        #expect(setpoint?.keys.contains("preset") == false)
    }

    @Test("1.27 — réseaux Zigbee : la liste des clés, et rien sur un vieux serveur")
    func zigbeeNetworks() throws {
        let json = """
        {"configured": true, "networks": [
          {"id": "principal", "label": null, "connected": true, "bridgeOnline": true, "devices": 9, "permitJoin": {"active": false, "endsAt": null}},
          {"id": "garage", "label": "garage", "connected": true, "bridgeOnline": false, "devices": 2}
        ]}
        """
        let overview = try JSONDecoder().decode(ZigbeeOverview.self, from: Data(json.utf8))
        #expect(overview.networks.map(\.name) == ["Principal", "Garage"])
        #expect(overview.networks.map(\.online) == [true, false])
        #expect(ZigbeeNetworkInfo.preferred(overview.networks) == "principal")
        let old = try JSONDecoder().decode(ZigbeeOverview.self, from: Data("{\"configured\": false}".utf8))
        #expect(old.networks.isEmpty)
        #expect(ZigbeeNetworkInfo.preferred([]) == "")
    }

    @Test("1.27 — page Avancé : sections, lignes, et texte pour le support")
    func advanced() throws {
        let json = """
        {"device": "sonde-jade", "name": "Sonde Jade", "at": 1797400000000, "text": "Sonde Jade",
         "sections": [
           {"id": "identity", "title": "Identité", "rows": [{"label": "Identifiant", "value": "sonde-jade", "mono": true}]},
           {"id": "values", "title": "Toutes les valeurs", "raw": true, "note": "Telles que reçues.",
            "rows": [{"label": "temperature", "value": "20.4", "time": 1797399460000, "detail": "zigbee"}]}
         ]}
        """
        let info = try JSONDecoder().decode(AdvancedInfo.self, from: Data(json.utf8))
        #expect(info.sections.map(\.id) == ["identity", "values"])
        #expect(info.sections[1].raw == true)
        let row = try #require(info.sections[1].rows.first)
        #expect(row.extra(now: Date(timeIntervalSince1970: 1_797_400_000)) == "zigbee · il y a 9 min")
        #expect(info.sections[0].rows[0].extra() == nil)
        #expect(info.text == "Sonde Jade")
    }

    @Test("1.27 — accès à distance refusé par le relais : un message neutre, sans prix ni lien")
    func remoteOffMessage() {
        let text = APIError.remoteOff.message.lowercased()
        #expect(text.contains("accès à distance non activé"))
        for banned in ["€", "abonn", "http", "prix", "payer", "acheter"] {
            #expect(!text.contains(banned))
        }
    }
}
