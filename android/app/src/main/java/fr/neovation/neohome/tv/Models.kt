package fr.neovation.neohome.tv

import org.json.JSONObject

data class AuthInfo(
    val loggedIn: Boolean,
    val setupDone: Boolean,
    val site: String?,
    val userName: String?,
    val role: String?,
    val scope: String?,
) {
    val isGuest: Boolean get() = scope == "guest"

    companion object {
        fun parse(o: JSONObject): AuthInfo {
            val u = o.objOrNull("user")
            return AuthInfo(
                loggedIn = o.optBoolean("loggedIn", false),
                setupDone = o.optBoolean("setupDone", true),
                site = o.str("site"),
                userName = u?.str("name"),
                role = u?.str("role"),
                scope = u?.str("scope"),
            )
        }
    }
}

data class Room(
    val id: String,
    val name: String,
    val floor: String?,
    val temperature: Double?,
    val temperatureAt: Double?,
    val setpoint: Double?,
    val humidity: Double?,
    val heating: Boolean,
    val heaters: Int,
    val devices: Int,
    val stale: Boolean,
    val issues: Int,
    /** Pièce sans température : l'état de ses appareils en bref (« Prise chaudière » ne répond pas…). */
    val brief: List<BriefDevice> = emptyList(),
    /** Chaque appareil en un coup d'œil (serveur récent) : ce qui est allumé, la caméra, la porte… */
    val glance: List<Glance> = emptyList(),
    /** Quelqu'un dans la pièce ; null sans détecteur de présence. */
    val presence: Boolean? = null,
) {
    /** Lumières et prises allumées (pas la prise de la chaudière, toujours sous tension). */
    val lit: Boolean get() = glance.any { it.switchable && it.on == true }

    companion object {
        fun parse(o: JSONObject) = Room(
            id = o.optString("id"),
            name = o.optString("name", o.optString("id")),
            floor = o.str("floor"),
            temperature = o.dbl("temperature"),
            temperatureAt = o.dbl("temperatureAt"),
            setpoint = o.dbl("setpoint"),
            humidity = o.dbl("humidity"),
            heating = o.bool("heating") ?: false,
            heaters = o.dbl("heaters")?.toInt() ?: 0,
            devices = o.dbl("devices")?.toInt() ?: 0,
            stale = o.bool("stale") ?: false,
            issues = o.optJSONArray("issues")?.length() ?: 0,
            brief = o.optJSONArray("brief")?.let { a ->
                (0 until a.length()).mapNotNull { a.optJSONObject(it) }.map { BriefDevice(it.optString("name"), it.optString("state"), it.optBoolean("alert")) }
            } ?: emptyList(),
            glance = o.optJSONArray("glance").objects().map { Glance.parse(it) },
            presence = o.bool("presence"),
        )
    }
}

data class BriefDevice(val name: String, val state: String, val alert: Boolean)

/** Un appareil en un coup d'œil, pour la tuile de sa pièce (voir src/http/glance.ts côté serveur). */
data class Glance(
    val id: String,
    val name: String,
    /** Famille : light, plug, camera, presence, sensor, heat, cover, door, leak, other. */
    val icon: String,
    /** Allumé, quelqu'un, ouvert, en chauffe… ; null quand l'appareil n'a pas d'état de ce genre. */
    val on: Boolean?,
    val offline: Boolean,
    val steady: Boolean,
    val text: String,
) {
    /** Lumière ou prise qu'on allume et qu'on éteint. */
    val switchable: Boolean get() = (icon == "light" || icon == "plug") && !offline && !steady

    companion object {
        fun parse(o: JSONObject) = Glance(
            id = o.optString("id"),
            name = o.optString("name"),
            icon = o.optString("icon", "other"),
            on = o.bool("on"),
            offline = o.bool("offline") ?: false,
            steady = o.bool("steady") ?: false,
            text = o.optString("text"),
        )
    }
}

