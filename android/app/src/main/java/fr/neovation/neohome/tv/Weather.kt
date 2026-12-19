package fr.neovation.neohome.tv

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/*
 * Météo de la maison : maintenant, soleil, lune, heure par heure et 16 jours.
 * Prévisions lues sur le serveur NeoHome (Météo-France puis modèle global, à l'altitude de la maison) :
 * la box affiche exactement les mêmes chiffres que le site et l'iPhone.
 */

const val WEATHER = "__meteo__"

private val PARIS: TimeZone = TimeZone.getTimeZone("Europe/Paris")


data class WxHour(val t: Long, val temp: Double, val code: Int, val rainProb: Int?, val isDay: Boolean)

data class WxDay(
    val t: Long,
    val code: Int,
    val tmin: Double,
    val tmax: Double,
    val rain: Double,
    val rainProb: Int?,
    val gust: Double?,
    val sunrise: Long?,
    val sunset: Long?,
    val daylight: Double?,
    val uv: Double?,
)

data class WxNow(
    val temp: Double?,
    val apparent: Double?,
    val humidity: Int?,
    val code: Int?,
    val isDay: Boolean,
    val wind: Double?,
    val gust: Double?,
    val pressure: Double?,
)

data class Wx(val fetchedAt: Long, val now: WxNow, val hours: List<WxHour>, val days: List<WxDay>, val updatedAt: Long = fetchedAt, val model: String? = null)

object WeatherSource {
    @Volatile
    private var cache: Wx? = null

    /** Minuit à Paris pour une date « 2026-10-31 », + 12 h (milieu du jour). */
    private fun dayTime(date: String): Long? = try {
        SimpleDateFormat("yyyy-MM-dd", Locale.FRENCH).apply { timeZone = PARIS }.parse(date)!!.time + 12 * 3600_000L
    } catch (_: Exception) {
        null
    }

    /** Prévisions lues sur le serveur NeoHome (le Pi), comme le site et l'iPhone ; gardées 10 min. */
    suspend fun get(api: NeoApi, force: Boolean = false): Wx {
        cache?.let { if (!force && System.currentTimeMillis() - it.fetchedAt < 10 * 60_000) return it }
        val o = try {
            JSONObject(api.call("GET", "/api/weather"))
        } catch (e: ApiException) {
            if (e.status == 404) throw ApiException(404, "Le serveur NeoHome n'a pas encore de prévisions") else throw e
        }
        val c = o.optJSONObject("current") ?: JSONObject()
        val now = WxNow(
            temp = c.dbl("temp"),
            apparent = c.dbl("apparent"),
            humidity = c.dbl("humidity")?.toInt(),
            code = c.dbl("code")?.toInt(),
            isDay = c.optBoolean("isDay", true),
            wind = c.dbl("wind"),
            gust = c.dbl("gust"),
            pressure = c.dbl("pressure"),
        )
        val hours = o.optJSONArray("hourly").objects().mapNotNull { h ->
            val temp = h.dbl("temp") ?: return@mapNotNull null
            WxHour(
                t = h.optLong("t"),
                temp = temp,
                code = h.optInt("code", 0),
                rainProb = h.dbl("precipProb")?.toInt(),
                isDay = h.optBoolean("isDay", true),
            )
        }
        val days = o.optJSONArray("daily").objects().mapNotNull { d ->
            val tmin = d.dbl("tmin") ?: return@mapNotNull null
            val tmax = d.dbl("tmax") ?: return@mapNotNull null
            val t = d.str("date")?.let { dayTime(it) } ?: return@mapNotNull null
            WxDay(
                t = t,
                code = d.optInt("code", 0),
                tmin = tmin,
                tmax = tmax,
                rain = d.dbl("precip") ?: 0.0,
                rainProb = d.dbl("precipProb")?.toInt(),
                gust = d.dbl("gust"),
                sunrise = d.dbl("sunrise")?.toLong(),
                sunset = d.dbl("sunset")?.toLong(),
                daylight = d.dbl("daylight"),
                uv = d.dbl("uv"),
            )
        }
        val wx = Wx(System.currentTimeMillis(), now, hours, days, updatedAt = o.optLong("fetchedAt", System.currentTimeMillis()), model = o.str("model"))
        cache = wx
        return wx
    }
}

// ---------------- Pictos et lune ----------------

