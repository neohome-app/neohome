package fr.neovation.neohome.tv

import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.Image
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.CompositingStrategy
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.ui.unit.Dp
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** Écran d'accueil de la box : l'heure, 6 apps, et les pièces de la maison en fond. */
class LauncherActivity : ComponentActivity() {
    private var resumeTick by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContent { NeoTheme { LauncherScreen(resumeTick) } }
    }

    override fun onResume() {
        super.onResume()
        resumeTick++
    }
}

@Composable
private fun LauncherScreen(resumeTick: Int) {
    val ctx = LocalContext.current
    val api = remember { NeoApi.get(ctx) }
    val scope = rememberCoroutineScope()

    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    var homeError by remember { mutableStateOf<String?>(null) }
    var allApps by remember { mutableStateOf<List<AppEntry>>(emptyList()) }
    var favorites by remember { mutableStateOf<List<AppEntry>>(emptyList()) }
    var showAll by remember { mutableStateOf(false) }
    var refreshTick by remember { mutableIntStateOf(0) }
    val firstTile = remember { FocusRequester() }

    // Météo du moment (si la box est connectée à NeoHome), toutes les 10 minutes
    var home by remember { mutableStateOf<HomeData?>(null) }
    var wx by remember { mutableStateOf<Wx?>(null) }
    var album by remember { mutableStateOf<PhotoAlbum?>(null) }
    LaunchedEffect(resumeTick) {
        while (true) {
            if (api.hasSession) {
                try {
                    home = api.home()
                } catch (_: Exception) {
                }
                try {
                    // Ne change l'état que si la liste ou les réglages ont bougé (sinon le diaporama repartirait de zéro)
                    val a = api.photos()
                    if (a != album) album = a
                } catch (_: Exception) {
                }
            }
            try {
                wx = WeatherSource.get(api)
            } catch (_: Exception) {
            }
            delay(10 * 60_000L)
        }
    }

    // Horloge
    LaunchedEffect(Unit) {
        while (true) {
            now = System.currentTimeMillis()
            delay(5_000)
        }
    }
    // Apps : à chaque retour sur l'accueil (nouvelle app installée, usage qui change)
    LaunchedEffect(resumeTick) {
        val list = withContext(Dispatchers.Default) { Apps.all(ctx) }
        allApps = list
        favorites = withContext(Dispatchers.Default) { Apps.favorites(ctx, list) }
    }
    LaunchedEffect(favorites.isNotEmpty()) {
        if (favorites.isNotEmpty()) {
            try {
                firstTile.requestFocus()
            } catch (_: Exception) {
            }
        }
    }

    BackHandler(enabled = true) { if (showAll) showAll = false }

    fun launch(a: AppEntry) {
        try {
            ctx.startActivity(a.intent)
        } catch (e: Exception) {
            homeError = "Impossible d'ouvrir ${a.label}"
        }
    }

    Box(Modifier.fillMaxSize()) {
        // Fond : le ciel du moment (heure du jour et météo de la maison)
        val today = wx?.days?.firstOrNull()
        val photos = album
        if (photos != null && photos.enabled && photos.ids.isNotEmpty()) {
            // Les photos de la maison en diaporama (envoyées depuis l'iPhone ou le site)
            PhotoSlideshow(api, photos)
        } else {
            SkyBackground(now, wx?.now?.code ?: home?.outsideCode ?: home?.todayCode, today?.sunrise, today?.sunset)
        }
        if (showAll) {
            Box(Modifier.fillMaxSize().background(Color.Black.copy(alpha = 0.55f)))
            AllApps(allApps, onLaunch = { launch(it); showAll = false }, onDockChanged = {
                favorites = Apps.dock(ctx, allApps)
            })
        } else {
            // ----- En haut à gauche : l'heure et la date -----
            Column(
                modifier = Modifier
                    .align(Alignment.TopStart)
                    .padding(start = 56.dp, top = 36.dp),
            ) {
                Text(
                    SimpleDateFormat("HH:mm", Locale.FRENCH).format(Date(now)),
                    color = Color.White, fontSize = 128.sp, fontWeight = FontWeight.Bold, lineHeight = 130.sp,
                )
                Text(
                    SimpleDateFormat("EEEE d MMMM", Locale.FRENCH).format(Date(now))
                        .replaceFirstChar { it.titlecase(Locale.FRENCH) },
                    color = Color.White.copy(alpha = 0.85f), fontSize = 38.sp, fontWeight = FontWeight.SemiBold,
                )
            }

            // ----- En haut à droite : Toutes les apps · Réglages, et la météo du moment dessous -----
            Column(
                horizontalAlignment = Alignment.End,
                modifier = Modifier
                    .align(Alignment.TopEnd)
                    .padding(top = 44.dp, end = 56.dp),
            ) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                WhiteButton("Toutes les apps") { showAll = true }
                WhiteButton("Réglages") {
                    try {
                        ctx.startActivity(Intent(Settings.ACTION_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                    } catch (_: Exception) {
                    }
                }
            }
            if (home != null || wx != null) {
                Spacer(Modifier.height(16.dp))
                WeatherCard(home, wx) {
                    try {
                        ctx.startActivity(
                            Intent(ctx, MainActivity::class.java)
                                .putExtra("room", WEATHER)
                                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
                        )
                    } catch (_: Exception) {
                    }
                }
            }
            }

            // ----- En bas : le dock -----
            Dock(
                favorites,
                onLaunch = { launch(it) },
                firstFocus = firstTile,
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 26.dp),
            )
        }
    }
}

