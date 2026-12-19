import Foundation
import Testing
@testable import NeoHome

@Suite("Mise en forme à la française")
struct FormattingTests {
    private let nbsp = "\u{00A0}"

    @Test("Températures : virgule, une décimale, espace insécable avant °C")
    func temperature() {
        #expect(Fmt.temperature(17.5) == "17,5\(nbsp)°C")
        #expect(Fmt.temperature(17) == "17,0\(nbsp)°C")
        #expect(Fmt.temperature(19.04) == "19,0\(nbsp)°C")
        #expect(Fmt.temperature(19.06) == "19,1\(nbsp)°C")
        #expect(Fmt.temperature(-2.3) == "-2,3\(nbsp)°C")
        #expect(Fmt.temperature(-0.04) == "0,0\(nbsp)°C")
        #expect(Fmt.temperature(nil) == "–")
    }

    @Test("Consignes compactes : « 17 °C » mais « 20,5 °C »")
    func compact() {
        #expect(Fmt.temperature(17, compact: true) == "17\(nbsp)°C")
        #expect(Fmt.temperature(20.5, compact: true) == "20,5\(nbsp)°C")
        #expect(Fmt.number(8, compact: true) == "8")
    }

    @Test("Tuiles, watts et pourcentages")
    func shortForms() {
        #expect(Fmt.degrees(18.4) == "18,4°")
        #expect(Fmt.degrees(nil) == "–")
        #expect(Fmt.watts(206.6) == "207\(nbsp)W")
        #expect(Fmt.percent(52) == "52\(nbsp)%")
    }

    @Test("Heures et jours, comme « when() » du web")
    func when() {
        let now = TestClock.date(ms: 1_793_305_834_683) // jeudi 29 octobre 2026, 21:30 à Paris
        let tz = TestClock.paris
        #expect(Fmt.time(TestClock.date(ms: 1_793_309_400_000), timeZone: tz) == "22:30")
        #expect(Fmt.when(TestClock.date(ms: 1_793_309_400_000), now: now, timeZone: tz) == "à 22:30")
        #expect(Fmt.when(now.addingTimeInterval(86_400), now: now, timeZone: tz) == "demain à 21:30")
        #expect(Fmt.when(TestClock.date(ms: 1_793_478_643_205), now: now, timeZone: tz) == "samedi à 21:30")
    }

    @Test("Il y a…")
    func ago() {
        let now = Date(timeIntervalSince1970: 1_000_000)
        #expect(Fmt.ago(now.addingTimeInterval(-10), now: now) == "à l'instant")
        #expect(Fmt.ago(now.addingTimeInterval(-300), now: now) == "il y a 5 min")
        #expect(Fmt.ago(now.addingTimeInterval(-7200), now: now) == "il y a 2 h")
        #expect(Fmt.ago(nil, now: now) == "jamais")
    }

    @Test("Météo : codes WMO")
    func weather() {
        #expect(Weather.label(3) == "Couvert")
        #expect(Weather.label(0) == "Ciel dégagé")
        #expect(Weather.label(nil) == "pas de météo")
        #expect(Weather.label(42) == "–")
        #expect(Weather.symbol(0, isDay: false) == "moon.stars.fill")
        #expect(Weather.symbol(95) == "cloud.bolt.rain.fill")
    }
}

@Suite("Couleur des températures (échelle du web)")
struct ThermalTests {
    @Test("Les paliers donnent exactement la couleur du web")
    func stops() {
        #expect(Thermal.rgb(-8) == Thermal.RGB(r: 58, g: 76, b: 192))
        #expect(Thermal.rgb(18) == Thermal.RGB(r: 236, g: 191, b: 72))
        #expect(Thermal.rgb(21) == Thermal.RGB(r: 255, g: 128, b: 52))
        #expect(Thermal.rgb(25) == Thermal.RGB(r: 226, g: 62, b: 52))
    }

    @Test("Entre deux paliers, on mélange (19,5 °C = mi-chemin entre 18 et 21)")
    func interpolation() {
        // 18 → 21 : k = 0,5 → (236+255)/2, (191+128)/2, (72+52)/2
        #expect(Thermal.rgb(19.5) == Thermal.RGB(r: 246, g: 160, b: 62))
    }

    @Test("Au-delà des bornes, la couleur reste celle du bout de l'échelle")
    func clamped() {
        #expect(Thermal.rgb(-30) == Thermal.rgb(-8))
        #expect(Thermal.rgb(40) == Thermal.rgb(25))
    }

    @Test("Sans mesure : gris neutre")
    func unknown() {
        #expect(Thermal.rgb(nil) == Thermal.unknown)
    }

    @Test("Repères froid / frais / doux / chaud")
    func buckets() {
        #expect(Thermal.bucket(6.7) == "froid")
        #expect(Thermal.bucket(12.8) == "frais")
        #expect(Thermal.bucket(19.4) == "doux")
        #expect(Thermal.bucket(21) == "chaud")
        #expect(Thermal.bucket(24) == "très chaud")
        #expect(Thermal.bucket(nil) == "inconnue")
    }
}
