package fr.neovation.neohome.tv

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.util.Locale
import kotlin.math.roundToInt

/** Thème sombre de l'app iPhone et du site (basalte et neige, braise et glacier). */
object Neo {
    val bg = Color(0xFF0F151D)
    val bg2 = Color(0xFF141C26)
    val panel = Color(0xFF18212C)
    val panel2 = Color(0xFF1D2733)
    val ink = Color(0xFFEEF2F6)
    val ink2 = Color(0xFFAAB4C1)
    val ink3 = Color(0xFF6F7B8A)
    val line = Color(0xFF253140)
    val line2 = Color(0xFF324152)
    val ember = Color(0xFFFF6B2C)
    val emberSoft = Color(0xFF3A2015)
    val glacier = Color(0xFF2F8FEA)
    val glacierSoft = Color(0xFF142A40)
    val moss = Color(0xFF2F8F63)
    val mossSoft = Color(0xFF12301F)
    val amber = Color(0xFFE0A21B)
    val alert = Color(0xFFE25555)
    val night = Color(0xFF7B6CF6)

    // Anciens noms, gardés pour le reste du code
    val card: Color get() = panel
    val text: Color get() = ink
    val muted: Color get() = ink2
    val accent: Color get() = ember
    val error: Color get() = alert
    val ok: Color get() = moss

    val cornerS = 10.dp
    val cornerM = 16.dp
    val cornerL = 24.dp
}

val Nunito = FontFamily(
    Font(R.font.nunito_regular, FontWeight.Normal),
    Font(R.font.nunito_semibold, FontWeight.SemiBold),
    Font(R.font.nunito_bold, FontWeight.Bold),
    Font(R.font.nunito_extrabold, FontWeight.ExtraBold),
)

/** Échelle de toute l'interface (1 = taille Android TV standard). */
const val UI_SCALE = 0.6f

@Composable
fun NeoTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = darkColorScheme(
            primary = Neo.ember,
            background = Neo.bg,
            surface = Neo.panel,
            onSurface = Neo.ink,
            onBackground = Neo.ink,
        ),
    ) {
        // Tout un peu plus petit qu'Android TV ne le prévoit : sur un grand écran 4K, le texte « TV » paraît énorme.
        // Et la même mise en page partout : l'écran fait toujours 1600 dp de large (960 dp Android TV ÷ UI_SCALE),
        // en Full HD comme en 4K, même quand la box annonce une densité inhabituelle.
        val d = LocalDensity.current
        val metrics = LocalContext.current.resources.displayMetrics
        val wide = maxOf(metrics.widthPixels, metrics.heightPixels)
        val density = if (wide > 0) wide * UI_SCALE / 960f else d.density * UI_SCALE
        CompositionLocalProvider(
            LocalDensity provides Density(density, d.fontScale),
            LocalTextStyle provides TextStyle(fontFamily = Nunito, color = Neo.ink),
        ) {
            content()
        }
    }
}

/** Couleur d'une température : même échelle que le site et l'iPhone. */
fun thermal(t: Double?): Color {
    if (t == null || t.isNaN()) return Color(0xFF8A94A2)
    val stops = listOf(
        -8.0 to Triple(58, 76, 192),
        2.0 to Triple(47, 143, 234),
        9.0 to Triple(72, 186, 200),
        14.0 to Triple(118, 196, 140),
        18.0 to Triple(236, 191, 72),
        21.0 to Triple(255, 128, 52),
        25.0 to Triple(226, 62, 52),
    )
    var i = 0
    while (i < stops.size - 2 && t > stops[i + 1].first) i++
    val (t0, c0) = stops[i]
    val (t1, c1) = stops[i + 1]
    val k = ((t - t0) / (t1 - t0)).coerceIn(0.0, 1.0)
    fun mix(a: Int, b: Int) = (a + (b - a) * k).roundToInt()
    return Color(mix(c0.first, c1.first), mix(c0.second, c1.second), mix(c0.third, c1.third))
}

fun presetColor(p: String?): Color = when (p) {
    "comfort" -> Neo.ember
    "eco" -> Neo.moss
    "night" -> Neo.night
    else -> Neo.glacier
}

