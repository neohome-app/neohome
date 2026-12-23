import AVFoundation
import SwiftUI
import UIKit

// 1.9 — « Ajouter un appareil » sans demander comment il communique : une seule recherche met
// à l'écoute tout ce que la maison sait écouter, l'appareil trouvé se range dans une pièce.
// Et le catalogue du matériel compatible, pour vérifier avant d'acheter ou d'appairer.
// 1.17 — appareils Matter et Thread : on scanne leur QR code (ou on tape le code à 11 chiffres).

// MARK: - Modèles

struct CatalogRef: Decodable, Equatable {
    var id: String
    /// verified ou compatible
    var level: String
}

/// Un appareil vu par la recherche (ou déjà relié à NeoHome mais rangé dans aucune pièce).
struct FoundDevice: Decodable, Identifiable, Equatable {
    var ref: String
    /// zwave, zigbee, matter ou wifi
    var link: String
    var title: String
    var kind: String
    var kindLabel: String
    var suggestedName: String
    /// L'appareil a fini de se présenter : on peut le ranger.
    var ready: Bool
    /// Arrivé pendant cette recherche.
    var fresh: Bool
    var catalog: CatalogRef?
    var note: String?

    var id: String { ref }
    var isVerified: Bool { catalog?.level == "verified" }

    enum CodingKeys: String, CodingKey {
        case ref, title, kind, kindLabel, suggestedName, ready, fresh, catalog, note
        case link = "protocol"
    }
}

struct RadioState: Decodable, Equatable {
    var available: Bool
    var listening: Bool
    var error: String?
}

/// GET /api/add — où en est la recherche.
/// Ce que NeoHome répond à un code Matter et qui doit rester lisible, pas filer dans un message fugitif.
/// Un appareil déjà relié ne s'annonce plus : sans ce mot, on attendait trois minutes pour rien (17/12/2026).
enum MatterNote {
    /// Appairage lancé, avec une remarque de NeoHome (appareil du même modèle déjà là, appareil connu muet).
    static func afterStart(_ state: AddState) -> String? {
        guard let notice = state.notice?.trimmingCharacters(in: .whitespacesAndNewlines), !notice.isEmpty else { return nil }
        return notice
    }

    /// Appairage refusé parce qu'il n'y a rien à faire (déjà relié, ou un autre appairage tourne) : NeoHome
    /// répond « 409 » avec la phrase à montrer. Toute autre erreur reste une erreur.
    static func afterRefusal(_ error: Error) -> String? {
        guard let api = error as? APIError, case let .server(status, message) = api, status == 409, !message.isEmpty else { return nil }
        return message
    }
}

struct AddState: Decodable, Equatable {
    var active: Bool
    var startedAt: Double?
    var endsAt: Double?
    var radios: [String: RadioState]
    /// Un appareil sécurisé attend son code (5 premiers chiffres de l'étiquette).
    var needsPin: Bool
    var found: [FoundDevice]
    /// Ce que NeoHome a à dire sur l'appairage Matter qu'on vient de lancer (« un appareil de ce modèle
    /// attend déjà dans la liste »). Absent avec un NeoHome plus ancien.
    var notice: String?

    private static let links = [("zwave", "Z-Wave"), ("zigbee", "Zigbee"), ("matter", "Matter"), ("wifi", "Wi-Fi")]

    /// La maison a un contrôleur Matter en service : on peut appairer par code.
    var matterReady: Bool { radios["matter"]?.available == true }
    /// Un appairage Matter est en cours.
    var matterPairing: Bool { radios["matter"]?.listening == true }

    var fresh: [FoundDevice] { found.filter { $0.fresh } }
    var waiting: [FoundDevice] { found.filter { !$0.fresh } }
    var errors: [String] { Self.links.compactMap { radios[$0.0]?.error } }
    var listeningNames: [String] { Self.links.filter { radios[$0.0]?.listening == true }.map { $0.1 } }

    func secondsLeft(now: Date) -> Int {
        guard let endsAt else { return 0 }
        return max(0, Int(Fmt.date(ms: endsAt).timeIntervalSince(now).rounded()))
    }
}

struct AdoptRequest: Encodable, Equatable {
    var ref: String
    var name: String
    var room: String
    /// Seulement si la personne a corrigé le type deviné.
    var kind: String?
}

struct AddStartBody: Encodable {
    var protocolName: String?
    /// 1.27 — n'écouter que ce réseau Zigbee (« principal », « garage »…) ; sans lui, tous.
    var zigbeeNetwork: String?

    enum CodingKeys: String, CodingKey {
        case protocolName = "protocol"
        case zigbeeNetwork
    }
}

/// 1.27 — un réseau Zigbee de la maison (une clé et ses appareils) : « principal », « garage »…
struct ZigbeeNetworkInfo: Decodable, Equatable, Identifiable {
    /// Le nom qu'on envoie au serveur pour n'ouvrir que ce réseau.
    var id: String
    var label: String?
    var connected: Bool
    var bridgeOnline: Bool
    var devices: Int

    enum CodingKeys: String, CodingKey {
        case id, label, connected, bridgeOnline, devices
    }

    init(id: String, label: String? = nil, connected: Bool = true, bridgeOnline: Bool = true, devices: Int = 0) {
        self.id = id
        self.label = label
        self.connected = connected
        self.bridgeOnline = bridgeOnline
        self.devices = devices
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        label = try c.decodeIfPresent(String.self, forKey: .label)
        connected = try c.decodeIfPresent(Bool.self, forKey: .connected) ?? false
        bridgeOnline = try c.decodeIfPresent(Bool.self, forKey: .bridgeOnline) ?? false
        devices = try c.decodeIfPresent(Int.self, forKey: .devices) ?? 0
    }

    var online: Bool { connected && bridgeOnline }

    /// « Principal », « Garage »…
    var name: String {
        guard let label, !label.isEmpty, label != "principal" else { return tr("Principal") }
        return label.prefix(1).uppercased() + label.dropFirst()
    }

    /// Le réseau proposé d'office : le principal s'il répond, sinon le premier qui répond.
    static func preferred(_ list: [ZigbeeNetworkInfo]) -> String {
        (list.first { $0.id == "principal" && $0.online } ?? list.first { $0.online } ?? list.first)?.id ?? ""
    }
}

/// Ce que l'app lit de l'état Zigbee du serveur : seulement la liste des réseaux (absente sur un vieux serveur).
struct ZigbeeOverview: Decodable {
    var networks: [ZigbeeNetworkInfo]

    enum CodingKeys: String, CodingKey {
        case networks
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        networks = try c.decodeIfPresent([ZigbeeNetworkInfo].self, forKey: .networks) ?? []
    }
}

struct AddPinBody: Encodable {
    var pin: String
}

struct AddMatterBody: Encodable {
    var code: String
}

/// Code d'appairage Matter : le contenu du QR code (« MT:… ») ou le code à 11 ou 21 chiffres imprimé dessous.
enum MatterCode {
    private static let payloadCharacters = CharacterSet(charactersIn: "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ-.")