/** « 1 lumière et 2 prises allumées », « Tout est éteint », ou null s'il n'y a ni lumière ni prise. */
fun litSummary(glance: List<Glance>): String? {
    val things = glance.filter { it.switchable }
    if (things.isEmpty()) return null
    val lights = things.count { it.icon == "light" && it.on == true }
    val plugs = things.count { it.icon == "plug" && it.on == true }
    if (lights + plugs == 0) return "Tout est éteint"
    val parts = mutableListOf<String>()
    if (lights > 0) parts.add("$lights lumière${if (lights > 1) "s" else ""}")
    if (plugs > 0) parts.add("$plugs prise${if (plugs > 1) "s" else ""}")
    return parts.joinToString(" et ") + " allumée" + (if (lights + plugs > 1) "s" else "")
}

/**
 * Les niveaux de la maison et leurs pièces, comme sur le site : l'ordre choisi (serveur récent, qui donne la
 * liste des niveaux et des pièces déjà rangées), sinon les pièces chauffées d'abord comme avant. Les pièces
 * sans appareil ne s'affichent pas ; un niveau sans rien à montrer non plus. Nom vide : pièces sans niveau.
 */
fun homeLevels(home: HomeData): List<Pair<String, List<Room>>> {
    val shown = home.rooms.filter { it.devices > 0 }
    val ordered = if (home.floors != null) shown else shown.sortedBy { if (it.temperature == null) 1 else 0 }
    val names = (home.floors ?: emptyList()).toMutableList()
    ordered.forEach { r ->
        val f = r.floor
        if (!f.isNullOrBlank() && f !in names) names.add(f)
    }
    val out = mutableListOf<Pair<String, List<Room>>>()
    names.forEach { n ->
        val list = ordered.filter { it.floor == n }
        if (list.isNotEmpty()) out.add(n to list)
    }
    val loose = ordered.filter { it.floor.isNullOrBlank() }
    if (loose.isNotEmpty()) out.add("" to loose)
    return out
}

data class Scene(val id: String, val name: String, val icon: String? = null, val color: String? = null)

data class Boiler(
    val powered: Boolean?,
    val burnerOn: Boolean?,
    val watts: Double?,
    val health: String?,
    val headline: String?,
    val detail: String?,
    val starts: List<Double>,
    val idleW: Double?,
    val activeW: Double?,
) {
    companion object {
        fun parse(o: JSONObject): Boiler {
            val h = o.objOrNull("lastHour")
            val starts = h?.optJSONArray("starts")
            val c = o.objOrNull("consumption")
            return Boiler(
                powered = o.bool("powered"),
                burnerOn = o.bool("burnerOn"),
                watts = o.dbl("watts"),
                health = o.str("health"),
                headline = o.str("headline"),
                detail = o.str("detail"),
                starts = if (starts == null) emptyList() else (0 until starts.length()).map { starts.optDouble(it) }.filter { !it.isNaN() },
                idleW = c?.dbl("idleW"),
                activeW = c?.dbl("activeW"),
            )
        }
    }
}

data class HomeData(
    val site: String?,
    val now: Double?,
    val outside: Double?,
    val outsideCode: Int?,
    val tmin: Double?,
    val tmax: Double?,
    val todayCode: Int?,
    val indoor: Double?,
    val boiler: Boiler?,
    val rooms: List<Room>,
    val scenes: List<Scene>,
    val unread: Int,
    /** Les niveaux dans l'ordre choisi (serveur récent) ; null sinon. */
    val floors: List<String>? = null,
) {
    val boilerHeadline: String? get() = boiler?.headline
    val burnerOn: Boolean? get() = boiler?.burnerOn

    companion object {
        fun parse(o: JSONObject): HomeData {
            val out = o.objOrNull("outside")
            val today = o.objOrNull("today")
            return HomeData(
                site = o.objOrNull("site")?.str("name"),
                now = o.dbl("now"),
                outside = out?.dbl("temperature"),
                outsideCode = out?.dbl("code")?.toInt(),
                tmin = today?.dbl("tmin"),
                tmax = today?.dbl("tmax"),
                todayCode = today?.dbl("code")?.toInt(),
                indoor = o.dbl("indoor"),
                boiler = o.objOrNull("boiler")?.let { Boiler.parse(it) },
                rooms = o.optJSONArray("rooms").objects().map { Room.parse(it) },
                scenes = o.optJSONArray("scenes").objects().map {
                    Scene(it.optString("id"), it.optString("name"), it.str("icon"), it.str("color"))
                },
                unread = o.objOrNull("notifications")?.optInt("unread", 0) ?: 0,
                floors = o.optJSONArray("floors")?.let { a -> (0 until a.length()).map { a.optString(it) } },
            )
        }
    }
}