fun presetIcon(p: String?): ImageVector = when (p) {
    "comfort" -> NeoIcons.Sun
    "eco" -> NeoIcons.Leaf
    "night" -> NeoIcons.Moon
    else -> NeoIcons.Snow
}

fun cssColor(css: String?, fallback: Color = Neo.ink2): Color {
    val clean = (css ?: "").trim().trimStart('#')
    return if (clean.length == 6) clean.toLongOrNull(16)?.let { Color(0xFF000000 or it) } ?: fallback else fallback
}

/** « 19,2° » */
fun temp(d: Double?, decimals: Int = 1): String =
    if (d == null) "–" else String.format(Locale.FRENCH, "%.${decimals}f°", d)

/** « 20 °C » ou « 20,5 °C » */
fun tempC(d: Double?): String {
    if (d == null) return "–"
    return if (d % 1.0 == 0.0) "${d.toInt()} °C" else String.format(Locale.FRENCH, "%.1f °C", d)
}

fun signed(d: Double): String = String.format(Locale.FRENCH, "%+.1f°", d).replace("-", "−")

/** « il y a 3 h » */
fun ago(ms: Double?, now: Long = System.currentTimeMillis()): String {
    if (ms == null) return ""
    val min = ((now - ms.toLong()) / 60000L).coerceAtLeast(0)
    return when {
        min < 1 -> "à l'instant"
        min < 60 -> "il y a $min min"
        min < 48 * 60 -> "il y a ${min / 60} h"
        else -> "il y a ${min / 1440} j"
    }
}

fun deltaColor(t: Double?, setpoint: Double?): Color = thermal(t)

@Composable
fun NeoIcon(icon: ImageVector, tint: Color, size: Dp = 20.dp, modifier: Modifier = Modifier) {
    Image(icon, null, colorFilter = ColorFilter.tint(tint), modifier = modifier.size(size))
}

/** Panneau standard : fond sombre, bord fin, coins arrondis. */
@Composable
fun NeoCard(
    modifier: Modifier = Modifier,
    tint: Color? = null,
    padding: Dp = 18.dp,
    background: Brush? = null,
    content: @Composable ColumnScope.() -> Unit,
) {
    val shape = RoundedCornerShape(Neo.cornerL)
    Column(
        modifier
            .clip(shape)
            .background(Neo.panel)
            .then(if (background != null) Modifier.background(background) else Modifier)
            .border(1.dp, tint ?: Neo.line, shape)
            .padding(padding),
        content = content,
    )
}

/** Tout ce qui se sélectionne à la télécommande : liseré braise et léger grossissement au focus. */
@Composable
fun TvFocusBox(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    enabled: Boolean = true,
    radius: Dp = Neo.cornerM,
    base: Color = Neo.panel2,
    selectedColor: Color = Neo.panel2,
    border: Color = Color.Transparent,
    shape: Shape = RoundedCornerShape(radius),
    scaleOnFocus: Float = 1.05f,
    content: @Composable () -> Unit,
) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    Box(
        modifier = modifier
            .graphicsLayer {
                val s = if (focused) scaleOnFocus else 1f
                scaleX = s
                scaleY = s
            }
            .clip(shape)
            .background(if (selected) selectedColor else base)
            .border(
                if (focused) 3.dp else 1.dp,
                if (focused) Color.White else border,
                shape,
            )
            .clickable(interactionSource = interaction, indication = null, enabled = enabled, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        content()
    }
}

/** Bouton texte (avec icône éventuelle). */
@Composable
fun TvButton(
    text: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    selected: Boolean = false,
    fontSize: TextUnit = 16.sp,
    padH: Dp = 18.dp,
    padV: Dp = 10.dp,
    enabled: Boolean = true,
    icon: ImageVector? = null,
    tint: Color = Neo.ember,
) {
    TvFocusBox(
        onClick = onClick, modifier = modifier, selected = selected, enabled = enabled,
        base = Neo.panel2, selectedColor = tint, border = if (selected) tint else Neo.line,
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            modifier = Modifier.padding(horizontal = padH, vertical = padV),
        ) {
            if (icon != null) {
                NeoIcon(icon, if (selected) Color.White else tint, size = (fontSize.value + 4).dp)
                Spacer(Modifier.width(8.dp))
            }
            Text(
                text,
                color = if (!enabled) Neo.ink3 else if (selected) Color.White else Neo.ink,
                fontSize = fontSize,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
            )
        }
    }
}