    /// Le code prêt à envoyer au serveur ; nil si le texte n'est pas un code Matter.
    static func parse(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.uppercased().hasPrefix("MT:") {
            let body = String(text.dropFirst(3)).uppercased()
            guard body.count >= 10, body.unicodeScalars.allSatisfy({ payloadCharacters.contains($0) }) else { return nil }
            return "MT:" + body
        }
        var digits = ""
        for character in text {
            if character >= "0" && character <= "9" {
                digits.append(character)
            } else if character != "-" && character != " " {
                return nil
            }
        }
        return digits.count == 11 || digits.count == 21 ? digits : nil
    }

    /// Un QR code Matter, et pas un autre QR code (lien, Wi-Fi…).
    /// Le QR code d'une boîte peut être une adresse web qui contient le code (IKEA :
    /// « https://matter.ikea.com/v1/add/?r=LED2407G8%2CMT%3A… ») : on va l'y chercher.
    static func fromQR(_ raw: String) -> String? {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.uppercased().hasPrefix("MT:") { return parse(text) }
        return embedded(in: text)
    }

    /// Le code Matter rangé dans un texte plus long (une adresse web), s'il y en a un.
    static func embedded(in raw: String) -> String? {
        let text = raw.removingPercentEncoding ?? raw
        var search = text.startIndex..<text.endIndex
        while let found = text.range(of: "MT:", options: .caseInsensitive, range: search) {
            search = found.upperBound..<text.endIndex
            // « MT: » doit commencer un mot : pas la fin de « GMT: » ou d'un autre mot.
            if found.lowerBound > text.startIndex {
                let before = text[text.index(before: found.lowerBound)]
                if before.isLetter || before.isNumber { continue }
            }
            var body = ""
            for character in text[found.upperBound...] {
                let upper = String(character).uppercased()
                guard upper.unicodeScalars.allSatisfy({ payloadCharacters.contains($0) }) else { break }
                body += upper
            }
            if let code = parse("MT:" + body) { return code }
        }
        return nil
    }
}

/// Recherche dans le catalogue (GET /api/catalog).
struct CatalogQuery: Equatable {
    var text = ""
    var type: String?
    var verifiedOnly = false
    var offset = 0
    var limit = 30

    static func escape(_ value: String) -> String {
        var allowed = CharacterSet.urlQueryAllowed
        allowed.remove(charactersIn: "&=+?#")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    var queryString: String {
        var parts = ["offset=\(offset)", "limit=\(limit)"]
        let words = text.trimmingCharacters(in: .whitespaces)
        if !words.isEmpty { parts.append("q=\(Self.escape(words))") }
        if let type { parts.append("type=\(Self.escape(type))") }
        if verifiedOnly { parts.append("verified=1") }
        return parts.joined(separator: "&")
    }
}

struct CatalogCard: Decodable, Identifiable, Equatable {
    var id: String
    var link: String
    var brand: String
    var model: String
    var description: String
    var type: String
    var typeLabel: String
    var level: String

    var isVerified: Bool { level == "verified" }

    enum CodingKeys: String, CodingKey {
        case id, brand, model, description, type, typeLabel, level
        case link = "protocol"
    }
}

struct CatalogPage: Decodable, Equatable {
    var total: Int
    var items: [CatalogCard]
}

struct CatalogPairing: Decodable, Equatable {
    var steps: [String]
    /// Procédure écrite par nous pour ce modèle.
    var ours: String?
    /// Notice du fabricant (en anglais).
    var manufacturer: String?
}

struct CatalogDetail: Decodable, Identifiable, Equatable {
    var id: String
    var link: String
    var brand: String
    var model: String
    var description: String
    var type: String
    var typeLabel: String
    var level: String
    var capabilities: [String]
    var pairing: CatalogPairing
    var notes: String?
    var verifiedSince: String?

    var isVerified: Bool { level == "verified" }

    /// Les étapes à montrer : la nôtre quand on en a une pour ce modèle, sinon la procédure générale.
    var howTo: [String] {
        guard let ours = pairing.ours else { return pairing.steps }
        return Array(pairing.steps.prefix(1)) + [ours]
    }

    enum CodingKeys: String, CodingKey {
        case id, brand, model, description, type, typeLabel, level, capabilities, pairing, notes, verifiedSince
        case link = "protocol"
    }
}

struct CatalogTypeFacet: Decodable, Identifiable, Equatable {
    var type: String
    var label: String
    var count: Int

    var id: String { type }
}

struct CatalogFacets: Decodable, Equatable {
    var total: Int
    var verified: Int
    var types: [CatalogTypeFacet]
}

// MARK: - Textes

struct KindChoice: Identifiable, Equatable {
    var id: String
    var label: String
}

enum AddText {
    /// Fiche du catalogue d'où la recherche a été lancée (sa procédure reste affichée pendant l'écoute).
    static let guideKey = "add-guide"
    static let facetsKey = "catalog-facets"

    static let generic = tr("Sur l'appareil : 3 appuis rapides sur son bouton, ou un appui long de 5 secondes selon le modèle.")
    static let matterLead = tr("Laisse l'appareil sous tension, près de la box : NeoHome le rejoint en Bluetooth, lui donne le réseau de la maison, puis lit ce qu'il sait faire. Compte une à deux minutes.")
    static let matterHelp = tr("Scanne le QR code Matter de l'appareil (sur l'appareil, sa notice ou l'intérieur de sa boîte), ou tape le code à 11 chiffres imprimé dessous.")
    static let waitingInfo = tr("Ces appareils sont déjà reliés à NeoHome mais ne sont dans aucune pièce : ils n'apparaissent nulle part tant que tu ne les as pas rangés.")

    /// Types proposés quand NeoHome s'est trompé, les plus courants d'abord.
    static let kinds: [KindChoice] = [
        KindChoice(id: "plug", label: tr("Prise")),
        KindChoice(id: "switch", label: tr("Interrupteur")),
        KindChoice(id: "light", label: tr("Éclairage")),
        KindChoice(id: "sensor", label: tr("Capteur")),
        KindChoice(id: "contact", label: tr("Détecteur d'ouverture")),
        KindChoice(id: "motion", label: tr("Détecteur de mouvement")),
        KindChoice(id: "leak", label: tr("Détecteur de fuite d'eau")),
        KindChoice(id: "smoke", label: tr("Détecteur de fumée")),
        KindChoice(id: "trv", label: tr("Tête de radiateur")),
        KindChoice(id: "thermostat", label: tr("Thermostat")),
        KindChoice(id: "repeater", label: tr("Répéteur")),
        KindChoice(id: "meter", label: tr("Compteur électrique")),
        KindChoice(id: "other", label: tr("Autre")),
    ]

    static func kindLabel(_ kind: String, found: FoundDevice) -> String {
        if kind == found.kind { return found.kindLabel }
        return kinds.first(where: { $0.id == kind })?.label ?? found.kindLabel
    }

    /// « 3:07 »
    static func countdown(_ seconds: Int) -> String {
        let s = max(0, seconds)
        return "\(s / 60):" + (s % 60 < 10 ? "0" : "") + "\(s % 60)"
    }

    /// Ce qu'il faut faire sur l'appareil pendant que NeoHome écoute.
    static func lead(_ guide: CatalogDetail?) -> String {
        guard let guide else { return generic }
        let step = guide.pairing.ours ?? (guide.pairing.steps.count > 1 ? guide.pairing.steps[1] : generic)
        return "\(guide.brand) \(guide.model) : \(step)"
    }

