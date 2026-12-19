import Foundation

/// Phrases « Quand / Si / Alors » d'un scénario, comme describe() dans web/src/lib/automation.ts.
enum AutomationText {
    struct Sentence {
        var when: String
        var ifs: [String]
        var thens: [String]
        var elses: [String]
    }

    static let houseModes = ["home": "Présent", "away": "Absent", "frost": "Hors-gel"]
    static let tempo = [1: "bleu", 2: "blanc", 3: "rouge"]
    static let dayShort = ["lun", "mar", "mer", "jeu", "ven", "sam", "dim"]
    private static let heatModes = ["heat": "confort", "eco": "éco", "off": "arrêt", "boost": "boost"]
    private static let ops = ["<": "est sous", "<=": "est au plus", ">": "dépasse", ">=": "est au moins", "=": "vaut", "!=": "ne vaut pas"]

    static func describe(_ a: Automation, catalog: AutomationCatalog?) -> Sentence {
        let triggers = [a.trigger] + (a.extraTriggers ?? [])
        let when = groupedTriggers(triggers, catalog).joined(separator: ", ou quand ")
        let ifs = groupedConditions(a.conditions ?? [], any: a.match == "any", catalog)
        let thens = a.actions.map { action($0, catalog) }
        let elses = (a.elseActions ?? []).map { action($0, catalog) }
        return Sentence(when: when, ifs: ifs, thens: thens, elses: elses)
    }

    // MARK: Regroupements (comme la vue « en un coup d'œil » du site)

    /// « Sonde t° Salon » → « Salon », « Radiateur chambre bleue » → « Chambre bleue ».
    static func shortName(_ name: String) -> String {
        let pattern = #"^(sonde( t°| de température| temp\.?)?|radiateur|thermostat|tête( thermostatique)?|capteur|détecteur)\s+"#
        let short = name.replacingOccurrences(of: pattern, with: "", options: [.regularExpression, .caseInsensitive]).trimmingCharacters(in: .whitespaces)
        let kept = short.isEmpty ? name : short
        return kept.prefix(1).uppercased() + kept.dropFirst()
    }

    private static func list(_ items: [String]) -> String {
        guard items.count > 1, let last = items.last else { return items.first ?? "" }
        return "\(items.dropLast().joined(separator: ", ")) et \(last)"
    }

    /// Plusieurs heures le même jour, plusieurs pièces sous le même seuil : une seule phrase.
    static func groupedTriggers(_ all: [JSONValue], _ catalog: AutomationCatalog?) -> [String] {
        var out: [String] = []
        var used = Set<Int>()
        for (i, t) in all.enumerated() {
            if used.contains(i) { continue }
            used.insert(i)
            let kind = t["type"]?.string ?? ""
            if kind == "time" {
                let same = all.indices.filter { $0 == i || (!used.contains($0) && all[$0]["type"]?.string == "time" && ints(all[$0]["days"]) == ints(t["days"])) }
                if same.count > 1 {
                    same.forEach { used.insert($0) }
                    let mins = Set(same.compactMap { all[$0]["at"]?.string }.compactMap { Planning.minutes($0) }).sorted()
                    let times = list(mins.map { hhmm(Planning.hhmm($0)) })
                    let step = 1440 / max(1, mins.count)
                    let regular = mins.count >= 3 && step % 60 == 0 && mins.indices.allSatisfy { (mins[($0 + 1) % mins.count] - mins[$0] + 1440) % 1440 == step }
                    let d = ints(t["days"])
                    out.append(regular ? "toutes les \(step / 60) h\(d.count == 7 ? "" : ", \(days(d))") (\(times))" : "\(days(d)) à \(times)")
                    continue
                }
            } else if kind == "threshold" {
                let device = t["deviceId"]?.string ?? ""
                let k = t["key"]?.string ?? ""
                let same = all.indices.filter { j in
                    j == i || (!used.contains(j) && all[j]["type"]?.string == "threshold" && all[j]["key"]?.string == k && all[j]["op"]?.string == t["op"]?.string && all[j]["value"]?.double == t["value"]?.double)
                }
                if same.count > 1 {
                    same.forEach { used.insert($0) }
                    let names = list(same.map { shortName(source(all[$0]["deviceId"]?.string ?? "", catalog)?.name ?? "?") })
                    let side = t["op"]?.string == "below" ? "sous" : "au-dessus de"
                    let v = value(device, k, t["value"], catalog)
                    let unit = key(device, k, catalog)?.unit
                    out.append(unit == "°C" ? "une pièce passe \(side) \(v) (\(names))" : "\((key(device, k, catalog)?.label ?? k).lowercased()) passe \(side) \(v) pour l'un de : \(names)")
                    continue
                }
            }
            out.append(trigger(t, catalog))
        }
        return out
    }

