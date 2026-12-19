package fr.neovation.neohome.tv

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.ExperimentalComposeUiApi
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

/*
 * Scénarios (QUAND → SI → ALORS) sur la télé, avec le même format que le site.
 * Tout se règle à la télécommande (pastilles, boutons − / +) ; le clavier ne sort que pour le nom et le texte d'une alerte.
 * Ce que l'éditeur télé ne sait pas régler (mode expert, « sinon », « ou quand »…) est conservé tel quel et reste modifiable sur le site.
 */

private val DAY_LETTERS = listOf("L", "M", "M", "J", "V", "S", "D")
private val DAY_SHORT = listOf("lun", "mar", "mer", "jeu", "ven", "sam", "dim")
private val HOUSE_MODES = linkedMapOf("home" to "Présent", "away" to "Absent", "frost" to "Hors-gel")
private val TEMPO = mapOf(1 to "bleu", 2 to "blanc", 3 to "rouge")
private val OPS = mapOf("<" to "est sous", "<=" to "est au plus", ">" to "dépasse", ">=" to "est au moins", "=" to "vaut", "!=" to "ne vaut pas")
private val HEAT_MODES = mapOf("heat" to "confort", "eco" to "éco", "off" to "arrêt", "boost" to "boost")

private val EDITABLE_TRIGGERS = listOf("time", "sun", "mode", "threshold")
private val EDITABLE_CONDITIONS = setOf("time", "days", "mode", "sun")

// ---------------- Petits outils JSON ----------------

private fun JSONArray?.ints(): List<Int> = if (this == null) emptyList() else (0 until length()).map { optInt(it) }
private fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map { optString(it) }
private fun jsonInts(l: List<Int>) = JSONArray().also { a -> l.sorted().forEach { a.put(it) } }
private fun jsonStrings(l: List<String>) = JSONArray().also { a -> l.forEach { a.put(it) } }
private fun JSONObject.arr(k: String): JSONArray = optJSONArray(k) ?: JSONArray().also { put(k, it) }
private fun JSONArray.removeAtIndex(i: Int) {
    if (i in 0 until length()) remove(i)
}

private fun num(d: Double): String =
    if (d == Math.floor(d) && !d.isInfinite()) d.toLong().toString() else String.format(Locale.FRENCH, "%.1f", d)

private fun hhmm(at: String): String {
    val h = at.substringBefore(":").toIntOrNull() ?: return at
    val m = at.substringAfter(":").toIntOrNull() ?: 0
    return if (m == 0) "$h h" else "$h h ${m.toString().padStart(2, '0')}"
}

private fun toMinutes(at: String): Int = (at.substringBefore(":").toIntOrNull() ?: 0) * 60 + (at.substringAfter(":").toIntOrNull() ?: 0)
private fun fromMinutes(m: Int): String {
    val x = ((m % 1440) + 1440) % 1440
    return "%02d:%02d".format(x / 60, x % 60)
}

private fun daysText(d: List<Int>): String = when {
    d.size == 7 || d.isEmpty() -> "tous les jours"
    d.sorted() == listOf(1, 2, 3, 4, 5) -> "en semaine"
    d.sorted() == listOf(6, 7) -> "le week-end"
    else -> d.sorted().joinToString(", ") { DAY_SHORT.getOrElse(it - 1) { "?" } }
}

// ---------------- Catalogue : ce qu'un scénario peut lire ou piloter ----------------

class AutoCatalog(o: JSONObject) {
    val sources: List<JSONObject> = o.optJSONArray("sources").objects()
    val scenes: List<JSONObject> = o.optJSONArray("scenes").objects()

    fun source(id: String?): JSONObject? = sources.firstOrNull { it.optString("deviceId") == id }
    fun keys(id: String?): List<JSONObject> = source(id)?.optJSONArray("keys").objects()
    fun key(id: String?, k: String?): JSONObject? = keys(id).firstOrNull { it.optString("key") == k }
    fun name(id: String?): String = source(id)?.optString("name")?.takeIf { it.isNotBlank() } ?: (id ?: "?")
    fun sceneName(id: String?): String = scenes.firstOrNull { it.optString("id") == id }?.optString("name") ?: (id ?: "?")
    fun label(s: JSONObject): String {
        val room = s.optString("room")
        return if (room.isBlank()) s.optString("name") else "${s.optString("name")} · $room"
    }

    /** Capteurs qui ont au moins une valeur chiffrée (pour « une valeur passe un seuil »). */
    val numeric: List<JSONObject> get() = sources.filter { s -> keys(s.optString("deviceId")).any { it.optString("type") == "number" } }
    /** Valeurs utilisables dans une condition : chiffrées, oui / non, ou à états. */
    fun usableKeys(id: String?): List<JSONObject> =
        keys(id).filter { it.optString("type") == "number" || it.optString("type") == "boolean" || it.optJSONObject("states") != null }
    val usable: List<JSONObject> get() = sources.filter { usableKeys(it.optString("deviceId")).isNotEmpty() }
    val heaters: List<JSONObject> get() = sources.filter { it.optJSONObject("actions")?.has("setpoint") == true }
    val switches: List<JSONObject> get() = sources.filter { it.optJSONObject("actions")?.optBoolean("power") == true }

    fun value(id: String?, k: String?, v: Any?): String {
        val key = key(id, k)
        val states = key?.optJSONObject("states")
        if (states != null && states.has(v.toString())) return "« ${states.optString(v.toString()).lowercase(Locale.FRENCH)} »"
        val unit = key?.optString("unit")?.takeIf { it.isNotBlank() }
        return when (v) {
            is Boolean -> if (v) "oui" else "non"
            is Number -> num(v.toDouble()) + (unit?.let { " $it" } ?: "")
            else -> v.toString()
        }
    }

    fun what(id: String?, k: String?): String =
        "${name(id)} : ${(key(id, k)?.optString("label")?.takeIf { it.isNotBlank() } ?: k ?: "").lowercase(Locale.FRENCH)}"
}

// ---------------- Phrases (comme sur le site) ----------------