/** Carte météo compacte, en verre (comme le dock) : maintenant, min/max, soleil et 6 prochaines heures. OK ouvre la météo complète. */
@Composable
private fun WeatherCard(home: HomeData?, wx: Wx?, onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    val shape = RoundedCornerShape(22.dp)
    val hhmm = remember { SimpleDateFormat("HH:mm", Locale.FRENCH) }
    val hh = remember { SimpleDateFormat("HH'h'", Locale.FRENCH) }
    val now = wx?.now
    val temp = now?.temp ?: home?.outside
    val code = now?.code ?: home?.outsideCode ?: home?.todayCode
    val isDay = now?.isDay ?: true
    val today = wx?.days?.firstOrNull()
    val tmin = today?.tmin ?: home?.tmin
    val tmax = today?.tmax ?: home?.tmax
    Column(
        Modifier
            .width(430.dp)
            .graphicsLayer {
                val k = if (focused) 1.04f else 1f
                scaleX = k
                scaleY = k
            }
            .clip(shape)
            .background(
                Brush.verticalGradient(
                    listOf(Color.White.copy(alpha = if (focused) 0.22f else 0.14f), Color.White.copy(alpha = if (focused) 0.12f else 0.06f)),
                ),
            )
            .border(if (focused) 3.dp else 1.dp, if (focused) Color.White else Color.White.copy(alpha = 0.22f), shape)
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            .padding(horizontal = 22.dp, vertical = 16.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(weatherEmoji(code, isDay), fontSize = 46.sp)
            Spacer(Modifier.width(10.dp))
            Text(
                if (temp == null) "–" else "${Math.round(temp)}°",
                color = Color.White, fontSize = 54.sp, fontWeight = FontWeight.Bold, lineHeight = 56.sp,
            )
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text(weatherLabel(code), color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                val bits = listOfNotNull(
                    if (tmin != null && tmax != null) "↓ ${Math.round(tmin)}°  ↑ ${Math.round(tmax)}°" else null,
                    today?.sunset?.let { "🌇 ${hhmm.format(Date(it))}" },
                )
                if (bits.isNotEmpty()) Text(bits.joinToString("  ·  "), color = Color.White.copy(alpha = 0.8f), fontSize = 17.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
            }
        }
        val start = System.currentTimeMillis() - 30 * 60_000L
        val next = wx?.hours?.filter { it.t >= start }?.filterIndexed { i, _ -> i % 3 == 0 }?.drop(1)?.take(6).orEmpty()
        if (next.isNotEmpty()) {
            Spacer(Modifier.height(10.dp))
            Box(Modifier.fillMaxWidth().height(1.dp).background(Color.White.copy(alpha = 0.15f)))
            Spacer(Modifier.height(8.dp))
            Row(Modifier.fillMaxWidth()) {
                next.forEach { h ->
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.weight(1f)) {
                        Text(hh.format(Date(h.t)), color = Color.White.copy(alpha = 0.7f), fontSize = 14.sp, fontWeight = FontWeight.Bold)
                        Text(weatherEmoji(h.code, h.isDay), fontSize = 22.sp)
                        Text("${Math.round(h.temp)}°", color = Color.White, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                    }
                }
            }
        }
    }
}

/** Bouton blanc, texte noir. */
@Composable
private fun WhiteButton(text: String, onClick: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    Box(
        Modifier
            .graphicsLayer {
                val k = if (focused) 1.08f else 1f
                scaleX = k
                scaleY = k
            }
            .clip(RoundedCornerShape(50))
            .background(Color.White)
            .border(if (focused) 3.dp else 0.dp, if (focused) Neo.ember else Color.Transparent, RoundedCornerShape(50))
            .clickable(interactionSource = interaction, indication = null, onClick = onClick)
            .padding(horizontal = 22.dp, vertical = 10.dp),
    ) {
        Text(text, color = Color.Black, fontSize = 21.sp, fontWeight = FontWeight.Bold)
    }
}

/**
 * Dock 3D façon OS X 10.9 Mavericks : étagère de verre dépoli en perspective, reflets, voyant lumineux ; icônes en verre (transparence, reflet, liseré clair),
 * grossissement de l'icône choisie et de ses voisines, nom dans une bulle au-dessus.
 * Au-delà de 9 apps, le dock défile (carrousel) avec des points de page dessous, comme sur iOS.
 */
@Composable
private fun Dock(apps: List<AppEntry>, onLaunch: (AppEntry) -> Unit, firstFocus: FocusRequester, modifier: Modifier = Modifier) {
    var focusedIndex by remember { mutableIntStateOf(-1) }
    val icon = 88.dp
    val gap = 14.dp
    val maxVisible = 9
    val visible = minOf(apps.size, maxVisible).coerceAtLeast(1)
    val listState = rememberLazyListState()
    val pages = if (apps.size > maxVisible) (apps.size + maxVisible - 1) / maxVisible else 1
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Box(contentAlignment = Alignment.BottomCenter) {
            // L'étagère 3D façon OS X 10.9 Mavericks : verre dépoli clair en perspective,
            // liseré lumineux au fond, fine tranche avant, ombre douce dessous
            Canvas(
                Modifier
                    .matchParentSize()
                    .padding(top = 58.dp + icon - 18.dp),
            ) {
                val w = size.width
                val h = size.height
                val inset = w * 0.045f
                val lip = 3.dp.toPx()
                val depth = h - lip
                val surface = Path().apply {
                    moveTo(inset, 0f)
                    lineTo(w - inset, 0f)
                    lineTo(w, depth)
                    lineTo(0f, depth)
                    close()
                }
                // Ombre portée
                drawRect(
                    Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.45f), Color.Transparent), startY = h, endY = h + 14.dp.toPx()),
                    topLeft = Offset(0f, h),
                    size = Size(w, 14.dp.toPx()),
                )
                // Plateau de verre (plus opaque au fond, plus clair devant)
                drawPath(
                    surface,
                    Brush.verticalGradient(
                        listOf(Color(0xFFC9D3DE).copy(alpha = 0.55f), Color(0xFFE8EEF5).copy(alpha = 0.42f)),
                        startY = 0f, endY = depth,
                    ),
                )
                // Reflet horizontal dans le verre
                drawPath(
                    surface,
                    Brush.verticalGradient(
                        0f to Color.Transparent,
                        0.55f to Color.White.copy(alpha = 0.18f),
                        0.7f to Color.Transparent,
                        startY = 0f, endY = depth,
                    ),
                )
                // Liseré du fond
                drawLine(Color.White.copy(alpha = 0.9f), Offset(inset, 0.5f), Offset(w - inset, 0.5f), strokeWidth = 1.2f)
                // Bords latéraux
                drawLine(Color.White.copy(alpha = 0.35f), Offset(inset, 0f), Offset(0f, depth), strokeWidth = 1f)
                drawLine(Color.White.copy(alpha = 0.35f), Offset(w - inset, 0f), Offset(w, depth), strokeWidth = 1f)
                // Tranche avant
                drawRect(
                    Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.85f), Color(0xFF9AA6B4).copy(alpha = 0.8f)), startY = depth, endY = h),
                    topLeft = Offset(0f, depth),
                    size = Size(w, lip),
                )
            }
            LazyRow(
                state = listState,
                horizontalArrangement = Arrangement.spacedBy(gap),
                verticalAlignment = Alignment.Bottom,
                contentPadding = PaddingValues(horizontal = 26.dp),
                modifier = Modifier
                    .width(icon * visible + gap * (visible - 1) + 52.dp)
                    .padding(bottom = 8.dp),
            ) {
                itemsIndexed(apps, key = { _, a -> a.pkg }) { i, a ->
                    val dist = if (focusedIndex < 0) 9 else kotlin.math.abs(i - focusedIndex)
                    val target = when (dist) {
                        0 -> 1.4f
                        1 -> 1.13f
                        else -> 1f
                    }
                    val k by animateFloatAsState(target, label = "dock")
                    val interaction = remember { MutableInteractionSource() }
                    val focused by interaction.collectIsFocusedAsState()
                    LaunchedEffect(focused) {
                        if (focused) focusedIndex = i else if (focusedIndex == i) focusedIndex = -1
                    }
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        // Place libre au-dessus : l'icône grossie y déborde (pas de nom affiché, les logos suffisent)
                        Spacer(Modifier.width(icon).height(58.dp))
                        Box(
                            Modifier
                                .graphicsLayer {
                                    scaleX = k
                                    scaleY = k
                                    transformOrigin = TransformOrigin(0.5f, 1f)
                                }
                                .size(icon)
                                .then(if (i == 0) Modifier.focusRequester(firstFocus) else Modifier)
                                .clickable(interactionSource = interaction, indication = null) { onLaunch(a) },
                            contentAlignment = Alignment.Center,
                        ) {
                            GlassIcon(a, icon, focused)
                        }
                        // Reflet de l'icône dans le verre de l'étagère (fondu vers le transparent)
                        Box(
                            Modifier
                                .width(icon)
                                .height(icon * 0.30f)
                                .clipToBounds()
                                .graphicsLayer { compositingStrategy = CompositingStrategy.Offscreen }
                                .drawWithContent {
                                    drawContent()
                                    drawRect(
                                        Brush.verticalGradient(listOf(Color.Black, Color.Transparent)),
                                        blendMode = BlendMode.DstIn,
                                    )
                                },
                        ) {
                            Box(
                                Modifier
                                    .requiredSize(icon)
                                    .align(Alignment.TopCenter)
                                    .graphicsLayer {
                                        scaleX = k
                                        scaleY = -k
                                        alpha = 0.38f
                                        transformOrigin = TransformOrigin(0.5f, 0f)
                                    },
                            ) {
                                GlassIcon(a, icon, focused)
                            }
                        }
                        // Voyant lumineux sur l'avant de l'étagère, sous l'app choisie
                        Box(
                            Modifier
                                .width(icon * 0.5f)
                                .height(5.dp)
                                .background(
                                    Brush.radialGradient(
                                        listOf(
                                            Color.White.copy(alpha = if (focused) 0.95f else 0f),
                                            Color(0xFF9FD4FF).copy(alpha = if (focused) 0.5f else 0f),
                                            Color.Transparent,
                                        ),
                                    ),
                                ),
                        )
                        Gap(6.dp)
                    }
                }
            }
        }
        // Points de page du carrousel
        if (pages > 1) {
            val current = (listState.firstVisibleItemIndex + visible / 2) / maxVisible
            Gap(8.dp)
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                repeat(pages) { p ->
                    Box(
                        Modifier
                            .size(6.dp)
                            .clip(RoundedCornerShape(3.dp))
                            .background(Color.White.copy(alpha = if (p == current.coerceIn(0, pages - 1)) 0.9f else 0.3f)),
                    )
                }
            }
        }
    }
}

