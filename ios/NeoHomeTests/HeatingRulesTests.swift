import Foundation
import Testing
@testable import NeoHome

@Suite("Invités : fourchette de température")
struct GuestRulesTests {
    let bounds = Bounds(min: 17, max: 21)
    let presets = GuestPresets(comfort: 20, eco: 17)

    @Test("±0,5 °C à partir de la consigne affichée")
    func steps() {
        #expect(GuestRules.step(current: 19, delta: 0.5, bounds: bounds, presets: presets) == 19.5)
        #expect(GuestRules.step(current: 19, delta: -0.5, bounds: bounds, presets: presets) == 18.5)
        // Une consigne « tordue » retombe sur le demi-degré
        #expect(GuestRules.step(current: 19.3, delta: 0.5, bounds: bounds, presets: presets) == 20)
    }

    @Test("Jamais en dehors de la fourchette")
    func clamped() {
        #expect(GuestRules.step(current: 21, delta: 0.5, bounds: bounds, presets: presets) == 21)
        #expect(GuestRules.step(current: 17, delta: -0.5, bounds: bounds, presets: presets) == 17)
        #expect(GuestRules.step(current: 25, delta: -0.5, bounds: bounds, presets: presets) == 21)
        #expect(GuestRules.clamp(8, bounds: bounds) == 17)
    }

    @Test("Sans consigne connue : on part de l'Éco, sinon du bas de la fourchette")
    func fallback() {
        #expect(GuestRules.step(current: nil, delta: 0.5, bounds: bounds, presets: presets) == 17.5)
        #expect(GuestRules.step(current: nil, delta: 0.5, bounds: Bounds(min: 18, max: 20), presets: nil) == 18.5)
    }

    @Test("Boutons grisés aux bornes")
    func buttons() {
        #expect(GuestRules.canDecrease(17, bounds: bounds) == false)
        #expect(GuestRules.canDecrease(17.5, bounds: bounds) == true)
        #expect(GuestRules.canIncrease(21, bounds: bounds) == false)
        #expect(GuestRules.canIncrease(nil, bounds: bounds) == true)
    }

    @Test("Ce que le serveur accepte (fixture : 25 °C refusé entre 17 et 21)")
    func serverBounds() throws {
        #expect(GuestRules.isAllowed(20.5, bounds: bounds))
        #expect(GuestRules.isAllowed(25, bounds: bounds) == false)
        let refused = try Fixture.decode(ServerError.self, "error-guest-bounds")
        #expect(refused.error?.contains("entre 17 et 21") == true)
    }

    @Test("Les bornes de l'invité viennent de son compte")
    func boundsFromAccount() throws {
        let auth = try Fixture.decode(AuthInfo.self, "auth-guest")
        let user = try #require(auth.user)
        let b = try #require(user.bounds)
        #expect(GuestRules.step(current: 20.5, delta: 0.5, bounds: b, presets: nil) == 21)
        #expect(GuestRules.step(current: 21, delta: 0.5, bounds: b, presets: nil) == 21)
    }
}

@Suite("Famille et admin : réglages d'une pièce")
struct HeatingRulesTests {
    @Test("±0,5 °C à partir de la consigne du programme")
    func bumpFromProgram() throws {
        let view = try Fixture.decode(RoomHeatingView.self, "room-program")
        #expect(HeatingRules.bumped(target: view.target, fallback: nil, delta: 0.5) == 20.5)
        #expect(HeatingRules.bumped(target: view.target, fallback: nil, delta: -0.5) == 19.5)
    }

    @Test("Hors-gel : on repart de 10 °C ; bornes du serveur 5…28 °C")
    func bumpLimits() {
        let frost = HeatingTarget(source: "mode", preset: "frost", setpoint: 8, frost: true, since: nil, next: nil)
        #expect(HeatingRules.bumped(target: frost, fallback: nil, delta: 0.5) == 10.5)
        let hot = HeatingTarget(source: "override", preset: nil, setpoint: 28, frost: false, since: nil, next: nil)
        #expect(HeatingRules.bumped(target: hot, fallback: nil, delta: 0.5) == 28)
        #expect(HeatingRules.bumped(target: nil, fallback: 5, delta: -0.5) == 5)
        #expect(HeatingRules.bumped(target: nil, fallback: nil, delta: 0.5) == nil)
    }