    static func subtitle(_ found: FoundDevice) -> String {
        [found.kindLabel, found.note].compactMap { $0 }.joined(separator: " · ")
    }

    static func level(_ verified: Bool) -> String {
        verified
            ? tr("Cet appareil a réellement été installé et utilisé avec NeoHome.")
            : tr("Ce modèle est connu : il devrait fonctionner, mais personne ne l'a encore essayé avec NeoHome.")
    }

    static func linkLabel(_ link: String) -> String {
        switch link {
        case "zwave": return "Z-Wave"
        case "zigbee": return "Zigbee"
        case "matter": return "Matter"
        default: return "Wi-Fi"
        }
    }

    static func count(_ total: Int) -> String {
        tr("\(total.formatted(.number.locale(L10n.locale))) modèle\(total > 1 ? "s" : "")")
    }

    /// Pictogramme d'un type du catalogue.
    static func symbol(_ type: String) -> String {
        switch type {
        case "heating": return "thermometer.medium"
        case "plug": return "powerplug.fill"
        case "switch": return "switch.2"
        case "light": return "lightbulb.fill"
        case "contact": return "door.left.hand.open"
        case "motion": return "figure.walk"
        case "leak": return "drop.fill"
        case "smoke": return "smoke.fill"
        case "cover": return "arrow.up.and.down"
        case "remote": return "hand.tap.fill"
        case "lock": return "lock.fill"
        case "siren": return "bell.fill"
        case "meter": return "bolt.fill"
        case "repeater": return "antenna.radiowaves.left.and.right"
        case "sensor": return "dot.radiowaves.left.and.right"
        default: return "shippingbox.fill"
        }
    }
}

// MARK: - Ajouter un appareil

struct AddDeviceView: View {
    @Environment(AppModel.self) private var model
    @State private var state: AddState?
    @State private var working = false
    @State private var pin = ""
    @State private var matterCode = ""
    /// Réponse de NeoHome à garder sous les yeux après un code Matter (voir `MatterNote`).
    @State private var matterNote: String?
    @State private var scanning = false
    @State private var picked: FoundDevice?
    @State private var addedName: String?
    @State private var facets: CatalogFacets? = ScreenMemo.get(AddText.facetsKey)
    /// 1.27 — les réseaux Zigbee de la maison ; le choix n'apparaît que s'il y en a plusieurs.
    @State private var networks: [ZigbeeNetworkInfo] = []
    /// Réseau choisi ; vide = tous (l'appareil rejoint celui qu'il entend le mieux).
    @State private var zigbeeNetwork = ""

    private var guide: CatalogDetail? {
        guard state?.active == true else { return nil }
        let saved: CatalogDetail? = ScreenMemo.get(AddText.guideKey)
        return saved
    }

    var body: some View {
        NeoScreen {
            if model.isAdmin {
                if let state, state.active {
                    listeningCard(state)
                } else {
                    startCard
                    if state?.matterReady == true {
                        matterCard
                    }
                }
                if let state {
                    foundSection(tr("Trouvé à l'instant"), state.fresh, info: nil)
                    foundSection(tr("Déjà connus, pas encore rangés"), state.waiting, info: AddText.waitingInfo)
                }
            }
            NavigationLink(value: Route.catalog) {
                CardRow(symbol: "checklist", tint: NeoStyle.glacier, title: tr("Mon appareil est-il compatible ?"),
                        subtitle: facets.map { tr("\(AddText.count($0.total)) connus, \($0.verified) vérifiés") } ?? tr("Le catalogue du matériel connu")) {
                    Chevron()
                }
            }
            .buttonStyle(PressableStyle())
        }
        .navigationTitle(tr("Ajouter un appareil"))
        .navigationBarTitleDisplayMode(.inline)
        .task { await watch() }
        // En revenant du catalogue, la recherche lancée là-bas s'affiche tout de suite.
        .onAppear {
            Task { @MainActor in await reload() }
        }
        .sheet(isPresented: $scanning) {
            MatterScanSheet { code in
                pair(code)
            }
        }
        .sheet(item: $picked) { found in
            AdoptSheet(found: found) { name in
                addedName = name
                Task { @MainActor in await reload() }
            }
        }
    }

    // MARK: Lecture

    private func reload() async {
        guard model.isAdmin else { return }
        if let fresh = await model.load(quiet: true, { try await model.api.addState() }) {
            state = fresh
        }
    }

    /// Suit la recherche : toutes les 1,5 s pendant l'écoute, de loin en loin sinon.
    private func watch() async {
        if facets == nil, let fresh = await model.load(quiet: true, { try await model.api.catalogFacets() }) {
            facets = fresh
            ScreenMemo.set(AddText.facetsKey, fresh)
        }
        guard model.isAdmin else { return }
        if networks.isEmpty, let list = await model.load(quiet: true, { try await model.api.zigbeeNetworks() }), list.count > 1 {
            networks = list
            zigbeeNetwork = ZigbeeNetworkInfo.preferred(list)
        }
        while !Task.isCancelled {
            await reload()
            try? await Task.sleep(nanoseconds: state?.active == true ? 1_500_000_000 : 5_000_000_000)
        }
    }

    // MARK: Cartes

