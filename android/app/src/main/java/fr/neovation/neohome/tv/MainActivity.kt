package fr.neovation.neohome.tv

import android.content.Intent
import android.os.Bundle
import android.util.Log
import android.view.KeyEvent
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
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
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/** L'application NeoHome pour la télé : piloter la maison à la télécommande, avec l'allure de l'app iPhone. */
class MainActivity : ComponentActivity() {
    private var openRoom by mutableStateOf<String?>(null)
    private var tabletToken by mutableStateOf<String?>(null)
    private var resumeTick by mutableIntStateOf(0)
    /** Micro de la télécommande : ouvrir l'assistant et écouter. */
    private var voiceTick by mutableIntStateOf(0)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        readIntent(intent)
        setContent {
            NeoTheme {
                NeoHomeApp(
                    openRoom = openRoom,
                    onRoomOpened = { openRoom = null },
                    tabletToken = tabletToken,
                    onTokenUsed = { tabletToken = null },
                    resumeTick = resumeTick,
                    voiceTick = voiceTick,
                )
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        readIntent(intent)
    }

    // Le bouton micro / recherche de la télécommande parle à la maison plutôt qu'à Google.
    override fun onSearchRequested(): Boolean {
        voiceTick++
        return true
    }

    // On prend les touches micro / recherche / assistant avant tout le reste de l'appli.
    override fun dispatchKeyEvent(event: KeyEvent): Boolean {
        Log.i("NeoKeys", "key ${event.keyCode} ${KeyEvent.keyCodeToString(event.keyCode)} action=${event.action}")
        if (event.keyCode in VOICE_KEYS) {
            if (event.action == KeyEvent.ACTION_DOWN && event.repeatCount == 0) voiceTick++
            return true
        }
        return super.dispatchKeyEvent(event)
    }

    private companion object {
        val VOICE_KEYS = setOf(KeyEvent.KEYCODE_SEARCH, KeyEvent.KEYCODE_VOICE_ASSIST, KeyEvent.KEYCODE_ASSIST)
    }

    override fun onResume() {
        super.onResume()
        resumeTick++
    }

    private fun readIntent(i: Intent?) {
        if (i == null) return
        i.getStringExtra("room")?.let { openRoom = it }
        // --es tab planning : ouvre un onglet (captures d'écran depuis le PC)
        i.getStringExtra("tab")?.let { openRoom = "__tab__$it" }
        // neohome://tablette?jeton=…  ou  --es jeton …
        val token = i.data?.getQueryParameter("jeton") ?: i.getStringExtra("jeton")
        if (!token.isNullOrBlank()) tabletToken = token
        i.getStringExtra("address")?.let { NeoApi.get(this).address = it }
    }
}

private enum class Tab(val label: String) { HOME("Accueil"), ROOMS("Pièces"), PLANNING("Planning"), SCENARIOS("Scénarios"), ASSISTANT("Assistant"), SETTINGS("Réglages") }

private fun tabIcon(t: Tab) = when (t) {
    Tab.HOME -> NeoIcons.Home
    Tab.ROOMS -> NeoIcons.Grid
    Tab.PLANNING -> NeoIcons.Calendar
    Tab.SCENARIOS -> NeoIcons.Scene
    Tab.ASSISTANT -> NeoIcons.Mic
    Tab.SETTINGS -> NeoIcons.Settings
}

private typealias Act = (String?, suspend () -> Unit) -> Unit

@Composable
private fun NeoHomeApp(
    openRoom: String?,
    onRoomOpened: () -> Unit,
    tabletToken: String?,
    onTokenUsed: () -> Unit,
    resumeTick: Int,
    voiceTick: Int,
) {
    val ctx = LocalContext.current
    val api = remember { NeoApi.get(ctx) }
    val scope = rememberCoroutineScope()

    var phase by remember { mutableStateOf("loading") } // loading, login, app
    var auth by remember { mutableStateOf<AuthInfo?>(null) }
    var bootError by remember { mutableStateOf<String?>(null) }
    var tab by remember { mutableStateOf(Tab.HOME) }
    var room by remember { mutableStateOf<String?>(null) }
    var home by remember { mutableStateOf<HomeData?>(null) }
    var heating by remember { mutableStateOf<HeatingData?>(null) }
    var linky by remember { mutableStateOf<Linky?>(null) }
    var message by remember { mutableStateOf<String?>(null) }
    var info by remember { mutableStateOf<String?>(null) }
    var bootTick by remember { mutableIntStateOf(0) }
    var scenarioEditing by remember { mutableStateOf(false) }
    var listenNow by remember { mutableStateOf(false) }

    suspend fun refresh() {
        try {
            home = api.home()
            heating = api.heating()
            linky = try {
                api.linky()
            } catch (_: ApiException) {
                null
            }
            message = null
        } catch (e: ApiException) {
            if (e.status == 401) phase = "login" else message = e.message
        }
    }

    fun act(done: String? = null, block: suspend () -> Unit) {
        scope.launch {
            try {
                block()
                Log.i("NeoAct", "ok : ${done ?: "action"}")
                info = done
                message = null
                refresh()
            } catch (e: Exception) {
                Log.w("NeoAct", "échec : ${e.message}", e)
                message = e.message
            }
        }
    }

    val sender = remember { SetpointSender(scope, api, onSent = { refresh() }, onError = { message = it }) }

    // Démarrage : lien de tablette éventuel, puis état de la connexion
    LaunchedEffect(tabletToken, bootTick) {
        phase = "loading"
        bootError = null
        if (tabletToken != null) {
            try {
                api.tablet(tabletToken)
                info = "Box connectée à NeoHome"
            } catch (e: Exception) {
                bootError = e.message
            }
            onTokenUsed()
        }
        // Coupure de courant : la box redémarre souvent avant le Wi-Fi ou le serveur NeoHome.
        // Tant que le serveur ne répond pas (et qu'on a une session), on réessaie au lieu d'afficher la connexion.
        var wait = 3_000L
        while (true) {
            try {
                val a = api.auth()
                auth = a
                phase = if (a.loggedIn) "app" else "login"
                break
            } catch (e: ApiException) {
                if (e.status != 0 || !api.hasSession) {
                    bootError = e.message
                    phase = "login"
                    break
                }
                bootError = "NeoHome ne répond pas encore… nouvel essai dans ${wait / 1000} s"
                phase = "waiting"
                delay(wait)
                wait = (wait * 2).coerceAtMost(60_000L)
            } catch (e: Exception) {
                bootError = e.message
                phase = "login"
                break
            }
        }
    }

    LaunchedEffect(phase, resumeTick) {
        if (phase != "app") return@LaunchedEffect
        while (true) {
            refresh()
            delay(15_000)
        }
    }

    LaunchedEffect(openRoom, phase) {
        if (openRoom != null && phase == "app") {
            if (openRoom.startsWith("__tab__")) {
                val t = Tab.entries.firstOrNull { it.name.equals(openRoom.removePrefix("__tab__"), ignoreCase = true) }
                if (t != null) tab = t
                room = null
            } else room = openRoom
            onRoomOpened()
        }
    }

    LaunchedEffect(voiceTick) {
        if (voiceTick > 0) {
            tab = Tab.ASSISTANT
            room = null
            listenNow = true
        }
    }

    // Le message vert disparaît tout seul
    LaunchedEffect(info) {
        if (info != null) {
            delay(4_000)
            info = null
        }
    }

    BackHandler(enabled = room != null) { room = null }

    Box(
        Modifier
            .fillMaxSize()
            .background(Brush.verticalGradient(listOf(Neo.bg2, Neo.bg))),
    ) {
        when (phase) {
            "loading" -> Text("NeoHome…", color = Neo.ink2, fontSize = 22.sp, modifier = Modifier.align(Alignment.Center))
            "waiting" -> Column(Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Text("Connexion à la maison…", color = Neo.ink, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                Gap(8.dp)
                Text(bootError ?: "", color = Neo.ink2, fontSize = 18.sp)
            }
            "login" -> LoginScreen(api, bootError) { bootTick++ }
            else -> Column(Modifier.fillMaxSize().padding(horizontal = 40.dp, vertical = 20.dp)) {
                val r = room
                if (r == null) {
                    if (!scenarioEditing) Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                        Text(
                            home?.site ?: auth?.site ?: "NeoHome",
                            color = Neo.ink, fontSize = 28.sp, fontWeight = FontWeight.ExtraBold,
                            modifier = Modifier.weight(1f),
                        )
                        TabBar(tab) { tab = it; info = null }
                    }
                    MessageLine(message)
                    MessageLine(info, error = false)
                    Gap(6.dp)
                    // Chaque onglet tient sur l'écran et le remplit : pas de défilement.
                    Column(Modifier.fillMaxSize()) {
                        when (tab) {
                            Tab.HOME -> HomeTab(home, heating, linky, sender, onOpen = { room = it }, act = ::act)
                            Tab.ROOMS -> RoomsTab(home, heating, linky, sender, onOpen = { room = it })
                            Tab.PLANNING -> PlanningTab(heating, act = ::act)
                            Tab.SCENARIOS -> ScenariosTab(api) { scenarioEditing = it }
                            Tab.ASSISTANT -> AssistantTab(
                                api, listenNow, onListened = { listenNow = false },
                                onOpenRoom = { room = it }, onChanged = { scope.launch { refresh() } },
                            )
                            Tab.SETTINGS -> SettingsTab(api, auth) {
                                scope.launch {
                                    api.logout()
                                    phase = "login"
                                }
                            }
                        }
                    }
                } else {
                    if (r == ENERGY || r == WEATHER) {
                        Column(Modifier.fillMaxSize()) {
                            if (r == ENERGY) EnergyScreen(home, linky, onBack = { room = null })
                            else WeatherScreen(home?.site ?: auth?.site, onBack = { room = null })
                        }
                    } else {
                        // Une pièce tient sur l'écran : pas de défilement, tout s'étire sur la hauteur.
                        Column(Modifier.fillMaxSize()) {
                            RoomDetail(r, home, heating, sender, message, info, onBack = { room = null }, act = ::act)
                        }
                    }
                }
            }
        }
        // Bouton assistant, toujours en bas à droite (comme sur l'appli web)
        if (phase == "app" && !scenarioEditing && room == null && tab != Tab.ASSISTANT) {
            TvFocusBox(
                onClick = { tab = Tab.ASSISTANT; room = null; info = null; listenNow = true },
                modifier = Modifier.align(Alignment.BottomEnd).padding(end = 36.dp, bottom = 28.dp).size(76.dp),
                shape = CircleShape, base = Neo.ember, border = Neo.ember, scaleOnFocus = 1.15f,
            ) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    NeoIcon(NeoIcons.Mic, Color.White, 38.dp)
                }
            }
        }
    }
}

