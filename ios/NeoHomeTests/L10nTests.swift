import Foundation
import Testing
@testable import NeoHome

/// Traductions de l'appli : le français du code, l'anglais, l'allemand et l'espagnol des dictionnaires.
struct L10nTests {
    private let en = L10n(lang: "en")
    private let de = L10n(lang: "de")
    private let es = L10n(lang: "es")

    @Test func lesTestsSontEnFrancais() {
        #expect(L10n.lang == "fr")
        #expect(tr("Consigne \(21) °C") == "Consigne 21 °C")
    }

    @Test func langueDuTelephone() {
        #expect(L10n.choose(["de-CH", "fr-CH"]) == "de")
        #expect(L10n.choose(["it-IT", "fr-FR"]) == "fr")
        #expect(L10n.choose(["es-MX"]) == "es")
        #expect(L10n.choose(["it-IT"]) == "en")
        #expect(L10n.choose([]) == "en")
    }

    @Test func dictionnairesEmbarques() {
        // Ceux du site (plus de 3 000 textes) et ceux de l'appli.
        #expect(en.count > 4000)
        #expect(de.count > 4000)
        #expect(es.count > 4000)
    }

    @Test func texteAvecValeurs() {
        #expect(en.translate("Annuler") == "Cancel")
        #expect(de.translate("Annuler") == "Abbrechen")
        #expect(en.translate("Nouvelle consigne \("19 °C")") == "New setpoint 19 °C")
        #expect(de.translate("\("Lampe") : consigne \("19 °C") envoyée").contains("19 °C"))
        #expect(en.translate("Un texte que personne n'a traduit \(3)") == "Un texte que personne n'a traduit 3")
    }

    @Test func pluriels() {
        #expect(en.translate("\(1) pièce\("")") == "1 room")
        #expect(en.translate("\(3) pièce\("s")") == "3 rooms")
        #expect(de.translate("\(3) pièce\("s")") == "3 Räume")
        #expect(es.translate("\(1) pièce\("")") == "1 habitación")
    }

    @Test func variableDuScenarioGardee() {
        let text = en.translate("Demain est un jour Tempo {value} : évite machines et recharge de 6 h à 22 h.")
        #expect(text.contains("{value}"))
        #expect(!text.contains("Demain"))
    }

    @Test func phrasesDeLaMaison() {
        #expect(en.server("Fioul : réserve atteinte (environ 210 L)") == "Oil: reserve reached (about 210 L)")
        #expect(en.server("Bruno le jardinier") == "Bruno le jardinier")
        #expect(en.server("") == "")
    }

    @Test func reponseDeLaMaison() throws {
        let value: [String: Any] = [
            "name": "Annuler", "label": "Température",
            "actions": [["type": "notify", "message": "Pile faible"]],
            "list": [["title": "Pile faible", "count": 3, "on": true]],
        ]
        let out = try #require(en.localize(value, key: "") as? [String: Any])
        #expect(out["name"] as? String == "Annuler")
        #expect(out["label"] as? String == "Temperature")
        let action = try #require((out["actions"] as? [[String: Any]])?.first)
        #expect(action["message"] as? String == "Pile faible")
        let item = try #require((out["list"] as? [[String: Any]])?.first)
        #expect(item["title"] as? String == en.translate("Pile faible"))
        #expect(item["count"] as? Int == 3)
        #expect(item["on"] as? Bool == true)
    }

    @Test func trousAuPlusCourt() {
        let fixed = ["Entre ", " et ", " %"].map { Array($0.utf8) }
        let found = L10n.match(Array("Entre 3 et 5 et 7 %".utf8), fixed)?.map { String(decoding: $0, as: UTF8.self) }
        #expect(found == ["3", "5 et 7"])
        #expect(isNil(L10n.match(Array("Entre 3 et %".utf8), fixed)))
    }
}