private fun trigText(t: JSONObject, c: AutoCatalog): String = when (t.optString("type")) {
    "threshold" -> "${c.what(t.str("deviceId"), t.str("key"))} passe ${if (t.optString("op") == "below") "sous" else "au-dessus de"} ${c.value(t.str("deviceId"), t.str("key"), t.optDouble("value"))}"
    "state" -> {
        val to = t.opt("to")
        val list = if (to is JSONArray) (0 until to.length()).map { to.opt(it) } else listOf(to)
        "${c.what(t.str("deviceId"), t.str("key"))} devient ${list.joinToString(" ou ") { c.value(t.str("deviceId"), t.str("key"), it) }}"
    }
    "sun" -> {
        val off = t.optInt("offset", 0)
        val ev = if (t.optString("event") == "sunrise") "lever" else "coucher"
        "${daysText(t.optJSONArray("days").ints())}, ${if (off != 0) "${Math.abs(off)} min ${if (off < 0) "avant" else "après"} le" else "au"} $ev du soleil"
    }
    "tempo" -> "demain est un jour Tempo ${t.optJSONArray("colors").ints().joinToString(" ou ") { TEMPO[it] ?: "?" }} (vérifié à ${hhmm(t.optString("at", "20:00"))})"
    "mode" -> "la maison passe en ${t.optJSONArray("to").strings().joinToString(" ou ") { HOUSE_MODES[it] ?: it }}"
    "time" -> "${daysText(t.optJSONArray("days").ints())} à ${hhmm(t.optString("at"))}"
    else -> "déclencheur « ${t.optString("type")} »"
}

private fun condText(x: JSONObject, c: AutoCatalog): String = when (x.optString("type")) {
    "value" -> {
        val v = x.opt("value")
        val op = x.optString("op")
        if (x.optString("key") == "on" && (op == "=" || op == "!=")) {
            "${c.name(x.str("deviceId"))} est ${if ((v == true) == (op == "=")) "allumée" else "coupée"}"
        } else {
            "${c.what(x.str("deviceId"), x.str("key"))} ${OPS[op] ?: op} ${c.value(x.str("deviceId"), x.str("key"), v)}"
        }
    }
    "time" -> "entre ${hhmm(x.optString("after"))} et ${hhmm(x.optString("before"))}"
    "mode" -> "la maison est en ${x.optJSONArray("is").strings().joinToString(" ou ") { HOUSE_MODES[it] ?: it }}"
    "tempo" -> "${if (x.optString("day") == "today") "aujourd'hui" else "demain"} est un jour ${x.optJSONArray("colors").ints().joinToString(" ou ") { TEMPO[it] ?: "?" }}"
    "sun" -> if (x.optString("when") == "day") "il fait jour" else "il fait nuit"
    "expr" -> "« ${x.optString("expr")} » est vrai"
    "days" -> daysText(x.optJSONArray("days").ints())
    else -> "condition « ${x.optString("type")} »"
}

// ---------------- Regroupements : plusieurs pièces ou plusieurs heures, une seule phrase ----------------

private val NAME_PREFIX = Regex("^(sonde( t°| de température| temp\\.?)?|radiateur|thermostat|tête( thermostatique)?|capteur|détecteur)\\s+", RegexOption.IGNORE_CASE)
private val NUM_OPS = linkedMapOf("<" to "moins de", "<=" to "au plus", ">" to "plus de", ">=" to "au moins")

/** « Sonde t° Salon » → « Salon », « Radiateur chambre bleue » → « Chambre bleue ». */
private fun shortName(name: String): String =
    name.replace(NAME_PREFIX, "").trim().ifEmpty { name }.replaceFirstChar { it.uppercase(Locale.FRENCH) }

private fun frList(l: List<String>): String = if (l.size <= 1) l.firstOrNull() ?: "" else l.dropLast(1).joinToString(", ") + " et " + l.last()

private fun groupedTriggers(all: List<JSONObject>, c: AutoCatalog): List<String> {
    val out = mutableListOf<String>()
    val used = mutableSetOf<Int>()
    all.forEachIndexed { i, t ->
        if (i in used) return@forEachIndexed
        used.add(i)
        when (t.optString("type")) {
            "time" -> {
                val days = t.optJSONArray("days").ints()
                val same = all.indices.filter { j -> j == i || (j !in used && all[j].optString("type") == "time" && all[j].optJSONArray("days").ints() == days) }
                if (same.size > 1) {
                    used.addAll(same)
                    val mins = same.map { toMinutes(all[it].optString("at")) }.distinct().sorted()
                    val times = frList(mins.map { hhmm(fromMinutes(it)) })
                    val step = 1440 / mins.size
                    val regular = mins.size >= 3 && step % 60 == 0 && mins.indices.all { (mins[(it + 1) % mins.size] - mins[it] + 1440) % 1440 == step }
                    val on = if (days.size == 7) "" else ", ${daysText(days)}"
                    out.add(if (regular) "toutes les ${step / 60} h$on ($times)" else "${daysText(days)} à $times")
                    return@forEachIndexed
                }
            }
            "threshold" -> {
                val same = all.indices.filter { j ->
                    j == i || (j !in used && all[j].optString("type") == "threshold" && all[j].optString("key") == t.optString("key") &&
                        all[j].optString("op") == t.optString("op") && all[j].optDouble("value") == t.optDouble("value"))
                }
                if (same.size > 1) {
                    used.addAll(same)
                    val names = frList(same.map { shortName(c.name(all[it].str("deviceId"))) })
                    val side = if (t.optString("op") == "below") "sous" else "au-dessus de"
                    val v = c.value(t.str("deviceId"), t.str("key"), t.optDouble("value"))
                    val key = c.key(t.str("deviceId"), t.str("key"))
                    val label = (key?.optString("label")?.takeIf { it.isNotBlank() } ?: t.optString("key")).lowercase(Locale.FRENCH)
                    out.add(if (key?.optString("unit") == "°C") "une pièce passe $side $v ($names)" else "$label passe $side $v pour l'un de : $names")
                    return@forEachIndexed
                }
            }
        }
        out.add(trigText(t, c))
    }
    return out
}

private fun groupedConditions(all: List<JSONObject>, any: Boolean, c: AutoCatalog): List<String> {
    val out = mutableListOf<String>()
    val used = mutableSetOf<Int>()
    all.forEachIndexed { i, x ->
        if (i in used) return@forEachIndexed
        used.add(i)
        val rule = NUM_OPS[x.optString("op")]
        if (x.optString("type") == "value" && x.optString("key") != "on" && rule != null && x.opt("value") is Number) {
            val same = all.indices.filter { j ->
                j == i || (j !in used && all[j].optString("type") == "value" && all[j].optString("key") == x.optString("key") &&
                    all[j].optString("op") == x.optString("op") && all[j].optDouble("value") == x.optDouble("value"))
            }
            if (same.size > 1) {
                used.addAll(same)
                val names = frList(same.map { shortName(c.name(all[it].str("deviceId"))) })
                val label = (c.key(x.str("deviceId"), x.str("key"))?.optString("label")?.takeIf { it.isNotBlank() } ?: x.optString("key")).lowercase(Locale.FRENCH)
                val where = if (any) "quelque part" else "partout"
                out.add("$label : $rule ${c.value(x.str("deviceId"), x.str("key"), x.opt("value"))} $where ($names)")
                return@forEachIndexed
            }
        }
        out.add(condText(x, c))
    }
    return out
}