/** Barre d'onglets en pilule, comme la barre du bas de l'iPhone. */
@Composable
private fun TabBar(current: Tab, onSelect: (Tab) -> Unit) {
    Row(
        Modifier
            .clip(RoundedCornerShape(50))
            .background(Neo.panel)
            .border(1.dp, Neo.line, RoundedCornerShape(50))
            .padding(5.dp),
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Tab.entries.forEach { t ->
            val sel = t == current
            TvFocusBox(
                onClick = { onSelect(t) }, shape = RoundedCornerShape(50),
                base = if (sel) Neo.bg else Color.Transparent, scaleOnFocus = 1.04f,
            ) {
                // 6 onglets à côté du nom de la maison : marges serrées pour tenir sur une ligne.
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 12.dp, vertical = 8.dp)) {
                    NeoIcon(tabIcon(t), if (sel) Neo.ember else Neo.ink, 20.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(t.label, color = if (sel) Neo.ember else Neo.ink, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                }
            }
        }
    }
}

// ---------------- Connexion ----------------

@Composable
private fun LoginScreen(api: NeoApi, initialError: String?, onLoggedIn: () -> Unit) {
    val scope = rememberCoroutineScope()
    var address by remember { mutableStateOf(api.address) }
    var email by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var error by remember { mutableStateOf(initialError) }
    var busy by remember { mutableStateOf(false) }
    val button = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        try {
            button.requestFocus()
        } catch (_: Exception) {
        }
    }
    val colors = OutlinedTextFieldDefaults.colors(
        focusedTextColor = Neo.ink, unfocusedTextColor = Neo.ink,
        focusedBorderColor = Neo.ember, unfocusedBorderColor = Neo.line2,
        focusedLabelColor = Neo.ember, unfocusedLabelColor = Neo.ink2,
        focusedContainerColor = Neo.panel, unfocusedContainerColor = Neo.panel,
    )
    Column(
        Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 240.dp, vertical = 40.dp),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            NeoIcon(NeoIcons.Home, Neo.ember, 40.dp)
            Spacer(Modifier.width(12.dp))
            Text("NeoHome", color = Neo.ink, fontSize = 36.sp, fontWeight = FontWeight.ExtraBold)
        }
        Text(
            "Connecte la box à ta maison. Le plus simple : un lien de tablette créé dans NeoHome (Réglages → Comptes).",
            color = Neo.ink2, fontSize = 15.sp,
        )
        Gap(18.dp)
        OutlinedTextField(
            address, { address = it }, label = { Text("Adresse du serveur") }, singleLine = true, colors = colors,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
            modifier = Modifier.fillMaxWidth(),
        )
        Gap(10.dp)
        OutlinedTextField(
            email, { email = it }, label = { Text("E-mail") }, singleLine = true, colors = colors,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email),
            modifier = Modifier.fillMaxWidth(),
        )
        Gap(10.dp)
        OutlinedTextField(
            password, { password = it }, label = { Text("Mot de passe") }, singleLine = true, colors = colors,
            visualTransformation = PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            modifier = Modifier.fillMaxWidth(),
        )
        MessageLine(error)
        Gap(12.dp)
        TvButton(if (busy) "Connexion…" else "Se connecter", {
            if (busy) return@TvButton
            busy = true
            error = null
            scope.launch {
                try {
                    api.address = address
                    api.login(email, password)
                    onLoggedIn()
                } catch (e: Exception) {
                    error = e.message
                } finally {
                    busy = false
                }
            }
        }, fontSize = 18.sp, selected = true, modifier = Modifier.fillMaxWidth().focusRequester(button))
    }
}

// ---------------- Accueil ----------------

private val MODES = listOf("home" to "Présent", "away" to "Absent", "frost" to "Hors-gel")

private fun modeIcon(m: String) = when (m) {
    "home" -> NeoIcons.Home
    "away" -> NeoIcons.Walk
    else -> NeoIcons.Snow
}