/** Picto météo (codes WMO) : de jour ou de nuit. */
fun weatherEmoji(code: Int?, isDay: Boolean = true): String = when (code) {
    null -> "·"
    0 -> if (isDay) "☀️" else "🌙"
    1 -> if (isDay) "🌤️" else "🌙"
    2 -> if (isDay) "⛅" else "☁️"
    3 -> "☁️"
    45, 48 -> "🌫️"
    51, 53, 55, 56, 57 -> "🌦️"
    61, 63, 80, 81 -> "🌧️"
    65, 82, 66, 67 -> "🌧️"
    71, 73, 75, 77, 85, 86 -> "🌨️"
    95, 96, 99 -> "⛈️"
    else -> "☁️"
}

private const val SYNODIC = 29.530588853
private const val NEW_MOON_REF = 947182440000L // nouvelle lune du 6 janvier 2000, 18 h 14 UTC

/** Âge de la lune en jours (0 = nouvelle lune, ≈ 14,8 = pleine lune). */
fun moonAge(t: Long): Double {
    val days = (t - NEW_MOON_REF) / 86_400_000.0
    return ((days % SYNODIC) + SYNODIC) % SYNODIC
}

/** Part éclairée du disque, de 0 à 1. */
fun moonLight(t: Long): Double = (1 - Math.cos(2 * Math.PI * moonAge(t) / SYNODIC)) / 2

fun moonPhase(t: Long): Pair<String, String> {
    val a = moonAge(t) / SYNODIC
    return when {
        a < 0.0339 || a >= 0.9661 -> "🌑" to "Nouvelle lune"
        a < 0.2161 -> "🌒" to "Premier croissant"
        a < 0.2839 -> "🌓" to "Premier quartier"
        a < 0.4661 -> "🌔" to "Gibbeuse croissante"
        a < 0.5339 -> "🌕" to "Pleine lune"
        a < 0.7161 -> "🌖" to "Gibbeuse décroissante"
        a < 0.7839 -> "🌗" to "Dernier quartier"
        else -> "🌘" to "Dernier croissant"
    }
}

/** Date de la prochaine phase (0 = nouvelle lune, 0,5 = pleine lune) après t. */
private fun nextPhase(t: Long, fraction: Double): Long {
    val age = moonAge(t)
    var wait = fraction * SYNODIC - age
    if (wait <= 0.2) wait += SYNODIC
    return t + (wait * 86_400_000).toLong()
}

// ---------------- Mise en forme ----------------

private fun fmt(pattern: String, t: Long): String =
    SimpleDateFormat(pattern, Locale.FRENCH).apply { timeZone = PARIS }.format(Date(t))

private fun dayKey(t: Long): String = fmt("yyyyMMdd", t)

private fun deg(d: Double?): String = if (d == null) "–" else "${Math.round(d)}°"

private fun dayName(d: WxDay, i: Int): String = when (i) {
    0 -> "Aujourd'hui"
    1 -> "Demain"
    else -> fmt("EEE d", d.t).replaceFirstChar { it.titlecase(Locale.FRENCH) }
}

private fun hm(seconds: Double): String {
    val m = Math.round(seconds / 60).toInt()
    return "${m / 60} h ${(m % 60).toString().padStart(2, '0')}"
}

// ---------------- Écran ----------------

