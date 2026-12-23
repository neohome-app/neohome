import Foundation

// Langue de l'appli : français (la langue du code), anglais, allemand, espagnol. Même principe que web/src/lib/i18n.ts :
// le texte français sert de clé, et les dictionnaires du site (en.json, de.json, es.json) sont embarqués tels quels.
// Ce que le site n'a pas est dans ios/NeoHome/i18n (ios-en.json, ios-de.json, ios-es.json).
//
// Ajouter une langue : ses deux dictionnaires, sa ligne dans L10n.locales, et les fichiers .strings
// (textes montrés par iOS lui-même : autorisations, Siri).

/// Le texte français et ses valeurs : « Consigne \(t) » se cherche sous « Consigne {n} », la suivante « {n2} ».
struct TrText: ExpressibleByStringInterpolation {
    var key: String
    var plain: String
    var args: [String]

    init(stringLiteral value: String) {
        key = value
        plain = value
        args = []
    }

    init(stringInterpolation text: StringInterpolation) {
        key = text.key
        plain = text.plain
        args = text.args
    }

    struct StringInterpolation: StringInterpolationProtocol {
        var key = ""
        var plain = ""
        var args: [String] = []

        init(literalCapacity: Int, interpolationCount: Int) {}

        mutating func appendLiteral(_ literal: String) {
            key += literal
            plain += literal
        }

        mutating func appendInterpolation<T>(_ value: T) {
            let text = "\(value)"
            args.append(text)
            key += args.count == 1 ? "{n}" : "{n\(args.count)}"
            plain += text
        }
    }
}

/// Traduit un texte écrit en français dans le code. Sans traduction connue, il reste en français.
/// `context` distingue deux phrases identiques en français : « Salon à 20 °C », « lundi à 7 h ».
func tr(_ text: TrText, _ context: String? = nil) -> String {
    guard L10n.lang != "fr" else { return text.plain }
    var text = text
    if let context { text.key += " [\(context)]" }
    return L10n.shared.translate(text)
}

/// En minuscules au milieu d'une phrase, sauf en allemand où les noms gardent leur majuscule.
func midSentence(_ text: String) -> String {
    L10n.lang == "de" ? text : text.lowercased()
}

final class L10n: @unchecked Sendable {
    /// Langues de l'appli, avec leurs dates et leurs nombres.
    static let locales = ["fr": "fr_FR", "en": "en_GB", "de": "de_DE", "es": "es_ES"]

    /// La première langue du téléphone que l'appli parle ; à défaut, l'anglais. Les tests sont en français.
    static let lang: String = {
        if ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil { return "fr" }
        return choose(Locale.preferredLanguages)
    }()

    static let locale = Locale(identifier: locales[lang] ?? "fr_FR")
    static let shared = L10n(lang: lang)

    static func choose(_ preferred: [String]) -> String {
        preferred.map { String($0.prefix(2)).lowercased() }.first { locales[$0] != nil } ?? "en"
    }

    let lang: String
    private let own: [String: String]
    private let web: [String: String]
    private let lock = NSLock()
    private var cache: [String: String] = [:]
    private lazy var templates: [Template] = Self.makeTemplates(web)

    init(lang: String) {
        self.lang = lang
        own = lang == "fr" ? [:] : Self.load("ios-\(lang)")
        web = lang == "fr" ? [:] : Self.load(lang)
    }

    var count: Int { own.count + web.count }