    private var startCard: some View {
        VStack(spacing: 12) {
            AddGlyph(active: false)
            if let addedName {
                Label(tr("\(addedName) est dans la maison"), systemImage: "checkmark.circle.fill")
                    .font(NeoStyle.display(.title3))
                    .foregroundStyle(NeoStyle.moss)
                    .multilineTextAlignment(.center)
            } else {
                Text(tr("Prépare ton appareil, puis lance la recherche"))
                    .font(NeoStyle.display(.title3))
                    .foregroundStyle(NeoStyle.ink)
                    .multilineTextAlignment(.center)
                Text(tr("Branche-le ou mets ses piles, et garde-le près de toi. Pas besoin de savoir comment il communique : NeoHome écoute tout en même temps."))
                    .font(.subheadline)
                    .foregroundStyle(NeoStyle.ink2)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if networks.count > 1 {
                networkPicker
            }
            Button {
                start()
            } label: {
                Label(addedName == nil ? tr("Chercher mon appareil") : tr("Ajouter un autre appareil"), systemImage: "magnifyingglass")
            }
            .buttonStyle(NeoPrimaryButtonStyle())
            .disabled(working)
        }
        .frame(maxWidth: .infinity)
        .neoCard()
    }

    /// 1.27 — plusieurs clés Zigbee : sur laquelle écouter. Évite qu'une sonde rejoigne le réseau du garage.
    private var networkPicker: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("Sur quel réseau Zigbee ?"))
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(NeoStyle.ink)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(networks) { net in
                        Button(net.online ? net.name : tr("\(net.name) (ne répond pas)")) {
                            Haptics.tap()
                            zigbeeNetwork = net.id
                        }
                        .buttonStyle(NeoChipStyle(selected: zigbeeNetwork == net.id, tint: NeoStyle.ember))
                        .disabled(!net.online)
                    }
                    Button(tr("Tous")) {
                        Haptics.tap()
                        zigbeeNetwork = ""
                    }
                    .buttonStyle(NeoChipStyle(selected: zigbeeNetwork.isEmpty, tint: NeoStyle.ember))
                }
            }
            Text(tr("Choisis la clé la plus proche de l'appareil. Avec « Tous », il rejoint le réseau qu'il entend le mieux, pas forcément celui que tu attends."))
                .font(.footnote)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .contain)
    }

    private func listeningCard(_ current: AddState) -> some View {
        VStack(spacing: 12) {
            AddGlyph(active: true)
            Text(current.fresh.isEmpty ? tr("NeoHome écoute…") : tr("Appareil trouvé"))
                .font(NeoStyle.display(.title3))
                .foregroundStyle(NeoStyle.ink)
            Text(current.matterPairing ? AddText.matterLead : AddText.lead(guide))
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if current.fresh.isEmpty {
                // Le compte à rebours avance tout seul, sans attendre la prochaine lecture.
                TimelineView(.periodic(from: .now, by: 1)) { context in
                    Text(AddText.countdown(current.secondsLeft(now: context.date)))
                        .font(.system(.title2, design: .rounded).weight(.bold))
                        .monospacedDigit()
                        .foregroundStyle(NeoStyle.ink)
                        .accessibilityLabel(tr("Temps restant"))
                }
            }
            if current.needsPin {
                pinField
            }
            ForEach(current.errors, id: \.self) { message in
                Text(message)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(NeoStyle.amber)
                    .multilineTextAlignment(.center)
            }
            if !current.listeningNames.isEmpty {
                Text(tr("À l'écoute : \(current.listeningNames.joined(separator: " · "))"))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
            }
            Button(tr("Arrêter la recherche")) {
                stop()
            }
            .buttonStyle(NeoChipStyle(selected: false))
            .disabled(working)
        }
        .frame(maxWidth: .infinity)
        .neoCard(tint: NeoStyle.ember)
    }

    /// Appareil Matter ou Thread : son QR code à scanner, ou son code à taper.
    private var matterCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label(tr("Appareil Matter ou Thread"), systemImage: "qrcode")
                .font(.headline)
                .foregroundStyle(NeoStyle.ink)
            Text(AddText.matterHelp)
                .font(.subheadline)
                .foregroundStyle(NeoStyle.ink2)
                .fixedSize(horizontal: false, vertical: true)
            Button {
                Haptics.tap()
                scanning = true
            } label: {
                Label(tr("Scanner le QR code"), systemImage: "qrcode.viewfinder")
            }
            .buttonStyle(NeoPrimaryButtonStyle())
            .disabled(working)
            HStack(spacing: 8) {
                TextField("1234-567-8901", text: $matterCode)
                    .keyboardType(.numbersAndPunctuation)
                    .textFieldStyle(.roundedBorder)
                    .autocorrectionDisabled()
                    .accessibilityLabel(tr("Code Matter à 11 chiffres"))
                Button(tr("Appairer")) {
                    if let code = MatterCode.parse(matterCode) { pair(code) }
                }
                .buttonStyle(NeoChipStyle(selected: true, tint: NeoStyle.ember))
                .disabled(working || MatterCode.parse(matterCode) == nil)
                .fixedSize()
            }
            if let matterNote {
                Label {
                    Text(matterNote)
                        .font(.subheadline)
                        .foregroundStyle(NeoStyle.ink)
                        .fixedSize(horizontal: false, vertical: true)
                } icon: {
                    Image(systemName: "info.circle.fill")
                        .foregroundStyle(NeoStyle.ember)
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(RoundedRectangle(cornerRadius: 12, style: .continuous).fill(NeoStyle.ember.opacity(0.14)))
                .accessibilityIdentifier("matterNote")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .neoCard()
    }

    private var pinField: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(tr("Cet appareil demande son code : les 5 premiers chiffres imprimés sur son étiquette."))
                .font(.footnote)
                .foregroundStyle(NeoStyle.ink)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                TextField("12345", text: $pin)
                    .keyboardType(.numberPad)
                    .textFieldStyle(.roundedBorder)
                    .accessibilityLabel(tr("Code de l'appareil"))
                Button(tr("Envoyer")) {
                    sendPin()
                }
                .buttonStyle(NeoChipStyle(selected: true, tint: NeoStyle.ember))
                .disabled(pin.count != 5)
                .fixedSize()
            }
        }
    }

    @ViewBuilder
    private func foundSection(_ title: String, _ list: [FoundDevice], info: String?) -> some View {
        if !list.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                if let info {
                    SectionTitleInfo(title, info: info)
                } else {
                    SectionTitle(title)
                }
                ForEach(list) { found in
                    Button {
                        Haptics.tap()
                        picked = found
                    } label: {
                        CardRow(symbol: DeviceText.symbol(found.kind), tint: found.ready ? NeoStyle.moss : NeoStyle.ink3,
                                title: found.title, subtitle: AddText.subtitle(found)) {
                            if found.isVerified {
                                Pill(text: tr("Vérifié"), color: NeoStyle.moss)
                            }
                            Chevron()
                        }
                    }
                    .buttonStyle(PressableStyle())
                    .disabled(!found.ready)
                    .accessibilityHint(found.ready ? tr("Range l'appareil dans une pièce") : tr("L'appareil se présente encore"))
                }
            }
        }
    }

    // MARK: Actions

    private func start() {
        Haptics.tap()
        working = true
        addedName = nil
        ScreenMemo.set(AddText.guideKey, nil)
        Task { @MainActor in
            do {
                state = try await model.api.addStart(link: nil, zigbeeNetwork: networks.count > 1 && !zigbeeNetwork.isEmpty ? zigbeeNetwork : nil)
                Haptics.success()
            } catch {
                model.report(error)
            }
            working = false
        }
    }

    private func stop() {
        Haptics.tap()
        working = true
        Task { @MainActor in
            do {
                state = try await model.api.addStop()
                ScreenMemo.set(AddText.guideKey, nil)
            } catch {
                model.report(error)
            }
            working = false
        }
    }

    /// Lance l'appairage Matter avec le code scanné ou tapé ; la suite se lit comme une recherche.
    private func pair(_ code: String) {
        working = true
        addedName = nil
        ScreenMemo.set(AddText.guideKey, nil)
        Task { @MainActor in
            matterNote = nil
            do {
                let next = try await model.api.addMatter(code: code)
                state = next
                matterCode = ""
                matterNote = MatterNote.afterStart(next)
                model.show(tr("Appairage lancé"), isError: false)
                Haptics.success()
            } catch {
                // « Cet appareil est déjà relié » n'est pas une panne : le message reste sous le code.
                if let note = MatterNote.afterRefusal(error) {
                    matterNote = note
                    matterCode = ""
                } else {
                    model.report(error)
                }
            }
            working = false
        }
    }

    private func sendPin() {
        let code = pin
        Task { @MainActor in
            do {
                state = try await model.api.addPin(code)
                pin = ""
                model.show(tr("Code envoyé"), isError: false)
                Haptics.success()
            } catch {
                model.report(error)
            }
        }
    }
}

// MARK: - Scanner du QR code Matter

/// Grossissement de la caméra du scanner. Le QR code Matter est minuscule (un centimètre) : à la distance où
/// le grand-angle d'un iPhone fait le point (15 à 20 cm), il est trop petit dans l'image pour être lu.
/// On grossit donc l'image, et on prend la caméra qui passe seule en macro quand on s'approche.
enum ScanZoom {
    /// Les grossissements proposés, comptés à partir du grand-angle (« ×1 »).
    static let steps: [CGFloat] = [1, 2, 3]
    /// Celui du départ.
    static let initial: CGFloat = 2