@Composable
fun ColumnScope.WeatherScreen(site: String?, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val api = remember { NeoApi.get(ctx) }
    var wx by remember { mutableStateOf<Wx?>(null) }
    var error by remember { mutableStateOf<String?>(null) }
    var day by remember { mutableIntStateOf(0) }
    val back = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        while (true) {
            try {
                wx = WeatherSource.get(api)
                error = null
            } catch (e: Exception) {
                error = e.message
            }
            delay(10 * 60_000)
        }
    }
    LaunchedEffect(Unit) {
        delay(100)
        try {
            back.requestFocus()
        } catch (_: Exception) {
        }
    }

    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        RoundButton(NeoIcons.Back, onBack, modifier = Modifier.focusRequester(back))
        HSpacer(14.dp)
        Column(Modifier.weight(1f)) {
            Text("Météo", color = Neo.ink, fontSize = 34.sp, fontWeight = FontWeight.ExtraBold)
            Text(
                listOfNotNull(site, wx?.let { "mis à jour à ${fmt("HH:mm", it.updatedAt)}" }, wx?.model ?: "Météo-France").joinToString(" · "),
                color = Neo.ink3, fontSize = 16.sp,
            )
        }
    }
    MessageLine(error)
    Gap(10.dp)
    val w = wx
    if (w == null) {
        Text(if (error == null) "Chargement de la météo…" else "", color = Neo.ink2, fontSize = 22.sp)
        return
    }
    val today = w.days.firstOrNull()

    // ----- Maintenant · Soleil · Lune -----
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.fillMaxWidth()) {
        NeoCard(Modifier.weight(1.3f)) {
            Text("Maintenant", color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(weatherEmoji(w.now.code, w.now.isDay), fontSize = 65.sp)
                HSpacer(14.dp)
                Column {
                    Text(deg(w.now.temp), color = thermal(w.now.temp), fontSize = 67.sp, fontWeight = FontWeight.ExtraBold, lineHeight = 58.sp)
                    Text(weatherLabel(w.now.code), color = Neo.ink, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                }
            }
            Gap(6.dp)
            Text(
                listOfNotNull(
                    w.now.apparent?.let { "Ressenti ${deg(it)}" },
                    w.now.humidity?.let { "Humidité $it %" },
                    today?.let { "Min ${deg(it.tmin)} · Max ${deg(it.tmax)}" },
                ).joinToString(" · "),
                color = Neo.ink2, fontSize = 18.sp,
            )
            Text(
                listOfNotNull(
                    w.now.wind?.let { "Vent ${Math.round(it)} km/h" + (w.now.gust?.let { g -> ", rafales ${Math.round(g)}" } ?: "") },
                    w.now.pressure?.let { "${Math.round(it)} hPa" },
                ).joinToString(" · "),
                color = Neo.ink2, fontSize = 18.sp,
            )
        }
        NeoCard(Modifier.weight(1f)) {
            Text("Soleil", color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Gap(8.dp)
            val d = w.days.getOrNull(day) ?: today
            InfoLine("🌅", "Lever", d?.sunrise?.let { fmt("HH:mm", it) } ?: "–")
            InfoLine("🌇", "Coucher", d?.sunset?.let { fmt("HH:mm", it) } ?: "–")
            val prev = w.days.getOrNull(day - 1)
            val delta = if (d?.daylight != null && prev?.daylight != null) Math.round((d.daylight - prev.daylight) / 60).toInt() else null
            InfoLine(
                "⏳", "Jour",
                (d?.daylight?.let { hm(it) } ?: "–") + (delta?.let { " (${if (it >= 0) "+" else "−"}${Math.abs(it)} min)" } ?: ""),
            )
            d?.uv?.let { InfoLine("🕶️", "UV max", String.format(Locale.FRENCH, "%.0f", it)) }
        }
        NeoCard(Modifier.weight(1f)) {
            Text("Lune", color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            Gap(6.dp)
            val t = (w.days.getOrNull(day)?.t ?: System.currentTimeMillis()) + 12 * 3_600_000L
            val (emoji, name) = moonPhase(t)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(emoji, fontSize = 55.sp)
                HSpacer(12.dp)
                Column {
                    Text(name, color = Neo.ink, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold)
                    Text("Éclairée à ${Math.round(moonLight(t) * 100)} %", color = Neo.ink2, fontSize = 17.sp)
                }
            }
            Gap(8.dp)
            InfoLine("🌕", "Pleine lune", fmt("EEE d MMM", nextPhase(t, 0.5)))
            InfoLine("🌑", "Nouvelle lune", fmt("EEE d MMM", nextPhase(t, 0.0)))
        }
    }

    // ----- Heure par heure (jour choisi) -----
    val sel = w.days.getOrNull(day)
    SectionTitle(if (day == 0) "Heure par heure · les prochaines heures" else "Heure par heure · ${sel?.let { fmt("EEEE d MMMM", it.t) } ?: ""}")
    val key = sel?.let { dayKey(it.t) }
    val nowMs = System.currentTimeMillis() - 3_600_000L
    // Aujourd'hui : les 24 prochaines heures (une sur deux), même après minuit ; un autre jour : ses heures.
    val hours = (if (day == 0) w.hours.filter { it.t >= nowMs }.take(24) else w.hours.filter { dayKey(it.t) == key })
        .let { list -> if (list.size > 13) list.filterIndexed { i, _ -> i % 2 == 0 } else list }
        .take(13)
    NeoCard(Modifier.fillMaxWidth().weight(0.8f), padding = 8.dp) {
        if (hours.isEmpty()) {
            Text("Pas de détail heure par heure pour ce jour.", color = Neo.ink2, fontSize = 18.sp)
        } else {
            Row(Modifier.fillMaxSize(), verticalAlignment = Alignment.CenterVertically) {
                hours.forEach { x ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.SpaceEvenly, modifier = Modifier.weight(1f).fillMaxHeight()) {
                        Text(fmt("HH'h'", x.t), color = Neo.ink2, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                        Text(weatherEmoji(x.code, x.isDay), fontSize = 26.sp)
                        Row(verticalAlignment = Alignment.Bottom) {
                            Text(deg(x.temp), color = thermal(x.temp), fontSize = 21.sp, fontWeight = FontWeight.ExtraBold)
                            x.rainProb?.takeIf { it >= 10 }?.let { Text(" 💧$it %", color = Neo.glacier, fontSize = 14.sp) }
                        }
                    }
                }
            }
        }
    }

    // ----- 16 jours -----
    SectionTitle("${w.days.size} jours")
    val lo = w.days.minOfOrNull { it.tmin } ?: 0.0
    val hi = w.days.maxOfOrNull { it.tmax } ?: 1.0
    FillGrid(w.days.withIndex().toList(), columns = 8, modifier = Modifier.fillMaxWidth().weight(2.05f), gap = 10.dp) { iv: IndexedValue<WxDay>, m: Modifier ->
        val (i, d) = iv
        DayCard(d, i, selected = i == day, lo = lo, hi = hi, modifier = m) { day = i }
    }
    Gap(6.dp)
    Text(
        "Au-delà de 7 jours, les prévisions sont des tendances : à prendre avec des pincettes.",
        color = Neo.ink3, fontSize = 16.sp,
    )
}

@Composable
private fun InfoLine(emoji: String, label: String, value: String) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 2.dp)) {
        Text(emoji, fontSize = 20.sp, modifier = Modifier.width(30.dp))
        Text(label, color = Neo.ink2, fontSize = 18.sp, modifier = Modifier.weight(1f))
        Text(value, color = Neo.ink, fontSize = 19.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun DayCard(d: WxDay, i: Int, selected: Boolean, lo: Double, hi: Double, modifier: Modifier, onClick: () -> Unit) {
    val far = i >= 7
    TvFocusBox(
        onClick = onClick, modifier = modifier, selected = selected,
        base = if (far) Neo.panel.copy(alpha = 0.7f) else Neo.panel, selectedColor = Neo.panel2,
        border = if (selected) Neo.ember else Neo.line, scaleOnFocus = 1.06f,
    ) {
        Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.SpaceEvenly, modifier = Modifier.fillMaxSize().padding(vertical = 4.dp, horizontal = 6.dp)) {
            Text(dayName(d, i), color = if (selected) Neo.ember else Neo.ink2, fontSize = 16.sp, fontWeight = FontWeight.Bold, maxLines = 1)
            Text(weatherEmoji(d.code), fontSize = 34.sp)
            Row(verticalAlignment = Alignment.Bottom) {
                Text(deg(d.tmax), color = thermal(d.tmax), fontSize = 22.sp, fontWeight = FontWeight.ExtraBold)
                Spacer(Modifier.width(6.dp))
                Text(deg(d.tmin), color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold)
            }
            Gap(4.dp)
            // Barre min → max sur l'échelle des 16 jours
            val span = (hi - lo).coerceAtLeast(1.0)
            Box(
                Modifier
                    .fillMaxWidth()
                    .height(5.dp)
                    .clip(RoundedCornerShape(3.dp))
                    .background(Neo.line),
            ) {
                val start = ((d.tmin - lo) / span).toFloat().coerceIn(0f, 1f)
                val end = ((d.tmax - lo) / span).toFloat().coerceIn(start, 1f)
                Row(Modifier.fillMaxWidth()) {
                    if (start > 0f) Spacer(Modifier.weight(start))
                    Box(
                        Modifier
                            .weight((end - start).coerceAtLeast(0.04f))
                            .height(5.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(Brush.horizontalGradient(listOf(thermal(d.tmin), thermal(d.tmax)))),
                    )
                    if (end < 1f) Spacer(Modifier.weight(1f - end))
                }
            }
            Gap(4.dp)
            Text(
                when {
                    d.rain >= 0.5 -> "💧 ${String.format(Locale.FRENCH, "%.0f", d.rain)} mm"
                    (d.rainProb ?: 0) >= 30 -> "💧 ${d.rainProb} %"
                    else -> " "
                },
                color = Neo.glacier, fontSize = 14.sp, textAlign = TextAlign.Center,
            )
        }
    }
}

/** Météo du moment en une ligne, pour l'accueil de la box : « La Grange · Couvert · 12° ». */
fun weatherLine(home: HomeData?): String? {
    if (home == null || (home.outside == null && home.outsideCode == null)) return null
    val code = home.outsideCode ?: home.todayCode
    return listOfNotNull(home.site, code?.let { weatherLabel(it) }, home.outside?.let { deg(it) }).joinToString(" · ")
}