/** Libellés météo (codes WMO), comme le web et l'iPhone. */
fun weatherLabel(code: Int?): String = when (code) {
    null -> "pas de météo"
    0 -> "Ciel dégagé"; 1 -> "Plutôt dégagé"; 2 -> "Partiellement nuageux"; 3 -> "Couvert"
    45 -> "Brouillard"; 48 -> "Brouillard givrant"
    51 -> "Bruine légère"; 53 -> "Bruine"; 55 -> "Bruine dense"; 56, 57 -> "Bruine verglaçante"
    61 -> "Pluie faible"; 63 -> "Pluie"; 65 -> "Forte pluie"; 66, 67 -> "Pluie verglaçante"
    71 -> "Neige faible"; 73 -> "Neige"; 75 -> "Forte neige"; 77 -> "Grains de neige"
    80, 81 -> "Averses"; 82 -> "Fortes averses"; 85 -> "Averses de neige"; 86 -> "Fortes averses de neige"
    95 -> "Orage"; 96, 99 -> "Orage et grêle"
    else -> "–"
}

data class PresetTemps(val comfort: Double, val eco: Double, val night: Double, val frost: Double) {
    fun value(preset: String): Double = when (preset) {
        "comfort" -> comfort
        "eco" -> eco
        "night" -> night
        else -> frost
    }

    fun with(preset: String, v: Double): PresetTemps = when (preset) {
        "comfort" -> copy(comfort = v)
        "eco" -> copy(eco = v)
        "night" -> copy(night = v)
        else -> copy(frost = v)
    }

    companion object {
        fun parse(o: JSONObject?) = PresetTemps(
            comfort = o?.dbl("comfort") ?: 20.0,
            eco = o?.dbl("eco") ?: 17.0,
            night = o?.dbl("night") ?: 16.0,
            frost = o?.dbl("frost") ?: 8.0,
        )
    }
}

val PRESETS = listOf("comfort", "eco", "night", "frost")

fun presetLabel(p: String?): String = when (p) {
    "comfort" -> "Confort"
    "eco" -> "Éco"
    "night" -> "Nuit"
    "frost" -> "Hors-gel"
    else -> p ?: ""
}

data class Slot(val at: String, val preset: String)

data class Program(val id: String, val name: String, val days: Map<Int, List<Slot>>) {
    fun slots(day: Int): List<Slot> = (days[day] ?: emptyList()).sortedBy { it.at }

    companion object {
        fun parse(o: JSONObject): Program {
            val d = o.optJSONObject("days")
            val days = HashMap<Int, List<Slot>>()
            if (d != null) {
                for (k in d.keys()) {
                    val n = k.toIntOrNull() ?: continue
                    days[n] = d.optJSONArray(k).objects().map { Slot(it.optString("at"), it.optString("preset")) }
                }
            }
            return Program(o.optString("id"), o.optString("name"), days)
        }
    }
}

data class Target(
    val source: String,
    val preset: String?,
    val setpoint: Double,
    val nextAt: Double?,
    val nextPreset: String?,
    val nextSetpoint: Double?,
)

data class RoomHeating(
    val room: String,
    val name: String?,
    val heaters: Int,
    val programId: String?,
    val programName: String?,
    val overrideSetpoint: Double?,
    val overridePreset: String?,
    val overrideUntil: Double?,
    val target: Target?,
    val lastError: String?,
    val calibration: Calibration? = null,
) {
    val hasOverride: Boolean get() = overrideUntil != null

    companion object {
        fun parse(o: JSONObject): RoomHeating {
            val ov = o.objOrNull("override")
            val t = o.objOrNull("target")
            val next = t?.objOrNull("next")
            return RoomHeating(
                room = o.optString("room"),
                name = o.str("name"),
                heaters = o.dbl("heaters")?.toInt() ?: 0,
                programId = o.str("programId"),
                programName = o.str("programName"),
                overrideSetpoint = ov?.dbl("setpoint"),
                overridePreset = ov?.str("preset"),
                overrideUntil = ov?.dbl("until"),
                target = t?.let {
                    Target(
                        source = it.optString("source"),
                        preset = it.str("preset"),
                        setpoint = it.dbl("setpoint") ?: 0.0,
                        nextAt = next?.dbl("at"),
                        nextPreset = next?.str("preset"),
                        nextSetpoint = next?.dbl("setpoint"),
                    )
                },
                lastError = o.str("lastError"),
                calibration = o.objOrNull("calibration")?.let { Calibration.parse(it) },
            )
        }
    }
}