@Composable
private fun ColumnScope.HomeTab(
    home: HomeData?,
    heating: HeatingData?,
    linky: Linky?,
    sender: SetpointSender,
    onOpen: (String) -> Unit,
    act: Act,
) {
    val api = NeoApi.get(LocalContext.current)
    if (home == null) {
        Text("Chargement…", color = Neo.ink2, fontSize = 18.sp)
        return
    }
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.fillMaxWidth()) {
        HeroCard(home, Modifier.weight(1.15f), onWeather = { onOpen(WEATHER) })
        if (heating != null) {
            NeoCard(Modifier.weight(1f)) {
                Text("Maison", fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                Gap(12.dp)
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    MODES.forEach { (m, label) ->
                        val sel = heating.mode == m
                        TvFocusBox(
                            onClick = { act("Maison en $label") { api.setMode(m) } },
                            modifier = Modifier.weight(1f).height(78.dp),
                            selected = sel, selectedColor = Neo.ember, base = Neo.panel2,
                            border = if (sel) Neo.ember else Neo.line,
                        ) {
                            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                                NeoIcon(modeIcon(m), if (sel) Color.White else Neo.ink2, 24.dp)
                                Gap(4.dp)
                                Text(label, color = if (sel) Color.White else Neo.ink2, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
                Gap(10.dp)
                Text(
                    when (heating.mode) {
                        "away" -> "Maison en Absent : toutes les pièces passent en Éco."
                        "frost" -> "Maison en Hors-gel : les pièces restent au minimum."
                        else -> "Chaque pièce suit son planning ; les pièces sans planning gardent leur réglage."
                    },
                    color = Neo.ink2, fontSize = 14.sp,
                )
            }
        }
    }
    if (home.scenes.isNotEmpty()) {
        Gap(16.dp)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            // Absence / Hors-gel sont déjà les modes de la maison juste au-dessus : pas deux fois
            home.scenes.filterNot { isModeScene(it.name) }.take(6).forEach { s -> SceneChip(s) { act("Scène « ${s.name} » lancée") { api.applyScene(s.id) } } }
        }
    }
    SectionTitle("Pièces")
    RoomsGrid(homeLevels(home).flatMap { it.second }, home, linky, sender, onOpen, withEnergy = true, modifier = Modifier.fillMaxWidth().weight(1f))
    Gap(8.dp)
}

private fun isModeScene(name: String): Boolean {
    val n = java.text.Normalizer.normalize(name, java.text.Normalizer.Form.NFD).replace(Regex("\\p{M}+"), "").lowercase(Locale.FRENCH)
    return n.startsWith("absen") || Regex("^hors[- ]?gel").containsMatchIn(n)
}

/** Colonnes de la grille des pièces : deux lignes tant que possible, au plus 6 tuiles par ligne. */
private fun roomColumns(n: Int) = ((n + 1) / 2).coerceIn(3, 6)

/** Les pièces en tuiles, avec la tuile Énergie en premier. */
@Composable
private fun RoomsGrid(rooms: List<Room>, home: HomeData, linky: Linky?, sender: SetpointSender, onOpen: (String) -> Unit, withEnergy: Boolean, modifier: Modifier = Modifier) {
    // Les pièces arrivent déjà rangées (homeLevels) : l'ordre choisi sur le site, sans les pièces vides.
    val items: List<Room?> = (if (withEnergy) listOf<Room?>(null) else emptyList()) + rooms
    FillGrid(items, columns = roomColumns(items.size), modifier = modifier, gap = 14.dp) { r: Room?, mod: Modifier ->
        if (r == null) {
            EnergyTile(home, linky, onOpen = { onOpen(ENERGY) }, modifier = mod)
        } else {
            RoomTile(
                r, sender.pending[r.id],
                onMinus = { sender.bump(r.id, r.setpoint, -0.5) },
                onPlus = { sender.bump(r.id, r.setpoint, +0.5) },
                onOpen = { onOpen(r.id) },
                modifier = mod,
            )
        }
    }
}

private const val ENERGY = "__energie__"

/** Tuile Énergie : chaudière et électricité en bref (plus tard : solaire, batteries). */
@Composable
private fun EnergyTile(home: HomeData, linky: Linky?, onOpen: () -> Unit, modifier: Modifier = Modifier) {
    val b = home.boiler
    val c = if (b?.burnerOn == true) Neo.ember else Neo.amber
    val shape = RoundedCornerShape(Neo.cornerL)
    TvFocusBox(
        onClick = onOpen, shape = shape, base = Neo.panel, border = c.copy(alpha = 0.35f), scaleOnFocus = 1.03f,
        modifier = modifier.heightIn(min = 140.dp),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .background(Brush.linearGradient(listOf(c.copy(alpha = 0.22f), c.copy(alpha = 0.06f))))
                .padding(18.dp),
            verticalArrangement = Arrangement.SpaceEvenly,
        ) {
            // Une seule fois « Énergie », avec l'éclair ; « chaudière en marche » seulement quand le brûleur tourne
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.height(22.dp)) {
                if (b?.burnerOn == true) {
                    NeoIcon(NeoIcons.Fire, Neo.ember, 18.dp)
                    Spacer(Modifier.width(3.dp))
                    Text("chaudière en marche", color = Neo.ember, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                }
            }
            Row(verticalAlignment = Alignment.CenterVertically) {
                NeoIcon(NeoIcons.Bolt, c, 20.dp)
                Spacer(Modifier.width(6.dp))
                Text("Énergie", color = Neo.ink, fontSize = 21.sp, fontWeight = FontWeight.Bold)
            }
            Text(
                b?.watts?.let { "${it.toInt()} W" } ?: "–",
                color = c, fontSize = 46.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1,
            )
            Text(
                listOfNotNull(
                    "chaudière",
                    linky?.lastDayKWh?.let { String.format(Locale.FRENCH, "hier %.1f kWh", it) },
                ).joinToString(" · "),
                color = Neo.ink2, fontSize = 18.sp, maxLines = 1,
            )
        }
    }
}

/** Écran Énergie : la chaudière, le temps de brûleur et le fioul, l'électricité (Linky) ; plus tard le solaire et les batteries. */
@Composable
private fun ColumnScope.EnergyScreen(home: HomeData?, linky: Linky?, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val api = remember { NeoApi.get(ctx) }
    val back = remember { FocusRequester() }
    var report by remember { mutableStateOf<BoilerReport?>(null) }
    var fuel by remember { mutableStateOf<FuelInfo?>(null) }
    LaunchedEffect(Unit) {
        try {
            back.requestFocus()
        } catch (_: Exception) {
        }
        while (true) {
            report = try {
                api.boilerReport()
            } catch (_: Exception) {
                report
            }
            fuel = try {
                api.fuel()
            } catch (_: Exception) {
                fuel
            }
            delay(60_000)
        }
    }
    Box(Modifier.fillMaxWidth()) {
        RoundButton(NeoIcons.Back, onBack, size = 52.dp, modifier = Modifier.align(Alignment.CenterStart).focusRequester(back))
        Text("Énergie", color = Neo.ink, fontSize = 31.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.align(Alignment.Center))
    }
    Gap(14.dp)
    // Tout l'écran, sans défilement : les graphiques prennent la place qui reste.
    Row(horizontalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.fillMaxWidth().weight(1f)) {
        Column(Modifier.weight(1f).fillMaxHeight()) {
            home?.boiler?.let { BoilerCard(it) }
            Gap(14.dp)
            BurnerCard(report, Modifier.fillMaxWidth().weight(1f))
        }
        Column(Modifier.weight(1f).fillMaxHeight()) {
            FuelCard(fuel) { fuel = it }
            Gap(14.dp)
            ElectricityCard(linky, Modifier.fillMaxWidth().weight(1f))
        }
    }
    Gap(6.dp)
}

private fun hm(hours: Double): String {
    val m = Math.round(hours * 60).toInt()
    return if (m < 60) "$m min" else "${m / 60} h ${String.format(Locale.FRENCH, "%02d", m % 60)}"
}

/** Temps de brûleur : aujourd'hui, et jour par jour sur 14 jours. */
@Composable
private fun BurnerCard(r: BoilerReport?, modifier: Modifier = Modifier.fillMaxWidth()) {
    NeoCard(modifier) {
        Text("Temps de brûleur", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
        Text("Combien de temps la flamme tourne : c'est ce qui consomme le fioul", color = Neo.ink2, fontSize = 17.sp)
        Gap(12.dp)
        if (r == null) {
            Text("Chargement…", color = Neo.ink2, fontSize = 18.sp)
            return@NeoCard
        }
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatTile(
                "Aujourd'hui", r.todayBurnMinutes?.let { hm(it / 60.0) } ?: "–", Neo.ember,
                r.todayCycles?.let { "$it allumage${if (it > 1) "s" else ""}" }, Modifier.weight(1f),
            )
            val full = r.daily.dropLast(1).takeLast(7)
            val avg = if (full.isNotEmpty()) full.sumOf { it.second } / full.size else null
            StatTile("Moyenne / jour", avg?.let { hm(it) } ?: "–", Neo.ink, "${full.size} derniers jours", Modifier.weight(1f))
            StatTile(
                "Cycle moyen", r.avgCycleMinutes?.let { String.format(Locale.FRENCH, "%.1f min", it) } ?: "–", Neo.ink,
                "aujourd'hui", Modifier.weight(1f),
            )
        }
        if (r.daily.isNotEmpty()) {
            Gap(14.dp)
            val max = r.daily.maxOf { it.second }.coerceAtLeast(0.5)
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                modifier = Modifier.fillMaxWidth().weight(1f).heightIn(min = 50.dp),
            ) {
                r.daily.forEach { (_, h, _) ->
                    Column(Modifier.weight(1f).fillMaxHeight(), verticalArrangement = Arrangement.Bottom, horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(if (h > 0) String.format(Locale.FRENCH, "%.1f", h) else "", color = Neo.ink2, fontSize = 12.sp)
                        Box(
                            Modifier
                                .fillMaxWidth()
                                .fillMaxHeight((h / max).toFloat().coerceIn(0.02f, 1f) * 0.8f)
                                .clip(RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp))
                                .background(Neo.ember.copy(alpha = 0.85f)),
                        )
                    }
                }
            }
            Row(Modifier.fillMaxWidth()) {
                r.daily.forEach { (day, _, _) ->
                    Text(day.takeLast(2), color = Neo.ink3, fontSize = 12.sp, textAlign = TextAlign.Center, modifier = Modifier.weight(1f))
                }
            }
            Text("heures de brûleur par jour", color = Neo.ink3, fontSize = 14.sp)
        }
    }
}