    /// Le facteur du grand-angle. Une caméra qui commence à l'ultra grand-angle (triple, double grand-angle)
    /// compte « 1 » pour l'ultra grand-angle : le grand-angle est à son premier passage d'objectif (2 en général).
    static func wideFactor(startsUltraWide: Bool, switchOvers: [CGFloat]) -> CGFloat {
        guard startsUltraWide, let first = switchOvers.first, first > 1 else { return 1 }
        return first
    }

    /// Plafond : juste avant le passage au téléobjectif, qui ne fait pas le point de près.
    static func ceiling(startsUltraWide: Bool, switchOvers: [CGFloat], maximum: CGFloat) -> CGFloat {
        let tele = startsUltraWide ? switchOvers.dropFirst().first : switchOvers.first
        guard let tele, tele > 1 else { return maximum }
        return min(maximum, tele - 0.1)
    }

    /// Le facteur à donner à la caméra pour le grossissement voulu, dans ce qu'elle accepte.
    static func factor(for step: CGFloat, wideFactor: CGFloat, minimum: CGFloat, maximum: CGFloat) -> CGFloat {
        let wanted = max(wideFactor, 1) * max(step, 1)
        return min(max(wanted, minimum), max(maximum, minimum))
    }

    static func label(_ step: CGFloat) -> String {
        "×\(Int(step))"
    }
}

/// Caméra qui lit les QR codes ; chaque lecture remonte par `onRead`.
final class QRScannerController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    var onRead: ((String) -> Void)?
    var onFailure: (() -> Void)?
    private let session = AVCaptureSession()
    private var preview: AVCaptureVideoPreviewLayer?
    private let queue = DispatchQueue(label: "fr.neovation.neohome.qr")
    private var camera: AVCaptureDevice?
    private var startsUltraWide = false
    private var switchOvers: [CGFloat] = []
    private var zoomStep: CGFloat = ScanZoom.initial
    private var torchOn = false

    /// La caméra arrière la plus apte à lire de près : d'abord celles qui passent seules à l'ultra grand-angle
    /// quand le sujet est trop près pour le grand-angle (la « macro » des iPhone récents).
    private static func bestCamera() -> AVCaptureDevice? {
        let types: [AVCaptureDevice.DeviceType] = [.builtInTripleCamera, .builtInDualWideCamera, .builtInWideAngleCamera]
        let found = AVCaptureDevice.DiscoverySession(deviceTypes: types, mediaType: .video, position: .back).devices
        for type in types {
            if let device = found.first(where: { $0.deviceType == type }) { return device }
        }
        return AVCaptureDevice.default(for: .video)
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.black
        guard let camera = QRScannerController.bestCamera(),
              let input = try? AVCaptureDeviceInput(device: camera),
              session.canAddInput(input) else {
            fail()
            return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else {
            fail()
            return
        }
        session.addOutput(output)
        guard output.availableMetadataObjectTypes.contains(AVMetadataObject.ObjectType.qr) else {
            fail()
            return
        }
        output.setMetadataObjectsDelegate(self, queue: DispatchQueue.main)
        output.metadataObjectTypes = [AVMetadataObject.ObjectType.qr]
        self.camera = camera
        startsUltraWide = camera.deviceType == .builtInTripleCamera || camera.deviceType == .builtInDualWideCamera
        switchOvers = camera.virtualDeviceSwitchOverVideoZoomFactors.map { CGFloat(truncating: $0) }
        tune()
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = AVLayerVideoGravity.resizeAspectFill
        layer.frame = view.bounds
        view.layer.addSublayer(layer)
        preview = layer
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        let session = self.session
        queue.async { [weak self] in
            if !session.inputs.isEmpty && !session.isRunning { session.startRunning() }
            // La mise en route peut remettre le grossissement à zéro : on le redonne une fois l'image lancée.
            DispatchQueue.main.async { self?.tune() }
        }
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        setTorch(false)
        let session = self.session
        queue.async {
            if session.isRunning { session.stopRunning() }
        }
    }

    /// Mise au point continue, de près, et grossissement voulu.
    private func tune() {
        guard let camera else { return }
        do { try camera.lockForConfiguration() } catch { return }
        if camera.isFocusModeSupported(.continuousAutoFocus) { camera.focusMode = .continuousAutoFocus }
        if camera.isAutoFocusRangeRestrictionSupported { camera.autoFocusRangeRestriction = .near }
        // Les bornes dépendent du format d'image en cours : on les relit à chaque fois, un facteur hors bornes ferait planter l'appli.
        let wide = ScanZoom.wideFactor(startsUltraWide: startsUltraWide, switchOvers: switchOvers)
        let top = ScanZoom.ceiling(startsUltraWide: startsUltraWide, switchOvers: switchOvers, maximum: camera.maxAvailableVideoZoomFactor)
        camera.videoZoomFactor = ScanZoom.factor(for: zoomStep, wideFactor: wide, minimum: camera.minAvailableVideoZoomFactor, maximum: top)
        camera.unlockForConfiguration()
    }

    /// Grossissement choisi à l'écran (×1, ×2, ×3 à partir du grand-angle).
    func setZoom(_ step: CGFloat) {
        guard step != zoomStep else { return }
        zoomStep = step
        tune()
    }

    /// Lampe du téléphone, pour un code au fond d'un placard.
    func setTorch(_ on: Bool) {
        guard on != torchOn else { return }
        torchOn = on
        guard let camera, camera.hasTorch, camera.isTorchAvailable else { return }
        do { try camera.lockForConfiguration() } catch { return }
        camera.torchMode = on ? .on : .off
        camera.unlockForConfiguration()
    }

    private func fail() {
        let report = onFailure
        DispatchQueue.main.async { report?() }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
        for object in metadataObjects {
            if let code = object as? AVMetadataMachineReadableCodeObject, let text = code.stringValue {
                onRead?(text)
            }
        }
    }
}

struct QRScannerView: UIViewControllerRepresentable {
    var zoom: CGFloat = ScanZoom.initial
    var torch = false
    let onRead: (String) -> Void
    let onFailure: () -> Void

    func makeUIViewController(context: Context) -> QRScannerController {
        let controller = QRScannerController()
        controller.onRead = onRead
        controller.onFailure = onFailure
        controller.setZoom(zoom)
        return controller
    }

    func updateUIViewController(_ controller: QRScannerController, context: Context) {
        controller.setZoom(zoom)
        controller.setTorch(torch)
    }
}

/// Feuille du scanner : on vise le QR code Matter, la feuille se ferme dès qu'il est lu.
struct MatterScanSheet: View {
    @Environment(\.dismiss) private var dismiss
    let onCode: (String) -> Void
    @State private var access: AVAuthorizationStatus = AVCaptureDevice.authorizationStatus(for: .video)
    @State private var failed = false
    @State private var wrong = false
    @State private var done = false
    @State private var zoom: CGFloat = ScanZoom.initial
    @State private var torch = false