private fun actText(a: JSONObject, c: AutoCatalog): String = when (a.optString("type")) {
    "scene" -> "scène ${c.sceneName(a.str("sceneId"))}"
    "heat" -> {
        val n = c.name(a.str("deviceId"))
        when {
            a.optBoolean("frost") -> "$n en hors-gel"
            a.dbl("setpoint") != null -> "$n à ${num(a.dbl("setpoint")!!)} °C"
            a.str("mode") != null -> "$n en ${HEAT_MODES[a.str("mode")] ?: a.str("mode")}"
            else -> n
        }
    }
    "power" -> {
        val n = c.name(a.str("deviceId"))
        val on = a.optBoolean("value")
        if (n.contains("chaudi", ignoreCase = true)) "${if (on) "rallumer" else "couper"} la chaudière" else "${if (on) "allumer" else "couper"} $n"
    }
    "notify" -> "m'alerter"
    "wait" -> "attendre ${num(a.optDouble("minutes"))} min"
    "mode" -> "passer la maison en ${HOUSE_MODES[a.optString("mode")] ?: a.optString("mode")}"
    // Bloc « si » au milieu des actions (créé sur le site) : « si …, alors …, sinon … ».
    "if" -> {
        val sep = if (a.optString("match") == "any") " ou " else " et "
        fun list(k: String) = a.optJSONArray(k)?.let { arr -> (0 until arr.length()).mapNotNull { arr.optJSONObject(it) } } ?: emptyList()
        val conds = list("conditions").joinToString(sep) { condText(it, c) }
        val then = list("then").joinToString(", ") { actText(it, c) }.ifEmpty { "rien" }
        val otherwise = list("else").joinToString(", ") { actText(it, c) }
        "si $conds, alors $then" + if (otherwise.isEmpty()) "" else ", sinon $otherwise"
    }
    else -> "action « ${a.optString("type")} »"
}

// ---------------- Onglet Scénarios ----------------