/** Fioul : tout vient du serveur NeoHome (même calcul que le site et l'iPhone) ; relevé de jauge et livraison. */
@Composable
private fun FuelCard(f: FuelInfo?, onUpdated: (FuelInfo) -> Unit) {
    val ctx = LocalContext.current
    val api = remember { NeoApi.get(ctx) }
    val scope = rememberCoroutineScope()
    val shortFmt = SimpleDateFormat("EEE d MMM 'à' HH:mm", Locale.FRENCH)
    val dayFmt = SimpleDateFormat("d MMM", Locale.FRENCH)
    var entry by remember(f?.lastReadingAt) { mutableStateOf(((f?.liters ?: f?.lastReadingL ?: 500.0) / 10.0).let { Math.round(it) * 10.0 }) }
    var error by remember { mutableStateOf<String?>(null) }
    fun send(kind: String) {
        scope.launch {
            error = try {
                onUpdated(api.addFuelReading(entry, kind))
                null
            } catch (e: Exception) {
                e.message ?: "Enregistrement impossible"
            }
        }
    }
    NeoCard(Modifier.fillMaxWidth()) {
        Text("Réserve de fioul", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
        if (f == null) {
            Text("Chargement…", color = Neo.ink2, fontSize = 17.sp)
            return@NeoCard
        }
        if (f.summary.isNotBlank()) Text(f.summary, color = Neo.ink2, fontSize = 17.sp)
        Gap(12.dp)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            StatTile(
                "Dans la cuve", f.liters?.let { "≈ ${Math.round(it)} L" } ?: "?", Color(0xFF5BC8F5),
                f.pct?.let { "$it % de la cuve" } ?: "estimation", Modifier.weight(1f),
            )
            StatTile(
                "Débit brûleur", f.rateLph?.let { String.format(Locale.FRENCH, "%.2f L/h", it) } ?: "?", Neo.ink,
                when (f.rateSource) { "override" -> "réglé à la main"; "learned" -> "mesuré"; else -> "après un 2e relevé" }, Modifier.weight(1f),
            )
            StatTile(
                "Réserve ${f.reserve.toInt()} L", f.reserveAt?.let { dayFmt.format(it) } ?: "?", Neo.ember,
                f.daysToReserve?.let { "dans ≈ $it jours" }, Modifier.weight(1f),
            )
        }
        Gap(8.dp)
        Text(
            listOfNotNull(
                f.litersPerDay?.let { String.format(Locale.FRENCH, "≈ %.1f L/jour (7 jours)", it) },
                if (f.learnedLiters != null && f.learnedHours != null) String.format(Locale.FRENCH, "débit appris : %.0f L en %.1f h de brûleur", f.learnedLiters, f.learnedHours) else null,
                f.lastReadingL?.let { l -> f.lastReadingAt?.let { "dernier relevé ${l.toInt()} L ${shortFmt.format(it)}" } },
            ).joinToString(" · "),
            color = Neo.ink2, fontSize = 16.sp,
        )
        Gap(12.dp)
        Text("Relevé de la jauge", fontSize = 18.sp, fontWeight = FontWeight.Bold)
        Gap(6.dp)
        Row(verticalAlignment = Alignment.CenterVertically) {
            RoundButton(NeoIcons.Minus, { entry = (entry - 5).coerceAtLeast(0.0) }, size = 40.dp)
            Text("${entry.toInt()} L", fontSize = 31.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(horizontal = 16.dp))
            RoundButton(NeoIcons.Plus, { entry = (entry + 5).coerceAtMost(5000.0) }, size = 40.dp)
            Spacer(Modifier.width(16.dp))
            TvButton("Enregistrer le relevé", { send("reading") }, selected = true, fontSize = 17.sp)
            Spacer(Modifier.width(10.dp))
            TvButton("Livraison de fioul", { send("refill") }, fontSize = 17.sp)
        }
        error?.let { Text(it, color = Neo.ember, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp)) }
        Text(
            "Les relevés sont enregistrés dans NeoHome : le site, l'iPhone et la box affichent le même calcul.",
            color = Neo.ink3, fontSize = 14.sp, modifier = Modifier.padding(top = 6.dp),
        )
    }
}

@Composable
private fun ElectricityCard(l: Linky?, modifier: Modifier = Modifier.fillMaxWidth()) {
    NeoCard(modifier) {
        Text("Électricité", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
        Text("Ton compteur Linky, relevé chaque matin chez Enedis", color = Neo.ink2, fontSize = 17.sp)
        Gap(12.dp)
        if (l == null || !l.configured) {
            Text(
                "Linky pas encore relié : ça se fait une fois sur le site NeoHome.",
                color = Neo.ink2, fontSize = 19.sp,
            )
            return@NeoCard
        }
        val yellow = Color(0xFFF5B700)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            val day = l.lastDay?.let {
                try {
                    SimpleDateFormat("EEEE d MMMM", Locale.FRENCH).format(SimpleDateFormat("yyyy-MM-dd", Locale.FRENCH).parse(it)!!)
                } catch (_: Exception) {
                    it
                }
            } ?: "Hier"
            StatTile(day, l.lastDayKWh?.let { String.format(Locale.FRENCH, "%.1f kWh", it) } ?: "–", yellow,
                l.peakKVA?.let { String.format(Locale.FRENCH, "pic à %.1f kVA", it) }, Modifier.weight(1f))
            StatTile("Ce mois-ci", l.monthKWh?.let { String.format(Locale.FRENCH, "%.1f kWh", it) } ?: "–", Neo.ink,
                l.trendPercent?.let { "${if (it >= 0) "+" else ""}$it % sur un an" }, Modifier.weight(1f))
            StatTile("Depuis janvier", l.yearKWh?.let { "${it.toInt()} kWh" } ?: "–", Neo.ink, null, Modifier.weight(1f))
            StatTile("Index compteur", l.indexKWh?.let { String.format(Locale.FRENCH, "%,d kWh", it.toInt()) } ?: "–", Neo.ink, null, Modifier.weight(1f))
        }
        val days = l.daily.takeLast(30)
        if (days.isNotEmpty()) {
            Gap(16.dp)
            Text("Jour par jour (30 jours)", fontSize = 18.sp, fontWeight = FontWeight.Bold, color = Neo.ink2)
            Gap(8.dp)
            val max = days.maxOf { it.second }.coerceAtLeast(0.1)
            Row(
                verticalAlignment = Alignment.Bottom,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                modifier = Modifier.fillMaxWidth().weight(1f).heightIn(min = 50.dp),
            ) {
                days.forEach { (_, v) ->
                    Box(
                        Modifier
                            .weight(1f)
                            .fillMaxHeight((v / max).toFloat().coerceIn(0.02f, 1f))
                            .clip(RoundedCornerShape(topStart = 3.dp, topEnd = 3.dp))
                            .background(yellow.copy(alpha = 0.85f)),
                    )
                }
            }
            Text(
                String.format(Locale.FRENCH, "max %.1f kWh", max),
                color = Neo.ink3, fontSize = 14.sp,
            )
        }
        l.lastError?.let { MessageLine("Dernier relevé : $it") }
    }
}

