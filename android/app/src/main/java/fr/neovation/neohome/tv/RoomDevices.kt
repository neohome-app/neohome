package fr.neovation.neohome.tv

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.ui.graphics.drawscope.clipRect
import kotlin.math.abs
import android.util.Log
import android.view.KeyEvent
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import java.util.Locale
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin

/*
 * Page d'une pièce, dans l'ordre du site : « Actionneurs » (prises, puis les autres appareils),
 * « Chauffage » (consigne de la pièce, sonde, une carte par tête), puis « Planning ».
 * Un bloc vide n'est pas affiché : le suivant remonte.
 *
 * Sur la télé, tout tient sur un seul écran, sans défilement ni pages : les blocs se rangent en 1 à 3 lignes
 * et l'ensemble est mis à l'échelle de la place disponible ; les cartes d'une ligne ont la même hauteur.
 * Tout vient du Pi : GET /api/heating (régulation) et GET /api/devices (prises, piles, consignes des têtes).
 */

/** Une carte d'une page de pièce : sa largeur (en colonnes) et son dessin. */
class PageCard(val key: String, val units: Float = 1f, val draw: @Composable (Modifier) -> Unit)

/** Largeur et hauteur « naturelles » d'une carte (en dp), avant mise à l'échelle pour tenir sur l'écran. */
private const val UNIT_W = 230f
private const val CARD_H = 480f
/** Hauteur de la bande du planning, en bas (préréglages et choix du planning). */
private const val BAND_H = 150f

/** Titre d'un bloc (« Actionneurs »…) et l'espace dessous. */
private const val TITLE_H = 34f

/** Une ligne n'est jamais remplie avec moins de 3 colonnes (pas une prise étirée sur toute la télé). */
private const val MIN_UNITS = 3f

private const val OTHERS_PER_CARD = 6

private val CARD_GAP = 16.dp

/** « 19,7 » */
private fun num1(d: Double?): String = if (d == null) "–" else String.format(Locale.FRENCH, "%.1f", d)

/** Au plus `max` décimales, sans zéros inutiles : 1,5 ; 12 ; 0,35. */
private fun dec(v: Double, max: Int): String =
    String.format(Locale.FRENCH, "%.${max}f", v).let { if (max > 0) it.trimEnd('0').trimEnd(',') else it }

private const val BATTERY_ALERT = 20.0

private typealias Block = Pair<String, List<PageCard>>

private fun unitsOf(b: Block): Float = b.second.sumOf { it.units.toDouble() }.toFloat()

/** Les blocs rangés en lignes (dans l'ordre), et l'échelle qui fait tout tenir sur l'écran. */
private class Layout(val rows: List<List<Block>>, val scale: Float)

/**
 * Tout sur un seul écran : on essaie 1, 2 ou 3 lignes de blocs (toujours dans l'ordre Actionneurs,
 * Chauffage, Planning) et on garde la disposition qui permet les cartes les plus grandes.
 * L'échelle s'applique à tout (textes, cadrans, marges) : rien ne déborde, rien ne défile.
 */
private fun layoutFor(blocks: List<Block>, availW: Float, availH: Float, bandH: Float): Layout {
    val gap = CARD_GAP.value
    fun scaleOf(rows: List<List<Block>>): Float {
        val w = rows.maxOf { row ->
            val units = maxOf(MIN_UNITS, row.sumOf { unitsOf(it).toDouble() }.toFloat())
            val cards = row.sumOf { it.second.size }
            units * UNIT_W + (cards - 1).coerceAtLeast(0) * gap + (row.size - 1) * gap
        }
        val h = rows.size * (TITLE_H + CARD_H) + (rows.size - 1) * gap + (if (bandH > 0f) bandH + gap else 0f)
        return minOf(1f, availW / w, availH / h)
    }
    if (blocks.isEmpty()) return Layout(emptyList(), minOf(1f, availH / bandH))
    val candidates = ArrayList<List<List<Block>>>()
    candidates.add(listOf(blocks))
    for (i in 1 until blocks.size) {
        candidates.add(listOf(blocks.subList(0, i), blocks.subList(i, blocks.size)))
        for (j in i + 1 until blocks.size) {
            candidates.add(listOf(blocks.subList(0, i), blocks.subList(i, j), blocks.subList(j, blocks.size)))
        }
    }
    // La plus grande échelle ; à échelle presque égale, les lignes les plus équilibrées (moins de vide).
    fun widest(rows: List<List<Block>>): Float = rows.maxOf { row -> row.sumOf { unitsOf(it).toDouble() }.toFloat() }
    val top = candidates.maxOf { scaleOf(it) }
    val best = candidates.filter { scaleOf(it) >= top - 0.03f }.minBy { widest(it) }
    return Layout(best, scaleOf(best))
}