@Composable
fun ColumnScope.ScenariosTab(api: NeoApi, onEditing: (Boolean) -> Unit) {
    val scope = rememberCoroutineScope()
    var list by remember { mutableStateOf<List<JSONObject>?>(null) }
    var cat by remember { mutableStateOf<AutoCatalog?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<String?>(null) }
    var editing by remember { mutableStateOf<JSONObject?>(null) }
    var creating by remember { mutableStateOf(false) }
    var page by remember { mutableIntStateOf(0) }

    suspend fun load() {
        try {
            list = api.automations()
            if (cat == null) cat = AutoCatalog(api.automationCatalog())
            error = null
        } catch (e: Exception) {
            error = e.message
        }
    }

    /** Lance une action ; le texte renvoyé s'affiche en vert. */
    fun act(block: suspend () -> String?) {
        scope.launch {
            try {
                info = block()
                error = null
            } catch (e: Exception) {
                error = e.message
            }
            load()
        }
    }

    LaunchedEffect(Unit) { load() }
    LaunchedEffect(info) {
        if (info != null) {
            delay(4_000)
            info = null
        }
    }

    val c = cat
    if ((editing != null || creating) && c != null) {
        ScenarioEditor(
            api = api,
            initial = editing,
            cat = c,
            onClose = { msg ->
                editing = null
                creating = false
                onEditing(false)
                if (msg != null) info = msg
                scope.launch { load() }
            },
        )
        return
    }

    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        Column(Modifier.weight(1f)) {
            SectionTitle("Scénarios", Modifier.padding(bottom = 0.dp))
            Text("La maison réagit toute seule : quand… si… alors…", color = Neo.ink2, fontSize = 18.sp)
        }
        TvButton("Nouveau scénario", {
            if (cat != null) {
                creating = true
                onEditing(true)
            }
        }, icon = NeoIcons.Plus, selected = true)
    }
    MessageLine(error)
    MessageLine(info, error = false)
    Gap(10.dp)
    val l = list
    if (l == null || c == null) {
        Text("Chargement…", color = Neo.ink2, fontSize = 16.sp)
    } else if (l.isEmpty()) {
        Text("Aucun scénario pour l'instant.", color = Neo.ink2, fontSize = 16.sp)
    } else {
        // 3 cartes par page, à la taille de leur contenu ; au-delà, des pages (jamais de défilement).
        val perPage = 3
        val pages = (l.size + perPage - 1) / perPage
        val p = page.coerceIn(0, pages - 1)
        val shown = l.drop(p * perPage).take(perPage)
        Row(
            horizontalArrangement = Arrangement.spacedBy(14.dp),
            modifier = Modifier.fillMaxWidth().height(IntrinsicSize.Max),
        ) {
            shown.forEach { a ->
                ScenarioCard(
                    a, c, Modifier.weight(1f).fillMaxHeight(),
                    onToggle = {
                        act {
                            val on = !a.optBoolean("enabled", true)
                            api.setAutomationEnabled(a.optString("id"), on)
                            if (on) "Scénario activé" else "Scénario désactivé"
                        }
                    },
                    onRun = {
                        act {
                            val n = a.optString("name")
                            when (api.runAutomation(a.optString("id"))) {
                                "ok" -> "« $n » lancé"
                                "skipped" -> "« $n » : conditions non remplies, rien n'a été fait"
                                "partial" -> "« $n » : lancé, mais une action a échoué"
                                else -> throw ApiException(0, "« $n » : l'exécution a échoué")
                            }
                        }
                    },
                    onEdit = {
                        editing = a
                        onEditing(true)
                    },
                )
            }
            repeat(perPage - shown.size) { Spacer(Modifier.weight(1f)) }
        }
        if (pages > 1) {
            Gap(18.dp)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.fillMaxWidth()) {
                Spacer(Modifier.weight(1f))
                TvButton("‹  Page précédente", { page = p - 1 }, enabled = p > 0, fontSize = 20.sp, padV = 12.dp)
                Text("Page ${p + 1} / $pages", color = Neo.ink, fontSize = 22.sp, fontWeight = FontWeight.Bold)
                TvButton("Page suivante  ›", { page = p + 1 }, enabled = p < pages - 1, fontSize = 20.sp, padV = 12.dp)
                Spacer(Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun Tag(text: String, color: Color) {
    Text(
        text, color = color, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold,
        modifier = Modifier
            .clip(RoundedCornerShape(6.dp))
            .background(color.copy(alpha = 0.16f))
            .padding(horizontal = 8.dp, vertical = 3.dp),
    )
}

@Composable
private fun TagLine(tag: String, color: Color, text: String) {
    Row(Modifier.padding(vertical = 5.dp)) {
        Column(Modifier.width(92.dp)) { Tag(tag, color) }
        Text(text, color = Neo.ink, fontSize = 25.sp, modifier = Modifier.weight(1f))
    }
}

@Composable
private fun ScenarioCard(a: JSONObject, c: AutoCatalog, modifier: Modifier, onToggle: () -> Unit, onRun: () -> Unit, onEdit: () -> Unit) {
    val enabled = a.optBoolean("enabled", true)
    NeoCard(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(
                a.optString("name"), color = if (enabled) Neo.ink else Neo.ink2, fontSize = 29.sp,
                fontWeight = FontWeight.ExtraBold, maxLines = 2, modifier = Modifier.weight(1f),
            )
            TvButton(if (enabled) "Actif" else "Désactivé", onToggle, selected = enabled, tint = Neo.moss, fontSize = 18.sp, padH = 14.dp, padV = 8.dp)
        }
        Gap(14.dp)
        val triggers = listOfNotNull(a.optJSONObject("trigger")) + a.optJSONArray("extraTriggers").objects()
        TagLine("Quand", Neo.glacier, groupedTriggers(triggers, c).joinToString(", ou quand "))
        val conds = a.optJSONArray("conditions").objects()
        val any = a.optString("match") == "any"
        if (conds.isNotEmpty()) TagLine("Si", Neo.amber, groupedConditions(conds, any, c).joinToString(if (any) " ou " else " et "))
        TagLine("Alors", Neo.moss, a.optJSONArray("actions").objects().joinToString(", ") { actText(it, c) })
        val elses = a.optJSONArray("elseActions").objects()
        if (elses.isNotEmpty()) TagLine("Sinon", Neo.ink2, elses.joinToString(", ") { actText(it, c) })
        Gap(18.dp)
        Spacer(Modifier.weight(1f))
        Row(verticalAlignment = Alignment.CenterVertically) {
            val last = a.dbl("lastRunAt")
            Text(
                if (last == null) "Jamais déclenché" else "Dernier déclenchement ${ago(last)}",
                color = Neo.ink3, fontSize = 19.sp, modifier = Modifier.weight(1f),
            )
            TvButton("Tester", onRun, fontSize = 19.sp, padH = 16.dp, padV = 10.dp)
            HSpacer(8.dp)
            TvButton("Modifier", onEdit, fontSize = 19.sp, padH = 16.dp, padV = 10.dp)
        }
    }
}

// ---------------- Éditeur ----------------

private fun defaultTrigger(type: String, c: AutoCatalog): JSONObject = when (type) {
    "sun" -> JSONObject().put("type", "sun").put("event", "sunset").put("offset", 0).put("days", jsonInts((1..7).toList()))
    "mode" -> JSONObject().put("type", "mode").put("to", jsonStrings(listOf("away")))
    "threshold" -> {
        val src = c.source("outside") ?: c.numeric.firstOrNull()
        val id = src?.optString("deviceId") ?: "outside"
        val key = c.keys(id).firstOrNull { it.optString("type") == "number" }?.optString("key") ?: "temperature"
        JSONObject().put("type", "threshold").put("deviceId", id).put("key", key).put("op", "below").put("value", 5).put("hysteresis", 0.5)
    }
    else -> JSONObject().put("type", "time").put("at", "07:00").put("days", jsonInts((1..7).toList()))
}

/** Change la valeur suivie par une condition et remet une règle qui a du sens pour elle. */
private fun resetValueCondition(x: JSONObject, key: JSONObject) {
    x.put("key", key.optString("key"))
    val states = key.optJSONObject("states")
    when {
        key.optString("type") == "boolean" -> {
            x.put("op", "=")
            x.put("value", key.optString("key") != "on")
        }
        states != null -> {
            if (x.optString("op") != "!=") x.put("op", "=")
            x.put("value", states.keys().asSequence().sorted().firstOrNull() ?: "")
        }
        else -> {
            if (x.optString("op") !in NUM_OPS) x.put("op", "<")
            if (x.opt("value") !is Number) x.put("value", 5)
        }
    }
}

/** Condition de départ : « la prise est coupée » s'il y a une prise, sinon la première valeur chiffrée. */
private fun defaultValueCondition(c: AutoCatalog): JSONObject {
    val plug = c.switches.firstOrNull { s -> c.key(s.optString("deviceId"), "on") != null }
    if (plug != null) {
        return JSONObject().put("type", "value").put("deviceId", plug.optString("deviceId")).put("key", "on").put("op", "=").put("value", false)
    }
    val id = c.usable.first().optString("deviceId")
    val x = JSONObject().put("type", "value").put("deviceId", id)
    resetValueCondition(x, c.usableKeys(id).first())
    return x
}

private fun newDraft(c: AutoCatalog): JSONObject = JSONObject()
    .put("name", "")
    .put("description", "")
    .put("enabled", true)
    .put("trigger", defaultTrigger("time", c))
    .put("extraTriggers", JSONArray())
    .put("conditions", JSONArray())
    .put("match", "all")
    .put("actions", JSONArray())
    .put("elseActions", JSONArray())
    .put("cooldownMinutes", 5)

/** Pas d'un réglage chiffré selon l'unité : 0,5 °C, 5 %, 50 W… */
private fun stepFor(unit: String?): Double = when (unit) {
    "°C", "°" -> 0.5
    "%" -> 5.0
    "W" -> 50.0
    "kWh", "kW", "kVA" -> 0.5
    else -> 1.0
}

private class Picker(val title: String, val options: List<Pair<String, String>>, val current: String?, val onPick: (String) -> Unit)
private class TextAsk(val title: String, val initial: String, val onDone: (String) -> Unit)

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun ColumnScope.ScenarioEditor(api: NeoApi, initial: JSONObject?, cat: AutoCatalog, onClose: (String?) -> Unit) {
    val scope = rememberCoroutineScope()
    val id = initial?.str("id")
    val draft = remember { initial?.let { JSONObject(it.toString()) } ?: newDraft(cat) }
    var rev by remember { mutableIntStateOf(0) }
    var error by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf<Picker?>(null) }
    var ask by remember { mutableStateOf<TextAsk?>(null) }
    var trigSel by remember { mutableIntStateOf(0) } // déclencheur en cours de réglage (0 = le premier)
    val first = remember { FocusRequester() }

    fun edit(block: () -> Unit) {
        block()
        rev++
    }

    BackHandler(enabled = picker == null && ask == null) { onClose(null) }
    LaunchedEffect(Unit) {
        delay(100)
        try {
            first.requestFocus()
        } catch (_: Exception) {
        }
    }

    @Suppress("UNUSED_VARIABLE") val r = rev // relit l'éditeur à chaque modification du brouillon

    fun save() {
        val name = draft.optString("name").trim()
        when {
            name.isEmpty() -> error = "Donne un nom au scénario."
            draft.optJSONArray("actions").objects().isEmpty() -> error = "Ajoute au moins une action dans « Alors »."
            else -> {
                busy = true
                error = null
                draft.put("name", name)
                scope.launch {
                    try {
                        api.saveAutomation(id, draft)
                        onClose(if (id == null) "Scénario créé" else "Scénario enregistré")
                    } catch (e: Exception) {
                        error = e.message
                    } finally {
                        busy = false
                    }
                }
            }
        }
    }

    // ----- En-tête -----
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        RoundButton(NeoIcons.Back, { onClose(null) }, modifier = Modifier.focusRequester(first))
        HSpacer(14.dp)
        Text(
            if (id == null) "Nouveau scénario" else "Modifier le scénario",
            color = Neo.ink, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.weight(1f),
        )
        if (id != null) {
            TvButton(
                if (confirmDelete) "Confirmer la suppression" else "Supprimer",
                {
                    if (!confirmDelete) {
                        confirmDelete = true
                    } else {
                        scope.launch {
                            try {
                                api.deleteAutomation(id)
                                onClose("Scénario supprimé")
                            } catch (e: Exception) {
                                error = e.message
                            }
                        }
                    }
                },
                selected = confirmDelete, tint = Neo.alert,
            )
            HSpacer(10.dp)
        }
        TvButton(if (busy) "Enregistrement…" else "Enregistrer", { if (!busy) save() }, selected = true)
    }
    MessageLine(error)
    Gap(10.dp)

    // ----- Nom et activation -----
    Row(verticalAlignment = Alignment.CenterVertically) {
        val name = draft.optString("name")
        TvButton(
            if (name.isBlank()) "Donner un nom…" else name,
            { ask = TextAsk("Nom du scénario", name) { v -> edit { draft.put("name", v) } } },
            fontSize = 18.sp, padH = 20.dp, padV = 12.dp,
        )
        HSpacer(12.dp)
        val on = draft.optBoolean("enabled", true)
        TvButton(if (on) "Actif" else "Désactivé", { edit { draft.put("enabled", !on) } }, selected = on, tint = Neo.moss)
    }
    Gap(14.dp)

    // ----- QUAND | SI | ALORS, côte à côte : l'éditeur tient sur l'écran -----
    Row(horizontalArrangement = Arrangement.spacedBy(14.dp), modifier = Modifier.fillMaxWidth().weight(1f)) {
    StepCard("Quand", Neo.glacier, "le déclencheur", Modifier.weight(1f).fillMaxHeight()) {
        val main = draft.optJSONObject("trigger") ?: defaultTrigger("time", cat).also { draft.put("trigger", it) }
        val extras = draft.arr("extraTriggers")
        val all = listOf(main) + extras.objects()
        val idx = trigSel.coerceIn(0, all.size - 1)
        val t = all[idx]
        val type = t.optString("type")
        // Plusieurs déclencheurs (« ou quand ») : on choisit celui qu'on règle.
        if (all.size > 1) {
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                all.forEachIndexed { i, _ -> Chip(if (i == 0) "Déclencheur 1" else "ou ${i + 1}", i == idx) { trigSel = i } }
                if (idx > 0) {
                    TvButton("Retirer", {
                        edit {
                            extras.removeAtIndex(idx - 1)
                            trigSel = idx - 1
                        }
                    }, fontSize = 13.sp, padH = 10.dp, padV = 5.dp, tint = Neo.alert)
                }
            }
            Gap(10.dp)
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("time" to "À heure fixe", "sun" to "Soleil", "mode" to "Mode de la maison", "threshold" to "Une valeur passe un seuil").forEach { (k, label) ->
                Chip(label, type == k) {
                    if (type != k) edit {
                        val fresh = defaultTrigger(k, cat)
                        if (idx == 0) draft.put("trigger", fresh) else extras.put(idx - 1, fresh)
                    }
                }
            }
        }
        Gap(12.dp)
        when (type) {
            "time" -> {
                TimeStepper("Heure", t.optString("at", "07:00"), 15) { v -> edit { t.put("at", v) } }
                Gap(8.dp)
                DaysPicker(t.optJSONArray("days").ints()) { d -> edit { t.put("days", jsonInts(d)) } }
            }
            "sun" -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("Lever du soleil", t.optString("event") == "sunrise") { edit { t.put("event", "sunrise") } }
                    Chip("Coucher du soleil", t.optString("event") != "sunrise") { edit { t.put("event", "sunset") } }
                }
                Gap(8.dp)
                val off = t.optInt("offset", 0)
                Stepper(
                    "Décalage",
                    when {
                        off == 0 -> "pile"
                        off < 0 -> "${-off} min avant"
                        else -> "$off min après"
                    },
                    { edit { t.put("offset", (off - 15).coerceAtLeast(-240)) } },
                    { edit { t.put("offset", (off + 15).coerceAtMost(240)) } },
                    valueWidth = 170,
                )
                Gap(8.dp)
                DaysPicker(t.optJSONArray("days").ints()) { d -> edit { t.put("days", jsonInts(d)) } }
            }
            "mode" -> {
                Text("Quand la maison passe en :", color = Neo.ink2, fontSize = 15.sp)
                Gap(6.dp)
                ModesPicker(t.optJSONArray("to").strings()) { m -> edit { t.put("to", jsonStrings(m)) } }
            }
            "threshold" -> ThresholdEditor(t, cat, { picker = it }) { rev++ }
            else -> WebOnly(trigText(t, cat))
        }
        if (all.size < 6) {
            Gap(10.dp)
            AddButton("Ou quand…") {
                edit {
                    extras.put(defaultTrigger("time", cat))
                    trigSel = all.size
                }
            }
        }
    }

    // ----- SI -----
    StepCard("Si", Neo.amber, "les conditions (facultatif)", Modifier.weight(1f).fillMaxHeight()) {
        val conds = draft.arr("conditions")
        val list = conds.objects()
        if (list.size >= 2) {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                val any = draft.optString("match") == "any"
                Chip("Toutes (ET)", !any) { edit { draft.put("match", "all") } }
                Chip("Au moins une (OU)", any) { edit { draft.put("match", "any") } }
            }
            Gap(10.dp)
        }
        list.forEachIndexed { i, x ->
            ItemRow(onRemove = { edit { conds.removeAtIndex(i) } }) {
                when (x.optString("type")) {
                    "time" -> {
                        TimeStepper("Après", x.optString("after", "22:00"), 30) { v -> edit { x.put("after", v) } }
                        Gap(6.dp)
                        TimeStepper("Avant", x.optString("before", "06:00"), 30) { v -> edit { x.put("before", v) } }
                    }
                    "days" -> DaysPicker(x.optJSONArray("days").ints()) { d -> edit { x.put("days", jsonInts(d)) } }
                    "mode" -> {
                        Text("La maison est en :", color = Neo.ink2, fontSize = 15.sp)
                        Gap(6.dp)
                        ModesPicker(x.optJSONArray("is").strings()) { m -> edit { x.put("is", jsonStrings(m)) } }
                    }
                    "sun" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Chip("Il fait jour", x.optString("when") == "day") { edit { x.put("when", "day") } }
                        Chip("Il fait nuit", x.optString("when") != "day") { edit { x.put("when", "night") } }
                    }
                    "value" -> ValueConditionEditor(x, cat, { picker = it }) { rev++ }
                    else -> WebOnly(condText(x, cat))
                }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (cat.usable.isNotEmpty()) AddButton("Un appareil") { edit { conds.put(defaultValueCondition(cat)) } }
            AddButton("Une plage horaire") { edit { conds.put(JSONObject().put("type", "time").put("after", "22:00").put("before", "06:00")) } }
            AddButton("Certains jours") { edit { conds.put(JSONObject().put("type", "days").put("days", jsonInts(listOf(1, 2, 3, 4, 5)))) } }
            AddButton("Mode de la maison") { edit { conds.put(JSONObject().put("type", "mode").put("is", jsonStrings(listOf("home")))) } }
            AddButton("Jour / nuit") { edit { conds.put(JSONObject().put("type", "sun").put("when", "night")) } }
        }
    }

    // ----- ALORS -----
    StepCard("Alors", Neo.moss, "les actions, dans l'ordre", Modifier.weight(1.2f).fillMaxHeight()) {
        val acts = draft.arr("actions")
        acts.objects().forEachIndexed { i, a ->
            ItemRow(number = i + 1, onRemove = { edit { acts.removeAtIndex(i) } }) {
                ActionEditor(a, cat, { picker = it }, { ask = it }) { rev++ }
            }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            AddButton("Lancer une scène") {
                edit { acts.put(JSONObject().put("type", "scene").put("sceneId", cat.scenes.firstOrNull()?.optString("id") ?: "confort")) }
            }
            if (cat.heaters.isNotEmpty()) AddButton("Régler un radiateur") {
                edit { acts.put(JSONObject().put("type", "heat").put("deviceId", cat.heaters.first().optString("deviceId")).put("setpoint", 19)) }
            }
            if (cat.switches.isNotEmpty()) AddButton("Allumer / couper") {
                edit { acts.put(JSONObject().put("type", "power").put("deviceId", cat.switches.first().optString("deviceId")).put("value", true)) }
            }
            AddButton("Mode de la maison") { edit { acts.put(JSONObject().put("type", "mode").put("mode", "home")) } }
            AddButton("M'alerter") {
                ask = TextAsk("Texte de l'alerte", "") { v -> if (v.isNotBlank()) edit { acts.put(JSONObject().put("type", "notify").put("message", v)) } }
            }
            AddButton("Attendre") { edit { acts.put(JSONObject().put("type", "wait").put("minutes", 5)) } }
        }
        val elses = draft.optJSONArray("elseActions").objects()
        if (elses.isNotEmpty()) {
            Gap(10.dp)
            WebOnly("Sinon : " + elses.joinToString(", ") { actText(it, cat) }) {
                edit { draft.put("elseActions", JSONArray()) }
            }
        }
    }
    }
    Gap(12.dp)

    // ----- Réglage fin -----
    NeoCard(Modifier.fillMaxWidth()) {
        val cd = draft.optDouble("cooldownMinutes", 5.0).let { if (it.isNaN()) 5.0 else it }.toInt()
        Stepper(
            "Pause minimale entre deux déclenchements", "$cd min",
            { edit { draft.put("cooldownMinutes", (cd - 5).coerceAtLeast(0)) } },
            { edit { draft.put("cooldownMinutes", (cd + 5).coerceAtMost(1440)) } },
            labelWidth = 380,
        )
    }

    picker?.let { p ->
        PickerDialog(p.title, p.options, p.current) { v ->
            picker = null
            if (v != null) {
                p.onPick(v)
                rev++
            }
        }
    }
    ask?.let { q ->
        TextDialog(q.title, q.initial) { v ->
            ask = null
            if (v != null) q.onDone(v)
        }
    }
}