@Composable
private fun StatTile(label: String, value: String, color: Color, sub: String?, modifier: Modifier) {
    Column(
        modifier
            .clip(RoundedCornerShape(Neo.cornerM))
            .background(Neo.bg2)
            .border(1.dp, Neo.line, RoundedCornerShape(Neo.cornerM))
            .padding(14.dp),
    ) {
        Text(label.uppercase(Locale.FRENCH), color = Neo.ink2, fontSize = 14.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
        Gap(4.dp)
        Text(value, color = color, fontSize = 29.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
        sub?.let { Text(it, color = Neo.ink2, fontSize = 16.sp, maxLines = 1) }
    }
}

/** Dedans / dehors, chacun de la couleur de sa température. */
@Composable
private fun HeroCard(home: HomeData, modifier: Modifier = Modifier, onWeather: (() -> Unit)? = null) {
    NeoCard(modifier) {
        Row {
            Column(Modifier.weight(1f)) {
                Text("Dedans", color = Neo.ink2, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                Text(temp(home.indoor), color = thermal(home.indoor), fontSize = 56.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
                Text("moyenne des pièces chauffées", color = Neo.ink3, fontSize = 13.sp)
            }
            Column(Modifier.weight(1f), horizontalAlignment = Alignment.End) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    NeoIcon(NeoIcons.Sun, Neo.amber, 16.dp)
                    Spacer(Modifier.width(6.dp))
                    Text("Dehors", color = Neo.ink2, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                }
                Text(temp(home.outside), color = thermal(home.outside), fontSize = 56.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
                val minmax = if (home.tmin != null && home.tmax != null) " · ${temp(home.tmin, 0)} / ${temp(home.tmax, 0)}" else ""
                Text(weatherLabel(home.outsideCode ?: home.todayCode) + minmax, color = Neo.ink2, fontSize = 13.sp, textAlign = TextAlign.End)
            }
        }
        Gap(14.dp)
        Box(
            Modifier
                .fillMaxWidth()
                .height(8.dp)
                .clip(RoundedCornerShape(4.dp))
                .background(Brush.horizontalGradient(listOf(thermal(home.indoor), thermal(home.outside)))),
        )
        if (onWeather != null) {
            Gap(12.dp)
            TvButton("Météo · 16 jours, soleil et lune", onWeather, icon = NeoIcons.Sun, tint = Neo.amber, fontSize = 15.sp, padV = 8.dp)
        }
    }
}

@Composable
private fun BoilerTile(label: String, value: String, color: Color, icon: androidx.compose.ui.graphics.vector.ImageVector, modifier: Modifier) {
    Column(
        modifier
            .clip(RoundedCornerShape(Neo.cornerM))
            .background(Neo.bg2)
            .padding(horizontal = 16.dp, vertical = 12.dp),
    ) {
        Text(label.uppercase(Locale.FRENCH), color = Neo.ink2, fontSize = 16.sp, fontWeight = FontWeight.ExtraBold)
        Gap(4.dp)
        Row(verticalAlignment = Alignment.CenterVertically) {
            NeoIcon(icon, color, 22.dp)
            Spacer(Modifier.width(6.dp))
            Text(value, color = color, fontSize = 26.sp, fontWeight = FontWeight.ExtraBold)
        }
    }
}

/** Chaudière : courant, brûleur, conso, et les allumages de la dernière heure. */
@Composable
private fun BoilerCard(b: Boiler) {
    NeoCard(Modifier.fillMaxWidth()) {
        Text("Chaudière", fontSize = 24.sp, fontWeight = FontWeight.ExtraBold)
        Gap(12.dp)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            BoilerTile(
                "Courant", if (b.powered == false) "Non" else "Oui",
                if (b.powered == false) Neo.alert else Neo.moss, NeoIcons.Bolt, Modifier.weight(1f),
            )
            BoilerTile(
                "Brûleur", if (b.burnerOn == true) "EN MARCHE" else "INACTIF",
                if (b.burnerOn == true) Neo.ember else Neo.ink2, NeoIcons.Fire, Modifier.weight(1f),
            )
            BoilerTile(
                "Conso.", b.watts?.let { "${it.toInt()} W" } ?: "–",
                Neo.ink, NeoIcons.Thermo, Modifier.weight(1f),
            )
        }
        b.headline?.let {
            Gap(12.dp)
            Text(it, fontSize = 23.sp, fontWeight = FontWeight.Bold, color = Neo.ink)
        }
        val now = System.currentTimeMillis()
        val hourAgo = now - 3_600_000L
        val starts = b.starts.filter { it >= hourAgo }
        Gap(12.dp)
        Box(
            Modifier
                .fillMaxWidth()
                .height(22.dp)
                .clip(RoundedCornerShape(11.dp))
                .background(Neo.bg2),
        ) {
            // Un trait braise par allumage, placé sur l'heure écoulée
            Row(Modifier.fillMaxSize()) {
                var last = 0f
                starts.sorted().forEach { s ->
                    val pos = ((s - hourAgo) / 3_600_000.0).toFloat().coerceIn(0.01f, 0.99f)
                    val w = (pos - last).coerceAtLeast(0.0001f)
                    Spacer(Modifier.weight(w))
                    Box(
                        Modifier
                            .width(4.dp)
                            .fillMaxSize()
                            .padding(vertical = 3.dp)
                            .clip(RoundedCornerShape(2.dp))
                            .background(Neo.ember),
                    )
                    last = pos
                }
                Spacer(Modifier.weight((1f - last).coerceAtLeast(0.0001f)))
            }
        }
        Row(Modifier.fillMaxWidth().padding(top = 4.dp)) {
            Text("il y a 1 h", color = Neo.ink2, fontSize = 16.sp, modifier = Modifier.weight(1f))
            Text(
                "${starts.size} allumage${if (starts.size > 1) "s" else ""}",
                color = Neo.ink2, fontSize = 16.sp, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f), textAlign = TextAlign.Center,
            )
            Text("maintenant", color = Neo.ink2, fontSize = 16.sp, modifier = Modifier.weight(1f), textAlign = TextAlign.End)
        }
        if (b.idleW != null && b.activeW != null) {
            Gap(6.dp)
            Text("Au repos ≈ ${b.idleW.toInt()} W · en chauffe ≈ ${b.activeW.toInt()} W", color = Neo.ink2, fontSize = 17.sp)
        }
    }
}

// ---------------- Pièces ----------------

private fun hhmm(ms: Double?): String = if (ms == null) "" else SimpleDateFormat("HH:mm", Locale.FRENCH).format(Date(ms.toLong()))

private fun sourceText(h: RoomHeating?): String {
    if (h == null) return ""
    val t = h.target
    return when {
        h.hasOverride -> "Réglage temporaire jusqu'à ${hhmm(h.overrideUntil)}, puis retour au planning."
        t?.source == "mode" -> "Réglée par le mode de la maison."
        t?.source == "arrival" -> "Préchauffage avant l'arrivée."
        h.programName != null -> "Suit le planning « ${h.programName} »."
        else -> "Pas de planning : consigne fixe."
    }
}

@Composable
private fun ColumnScope.RoomsTab(home: HomeData?, heating: HeatingData?, linky: Linky?, sender: SetpointSender, onOpen: (String) -> Unit) {
    if (home == null) {
        Text("Chargement…", color = Neo.ink2, fontSize = 18.sp)
        return
    }
    Text("Pièces", fontSize = 34.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(bottom = 6.dp))
    val floors = homeLevels(home)
    if (floors.size <= 1) {
        RoomsGrid(floors.flatMap { it.second }, home, linky, sender, onOpen, withEnergy = true, modifier = Modifier.fillMaxWidth().weight(1f))
    } else {
        // Un bloc par étage, toutes les tuiles de la même taille (jamais écrasées) : si ça dépasse l'écran,
        // la page défile toute seule en suivant la sélection de la télécommande.
        val cols = floors.mapIndexed { i, (_, l) -> l.size + if (i == 0) 1 else 0 }.max().coerceIn(3, 4)
        Column(Modifier.fillMaxWidth().weight(1f).verticalScroll(rememberScrollState())) {
            floors.forEachIndexed { i, (floor, list) ->
                if (floor.isNotBlank()) {
                    Text(floor, color = Neo.ink, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(top = if (i == 0) 4.dp else 14.dp, bottom = 8.dp))
                }
                val items: List<Room?> = (if (i == 0) listOf<Room?>(null) else emptyList()) + list
                Grid(items, columns = cols, gap = 14.dp) { r: Room?, mod: Modifier ->
                    val m = mod.height(ROOM_TILE_H)
                    if (r == null) {
                        EnergyTile(home, linky, onOpen = { onOpen(ENERGY) }, modifier = m)
                    } else {
                        RoomTile(
                            r, sender.pending[r.id],
                            onMinus = { sender.bump(r.id, r.setpoint, -0.5) },
                            onPlus = { sender.bump(r.id, r.setpoint, +0.5) },
                            onOpen = { onOpen(r.id) },
                            modifier = m,
                        )
                    }
                }
            }
            // De la place sous la dernière ligne pour qu'elle ne passe pas sous le bouton micro
            Spacer(Modifier.height(96.dp))
        }
    }
}

/** Hauteur d'une tuile de pièce dans l'onglet Pièces : nom, température en grand et consigne y tiennent toujours. */
private val ROOM_TILE_H = 176.dp

@Composable
private fun ColumnScope.RoomDetail(
    id: String,
    home: HomeData?,
    heating: HeatingData?,
    sender: SetpointSender,
    message: String?,
    info: String?,
    onBack: () -> Unit,
    act: Act,
) {
    val r = home?.rooms?.firstOrNull { it.id == id }
    val h = heating?.room(id)
    val back = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        try {
            back.requestFocus()
        } catch (_: Exception) {
        }
    }
    Box(Modifier.fillMaxWidth()) {
        RoundButton(NeoIcons.Back, onBack, size = 46.dp, modifier = Modifier.align(Alignment.CenterStart).focusRequester(back))
        // Nom et température de la pièce, comme l'en-tête du site
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.align(Alignment.Center)) {
            Text(r?.name ?: h?.name ?: id, color = Neo.ink, fontSize = 31.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
            r?.temperature?.let {
                Spacer(Modifier.width(18.dp))
                Text(temp(it), color = thermal(it), fontSize = 31.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
            }
        }
    }
    MessageLine(message)
    MessageLine(info, error = false)
    if (r == null) {
        Text("Chargement…", color = Neo.ink2, fontSize = 23.sp)
        return
    }
    Gap(14.dp)
    // Dans l'ordre du site : Actionneurs, Chauffage, Planning (un bloc vide disparaît). Tout tient sur l'écran :
    // les blocs en colonnes, des pages au-delà (RoomPages).
    val heatCards = if (r.heaters > 0) listOf(PageCard("consigne") { m -> RoomSetpointCard(id, r, h, sender, m) }) else emptyList()
    // Le planning tient dans une bande fine en bas : la place va aux prises et au chauffage.
    val band: (@Composable (Modifier) -> Unit)? = if (r.heaters > 0 && heating != null) {
        { m -> PlanningBand(id, h, heating, act, m) }
    } else {
        null
    }
    RoomPages(id, h, heatCards, band, act)
    Gap(6.dp)
}

/** Préréglage jusqu'au prochain créneau (Confort, Éco, Nuit, Hors-gel), et le retour au planning. */
@Composable
private fun PresetsCard(id: String, h: RoomHeating?, heating: HeatingData, act: Act, modifier: Modifier) {
    val api = NeoApi.get(LocalContext.current)
    NeoCard(modifier) {
        Text("Préréglage", color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Text("jusqu'au prochain créneau", color = Neo.ink3, fontSize = 17.sp, maxLines = 1)
        Gap(12.dp)
        FillGrid(PRESETS, columns = 1, modifier = Modifier.fillMaxWidth().weight(1f)) { p: String, m: Modifier ->
            val sel = h?.overridePreset == p
            val c = presetColor(p)
            TvFocusBox(
                onClick = { act("${presetLabel(p)} demandé") { api.setPreset(id, p) } },
                modifier = m,
                selected = sel, selectedColor = c.copy(alpha = 0.3f), base = Neo.panel2,
                border = if (sel) c else Neo.line,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp)) {
                    NeoIcon(presetIcon(p), c, 30.dp)
                    Spacer(Modifier.width(10.dp))
                    Text(presetLabel(p), fontSize = 25.sp, fontWeight = FontWeight.Bold, color = Neo.ink, maxLines = 1, modifier = Modifier.weight(1f))
                    Text(tempC(heating.temps.value(p)), color = Neo.ink2, fontSize = 21.sp, maxLines = 1)
                }
            }
        }
        if (h?.hasOverride == true) {
            Gap(10.dp)
            TvButton("Revenir au planning", { act("Retour au planning") { api.clearOverride(id) } }, icon = NeoIcons.Calendar, fontSize = 21.sp, padV = 10.dp, modifier = Modifier.fillMaxWidth())
        }
    }
}

/** Planning de la pièce : manuel ou l'un des plannings, et la semaine du planning choisi. */
@Composable
private fun ProgramCard(id: String, h: RoomHeating?, heating: HeatingData, act: Act, modifier: Modifier) {
    val api = NeoApi.get(LocalContext.current)
    val current = heating.programs.firstOrNull { it.id == h?.programId }
    NeoCard(modifier) {
        Text("Planning de la pièce", color = Neo.ink, fontSize = 23.sp, fontWeight = FontWeight.Bold, maxLines = 1)
        Text(sourceText(h), color = Neo.ink2, fontSize = 18.sp, maxLines = 2)
        Gap(12.dp)
        val choices: List<Pair<String?, String>> = listOf<Pair<String?, String>>(null to "Manuel") + heating.programs.map { it.id to it.name }
        FillGrid(choices, columns = if (choices.size > 4) 3 else 2, modifier = Modifier.fillMaxWidth().weight(0.8f)) { choice: Pair<String?, String>, m: Modifier ->
            val (pid, name) = choice
            TvButton(
                name, { act(if (pid == null) "Réglage manuel" else "Planning « $name »") { api.assignProgram(id, pid) } },
                modifier = m, selected = h != null && h.programId == pid,
                icon = if (pid == null) NeoIcons.Thermo else NeoIcons.Calendar, fontSize = 22.sp, padH = 10.dp, padV = 6.dp,
            )
        }
        Gap(16.dp)
        if (current != null) {
            SmallLabel("La semaine de « ${current.name} »")
            Column(Modifier.fillMaxWidth().weight(1.2f)) {
                for (d in 1..7) DayBar(current, d, Modifier.fillMaxWidth().weight(1f))
                Row(Modifier.fillMaxWidth().padding(start = 52.dp)) {
                    listOf("0 h", "6 h", "12 h", "18 h", "24 h").forEachIndexed { i, label ->
                        Text(label, color = Neo.ink3, fontSize = 14.sp, textAlign = if (i == 0) TextAlign.Start else if (i == 4) TextAlign.End else TextAlign.Center, modifier = Modifier.weight(1f))
                    }
                }
            }
        } else {
            Box(Modifier.fillMaxWidth().weight(1.2f), contentAlignment = Alignment.Center) {
                Text("Réglage manuel : la consigne reste celle que tu choisis.", color = Neo.ink2, fontSize = 20.sp, textAlign = TextAlign.Center)
            }
        }
    }
}

/**
 * Bande du planning, sur toute la largeur en bas de la pièce : préréglages (Confort, Éco, Nuit, Hors-gel)
 * à gauche, choix du planning à droite, et la journée d'aujourd'hui du planning choisi.
 */
@Composable
private fun PlanningBand(id: String, h: RoomHeating?, heating: HeatingData, act: Act, modifier: Modifier) {
    val api = NeoApi.get(LocalContext.current)
    val current = heating.programs.firstOrNull { it.id == h?.programId }
    val choices: List<Pair<String?, String>> = listOf<Pair<String?, String>>(null to "Manuel") + heating.programs.map { it.id to it.name }
    NeoCard(modifier, padding = 14.dp) {
        Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(24.dp)) {
            Column(Modifier.weight(1.15f).fillMaxHeight()) {
                Text("Préréglage · jusqu'au prochain créneau", color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Gap(8.dp)
                Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    PRESETS.forEach { p ->
                        val sel = h?.overridePreset == p
                        val c = presetColor(p)
                        TvFocusBox(
                            onClick = { act("${presetLabel(p)} demandé") { api.setPreset(id, p) } },
                            modifier = Modifier.weight(1f).fillMaxHeight(),
                            selected = sel, selectedColor = c.copy(alpha = 0.3f), base = Neo.panel2,
                            border = if (sel) c else Neo.line,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = 10.dp)) {
                                NeoIcon(presetIcon(p), c, 26.dp)
                                Spacer(Modifier.width(8.dp))
                                Column {
                                    Text(presetLabel(p), fontSize = 21.sp, fontWeight = FontWeight.Bold, color = Neo.ink, maxLines = 1)
                                    Text(tempC(heating.temps.value(p)), color = Neo.ink2, fontSize = 17.sp, maxLines = 1)
                                }
                            }
                        }
                    }
                    if (h?.hasOverride == true) {
                        TvButton(
                            "Revenir au planning", { act("Retour au planning") { api.clearOverride(id) } },
                            icon = NeoIcons.Calendar, fontSize = 18.sp, padV = 6.dp, modifier = Modifier.weight(1.2f).fillMaxHeight(),
                        )
                    }
                }
            }
            Column(Modifier.weight(1f).fillMaxHeight()) {
                Text("Planning · ${sourceText(h)}", color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold, maxLines = 1)
                Gap(8.dp)
                Row(Modifier.fillMaxWidth().weight(1f), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    choices.forEach { (pid, name) ->
                        TvButton(
                            name, { act(if (pid == null) "Réglage manuel" else "Planning « $name »") { api.assignProgram(id, pid) } },
                            modifier = Modifier.weight(1f).fillMaxHeight(), selected = h != null && h.programId == pid,
                            icon = if (pid == null) NeoIcons.Thermo else NeoIcons.Calendar, fontSize = 19.sp, padH = 8.dp, padV = 6.dp,
                        )
                    }
                }
            }
        }
        if (current != null) {
            // Aujourd'hui dans le planning choisi
            val dow = java.util.Calendar.getInstance().get(java.util.Calendar.DAY_OF_WEEK)
            val today = if (dow == java.util.Calendar.SUNDAY) 7 else dow - 1
            Gap(6.dp)
            DayBar(current, today, Modifier.fillMaxWidth().height(30.dp))
        }
    }
}

