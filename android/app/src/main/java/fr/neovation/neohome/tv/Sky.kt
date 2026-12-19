package fr.neovation.neohome.tv

import androidx.compose.animation.Crossfade
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import kotlinx.coroutines.delay
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import kotlin.random.Random

/**
 * Fond d'écran de l'accueil de la box : le ciel de La Grange, selon l'heure (nuit, aube, jour, crépuscule,
 * calés sur le lever et le coucher du soleil du jour) et le temps qu'il fait (clair, nuageux, pluie, neige, brouillard).
 * Dégradés seulement (rien à télécharger) ; étoiles la nuit claire, voiles de nuages par temps couvert ;
 * le bas reste sombre pour que le dock se lise bien, le haut à gauche aussi pour l'heure.
 */
enum class SkyPhase { NIGHT, DAWN, DAY, DUSK }
enum class SkyWeather { CLEAR, CLOUDY, RAIN, SNOW, FOG }

fun skyPhase(now: Long, sunrise: Long?, sunset: Long?): SkyPhase {
    if (sunrise == null || sunset == null) {
        val h = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
        return when (h) {
            in 7..8 -> SkyPhase.DAWN
            in 9..16 -> SkyPhase.DAY
            in 17..18 -> SkyPhase.DUSK
            else -> SkyPhase.NIGHT
        }
    }
    // Lever et coucher du jour, ramenés à aujourd'hui (la prévision peut dater de la veille)
    val day = 24 * 3600_000L
    fun near(t: Long): Long {
        var x = t
        while (x < now - day / 2) x += day
        while (x > now + day / 2) x -= day
        return x
    }
    val rise = near(sunrise)
    val set = near(sunset)
    val margin = 50 * 60_000L
    return when {
        now in (rise - margin)..(rise + margin) -> SkyPhase.DAWN
        now in (set - margin)..(set + margin) -> SkyPhase.DUSK
        now in rise..set -> SkyPhase.DAY
        else -> SkyPhase.NIGHT
    }
}

/** Codes météo WMO (Open-Meteo) → famille de ciel. */
fun skyWeather(code: Int?): SkyWeather = when (code) {
    null, 0, 1 -> SkyWeather.CLEAR
    2, 3 -> SkyWeather.CLOUDY
    45, 48 -> SkyWeather.FOG
    in 71..77, 85, 86 -> SkyWeather.SNOW
    in 51..67, in 80..82, in 95..99 -> SkyWeather.RAIN
    else -> SkyWeather.CLOUDY
}

private fun c(hex: Long) = Color(hex or 0xFF000000)

/** Trois couleurs, du haut vers le bas. */
private fun palette(p: SkyPhase, w: SkyWeather): List<Color> {
    val clear = when (p) {
        SkyPhase.NIGHT -> listOf(c(0x070B1E), c(0x111A3A), c(0x1D1F3F))
        SkyPhase.DAWN -> listOf(c(0x27345E), c(0x8E5A86), c(0xE99A73))
        SkyPhase.DAY -> listOf(c(0x1B5FC0), c(0x3E8BE0), c(0x8DC3F2))
        SkyPhase.DUSK -> listOf(c(0x1F1C4A), c(0x8A3F6E), c(0xE07A4F))
    }
    return when (w) {
        SkyWeather.CLEAR -> clear
        SkyWeather.CLOUDY -> when (p) {
            SkyPhase.NIGHT -> listOf(c(0x0D1119), c(0x161C27), c(0x1F2633))
            SkyPhase.DAY -> listOf(c(0x4E5F75), c(0x72839A), c(0xA3B1C2))
            else -> listOf(c(0x2E3346), c(0x5E5A6E), c(0x9A7E7A))
        }
        SkyWeather.RAIN -> when (p) {
            SkyPhase.NIGHT -> listOf(c(0x0A0E14), c(0x121820), c(0x1A212B))
            SkyPhase.DAY -> listOf(c(0x37424F), c(0x4F5C6B), c(0x6E7B8A))
            else -> listOf(c(0x232733), c(0x3A3F4D), c(0x575B68))
        }
        SkyWeather.SNOW -> when (p) {
            SkyPhase.NIGHT -> listOf(c(0x111827), c(0x1E2838), c(0x2C3848))
            SkyPhase.DAY -> listOf(c(0x7F8EA3), c(0xA9B6C6), c(0xD3DCE6))
            else -> listOf(c(0x3D4458), c(0x6C7286), c(0xA4A6B4))
        }
        SkyWeather.FOG -> when (p) {
            SkyPhase.NIGHT -> listOf(c(0x12161D), c(0x1C222B), c(0x262D37))
            SkyPhase.DAY -> listOf(c(0x7A8592), c(0x99A3AE), c(0xB9C0C8))
            else -> listOf(c(0x4A4D58), c(0x6F707A), c(0x96949A))
        }
    }
}

