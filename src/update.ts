/**
 * Mise à jour de NeoHome depuis l'appli.
 *
 * Un client ne tapera jamais `apt`. Cette brique permet :
 *   - de SAVOIR si une version plus récente existe sur son rayon (lecture seule, sans droits) ;
 *   - de LANCER la mise à jour, avec retour arrière automatique si la nouvelle version ne démarre pas.
 *
 * La partie « lancer » a besoin des droits root (apt). Elle passe par un petit service système
 * dédié (`neohome-update.service`, livré dans le paquet), déclenché par un fichier que systemd surveille. Tout le calcul
 * ici (quel rayon, quelle version, comparaison, lecture de l'état) reste testable sans la machine.
 */

import { readFileSync } from "node:fs";
import { join } from "node:path";

export type Channel = "stable" | "test";
export type DebArch = "arm64" | "armhf" | "amd64";

/** Hôte du dépôt apt de NeoHome. */
export const APT_HOST = "https://apt.neohome.fr";

/** Fichier de sources apt du 21 (pour lire le rayon). */
export const APT_SOURCES = "/etc/apt/sources.list.d/neohome.list";
/**
 * État d'une mise à jour, écrit par le service système (root) et seulement lu par l'appli.
 * Dans un dossier à lui (StateDirectory du service), où NeoHome ne peut rien écrire : un script root
 * n'écrit jamais dans un dossier que l'utilisateur « neohome » contrôle.
 */
export const STATUS_FILE = "/var/lib/neohome-update/status.json";
/**
 * Demande de mise à jour : l'appli écrit ce fichier, systemd (neohome-update.path) le voit et lance
 * neohome-update.service en root. Pas de sudo : le service NeoHome tourne avec NoNewPrivileges, qui
 * l'interdit, et c'est très bien ainsi.
 */
export const REQUEST_FILE = "/var/lib/neohome/update-request";
/** Présence = la mise à jour en un clic est activée sur cette machine (sudo neohome-setup --maj). */
export const ENABLED_LINK = "/etc/systemd/system/paths.target.wants/neohome-update.path";

/** L'architecture Debian de la machine, à partir de `process.arch`. */
export function debArch(nodeArch: string = process.arch): DebArch {
  if (nodeArch === "arm64") return "arm64";
  if (nodeArch === "arm") return "armhf";
  return "amd64"; // x64 et le reste
}

/**
 * Le rayon (stable / test) lu dans le fichier de sources apt du 21.
 * Exemple de ligne : `deb [signed-by=…] https://apt.neohome.fr stable main`.
 */
export function detectChannel(sourcesText: string): Channel {
  for (const raw of sourcesText.split("\n")) {
    const line = raw.trim();
    // Les deux noms du dépôt : apt.neohome.fr, et apt.neovation.fr sur les machines installées avant le 18/12/2026.
    if (!line || line.startsWith("#") || !/\bapt\.(neohome|neovation)\.fr\b/.test(line)) continue;
    const parts = line.split(/\s+/);
    const i = parts.indexOf("main");
    const suite = i > 0 ? parts[i - 1] : undefined;
    if (suite === "test") return "test";
    if (suite === "stable") return "stable";
  }
  return "stable"; // par défaut, le rayon prudent
}

/**
 * La version réellement installée : celle du paquet, écrite à la fabrication dans le fichier `VERSION` posé à côté
 * de l'appli (`0.1.0+202612131417.d89a563`). Le `package.json` ne dit que `0.1.0`, sans la date : avec lui seul,
 * NeoHome ne voit jamais qu'il est en retard. Hors paquet (Docker, développement), on garde `fallback`.
 */
export function installedVersion(appDir: string | URL, fallback: string, read: (p: string | URL) => string = (p) => readFileSync(p, "utf8")): string {
  try {
    const v = read(typeof appDir === "string" ? join(appDir, "VERSION") : new URL("VERSION", appDir)).trim();
    return /^[\w.+~:-]{1,80}$/.test(v) ? v : fallback;
  } catch {
    return fallback;
  }
}

/** L'horodatage (AAAAMMJJHHMM) contenu dans une version `0.1.0+202612131417.d89a563`, ou null. */
export function versionStamp(version: string): number | null {
  const m = version.match(/\+(\d{12})\b/);
  return m ? Number(m[1]) : null;
}

/** b est-elle plus récente que a ? (par l'horodatage de la version ; sinon, jamais) */
export function isNewer(a: string, b: string): boolean {
  const sa = versionStamp(a);
  const sb = versionStamp(b);
  return sa !== null && sb !== null && sb > sa;
}