/** Bouton rond − / + (comme sur l'iPhone). */
@Composable
fun RoundButton(icon: ImageVector, onClick: () -> Unit, size: Dp = 44.dp, modifier: Modifier = Modifier) {
    TvFocusBox(
        onClick = onClick, modifier = modifier.size(size), shape = CircleShape,
        base = Color.Transparent, border = Neo.line2, scaleOnFocus = 1.12f,
    ) {
        NeoIcon(icon, Neo.ink, size = size * 0.5f)
    }
}

/** Pastille de scène : teintée de sa couleur. */
@Composable
fun SceneChip(scene: Scene, onClick: () -> Unit) {
    val c = cssColor(scene.color)
    val icon = when (scene.icon) {
        "sun" -> NeoIcons.Sun
        "leaf" -> NeoIcons.Leaf
        "suitcase" -> NeoIcons.Luggage
        "snowflake" -> NeoIcons.Snow
        "moon", "bed" -> NeoIcons.Moon
        "flame" -> NeoIcons.Fire
        "house", "home" -> NeoIcons.Home
        "zap" -> NeoIcons.Bolt
        else -> NeoIcons.Scene
    }
    TvFocusBox(
        onClick = onClick, shape = RoundedCornerShape(50), base = c.copy(alpha = 0.18f),
        border = c.copy(alpha = 0.6f),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 18.dp, vertical = 10.dp)) {
            NeoIcon(icon, Neo.ink, 20.dp)
            Spacer(Modifier.width(10.dp))
            Text(scene.name, fontSize = 17.sp, fontWeight = FontWeight.Bold, color = Neo.ink)
        }
    }
}

/**
 * Envoi de consigne avec une petite pause : on peut appuyer plusieurs fois sur + ou −,
 * l'envoi part 1,3 s après le dernier appui (comme sur l'iPhone).
 */
class SetpointSender(
    private val scope: CoroutineScope,
    private val api: NeoApi,
    private val onSent: suspend () -> Unit,
    private val onError: (String) -> Unit,
) {
    val pending = mutableStateMapOf<String, Double>()
    private val jobs = HashMap<String, Job>()

    fun bump(room: String, current: Double?, delta: Double) {
        val start = pending[room] ?: current ?: 19.0
        val v = Math.round((start + delta).coerceIn(5.0, 28.0) * 2) / 2.0
        pending[room] = v
        jobs[room]?.cancel()
        jobs[room] = scope.launch {
            delay(1300)
            val value = pending[room] ?: return@launch
            try {
                api.setSetpoint(room, value)
                onSent()
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                onError(e.message ?: "Erreur d'envoi")
            }
            if (jobs[room] === coroutineContext[Job]) {
                pending.remove(room)
                jobs.remove(room)
            }
        }
    }
}

/**
 * Tuile d'une pièce, comme sur l'iPhone : teintée de la couleur de sa température, « mercure » à gauche,
 * nom, température en grand, consigne. Sur la télé : − / + pour changer la consigne sans ouvrir la pièce.
 */