@Composable
private fun SmallLabel(text: String) {
    Text(text, color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.padding(bottom = 6.dp))
}

/** Température de la pièce et consigne − / +, en une seule carte. */
@Composable
private fun RoomSetpointCard(id: String, r: Room, h: RoomHeating?, sender: SetpointSender, modifier: Modifier = Modifier.fillMaxWidth()) {
    val setpoint = sender.pending[id] ?: r.setpoint
    val color = thermal(r.temperature)
    NeoCard(modifier, tint = color.copy(alpha = 0.45f), padding = 20.dp,
        background = Brush.verticalGradient(listOf(color.copy(alpha = 0.16f), color.copy(alpha = 0.03f)))) {
        // La température de la pièce est déjà dans l'en-tête : la carte ne montre que la consigne.
        Spacer(Modifier.weight(1f))
        if (r.heaters == 0 || setpoint == null) {
            Text("Pas de radiateur piloté dans cette pièce.", color = Neo.ink2, fontSize = 20.sp)
        } else {
        // La consigne en grand, − / + dessous : la carte a la largeur d'une colonne.
        Text(
            tempC(setpoint), color = Neo.ember, fontSize = 76.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1,
            textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
        )
        Text(
            if (sender.pending[id] != null) "envoi…" else if (r.heating) "consigne · chauffe" else "consigne",
            color = if (r.heating && sender.pending[id] == null) Neo.ember else Neo.ink2, fontSize = 19.sp,
            textAlign = TextAlign.Center, maxLines = 1, modifier = Modifier.fillMaxWidth(),
        )
        Gap(10.dp)
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceEvenly, modifier = Modifier.fillMaxWidth()) {
            RoundButton(NeoIcons.Minus, { sender.bump(id, r.setpoint, -0.5) }, size = 86.dp)
            RoundButton(NeoIcons.Plus, { sender.bump(id, r.setpoint, +0.5) }, size = 86.dp)
        }
        Spacer(Modifier.weight(1f))
        h?.target?.let { t ->
            if (t.nextAt != null && h?.hasOverride != true) {
                Text(
                    "Ensuite à ${hhmm(t.nextAt)} : ${presetLabel(t.nextPreset)} ${tempC(t.nextSetpoint)}",
                    color = Neo.ink3, fontSize = 19.sp, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth(),
                )
            }
        }
        h?.lastError?.let { MessageLine("Dernier envoi aux radiateurs : $it") }
        }
    }
}

