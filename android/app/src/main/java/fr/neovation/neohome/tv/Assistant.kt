package fr.neovation.neohome.tv

import android.Manifest
import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.DisposableEffect
import androidx.compose.ui.text.style.TextAlign
import androidx.core.content.ContextCompat
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import java.util.Locale

// ---------------- Modèle : la même réponse que pour le site et l'iPhone (POST /api/assistant) ----------------

sealed class AssistantCard {
    data class Actions(val title: String, val actions: JSONArray, val confirm: String, val danger: Boolean) : AssistantCard()
    data class Automation(val title: String, val draft: JSONObject, val sentence: String) : AssistantCard()
    data class BoilerAlert(val alert: JSONObject) : AssistantCard()
    data class Link(val label: String, val href: String) : AssistantCard()

    companion object {
        fun parse(o: JSONObject): AssistantCard? = when (o.optString("type")) {
            "actions" -> Actions(o.optString("title"), o.optJSONArray("actions") ?: JSONArray(), o.optString("confirm", "Faire maintenant"), o.optBoolean("danger", false))
            "automation" -> Automation(o.optString("title"), o.optJSONObject("draft") ?: JSONObject(), o.optString("sentence"))
            "boiler-alert" -> BoilerAlert(o.optJSONObject("alert") ?: JSONObject())
            "link" -> Link(o.optString("label"), o.optString("href"))
            else -> null
        }
    }
}

data class AssistantReply(val text: String, val cards: List<AssistantCard>, val suggestions: List<String>, val pending: String?) {
    companion object {
        fun parse(o: JSONObject) = AssistantReply(
            text = o.optString("text"),
            cards = o.optJSONArray("cards").objects().mapNotNull { AssistantCard.parse(it) },
            suggestions = o.optJSONArray("suggestions")?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList(),
            pending = o.str("pending"),
        )
    }
}

suspend fun NeoApi.assistant(text: String, previous: String?): AssistantReply {
    val body = JSONObject().put("text", text)
    if (previous != null) body.put("previous", previous)
    return AssistantReply.parse(JSONObject(call("POST", "/api/assistant", body)))
}

/** Nom de l'assistant (« Jarvis »…), choisi dans les réglages du serveur. */
suspend fun NeoApi.assistantName(): String =
    JSONObject(call("GET", "/api/assistant/info")).optString("name", "Assistant").ifBlank { "Assistant" }

/** Texte lisible à voix haute : sans émojis ni symboles. */
fun speakable(t: String): String =
    t.replace("°C", " degrés").replace("°", " degrés").replace(" · ", ", ").replace("→", " ")
        .replace(Regex("[\\p{So}\\p{Cn}\\x{1F000}-\\x{1FAFF}\\x{2600}-\\x{27BF}\\x{FE0F}]"), "")
        .replace(Regex("\\s+"), " ").trim()

/** Exécute les actions validées ; renvoie ce qui a été fait et ce qui a échoué. */
suspend fun NeoApi.assistantRun(actions: JSONArray): Pair<List<String>, List<String>> {
    val r = JSONObject(call("POST", "/api/assistant/run", JSONObject().put("actions", actions)))
    fun list(k: String) = r.optJSONArray(k)?.let { a -> (0 until a.length()).map { a.optString(it) } } ?: emptyList()
    return list("done") to list("errors")
}

suspend fun NeoApi.setBoilerAlert(alert: JSONObject) {
    call("PUT", "/api/boiler/alert", alert)
}

// ---------------- Écran ----------------

private class Msg(val fromMe: Boolean, val text: String, val cards: List<AssistantCard> = emptyList(), val suggestions: List<String> = emptyList()) {
    /** Carte validée (« ok ») ou refusée (« no »), par position. */
    val done = mutableStateListOf<Pair<Int, String>>()
}

private val EXAMPLES = listOf("Quelle température dans le salon ?", "On se les gèle au salon", "La chaudière fonctionne ?", "On part en week-end")

private val chat = mutableStateListOf(
    Msg(false, "Bonjour 👋 Appuie sur « Parler » (ou sur le micro de la télécommande) et dis ce que tu veux. Je te montre toujours ce que j'ai compris avant d'agir.", suggestions = EXAMPLES),
)
private var chatPending: String? = null

/**
 * L'assistant de la maison, à la voix : la box transcrit (reconnaissance vocale d'Android), le serveur
 * NeoHome comprend (règles, puis EmbeddingGemma en local) et propose ; on valide à la télécommande.
 * Tout tient sur l'écran : seuls les derniers échanges sont affichés.
 */