@Composable
fun RoomTile(
    room: Room,
    pending: Double?,
    onMinus: () -> Unit,
    onPlus: () -> Unit,
    onOpen: (() -> Unit)?,
    modifier: Modifier = Modifier,
    canControl: Boolean = true,
) {
    val t = room.temperature
    // Sans thermomètre, une lumière allumée réchauffe la tuile.
    val color = if (t == null && room.lit) Glow else thermal(t)
    val level = t?.let { ((it - 5) / 20).coerceIn(0.06, 1.0) } ?: 0.0
    // Ce qui vit dans la pièce, hors présence (elle a son voyant) et chauffage (sa flamme).
    val lively = room.glance.filter { it.icon != "presence" && it.icon != "heat" }
    val setpoint = pending ?: room.setpoint
    val shape = RoundedCornerShape(Neo.cornerL)
    Row(
        modifier = modifier
            .heightIn(min = 140.dp)
            .clip(shape)
            .background(Neo.panel)
            .background(Brush.linearGradient(listOf(color.copy(alpha = 0.22f), color.copy(alpha = 0.06f))))
            .border(1.dp, color.copy(alpha = 0.35f), shape)
            .graphicsLayer { alpha = if (room.stale) 0.75f else 1f }
            .padding(14.dp),
    ) {
        // Le « mercure » : de 5 °C (vide) à 25 °C (plein)
        Box(
            Modifier
                .width(6.dp)
                .heightIn(min = 112.dp)
                .fillMaxHeight()
                .clip(RoundedCornerShape(3.dp))
                .background(Neo.line),
            contentAlignment = Alignment.BottomCenter,
        ) {
            Box(
                Modifier
                    .fillMaxWidth()
                    .fillMaxHeight(level.toFloat())
                    .clip(RoundedCornerShape(3.dp))
                    .background(color),
            )
        }
        Column(Modifier.padding(start = 10.dp).weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.SpaceEvenly) {
            val head: @Composable () -> Unit = {
                Column(Modifier.fillMaxWidth().padding(4.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.height(22.dp)) {
                        if (room.heating) {
                            NeoIcon(NeoIcons.Fire, Neo.ember, 18.dp)
                            Spacer(Modifier.width(3.dp))
                            Text("chauffe", color = Neo.ember, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.width(8.dp))
                        }
                        if (room.presence == true) {
                            Box(Modifier.size(10.dp).clip(CircleShape).background(Neo.moss))
                            Spacer(Modifier.width(5.dp))
                            Text("présence", color = Neo.moss, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                        }
                        Spacer(Modifier.weight(1f))
                        if (room.issues > 0) NeoIcon(NeoIcons.Warning, Neo.amber, 18.dp)
                        if (room.stale) NeoIcon(NeoIcons.Clock, Neo.ink3, 18.dp)
                    }
                    Text(
                        room.name, color = Neo.ink, fontSize = 21.sp, fontWeight = FontWeight.Bold,
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                    )
                    if (t == null && lively.isNotEmpty()) {
                        // Pas de thermomètre : ce qui est allumé, puis l'état des deux premiers appareils
                        litSummary(room.glance)?.let { line ->
                            Text(
                                line, color = if (room.lit) Neo.ink else Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.SemiBold,
                                maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                        lively.take(2).forEach { g ->
                            Text(
                                buildAnnotatedString {
                                    withStyle(SpanStyle(color = Neo.ink, fontWeight = FontWeight.SemiBold)) { append(g.name) }
                                    append("  ")
                                    withStyle(SpanStyle(color = if (g.offline) Neo.amber else if (g.on == true && g.switchable) Glow else Neo.ink2)) { append(g.text) }
                                },
                                fontSize = 17.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 3.dp),
                            )
                        }
                    } else if (t == null && room.brief.isNotEmpty()) {
                        // Local technique, couloir… : l'état des appareils plutôt qu'un tiret
                        val one = room.brief.size == 1
                        room.brief.take(2).forEach { b ->
                            Text(
                                buildAnnotatedString {
                                    withStyle(SpanStyle(color = Neo.ink, fontWeight = FontWeight.SemiBold)) { append(b.name) }
                                    append("  ")
                                    withStyle(SpanStyle(color = if (b.alert) Neo.amber else Neo.ink2)) { append(b.state) }
                                },
                                fontSize = 17.sp, maxLines = if (one) 2 else 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp),
                            )
                        }
                    } else {
                        Text(
                            temp(t), color = if (t == null) Neo.ink3 else color,
                            fontSize = 46.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1, softWrap = false,
                        )
                    }
                }
            }
            if (onOpen != null) {
                TvFocusBox(onClick = onOpen, base = Color.Transparent, radius = 14.dp, scaleOnFocus = 1.02f, modifier = Modifier.fillMaxWidth()) { head() }
            } else {
                head()
            }
            Text(
                when {
                    setpoint != null -> "consigne ${tempC(setpoint)}"
                    room.humidity != null -> "${room.humidity.toInt()} %"
                    room.devices == 0 -> "aucun appareil"
                    t == null && lively.isNotEmpty() -> (lively.size - 2).let { n -> if (n <= 0) "" else "et $n autre${if (n > 1) "s" else ""}" }
                    room.brief.isNotEmpty() -> (room.brief.size - 2).let { n -> if (n <= 0) "" else "et $n autre${if (n > 1) "s" else ""}" }
                    else -> "${room.devices} appareil${if (room.devices > 1) "s" else ""}"
                },
                color = if (pending != null) Neo.ember else Neo.ink2,
                fontSize = 18.sp, fontWeight = if (pending != null) FontWeight.Bold else FontWeight.Normal,
                maxLines = 1, softWrap = false, modifier = Modifier.padding(start = 4.dp, top = 2.dp),
            )
        }
        // + en haut, − en bas, sur le bord droit : la consigne garde toute la largeur
        if (canControl && room.heaters > 0 && setpoint != null) {
            Column(
                verticalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterVertically),
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.padding(start = 6.dp).fillMaxHeight(),
            ) {
                RoundButton(NeoIcons.Plus, onPlus, size = 46.dp)
                RoundButton(NeoIcons.Minus, onMinus, size = 46.dp)
            }
        }
    }
}

