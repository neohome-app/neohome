import Foundation

/// Phrases « Quand / Si / Alors » d'un scénario, comme describe() dans web/src/lib/automation.ts.
enum AutomationText {
    struct Sentence {
        var when: String
        var ifs: [String]
        var thens: [String]
        var elses: [String]
    }

    static let houseModes = ["home": tr("Présent"), "away": tr("Absent"), "frost": tr("Hors-gel")]
    static let tempo = [1: tr("bleu"), 2: tr("blanc"), 3: tr("rouge")]
    static let dayShort = [tr("lun"), tr("mar"), tr("mer"), tr("jeu"), tr("ven"), tr("sam"), tr("dim")]
    private static let heatModes = ["heat": tr("confort"), "eco": tr("éco"), "off": tr("arrêt"), "boost": tr("boost")]
    private static let ops = ["<": tr("est sous"), "<=": tr("est au plus"), ">": tr("dépasse"), ">=": tr("est au moins"), "=": tr("vaut"), "!=": tr("ne vaut pas")]

    static func describe(_ a: Automation, catalog: AutomationCatalog?) -> Sentence {
        let triggers = [a.trigger] + (a.extraTriggers ?? [])
        let when = groupedTriggers(triggers, catalog).joined(separator: tr(", ou quand "))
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
        return tr("\(items.dropLast().joined(separator: ", ")) et \(last)")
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
                    out.append(regular ? tr("toutes les \(step / 60) h\(d.count == 7 ? "" : ", \(days(d))") (\(times))") : tr("\(days(d)) à \(times)"))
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
                    let side = t["op"]?.string == "below" ? tr("sous") : tr("au-dessus de")
                    let v = value(device, k, t["value"], catalog)
                    let unit = key(device, k, catalog)?.unit
                    out.append(unit == "°C" ? tr("une pièce passe \(side) \(v) (\(names))") : tr("\(midSentence(key(device, k, catalog)?.label ?? k)) passe \(side) \(v) pour l'un de : \(names)"))
                    continue
                }
            }
            out.append(trigger(t, catalog))
        }
        return out
    }

    private static let numericOps = ["<": tr("moins de"), "<=": tr("au plus"), ">": tr("plus de"), ">=": tr("au moins")]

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
                    let place = any ? tr("quelque part") : tr("partout")
                    let limit = "\(rule) \(value(device, k, c["value"], catalog)) \(place) (\(names))"
                    out.append(tr("\(midSentence(key(device, k, catalog)?.label ?? k)) : \(limit)"))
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
        tr("\(source(id, catalog)?.name ?? id) : \(midSentence(key(id, k, catalog)?.label ?? k))")
    }

    private static func value(_ id: String, _ k: String, _ v: JSONValue?, _ catalog: AutomationCatalog?) -> String {
        guard let v else { return "–" }
        let ck = key(id, k, catalog)
        if let states = ck?.states {
            let raw = v.string ?? v.display
            if let label = states[raw] { return tr("« \(midSentence(label)) »") }
        }
        if let b = v.bool { return b ? tr("oui") : tr("non") }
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
        // « 6 h 30 » est une écriture française ; ailleurs, « 6:30 ».
        if L10n.lang != "fr" { return String(format: "%d:%02d", h, min) }
        return min == 0 ? "\(h) h" : String(format: "%d h %02d", h, min)
    }

    static func days(_ list: [Int]) -> String {
        if list.count == 7 { return tr("tous les jours") }
        if list == [1, 2, 3, 4, 5] { return tr("en semaine") }
        if list == [6, 7] { return tr("le week-end") }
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
            return tr("\(what(device, k, catalog)) passe \(below ? tr("sous") : tr("au-dessus de")) \(value(device, k, t["value"], catalog))")
        case "state":
            let targets = t["to"]?.array ?? (t["to"].map { [$0] } ?? [])
            return tr("\(what(device, k, catalog)) devient \(targets.map { value(device, k, $0, catalog) }.joined(separator: tr(" ou ")))")
        case "sun":
            let offset = t["offset"]?.double ?? 0
            let rise = t["event"]?.string == "sunrise"
            let m = Int(abs(offset))
            let d = ints(t["days"])
            let on = d.isEmpty ? tr("tous les jours") : days(d)
            if offset == 0 { return rise ? tr("\(on), au lever du soleil") : tr("\(on), au coucher du soleil") }
            if offset < 0 { return rise ? tr("\(on), \(m) min avant le lever du soleil") : tr("\(on), \(m) min avant le coucher du soleil") }
            return rise ? tr("\(on), \(m) min après le lever du soleil") : tr("\(on), \(m) min après le coucher du soleil")
        case "tempo":
            let colors = ints(t["colors"]).map { tempo[$0] ?? "?" }.joined(separator: tr(" ou "))
            return tr("demain est un jour Tempo \(colors) (vérifié à \(hhmm(t["at"]?.string)))")
        case "mode":
            return tr("la maison passe en \(strings(t["to"]).map { houseModes[$0] ?? $0 }.joined(separator: tr(" ou ")))")
        case "time":
            return tr("\(days(ints(t["days"]))) à \(hhmm(t["at"]?.string))")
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
                return tr("\(source(device, catalog)?.name ?? device) est \(on ? tr("allumée") : tr("coupée"))")
            }
            return "\(what(device, k, catalog)) \(ops[op] ?? op) \(value(device, k, c["value"], catalog))"
        case "time":
            return tr("entre \(c["after"]?.string ?? "?") et \(c["before"]?.string ?? "?")")
        case "mode":
            return tr("la maison est en \(strings(c["is"]).map { houseModes[$0] ?? $0 }.joined(separator: tr(" ou ")))")
        case "tempo":
            let day = c["day"]?.string == "today" ? tr("aujourd'hui") : tr("demain")
            return tr("\(day) est un jour \(ints(c["colors"]).map { tempo[$0] ?? "?" }.joined(separator: tr(" ou ")))")
        case "sun":
            return c["when"]?.string == "day" ? tr("il fait jour") : tr("il fait nuit")
        case "expr":
            return tr("« \(c["expr"]?.string ?? "") » est vrai")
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
            return tr("scène \(catalog?.scenes?.first(where: { $0.id == id })?.name ?? id)")
        case "heat":
            if x["frost"]?.bool == true { return tr("\(name) en hors-gel") }
            if let sp = x["setpoint"]?.double { return tr("\(name) à \(Fmt.temperature(sp, compact: true))", "consigne") }
            if let mode = x["mode"]?.string { return tr("\(name) en \(heatModes[mode] ?? mode)") }
            return name
        case "power":
            let on = x["value"]?.bool == true
            if ["chaudi", "boiler", "heizkessel", "caldera"].contains(where: { name.lowercased().contains($0) }) { return on ? tr("rallumer la chaudière") : tr("couper la chaudière") }
            return on ? tr("allumer \(name)") : tr("couper \(name)")
        case "notify":
            return tr("m'alerter")
        case "wait":
            return tr("attendre \(Int(x["minutes"]?.double ?? 0)) min")
        case "mode":
            let mode = x["mode"]?.string ?? ""
            return tr("passer la maison en \(houseModes[mode] ?? mode)")
        case "if":
            // Bloc « si » au milieu des actions (créé sur le site) : « si …, alors …, sinon … ».
            let any = x["match"]?.string == "any"
            let conds = groupedConditions(x["conditions"]?.array ?? [], any: any, catalog).joined(separator: any ? tr(" ou ") : tr(" et "))
            let then = (x["then"]?.array ?? []).map { action($0, catalog) }
            let otherwise = (x["else"]?.array ?? []).map { action($0, catalog) }
            return tr("si \(conds), alors \(then.isEmpty ? tr("rien") : list(then))") + (otherwise.isEmpty ? "" : tr(", sinon \(list(otherwise))"))
        case "cover":
            // « fermer tous les volets », « ouvrir 4 volets », « ouvrir Volet salon à 40 % ».
            let ids = Array(Set((x["deviceIds"]?.array ?? []).compactMap(\.string) + [x["deviceId"]?.string].compactMap { $0 })).sorted()
            let who: String
            if x["all"]?.bool == true { who = tr("tous les volets") }
            else if ids.count == 1 { who = source(ids[0], catalog)?.name ?? ids[0] }
            else if ids.isEmpty { who = tr("… (volets à choisir)") }
            else { who = tr("\(ids.count) volets") }
            let p = Int(x["position"]?.double ?? 0)
            return p <= 0 ? tr("fermer \(who)") : p >= 100 ? tr("ouvrir \(who)") : tr("ouvrir \(who) à \(p) %")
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
        Template(id: "piles", symbol: "battery.25", title: tr("Piles à surveiller"),
                 text: tr("Chaque vendredi à 18 h, une alerte si une pile passe sous 20 % (pour en apporter le week-end).")),
        Template(id: "rouge", symbol: "bolt.fill", title: tr("Jour rouge Tempo"),
                 text: tr("La veille d'un jour rouge à 20 h : une alerte, pour décaler machines et recharge.")),
        Template(id: "nuit", symbol: "moon.stars.fill", title: tr("Nuit tombée, maison vide"),
                 text: tr("Au coucher du soleil, si la maison est en Absent : passage en Hors-gel pour la nuit.")),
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
                "name": .string(tr("Piles à surveiller")),
                "description": .string(tr("Créé depuis un modèle.")),
                "trigger": .object(["type": .string("time"), "at": .string("18:00"), "days": .array([.number(5)])]),
                "conditions": .array([.object(["type": .string("expr"), "expr": .string("min(\(refs.joined(separator: ", "))) < 20")])]),
                "actions": .array([.object(["type": .string("notify"), "message": .string(tr("Une pile est sous 20 % : voir la page Santé pour la liste."))])]),
                "cooldownMinutes": .number(60),
            ])
        case "rouge":
            return .object([
                "name": .string(tr("Jour rouge demain")),
                "description": .string(tr("Créé depuis un modèle. Utile si tu passes en Tempo.")),
                "trigger": .object(["type": .string("tempo"), "colors": .array([.number(3)]), "at": .string("20:00")]),
                "actions": .array([.object(["type": .string("notify"), "message": .string(tr("Demain est un jour Tempo {value} : évite machines et recharge de 6 h à 22 h."))])]),
                "cooldownMinutes": .number(60),
            ])
        default:
            return .object([
                "name": .string(tr("Nuit, maison vide")),
                "description": .string(tr("Créé depuis un modèle.")),
                "trigger": .object(["type": .string("sun"), "event": .string("sunset"), "offset": .number(0)]),
                "conditions": .array([.object(["type": .string("mode"), "is": .array([.string("away")])])]),
                "actions": .array([.object(["type": .string("mode"), "mode": .string("frost")])]),
                "cooldownMinutes": .number(60),
            ])
        }
    }
}