    @Test("« 20 °C puis Nuit à 22:30 »")
    func summary() throws {
        let view = try Fixture.decode(RoomHeatingView.self, "room-override")
        let target = try #require(view.target)
        let now = TestClock.date(ms: 1_793_305_834_683)
        #expect(HeatingText.summary(target, now: now, timeZone: TestClock.paris) == "20\u{00A0}°C puis Nuit à 22:30")
        #expect(HeatingText.source(target) == "Réglage temporaire")

        let guest = try Fixture.decode(RoomHeatingView.self, "room-guest-override")
        let guestTarget = try #require(guest.target)
        #expect(HeatingText.summary(guestTarget, now: now, timeZone: TestClock.paris) == "20,5\u{00A0}°C puis Nuit à 22:30")
    }

    @Test("Source de la consigne")
    func source() throws {
        let program = try #require(try Fixture.decode(RoomHeatingView.self, "room-program").target)
        #expect(HeatingText.source(program) == "Confort")
        let away = HeatingTarget(source: "mode", preset: "eco", setpoint: 17, frost: false, since: nil, next: nil)
        #expect(HeatingText.source(away) == "Maison en Absent")
        let frost = HeatingTarget(source: "mode", preset: "frost", setpoint: 8, frost: true, since: nil, next: nil)
        #expect(HeatingText.source(frost) == "Maison en Hors-gel")
        #expect(HeatingText.summary(frost) == "Hors-gel")
    }

    @Test("Mode de la maison avec une arrivée prévue")
    func houseMode() throws {
        let heating = try Fixture.decode(HeatingOverview.self, "heating-arrival")
        let now = TestClock.date(ms: 1_793_305_843_216) // jeudi 21:30
        #expect(HeatingText.houseMode(heating.mode, now: now, timeZone: TestClock.paris) == "Hors-gel jusqu'à l'arrivée samedi à 21:30. Préchauffage samedi à 17:30.")
        let home = try Fixture.decode(HeatingOverview.self, "heating")
        #expect(HeatingText.houseMode(home.mode).hasPrefix("Chaque pièce suit son planning"))
    }

    @Test("Libellés des préréglages")
    func labels() {
        #expect(Preset.allCases.map(\.label) == ["Confort", "Éco", "Nuit", "Hors-gel"])
        #expect(Preset.label(for: "night") == "Nuit")
        #expect(HouseModeKind.allCases.map(\.label) == ["Présent", "Absent", "Hors-gel"])
    }
}

@Suite("Mode démo (captures d'écran)")
struct DemoTests {
    @Test("La maison d'exemple a les pièces de La Grange")
    func demoHome() async throws {
        let demo = DemoAPI(guest: false)
        let home = try await demo.home()
        #expect(home.rooms.map(\.name) == ["Cuisine", "Salon", "Entrée", "Chambre RDC", "Sous-sol", "Chambre bleue", "Chambre verte"])
        #expect(home.boiler?.startsLastHour == 4)
        let salon = try await demo.roomView("salon")
        #expect(!isNil(salon.override))
        #expect(salon.calibration?.sensor?.name == "Thermomètre salon")
    }

    @Test("L'invité de démo reste dans sa fourchette")
    func demoGuest() async throws {
        let demo = DemoAPI(guest: true)
        let home = try await demo.guestHome()
        #expect(home.rooms.count == 3)
        await #expect(throws: APIError.self) {
            _ = try await demo.setOverride(room: "salon", .setpoint(25))
        }
        let view = try await demo.setOverride(room: "salon", .preset(.comfort))
        #expect(view.override?.setpoint == 20)
    }

    @Test("Changer de mode lève les dérogations")
    func demoMode() async throws {
        let demo = DemoAPI(guest: false)
        _ = try await demo.setHouseMode(HouseModeRequest(mode: "away", arrival: nil, preheatMinutes: nil))
        let salon = try await demo.roomView("salon")
        #expect(isNil(salon.override))
        #expect(salon.target?.source == "mode")
        #expect(salon.target?.preset == "eco")
    }
}