/**
 * La version de `neohome` publiée dans un index apt `Packages`.
 * S'il y en a plusieurs, on garde la plus récente.
 */
export function parsePackagesVersion(packagesText: string): string | null {
  let best: string | null = null;
  for (const block of packagesText.split(/\n\s*\n/)) {
    if (!/^Package:\s*neohome\s*$/m.test(block)) continue;
    const v = block.match(/^Version:\s*(.+?)\s*$/m)?.[1];
    if (v && (best === null || isNewer(best, v))) best = v;
  }
  return best;
}

export interface UpdateCheck {
  current: string;
  channel: Channel;
  arch: DebArch;
  /** Dernière version publiée sur le rayon, ou null si le dépôt est injoignable. */
  latest: string | null;
  updateAvailable: boolean;
  /** Renseigné quand le dépôt n'a pas pu être lu. */
  error?: string;
}

type FetchLike = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** URL de l'index des paquets du rayon pour cette architecture. */
export function packagesUrl(channel: Channel, arch: DebArch): string {
  return `${APT_HOST}/dists/${channel}/main/binary-${arch}/Packages`;
}

/**
 * Regarde, sans aucun droit particulier, si une version plus récente existe sur le rayon de la maison.
 * Ne lance rien : c'est de la lecture seule.
 */
export async function checkUpdate(opts: {
  version: string;
  sourcesText: string;
  fetchImpl?: FetchLike;
  arch?: DebArch;
}): Promise<UpdateCheck> {
  const channel = detectChannel(opts.sourcesText);
  const arch = opts.arch ?? debArch();
  const base: UpdateCheck = { current: opts.version, channel, arch, latest: null, updateAvailable: false };
  const fetchImpl = opts.fetchImpl ?? (fetch as unknown as FetchLike);
  try {
    const res = await fetchImpl(packagesUrl(channel, arch), { signal: AbortSignal.timeout(15_000) });
    if (!res.ok) return { ...base, error: `dépôt injoignable (HTTP ${res.status})` };
    const latest = parsePackagesVersion(await res.text());
    if (!latest) return { ...base, error: "paquet neohome absent de l'index" };
    return { ...base, latest, updateAvailable: isNewer(opts.version, latest) };
  } catch (e) {
    return { ...base, error: `dépôt injoignable : ${(e as Error)?.message ?? "erreur inconnue"}` };
  }
}

/* ---------- Nouveautés : ce qui change entre la version installée et celle du rayon ---------- */

/** Les nouveautés publiées par le site (la page « Nouveautés », en JSON), dans les trois langues. */
export const NOTES_URL = "https://neohome.fr/nouveautes.json";
/** La page à lire pour le détail, par langue. */
export const NOTES_PAGES: Record<string, string> = { fr: "https://neohome.fr/nouveautes/", en: "https://neohome.fr/en/whats-new/", de: "https://neohome.fr/de/neuigkeiten/", es: "https://neohome.fr/es/novedades/" };

export interface ReleaseNote {
  /** Jour de sortie, AAAA-MM-JJ. */
  date: string;
  title: string;
  items: string[];
  /**
   * Première version qui contient tout ce que la note annonce, sous la forme du tampon des versions
   * (AAAAMMJJHHMM, celui de `0.1.0+202612181150.4a53560`). Absent des notes anciennes : on compare alors les jours.
   */
  build?: string;
}

/** Le jour (AAAA-MM-JJ) d'une version `0.1.0+202612161852.464c5f5`, ou null si elle n'est pas datée. */
export function versionDay(version: string | null | undefined): string | null {
  const m = (version ?? "").match(/\+(\d{4})(\d{2})(\d{2})\d{4}\b/);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/** Lit le fichier du site sans lui faire confiance : la langue demandée, sinon le français ; rien d'autre que du texte court. */
export function parseNotes(json: unknown, lang: string): ReleaseNote[] {
  const all = json && typeof json === "object" ? (json as Record<string, unknown>) : {};
  const list = Array.isArray(all[lang]) ? all[lang] : Array.isArray(all.fr) ? all.fr : [];
  const text = (v: unknown, max: number) => (typeof v === "string" ? v.slice(0, max) : "");
  return (list as unknown[])
    .map((n) => {
      const o = n && typeof n === "object" ? (n as Record<string, unknown>) : {};
      const build = text(o.build, 12);
      return { date: text(o.date, 10), title: text(o.title, 120), items: (Array.isArray(o.items) ? o.items : []).map((x) => text(x, 300)).filter(Boolean).slice(0, 12), ...(/^\d{12}$/.test(build) ? { build } : {}) };
    })
    .filter((n) => /^\d{4}-\d{2}-\d{2}$/.test(n.date) && n.title)
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : (b.build ?? "").localeCompare(a.build ?? "")));
}

