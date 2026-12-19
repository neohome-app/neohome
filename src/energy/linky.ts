import type { Store } from "../store/db.js";
import { houseTz } from "../tz.js";

/**
 * Linky via Conso API (https://conso.boris.sh), passerelle communautaire open source vers
 * l'API Enedis « Mesure synchrone V2 ». Données de la veille (J-1), disponibles vers 8 h.
 *
 * - Un jeton personnel par compteur, obtenu en donnant son accord sur l'espace Enedis.
 * - Une seule série d'appels par jour, à une minute « pas ronde » (demande de l'auteur du service).
 * - Tout est rangé sur un appareil virtuel « linky » : historique et dernières valeurs.
 */

export const LINKY_DEVICE = "linky";
const BASE = "https://conso.boris.sh/api";
const USER_AGENT = "NeoHome (neohome.fr)";
const DAY = 864e5;

export type ConsoType =
  | "consommation_quotidienne"
  | "courbe_de_charge_consommation"
  | "puissance_conso_max_quotidienne"
  | "index_consommation"
  | "production_quotidienne";

export interface LinkyConfig {
  prm: string;
  token: string;
}

export interface LinkyStatus {
  lastAttempt: number | null;
  lastOk: number | null;
  lastError: string | null;
  /** Jour (AAAA-MM-JJ, heure de Paris) de la dernière relève complète. */
  lastDay: string | null;
  backfilled: boolean;
}

export class LinkyError extends Error {
  constructor(
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

type Fetch = (url: string, init: { headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

/* ---------- Dates à l'heure de la maison (houseTz, cf. src/tz.ts) ---------- */

const parisParts = (t: number) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: houseTz(), year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(t));
  const g = (k: string) => p.find((x) => x.type === k)!.value;
  return { day: `${g("year")}-${g("month")}-${g("day")}`, hour: Number(g("hour")), minute: Number(g("minute")) };
};
export const parisDay = (t: number) => parisParts(t).day;

/** Décalage de Paris par rapport à UTC (ms) à l'instant t. */
function parisOffset(t: number) {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: houseTz(), timeZoneName: "longOffset" }).formatToParts(new Date(t));
  const m = p.find((x) => x.type === "timeZoneName")?.value.match(/GMT([+-])(\d{2}):?(\d{2})?/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3] ?? 0)) * 60e3 : 0;
}

/** Instant d'une date Enedis : « 2026-10-27 », « 2026-10-27 00:30:00 » (heure de Paris) ou ISO avec décalage. */
export function parseEnedisDate(d: string): number {
  const s = d.trim();
  if (/[zZ]$|[+-]\d{2}:?\d{2}$/.test(s)) return Date.parse(s.replace(" ", "T"));
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/);
  if (!m) return NaN;
  const asUtc = Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0));
  return asUtc - parisOffset(asUtc - 2 * 3600e3);
}

/** Midi (UTC) d'un jour : repère stable pour les valeurs journalières, quel que soit le fuseau. */
export const dayPoint = (day: string) => Date.parse(`${day}T12:00:00Z`);
const addDays = (day: string, n: number) => new Date(dayPoint(day) + n * DAY).toISOString().slice(0, 10);

/* ---------- Lecture du format « Mesure synchrone V2 » ---------- */

export interface Series {
  name: string;
  unit: string;
  points: Array<{ d: string; v: number }>;
}

/** Aplatit la réponse V2 : grandeur[].points[] (séries) et contexte[].grandeur[].calendrier (index par cadran). */
export function parseV2(json: unknown): Series[] {
  const out: Series[] = [];
  const num = (v: unknown) => (typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN);
  type G = { grandeurMetier?: string; unite?: string; points?: Array<{ d: string; v: unknown }>; calendrier?: Array<{ classeTemporelle?: Array<{ libelleClasseTemporelle?: string; codeCadran?: string; idClasseTemporelle?: string; valeur?: Array<{ d: string; v: unknown }> }> }>; cadranTotalisateur?: { codeCadran?: string; valeur?: Array<{ d: string; v: unknown }> } };
  const push = (name: string, unit: string, pts: Array<{ d: string; v: unknown }> | undefined) => {
    const points = (pts ?? []).map((p) => ({ d: p.d, v: num(p.v) })).filter((p) => p.d && Number.isFinite(p.v));
    if (points.length) out.push({ name, unit, points });
  };
  const visit = (g: G) => {
    push(g.grandeurMetier ?? "", g.unite ?? "", g.points);
    for (const c of g.calendrier ?? []) for (const cl of c.classeTemporelle ?? []) push(cl.libelleClasseTemporelle ?? cl.codeCadran ?? cl.idClasseTemporelle ?? "?", g.unite ?? "", cl.valeur);
    if (g.cadranTotalisateur) push("Total", g.unite ?? "", g.cadranTotalisateur.valeur);
  };
  if (json && typeof json === "object") {
    const o = json as { grandeur?: G[]; contexte?: Array<{ grandeur?: G[] }> };
    for (const g of o.grandeur ?? []) visit(g);
    for (const c of o.contexte ?? []) for (const g of c.grandeur ?? []) visit(g);
  }
  return out;
}