@Composable
fun ColumnScope.RoomPages(
    roomId: String,
    heating: RoomHeating?,
    heatCards: List<PageCard>,
    planningBand: (@Composable (Modifier) -> Unit)?,
    act: (String?, suspend () -> Unit) -> Unit,
) {
    val api = NeoApi.get(LocalContext.current)
    // Tous les appareils (la sonde de la pièce peut être rangée ailleurs), ceux de la pièce à part.
    var all by remember(roomId) { mutableStateOf<List<DeviceInfo>?>(null) }
    var loaded by remember(roomId) { mutableStateOf(false) }
    val devices = all.orEmpty().filter { it.room == roomId }
    val hasPlugs = devices.any { it.isPlug }
    // Un volet qui bouge : on relit souvent, sa position suit en direct.
    val coverMoving = devices.any { it.isCover && it.coverMoving }

    suspend fun reload() {
        try {
            all = api.devices()
        } catch (_: Exception) {
        }
        loaded = true
    }

    // Les prises en direct (toutes les 5 s) ; sans prise, les piles et les consignes des têtes suffisent toutes les 30 s.
    LaunchedEffect(roomId, hasPlugs, coverMoving) {
        while (true) {
            reload()
            delay(if (coverMoving) 2_000L else if (hasPlugs) 5_000L else 30_000L)
        }
    }

    val cal = heating?.calibration
    val byId = all.orEmpty().associateBy { it.id }
    // Têtes : celles que voit la régulation, sinon les têtes rangées dans la pièce.
    val valves: List<Pair<PilotValve?, DeviceInfo?>> =
        cal?.valves?.filter { it.skipped != "kind" }?.map { it to byId[it.deviceId] }
            ?: devices.filter { it.kind == "trv" || it.kind == "thermostat" }.map { null to it }
    val refId = cal?.sensorId
    val sensor = refId?.let { byId[it] }
    val wanted = cal?.wanted ?: heating?.target?.setpoint
    val plugs = devices.filter { it.isPlug }
    // La sonde de la pièce a sa carte avec les radiateurs : pas une deuxième fois dans les autres appareils.
    // (Pas de caméra sur la box.)
    val covers = devices.filter { it.isCover }
    val lights = devices.filter { it.isLight }
    // Une sonde de température seule (pièce sans régulation, ou autre que celle de la régulation) a sa carte.
    val climate = devices.filter { it.kind == "sensor" && it.temperature != null && it.id != refId && !(cal != null && cal.hasSensor) }
    val others = devices.filter {
        it.kind != "trv" && it.kind != "thermostat" && it.kind != "camera" && !it.isPlug && !it.isCover && !it.isLight &&
            it.id != refId && climate.none { c -> c.id == it.id }
    }

    val actuators = buildList<PageCard> {
        lights.forEach { d ->
            val units = if (d.colorControl) 1.5f else if (d.kelvinMin != null) 1.25f else 1f
            add(PageCard("light:${d.id}", units) { m -> LightCard(d, m, act) { reload() } })
        }
        plugs.forEach { d -> add(PageCard("plug:${d.id}") { m -> PlugCard(d, m, act) { reload() } }) }
        covers.forEach { d -> add(PageCard("cover:${d.id}") { m -> CoverCard(d, m, act) { reload() } }) }
        others.chunked(OTHERS_PER_CARD).forEachIndexed { i, chunk -> add(PageCard("others:$i") { m -> OthersCard(chunk, m) }) }
    }
    val heat = buildList<PageCard> {
        addAll(heatCards)
        if (cal != null && cal.hasSensor) add(PageCard("sensor") { m -> SensorCard(cal, sensor, m) })
        climate.forEach { d -> add(PageCard("climate:${d.id}") { m -> ClimateCard(d, m) }) }
        valves.forEach { (v, d) ->
            add(PageCard("valve:${v?.deviceId ?: d?.id}") { m -> ValveCard(v, d, cal, wanted, m) })
        }
    }
    val blocks = listOf("Actionneurs" to actuators, "Chauffage" to heat).filter { it.second.isNotEmpty() }

    if (!loaded && actuators.isEmpty()) {
        Text("Chargement…", color = Neo.ink2, fontSize = 23.sp)
        return
    }
    if (blocks.isEmpty() && planningBand == null) {
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            Text("Rien à piloter dans cette pièce.", color = Neo.ink2, fontSize = 26.sp)
        }
        return
    }

    // Un seul écran : les blocs en 1 à 3 lignes, tout mis à l'échelle de la place disponible.
    BoxWithConstraints(Modifier.fillMaxWidth().weight(1f)) {
        val bandH = if (planningBand != null) BAND_H else 0f
        val lay = layoutFor(blocks, maxWidth.value, maxHeight.value, bandH)
        val base = LocalDensity.current
        CompositionLocalProvider(LocalDensity provides Density(base.density * lay.scale, base.fontScale)) {
            Column(Modifier.fillMaxSize(), verticalArrangement = Arrangement.spacedBy(CARD_GAP)) {
                lay.rows.forEach { row ->
                    Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(CARD_GAP)) {
                        val used = row.sumOf { unitsOf(it).toDouble() }.toFloat()
                        row.forEach { (title, cards) ->
                            Column(Modifier.weight(unitsOf(title to cards)).fillMaxHeight()) {
                                Text(title, color = Neo.ink2, fontSize = 21.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
                                Gap(8.dp)
                                Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(CARD_GAP)) {
                                    cards.forEach { c ->
                                        key(c.key) { c.draw(Modifier.weight(c.units).fillMaxHeight()) }
                                    }
                                }
                            }
                        }
                        if (used < MIN_UNITS) Spacer(Modifier.weight(MIN_UNITS - used))
                    }
                }
                planningBand?.invoke(Modifier.fillMaxWidth().height(BAND_H.dp))
            }
        }
    }
}

/* ---------------- Petits éléments ---------------- */

@Composable
private fun Chip(text: String, color: Color = Neo.ink2, icon: androidx.compose.ui.graphics.vector.ImageVector? = null) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(Neo.panel2).padding(horizontal = 12.dp, vertical = 6.dp),
    ) {
        if (icon != null) {
            NeoIcon(icon, color, 18.dp)
            Spacer(Modifier.width(5.dp))
        }
        Text(text, color = color, fontSize = 18.sp, fontWeight = FontWeight.Bold)
    }
}

@Composable
private fun Pill(text: String, color: Color) {
    Text(
        text, color = color, fontSize = 18.sp, fontWeight = FontWeight.ExtraBold,
        modifier = Modifier.clip(RoundedCornerShape(10.dp)).background(color.copy(alpha = 0.16f)).padding(horizontal = 14.dp, vertical = 7.dp),
    )
}

@Composable
private fun BatteryChip(pct: Double, label: String = "Pile") {
    val low = pct < BATTERY_ALERT
    Chip("$label ${pct.toInt()} %", if (low) Neo.alert else Neo.ink2)
}

@Composable
private fun WarnLine(text: String) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        NeoIcon(NeoIcons.Warning, Neo.amber, 20.dp)
        Spacer(Modifier.width(8.dp))
        Text(text, color = Neo.amber, fontSize = 18.sp, fontWeight = FontWeight.SemiBold)
    }
}

/* ---------------- Prises ---------------- */

/** Couleur de l'anneau, comme la Fibaro Wall Plug : bleu au repos, vert, jaune, orange, rouge, violet à pleine charge. */
private val RING = listOf(
    0.0 to Triple(70, 130, 230),
    100.0 to Triple(40, 170, 200),
    200.0 to Triple(60, 190, 90),
    400.0 to Triple(230, 200, 40),
    1000.0 to Triple(245, 140, 40),
    1800.0 to Triple(225, 50, 50),
    2500.0 to Triple(140, 60, 200),
)

private fun ringColor(w: Double): Color {
    var i = 0
    while (i < RING.size - 2 && w > RING[i + 1].first) i++
    val (w0, c0) = RING[i]
    val (w1, c1) = RING[i + 1]
    val k = ((w - w0) / (w1 - w0)).coerceIn(0.0, 1.0)
    fun mix(a: Int, b: Int) = (a + (b - a) * k).roundToInt()
    return Color(mix(c0.first, c1.first), mix(c0.second, c1.second), mix(c0.third, c1.third))
}

/** 2 300 W → « 2,3 » (kW) ; 4,2 W → « 4,2 » ; 125,4 W → « 125 ». */
private fun fmtW(w: Double): String = when {
    w >= 1000 -> dec(w / 1000, 2)
    w < 10 -> dec(w, 1)
    else -> Math.round(w).toString()
}

/**
 * Prise connectée, en carte comme un radiateur : la prise dessinée (anneau couleur de la consommation),
 * la puissance en direct, allumée / coupée, le compteur, et ON / OFF à la télécommande.
 * Couper demande une confirmation seulement pour un appareil critique (la chaudière).
 */