    private static let numericOps = ["<": "moins de", "<=": "au plus", ">": "plus de", ">=": "au moins"]

    /// Plusieurs appareils soumis à la même règle : une seule condition.
    static func groupedConditions(_ all: [JSONValue], any: Bool, _ catalog: AutomationCatalog?) -> [String] {
        var out: [String] = []
        var used = Set<Int>()
        for (i, c) in all.enumerated() {
            if used.contains(i) { continue }
            used.insert(i)
            let k = c["key"]?.string ?? ""
            if c["type"]?.string == "value", k != "on", let op = c["op"]?.string, let rule = numericOps[op], c["value"]?.double != nil {
                let device = c["deviceId"]?.string ?? ""
                let same = all.indices.filter { j in
                    j == i || (!used.contains(j) && all[j]["type"]?.string == "value" && all[j]["key"]?.string == k && all[j]["op"]?.string == op && all[j]["value"]?.double == c["value"]?.double)
                }
                if same.count > 1 {
                    same.forEach { used.insert($0) }
                    let names = list(same.map { shortName(source(all[$0]["deviceId"]?.string ?? "", catalog)?.name ?? "?") })
                    out.append("\((key(device, k, catalog)?.label ?? k).lowercased()) : \(rule) \(value(device, k, c["value"], catalog)) \(any ? "quelque part" : "partout") (\(names))")
                    continue
                }
            }
            out.append(condition(c, catalog))
        }
        return out
    }

    // MARK: Aides

    private static func source(_ id: String, _ catalog: AutomationCatalog?) -> CatalogSource? {
        catalog?.sources.first(where: { $0.deviceId == id })
    }

    private static func key(_ id: String, _ k: String, _ catalog: AutomationCatalog?) -> CatalogKey? {
        source(id, catalog)?.keys.first(where: { $0.key == k })
    }

    private static func what(_ id: String, _ k: String, _ catalog: AutomationCatalog?) -> String {
        "\(source(id, catalog)?.name ?? id) : \((key(id, k, catalog)?.label ?? k).lowercased())"
    }

    private static func value(_ id: String, _ k: String, _ v: JSONValue?, _ catalog: AutomationCatalog?) -> String {
        guard let v else { return "–" }
        let ck = key(id, k, catalog)
        if let states = ck?.states {
            let raw = v.string ?? v.display
            if let label = states[raw] { return "« \(label.lowercased()) »" }
        }
        if let b = v.bool { return b ? "oui" : "non" }
        if let n = v.double {
            let text = n == n.rounded() ? String(format: "%.0f", n) : Fmt.number(n)
            return ck?.unit.map { "\(text) \($0)" } ?? text
        }
        return v.display
    }

    static func hhmm(_ at: String?) -> String {
        guard let at, let m = Planning.minutes(at) else { return at ?? "?" }
        let h = m / 60
        let min = m % 60
        return min == 0 ? "\(h) h" : String(format: "%d h %02d", h, min)
    }

    static func days(_ list: [Int]) -> String {
        if list.count == 7 { return "tous les jours" }
        if list == [1, 2, 3, 4, 5] { return "en semaine" }
        if list == [6, 7] { return "le week-end" }
        return list.compactMap { ($0 >= 1 && $0 <= 7) ? dayShort[$0 - 1] : nil }.joined(separator: ", ")
    }

    private static func ints(_ v: JSONValue?) -> [Int] {
        (v?.array ?? []).compactMap { $0.int }
    }

    private static func strings(_ v: JSONValue?) -> [String] {
        (v?.array ?? []).compactMap { $0.string }
    }

    // MARK: Déclencheur