/** Convertit en Wh / W / VA. */
export function toBase(v: number, unit: string): number {
  const u = unit.trim().toLowerCase();
  if (u === "kwh" || u === "kw" || u === "kva") return v * 1000;
  return v;
}

/* ---------- Service ---------- */

export class LinkyService {
  private running: Promise<void> | null = null;

  constructor(
    private readonly store: Store,
    private readonly fetcher: Fetch = (url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(60_000) }),
    private readonly now: () => number = () => Date.now(),
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  config(): LinkyConfig | null {
    return this.store.setting<LinkyConfig | null>("linky.config", null);
  }

  status(): LinkyStatus {
    return { lastAttempt: null, lastOk: null, lastError: null, lastDay: null, backfilled: false, ...this.store.setting<Partial<LinkyStatus>>("linky.status", {}) };
  }

  private setStatus(p: Partial<LinkyStatus>) {
    this.store.setSetting("linky.status", { ...this.status(), ...p });
  }

  /** Minute de relève propre à cette installation (entre 8 h 07 et 8 h 53), pour ne pas tomber pile sur l'heure. */
  minute(): number {
    let m = this.store.setting<number | null>("linky.minute", null);
    if (m === null) {
      m = 7 + Math.floor(Math.random() * 47);
      this.store.setSetting("linky.minute", m);
    }
    return m;
  }