    init(onCode: @escaping (String) -> Void) {
        self.onCode = onCode
    }

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(Color.black)
                .navigationTitle(tr("Scanner le code Matter"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(tr("Annuler")) { dismiss() }
                    }
                }
        }
        .task {
            if access == .notDetermined {
                let granted: Bool = await AVCaptureDevice.requestAccess(for: .video)
                access = granted ? .authorized : .denied
            }
        }
    }

    @ViewBuilder
    private var content: some View {
        if failed {
            message(tr("La caméra n'est pas disponible sur cet appareil. Ferme cette fenêtre et tape le code à 11 chiffres."), settings: false)
        } else if access == .authorized {
            QRScannerView(zoom: zoom, torch: torch, onRead: { text in read(text) }, onFailure: { failed = true })
                .ignoresSafeArea(edges: .bottom)
                .overlay(alignment: .bottom) {
                    VStack(spacing: 10) {
                        HStack(spacing: 8) {
                            ForEach(ScanZoom.steps, id: \.self) { step in
                                Button(ScanZoom.label(step)) { zoom = step }
                                    .buttonStyle(NeoChipStyle(selected: zoom == step, tint: NeoStyle.ember))
                                    .accessibilityLabel(tr("Grossissement \(Int(step))"))
                            }
                            Button {
                                torch.toggle()
                            } label: {
                                Label(tr("Lampe"), systemImage: torch ? "flashlight.on.fill" : "flashlight.off.fill")
                            }
                            .buttonStyle(NeoChipStyle(selected: torch, tint: NeoStyle.ember))
                        }
                        Text(wrong ? tr("Ce QR code ne contient pas de code Matter. Cherche celui de l'appareil ou de sa boîte, près du logo Matter.") : tr("Vise le QR code Matter, à une dizaine de centimètres : l'image fait le point toute seule. S'il reste flou, recule un peu ou change le grossissement."))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(Color.white)
                            .multilineTextAlignment(.center)
                    }
                    .padding(14)
                    .frame(maxWidth: .infinity)
                    .background(Color.black.opacity(0.65))
                }
        } else if access == .notDetermined {
            ProgressView()
                .tint(Color.white)
        } else {
            message(tr("NeoHome n'a pas accès à la caméra. Autorise-la dans les réglages de l'iPhone, ou tape le code à 11 chiffres."), settings: true)
        }
    }

    private func message(_ text: String, settings: Bool) -> some View {
        VStack(spacing: 16) {
            Image(systemName: "camera.fill")
                .font(.system(size: 34, weight: .semibold))
                .foregroundStyle(Color.white.opacity(0.8))
                .accessibilityHidden(true)
            Text(text)
                .font(.subheadline)
                .foregroundStyle(Color.white)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if settings {
                Button(tr("Ouvrir les réglages")) {
                    if let url = URL(string: UIApplication.openSettingsURLString) {
                        UIApplication.shared.open(url)
                    }
                }
                .buttonStyle(NeoChipStyle(selected: true, tint: NeoStyle.ember))
            }
        }
        .padding(24)
    }

    private func read(_ text: String) {
        guard !done else { return }
        guard let code = MatterCode.fromQR(text) else {
            wrong = true
            return
        }
        done = true
        Haptics.success()
        dismiss()
        onCode(code)
    }
}

/// Rond de la recherche : les ondes s'animent pendant l'écoute.
private struct AddGlyph: View {
    var active: Bool

    var body: some View {
        Image(systemName: "dot.radiowaves.left.and.right")
            .font(.system(size: 34, weight: .semibold))
            .symbolEffect(.variableColor.iterative, isActive: active)
            .foregroundStyle(active ? NeoStyle.ember : NeoStyle.ink2)
            .frame(width: 84, height: 84)
            .background(Circle().fill(active ? NeoStyle.ember.opacity(0.16) : NeoStyle.panel2))
            .accessibilityHidden(true)
    }
}

/// Dernier geste : un nom, une pièce, et l'appareil rejoint la maison.
struct AdoptSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let found: FoundDevice
    let onAdded: (String) -> Void
    @State private var name: String
    @State private var room = ""
    @State private var kind: String
    @State private var kindChanged = false
    @State private var sending = false

    init(found: FoundDevice, onAdded: @escaping (String) -> Void) {
        self.found = found
        self.onAdded = onAdded
        _name = State(initialValue: found.suggestedName)
        _kind = State(initialValue: found.kind)
    }

    private var canAdd: Bool {
        !sending && !room.isEmpty && !name.trimmingCharacters(in: .whitespaces).isEmpty
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text(tr("Son nom"))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink2)
                        TextField(tr("Nom de l'appareil"), text: $name)
                            .textFieldStyle(.roundedBorder)
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        Text(tr("Sa pièce"))
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(NeoStyle.ink2)
                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 130), spacing: 8)], spacing: 8) {
                            ForEach(model.home?.rooms ?? []) { place in
                                Button(place.name) {
                                    Haptics.tap()
                                    room = place.id
                                }
                                .buttonStyle(NeoChipStyle(selected: room == place.id, tint: NeoStyle.ember))
                                .accessibilityAddTraits(room == place.id ? .isSelected : [])
                            }
                        }
                    }
                    HStack {
                        Text(tr("Reconnu comme"))
                            .foregroundStyle(NeoStyle.ink2)
                        Spacer()
                        Menu {
                            ForEach(AddText.kinds) { choice in
                                Button(choice.label) {
                                    kind = choice.id
                                    kindChanged = true
                                }
                            }
                        } label: {
                            HStack(spacing: 6) {
                                Text(AddText.kindLabel(kind, found: found))
                                    .fontWeight(.semibold)
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.caption)
                            }
                            .foregroundStyle(NeoStyle.ink)
                        }
                        .accessibilityHint(tr("Change le type si NeoHome s'est trompé"))
                    }
                    .font(.subheadline)
                    Button {
                        add()
                    } label: {
                        Text(sending ? tr("Ajout…") : tr("Ajouter à la maison"))
                    }
                    .buttonStyle(NeoPrimaryButtonStyle())
                    .disabled(!canAdd)
                }
                .padding(16)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle(found.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Plus tard")) { dismiss() }
                }
            }
            .onAppear {
                if room.isEmpty { room = model.home?.rooms.first?.id ?? "" }
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func add() {
        let request = AdoptRequest(ref: found.ref, name: name.trimmingCharacters(in: .whitespaces), room: room, kind: kindChanged ? kind : nil)
        sending = true
        Task { @MainActor in
            do {
                let device = try await model.api.addAdopt(request)
                Haptics.success()
                model.show(tr("\(device.name) est dans la maison"), isError: false)
                await model.loadDevices(quiet: true)
                await model.refresh()
                onAdded(device.name)
                dismiss()
            } catch {
                model.report(error)
            }
            sending = false
        }
    }
}

// MARK: - Catalogue