    static func trigger(_ t: JSONValue, _ catalog: AutomationCatalog?) -> String {
        let device = t["deviceId"]?.string ?? ""
        let k = t["key"]?.string ?? ""
        switch t["type"]?.string ?? "" {
        case "threshold":
            let below = t["op"]?.string == "below"
            return "\(what(device, k, catalog)) passe \(below ? "sous" : "au-dessus de") \(value(device, k, t["value"], catalog))"
        case "state":
            let targets = t["to"]?.array ?? (t["to"].map { [$0] } ?? [])
            return "\(what(device, k, catalog)) devient \(targets.map { value(device, k, $0, catalog) }.joined(separator: " ou "))"
        case "sun":
            let offset = t["offset"]?.double ?? 0
            let event = t["event"]?.string == "sunrise" ? "lever" : "coucher"
            let lead = offset == 0 ? "au" : "\(Int(abs(offset))) min \(offset < 0 ? "avant" : "après") le"
            let d = ints(t["days"])
            return "\(d.isEmpty ? "tous les jours" : days(d)), \(lead) \(event) du soleil"
        case "tempo":
            let colors = ints(t["colors"]).map { tempo[$0] ?? "?" }.joined(separator: " ou ")
            return "demain est un jour Tempo \(colors) (vérifié à \(hhmm(t["at"]?.string)))"
        case "mode":
            return "la maison passe en \(strings(t["to"]).map { houseModes[$0] ?? $0 }.joined(separator: " ou "))"
        case "time":
            return "\(days(ints(t["days"]))) à \(hhmm(t["at"]?.string))"
        default:
            return t["type"]?.string ?? "?"
        }
    }

    // MARK: Condition

    static func condition(_ c: JSONValue, _ catalog: AutomationCatalog?) -> String {
        let device = c["deviceId"]?.string ?? ""
        let k = c["key"]?.string ?? ""
        switch c["type"]?.string ?? "" {
        case "value":
            let op = c["op"]?.string ?? "="
            if k == "on", op == "=" || op == "!=" {
                let on = (c["value"]?.bool == true) == (op == "=")
                return "\(source(device, catalog)?.name ?? device) est \(on ? "allumée" : "coupée")"
            }
            return "\(what(device, k, catalog)) \(ops[op] ?? op) \(value(device, k, c["value"], catalog))"
        case "time":
            return "entre \(c["after"]?.string ?? "?") et \(c["before"]?.string ?? "?")"
        case "mode":
            return "la maison est en \(strings(c["is"]).map { houseModes[$0] ?? $0 }.joined(separator: " ou "))"
        case "tempo":
            let day = c["day"]?.string == "today" ? "aujourd'hui" : "demain"
            return "\(day) est un jour \(ints(c["colors"]).map { tempo[$0] ?? "?" }.joined(separator: " ou "))"
        case "sun":
            return c["when"]?.string == "day" ? "il fait jour" : "il fait nuit"
        case "expr":
            return "« \(c["expr"]?.string ?? "") » est vrai"
        case "days":
            return days(ints(c["days"]))
        default:
            return c["type"]?.string ?? "?"
        }
    }

    // MARK: Action

    static func action(_ x: JSONValue, _ catalog: AutomationCatalog?) -> String {
        let device = x["deviceId"]?.string ?? ""
        let name = source(device, catalog)?.name ?? device
        switch x["type"]?.string ?? "" {
        case "scene":
            let id = x["sceneId"]?.string ?? ""
            return "scène \(catalog?.scenes?.first(where: { $0.id == id })?.name ?? id)"
        case "heat":
            if x["frost"]?.bool == true { return "\(name) en hors-gel" }
            if let sp = x["setpoint"]?.double { return "\(name) à \(Fmt.temperature(sp, compact: true))" }
            if let mode = x["mode"]?.string { return "\(name) en \(heatModes[mode] ?? mode)" }
            return name
        case "power":
            let on = x["value"]?.bool == true
            if name.lowercased().contains("chaudi") { return on ? "rallumer la chaudière" : "couper la chaudière" }
            return "\(on ? "allumer" : "couper") \(name)"
        case "notify":
            return "m'alerter"
        case "wait":
            return "attendre \(Int(x["minutes"]?.double ?? 0)) min"
        case "mode":
            let mode = x["mode"]?.string ?? ""
            return "passer la maison en \(houseModes[mode] ?? mode)"
        case "if":
            // Bloc « si » au milieu des actions (créé sur le site) : « si …, alors …, sinon … ».
            let any = x["match"]?.string == "any"
            let conds = groupedConditions(x["conditions"]?.array ?? [], any: any, catalog).joined(separator: any ? " ou " : " et ")
            let then = (x["then"]?.array ?? []).map { action($0, catalog) }
            let otherwise = (x["else"]?.array ?? []).map { action($0, catalog) }
            return "si \(conds), alors \(then.isEmpty ? "rien" : list(then))" + (otherwise.isEmpty ? "" : ", sinon \(list(otherwise))")
        case "cover":
            // « fermer tous les volets », « ouvrir 4 volets », « ouvrir Volet salon à 40 % ».
            let ids = Array(Set((x["deviceIds"]?.array ?? []).compactMap(\.string) + [x["deviceId"]?.string].compactMap { $0 })).sorted()
            let who: String
            if x["all"]?.bool == true { who = "tous les volets" }
            else if ids.count == 1 { who = source(ids[0], catalog)?.name ?? ids[0] }
            else if ids.isEmpty { who = "… (volets à choisir)" }
            else { who = "\(ids.count) volets" }
            let p = Int(x["position"]?.double ?? 0)
            return p <= 0 ? "fermer \(who)" : p >= 100 ? "ouvrir \(who)" : "ouvrir \(who) à \(p) %"
        default:
            return x["type"]?.string ?? "?"
        }
    }
}