@Composable
private fun ThresholdEditor(t: JSONObject, cat: AutoCatalog, openPicker: (Picker) -> Unit, changed: () -> Unit) {
    val dev = t.optString("deviceId")
    val keyId = t.optString("key")
    val key = cat.key(dev, keyId)
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        PickButton("Capteur", cat.name(dev)) {
            openPicker(Picker("Quel capteur ?", cat.numeric.map { it.optString("deviceId") to cat.label(it) }, dev) { v ->
                t.put("deviceId", v)
                val k = cat.keys(v).firstOrNull { it.optString("type") == "number" }?.optString("key")
                if (k != null) t.put("key", k)
            })
        }
        PickButton("Valeur", key?.optString("label") ?: keyId) {
            openPicker(Picker("Quelle valeur ?", cat.keys(dev).filter { it.optString("type") == "number" }.map { it.optString("key") to it.optString("label") }, keyId) { v ->
                t.put("key", v)
            })
        }
    }
    Gap(8.dp)
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Chip("passe sous", t.optString("op") != "above") { t.put("op", "below"); changed() }
        Chip("passe au-dessus de", t.optString("op") == "above") { t.put("op", "above"); changed() }
    }
    Gap(8.dp)
    val unit = key?.optString("unit")?.takeIf { it.isNotBlank() }
    val step = stepFor(unit)
    val v = t.optDouble("value", 0.0).let { if (it.isNaN()) 0.0 else it }
    Stepper(
        "Seuil", num(v) + (unit?.let { " $it" } ?: ""),
        { t.put("value", Math.round((v - step) * 10) / 10.0); changed() },
        { t.put("value", Math.round((v + step) * 10) / 10.0); changed() },
    )
}