@Composable
private fun PlugCard(
    d: DeviceInfo,
    modifier: Modifier,
    act: (String?, suspend () -> Unit) -> Unit,
    reload: suspend () -> Unit,
) {
    val api = NeoApi.get(LocalContext.current)
    val watts = d.powerW
    val on = d.on
    val live = on != false && watts != null
    val ring = if (on != false && watts != null) ringColor(watts) else Neo.line2
    var confirmOff by remember(d.id) { mutableStateOf(false) }
    var asked by remember(d.id) { mutableStateOf(false) }
    val confirmFocus = remember { FocusRequester() }
    val offFocus = remember { FocusRequester() }
    // Le focus suit les boutons qui apparaissent : « Confirmer », puis de nouveau OFF.
    LaunchedEffect(confirmOff) {
        try {
            if (confirmOff) confirmFocus.requestFocus() else if (asked) offFocus.requestFocus()
        } catch (_: Exception) {
        }
    }

    fun power(v: Boolean) {
        Log.i("NeoPlug", "power ${d.id} -> $v")
        confirmOff = false
        act(if (v) "${d.name} allumée" else "${d.name} coupée") {
            api.power(d.id, v)
            reload()
        }
    }

    NeoCard(modifier, tint = if (live) ring.copy(alpha = 0.45f) else null) {
        Text(d.name, color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Gap(10.dp)
        // La prise prend toute la place libre de la carte.
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            Socket(live, ring)
        }
        Gap(10.dp)
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Row(verticalAlignment = Alignment.Bottom) {
                Text(
                    if (watts != null) fmtW(watts) else "–",
                    color = if (on == false) Neo.ink3 else Neo.ink, fontSize = 64.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1,
                )
                Text(
                    if (watts != null && watts >= 1000) " kW" else " W",
                    color = Neo.ink2, fontSize = 26.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(bottom = 10.dp),
                )
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(10.dp).clip(CircleShape).background(if (live) Neo.moss else Neo.ink3))
                Spacer(Modifier.width(8.dp))
                Text("consommation en direct", color = Neo.ink3, fontSize = 17.sp)
            }
            Gap(10.dp)
            Pill(
                when (on) {
                    null -> "État inconnu"
                    true -> "Allumée"
                    false -> "Coupée"
                },
                if (on == false) Neo.ink3 else Neo.amber,
            )
        }
        Gap(12.dp)
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Neo.panel2).padding(horizontal = 14.dp, vertical = 10.dp),
        ) {
            Text("Compteur", color = Neo.ink3, fontSize = 18.sp, modifier = Modifier.weight(1f))
            Text(d.energyKWh?.let { "${dec(it, 2)} kWh" } ?: "–", color = Neo.ink, fontSize = 21.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        }
        Gap(12.dp)
        if (!confirmOff) {
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PowerButton("ON", on == true, Neo.moss, Modifier.weight(1f)) { power(true) }
                PowerButton("OFF", on == false, Neo.alert, Modifier.weight(1f).focusRequester(offFocus)) {
                    if (d.critical) {
                        asked = true
                        confirmOff = true
                    } else {
                        power(false)
                    }
                }
            }
        } else {
            Text(
                "Couper l'alimentation de ${d.name} ?", color = Neo.ink, fontSize = 19.sp, fontWeight = FontWeight.SemiBold,
                textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
            )
            Gap(8.dp)
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                PowerButton("Confirmer", true, Neo.alert, Modifier.weight(1f).focusRequester(confirmFocus), icon = false) { power(false) }
                PowerButton("Annuler", false, Neo.ink2, Modifier.weight(1f), icon = false) { confirmOff = false }
            }
        }
    }
}

@Composable
private fun PowerButton(text: String, active: Boolean, color: Color, modifier: Modifier, icon: Boolean = true, onClick: () -> Unit) {
    TvFocusBox(
        onClick = onClick, modifier = modifier.okKey(text, onClick).height(60.dp),
        base = if (active) color else Neo.panel2, border = if (active) color else Neo.line2, scaleOnFocus = 1.06f,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon) {
                NeoIcon(NeoIcons.Power, if (active) Color.White else Neo.ink2, 24.dp)
                Spacer(Modifier.width(8.dp))
            }
            Text(text, color = if (active) Color.White else Neo.ink, fontSize = 22.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
        }
    }
}

/**
 * OK de la télécommande traité ici, au relâchement, plutôt que par clickable : sur la box, l'appui sur ON / OFF
 * d'une prise ne déclenchait plus rien (20/11). Les deux évènements sont consommés, pour ne jamais agir deux fois.
 */
private fun Modifier.okKey(tag: String, onClick: () -> Unit): Modifier = onPreviewKeyEvent { e ->
    val k = e.nativeKeyEvent
    val ok = k.keyCode == KeyEvent.KEYCODE_DPAD_CENTER || k.keyCode == KeyEvent.KEYCODE_ENTER || k.keyCode == KeyEvent.KEYCODE_NUMPAD_ENTER
    if (!ok) return@onPreviewKeyEvent false
    Log.i("NeoPlug", "OK sur $tag (action ${k.action})")
    if (k.action == KeyEvent.ACTION_UP) onClick()
    true
}

/** La prise dessinée (repère 200 × 200, comme le SVG du site) : boîtier blanc, anneau lumineux, alvéoles, broche de terre. */
@Composable
private fun Socket(live: Boolean, ring: Color) {
    Canvas(Modifier.fillMaxSize()) {
        val s = size.minDimension / 200f
        translate(left = (size.width - 200f * s) / 2f, top = (size.height - 200f * s) / 2f) {
            scale(scaleX = s, scaleY = s, pivot = Offset.Zero) {
                val c = Offset(100f, 100f)
                drawCircle(
                    brush = Brush.radialGradient(listOf(Color.White, Color(0xFFD9DEE5)), center = Offset(82f, 72f), radius = 138f),
                    radius = 92f, center = c,
                )
                drawCircle(color = Color(0xFFC3CAD3), radius = 92f, center = c, style = Stroke(width = 2f))
                // Halo de l'anneau quand la prise consomme
                if (live) drawCircle(color = ring.copy(alpha = 0.3f), radius = 74f, center = c, style = Stroke(width = 22f))
                drawCircle(color = ring, radius = 74f, center = c, style = Stroke(width = 9f))
                drawCircle(
                    brush = Brush.radialGradient(listOf(Color(0xFFFBFCFD), Color(0xFFE6EAEF)), center = Offset(93f, 87f), radius = 92f),
                    radius = 66f, center = c,
                )
                drawCircle(color = Color(0xFFCFD5DC), radius = 66f, center = c, style = Stroke(width = 1.5f))
                // Broche de terre
                drawCircle(color = Color(0xFFCFD4DA), radius = 8.5f, center = Offset(100f, 52f))
                drawCircle(color = Color(0xFF9AA3AD), radius = 8.5f, center = Offset(100f, 52f), style = Stroke(width = 1.5f))
                drawCircle(color = Color.White.copy(alpha = 0.8f), radius = 3f, center = Offset(97f, 49f))
                // Alvéoles
                drawCircle(color = Color(0xFF1D232B), radius = 11f, center = Offset(72f, 104f))
                drawCircle(color = Color(0xFF1D232B), radius = 11f, center = Offset(128f, 104f))
            }
        }
    }
}