@Composable
fun AssistantTab(api: NeoApi, listenNow: Boolean, onListened: () -> Unit, onOpenRoom: (String) -> Unit, onChanged: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val talk = remember { FocusRequester() }
    val firstAction = remember { FocusRequester() }

    // La réponse est lue à voix haute quand la demande a été faite à la voix.
    var ttsReady by remember { mutableStateOf(false) }
    var byVoice by remember { mutableStateOf(false) }
    val tts = remember {
        var engine: TextToSpeech? = null
        engine = TextToSpeech(ctx) { status ->
            if (status == TextToSpeech.SUCCESS) {
                engine?.language = Locale.FRANCE
                ttsReady = true
            }
        }
        engine!!
    }
    DisposableEffect(tts) { onDispose { tts.stop(); tts.shutdown() } }
    fun say(t: String) {
        if (!ttsReady) return
        val clean = speakable(t)
        if (clean.isNotEmpty()) tts.speak(clean, TextToSpeech.QUEUE_FLUSH, null, "neohome")
    }

    // Nom de l'assistant : salutation personnalisée
    var name by remember { mutableStateOf("Assistant") }
    LaunchedEffect(Unit) {
        try {
            name = api.assistantName()
            val first = chat.firstOrNull()
            if (name != "Assistant" && first != null && !first.fromMe && first.text.startsWith("Bonjour 👋 Appuie")) {
                chat[0] = Msg(false, "Bonjour 👋 Je suis $name. Appuie sur « Parler » (ou sur le bouton micro orange) et dis ce que tu veux. Je te montre toujours ce que j'ai compris avant d'agir.", suggestions = EXAMPLES)
            }
        } catch (_: Exception) {
        }
    }

    fun send(raw: String) {
        val q = raw.trim()
        if (q.isEmpty() || busy) return
        text = ""
        error = null
        chat.add(Msg(true, q))
        // « lance Netflix » : c'est la box qui ouvre l'app, sans passer par la maison
        val app = try { Apps.findForSpeech(ctx, q) } catch (_: Exception) { null }
        if (app != null) {
            try {
                ctx.startActivity(app.second)
                chat.add(Msg(false, "J'ouvre ${app.first} 📺"))
            } catch (e: Exception) {
                chat.add(Msg(false, "Je n'arrive pas à ouvrir ${app.first}."))
            }
            return
        }
        busy = true
        scope.launch {
            try {
                val r = api.assistant(q, chatPending)
                chatPending = r.pending
                chat.add(Msg(false, r.text, r.cards, r.suggestions))
                if (byVoice) say(r.text)
            } catch (e: Exception) {
                chat.add(Msg(false, "Oups : ${e.message}"))
            } finally {
                busy = false
            }
        }
    }

    // Fenêtre Google (secours, si l'écoute directe n'est pas possible sur la box)
    val voice = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { res ->
        if (res.resultCode == Activity.RESULT_OK) {
            res.data?.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS)?.firstOrNull()?.let {
                byVoice = true
                send(it)
            }
        }
    }
    fun listenWithGoogleWindow() {
        val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR")
            .putExtra(RecognizerIntent.EXTRA_PROMPT, "Parle à la maison…")
        try {
            voice.launch(i)
        } catch (_: Exception) {
            error = "La reconnaissance vocale n'est pas disponible sur cette box : écris ta demande."
        }
    }

    // Écoute directe, dans la fenêtre NeoHome : pas d'écran Google.
    var listening by remember { mutableStateOf(false) }
    var heard by remember { mutableStateOf("") }
    var level by remember { mutableStateOf(0f) }
    val recognizer = remember {
        if (SpeechRecognizer.isRecognitionAvailable(ctx)) try {
            SpeechRecognizer.createSpeechRecognizer(ctx)
        } catch (_: Exception) {
            null
        } else null
    }
    DisposableEffect(recognizer) {
        recognizer?.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {
                level = ((rmsdB + 2f) / 12f).coerceIn(0f, 1f)
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(code: Int) {
                listening = false
                level = 0f
                error = when (code) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Je n'ai rien entendu : réessaie en parlant près de la télécommande."
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Pas de connexion pour la reconnaissance vocale."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "La box n'autorise pas le micro pour NeoHome."
                    else -> null
                }
            }
            override fun onPartialResults(partialResults: Bundle?) {
                partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let { heard = it }
            }
            override fun onResults(results: Bundle?) {
                listening = false
                level = 0f
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()
                if (!text.isNullOrBlank()) {
                    byVoice = true
                    send(text)
                } else error = "Je n'ai rien compris : réessaie."
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        onDispose { recognizer?.destroy() }
    }
    fun startNative() {
        tts.stop()
        val r = recognizer ?: return listenWithGoogleWindow()
        heard = ""
        error = null
        listening = true
        val i = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE, "fr-FR")
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            .putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, ctx.packageName)
        try {
            r.startListening(i)
        } catch (_: Exception) {
            listening = false
            listenWithGoogleWindow()
        }
    }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        if (ok) startNative() else listenWithGoogleWindow()
    }
    fun listen() {
        when {
            recognizer == null -> listenWithGoogleWindow()
            ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> startNative()
            else -> askMic.launch(Manifest.permission.RECORD_AUDIO)
        }
    }
    BackHandler(enabled = listening) {
        recognizer?.cancel()
        listening = false
        level = 0f
    }

    fun act(m: Msg, index: Int, c: AssistantCard) {
        scope.launch {
            try {
                val done = when (c) {
                    is AssistantCard.Actions -> {
                        val (ok, ko) = api.assistantRun(c.actions)
                        if (ko.isNotEmpty()) "⚠️ ${ok.size} fait, ${ko.size} en échec : ${ko.joinToString(" ; ")}"
                        else "✅ C'est fait${if (ok.isNotEmpty()) " : ${ok.joinToString(", ")}" else ""}."
                    }
                    is AssistantCard.Automation -> {
                        val a = api.saveAutomation(null, c.draft)
                        "✅ Scénario créé et activé : « ${a.optString("name")} »."
                    }
                    is AssistantCard.BoilerAlert -> {
                        api.setBoilerAlert(c.alert)
                        "✅ Alerte chaudière réglée."
                    }
                    is AssistantCard.Link -> null
                }
                m.done.add(index to "ok")
                chatPending = null
                if (done != null) chat.add(Msg(false, done))
                onChanged()
            } catch (e: Exception) {
                error = e.message
            }
        }
    }

    // Micro de la télécommande : on écoute tout de suite
    LaunchedEffect(listenNow) {
        if (listenNow) {
            onListened()
            listen()
        }
    }
    // Focus : sur la première action proposée, sinon sur « Parler »
    LaunchedEffect(chat.size, busy) {
        if (busy) return@LaunchedEffect
        delay(80)
        val last = chat.lastOrNull()
        val hasAction = last != null && !last.fromMe && last.cards.any { it !is AssistantCard.Link }
        try {
            if (hasAction) firstAction.requestFocus() else talk.requestFocus()
        } catch (_: Exception) {
        }
    }

    Box(Modifier.fillMaxSize()) {
    Column(Modifier.fillMaxSize()) {
        // Les derniers échanges, collés en bas (pas de défilement)
        Column(
            Modifier.weight(1f).fillMaxWidth(),
            verticalArrangement = Arrangement.spacedBy(10.dp, Alignment.Bottom),
        ) {
            val shown = chat.takeLast(5)
            shown.forEachIndexed { k, m ->
                val isLast = k == shown.lastIndex
                Bubble(m, isLast, firstAction, onAct = { i, c -> act(m, i, c) }, onRefuse = { i ->
                    m.done.add(i to "no")
                    chatPending = null
                    chat.add(Msg(false, "D'accord, je ne fais rien."))
                }, onOpenRoom = onOpenRoom, onSuggest = { send(it) })
            }
            if (busy) Text("…", color = Neo.ink2, fontSize = 22.sp, modifier = Modifier.padding(start = 8.dp))
        }
        MessageLine(error)
        Spacer(Modifier.padding(top = 6.dp))
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            TvButton("Parler", ::listen, modifier = Modifier.focusRequester(talk), icon = NeoIcons.Mic, selected = true, fontSize = 18.sp)
            OutlinedTextField(
                value = text,
                onValueChange = { text = it.take(500) },
                singleLine = true,
                placeholder = { Text(if (chatPending != null) "Ta réponse…" else "Ou écris : mets la cuisine à 20 degrés", color = Neo.ink3) },
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Send),
                keyboardActions = KeyboardActions(onSend = { send(text) }),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = Neo.ink, unfocusedTextColor = Neo.ink,
                    focusedBorderColor = Neo.ember, unfocusedBorderColor = Neo.line2,
                    focusedContainerColor = Neo.panel, unfocusedContainerColor = Neo.panel,
                ),
                modifier = Modifier.weight(1f),
            )
            TvButton("Envoyer", { byVoice = false; send(text) }, enabled = text.isNotBlank() && !busy)
        }
    }
    if (listening) ListeningOverlay(heard, level)
    }
}