/** « Si la prise est coupée », « si la température du salon est d'au moins 8 °C »… */
@Composable
private fun ValueConditionEditor(x: JSONObject, cat: AutoCatalog, openPicker: (Picker) -> Unit, changed: () -> Unit) {
    val dev = x.optString("deviceId")
    val keyId = x.optString("key")
    val keys = cat.usableKeys(dev)
    val key = cat.key(dev, keyId)
    val states = key?.optJSONObject("states")
    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        PickButton("Appareil", cat.name(dev)) {
            openPicker(Picker("Quel appareil ?", cat.usable.map { it.optString("deviceId") to cat.label(it) }, dev) { v ->
                x.put("deviceId", v)
                val ks = cat.usableKeys(v)
                (ks.firstOrNull { it.optString("key") == keyId } ?: ks.firstOrNull())?.let { resetValueCondition(x, it) }
            })
        }
        if (keys.size > 1) {
            PickButton("Valeur", key?.optString("label")?.takeIf { it.isNotBlank() } ?: keyId) {
                openPicker(Picker("Quelle valeur ?", keys.map { it.optString("key") to it.optString("label") }, keyId) { v ->
                    keys.firstOrNull { it.optString("key") == v }?.let { resetValueCondition(x, it) }
                })
            }
        }
        when {
            key?.optString("type") == "boolean" -> {
                val on = (x.opt("value") == true) == (x.optString("op") != "!=")
                val onOff = keyId == "on"
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip(if (onOff) "est allumé" else "oui", on) { x.put("op", "="); x.put("value", true); changed() }
                    Chip(if (onOff) "est coupé" else "non", !on) { x.put("op", "="); x.put("value", false); changed() }
                }
            }
            states != null -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Chip("vaut", x.optString("op") != "!=") { x.put("op", "="); changed() }
                    Chip("ne vaut pas", x.optString("op") == "!=") { x.put("op", "!="); changed() }
                }
                val cur = x.opt("value")?.toString() ?: ""
                PickButton("État", states.optString(cur, cur)) {
                    openPicker(Picker("Quel état ?", states.keys().asSequence().toList().map { it to states.optString(it) }, cur) { v -> x.put("value", v) })
                }
            }
            else -> {
                val op = x.optString("op").takeIf { it in NUM_OPS } ?: "<"
                PickButton("Règle", NUM_OPS[op] ?: op) {
                    openPicker(Picker("Quelle règle ?", NUM_OPS.map { it.key to it.value }, op) { v -> x.put("op", v) })
                }
                val unit = key?.optString("unit")?.takeIf { it.isNotBlank() }
                val step = stepFor(unit)
                val v = x.optDouble("value", 0.0).let { if (it.isNaN()) 0.0 else it }
                Stepper(
                    "Valeur", num(v) + (unit?.let { " $it" } ?: ""),
                    { x.put("value", Math.round((v - step) * 10) / 10.0); changed() },
                    { x.put("value", Math.round((v + step) * 10) / 10.0); changed() },
                )
            }
        }
    }
}