/* ---------------- Volets ---------------- */

/**
 * Volet roulant, en carte comme une prise : le volet dessiné à sa vraie position (son tablier glisse vers la
 * destination d'un ordre, à vitesse réelle), l'ouverture en grand, et Monter / Stop / Descendre à la télécommande.
 */
@Composable
private fun CoverCard(
    d: DeviceInfo,
    modifier: Modifier,
    act: (String?, suspend () -> Unit) -> Unit,
    reload: suspend () -> Unit,
) {
    val api = NeoApi.get(LocalContext.current)
    val p = d.position?.roundToInt()?.coerceIn(0, 100)
    val moving = d.coverMoving

    fun send(label: String, position: Int?) {
        Log.i("NeoCover", "cover ${d.id} -> ${position ?: "stop"}")
        act(label) {
            api.cover(d.id, position)
            reload()
        }
    }

    NeoCard(modifier, tint = if (p != null && p <= 5) Neo.glacier.copy(alpha = 0.35f) else null) {
        Text(d.name, color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Gap(10.dp)
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            Shutter(d, Modifier.fillMaxSize())
        }
        Gap(10.dp)
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                when (p) {
                    null -> "–"
                    0 -> "Fermé"
                    100 -> "Ouvert"
                    else -> "$p %"
                },
                color = Neo.ink, fontSize = 52.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1,
            )
            // Le dessin montre s'il monte ou descend ; à l'arrêt, une phrase dit où il en est.
            if (!moving) {
                Gap(6.dp)
                Pill(
                    when (p) {
                        null -> "Position inconnue"
                        0 -> "Volet baissé"
                        100 -> "Volet levé"
                        else -> "Entrouvert"
                    },
                    Neo.ink2,
                )
            }
        }
        Gap(12.dp)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            CoverKey(NeoIcons.Up, "Monter", Modifier.weight(1f)) { send("${d.name} : montée", 100) }
            if (d.coverStop) CoverKey(NeoIcons.Stop, "Stop", Modifier.weight(1f)) { send("${d.name} arrêté", null) }
            CoverKey(NeoIcons.Down, "Descendre", Modifier.weight(1f)) { send("${d.name} : descente", 0) }
        }
    }
}

/* ---------------- Lumière ---------------- */

/**
 * Une lampe, dans le style des têtes : un cadran en fer à cheval qui montre la luminosité (ambre quand elle
 * est allumée), le pourcentage au centre, et une seule rangée de touches : − · marche/arrêt · +.
 * Tout se joue aux flèches et à OK.
 */
@Composable
private fun LightCard(
    d: DeviceInfo,
    modifier: Modifier,
    act: (String?, suspend () -> Unit) -> Unit,
    reload: suspend () -> Unit,
) {
    val api = NeoApi.get(LocalContext.current)
    val on = d.on
    // Dernier niveau demandé, affiché tout de suite (la lampe répond en une ou deux secondes).
    var asked by remember(d.id) { mutableStateOf<Int?>(null) }
    val level = (asked ?: d.brightness?.roundToInt())?.coerceIn(1, 100)
    LaunchedEffect(d.brightness) { if (d.brightness != null && asked != null && Math.abs(d.brightness - asked!!) < 2) asked = null }

    fun power(v: Boolean) {
        Log.i("NeoLight", "power ${d.id} -> $v")
        act(if (v) "${d.name} allumée" else "${d.name} éteinte") {
            if (d.lightControl) api.light(d.id, on = v) else api.power(d.id, v)
            reload()
        }
    }

    fun dim(step: Int) {
        val from = if (on == true) level ?: 100 else 0
        val next = (from + step).coerceIn(10, 100)
        asked = next
        Log.i("NeoLight", "brightness ${d.id} -> $next")
        act("${d.name} : $next %") {
            api.light(d.id, on = true, brightness = next)
            reload()
        }
    }

    // Teinte demandée à l'instant (affichée sans attendre la lampe), sinon celle qu'elle annonce.
    var askedTint by remember(d.id) { mutableStateOf<Pair<Int?, String?>?>(null) }
    val kelvin = askedTint?.first ?: if (askedTint == null) d.colorTemp?.roundToInt() else null
    val colorHex = askedTint?.second ?: if (askedTint == null) d.color else null
    val mode = when {
        askedTint?.second != null -> "color"
        askedTint?.first != null -> "white"
        d.lightMode == "color" || d.lightMode == "white" -> d.lightMode
        kelvin != null -> "white"
        colorHex != null -> "color"
        else -> null
    }
    val tint = when {
        mode == "color" && colorHex != null -> hexColor(colorHex)
        mode == "white" && kelvin != null -> kelvinColor(kelvin)
        else -> Neo.amber
    }
    LaunchedEffect(d.colorTemp, d.color) { askedTint = null }

    fun white(k: Int) {
        askedTint = k to null
        act("${d.name} : blanc ${whiteName(k).lowercase()}") {
            api.light(d.id, on = true, kelvin = k)
            reload()
        }
    }

    fun paint(hex: String, label: String) {
        askedTint = null to hex
        act("${d.name} : ${label.lowercase()}") {
            api.light(d.id, on = true, color = hex)
            reload()
        }
    }

    val whites = whitesFor(d.kelvinMin, d.kelvinMax)
    val lit = on == true
    NeoCard(modifier, tint = if (lit) tint.copy(alpha = 0.55f) else null) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)).background(if (lit) tint.copy(alpha = 0.22f) else Neo.panel2),
                contentAlignment = Alignment.Center,
            ) { NeoIcon(NeoIcons.Sun, if (lit) tint else Neo.ink3, 30.dp) }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(d.name, color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Text(
                    when (on) {
                        true -> "Allumée"
                        false -> "Éteinte"
                        null -> "État inconnu"
                    },
                    color = if (lit) tint else Neo.ink3, fontSize = 17.sp, fontWeight = FontWeight.SemiBold,
                )
            }
        }
        Gap(10.dp)
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            LightDial(lit, if (d.lightDim) level else null, tint)
        }
        if (whites.isNotEmpty()) {
            Gap(12.dp)
            Swatches(whites.map { (k, label) -> kelvinColor(k) to label }, selected = if (lit && mode == "white" && kelvin != null) whites.indexOfFirst { Math.abs(it.first - kelvin) < 150 } else -1) { i ->
                white(whites[i].first)
            }
        }
        if (d.colorControl) {
            Gap(10.dp)
            val sel = if (lit && mode == "color" && colorHex != null) PALETTE.indexOfFirst { it.first.equals(colorHex, ignoreCase = true) } else -1
            Swatches(PALETTE.map { hexColor(it.first) to it.second }, selected = sel) { i -> paint(PALETTE[i].first, PALETTE[i].second) }
        }
        Gap(12.dp)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (d.lightDim) CoverKey(NeoIcons.Minus, "Moins", Modifier.weight(1f)) { dim(-10) }
            TvFocusBox(
                onClick = { power(on != true) },
                modifier = Modifier.weight(if (d.lightDim) 1.3f else 1f).okKey("Marche/arrêt") { power(on != true) }.height(60.dp),
                base = if (lit) Neo.amber else Neo.panel2, border = if (lit) Neo.amber else Neo.line2, scaleOnFocus = 1.06f,
            ) {
                NeoIcon(NeoIcons.Power, if (lit) Color.White else Neo.ink, 30.dp)
            }
            if (d.lightDim) CoverKey(NeoIcons.Plus, "Plus", Modifier.weight(1f)) { dim(10) }
        }
    }
}