@Composable
fun SkyBackground(now: Long, code: Int?, sunrise: Long?, sunset: Long?, modifier: Modifier = Modifier) {
    val phase = skyPhase(now, sunrise, sunset)
    val weather = skyWeather(code)
    val pal = palette(phase, weather)
    val anim = tween<Color>(durationMillis = 4000)
    val top by animateColorAsState(pal[0], anim, label = "ciel-haut")
    val mid by animateColorAsState(pal[1], anim, label = "ciel-milieu")
    val bottom by animateColorAsState(pal[2], anim, label = "ciel-bas")
    // Étoiles fixes (même tirage à chaque fois), seulement la nuit par ciel clair
    val stars = remember { Random(42).let { r -> List(110) { Triple(r.nextFloat(), r.nextFloat() * 0.62f, r.nextFloat()) } } }
    val clouds = remember { Random(7).let { r -> List(7) { Triple(r.nextFloat(), 0.08f + r.nextFloat() * 0.45f, 0.18f + r.nextFloat() * 0.22f) } } }
    Box(modifier.fillMaxSize()) {
        Canvas(Modifier.fillMaxSize()) {
            drawRect(Brush.verticalGradient(listOf(top, mid, bottom)))
            val w = size.width
            val h = size.height
            // Soleil ou lune : un halo doux en haut à droite, derrière la météo
            val glow = when {
                weather != SkyWeather.CLEAR -> null
                phase == SkyPhase.NIGHT -> Color(0xFFDDE6FF).copy(alpha = 0.10f)
                phase == SkyPhase.DAY -> Color(0xFFFFF4C2).copy(alpha = 0.28f)
                else -> Color(0xFFFFC07A).copy(alpha = 0.30f)
            }
            if (glow != null) {
                val center = Offset(w * 0.80f, h * (if (phase == SkyPhase.DAY) 0.12f else 0.55f))
                drawCircle(Brush.radialGradient(listOf(glow, Color.Transparent), center = center, radius = h * 0.55f), radius = h * 0.55f, center = center)
            }
            if (phase == SkyPhase.NIGHT && weather == SkyWeather.CLEAR) {
                stars.forEach { (x, y, k) ->
                    drawCircle(Color.White.copy(alpha = 0.25f + 0.55f * k), radius = 0.8f + 1.6f * k, center = Offset(x * w, y * h))
                }
            }
            if (weather == SkyWeather.CLOUDY || weather == SkyWeather.RAIN || weather == SkyWeather.SNOW || weather == SkyWeather.FOG) {
                val a = if (phase == SkyPhase.NIGHT) 0.05f else 0.10f
                clouds.forEach { (x, y, r) ->
                    val center = Offset(x * w, y * h)
                    drawCircle(Brush.radialGradient(listOf(Color.White.copy(alpha = a), Color.Transparent), center = center, radius = r * w), radius = r * w, center = center)
                }
            }
            // Lisibilité : l'heure en haut à gauche, le dock en bas
            drawRect(Brush.radialGradient(listOf(Color.Black.copy(alpha = 0.30f), Color.Transparent), center = Offset(w * 0.12f, h * 0.15f), radius = w * 0.45f))
            drawRect(Brush.verticalGradient(0.55f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.45f)))
        }
    }
}

/**
 * Diaporama des photos de la maison (envoyées depuis l'iPhone ou le site), en fond d'écran de l'accueil :
 * fondu enchaîné, léger zoom lent pendant que la photo reste à l'écran, ordre au hasard si demandé.
 * Une seule photo en mémoire à la fois (plus la précédente pendant le fondu).
 */