  async request(type: ConsoType, start: string, end: string, cfg = this.config()): Promise<Series[]> {
    if (!cfg) throw new LinkyError("Linky non configuré", 409);
    const url = `${BASE}/${type}?pointId=${cfg.prm}&dateDebut=${start}&dateFin=${end}`;
    const res = await this.fetcher(url, { headers: { Authorization: `Bearer ${cfg.token}`, "User-Agent": USER_AGENT, Accept: "application/json" } });
    if (res.status === 401) throw new LinkyError("Jeton refusé : refais l'autorisation sur conso.boris.sh pour ce compteur", 401);
    if (res.status === 404) return []; // pas encore de mesure pour cette période
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new LinkyError(`Enedis / Conso API : erreur ${res.status}${body ? ` (${body.slice(0, 160)})` : ""}`, res.status >= 500 ? 502 : 400);
    }
    return parseV2(await res.json());
  }

  /** Vérifie un couple compteur + jeton avant de l'enregistrer. */
  async configure(cfg: LinkyConfig): Promise<{ days: number }> {
    const prm = cfg.prm.replace(/\s/g, "");
    if (!/^\d{14}$/.test(prm)) throw new LinkyError("Le numéro de compteur (PRM / PDL) fait 14 chiffres", 400);
    const token = cfg.token.trim();
    if (token.length < 20) throw new LinkyError("Jeton trop court : copie-le en entier depuis conso.boris.sh", 400);
    const today = parisDay(this.now());
    const series = await this.request("consommation_quotidienne", addDays(today, -7), today, { prm, token });
    this.store.setSetting("linky.config", { prm, token });
    this.setStatus({ lastError: null, backfilled: false });
    return { days: series[0]?.points.length ?? 0 };
  }

  forget() {
    this.store.setSetting("linky.config", null);
    this.store.setSetting("linky.status", {});
  }

  /** Relève : un an d'historique la première fois, puis les derniers jours (Enedis corrige parfois après coup). */
  pull(): Promise<void> {
    this.running ??= this.doPull().finally(() => (this.running = null));
    return this.running;
  }

  private async doPull() {
    const cfg = this.config();
    if (!cfg) return;
    const now = this.now();
    const today = parisDay(now);
    const first = !this.status().backfilled;
    this.setStatus({ lastAttempt: now });
    const gap = () => this.sleep(1200);
    try {
      // Consommation quotidienne (≤ 365 jours par appel)
      const daily = await this.request("consommation_quotidienne", addDays(today, first ? -365 : -14), today, cfg);
      this.saveDaily("dailyWh", daily);
      await gap();
      // Puissance maximale du jour
      const max = await this.request("puissance_conso_max_quotidienne", addDays(today, first ? -365 : -14), today, cfg);
      this.saveDaily("maxPowerVA", max);
      await gap();
      // Courbe de charge 30 min (≤ 7 jours par appel)
      const weeks = first ? 5 : 1;
      for (let w = 0; w < weeks; w++) {
        const end = addDays(today, -7 * w);
        const curve = await this.request("courbe_de_charge_consommation", addDays(end, -7), end, cfg);
        const pts = curve.flatMap((s) => s.points.map((p) => [parseEnedisDate(p.d), toBase(p.v, s.unit)] as [number, number])).filter(([t]) => Number.isFinite(t));
        this.store.upsertHistory(LINKY_DEVICE, "powerW", pts);
        await gap();
      }
      // Index par cadran (heures pleines / creuses…)
      const index = await this.request("index_consommation", addDays(today, -3), today, cfg);
      const last: Record<string, { wh: number; d: string }> = {};
      for (const s of index) {
        const p = s.points.at(-1);
        if (p) last[s.name] = { wh: toBase(p.v, s.unit), d: p.d };
      }
      if (Object.keys(last).length) this.store.setExtra("linky.index", last, now);
      const lastDay = this.store.historyPoints(LINKY_DEVICE, "dailyWh", 0).at(-1);
      this.setStatus({ lastOk: now, lastError: null, backfilled: true, lastDay: lastDay ? new Date(lastDay[0]).toISOString().slice(0, 10) : null });
    } catch (err) {
      this.setStatus({ lastError: (err as Error).message });
      throw err;
    }
  }

  private saveDaily(key: string, series: Series[]) {
    const s = series.find((x) => x.points.length);
    if (!s) return;
    const pts = s.points.map((p) => [dayPoint(p.d.slice(0, 10)), toBase(p.v, s.unit)] as [number, number]);
    this.store.upsertHistory(LINKY_DEVICE, key, pts);
  }

  /** À appeler toutes les 10 minutes : relève entre 8 h et 11 h, tant que la veille manque. */
  async tick(): Promise<boolean> {
    if (!this.config()) return false;
    const now = this.now();
    const { hour, minute } = parisParts(now);
    const yesterday = addDays(parisDay(now), -1);
    const st = this.status();
    if (st.backfilled && st.lastDay && st.lastDay >= yesterday) return false;
    const inWindow = (hour === 8 && minute >= this.minute()) || hour === 9 || hour === 10;
    const firstRun = !st.backfilled;
    if (!inWindow && !firstRun) return false;
    if (st.lastAttempt && now - st.lastAttempt < 55 * 60e3) return false;
    await this.pull().catch(() => {});
    return true;
  }

  /** Ce que l'interface affiche. */
  summary() {
    const cfg = this.config();
    const now = this.now();
    const daily = this.store.historyPoints(LINKY_DEVICE, "dailyWh", now - 400 * DAY);
    const byDay = new Map(daily.map(([t, v]) => [new Date(t).toISOString().slice(0, 10), v]));
    const today = parisDay(now);
    const month = today.slice(0, 7);
    const year = today.slice(0, 4);
    const sum = (f: (d: string) => boolean) => [...byDay].filter(([d]) => f(d)).reduce((a, [, v]) => a + v, 0);
    const last = daily.at(-1);
    const prevYearMonth = `${Number(year) - 1}${month.slice(4)}`;
    const first = this.store.historyPoints(LINKY_DEVICE, "dailyWh", 0)[0];
    return {
      configured: Boolean(cfg),
      since: first ? new Date(first[0]).toISOString().slice(0, 10) : null,
      prm: cfg ? `${cfg.prm.slice(0, 4)} •••• •••• ${cfg.prm.slice(-2)}` : null,
      status: this.status(),
      lastDay: last ? { day: new Date(last[0]).toISOString().slice(0, 10), kWh: last[1] / 1000 } : null,
      monthKWh: sum((d) => d.startsWith(month)) / 1000,
      sameMonthLastYearKWh: sum((d) => d.startsWith(prevYearMonth) && d.slice(8) <= (last ? new Date(last[0]).toISOString().slice(8, 10) : "31")) / 1000,
      yearKWh: sum((d) => d.startsWith(year)) / 1000,
      daily: daily.filter(([t]) => t > now - 62 * DAY).map(([t, v]) => [t, Math.round(v) / 1000] as [number, number]),
      maxPower: this.store.historyPoints(LINKY_DEVICE, "maxPowerVA", now - 62 * DAY),
      curve: this.store.historyPoints(LINKY_DEVICE, "powerW", now - 8 * DAY),
      index: this.store.extra<Record<string, { wh: number; d: string }>>("linky.index"),
    };
  }
}