/** Cadran en fer à cheval (comme les têtes) : la luminosité en ambre, le pourcentage au centre. */
@Composable
private fun LightDial(lit: Boolean, level: Int?, tint: Color) {
    val start = 135f
    val sweep = 270f
    val frac = if (!lit) 0f else (level ?: 100) / 100f
    Box(Modifier.aspectRatio(1f, matchHeightConstraintsFirst = true), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = (size.minDimension * 0.07f).coerceIn(12.dp.toPx(), 22.dp.toPx())
            val inset = stroke / 2 + 4.dp.toPx()
            val arcSize = Size(size.width - inset * 2, size.height - inset * 2)
            val topLeft = Offset(inset, inset)
            if (lit) {
                drawCircle(
                    Brush.radialGradient(listOf(tint.copy(alpha = 0.10f + 0.25f * frac), Color.Transparent)),
                    radius = arcSize.width / 2,
                )
            }
            drawArc(Neo.line, start, sweep, false, topLeft, arcSize, style = Stroke(stroke, cap = StrokeCap.Round))
            if (lit && frac > 0f) {
                drawArc(tint, start, sweep * frac, false, topLeft, arcSize, style = Stroke(stroke, cap = StrokeCap.Round))
                val a = Math.toRadians((start + sweep * frac).toDouble())
                val r = arcSize.width / 2
                val c = Offset(size.width / 2 + (r * cos(a)).toFloat(), size.height / 2 + (r * sin(a)).toFloat())
                drawCircle(Neo.ink, radius = 12.dp.toPx(), center = c)
                drawCircle(tint, radius = 8.dp.toPx(), center = c)
            }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(
                when {
                    !lit -> "Off"
                    level != null -> "$level"
                    else -> "On"
                },
                color = if (lit) Neo.ink else Neo.ink3, fontSize = 58.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1,
            )
            if (lit && level != null) Text("%", color = Neo.ink2, fontSize = 20.sp)
        }
    }
}

/** Les blancs proposés (comme le site), du plus chaud au plus froid. */
private val WHITES = listOf(2200 to "Bougie", 2700 to "Chaud", 3400 to "Doux", 4200 to "Neutre", 5200 to "Jour", 6500 to "Froid")

/** La palette du site : des couleurs franches que les ampoules rendent bien. */
private val PALETTE = listOf(
    "#ff0000" to "Rouge", "#ff7a00" to "Orange", "#ffd000" to "Jaune", "#00c853" to "Vert",
    "#00c8ff" to "Turquoise", "#0050ff" to "Bleu", "#8a2be2" to "Violet", "#ff2d95" to "Rose",
)

private fun whiteName(k: Int): String = WHITES.minBy { Math.abs(it.first - k) }.second

/** Blancs réglables sur cette lampe : ceux de la liste dans sa plage, plus ses bornes si elles en sont loin (comme le site). */
private fun whitesFor(min: Int?, max: Int?): List<Pair<Int, String>> {
    if (min == null || max == null) return emptyList()
    val inside = WHITES.filter { it.first in min..max }.toMutableList()
    if (inside.none { it.first == min } && (inside.firstOrNull()?.first ?: Int.MAX_VALUE) - min > 300) inside.add(0, min to whiteName(min))
    if (inside.none { it.first == max } && max - (inside.lastOrNull()?.first ?: Int.MIN_VALUE) > 300) inside.add(max to whiteName(max))
    return inside
}

private fun hexColor(hex: String): Color = try {
    Color(android.graphics.Color.parseColor(hex))
} catch (_: Exception) {
    Neo.amber
}

/** Teinte d'écran d'un blanc (corps noir adouci vers le blanc), même formule que le site. */
private fun kelvinColor(kelvin: Int): Color {
    val t = kelvin.coerceIn(1000, 40000) / 100.0
    fun soft(v: Double) = (255 - (255 - v.coerceIn(0.0, 255.0)) * 0.55).roundToInt()
    val r = if (t <= 66) 255.0 else 329.698727446 * Math.pow(t - 60, -0.1332047592)
    val g = if (t <= 66) 99.4708025861 * Math.log(t) - 161.1195681661 else 288.1221695283 * Math.pow(t - 60, -0.0755148492)
    val b = if (t >= 66) 255.0 else if (t <= 19) 0.0 else 138.5177312231 * Math.log(t - 10) - 305.0447927307
    return Color(soft(r), soft(g), soft(b))
}

/** Une rangée de pastilles rondes, choisies aux flèches et à OK ; la pastille en cours est cerclée. */
@Composable
private fun Swatches(items: List<Pair<Color, String>>, selected: Int, onPick: (Int) -> Unit) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        items.forEachIndexed { i, (c, label) ->
            Box(Modifier.weight(1f).aspectRatio(1f), contentAlignment = Alignment.Center) {
                TvFocusBox(
                    onClick = { onPick(i) },
                    modifier = Modifier.fillMaxSize(0.86f).okKey(label) { onPick(i) },
                    shape = CircleShape, base = c, border = if (i == selected) Color.White else Color.Transparent, scaleOnFocus = 1.18f,
                ) {
                    if (i == selected) Box(Modifier.size(8.dp).clip(CircleShape).background(Color(0xFF10151C).copy(alpha = 0.6f)))
                }
            }
        }
    }
}

/* ---------------- Sonde seule (pièce sans régulation) ---------------- */