    private static func load(_ name: String) -> [String: String] {
        guard let url = Bundle.main.url(forResource: name, withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let dict = try? JSONDecoder().decode([String: String].self, from: data) else { return [:] }
        return dict
    }

    // MARK: Textes de l'appli

    func translate(_ text: TrText) -> String {
        guard let found = own[text.key] ?? web[text.key], !found.isEmpty else { return text.plain }
        guard !text.args.isEmpty else { return found }
        var values: [String: String] = [:]
        for (i, value) in text.args.enumerated() { values[i == 0 ? "n" : "n\(i + 1)"] = value }
        return Self.fill(found, values)
    }

    /// Remplit « {n} » ; « {n2?appareils:appareil} » choisit le pluriel selon que la valeur est remplie
    /// (le français, lui, passe « s » ou rien).
    static func fill(_ template: String, _ values: [String: String]) -> String {
        var out = ""
        var rest = template[...]
        while let open = rest.firstIndex(of: "{") {
            out += rest[..<open]
            guard let close = rest[open...].firstIndex(of: "}") else { break }
            let inside = rest[rest.index(after: open)..<close]
            if let mark = inside.firstIndex(of: "?"), let value = values[String(inside[..<mark])] {
                let forms = inside[inside.index(after: mark)...].split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
                out += value.isEmpty ? (forms.count > 1 ? forms[1] : "") : forms[0]
            } else if let value = values[String(inside)] {
                out += value
            } else {
                out += rest[open...close]
            }
            rest = rest[rest.index(after: close)...]
        }
        return out + rest
    }

    // MARK: Textes de la maison (trServer du site)

    /// Une phrase composée par la maison : entière si elle est connue, sinon morceau par morceau,
    /// les nombres mis de côté. Un nom donné par la famille n'est dans aucun dictionnaire : il reste tel quel.
    func server(_ text: String) -> String {
        guard lang != "fr", !text.isEmpty else { return text }
        lock.lock()
        defer { lock.unlock() }
        if let known = cache[text] { return known }
        let out = web[text] ?? fromTemplate(text, 0)
            ?? text.components(separatedBy: ", ").map { web[$0] ?? fromTemplate($0, 0) ?? numbers($0) }.joined(separator: ", ")
        if cache.count > 5000 { cache.removeAll() }
        cache[text] = out
        return out
    }

    private static let number = try! NSRegularExpression(pattern: #"-?\d+(?:[,.]\d+)?"#)

    /// « eau à 45 °C » se cherche sous « eau à {n} °C ».
    private func numbers(_ part: String) -> String {
        let whole = part as NSString
        let found = Self.number.matches(in: part, range: NSRange(location: 0, length: whole.length))
        if found.isEmpty { return part }
        var key = ""
        var local = ""
        var values: [String: String] = [:]
        var from = 0
        for (i, match) in found.enumerated() {
            let before = whole.substring(with: NSRange(location: from, length: match.range.location - from))
            let digits = whole.substring(with: match.range)
            let shown = lang == "en" ? digits.replacingOccurrences(of: ",", with: ".") : digits
            let name = i == 0 ? "n" : "n\(i + 1)"
            key += before + "{\(name)}"
            local += before + shown
            values[name] = shown
            from = match.range.location + match.range.length
        }
        let tail = whole.substring(from: from)
        guard let known = web[key + tail] else { return local + tail }
        return Self.fill(known, values)
    }

    /// Une phrase à trous du dictionnaire : les morceaux fixes, et le nom de chaque trou.
    struct Template {
        var fixed: [[UInt8]]
        var names: [String]
        var text: String
        var weight: Int
    }

    private static func makeTemplates(_ dict: [String: String]) -> [Template] {
        var out: [Template] = []
        for (key, text) in dict where key.contains("{") {
            var fixed: [String] = [""]
            var names: [String] = []
            var rest = key[...]
            while let open = rest.firstIndex(of: "{"), let close = rest[open...].firstIndex(of: "}") {
                fixed[fixed.count - 1] += rest[..<open]
                names.append(String(rest[rest.index(after: open)..<close]))
                fixed.append("")
                rest = rest[rest.index(after: close)...]
            }
            fixed[fixed.count - 1] += rest
            let solid = fixed.joined()
            // Trop court pour être sûr, ou deux trous collés : on ne devine pas.
            if names.isEmpty || solid.trimmingCharacters(in: .whitespaces).count < 4 { continue }
            if fixed.dropFirst().dropLast().contains("") { continue }
            out.append(Template(fixed: fixed.map { Array($0.utf8) }, names: names, text: text, weight: solid.count))
        }
        // Les plus précises d'abord ; à égalité, toujours le même ordre.
        return out.sorted { $0.weight != $1.weight ? $0.weight > $1.weight : $0.text < $1.text }
    }

    /// « Alerte : Brûleur à l'arrêt » se lit comme « Alerte : {n} », et chaque trou se traduit à son tour.
    private func fromTemplate(_ text: String, _ depth: Int) -> String? {
        guard depth <= 2 else { return nil }
        let bytes = Array(text.utf8)
        for template in templates {
            guard let holes = Self.match(bytes, template.fixed) else { continue }
            var values: [String: String] = [:]
            for (name, hole) in zip(template.names, holes) {
                let raw = String(decoding: hole, as: UTF8.self)
                values[name] = web[raw] ?? fromTemplate(raw, depth + 1) ?? decimals(raw)
            }
            return Self.fill(template.text, values)
        }
        return nil
    }

    private func decimals(_ text: String) -> String {
        lang == "en" ? text.replacingOccurrences(of: #"(\d),(\d)"#, with: "$1.$2", options: .regularExpression) : text
    }

    /// Les trous d'une phrase, au plus court (comme « (.+?) »), ou rien si elle ne correspond pas.
    static func match(_ text: [UInt8], _ fixed: [[UInt8]]) -> [ArraySlice<UInt8>]? {
        guard let first = fixed.first, let last = fixed.last, fixed.count > 1 else { return nil }
        guard text.count >= fixed.reduce(0, { $0 + $1.count }) + fixed.count - 1 else { return nil }
        guard text.starts(with: first), text.suffix(last.count).elementsEqual(last) else { return nil }
        let end = text.count - last.count
        var holes: [ArraySlice<UInt8>] = []
        var from = first.count
        for part in fixed.dropFirst().dropLast() {
            var at = from + 1
            while at + part.count <= end, !text[at..<(at + part.count)].elementsEqual(part) { at += 1 }
            guard at + part.count <= end else { return nil }
            holes.append(text[from..<at])
            from = at + part.count
        }
        guard end > from else { return nil }
        holes.append(text[from..<end])
        return holes
    }

    /// Champs d'une réponse montrés à l'écran (la même liste que web/src/lib/api.ts). Les noms donnés par
    /// la famille sont sous « name » et ne sont jamais touchés.
    private static let shown: Set<String> = [
        "label", "text", "title", "message", "body", "hint", "help", "detail", "details", "description", "summary", "sub",
        "unitLabel", "what", "note", "reason", "advice", "tip", "error", "verdict", "headline", "why", "kindLabel", "groupLabel",
        "statusLabel", "stateLabel", "modeLabel", "explain", "explanation", "msg", "action", "security",
    ]
    private static let lists: Set<String> = ["details", "notes", "lines", "capabilities"]
    /// Contenu d'un scénario : renvoyé tel quel à la maison quand on l'enregistre, donc jamais traduit.
    private static let kept: Set<String> = ["trigger", "extraTriggers", "conditions", "actions", "elseActions", "then", "else"]

    /// La réponse de la maison, dans la langue du téléphone. En français, rien n'est relu.
    static func localize(_ data: Data) -> Data {
        guard lang != "fr", let json = try? JSONSerialization.jsonObject(with: data, options: .fragmentsAllowed) else { return data }
        return (try? JSONSerialization.data(withJSONObject: shared.localize(json, key: ""), options: .fragmentsAllowed)) ?? data
    }

    func localize(_ value: Any, key: String) -> Any {
        if let text = value as? String {
            return Self.shown.contains(key) || key.hasSuffix("Label") ? server(text) : text
        }
        if let list = value as? [Any] {
            return list.map { localize($0, key: Self.lists.contains(key) ? "text" : "") }
        }
        if let object = value as? [String: Any] {
            var out: [String: Any] = [:]
            for (k, v) in object {
                if Self.kept.contains(k), v is [Any] || v is [String: Any] {
                    out[k] = v
                } else if k == "states", let states = v as? [String: Any] {
                    out[k] = states.mapValues { ($0 as? String).map(server) ?? $0 }
                } else {
                    out[k] = localize(v, key: k)
                }
            }
            return out
        }
        return value
    }
}