struct CatalogView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var type: String?
    @State private var verifiedOnly = false
    @State private var cards: [CatalogCard] = []
    @State private var total = 0
    @State private var loaded = false
    @State private var loadingMore = false
    @State private var facets: CatalogFacets? = ScreenMemo.get(AddText.facetsKey)
    @State private var detail: CatalogDetail?

    private var query: CatalogQuery {
        CatalogQuery(text: text, type: type, verifiedOnly: verifiedOnly)
    }

    var body: some View {
        NeoScreen {
            filters
            if cards.isEmpty {
                if loaded {
                    EmptyNote(symbol: "magnifyingglass", title: tr("Aucun modèle ne correspond"),
                              text: tr("Ça ne veut pas dire qu'il ne marchera pas : beaucoup d'appareils se font reconnaître tout seuls."))
                } else if !model.offline {
                    LoadingNote(text: tr("Lecture du catalogue…"))
                }
            } else {
                Text(AddText.count(total))
                    .font(.caption)
                    .foregroundStyle(NeoStyle.ink3)
                LazyVStack(spacing: 8) {
                    ForEach(cards) { card in
                        Button {
                            open(card)
                        } label: {
                            CardRow(symbol: AddText.symbol(card.type), tint: card.isVerified ? NeoStyle.moss : NeoStyle.ink2,
                                    title: "\(card.brand) \(card.model)",
                                    subtitle: "\(card.description) · \(card.typeLabel) · \(AddText.linkLabel(card.link))") {
                                Pill(text: card.isVerified ? tr("Vérifié") : tr("Compatible"), color: card.isVerified ? NeoStyle.moss : NeoStyle.ink2)
                            }
                        }
                        .buttonStyle(PressableStyle())
                    }
                }
                if cards.count < total {
                    Button(tr("Afficher plus")) {
                        more()
                    }
                    .buttonStyle(NeoChipStyle(selected: false))
                    .disabled(loadingMore)
                }
            }
        }
        .navigationTitle(tr("Matériel compatible"))
        .navigationBarTitleDisplayMode(.inline)
        // Chercher est le geste principal de cet écran : le champ reste visible, sans avoir à tirer la liste.
        .searchable(text: $text, placement: .navigationBarDrawer(displayMode: .always), prompt: tr("Marque, référence, « prise »…"))
        .task(id: query) { await search() }
        .task { await loadFacets() }
        .sheet(item: $detail) { item in
            CatalogDetailSheet(detail: item) {
                // La recherche est lancée : retour à « Ajouter un appareil », qui l'affiche.
                dismiss()
            }
        }
    }

    private var filters: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Button {
                    Haptics.tap()
                    verifiedOnly.toggle()
                } label: {
                    Label(tr("Vérifiés"), systemImage: "checkmark.seal.fill")
                }
                .buttonStyle(NeoChipStyle(selected: verifiedOnly, tint: NeoStyle.moss))
                .fixedSize()
                Button(tr("Tout")) {
                    Haptics.tap()
                    type = nil
                }
                .buttonStyle(NeoChipStyle(selected: type == nil, tint: NeoStyle.ember))
                .fixedSize()
                ForEach(facets?.types ?? []) { facet in
                    Button(facet.label) {
                        Haptics.tap()
                        type = type == facet.type ? nil : facet.type
                    }
                    .buttonStyle(NeoChipStyle(selected: type == facet.type, tint: NeoStyle.ember))
                    .fixedSize()
                }
            }
        }
    }

    private func loadFacets() async {
        guard facets == nil else { return }
        if let fresh = await model.load(quiet: true, { try await model.api.catalogFacets() }) {
            facets = fresh
            ScreenMemo.set(AddText.facetsKey, fresh)
        }
    }

    private func search() async {
        // Petite pause de frappe : une seule recherche quand on s'arrête d'écrire.
        try? await Task.sleep(nanoseconds: 250_000_000)
        if Task.isCancelled { return }
        let current = query
        if let page = await model.load(quiet: loaded, { try await model.api.catalog(current) }) {
            cards = page.items
            total = page.total
            loaded = true
        }
    }

    private func more() {
        var next = query
        next.offset = cards.count
        let wanted = next
        loadingMore = true
        Task { @MainActor in
            if let page = await model.load(quiet: true, { try await model.api.catalog(wanted) }) {
                cards += page.items
                total = page.total
            }
            loadingMore = false
        }
    }

    private func open(_ card: CatalogCard) {
        Haptics.tap()
        let id = card.id
        Task { @MainActor in
            if let item = await model.load({ try await model.api.catalogItem(id) }) {
                detail = item
            }
        }
    }
}

/// Fiche d'un modèle : ce qu'il sait faire, comment l'ajouter, et le bouton pour le faire.
struct CatalogDetailSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    let detail: CatalogDetail
    let onStarted: () -> Void
    @State private var working = false
    @State private var makerOpen = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(detail.description)
                        .font(NeoStyle.display(.title3))
                        .foregroundStyle(NeoStyle.ink)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        Pill(text: detail.typeLabel)
                        Pill(text: AddText.linkLabel(detail.link))
                        Pill(text: detail.isVerified ? tr("Vérifié") : tr("Compatible"), color: detail.isVerified ? NeoStyle.moss : NeoStyle.ink2)
                    }
                    Text(AddText.level(detail.isVerified))
                        .font(.subheadline)
                        .foregroundStyle(NeoStyle.ink2)
                        .fixedSize(horizontal: false, vertical: true)
                    if let notes = detail.notes, !notes.isEmpty {
                        Text(notes)
                            .font(.subheadline)
                            .foregroundStyle(NeoStyle.ink)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    if !detail.capabilities.isEmpty {
                        VStack(alignment: .leading, spacing: 6) {
                            SectionTitle(tr("Ce qu'il sait faire"))
                            Text(detail.capabilities.joined(separator: " · "))
                                .font(.subheadline)
                                .foregroundStyle(NeoStyle.ink)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    VStack(alignment: .leading, spacing: 8) {
                        SectionTitle(tr("Pour l'ajouter"))
                        ForEach(Array(detail.howTo.enumerated()), id: \.offset) { index, step in
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text("\(index + 1).")
                                    .fontWeight(.bold)
                                    .foregroundStyle(NeoStyle.ember)
                                Text(step)
                                    .foregroundStyle(NeoStyle.ink)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            .font(.subheadline)
                        }
                    }
                    if let maker = detail.pairing.manufacturer, !maker.isEmpty {
                        DisclosureGroup(tr("Notice du fabricant (en anglais)"), isExpanded: $makerOpen) {
                            Text(maker)
                                .font(.footnote)
                                .foregroundStyle(NeoStyle.ink2)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, 6)
                        }
                        .font(.subheadline.weight(.semibold))
                        .tint(NeoStyle.ink2)
                    }
                    if model.isAdmin {
                        Button {
                            start()
                        } label: {
                            Label(tr("Ajouter cet appareil"), systemImage: "plus")
                        }
                        .buttonStyle(NeoPrimaryButtonStyle())
                        .disabled(working)
                    }
                }
                .padding(16)
            }
            .background(AuroraBackground().ignoresSafeArea())
            .navigationTitle("\(detail.brand) \(detail.model)")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(tr("Fermer")) { dismiss() }
                }
            }
        }
        .presentationDetents([.large])
    }

    /// Lance la recherche réglée sur la bonne liaison ; la procédure de la fiche reste affichée pendant l'écoute.
    private func start() {
        Haptics.tap()
        working = true
        let link = detail.link
        Task { @MainActor in
            do {
                _ = try await model.api.addStart(link: link)
                ScreenMemo.set(AddText.guideKey, detail)
                Haptics.success()
                dismiss()
                onStarted()
            } catch {
                model.report(error)
            }
            working = false
        }
    }
}

// MARK: - Maison de démonstration

