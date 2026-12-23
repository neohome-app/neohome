/**
 * Langue de l'interface : français (la langue du code), anglais, allemand, espagnol.
 *
 * Le texte français sert de clé : `tr("Chauffe la maison")` rend la traduction si elle existe, sinon le
 * français. Les valeurs variables passent en paramètres : `tr("il y a {n} min", { n })`.
 * Les dictionnaires sont dans le paquet de l'appli, donc prêts dès le premier module chargé ; changer de
 * langue recharge la page, si bien que même les textes calculés une seule fois au chargement suivent.
 * Les textes envoyés par le serveur (noms des mesures, états, erreurs) passent aussi par tr() à
 * l'affichage : ce qui n'a pas de traduction, comme le nom d'un appareil, reste tel quel.
 */
import de from "../i18n/de.json" with { type: "json" };
import en from "../i18n/en.json" with { type: "json" };
import es from "../i18n/es.json" with { type: "json" };

export type Lang = "fr" | "en" | "de" | "es";
export const LANGS: Array<{ id: Lang; name: string }> = [
  { id: "fr", name: "Français" },
  { id: "en", name: "English" },
  { id: "de", name: "Deutsch" },
  { id: "es", name: "Español" },
];
const KEY = "neohome.lang";
const LOCALES: Record<Lang, string> = { fr: "fr-FR", en: "en-GB", de: "de-DE", es: "es-ES" };

const isLang = (v: unknown): v is Lang => v === "fr" || v === "en" || v === "de" || v === "es";

function initial(): Lang {
  try {
    const saved = localStorage.getItem(KEY);
    if (isLang(saved)) return saved;
  } catch {
    /* stockage indisponible : on suit le navigateur */
  }
  // Hors navigateur (tests, serveur) : français, la langue du code.
  if (typeof document === "undefined") return "fr";
  const nav = (typeof navigator !== "undefined" ? navigator.languages ?? [navigator.language] : []).map((l) => l.slice(0, 2).toLowerCase());
  return nav.find(isLang) ?? "fr";
}

export const lang: Lang = initial();
/** Code de langue complet pour Intl (dates, nombres). */
export const locale = LOCALES[lang];

const dict: Record<string, string> = { fr: {}, en, de, es }[lang];
if (typeof document !== "undefined") document.documentElement.lang = lang;

/** Choisit la langue et recharge la page pour l'appliquer partout. */
export function setLang(next: Lang) {
  try {
    localStorage.setItem(KEY, next);
  } catch {
    /* rien */
  }
  location.reload();
}

/** Traduit un texte français ; `{nom}` est remplacé par la valeur du même nom. */
export function tr(fr: string, params?: Record<string, unknown>): string {
  const s = (lang === "fr" ? fr : dict[fr]) || fr;
  if (!params) return s;
  // « {v?appareils:appareil} » : le pluriel d'une traduction, choisi selon que le trou est rempli
  // (le français, lui, passe « s » ou rien).
  return s
    .replace(/\{(\w+)\?([^:}]*):([^}]*)\}/g, (_, k: string, many: string, one: string) => (params[k] ? many : one))
    .replace(/\{(\w+)\}/g, (m, k: string) => (k in params ? String(params[k] ?? "") : m));
}

const NUM = /-?\d+(?:[,.]\d+)?/g;
/** Un morceau avec des nombres : « eau à 45 °C » se cherche sous « eau à {n} °C ». */
function trNumbers(part: string): string {
  const nums = part.match(NUM);
  if (!nums) return tr(part);
  let i = 0;
  const key = part.replace(NUM, () => (i++ === 0 ? "{n}" : `{n${i}}`));
  if (!dict[key]) return part.replace(NUM, (m) => (lang === "fr" ? m : m.replace(",", lang === "en" ? "." : ",")));
  const params: Record<string, string> = {};
  nums.forEach((m, k) => (params[k === 0 ? "n" : `n${k + 1}`] = lang === "en" ? m.replace(",", ".") : m));
  return tr(key, params);
}

/**
 * Texte composé par le serveur : la phrase entière si elle est connue, sinon morceau par morceau
 * (« chauffe la maison, 11 %, eau à 45 °C »), les nombres mis de côté.
 */
export function trServer(s: string): string {
  if (lang === "fr" || !s) return s;
  const known = cache.get(s);
  if (known !== undefined) return known;
  const out = dict[s] ?? fromTemplate(s, 0) ?? s.split(", ").map((p) => dict[p] ?? fromTemplate(p, 0) ?? trNumbers(p)).join(", ");
  if (cache.size > 5000) cache.clear();
  cache.set(s, out);
  return out;
}

const cache = new Map<string, string>();
type Template = { re: RegExp; key: string; names: string[] };
let templates: Template[] | null = null;

/** Les phrases à trous du dictionnaire (« Base de données : {n} »), les plus précises d'abord. */
function allTemplates(): Template[] {
  if (templates) return templates;
  const esc = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  templates = [];
  for (const key of Object.keys(dict)) {
    const parts = key.split(/(\{\w+\})/);
    if (parts.length < 3) continue;
    const fixed = parts.filter((_, i) => i % 2 === 0).join("");
    if (fixed.trim().length < 4) continue;
    // Deux trous collés ne se séparent pas sans ambiguïté.
    if (parts.some((p, i) => i % 2 === 0 && i > 0 && i < parts.length - 1 && p === "")) continue;
    const names: string[] = [];
    const src = parts.map((p, i) => (i % 2 ? (names.push(p.slice(1, -1)), "(.+?)") : esc(p))).join("");
    templates.push({ re: new RegExp(`^${src}$`, "s"), key, names });
  }
  const weight = (t: Template) => t.key.replace(/\{\w+\}/g, "").length;
  templates.sort((a, b) => weight(b) - weight(a));
  return templates;
}

/** « Alerte : Brûleur à l'arrêt » se lit comme « Alerte : {n} », et chaque trou se traduit à son tour. */
function fromTemplate(s: string, depth: number): string | undefined {
  if (depth > 2) return undefined;
  for (const t of allTemplates()) {
    const m = t.re.exec(s);
    if (!m) continue;
    const params: Record<string, string> = {};
    t.names.forEach((n, i) => {
      const v = m[i + 1]!;
      params[n] = dict[v] ?? fromTemplate(v, depth + 1) ?? (lang === "en" ? v.replace(/(\d),(\d)/g, "$1.$2") : v);
    });
    return tr(t.key, params);
  }
  return undefined;
}