/** Tête vue par la régulation de la pièce (GET /api/heating → rooms[].calibration.valves). */
data class PilotValve(
    val deviceId: String,
    val name: String,
    /** Pilotée par la sonde. */
    val corrected: Boolean,
    /** « external » : la tête mesure elle-même la pièce ; « kind » : pas une tête. */
    val skipped: String?,
    /** Tout ou rien : « open », « closed » ou null. */
    val state: String?,
    val sent: Double?,
    val next: Double?,
    val temperature: Double?,
    val lastSwitchAt: Double?,
)

/** Sonde de la pièce et ce qu'elle fait des radiateurs. */
data class Calibration(
    val sensorId: String?,
    val sensorName: String?,
    val regulation: String,
    val bandLow: Double?,
    val bandHigh: Double?,
    val wanted: Double?,
    /** Moyenne 30 min. */
    val roomValue: Double?,
    /** Dernière valeur de la sonde (celle qui décide). */
    val roomLast: Double?,
    val roomAt: Double?,
    val valves: List<PilotValve>,
    /** Régulation en pause, et pourquoi (les têtes reçoivent alors la consigne normale). */
    val fallback: String?,
    val windowPhase: String?,
    val windowUntil: Double?,
    val windowDetection: Boolean = false,
) {
    val hasSensor: Boolean get() = sensorId != null
    val hysteresis: Boolean get() = regulation == "hysteresis"
    val piloting: Boolean get() = hasSensor && regulation != "none"

    companion object {
        fun parse(o: JSONObject): Calibration {
            val sensor = o.objOrNull("sensor")
            val band = o.objOrNull("band")
            val room = o.objOrNull("room")
            val win = o.objOrNull("window")
            return Calibration(
                sensorId = sensor?.str("deviceId"),
                sensorName = sensor?.str("name"),
                regulation = o.str("regulation") ?: "none",
                bandLow = band?.dbl("low"),
                bandHigh = band?.dbl("high"),
                wanted = o.dbl("wanted"),
                roomValue = room?.dbl("value"),
                roomLast = room?.dbl("last"),
                roomAt = room?.dbl("at"),
                valves = o.optJSONArray("valves").objects().map {
                    PilotValve(
                        deviceId = it.optString("deviceId"),
                        name = it.optString("name", it.optString("deviceId")),
                        corrected = it.bool("corrected") ?: false,
                        skipped = it.str("skipped"),
                        state = it.str("state"),
                        sent = it.dbl("sent"),
                        next = it.dbl("next"),
                        temperature = it.dbl("temperature"),
                        lastSwitchAt = it.dbl("lastSwitchAt"),
                    )
                },
                fallback = o.str("fallback"),
                windowPhase = win?.str("phase"),
                windowUntil = win?.dbl("until") ?: win?.dbl("since"),
                windowDetection = o.bool("windowDetection") ?: false,
            )
        }
    }
}