@Composable
fun PhotoSlideshow(api: NeoApi, album: PhotoAlbum, modifier: Modifier = Modifier) {
    var current by remember { mutableStateOf<Slide?>(null) }
    // Taille de décodage : la vraie définition de la télé (4K) si la box a assez de mémoire pour deux photos
    // à la fois (le fondu), sinon la définition de l'interface (1080p sur la plupart des box).
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val target = remember {
        val metrics = ctx.resources.displayMetrics
        val ui = maxOf(metrics.widthPixels, metrics.heightPixels) to minOf(metrics.widthPixels, metrics.heightPixels)
        val mode = (ctx.getSystemService(android.content.Context.DISPLAY_SERVICE) as android.hardware.display.DisplayManager)
            .getDisplay(android.view.Display.DEFAULT_DISPLAY)?.mode
        val panel = mode?.let { maxOf(it.physicalWidth, it.physicalHeight) to minOf(it.physicalWidth, it.physicalHeight) } ?: ui
        if (panel.first > ui.first && Runtime.getRuntime().maxMemory() >= 384L * 1024 * 1024) panel else ui
    }
    LaunchedEffect(album) {
        var order = if (album.shuffle) album.ids.shuffled() else album.ids
        var i = 0
        var misses = 0
        while (order.isNotEmpty()) {
            val bmp = api.photoBitmap(order[i % order.size], target.first, target.second)
            if (bmp != null) {
                current = Slide.of(bmp, target.first.toFloat() / target.second)
                misses = 0
                delay(album.interval * 1000L)
            } else if (++misses >= order.size) {
                delay(60_000) // NeoHome injoignable : on réessaie plus tard, la dernière photo reste
                misses = 0
            }
            i++
            if (i % order.size == 0 && album.shuffle) order = album.ids.shuffled()
        }
    }
    Box(modifier.fillMaxSize().background(Color.Black)) {
        Crossfade(targetState = current, animationSpec = tween(1600), label = "diaporama") { slide ->
            if (slide != null) {
                val zoom = remember(slide) { Animatable(1f) }
                LaunchedEffect(slide) { zoom.animateTo(if (slide.backdrop != null) 1.03f else 1.07f, tween(album.interval * 1000 + 2000, easing = LinearEasing)) }
                Box(Modifier.fillMaxSize()) {
                    // Photo en hauteur ou en 4:3 : la même photo floutée et assombrie remplit l'écran derrière
                    slide.backdrop?.let { bg ->
                        Image(
                            bg, contentDescription = null, contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize().graphicsLayer {
                                scaleX = 1.15f * zoom.value
                                scaleY = 1.15f * zoom.value
                            },
                        )
                        Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.35f)))
                    }
                    Image(
                        slide.image, contentDescription = null,
                        contentScale = if (slide.backdrop != null) ContentScale.Fit else ContentScale.Crop,
                        modifier = Modifier.fillMaxSize().graphicsLayer {
                            scaleX = zoom.value
                            scaleY = zoom.value
                        },
                    )
                }
            }
        }
        // Lisibilité : l'heure en haut à gauche, la météo en haut à droite, le dock en bas
        Canvas(Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            drawRect(Brush.verticalGradient(0f to Color.Black.copy(alpha = 0.45f), 0.35f to Color.Transparent))
            drawRect(Brush.radialGradient(listOf(Color.Black.copy(alpha = 0.35f), Color.Transparent), center = Offset(w * 0.12f, h * 0.15f), radius = w * 0.45f))
            drawRect(Brush.verticalGradient(0.6f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.55f)))
        }
    }
}


/**
 * Une photo prête à afficher. En largeur, elle remplit l'écran ; en hauteur (prise au téléphone) ou carrée,
 * on la montre en entier et un fond flouté fait de la même photo remplit les côtés.
 */
class Slide private constructor(val image: ImageBitmap, val backdrop: ImageBitmap?) {
    companion object {
        fun of(bmp: android.graphics.Bitmap, screenRatio: Float): Slide {
            val ratio = bmp.width.toFloat() / bmp.height
            // Toute photo en largeur (16:9, mais aussi 4:3 et 3:2 de l'appareil photo) remplit l'écran ;
            // en hauteur, carrée ou panoramique très allongée : entière, sur fond flouté.
            val fits = ratio >= 1.25f && ratio <= screenRatio * 1.35f
            return Slide(bmp.asImageBitmap(), if (fits) null else blurred(bmp).asImageBitmap())
        }

        /** Flou bon marché : la photo réduite à 48 px de large, floutée (trois passes de moyenne), puis agrandie à l'affichage. */
        private fun blurred(src: android.graphics.Bitmap): android.graphics.Bitmap {
            val w = 48
            val h = maxOf(1, Math.round(48f * src.height / src.width))
            val small = android.graphics.Bitmap.createScaledBitmap(src, w, h, true)
            val px = IntArray(w * h)
            small.getPixels(px, 0, w, 0, 0, w, h)
            val tmp = IntArray(w * h)
            repeat(3) {
                boxPass(px, tmp, w, h, horizontal = true)
                boxPass(tmp, px, w, h, horizontal = false)
            }
            val out = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
            out.setPixels(px, 0, w, 0, 0, w, h)
            if (small !== src) small.recycle()
            return out
        }

        private fun boxPass(input: IntArray, output: IntArray, w: Int, h: Int, horizontal: Boolean, r: Int = 2) {
            val lines = if (horizontal) h else w
            val len = if (horizontal) w else h
            for (line in 0 until lines) {
                for (k in 0 until len) {
                    var a = 0; var rr = 0; var g = 0; var b = 0; var n = 0
                    for (d in -r..r) {
                        val j = (k + d).coerceIn(0, len - 1)
                        val c = input[if (horizontal) line * w + j else j * w + line]
                        a += c ushr 24 and 0xff; rr += c shr 16 and 0xff; g += c shr 8 and 0xff; b += c and 0xff; n++
                    }
                    output[if (horizontal) line * w + k else k * w + line] = (a / n shl 24) or (rr / n shl 16) or (g / n shl 8) or (b / n)
                }
            }
        }
    }
}