/** La lumière chaude d'une lampe allumée. */
private val Glow = Color(0xFFF0A020)

/** Ancien nom (accueil de la box). */
@Composable
fun RoomCard(
    room: Room,
    pending: Double?,
    onMinus: () -> Unit,
    onPlus: () -> Unit,
    onOpen: (() -> Unit)?,
    modifier: Modifier = Modifier,
    canControl: Boolean = true,
) = RoomTile(room, pending, onMinus, onPlus, onOpen, modifier, canControl)

@Composable
fun SectionTitle(text: String, modifier: Modifier = Modifier) {
    Text(
        text,
        color = Neo.ink,
        fontSize = 20.sp,
        fontWeight = FontWeight.ExtraBold,
        modifier = modifier.padding(top = 20.dp, bottom = 10.dp),
    )
}

@Composable
fun MessageLine(text: String?, error: Boolean = true) {
    if (text.isNullOrBlank()) return
    Text(
        text,
        color = if (error) Neo.alert else Neo.moss,
        fontSize = 15.sp,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier
            .fillMaxWidth()
            .padding(vertical = 6.dp),
    )
}

@Composable
fun Gap(h: Dp = 12.dp) = Spacer(Modifier.height(h))

@Composable
fun HSpacer(w: Dp = 12.dp) = Spacer(Modifier.width(w))

/** Grille qui remplit la hauteur qu'on lui donne : chaque ligne prend sa part, chaque case toute la hauteur de sa ligne. */
@Composable
fun <T> FillGrid(items: List<T>, columns: Int, modifier: Modifier = Modifier, gap: Dp = 12.dp, cell: @Composable (T, Modifier) -> Unit) {
    Column(modifier, verticalArrangement = Arrangement.spacedBy(gap)) {
        items.chunked(columns).forEach { line ->
            Row(horizontalArrangement = Arrangement.spacedBy(gap), modifier = Modifier.fillMaxWidth().weight(1f)) {
                line.forEach { cell(it, Modifier.weight(1f).fillMaxHeight()) }
                repeat(columns - line.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}

/** Grille simple (pas de défilement propre) : n colonnes de largeur égale. */
@Composable
fun <T> Grid(items: List<T>, columns: Int, gap: Dp = 14.dp, cell: @Composable (T, Modifier) -> Unit) {
    Column(verticalArrangement = Arrangement.spacedBy(gap)) {
        items.chunked(columns).forEach { line ->
            Row(horizontalArrangement = Arrangement.spacedBy(gap), modifier = Modifier.fillMaxWidth()) {
                line.forEach { cell(it, Modifier.weight(1f)) }
                repeat(columns - line.size) { Spacer(Modifier.weight(1f)) }
            }
        }
    }
}
