import Foundation
import Testing
@testable import NeoHome

@Suite("Réserve de fioul (1.2)")
struct FuelTests {
    @Test("GET /api/fuel : niveau, débit appris, jours restants, série et relevés")
    func report() throws {
        let r = try Fixture.decode(FuelReport.self, "fuel")
        #expect(r.status == "ok")
        #expect(r.summary == "Réserve atteinte vers le 13 décembre (42 jours).")
        #expect(r.isEmpty == false)
        #expect(r.needsAttention == false)
        let level = try #require(r.level)
        #expect(level.liters == 1409.2)
        #expect(level.pct == 70)
        #expect(level.anchor.liters == 1440)
        #expect(level.anchor.isRefill == false)
        #expect(level.burnHoursSince == 8.93)
        #expect(r.rate?.value == 3.45)
        #expect(r.rate?.source == "learned")
        #expect(r.rate?.learned?.hours == 17.38)
        #expect(r.perDay?.d7 == 30.7)
        #expect(r.daysLeft?.reserve == 42)
        #expect(r.daysLeft?.empty == 45)
        #expect(r.dates?.reserve != nil)
        #expect(r.weather?.used == false)
        #expect(isNil(r.weather?.k))
        let series = try #require(r.series)
        #expect(series.estimate.count == 14)
        #expect(series.estimate.first?.v == 1500)
        #expect(series.projection.first?.v == 1409.2)
        #expect(series.projection.last?.v == 0)
        #expect(r.daily?.count == 3)
        #expect(r.readings.count == 2)
        #expect(r.readings[0].kind == "reading")
        #expect(r.readings[1].isRefill)
        #expect(r.readings[1].note == "Livraison")
        #expect(r.settings == FuelSettings(capacity: 2000, reserve: 100, alertDays: 15, rateOverride: nil))
        #expect(r.stale == false)
    }

    @Test("Aucun relevé : pas de niveau, invitation à relever la jauge")
    func empty() throws {
        let r = try Fixture.decode(FuelReport.self, "fuel-empty")
        #expect(r.status == "empty")
        #expect(r.isEmpty)
        #expect(isNil(r.level))
        #expect(isNil(r.rate?.value))
        #expect(r.rate?.source == "none")
        #expect(r.readings.isEmpty)
        #expect(r.series?.estimate.isEmpty == true)
        #expect(r.summary.hasPrefix("Relève la jauge"))
    }

    @Test("Réglages envoyés : les valeurs vides partent en null (pour effacer le débit manuel)")
    func settingsEncoding() throws {
        let data = try JSONEncoder().encode(FuelSettings(capacity: nil, reserve: 150, alertDays: 20, rateOverride: nil))
        let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect(json.keys.sorted() == ["alertDays", "capacity", "rateOverride", "reserve"])
        #expect(json["capacity"] is NSNull)
        #expect(json["rateOverride"] is NSNull)
        #expect((json["alertDays"] as? Int) == 20)
        let set = try JSONEncoder().encode(FuelSettings(capacity: 2000, reserve: 100, alertDays: 15, rateOverride: 3.22))
        let back = try JSONDecoder().decode(FuelSettings.self, from: set)
        #expect(back.rateOverride == 3.22)
        #expect(back.capacity == 2000)
    }

    @Test("Relevé envoyé : litres, date en millisecondes, sorte")
    func readingRequest() throws {
        let data = try JSONEncoder().encode(FuelReadingRequest(liters: 850, at: 1_793_461_743_495, kind: "refill", note: nil))
        let json = try #require(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        #expect((json["liters"] as? Double) == 850)
        #expect((json["at"] as? NSNumber)?.int64Value == 1_793_461_743_495)
        #expect((json["kind"] as? String) == "refill")
        #expect(isNil(json["note"]))
    }

    @Test("Gicleur, saisie et mise en forme")
    func text() {
        #expect(FuelText.litersPerHour(nozzleUSGal: 0.85) == 3.22)
        #expect(FuelText.litersPerHour(nozzleUSGal: 0.75) == 2.84)
        #expect(FuelText.parse("0,85") == 0.85)
        #expect(FuelText.parse("1 500") == 1500)
        #expect(FuelText.parse("1\u{202F}500") == 1500)
        #expect(FuelText.parse("") == nil)
        #expect(FuelText.parse("abc") == nil)
        #expect(FuelText.liters(1409.2) == "1\u{202F}409\u{00A0}L")
        #expect(FuelText.rate(3.45) == "3,45\u{00A0}L/h")
        #expect(FuelText.rate(3.5) == "3,5\u{00A0}L/h")
        #expect(FuelText.perDay(18.4) == "≈\u{00A0}18,4\u{00A0}L/jour")
        #expect(FuelText.decimal(3, digits: 2) == "3")
        #expect(FuelText.status("soon") == "Pense à commander")
        #expect(isNil(FuelText.status("ok")))
    }

    @Test("Mode démo : un plein, deux relevés, et la réserve dans plus de 15 jours")
    func demo() async throws {
        let demo = DemoAPI(guest: false)
        let r = try await demo.fuel()
        #expect(r.readings.count == 3)
        #expect(r.status == "ok")
        let liters = try #require(r.level?.liters)
        #expect(liters > 600 && liters < 1000)
        let after = try await demo.addFuelReading(FuelReadingRequest(liters: 1800, at: Fmt.ms(Date()), kind: "refill", note: nil))
        #expect(after.readings.count == 4)
        #expect(after.level?.liters == 1800)
        let removed = try await demo.deleteFuelReading(after.readings[0].id)
        #expect(removed.readings.count == 3)
    }
}
