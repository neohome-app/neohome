/**
 * Le fuseau horaire de la maison, en un seul endroit.
 *
 * Jusqu'ici « Europe/Paris » était écrit en dur dans 17 fichiers (planning, scénarios, sauvegardes,
 * tarifs, fioul…) : hors du fuseau de Paris, le planning et les scénarios horaires auraient été décalés.
 *
 * D'où vient le fuseau, du plus sûr au plus vague :
 *   1. celui que la météo (Open-Meteo) donne pour l'adresse de la maison, retenu avec `setHouseTz` ;
 *   2. la variable d'environnement TZ (Docker, service systemd) ;
 *   3. le fuseau du système (réglé à l'installation du Raspberry Pi) ;
 *   4. « Europe/Paris », si rien d'autre n'est valable (UTC d'un conteneur nu compris).
 */

const DEFAULT_TZ = "Europe/Paris";

/** Un nom de fuseau IANA que le moteur JavaScript connaît vraiment. */
export function validTz(tz: unknown): tz is string {
  if (typeof tz !== "string" || !tz || tz === "GMT") return false;
  try {
    new Intl.DateTimeFormat("en-GB", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function systemTz(env: NodeJS.ProcessEnv = process.env): string {
  if (validTz(env.TZ)) return env.TZ;
  const sys = Intl.DateTimeFormat().resolvedOptions().timeZone;
  // Un conteneur sans réglage répond « UTC » : on préfère alors la valeur historique de NeoHome.
  return validTz(sys) && sys !== "UTC" && sys !== "Etc/UTC" ? sys : DEFAULT_TZ;
}

let learned: string | null = null;

/** Le fuseau de la maison (voir l'ordre en tête du fichier). */
export function houseTz(): string {
  return learned ?? systemTz();
}

/** Retient le fuseau de l'adresse de la maison (donné par la météo). Renvoie true s'il a changé. */
export function setHouseTz(tz: unknown): boolean {
  if (!validTz(tz) || tz === learned) return false;
  learned = tz;
  formats.clear();
  return true;
}

/** Pour les essais : revenir au fuseau du système. */
export function resetHouseTz() {
  learned = null;
  formats.clear();
}

const formats = new Map<string, Intl.DateTimeFormat>();

/**
 * Un `Intl.DateTimeFormat` dans le fuseau de la maison, gardé en cache (en créer un coûte cher).
 * Remplace les `new Intl.DateTimeFormat(locale, { timeZone: "Europe/Paris", … })` écrits en dur.
 */
export function tzFormat(locale: string, opts: Omit<Intl.DateTimeFormatOptions, "timeZone"> = {}): Intl.DateTimeFormat {
  const tz = houseTz();
  const key = `${tz}|${locale}|${JSON.stringify(opts)}`;
  let f = formats.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...opts, timeZone: tz });
    formats.set(key, f);
  }
  return f;
}
