package fr.neovation.neohome.tv

import android.content.Context
import android.util.Log
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class ApiException(val status: Int, message: String) : Exception(message)

/**
 * Client du serveur NeoHome : la même API que l'app iPhone et le site.
 * La session est le cookie du serveur, gardé dans les préférences (il survit au redémarrage de la box).
 */
class NeoApi private constructor(context: Context) {
    companion object {
        /** Rien de propre à une maison : le nom qu'une installation NeoHome prend sur le réseau. */
        const val DEFAULT_ADDRESS = "http://neohome.local:8080"

        @Volatile
        private var instance: NeoApi? = null

        fun get(context: Context): NeoApi =
            instance ?: synchronized(this) {
                instance ?: NeoApi(context.applicationContext).also { instance = it }
            }

        fun normalize(raw: String): String {
            var s = raw.trim().trimEnd('/')
            if (!s.startsWith("http://") && !s.startsWith("https://")) s = "https://$s"
            return s
        }

        private fun enc(id: String): String = URLEncoder.encode(id, "UTF-8").replace("+", "%20")
    }

    private val prefs = context.getSharedPreferences("neohome", Context.MODE_PRIVATE)

    var address: String
        get() = prefs.getString("address", DEFAULT_ADDRESS) ?: DEFAULT_ADDRESS
        set(value) {
            prefs.edit().putString("address", normalize(value)).apply()
        }

    private var cookie: String?
        get() = prefs.getString("cookie", null)
        set(value) {
            prefs.edit().putString("cookie", value).apply()
        }

    val hasSession: Boolean get() = !cookie.isNullOrBlank()

    fun forgetSession() {
        cookie = null
    }

    private fun storeCookies(conn: HttpURLConnection) {
        val headers = conn.headerFields.entries
            .filter { it.key != null && it.key.equals("Set-Cookie", ignoreCase = true) }
            .flatMap { it.value }
        if (headers.isEmpty()) return
        val jar = LinkedHashMap<String, String>()
        cookie?.split(";")?.map { it.trim() }?.filter { it.contains("=") }?.forEach {
            jar[it.substringBefore("=")] = it.substringAfter("=")
        }
        for (h in headers) {
            val first = h.substringBefore(";").trim()
            if (!first.contains("=")) continue
            val name = first.substringBefore("=")
            val value = first.substringAfter("=")
            val expired = h.contains("Max-Age=0", ignoreCase = true) || h.contains("1970", ignoreCase = false)
            if (value.isEmpty() || expired) jar.remove(name) else jar[name] = value
        }
        cookie = if (jar.isEmpty()) null else jar.entries.joinToString("; ") { "${it.key}=${it.value}" }
    }

    suspend fun call(method: String, path: String, body: JSONObject? = null): String = withContext(Dispatchers.IO) {
        try {
            val conn = URL(address + path).openConnection() as HttpURLConnection
            try {
                conn.requestMethod = method
                conn.connectTimeout = 8000
                conn.readTimeout = 20000
                conn.setRequestProperty("Accept", "application/json")
                cookie?.let { conn.setRequestProperty("Cookie", it) }
                val payload = body ?: if (method == "POST" || method == "PUT") JSONObject() else null
                if (payload != null) {
                    conn.doOutput = true
                    conn.setRequestProperty("Content-Type", "application/json; charset=utf-8")
                    conn.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
                }
                val code = conn.responseCode
                if (method != "GET" || code !in 200..299) Log.i("NeoApi", "$method $path -> $code")
                storeCookies(conn)
                val stream = if (code in 200..299) conn.inputStream else conn.errorStream
                val text = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""
                if (code in 200..299) return@withContext text
                val message = try {
                    JSONObject(text).optString("error", "")
                } catch (e: Exception) {
                    ""
                }
                if (code == 401) throw ApiException(401, message.ifBlank { "Connexion à NeoHome nécessaire" })
                if (code == 404 && message.isBlank()) throw ApiException(404, "Ce n'est pas un serveur NeoHome (ou il est trop ancien)")
                throw ApiException(code, message.ifBlank { "Le serveur NeoHome a un souci (erreur $code)" })
            } finally {
                conn.disconnect()
            }
        } catch (e: IOException) {
            Log.w("NeoApi", "$method $path : ${e.message}")
            throw ApiException(0, "NeoHome ne répond pas. Vérifie la connexion de la box.")
        }
    }