@Composable
private fun ActionEditor(a: JSONObject, cat: AutoCatalog, openPicker: (Picker) -> Unit, openAsk: (TextAsk) -> Unit, changed: () -> Unit) {
    when (a.optString("type")) {
        "scene" -> PickButton("Scène", cat.sceneName(a.str("sceneId"))) {
            openPicker(Picker("Quelle scène ?", cat.scenes.map { it.optString("id") to it.optString("name") }, a.str("sceneId")) { v -> a.put("sceneId", v) })
        }
        "heat" -> {
            PickButton("Radiateur", cat.name(a.str("deviceId"))) {
                openPicker(Picker("Quel radiateur ?", cat.heaters.map { it.optString("deviceId") to cat.label(it) }, a.str("deviceId")) { v -> a.put("deviceId", v) })
            }
            Gap(8.dp)
            val kind = when {
                a.optBoolean("frost") -> "frost"
                a.dbl("setpoint") != null -> "setpoint"
                a.str("mode") == "eco" -> "eco"
                a.str("mode") == "off" -> "off"
                else -> "setpoint"
            }
            fun set(k: String) {
                a.remove("frost"); a.remove("mode"); a.remove("setpoint")
                when (k) {
                    "frost" -> a.put("frost", true)
                    "eco" -> a.put("mode", "eco")
                    "off" -> a.put("mode", "off")
                    else -> a.put("setpoint", 19)
                }
                changed()
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip("Consigne", kind == "setpoint") { set("setpoint") }
                Chip("Éco", kind == "eco") { set("eco") }
                Chip("Hors-gel", kind == "frost") { set("frost") }
                Chip("Arrêt", kind == "off") { set("off") }
            }
            if (kind == "setpoint") {
                Gap(8.dp)
                val sp = a.dbl("setpoint") ?: 19.0
                Stepper(
                    "Consigne", "${num(sp)} °C",
                    { a.put("setpoint", (sp - 0.5).coerceAtLeast(4.0)); changed() },
                    { a.put("setpoint", (sp + 0.5).coerceAtMost(30.0)); changed() },
                )
            }
        }
        "power" -> {
            PickButton("Appareil", cat.name(a.str("deviceId"))) {
                openPicker(Picker("Quel appareil ?", cat.switches.map { it.optString("deviceId") to cat.label(it) }, a.str("deviceId")) { v -> a.put("deviceId", v) })
            }
            Gap(8.dp)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Chip("Allumer", a.optBoolean("value")) { a.put("value", true); changed() }
                Chip("Couper", !a.optBoolean("value")) { a.put("value", false); changed() }
            }
        }
        "notify" -> {
            val msg = a.optString("message")
            PickButton("M'alerter", msg.ifBlank { "Écrire le texte…" }) {
                openAsk(TextAsk("Texte de l'alerte", msg) { v -> if (v.isNotBlank()) { a.put("message", v); changed() } })
            }
        }
        "wait" -> {
            val m = a.optDouble("minutes", 5.0).let { if (it.isNaN()) 5.0 else it }
            val step = if (m < 10) 1.0 else if (m < 60) 5.0 else 15.0
            Stepper(
                "Attendre", "${num(m)} min",
                { a.put("minutes", (m - (if (m <= 10) 1.0 else step)).coerceAtLeast(1.0)); changed() },
                { a.put("minutes", (m + step).coerceAtMost(720.0)); changed() },
            )
        }
        "mode" -> {
            Text("Passer la maison en :", color = Neo.ink2, fontSize = 15.sp)
            Gap(6.dp)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                HOUSE_MODES.forEach { (k, label) -> Chip(label, a.optString("mode") == k) { a.put("mode", k); changed() } }
            }
        }
        else -> WebOnly(actText(a, cat))
    }
}

// ---------------- Briques de l'éditeur ----------------

@Composable
private fun StepCard(tag: String, color: Color, title: String, modifier: Modifier = Modifier.fillMaxWidth(), content: @Composable () -> Unit) {
    NeoCard(modifier, tint = color.copy(alpha = 0.45f)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Tag(tag, color)
            HSpacer(10.dp)
            Text(title, color = Neo.ink, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
        }
        Gap(12.dp)
        content()
    }
}

@Composable
private fun ItemRow(number: Int? = null, onRemove: () -> Unit, content: @Composable () -> Unit) {
    Row(
        verticalAlignment = Alignment.Top,
        modifier = Modifier
            .fillMaxWidth()
            .padding(bottom = 10.dp)
            .clip(RoundedCornerShape(Neo.cornerM))
            .background(Neo.panel2)
            .padding(12.dp),
    ) {
        if (number != null) {
            Text("$number", color = Neo.ink3, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.width(30.dp))
        }
        Column(Modifier.weight(1f)) { content() }
        HSpacer(10.dp)
        TvButton("Retirer", onRemove, fontSize = 13.sp, padH = 10.dp, padV = 5.dp, tint = Neo.alert)
    }
}