/** La fenêtre d'écoute NeoHome : micro qui respire avec la voix, et ce qui est entendu en direct. */
@Composable
private fun ListeningOverlay(heard: String, level: Float) {
    val pulse by animateFloatAsState(targetValue = 1f + level * 0.45f, label = "micro")
    Box(Modifier.fillMaxSize().background(Neo.bg.copy(alpha = 0.82f)), contentAlignment = Alignment.Center) {
        Column(
            Modifier
                .widthIn(max = 1100.dp)
                .clip(RoundedCornerShape(Neo.cornerL))
                .background(Neo.panel)
                .padding(horizontal = 48.dp, vertical = 40.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(contentAlignment = Alignment.Center, modifier = Modifier.size(150.dp)) {
                Box(Modifier.size((96 * pulse).dp).clip(CircleShape).background(Neo.emberSoft))
                Box(Modifier.size(96.dp).clip(CircleShape).background(Neo.ember), contentAlignment = Alignment.Center) {
                    NeoIcon(NeoIcons.Mic, Neo.ink, 48.dp)
                }
            }
            Spacer(Modifier.padding(top = 12.dp))
            Text(
                heard.ifBlank { "Je t'écoute…" },
                color = if (heard.isBlank()) Neo.ink2 else Neo.ink,
                fontSize = if (heard.isBlank()) 30.sp else 34.sp,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.padding(top = 10.dp))
            Text("Parle à la maison, par exemple « il fait froid dans le salon » · Retour pour annuler", color = Neo.ink3, fontSize = 16.sp, textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun Bubble(
    m: Msg,
    isLast: Boolean,
    firstAction: FocusRequester,
    onAct: (Int, AssistantCard) -> Unit,
    onRefuse: (Int) -> Unit,
    onOpenRoom: (String) -> Unit,
    onSuggest: (String) -> Unit,
) {
    Row(Modifier.fillMaxWidth(), horizontalArrangement = if (m.fromMe) Arrangement.End else Arrangement.Start) {
        Column(
            Modifier
                .widthIn(max = 900.dp)
                .clip(RoundedCornerShape(Neo.cornerM))
                .background(if (m.fromMe) Neo.emberSoft else Neo.panel)
                .padding(horizontal = 18.dp, vertical = 12.dp),
        ) {
            Text(m.text, color = Neo.ink, fontSize = 19.sp, maxLines = 6, overflow = TextOverflow.Ellipsis)
            var focusGiven = false
            m.cards.forEachIndexed { i, c ->
                val state = m.done.firstOrNull { it.first == i }?.second
                when (c) {
                    is AssistantCard.Link -> {
                        val room = c.href.removePrefix("#/pieces/").takeIf { c.href.startsWith("#/pieces/") }
                        if (room != null && isLast) {
                            Spacer(Modifier.padding(top = 8.dp))
                            TvButton(c.label, { onOpenRoom(room) }, fontSize = 15.sp)
                        }
                    }
                    else -> {
                        val title = when (c) {
                            is AssistantCard.Actions -> c.title
                            is AssistantCard.Automation -> "Scénario : ${c.sentence}"
                            is AssistantCard.BoilerAlert -> "Alerte si le brûleur ne démarre pas depuis ${String.format(Locale.FRENCH, "%.1f", c.alert.dbl("hours") ?: 2.0).removeSuffix(",0")} h"
                            else -> ""
                        }
                        val confirm = when (c) {
                            is AssistantCard.Actions -> c.confirm
                            is AssistantCard.Automation -> "Créer le scénario"
                            else -> "Activer l'alerte"
                        }
                        val danger = c is AssistantCard.Actions && c.danger
                        Spacer(Modifier.padding(top = 10.dp))
                        Column(
                            Modifier
                                .clip(RoundedCornerShape(Neo.cornerS))
                                .background(if (danger) Neo.emberSoft else Neo.panel2)
                                .padding(12.dp),
                        ) {
                            Text(title, color = Neo.ink, fontSize = 17.sp, fontWeight = FontWeight.Bold, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.padding(top = 8.dp))
                            if (state != null) {
                                Text(if (state == "ok") "Validé" else "Annulé", color = Neo.ink3, fontSize = 15.sp)
                            } else if (isLast) {
                                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                    val mod = if (!focusGiven) Modifier.focusRequester(firstAction) else Modifier
                                    focusGiven = true
                                    TvButton(confirm, { onAct(i, c) }, modifier = mod, selected = true, tint = if (danger) Neo.alert else Neo.ember)
                                    TvButton("Non", { onRefuse(i) })
                                }
                            }
                        }
                    }
                }
            }
            if (isLast && !m.fromMe && m.suggestions.isNotEmpty()) {
                Spacer(Modifier.padding(top = 10.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    m.suggestions.take(4).forEach { s -> TvButton(s, { onSuggest(s) }, fontSize = 14.sp, padH = 12.dp, padV = 8.dp) }
                }
            }
        }
    }
}