// ---------------- Planning ----------------

private val DAY_SHORT = listOf("Lun", "Mar", "Mer", "Jeu", "Ven", "Sam", "Dim")

private fun minutes(hhmm: String): Int {
    val p = hhmm.split(":")
    return ((p.getOrNull(0)?.toIntOrNull() ?: 0) * 60 + (p.getOrNull(1)?.toIntOrNull() ?: 0)).coerceIn(0, 1439)
}

/** Préréglage en vigueur à minuit (le dernier créneau de la veille, en remontant la semaine). */
private fun startPreset(p: Program, day: Int): String {
    for (k in 1..7) {
        val d = (((day - 1 - k) % 7) + 7) % 7 + 1
        p.slots(d).lastOrNull()?.let { return it.preset }
    }
    return "eco"
}

@Composable
private fun DayBar(p: Program, day: Int, modifier: Modifier = Modifier) {
    val slots = p.slots(day)
    val segs = ArrayList<Pair<Int, String>>() // (durée en minutes, préréglage)
    var cur = startPreset(p, day)
    var from = 0
    for (s in slots) {
        val m = minutes(s.at)
        if (m > from) segs += (m - from) to cur
        cur = s.preset
        from = m
    }
    if (from < 1440) segs += (1440 - from) to cur
    Row(verticalAlignment = Alignment.CenterVertically, modifier = modifier.padding(vertical = 3.dp)) {
        Text(DAY_SHORT[day - 1], color = Neo.ink2, fontSize = 18.sp, fontWeight = FontWeight.Bold, modifier = Modifier.width(52.dp))
        Row(
            Modifier
                .weight(1f)
                .heightIn(min = 16.dp, max = 30.dp)
                .fillMaxHeight(0.7f)
                .clip(RoundedCornerShape(8.dp)),
        ) {
            segs.forEach { (len, preset) ->
                Box(
                    Modifier
                        .weight(len.toFloat())
                        .fillMaxSize()
                        .background(presetColor(preset).copy(alpha = 0.85f)),
                )
            }
        }
    }
}

