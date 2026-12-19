package fr.neovation.neohome.tv

import android.app.AppOpsManager
import android.app.usage.UsageStatsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ResolveInfo
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.Process
import android.util.DisplayMetrics
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.core.graphics.drawable.toBitmap

data class AppEntry(
    val pkg: String,
    val label: String,
    val intent: Intent,
    val banner: ImageBitmap?,
    val icon: ImageBitmap?,
)

/** Les apps de la box, et celles qu'on utilise le plus. */
object Apps {
    private fun bitmap(d: Drawable?, w: Int, h: Int): ImageBitmap? = try {
        if (d == null) null else {
            val iw = if (d.intrinsicWidth > 0) d.intrinsicWidth else w
            val ih = if (d.intrinsicHeight > 0) d.intrinsicHeight else h
            d.toBitmap(iw.coerceIn(1, 640), ih.coerceIn(1, 640)).asImageBitmap()
        }
    } catch (e: Exception) {
        null
    }

    /** Icône de l'app dans sa meilleure résolution (pour le dock). */
    private fun hiResIcon(pm: PackageManager, ri: ResolveInfo): Drawable? = try {
        val ai = ri.activityInfo
        val res = pm.getResourcesForApplication(ai.applicationInfo)
        val id = if (ai.icon != 0) ai.icon else ai.applicationInfo.icon
        if (id != 0) res.getDrawableForDensity(id, DisplayMetrics.DENSITY_XXXHIGH, null) else ri.loadIcon(pm)
    } catch (e: Exception) {
        ri.loadIcon(pm)
    }