/** Une sonde de température rangée dans la pièce, quand la pièce n'a pas de chauffage piloté : comme la carte Sonde. */
@Composable
private fun ClimateCard(d: DeviceInfo, modifier: Modifier) {
    val t = d.temperature
    val color = thermal(t)
    NeoCard(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)).background(color.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) { NeoIcon(NeoIcons.Thermo, color, 30.dp) }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(d.name, color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Text("Sonde", color = Neo.ink3, fontSize = 17.sp)
            }
        }
        d.battery?.let {
            Gap(12.dp)
            BatteryChip(it)
        }
        Gap(12.dp)
        Row(Modifier.fillMaxWidth().weight(1f), verticalAlignment = Alignment.CenterVertically) {
            Thermometer(t, Modifier.width(52.dp).fillMaxHeight())
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(if (t == null) "–" else "${num1(t)}°", color = color, fontSize = 48.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, softWrap = false)
                if (d.temperatureAt != null) Text("mesuré ${ago(d.temperatureAt)}", color = Neo.ink2, fontSize = 17.sp)
            }
        }
        d.humidity?.let {
            Gap(12.dp)
            HumidityTile(it)
        }
    }
}

@Composable
private fun CoverKey(icon: androidx.compose.ui.graphics.vector.ImageVector, tag: String, modifier: Modifier, onClick: () -> Unit) {
    TvFocusBox(onClick = onClick, modifier = modifier.okKey(tag, onClick).height(60.dp), base = Neo.panel2, border = Neo.line2, scaleOnFocus = 1.06f) {
        NeoIcon(icon, Neo.ink, 30.dp)
    }
}

/** Les trois formes, sur la même grille de 64 × 64 que le site : porte-fenêtre haute, fenêtre, petite fenêtre. */
private class ShutterGeo(
    val fx: Float, val fy: Float, val fw: Float, val fh: Float, val box: Float,
    val gx: Float, val gy: Float, val gw: Float, val gh: Float,
    val sx: Float, val sy: Float, val sw: Float, val sh: Float,
    val mullion: Boolean, val transom: Boolean, val handle: Boolean,
)

/**
 * Géométrie d'une ouverture, comme le site (lib/cover.ts) : la vitre a la hauteur réelle de l'ouverture
 * (`heightPct`, relative à la plus haute de la maison), la largeur dépend de la forme.
 */
private fun geoOf(shape: String, heightPct: Double?): ShutterGeo {
    val preset = when (shape) { "door" -> 100.0; "small" -> 32.0; else -> 68.0 }
    val h = ((heightPct ?: preset).coerceIn(20.0, 100.0) / 100.0).toFloat()
    val gh = 12f + 36f * h
    val gw = when (shape) { "door" -> 24f; "small" -> 22f; else -> 36f }
    val margin = if (shape == "small") 3f else 4f
    val box = when (shape) { "small" -> 7f; "door" -> 9f; else -> 10f }
    val fy = (64f - (box + gh + 5f)) / 2f
    val gx = 32f - gw / 2f
    val fx = gx - margin
    val fw = gw + 2f * margin
    val sy = fy + box + gh + 1f
    return if (shape == "door") {
        ShutterGeo(fx, fy, fw, box + gh + 2f, box, gx, fy + box, gw, gh, fx - 5f, sy, fw + 10f, 2.6f, true, false, true)
    } else {
        ShutterGeo(fx, fy, fw, box + gh + 2f, box, gx, fy + box, gw, gh, fx - 2f, sy, fw + 4f, 3f, shape != "small", shape == "window" && gh > 26f, false)
    }
}

/**
 * Le volet dessiné à sa forme (porte-fenêtre, fenêtre, petite fenêtre), avec son coffre et son tablier.
 * Pendant qu'il bouge, le tablier suit les positions que la passerelle donne (le serveur les relit chaque
 * seconde) : rien de calculé. Seulement si ce volet ne donne jamais sa position en route, il glisse vers sa
 * destination au rythme mesuré sur ses manœuvres (`travelS`) et se recale à l'arrivée ; sans mesure, il ondule.
 */