extension DemoAPI {
    private static let demoCatalog: [CatalogDetail] = [
        CatalogDetail(id: "zwave:0148:0003:0001", link: "zwave", brand: "Eurotronic", model: "Spirit", description: "Thermostatic Valve", type: "heating", typeLabel: tr("Chauffage"), level: "verified",
                      capabilities: [], pairing: CatalogPairing(steps: demoSteps, ours: nil, manufacturer: nil),
                      notes: tr("Tête thermostatique : consigne, température mesurée, ouverture de la vanne, pile."), verifiedSince: "2026-11-20"),
        CatalogDetail(id: "zwave:010f:0602:1001", link: "zwave", brand: "Fibaro", model: "FGWP-102", description: "Metered Wall Plug Switch", type: "plug", typeLabel: tr("Prise"), level: "verified",
                      capabilities: [], pairing: CatalogPairing(steps: demoSteps, ours: tr("Appuie 3 fois rapidement sur le bouton B, sur le boîtier de la prise."), manufacturer: "Triple click the B-button located on the Plug's casing."),
                      notes: tr("Prise avec mesure de la consommation."), verifiedSince: "2026-11-20"),
        CatalogDetail(id: "zigbee:sonoff:snzb-02d", link: "zigbee", brand: "SONOFF", model: "SNZB-02D", description: "Temperature and humidity sensor with screen", type: "sensor", typeLabel: tr("Capteur"), level: "verified",
                      capabilities: [tr("Température"), tr("Humidité"), tr("Pile")], pairing: CatalogPairing(steps: demoSteps, ours: tr("Garde le bouton à l'arrière appuyé 5 secondes, jusqu'à ce que le symbole de signal clignote à l'écran."), manufacturer: nil),
                      notes: tr("Thermomètre à écran, sonde de référence d'une pièce."), verifiedSince: "2026-11-20"),
        CatalogDetail(id: "zigbee:ikea:e2206", link: "zigbee", brand: "IKEA", model: "E2206", description: "INSPELNING smart plug (EU)", type: "plug", typeLabel: tr("Prise"), level: "compatible",
                      capabilities: [tr("Marche / arrêt"), tr("Puissance"), tr("Consommation")], pairing: CatalogPairing(steps: demoSteps, ours: nil, manufacturer: nil), notes: nil, verifiedSince: nil),
        CatalogDetail(id: "zigbee:philips:9290012573a", link: "zigbee", brand: "Philips", model: "9290012573A", description: "Hue white and color ambiance E27", type: "light", typeLabel: tr("Éclairage"), level: "compatible",
                      capabilities: [tr("Marche / arrêt"), tr("Variation"), tr("Couleur"), tr("Blanc chaud / froid")], pairing: CatalogPairing(steps: demoSteps, ours: nil, manufacturer: nil), notes: nil, verifiedSince: nil),
        CatalogDetail(id: "zigbee:aqara:mccgq11lm", link: "zigbee", brand: "Aqara", model: "MCCGQ11LM", description: "Door and window sensor", type: "contact", typeLabel: tr("Ouverture"), level: "compatible",
                      capabilities: [tr("Ouvert / fermé"), tr("Pile")], pairing: CatalogPairing(steps: demoSteps, ours: nil, manufacturer: nil), notes: nil, verifiedSince: nil),
    ]

    private static let demoSteps = [
        tr("Appuie sur « Ajouter cet appareil » : NeoHome se met à l'écoute."),
        tr("Sur l'appareil, appuie 3 fois rapidement sur son bouton (pour la plupart des modèles)."),
    ]

    private var demoAddState: AddState {
        let radio = RadioState(available: true, listening: demoSearching, error: nil)
        let nowMs = Double(Fmt.ms(Date()))
        var found: [FoundDevice] = []
        if demoSearching && !demoDevices.contains(where: { $0.id == "plug-bureau" }) {
            found.append(FoundDevice(ref: "zwave:22", link: "zwave", title: "Fibaro Wall Plug", kind: "plug", kindLabel: tr("Prise"), suggestedName: tr("Prise bureau"),
                                     ready: true, fresh: true, catalog: CatalogRef(id: "zwave:010f:0602:1001", level: "verified"), note: nil))
        }
        return AddState(active: demoSearching, startedAt: demoSearching ? nowMs - 45_000 : nil, endsAt: demoSearching ? nowMs + 195_000 : nil,
                        radios: ["zwave": radio, "zigbee": radio, "matter": RadioState(available: true, listening: false, error: nil), "wifi": RadioState(available: true, listening: false, error: nil)],
                        needsPin: false, found: found)
    }

    func addState() async throws -> AddState {
        demoAddState
    }

    func addStart(link: String?) async throws -> AddState {
        demoSearching = true
        return demoAddState
    }

    func addStop() async throws -> AddState {
        demoSearching = false
        return demoAddState
    }

    func addPin(_ pin: String) async throws -> AddState {
        demoAddState
    }

    func addMatter(code: String) async throws -> AddState {
        demoSearching = true
        return demoAddState
    }

    func addAdopt(_ request: AdoptRequest) async throws -> NeoDevice {
        let nowMs = Double(Fmt.ms(Date()))
        let device = NeoDevice(id: "plug-bureau", name: request.name, kind: request.kind ?? "plug", room: request.room, integration: "zwave", nodeId: 22,
                               model: "Fibaro Wall Plug FGWP102", critical: false, status: "Alive", lastSeen: nowMs,
                               readings: ["on": .bool(true), "powerW": .number(12.4)], readingsAt: ["on": nowMs, "powerW": nowMs],
                               controls: DeviceControls(setpoint: nil, modes: nil, power: true), entities: [])
        demoDevices.append(device)
        demoSearching = false
        return device
    }

    func catalog(_ query: CatalogQuery) async throws -> CatalogPage {
        let words = query.text.lowercased().split(separator: " ")
        let matches = Self.demoCatalog.filter { item in
            if let type = query.type, item.type != type { return false }
            if query.verifiedOnly && !item.isVerified { return false }
            let hay = "\(item.brand) \(item.model) \(item.description) \(item.typeLabel)".lowercased()
            return words.allSatisfy { hay.contains($0) }
        }
        let cards = matches.map { CatalogCard(id: $0.id, link: $0.link, brand: $0.brand, model: $0.model, description: $0.description, type: $0.type, typeLabel: $0.typeLabel, level: $0.level) }
        return CatalogPage(total: cards.count, items: Array(cards.dropFirst(query.offset).prefix(query.limit)))
    }

    func catalogFacets() async throws -> CatalogFacets {
        CatalogFacets(total: 8215, verified: 7, types: [
            CatalogTypeFacet(type: "heating", label: tr("Chauffage"), count: 442),
            CatalogTypeFacet(type: "plug", label: tr("Prise"), count: 566),
            CatalogTypeFacet(type: "light", label: tr("Éclairage"), count: 2417),
            CatalogTypeFacet(type: "sensor", label: tr("Capteur"), count: 458),
            CatalogTypeFacet(type: "contact", label: tr("Ouverture"), count: 292),
        ])
    }

    func catalogItem(_ id: String) async throws -> CatalogDetail {
        guard let item = Self.demoCatalog.first(where: { $0.id == id }) else {
            throw APIError.server(status: 404, message: tr("Fiche inconnue"))
        }
        return item
    }
}