    private suspend fun obj(path: String): JSONObject = JSONObject(call("GET", path))

    // ---------- Photos du diaporama (fond d'écran de l'accueil) ----------

    suspend fun photos(): PhotoAlbum = PhotoAlbum.parse(obj("/api/photos"))

    /** L'image, réduite à la taille de l'écran pour ménager la mémoire de la box. */
    suspend fun photoBitmap(id: String, maxWidth: Int = 1920, maxHeight: Int = 1080): android.graphics.Bitmap? = withContext(Dispatchers.IO) {
        try {
            val conn = URL("$address/api/photos/$id").openConnection() as HttpURLConnection
            try {
                conn.connectTimeout = 8000
                conn.readTimeout = 30000
                cookie?.let { conn.setRequestProperty("Cookie", it) }
                if (conn.responseCode !in 200..299) return@withContext null
                val bytes = conn.inputStream.use { it.readBytes() }
                val bounds = android.graphics.BitmapFactory.Options().apply { inJustDecodeBounds = true }
                android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
                var sample = 1
                while (bounds.outWidth / (sample * 2) >= maxWidth && bounds.outHeight / (sample * 2) >= maxHeight) sample *= 2
                android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size, android.graphics.BitmapFactory.Options().apply { inSampleSize = sample })
            } finally {
                conn.disconnect()
            }
        } catch (_: Exception) {
            null
        }
    }

    // ---------- Connexion ----------

    suspend fun auth(): AuthInfo = AuthInfo.parse(obj("/api/auth"))

    suspend fun login(email: String, password: String) {
        call("POST", "/api/auth/login", JSONObject().put("email", email.trim()).put("password", password))
    }

    /** Lien de tablette : échangé une seule fois contre une session longue. */
    suspend fun tablet(token: String) {
        call("POST", "/api/auth/tablet", JSONObject().put("token", token.trim()))
    }

    suspend fun logout() {
        try {
            call("POST", "/api/auth/logout")
        } catch (_: Exception) {
        }
        forgetSession()
    }

    // ---------- Maison et chauffage ----------

    suspend fun home(): HomeData = HomeData.parse(obj("/api/home"))

    suspend fun heating(): HeatingData = HeatingData.parse(obj("/api/heating"))

    suspend fun setSetpoint(room: String, setpoint: Double) {
        call("POST", "/api/heating/rooms/${enc(room)}/override", JSONObject().put("setpoint", setpoint).put("until", "next"))
    }

    suspend fun setPreset(room: String, preset: String) {
        call("POST", "/api/heating/rooms/${enc(room)}/override", JSONObject().put("preset", preset).put("until", "next"))
    }

    suspend fun clearOverride(room: String) {
        call("DELETE", "/api/heating/rooms/${enc(room)}/override")
    }

    suspend fun assignProgram(room: String, programId: String?) {
        call("PUT", "/api/heating/rooms/${enc(room)}", JSONObject().put("programId", programId ?: JSONObject.NULL))
    }

    suspend fun setMode(mode: String) {
        call("PUT", "/api/heating/mode", JSONObject().put("mode", mode))
    }

    suspend fun saveTemps(t: PresetTemps) {
        call(
            "PUT", "/api/heating/presets",
            JSONObject().put("comfort", t.comfort).put("eco", t.eco).put("night", t.night).put("frost", t.frost),
        )
    }

    /** Tous les appareils, avec leurs dernières valeurs (piles, consignes, températures). */
    suspend fun devices(): List<DeviceInfo> = JSONArray(call("GET", "/api/devices")).objects().map { DeviceInfo.parse(it) }

    /** Allumer / couper une prise. « confirm » : la confirmation (appareil critique) a déjà été demandée à l'écran. */
    suspend fun power(deviceId: String, on: Boolean) {
        call(
            "POST", "/api/devices/${enc(deviceId)}/command",
            JSONObject().put("action", "power").put("value", on).put("confirm", true),
        )
    }

    /** Lumière : allumer / éteindre et / ou régler la luminosité (1 à 100 %). */
    suspend fun light(deviceId: String, on: Boolean? = null, brightness: Int? = null, kelvin: Int? = null, color: String? = null) {
        val value = JSONObject()
        if (on != null) value.put("on", on)
        if (brightness != null) value.put("brightness", brightness.coerceIn(1, 100))
        if (kelvin != null) value.put("kelvin", kelvin)
        if (color != null) value.put("color", color)
        call("POST", "/api/devices/${enc(deviceId)}/command", JSONObject().put("action", "light").put("value", value))
    }

    /** Volet : l'envoyer à une ouverture (0 = fermé, 100 = grand ouvert), ou l'arrêter (`position` nul). */
    suspend fun cover(deviceId: String, position: Int?) {
        val value = if (position == null) JSONObject().put("stop", true) else JSONObject().put("position", position)
        call("POST", "/api/devices/${enc(deviceId)}/command", JSONObject().put("action", "cover").put("value", value))
    }

    suspend fun boilerReport(): BoilerReport = BoilerReport.parse(obj("/api/boiler"))

    suspend fun fuel(): FuelInfo = FuelInfo.parse(obj("/api/fuel"))

    /** kind = "reading" (relevé de la jauge) ou "refill" (livraison : niveau après le plein). */
    suspend fun addFuelReading(liters: Double, kind: String): FuelInfo =
        FuelInfo.parse(JSONObject(call("POST", "/api/fuel/readings", JSONObject().put("liters", liters).put("kind", kind))))

    suspend fun linky(): Linky = Linky.parse(obj("/api/linky"))

    suspend fun applyScene(id: String) {
        call("POST", "/api/scenes/${enc(id)}/apply")
    }

    // ---------- Scénarios (Quand → Si → Alors) ----------

    suspend fun automations(): List<JSONObject> = JSONArray(call("GET", "/api/automations")).objects()

    suspend fun automationCatalog(): JSONObject = obj("/api/automations/catalog")

    suspend fun saveAutomation(id: String?, draft: JSONObject): JSONObject =
        JSONObject(if (id == null) call("POST", "/api/automations", draft) else call("PUT", "/api/automations/${enc(id)}", draft))

    suspend fun setAutomationEnabled(id: String, enabled: Boolean) {
        call("POST", "/api/automations/${enc(id)}/enabled", JSONObject().put("enabled", enabled))
    }

    /** Lance le scénario à la main ; renvoie le statut (ok, partial, error, skipped). */
    suspend fun runAutomation(id: String): String = JSONObject(call("POST", "/api/automations/${enc(id)}/run")).optString("status", "ok")

    suspend fun deleteAutomation(id: String) {
        call("DELETE", "/api/automations/${enc(id)}")
    }
}

// ---------- Lecture du JSON ----------

fun JSONObject.dbl(k: String): Double? = if (!has(k) || isNull(k)) null else optDouble(k).takeUnless { it.isNaN() }
fun JSONObject.str(k: String): String? = if (!has(k) || isNull(k)) null else optString(k)
fun JSONObject.bool(k: String): Boolean? = if (!has(k) || isNull(k)) null else optBoolean(k)
fun JSONObject.objOrNull(k: String): JSONObject? = if (!has(k) || isNull(k)) null else optJSONObject(k)
fun JSONArray?.objects(): List<JSONObject> =
    if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