@Composable
private fun ColumnScope.PlanningTab(heating: HeatingData?, act: Act) {
    val api = NeoApi.get(LocalContext.current)
    if (heating == null) {
        Text("Chargement…", color = Neo.ink2, fontSize = 18.sp)
        return
    }
    // Les quatre températures, en une bande.
    Row(horizontalArrangement = Arrangement.spacedBy(14.dp), modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
        PRESETS.forEach { p ->
            val v = heating.temps.value(p)
            val c = presetColor(p)
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(Neo.cornerM))
                    .background(Neo.panel)
                    .border(1.dp, Neo.line, RoundedCornerShape(Neo.cornerM))
                    .padding(horizontal = 14.dp, vertical = 12.dp),
            ) {
                Column {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        NeoIcon(presetIcon(p), c, 24.dp)
                        Spacer(Modifier.width(6.dp))
                        Text(presetLabel(p), fontSize = 21.sp, fontWeight = FontWeight.Bold)
                    }
                    Text(tempC(v), color = c, fontSize = 34.sp, fontWeight = FontWeight.ExtraBold)
                }
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    RoundButton(NeoIcons.Plus, {
                        act("${presetLabel(p)} : ${tempC(v + 0.5)}") { api.saveTemps(heating.temps.with(p, v + 0.5)) }
                    }, size = 44.dp)
                    RoundButton(NeoIcons.Minus, {
                        act("${presetLabel(p)} : ${tempC(v - 0.5)}") { api.saveTemps(heating.temps.with(p, v - 0.5)) }
                    }, size = 44.dp)
                }
            }
        }
    }
    Gap(16.dp)
    if (heating.programs.isEmpty()) Text("Aucun planning.", color = Neo.ink2, fontSize = 20.sp)
    // Les plannings côte à côte (3 par ligne), qui se partagent toute la hauteur.
    FillGrid(heating.programs, columns = heating.programs.size.coerceIn(1, 3), modifier = Modifier.fillMaxWidth().weight(1f), gap = 14.dp) { p: Program, mod: Modifier ->
        val usedBy = heating.rooms.filter { it.programId == p.id }.mapNotNull { it.name }
        NeoCard(mod) {
            Text(p.name, fontSize = 24.sp, fontWeight = FontWeight.ExtraBold, maxLines = 1)
            Text(
                if (usedBy.isEmpty()) "Aucune pièce" else usedBy.joinToString(", "),
                color = Neo.ink2, fontSize = 17.sp, maxLines = 2,
            )
            Gap(8.dp)
            for (d in 1..7) DayBar(p, d, Modifier.fillMaxWidth().weight(1f))
            // Repères d'heures sous les barres
            Row(Modifier.fillMaxWidth().padding(start = 52.dp)) {
                listOf("0 h", "6 h", "12 h", "18 h", "24 h").forEachIndexed { i, label ->
                    Text(label, color = Neo.ink3, fontSize = 14.sp, textAlign = if (i == 0) TextAlign.Start else if (i == 4) TextAlign.End else TextAlign.Center, modifier = Modifier.weight(1f))
                }
            }
        }
    }
    Gap(12.dp)
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
        PRESETS.forEach { p ->
            Box(Modifier.size(16.dp).clip(RoundedCornerShape(4.dp)).background(presetColor(p)))
            Spacer(Modifier.width(6.dp))
            Text(presetLabel(p), color = Neo.ink2, fontSize = 17.sp)
            Spacer(Modifier.width(18.dp))
        }
        Spacer(Modifier.weight(1f))
        Text("Horaires : à modifier sur le site ou l'iPhone.", color = Neo.ink3, fontSize = 16.sp)
    }
    Gap(6.dp)
}

// ---------------- Réglages ----------------

@Composable
private fun ColumnScope.SettingsTab(api: NeoApi, auth: AuthInfo?, onLogout: () -> Unit) {
    val ctx = LocalContext.current
    val role = when (auth?.role) {
        "tablet" -> "tablette"
        "admin" -> "administrateur"
        "member" -> "famille"
        "guest" -> "invité"
        else -> auth?.role ?: ""
    }
    val version = try {
        ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName
    } catch (_: Exception) {
        "?"
    }
    // Trois cartes à la taille de leur contenu, alignées en haut : rien de perdu au milieu de l'écran
    Gap(6.dp)
    Row(horizontalArrangement = Arrangement.spacedBy(18.dp), verticalAlignment = Alignment.Top, modifier = Modifier.fillMaxWidth()) {
        NeoCard(Modifier.weight(1f), padding = 26.dp) {
            SettingsTitle(NeoIcons.Home, "Connexion")
            InfoLine("Serveur", api.address)
            auth?.userName?.let { InfoLine("Compte", if (role.isBlank()) it else "$it · $role") }
            Gap(18.dp)
            TvButton("Se déconnecter", onLogout, icon = NeoIcons.Power, fontSize = 21.sp, padV = 12.dp)
        }
        NeoCard(Modifier.weight(1f), padding = 26.dp) {
            // L'appli seule (sans l'accueil NeoHome) n'a pas de dock à régler.
            val hasLauncher = remember {
                ctx.packageManager.queryIntentActivities(
                    Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME).setPackage(ctx.packageName), 0,
                ).isNotEmpty()
            }
            if (hasLauncher) {
                SettingsTitle(NeoIcons.Grid, "Accueil de la box")
                InfoLine(
                    "Apps les plus utilisées",
                    if (Apps.hasUsageAccess(ctx)) "en premier dans le dock" else "pas encore autorisé (ordre alphabétique)",
                )
            } else {
                SettingsTitle(NeoIcons.Grid, "Application")
                InfoLine("Écran d'accueil", "celui de la box, inchangé")
            }
            InfoLine("Version", "NeoHome TV $version")
        }
        NeoCard(Modifier.weight(1f), padding = 26.dp) {
            SettingsTitle(NeoIcons.Mic, "À la télécommande")
            InfoLine("Bouton micro", "parle à l'assistant, d'où que tu sois")
            InfoLine("Retour", "revient à l'écran précédent")
            InfoLine("Flèches et OK", "− / + règlent la consigne d'une pièce")
        }
    }
    Gap(14.dp)
    Text(
        "Tout vient du serveur NeoHome : la box affiche les mêmes chiffres que le site et l'iPhone. Les réglages de la maison se font sur le site.",
        color = Neo.ink3, fontSize = 17.sp,
    )
    Spacer(Modifier.weight(1f))
}

@Composable
private fun SettingsTitle(icon: ImageVector, text: String) {
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(bottom = 14.dp)) {
        NeoIcon(icon, Neo.ember, 26.dp)
        Spacer(Modifier.width(10.dp))
        Text(text, fontSize = 26.sp, fontWeight = FontWeight.ExtraBold, color = Neo.ink)
    }
}

@Composable
private fun InfoLine(label: String, value: String) {
    Column(Modifier.padding(vertical = 7.dp)) {
        Text(label, color = Neo.ink2, fontSize = 17.sp)
        Text(value, color = Neo.ink, fontSize = 21.sp, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis)
    }
}