/// Modèles prêts à l'emploi (Templates.svelte), sauf « Hors-gel garanti » qui crée aussi un
/// appareil virtuel : celui-là reste sur le site.
enum AutomationTemplates {
    struct Template: Identifiable {
        var id: String
        var symbol: String
        var title: String
        var text: String
    }

    static let all: [Template] = [
        Template(id: "piles", symbol: "battery.25", title: "Piles à surveiller",
                 text: "Chaque vendredi à 18 h, une alerte si une pile passe sous 20 % (pour en apporter le week-end)."),
        Template(id: "rouge", symbol: "bolt.fill", title: "Jour rouge Tempo",
                 text: "La veille d'un jour rouge à 20 h : une alerte, pour décaler machines et recharge."),
        Template(id: "nuit", symbol: "moon.stars.fill", title: "Nuit tombée, maison vide",
                 text: "Au coucher du soleil, si la maison est en Absent : passage en Hors-gel pour la nuit."),
    ]

    enum TemplateError: Error {
        case noBattery
    }

    /// Le scénario à envoyer (POST /api/automations).
    static func draft(_ id: String, catalog: AutomationCatalog?) throws -> JSONValue {
        switch id {
        case "piles":
            let refs = (catalog?.sources ?? []).filter { s in s.keys.contains { $0.key == "battery" } }.map { "{\($0.deviceId).battery}" }
            guard !refs.isEmpty else { throw TemplateError.noBattery }
            return .object([
                "name": .string("Piles à surveiller"),
                "description": .string("Créé depuis un modèle."),
                "trigger": .object(["type": .string("time"), "at": .string("18:00"), "days": .array([.number(5)])]),
                "conditions": .array([.object(["type": .string("expr"), "expr": .string("min(\(refs.joined(separator: ", "))) < 20")])]),
                "actions": .array([.object(["type": .string("notify"), "message": .string("Une pile est sous 20 % : voir la page Santé pour la liste.")])]),
                "cooldownMinutes": .number(60),
            ])
        case "rouge":
            return .object([
                "name": .string("Jour rouge demain"),
                "description": .string("Créé depuis un modèle. Utile si tu passes en Tempo."),
                "trigger": .object(["type": .string("tempo"), "colors": .array([.number(3)]), "at": .string("20:00")]),
                "actions": .array([.object(["type": .string("notify"), "message": .string("Demain est un jour Tempo {value} : évite machines et recharge de 6 h à 22 h.")])]),
                "cooldownMinutes": .number(60),
            ])
        default:
            return .object([
                "name": .string("Nuit, maison vide"),
                "description": .string("Créé depuis un modèle."),
                "trigger": .object(["type": .string("sun"), "event": .string("sunset"), "offset": .number(0)]),
                "conditions": .array([.object(["type": .string("mode"), "is": .array([.string("away")])])]),
                "actions": .array([.object(["type": .string("mode"), "mode": .string("frost")])]),
                "cooldownMinutes": .number(60),
            ])
        }
    }
}