@Composable
private fun Shutter(d: DeviceInfo, modifier: Modifier) {
    val real = (d.position ?: 100.0).toFloat().coerceIn(0f, 100f)
    val target = d.positionTarget?.toFloat()?.coerceIn(0f, 100f)
    val moving = d.coverMoving
    // Ce mouvement-ci : d'où il est parti, et si une position de passage est déjà arrivée.
    var startedAt by remember(d.id) { mutableStateOf<Float?>(null) }
    var liveNow by remember(d.id) { mutableStateOf(false) }
    LaunchedEffect(moving, real) {
        when {
            !moving -> { startedAt = null; liveNow = false }
            startedAt == null -> { startedAt = real; liveNow = d.coverLive }
            real != startedAt && (target == null || Math.round(real) != Math.round(target)) -> liveNow = true
        }
    }
    val travel = d.travelS?.toFloat()
    val sliding = moving && !liveNow && travel != null && target != null && Math.round(target) != Math.round(real)
    val goal = if (sliding) target!! else real
    val shown = remember(d.id) { Animatable(real) }
    var lastChange by remember(d.id) { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(goal, sliding) {
        val now = System.currentTimeMillis()
        val ms = when {
            sliding -> (abs(goal - shown.value) * travel!! * 10f).coerceAtMost(120_000f)
            // Nouvelle position réelle : on y va en autant de temps qu'il en a fallu pour la recevoir.
            moving -> (now - lastChange).toFloat().coerceIn(300f, 2_500f)
            else -> 600f
        }
        lastChange = now
        shown.animateTo(goal, tween(ms.toInt(), easing = LinearEasing))
    }
    val wanders = moving && !liveNow && !sliding
    val dir = if (d.moving == "opening" || (target != null && target > real)) -1f else 1f
    val bob = if (wanders) {
        rememberInfiniteTransition(label = "volet").animateFloat(
            initialValue = 0f, targetValue = 1f,
            animationSpec = infiniteRepeatable(tween(600, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "ondule",
        ).value * 2.2f * dir
    } else {
        0f
    }
    val open = shown.value
    val g = geoOf(d.coverShape, d.coverHeight)
    Canvas(modifier) {
        val s = size.minDimension / 64f
        translate(left = (size.width - 64f * s) / 2f, top = (size.height - 64f * s) / 2f) {
            scale(scaleX = s, scaleY = s, pivot = Offset.Zero) {
                val white = Brush.linearGradient(listOf(Color.White, Color(0xFFC9D3DE)), start = Offset(g.fx, g.fy), end = Offset(g.fx + g.fw, g.fy + g.fh))
                // Cadre et appui (seuil pour une porte-fenêtre)
                drawRoundRect(brush = white, topLeft = Offset(g.fx, g.fy), size = Size(g.fw, g.fh), cornerRadius = CornerRadius(3f))
                drawRoundRect(color = Color(0xFFAAB6C2), topLeft = Offset(g.sx, g.sy), size = Size(g.sw, g.sh), cornerRadius = CornerRadius(1.2f))
                // Vitre, montant, traverse, poignée
                drawRect(brush = Brush.verticalGradient(listOf(Color(0xFF9FD3FF), Color(0xFF3F8FE0)), startY = g.gy, endY = g.gy + g.gh), topLeft = Offset(g.gx, g.gy), size = Size(g.gw, g.gh))
                if (g.mullion) drawLine(Color.White.copy(alpha = 0.58f), Offset(g.gx + g.gw / 2f, g.gy), Offset(g.gx + g.gw / 2f, g.gy + g.gh), strokeWidth = 1.6f)
                if (g.transom) drawLine(Color.White.copy(alpha = 0.55f), Offset(g.gx, g.gy + g.gh / 2f), Offset(g.gx + g.gw, g.gy + g.gh / 2f), strokeWidth = 1.6f)
                if (g.handle) drawRoundRect(color = Color(0xFFE9EEF3), topLeft = Offset(g.gx + g.gw / 2f + 1.6f, g.gy + g.gh * 0.52f), size = Size(1.4f, 5f), cornerRadius = CornerRadius(0.7f))
                // Tablier, lame par lame
                clipRect(left = g.gx, top = g.gy, right = g.gx + g.gw, bottom = g.gy + g.gh) {
                    val top = g.gy - g.gh * open / 100f + bob
                    val bottom = top + g.gh
                    var y = top
                    while (y < bottom - 2.6f) {
                        drawRect(
                            brush = Brush.verticalGradient(listOf(Color(0xFFF4F7FA), Color(0xFFB9C4CF)), startY = y, endY = y + 3.2f),
                            topLeft = Offset(g.gx, y), size = Size(g.gw, 3.2f),
                        )
                        drawRect(Color(0xFF8F9AA6), topLeft = Offset(g.gx, y + 3.2f), size = Size(g.gw, 0.8f))
                        y += 4f
                    }
                    drawRect(Color(0xFF7D8894), topLeft = Offset(g.gx, bottom - 2.6f), size = Size(g.gw, 2.6f))
                }
                // Coffre
                drawRoundRect(brush = white, topLeft = Offset(g.fx, g.fy), size = Size(g.fw, g.box), cornerRadius = CornerRadius(3f))
                drawRect(Color(0xFF9AA6B2).copy(alpha = 0.7f), topLeft = Offset(g.fx + 2f, g.fy + g.box - 2f), size = Size(g.fw - 4f, 1.4f))
            }
        }
    }
}

/* ---------------- Autres appareils ---------------- */

@Composable
private fun OthersCard(list: List<DeviceInfo>, modifier: Modifier) {
    NeoCard(modifier) {
        Text("Autres appareils", color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Gap(12.dp)
        Column(verticalArrangement = Arrangement.spacedBy(14.dp)) {
            list.forEach { d ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(
                        Modifier.size(44.dp).clip(RoundedCornerShape(12.dp)).background(Neo.panel2),
                        contentAlignment = Alignment.Center,
                    ) { NeoIcon(NeoIcons.Bolt, Neo.ink2, 24.dp) }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(d.name, color = Neo.ink, fontSize = 21.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                        val sub = d.summary ?: d.profileLabel ?: d.model
                        if (sub != null) Text(sub, color = Neo.ink2, fontSize = 17.sp, maxLines = 2)
                    }
                }
            }
        }
    }
}

/* ---------------- Sonde ---------------- */

/** Thermomètre : 5 °C en bas de la colonne, 30 °C en haut (repère 60 × 170, comme le SVG du site). */
private fun yOf(t: Double): Float = (124.0 - ((t.coerceIn(5.0, 30.0) - 5.0) / 25.0) * 108.0).toFloat()

/** Goutte de l'humidité (repère 40 × 52). */
private fun dropPath(): Path = Path().apply {
    moveTo(20f, 2f)
    cubicTo(20f, 2f, 4f, 22f, 4f, 33f)
    arcTo(Rect(4f, 17f, 36f, 49f), 180f, -180f, false)
    cubicTo(36f, 22f, 20f, 2f, 20f, 2f)
    close()
}

private fun comfort(h: Double): String = when {
    h < 30 -> "très sec"
    h < 40 -> "un peu sec"
    h <= 60 -> "confortable"
    h <= 70 -> "un peu humide"
    else -> "humide"
}

/**
 * Carte « sonde de la pièce », comme sur le site : le thermomètre dessiné (la colonne monte avec
 * la température et en prend la couleur), la mesure, la pile et l'humidité. Le réglage du pilotage
 * reste sur le site ; chaque tête dit si la sonde l'ouvre ou la ferme.
 */
@Composable
private fun SensorCard(cal: Calibration, device: DeviceInfo?, modifier: Modifier) {
    val last = cal.roomLast ?: device?.temperature
    val lastAt = cal.roomAt ?: device?.temperatureAt
    val color = thermal(last)
    val humidity = device?.humidity
    NeoCard(modifier) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(
                Modifier.size(52.dp).clip(RoundedCornerShape(14.dp)).background(color.copy(alpha = 0.18f)),
                contentAlignment = Alignment.Center,
            ) { NeoIcon(NeoIcons.Thermo, color, 30.dp) }
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(cal.sensorName ?: device?.name ?: "Sonde", color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Text("Sonde de la pièce", color = Neo.ink3, fontSize = 17.sp)
            }
        }
        device?.battery?.let {
            Gap(12.dp)
            BatteryChip(it)
        }
        Gap(12.dp)
        // Le thermomètre et la mesure prennent toute la place libre.
        Row(Modifier.fillMaxWidth().weight(1f), verticalAlignment = Alignment.CenterVertically) {
            // Thermomètre étroit : la mesure garde toute la largeur restante (« 20,5° » jamais coupé).
            Thermometer(last, Modifier.width(52.dp).fillMaxHeight())
            Spacer(Modifier.width(10.dp))
            Column(Modifier.weight(1f)) {
                Text(if (last == null) "–" else "${num1(last)}°", color = color, fontSize = 48.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, softWrap = false)
                if (lastAt != null) Text("mesuré ${ago(lastAt)}", color = Neo.ink2, fontSize = 17.sp)
            }
        }
        if (humidity != null) {
            Gap(12.dp)
            HumidityTile(humidity)
        }
        if (cal.windowPhase == "open") {
            Gap(10.dp)
            WarnLine("Fenêtre ouverte : radiateurs en pause")
        } else if (cal.piloting && cal.fallback != null) {
            Gap(10.dp)
            WarnLine("Pilotage en pause")
        }
    }
}

@Composable
private fun Thermometer(t: Double?, modifier: Modifier) {
    val fill = thermal(t)
    Canvas(modifier) {
        val s = minOf(size.width / 60f, size.height / 170f)
        translate(left = (size.width - 60f * s) / 2f, top = (size.height - 170f * s) / 2f) {
            scale(scaleX = s, scaleY = s, pivot = Offset.Zero) {
                val glass = Brush.horizontalGradient(
                    listOf(Color.White.copy(alpha = 0.9f), Color(0xFFDFE4EA).copy(alpha = 0.9f)),
                    startX = 9f, endX = 51f,
                )
                val edge = Color(0xFFC3CAD3)
                // Le verre : le tube, puis le réservoir par-dessus
                drawRoundRect(brush = glass, topLeft = Offset(18f, 6f), size = Size(24f, 128f), cornerRadius = CornerRadius(12f))
                drawRoundRect(color = edge, topLeft = Offset(18f, 6f), size = Size(24f, 128f), cornerRadius = CornerRadius(12f), style = Stroke(width = 2f))
                drawCircle(brush = glass, radius = 21f, center = Offset(30f, 144f))
                drawCircle(color = edge, radius = 21f, center = Offset(30f, 144f), style = Stroke(width = 2f))
                // La colonne, couleur de la température
                val y = if (t == null) 124f else yOf(t)
                drawRoundRect(color = fill, topLeft = Offset(24.5f, y), size = Size(11f, 146f - y), cornerRadius = CornerRadius(5.5f))
                drawCircle(color = fill, radius = 14.5f, center = Offset(30f, 144f))
                drawCircle(color = Color.White.copy(alpha = 0.45f), radius = 4f, center = Offset(25f, 139f))
                // Graduations : 10, 15, 20, 25 °C
                for (k in listOf(10.0, 15.0, 20.0, 25.0)) {
                    val ty = yOf(k)
                    drawLine(
                        color = Color(0xFF8A94A2), start = Offset(44f, ty), end = Offset(if (k % 10.0 == 0.0) 52f else 49f, ty),
                        strokeWidth = 1.5f,
                    )
                }
            }
        }
    }
}

/** Goutte qui se remplit selon l'humidité, et ce que ça veut dire. */
@Composable
private fun HumidityTile(h: Double) {
    val blue = Color(0xFF3B9AE1)
    val pct = (h.coerceIn(0.0, 100.0) / 100.0).toFloat()
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Neo.bg2).padding(horizontal = 14.dp, vertical = 10.dp),
    ) {
        Canvas(Modifier.width(46.dp).height(60.dp)) {
            val s = minOf(size.width / 40f, size.height / 52f)
            translate(left = (size.width - 40f * s) / 2f, top = (size.height - 52f * s) / 2f) {
                scale(scaleX = s, scaleY = s, pivot = Offset.Zero) {
                    val drop = dropPath()
                    drawPath(drop, color = Neo.panel2)
                    clipPath(drop) {
                        drawRect(color = blue, topLeft = Offset(0f, 52f - 52f * pct), size = Size(40f, 52f))
                    }
                    drawPath(drop, color = blue, style = Stroke(width = 2f))
                    drawOval(color = Color.White.copy(alpha = 0.5f), topLeft = Offset(11f, 25f), size = Size(6f, 10f))
                }
            }
        }
        Spacer(Modifier.width(14.dp))
        Column {
            Text("${Math.round(h)} %", color = Neo.ink, fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
            Text("Humidité · ${comfort(h)}", color = Neo.ink2, fontSize = 18.sp)
        }
    }
}