/** Appareil (GET /api/devices) : ce que la box affiche d'une tête ou d'une sonde. */
data class DeviceInfo(
    val id: String,
    val name: String,
    val kind: String,
    val room: String?,
    val model: String?,
    /** Nom du modèle tel que NeoHome le connaît (« Eurotronic Spirit »). */
    val profileLabel: String?,
    val battery: Double?,
    val setpoint: Double?,
    val temperature: Double?,
    val temperatureAt: Double?,
    val humidity: Double?,
    val lastSeen: Double?,
    /** Prise : puissance du moment (W), marche / arrêt, compteur (kWh). */
    val powerW: Double? = null,
    val on: Boolean? = null,
    val energyKWh: Double? = null,
    /** Couper l'alimentation demande une confirmation (la chaudière). */
    val critical: Boolean = false,
    /** Dernière mesure reçue, toutes valeurs confondues. */
    val lastAt: Double? = null,
    /** Valeurs principales (« Mouvement 0 · Luminosité 12 lx »), comme la liste « Autres appareils » du site. */
    val summary: String? = null,
    /** Volet : ouverture (0 = fermé, 100 = grand ouvert), destination du dernier ordre, « opening » / « closing » / « stopped ». */
    val position: Double? = null,
    val positionTarget: Double? = null,
    val moving: String? = null,
    /** Volet pilotable depuis NeoHome ; `coverStop` : il sait s'arrêter en route. */
    val coverControl: Boolean = false,
    val coverStop: Boolean = true,
    /** Volet, vu par le serveur : forme (« door », « window », « small »), temps de course complet mesuré,
     *  positions de passage déjà reçues. */
    val coverShape: String = "window",
    /** Hauteur de l'ouverture, en % de la plus haute de la maison (d'après les temps de course). */
    val coverHeight: Double? = null,
    val targetAt: Double? = null,
    val travelS: Double? = null,
    val coverLive: Boolean = false,
    /** Lumière : luminosité (1 à 100 %) ; `lightControl` : réglable par l'action « light » ; `lightDim` : elle sait varier ;
     *  `powerControl` : allumer / éteindre par l'action « power ». */
    val brightness: Double? = null,
    val lightControl: Boolean = false,
    val lightDim: Boolean = false,
    val powerControl: Boolean = false,
    /** Lumière : plage de blancs réglable (kelvins), couleur réglable, et teinte du moment. */
    val kelvinMin: Int? = null,
    val kelvinMax: Int? = null,
    val colorControl: Boolean = false,
    val colorTemp: Double? = null,
    val color: String? = null,
    val lightMode: String? = null,
) {
    val isPlug: Boolean get() = kind == "plug" || kind == "boiler-plug"
    /** Une lampe (ou un interrupteur) qu'on allume depuis la télé. */
    val isLight: Boolean get() = kind == "light" || (kind == "switch" && powerControl)
    val isCover: Boolean get() = kind == "cover" && coverControl
    /** Il bouge, annoncé par le volet ou parce qu'un ordre n'est pas encore atteint. */
    val coverMoving: Boolean
        get() = moving == "opening" || moving == "closing" ||
            (moving != "stopped" || targetFresh) && position != null && positionTarget != null && Math.round(position) != Math.round(positionTarget)
    /** Ordre de moins de 2 minutes (beaucoup de passerelles disent « arrêté » jusqu'à l'arrivée). */
    val targetFresh: Boolean get() = targetAt != null && System.currentTimeMillis() - targetAt < 120_000

    companion object {
        private fun value(e: JSONObject): String {
            if (!e.has("value") || e.isNull("value")) return "–"
            return when (val v = e.opt("value")) {
                is Boolean -> if (v) "oui" else "non"
                is Number -> {
                    val d = v.toDouble()
                    if (d % 1.0 == 0.0) d.toLong().toString() else String.format(java.util.Locale.FRENCH, "%.1f", d)
                }
                is String -> e.optJSONObject("states")?.optString(v)?.takeIf { it.isNotBlank() } ?: v
                else -> "–"
            }
        }

        fun parse(o: JSONObject): DeviceInfo {
            val r = o.objOrNull("readings") ?: JSONObject()
            val at = o.objOrNull("readingsAt") ?: JSONObject()
            val last = at.keys().asSequence().mapNotNull { at.dbl(it) }.maxOrNull()
            val summary = o.optJSONArray("entities").objects()
                .filter { it.optBoolean("enabled", false) && it.optString("category") == "primary" }
                .joinToString(" · ") { "${it.optString("label")} ${value(it)}${it.str("unit")?.let { u -> " $u" } ?: ""}" }
            return DeviceInfo(
                id = o.optString("id"),
                name = o.optString("name", o.optString("id")),
                kind = o.optString("kind"),
                room = o.str("room"),
                model = o.str("model"),
                profileLabel = o.objOrNull("profile")?.str("label"),
                battery = r.dbl("battery"),
                setpoint = r.dbl("setpoint"),
                temperature = r.dbl("temperature"),
                temperatureAt = at.dbl("temperature"),
                humidity = r.dbl("humidity"),
                lastSeen = o.dbl("lastSeen"),
                powerW = r.dbl("powerW"),
                on = r.bool("on"),
                energyKWh = r.dbl("energyKWh"),
                critical = o.bool("critical") ?: false,
                lastAt = last,
                summary = summary.ifBlank { null },
                position = r.dbl("position"),
                positionTarget = r.dbl("positionTarget"),
                moving = r.str("moving"),
                coverControl = o.objOrNull("controls")?.objOrNull("cover") != null,
                coverStop = o.objOrNull("controls")?.objOrNull("cover")?.bool("stop") != false,
                coverShape = o.objOrNull("cover")?.str("shape") ?: "window",
                coverHeight = o.objOrNull("cover")?.dbl("heightPct"),
                travelS = o.objOrNull("cover")?.dbl("travelS"),
                targetAt = at.dbl("positionTarget"),
                coverLive = o.objOrNull("cover")?.bool("live") ?: false,
                brightness = r.dbl("brightness"),
                lightControl = o.objOrNull("controls")?.objOrNull("light") != null,
                lightDim = o.objOrNull("controls")?.objOrNull("light")?.bool("brightness") == true,
                powerControl = o.objOrNull("controls")?.bool("power") == true,
                kelvinMin = o.objOrNull("controls")?.objOrNull("light")?.objOrNull("kelvin")?.dbl("min")?.toInt(),
                kelvinMax = o.objOrNull("controls")?.objOrNull("light")?.objOrNull("kelvin")?.dbl("max")?.toInt(),
                colorControl = o.objOrNull("controls")?.objOrNull("light")?.bool("color") == true,
                colorTemp = r.dbl("colorTemp"),
                color = r.str("color")?.takeIf { Regex("^#[0-9a-fA-F]{6}$").matches(it) },
                lightMode = r.str("lightMode"),
            )
        }
    }
}