/** Icône en verre : plaque translucide, icône légèrement transparente au repos, reflet en haut, liseré clair. */
@Composable
private fun GlassIcon(a: AppEntry, size: Dp, focused: Boolean) {
    val shape = RoundedCornerShape(size * 0.26f)
    Box(
        Modifier
            .size(size)
            .clip(shape)
            .background(Color.White.copy(alpha = 0.10f)),
        contentAlignment = Alignment.Center,
    ) {
        val alpha = if (focused) 1f else 0.82f
        when {
            a.icon != null -> Image(
                a.icon, a.label, contentScale = ContentScale.Crop, alpha = alpha,
                modifier = Modifier.fillMaxSize(),
            )
            a.banner != null -> Image(
                a.banner, a.label, contentScale = ContentScale.Crop, alpha = alpha,
                modifier = Modifier.fillMaxSize(),
            )
            else -> Text(a.label.take(1), color = Neo.ink, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        }
        // Reflet : lumière douce sur la moitié haute
        Box(
            Modifier
                .fillMaxSize()
                .background(
                    Brush.verticalGradient(
                        0f to Color.White.copy(alpha = 0.28f),
                        0.45f to Color.White.copy(alpha = 0.06f),
                        0.5f to Color.Transparent,
                        1f to Color.Black.copy(alpha = 0.10f),
                    ),
                ),
        )
        // Liseré de verre
        Box(
            Modifier
                .fillMaxSize()
                .border(
                    1.dp,
                    Brush.verticalGradient(listOf(Color.White.copy(alpha = 0.6f), Color.White.copy(alpha = 0.1f))),
                    shape,
                ),
        )
    }
}

/** Tuile d'app (liste « Toutes les apps ») : bannière TV ou icône. */
@Composable
private fun AppTile(a: AppEntry, onClick: () -> Unit, modifier: Modifier = Modifier) {
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        TvFocusBox(
            onClick = onClick,
            radius = 12.dp,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(16f / 9f),
        ) {
            when {
                a.banner != null -> Image(a.banner, a.label, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                a.icon != null -> Image(a.icon, a.label, modifier = Modifier.size(56.dp))
                else -> Text(a.label, color = Neo.ink)
            }
        }
        Text(
            a.label, color = Neo.ink2, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
            textAlign = TextAlign.Center, modifier = Modifier.padding(top = 6.dp),
        )
    }
}

@Composable
private fun AllApps(apps: List<AppEntry>, onLaunch: (AppEntry) -> Unit, onDockChanged: () -> Unit) {
    val ctx = LocalContext.current
    var pinned by remember { mutableStateOf(Apps.pinned(ctx)) }
    Column(Modifier.padding(horizontal = 56.dp, vertical = 32.dp)) {
        Text("Toutes les apps", color = Neo.ink, fontSize = 30.sp, fontWeight = FontWeight.ExtraBold)
        Text(
            "OK pour ouvrir · coche « Dock » pour l'ajouter à la suite du dock · Retour pour revenir",
            color = Neo.ink2, fontSize = 14.sp,
        )
        Gap(20.dp)
        LazyVerticalGrid(
            columns = GridCells.Fixed(8),
            horizontalArrangement = Arrangement.spacedBy(18.dp),
            verticalArrangement = Arrangement.spacedBy(22.dp),
            contentPadding = PaddingValues(top = 8.dp, bottom = 40.dp),
        ) {
            items(apps, key = { it.pkg }) { a ->
                val interaction = remember { MutableInteractionSource() }
                val focused by interaction.collectIsFocusedAsState()
                val k by animateFloatAsState(if (focused) 1.15f else 1f, label = "app")
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(
                        Modifier
                            .graphicsLayer {
                                scaleX = k
                                scaleY = k
                            }
                            .clickable(interactionSource = interaction, indication = null) { onLaunch(a) },
                    ) {
                        GlassIcon(a, 72.dp, focused)
                    }
                    Gap(8.dp)
                    Text(
                        a.label, color = if (focused) Neo.ink else Neo.ink2, fontSize = 13.sp,
                        fontWeight = if (focused) FontWeight.Bold else FontWeight.Normal,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center,
                    )
                    Gap(6.dp)
                    if (a.pkg != ctx.packageName) {
                        val on = a.pkg in pinned
                        DockCheck(on) {
                            pinned = if (on) pinned - a.pkg else pinned + a.pkg
                            Apps.setPinned(ctx, pinned)
                            onDockChanged()
                        }
                    } else {
                        Text("toujours", color = Neo.ink3, fontSize = 11.sp, modifier = Modifier.padding(vertical = 4.dp))
                    }
                }
            }
        }
    }
}

/** Case « Dock » en verre. */
@Composable
private fun DockCheck(on: Boolean, onToggle: () -> Unit) {
    val interaction = remember { MutableInteractionSource() }
    val focused by interaction.collectIsFocusedAsState()
    Row(
        verticalAlignment = Alignment.CenterVertically,
        modifier = Modifier
            .clip(RoundedCornerShape(50))
            .background(if (on) Neo.ember.copy(alpha = 0.85f) else Color.White.copy(alpha = if (focused) 0.25f else 0.10f))
            .border(1.dp, if (focused) Color.White else Color.White.copy(alpha = 0.25f), RoundedCornerShape(50))
            .clickable(interactionSource = interaction, indication = null, onClick = onToggle)
            .padding(horizontal = 10.dp, vertical = 3.dp),
    ) {
        Text(if (on) "✓" else "＋", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.width(5.dp))
        Text("Dock", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
    }
}