@Composable
private fun Chip(text: String, selected: Boolean, onClick: () -> Unit) {
    TvButton(text, onClick, selected = selected, fontSize = 15.sp, padH = 14.dp, padV = 8.dp)
}

@Composable
private fun AddButton(text: String, onClick: () -> Unit) {
    TvButton(text, onClick, icon = NeoIcons.Plus, fontSize = 14.sp, padH = 12.dp, padV = 7.dp)
}

@Composable
private fun PickButton(label: String, value: String, onClick: () -> Unit) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Neo.ink2, fontSize = 15.sp)
        HSpacer(8.dp)
        TvButton("$value  ▾", onClick, fontSize = 15.sp, padH = 14.dp, padV = 8.dp)
    }
}

/** Ce que la télé ne règle pas : on le montre, on le garde, et on peut le retirer. */
@Composable
private fun WebOnly(text: String, onRemove: (() -> Unit)? = null) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(text, color = Neo.ink, fontSize = 15.sp)
            Text("Réglé sur le site : à modifier depuis NeoHome sur l'ordinateur", color = Neo.ink3, fontSize = 13.sp)
        }
        if (onRemove != null) {
            HSpacer(10.dp)
            TvButton("Retirer", onRemove, fontSize = 13.sp, padH = 10.dp, padV = 5.dp, tint = Neo.alert)
        }
    }
}

@Composable
private fun Stepper(label: String, value: String, onMinus: () -> Unit, onPlus: () -> Unit, labelWidth: Int = 120, valueWidth: Int = 130) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(label, color = Neo.ink2, fontSize = 15.sp, modifier = Modifier.width(labelWidth.dp))
        RoundButton(NeoIcons.Minus, onMinus, size = 40.dp)
        Text(
            value, color = Neo.ink, fontSize = 19.sp, fontWeight = FontWeight.ExtraBold,
            textAlign = TextAlign.Center, modifier = Modifier.width(valueWidth.dp),
        )
        RoundButton(NeoIcons.Plus, onPlus, size = 40.dp)
    }
}

@Composable
private fun TimeStepper(label: String, at: String, step: Int, onChange: (String) -> Unit) {
    val m = toMinutes(at)
    Stepper(label, hhmm(fromMinutes(m)), { onChange(fromMinutes(m - step)) }, { onChange(fromMinutes(m + step)) })
}

@Composable
private fun DaysPicker(days: List<Int>, onChange: (List<Int>) -> Unit) {
    val sel = days.ifEmpty { (1..7).toList() }.toSet()
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        (1..7).forEach { d ->
            Chip(DAY_LETTERS[d - 1], d in sel) {
                val next = if (d in sel) sel - d else sel + d
                if (next.isNotEmpty()) onChange(next.sorted())
            }
        }
        HSpacer(14.dp)
        Chip("Tous", sel.size == 7) { onChange((1..7).toList()) }
        Chip("Semaine", sel == setOf(1, 2, 3, 4, 5)) { onChange(listOf(1, 2, 3, 4, 5)) }
        Chip("Week-end", sel == setOf(6, 7)) { onChange(listOf(6, 7)) }
    }
}

@Composable
private fun ModesPicker(modes: List<String>, onChange: (List<String>) -> Unit) {
    val sel = modes.toSet()
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        HOUSE_MODES.forEach { (k, label) ->
            Chip(label, k in sel) {
                val next = if (k in sel) sel - k else sel + k
                if (next.isNotEmpty()) onChange(HOUSE_MODES.keys.filter { it in next })
            }
        }
    }
}

@Composable
private fun PickerDialog(title: String, options: List<Pair<String, String>>, current: String?, onPick: (String?) -> Unit) {
    val focus = remember { FocusRequester() }
    Dialog(onDismissRequest = { onPick(null) }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        NeoCard(Modifier.width(640.dp)) {
            Text(title, color = Neo.ink, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold)
            Gap(12.dp)
            Column(
                Modifier
                    .heightIn(max = 520.dp)
                    .verticalScroll(rememberScrollState()),
                verticalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (options.isEmpty()) Text("Rien à choisir.", color = Neo.ink2, fontSize = 16.sp)
                val focusIndex = options.indexOfFirst { it.first == current }.coerceAtLeast(0)
                options.forEachIndexed { i, (k, label) ->
                    TvButton(
                        label, { onPick(k) }, selected = k == current, fontSize = 16.sp,
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 6.dp)
                            .then(if (i == focusIndex) Modifier.focusRequester(focus) else Modifier),
                    )
                }
            }
        }
    }
    LaunchedEffect(Unit) {
        delay(150)
        try {
            focus.requestFocus()
        } catch (_: Exception) {
        }
    }
}

/** Saisie de texte : le clavier de la télé sort, puis se range dès qu'on valide. */
@OptIn(ExperimentalComposeUiApi::class)
@Composable
private fun TextDialog(title: String, initial: String, onDone: (String?) -> Unit) {
    var text by remember { mutableStateOf(TextFieldValue(initial, TextRange(initial.length))) }
    val focus = remember { FocusRequester() }
    val keyboard = LocalSoftwareKeyboardController.current
    val colors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Neo.ink, unfocusedTextColor = Neo.ink,
        focusedBorderColor = Neo.ember, unfocusedBorderColor = Neo.line2,
        focusedContainerColor = Neo.panel, unfocusedContainerColor = Neo.panel,
        cursorColor = Neo.ember,
    )
    fun finish(v: String?) {
        keyboard?.hide()
        onDone(v?.trim())
    }
    Dialog(onDismissRequest = { finish(null) }, properties = DialogProperties(usePlatformDefaultWidth = false)) {
        NeoCard(Modifier.width(720.dp)) {
            Text(title, color = Neo.ink, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold)
            Gap(12.dp)
            OutlinedTextField(
                text, { text = it }, singleLine = true, colors = colors,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { finish(text.text) }),
                modifier = Modifier
                    .fillMaxWidth()
                    .focusRequester(focus),
            )
            Gap(12.dp)
            Row {
                Spacer(Modifier.weight(1f))
                TvButton("Annuler", { finish(null) })
                HSpacer(10.dp)
                TvButton("Valider", { finish(text.text) }, selected = true)
            }
        }
    }
    LaunchedEffect(Unit) {
        delay(150)
        try {
            focus.requestFocus()
            keyboard?.show()
        } catch (_: Exception) {
        }
    }
}