/* ---------------- Têtes ---------------- */

@Composable
private fun ValveCard(v: PilotValve?, d: DeviceInfo?, cal: Calibration?, wanted: Double?, modifier: Modifier) {
    val piloted = v?.corrected == true && cal?.piloting == true
    val paused = piloted && (cal?.fallback != null || cal?.windowPhase == "open")
    val state = if (piloted && !paused && cal?.hysteresis == true) v?.state else null
    val (pill, pillColor) = when {
        v?.skipped == "external" -> "Mesure elle-même la pièce" to Neo.ink2
        paused && cal?.windowPhase == "open" -> "Fenêtre ouverte : hors-gel" to Neo.glacier
        paused -> "Sonde en pause : consigne normale" to Neo.amber
        state == "open" -> "Piloté par la sonde : ouvert" to Neo.ember
        state == "closed" -> "Piloté par la sonde : fermé" to Neo.glacier
        piloted -> "Corrigé par la sonde" to Neo.ink2
        else -> "Se règle seule" to Neo.ink2
    }
    val temp = d?.temperature ?: v?.temperature
    val head = d?.setpoint ?: v?.sent
    NeoCard(modifier, tint = if (state == "open") Neo.ember.copy(alpha = 0.45f) else null) {
        Text(v?.name ?: d?.name ?: "Tête", color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Gap(12.dp)
        d?.battery?.let { BatteryChip(it, "Batterie") }
        Gap(10.dp)
        // Le cadran prend toute la place libre de la carte.
        Box(Modifier.fillMaxWidth().weight(1f), contentAlignment = Alignment.Center) {
            Dial(temp, null, state == "open")
        }
        Gap(10.dp)
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) { Pill(pill, pillColor) }
        Gap(14.dp)
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            val why = when {
                state != null && head != null -> "Réglé par la sonde. Tête à ${num1(head)}°."
                head != null -> "Consigne de la tête : ${num1(head)}°"
                else -> null
            }
            why?.let { Text(it, color = Neo.ink2, fontSize = 18.sp, textAlign = TextAlign.Center) }
        }
    }
}

/** Cadran de la tête : arc de 5 à 25 °C, température au centre, consigne voulue dessous. */
@Composable
private fun Dial(temp: Double?, wanted: Double?, heating: Boolean) {
    val color = if (heating) Neo.ember else thermal(temp)
    val track = Neo.line
    val ring = Neo.ink
    val start = 135f
    val sweep = 270f
    val frac = temp?.let { ((it - 5.0) / 20.0).coerceIn(0.0, 1.0).toFloat() }
    Box(Modifier.aspectRatio(1f, matchHeightConstraintsFirst = true), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val stroke = (size.minDimension * 0.07f).coerceIn(12.dp.toPx(), 22.dp.toPx())
            val inset = stroke / 2 + 4.dp.toPx()
            val arcSize = Size(size.width - inset * 2, size.height - inset * 2)
            val topLeft = Offset(inset, inset)
            drawArc(track, start, sweep, false, topLeft, arcSize, style = Stroke(stroke, cap = StrokeCap.Round))
            if (frac != null) {
                drawArc(color, start, sweep * frac, false, topLeft, arcSize, style = Stroke(stroke, cap = StrokeCap.Round))
                val a = Math.toRadians((start + sweep * frac).toDouble())
                val r = arcSize.width / 2
                val c = Offset(size.width / 2 + (r * cos(a)).toFloat(), size.height / 2 + (r * sin(a)).toFloat())
                drawCircle(ring, radius = 12.dp.toPx(), center = c)
                drawCircle(color, radius = 8.dp.toPx(), center = c)
            }
        }
        Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Text(num1(temp), color = Neo.ink, fontSize = 58.sp, fontWeight = FontWeight.ExtraBold)
            Text("°C", color = Neo.ink2, fontSize = 20.sp)
        }
        if (wanted != null) {
            Text(
                "consigne ${num1(wanted)}°", color = Neo.ember, fontSize = 20.sp, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.BottomCenter).padding(bottom = 6.dp),
            )
        }
    }
}