    /** Paquets qui servent d'écran d'accueil (à ne pas proposer comme app). */
    private fun homePackages(pm: PackageManager): Set<String> =
        pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME), 0)
            .map { it.activityInfo.packageName }
            .toSet()

    fun all(ctx: Context): List<AppEntry> {
        val pm = ctx.packageManager
        val seen = LinkedHashMap<String, Pair<ResolveInfo, String>>()
        for (cat in listOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)) {
            for (ri in pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(cat), 0)) {
                val p = ri.activityInfo.packageName
                if (!seen.containsKey(p)) seen[p] = ri to cat
            }
        }
        val homes = homePackages(pm) - ctx.packageName
        return seen.values
            .filter { (ri, _) -> ri.activityInfo.packageName !in homes }
            .map { (ri, cat) ->
                val ai = ri.activityInfo
                val banner = ai.loadBanner(pm) ?: ai.applicationInfo.loadBanner(pm)
                AppEntry(
                    pkg = ai.packageName,
                    label = ri.loadLabel(pm).toString(),
                    intent = Intent(Intent.ACTION_MAIN)
                        .addCategory(cat)
                        .setClassName(ai.packageName, ai.name)
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED),
                    banner = bitmap(banner, 320, 180),
                    icon = bitmap(hiResIcon(pm, ri), 192, 192),
                )
            }
            .sortedBy { it.label.lowercase() }
    }

    fun hasUsageAccess(ctx: Context): Boolean {
        val ops = ctx.getSystemService(Context.APP_OPS_SERVICE) as AppOpsManager
        val mode = if (Build.VERSION.SDK_INT >= 29) {
            ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        } else {
            @Suppress("DEPRECATION")
            ops.checkOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), ctx.packageName)
        }
        return mode == AppOpsManager.MODE_ALLOWED
    }

    /** Temps passé dans chaque app sur les 30 derniers jours (vide sans l'autorisation). */
    private fun usage(ctx: Context): Map<String, Long> {
        if (!hasUsageAccess(ctx)) return emptyMap()
        return try {
            val usm = ctx.getSystemService(Context.USAGE_STATS_SERVICE) as UsageStatsManager
            val end = System.currentTimeMillis()
            usm.queryAndAggregateUsageStats(end - 30L * 24 * 3600 * 1000, end)
                .mapValues { it.value.totalTimeInForeground }
        } catch (e: Exception) {
            emptyMap()
        }
    }

    fun pinned(ctx: Context): List<String> =
        ctx.getSharedPreferences("launcher", Context.MODE_PRIVATE)
            .getString("pinned", "")!!
            .split(",").map { it.trim() }.filter { it.isNotEmpty() }

    fun setPinned(ctx: Context, pkgs: List<String>) {
        ctx.getSharedPreferences("launcher", Context.MODE_PRIVATE).edit()
            .putString("pinned", pkgs.joinToString(",")).apply()
    }

    /**
     * Le dock : NeoHome en premier, puis les 5 apps les plus utilisées (temps passé sur 30 jours),
     * puis, à la suite, les apps cochées « Dock » dans Toutes les apps.
     */
    fun dock(ctx: Context, all: List<AppEntry>, mostUsed: Int = 5): List<AppEntry> {
        val byPkg = all.associateBy { it.pkg }
        val result = ArrayList<AppEntry>()
        byPkg[ctx.packageName]?.let { result += it }
        val used = usage(ctx)
        result += all
            .filter { it.pkg != ctx.packageName }
            .sortedByDescending { used[it.pkg] ?: 0L }
            .filter { used.isEmpty() || (used[it.pkg] ?: 0L) > 0L }
            .take(mostUsed)
        for (p in pinned(ctx)) {
            val a = byPkg[p] ?: continue
            if (result.none { it.pkg == a.pkg }) result += a
        }
        return result
    }

    fun favorites(ctx: Context, all: List<AppEntry>): List<AppEntry> = dock(ctx, all)

    /** Les apps sans images (rapide), pour la voix : nom affiché + intention de lancement. */
    private fun launchable(ctx: Context): List<Pair<String, Intent>> {
        val pm = ctx.packageManager
        val seen = LinkedHashMap<String, Pair<String, Intent>>()
        for (cat in listOf(Intent.CATEGORY_LEANBACK_LAUNCHER, Intent.CATEGORY_LAUNCHER)) {
            for (ri in pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(cat), 0)) {
                val ai = ri.activityInfo
                if (ai.packageName == ctx.packageName || seen.containsKey(ai.packageName)) continue
                seen[ai.packageName] = ri.loadLabel(pm).toString() to Intent(Intent.ACTION_MAIN)
                    .addCategory(cat)
                    .setClassName(ai.packageName, ai.name)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_RESET_TASK_IF_NEEDED)
            }
        }
        return seen.values.toList()
    }

    private fun norm(s: String): String =
        java.text.Normalizer.normalize(s.lowercase(), java.text.Normalizer.Form.NFD)
            .replace(Regex("\\p{M}+"), "")
            .replace(Regex("[^a-z0-9]+"), " ")
            .trim()

    private val VERB = Regex("^(?:(?:est ce que )?(?:tu peux |peux tu |pourrais tu )?)(?:lance|lancer|lances|ouvre|ouvrir|ouvres|demarre|demarrer|mets|met|mettre|va sur|aller sur|allume|affiche|je veux regarder|on regarde|regarder|je veux aller sur)\\s+(.+)$")
    private val FILLER = Regex("^(?:moi |nous |donc )?(?:l appli |l application |l app |l appli de |l application de |la chaine |la chaine de |le |la |les |un |une |du |de |sur )*")

    private fun distance(a: String, b: String): Int {
        val d = IntArray(b.length + 1) { it }
        for (i in 1..a.length) {
            var prev = d[0]
            d[0] = i
            for (j in 1..b.length) {
                val tmp = d[j]
                d[j] = minOf(d[j] + 1, d[j - 1] + 1, prev + if (a[i - 1] == b[j - 1]) 0 else 1)
                prev = tmp
            }
        }
        return d[b.length]
    }

    /**
     * « lance Netflix », « ouvre YouTube », « mets Molotov » : l'app de la box qui correspond,
     * ou null si la phrase ne parle pas d'une app (elle part alors à l'assistant de la maison).
     */
    fun findForSpeech(ctx: Context, phrase: String): Pair<String, Intent>? {
        val m = VERB.find(norm(phrase)) ?: return null
        val target = m.groupValues[1].replace(FILLER, "").trim()
        if (target.length < 2) return null
        val t = target.replace(" ", "")
        var best: Pair<String, Intent>? = null
        var bestScore = Int.MAX_VALUE
        for (app in launchable(ctx)) {
            val l = norm(app.first)
            val lc = l.replace(" ", "")
            if (lc.isEmpty()) continue
            val score = when {
                lc == t -> 0
                lc.startsWith(t) && t.length >= 3 -> 1
                t.startsWith(lc) && lc.length >= 4 -> 2
                (" $target ").contains(" $l ") && lc.length >= 4 -> 3
                lc.length >= 5 && distance(lc, t) <= (if (lc.length >= 8) 2 else 1) -> 4
                else -> continue
            }
            if (score < bestScore) {
                bestScore = score
                best = app
            }
        }
        return best
    }
}