/**
 * Ce que la mise à jour apporte : les nouveautés que la version installée n'a pas et que la version proposée a.
 * Une note qui dit sa version (`build`) est comparée aux versions elles-mêmes, à la minute : deux versions du même
 * jour ne se confondent plus. Une note ancienne, sans version, est comparée au jour près, comme avant.
 * Une version installée sans date (Docker, développement) : les trois dernières notes.
 */
export function notesBetween(notes: ReleaseNote[], installed: string, latest: string | null, max = 8): ReleaseNote[] {
  const from = versionStamp(installed);
  const to = latest ? versionStamp(latest) : null;
  const fromDay = versionDay(installed);
  if (from === null || !fromDay) return notes.slice(0, 3);
  const toDay = versionDay(latest);
  return notes.filter((n) => (n.build ? Number(n.build) > from && (to === null || Number(n.build) <= to) : n.date > fromDay && (!toDay || n.date <= toDay))).slice(0, max);
}

/** Va chercher les nouveautés sur le site. En cas d'échec : une liste vide et la raison (la mise à jour reste possible). */
export async function fetchNotes(lang: string, fetchImpl: typeof fetch = fetch, url = NOTES_URL): Promise<{ notes: ReleaseNote[]; error?: string }> {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) return { notes: [], error: `site injoignable (HTTP ${res.status})` };
    return { notes: parseNotes(await res.json(), lang) };
  } catch (e) {
    return { notes: [], error: `site injoignable : ${(e as Error)?.message ?? "erreur inconnue"}` };
  }
}

/** Étapes d'une mise à jour en cours (écrites par le service système, lues par l'appli). */
export type UpdatePhase = "idle" | "updating" | "checking" | "ok" | "rolledback" | "failed";

export interface UpdateStatus {
  phase: UpdatePhase;
  /** Dans « updating » : lecture du dépôt (« fetch ») puis téléchargement et installation (« install »). */
  step?: "fetch" | "install";
  /** Version d'où l'on part. */
  from?: string;
  /** Version visée. */
  to?: string;
  /** Message lisible (succès, cause d'un retour arrière…). */
  message?: string;
  /** Horodatage de la dernière écriture (ms). */
  at?: number;
}

/** Une demande restée sans nouvelles du service compte comme « en cours » pendant ce délai, pas plus. */
export const REQUEST_GRACE_MS = 15 * 60_000;

/**
 * L'état à montrer : celui du service, sauf si l'appli vient de déposer une demande que le service n'a
 * pas encore prise (les toutes premières secondes) : alors « en cours », avec les versions de la demande.
 */
export function currentStatus(statusJson: string | null | undefined, requestJson: string | null | undefined, now = Date.now()): UpdateStatus {
  const status = parseStatus(statusJson);
  type Request = { at?: unknown; from?: unknown; to?: unknown };
  const read = (): Request | null => {
    try {
      const o: unknown = requestJson ? JSON.parse(requestJson) : null;
      return o && typeof o === "object" ? (o as Request) : null;
    } catch {
      return null;
    }
  };
  const req = read();
  // Le service date à la seconde : une seconde de marge pour ne pas masquer sa réponse.
  if (req && typeof req.at === "number" && req.at > (status.at ?? 0) + 999 && now - req.at < REQUEST_GRACE_MS) {
    return { phase: "updating", at: req.at, ...(typeof req.from === "string" ? { from: req.from } : {}), ...(typeof req.to === "string" ? { to: req.to } : {}) };
  }
  return status;
}

/** Lit le fichier d'état écrit par le service de mise à jour (tolérant : « idle » si absent/illisible). */
export function parseStatus(json: string | null | undefined): UpdateStatus {
  if (!json) return { phase: "idle" };
  try {
    const o = JSON.parse(json) as Partial<UpdateStatus>;
    const phases: UpdatePhase[] = ["idle", "updating", "checking", "ok", "rolledback", "failed"];
    const { step, ...rest } = o;
    return { ...rest, phase: phases.includes(o.phase as UpdatePhase) ? (o.phase as UpdatePhase) : "idle", ...(step === "fetch" || step === "install" ? { step } : {}) };
  } catch {
    return { phase: "idle" };
  }
}