data class HeatingData(
    val mode: String,
    val effective: String?,
    val temps: PresetTemps,
    val programs: List<Program>,
    val rooms: List<RoomHeating>,
) {
    fun room(id: String): RoomHeating? = rooms.firstOrNull { it.room == id }

    companion object {
        fun parse(o: JSONObject): HeatingData {
            val m = o.optJSONObject("mode")
            return HeatingData(
                mode = m?.str("mode") ?: "home",
                effective = m?.str("effective"),
                temps = PresetTemps.parse(o.optJSONObject("temps")),
                programs = o.optJSONArray("programs").objects().map { Program.parse(it) },
                rooms = o.optJSONArray("rooms").objects().map { RoomHeating.parse(it) },
            )
        }
    }
}

data class Linky(
    val configured: Boolean,
    val lastDay: String?,
    val lastDayKWh: Double?,
    val monthKWh: Double?,
    val sameMonthLastYearKWh: Double?,
    val yearKWh: Double?,
    val daily: List<Pair<Double, Double>>,
    val peakKVA: Double?,
    val indexKWh: Double?,
    val lastError: String?,
) {
    val trendPercent: Int?
        get() {
            val now = monthKWh ?: return null
            val before = sameMonthLastYearKWh ?: return null
            // Historique de l'an dernier trop maigre (compteur relevé depuis peu) : comparaison sans objet
            if (before < 10.0 || before < now * 0.25) return null
            return Math.round((now - before) / before * 100).toInt()
        }

    companion object {
        private fun points(a: org.json.JSONArray?): List<Pair<Double, Double>> {
            if (a == null) return emptyList()
            val out = ArrayList<Pair<Double, Double>>()
            for (i in 0 until a.length()) {
                val p = a.optJSONArray(i) ?: continue
                val t = p.optDouble(0)
                val v = if (p.isNull(1)) 0.0 else p.optDouble(1)
                if (!t.isNaN() && !v.isNaN()) out += t to v
            }
            return out
        }

        fun parse(o: JSONObject): Linky {
            val last = o.objOrNull("lastDay")
            val idx = o.objOrNull("index")?.optJSONObject("value")
            var wh = 0.0
            var any = false
            if (idx != null) for (k in idx.keys()) {
                idx.optJSONObject(k)?.dbl("wh")?.let { wh += it; any = true }
            }
            val peak = points(o.optJSONArray("maxPower")).lastOrNull()?.second?.let { if (it > 100) it / 1000.0 else it } // VA → kVA
            return Linky(
                configured = o.optBoolean("configured", false),
                lastDay = last?.str("day"),
                lastDayKWh = last?.dbl("kWh"),
                monthKWh = o.dbl("monthKWh"),
                sameMonthLastYearKWh = o.dbl("sameMonthLastYearKWh"),
                yearKWh = o.dbl("yearKWh"),
                daily = points(o.optJSONArray("daily")),
                peakKVA = peak,
                indexKWh = if (any) wh / 1000.0 else null,
                lastError = o.objOrNull("status")?.str("lastError"),
            )
        }
    }
}

/** GET /api/boiler : le bilan détaillé (on n'en garde que le temps de brûleur). */
data class BoilerReport(
    val todayBurnMinutes: Double?,
    val todayCycles: Int?,
    val avgCycleMinutes: Double?,
    /** (jour « 2026-10-28 », heures de brûleur, allumages), 14 jours, aujourd'hui compris */
    val daily: List<Triple<String, Double, Int>>,
) {
    companion object {
        fun parse(o: JSONObject): BoilerReport {
            val t = o.objOrNull("today")
            return BoilerReport(
                todayBurnMinutes = t?.dbl("burnMinutes"),
                todayCycles = t?.dbl("cycles")?.toInt(),
                avgCycleMinutes = t?.dbl("avgCycleMinutes"),
                daily = o.optJSONArray("daily").objects().map {
                    Triple(it.optString("day"), it.dbl("burnHours") ?: 0.0, it.dbl("cycles")?.toInt() ?: 0)
                },
            )
        }
    }
}

/** GET /api/fuel : réserve de fioul calculée par le serveur NeoHome (source unique pour le site, l'iPhone et la box). */
data class FuelInfo(
    val summary: String,
    val status: String,
    val liters: Double?,
    val pct: Int?,
    val rateLph: Double?,
    val rateSource: String,
    val learnedLiters: Double?,
    val learnedHours: Double?,
    val litersPerDay: Double?,
    val daysToReserve: Int?,
    val reserveAt: Long?,
    val emptyAt: Long?,
    val reserve: Double,
    val lastReadingL: Double?,
    val lastReadingAt: Long?,
    val burnHoursSince: Double?,
) {
    companion object {
        fun parse(o: JSONObject): FuelInfo {
            val level = o.objOrNull("level")
            val anchor = level?.objOrNull("anchor")
            val rate = o.objOrNull("rate")
            val learned = rate?.objOrNull("learned")
            val perDay = o.objOrNull("perDay")
            val days = o.objOrNull("daysLeft")
            val dates = o.objOrNull("dates")
            val settings = o.objOrNull("settings")
            return FuelInfo(
                summary = o.str("summary") ?: "",
                status = o.str("status") ?: "",
                liters = level?.dbl("liters"),
                pct = level?.dbl("pct")?.toInt(),
                rateLph = rate?.dbl("value"),
                rateSource = rate?.str("source") ?: "none",
                learnedLiters = learned?.dbl("liters"),
                learnedHours = learned?.dbl("hours"),
                litersPerDay = perDay?.dbl("d7") ?: perDay?.dbl("d3"),
                daysToReserve = days?.dbl("reserve")?.toInt(),
                reserveAt = dates?.dbl("reserve")?.toLong(),
                emptyAt = dates?.dbl("empty")?.toLong(),
                reserve = settings?.dbl("reserve") ?: 100.0,
                lastReadingL = anchor?.dbl("liters"),
                lastReadingAt = anchor?.dbl("at")?.toLong(),
                burnHoursSince = level?.dbl("burnHoursSince"),
            )
        }
    }
}

/** Photos envoyées depuis l'iPhone ou le site, et réglages du diaporama de la box. */
data class PhotoAlbum(val ids: List<String>, val enabled: Boolean, val interval: Int, val shuffle: Boolean) {
    companion object {
        fun parse(o: JSONObject): PhotoAlbum {
            val a = o.optJSONArray("photos")
            val ids = if (a == null) emptyList() else (0 until a.length()).mapNotNull { a.optJSONObject(it)?.optString("id")?.takeIf { id -> id.isNotBlank() } }
            val st = o.optJSONObject("settings")
            return PhotoAlbum(ids, st?.optBoolean("enabled", true) ?: true, st?.optInt("interval", 20) ?: 20, st?.optBoolean("shuffle", true) ?: true)
        }
    }
}
