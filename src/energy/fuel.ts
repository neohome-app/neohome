import type { Store } from "../store/db.js";
import { houseTz } from "../tz.js";
import type { Forecast } from "../weather/openmeteo.js";
import { calibrate, dayKey, startOfDay, timeline, type BoilerThresholds } from "./boiler.js";
import { futureOutside, hourBurn, hourFloor, hourly, learnHeatModel, meanSeries, simulateBurn, smooth, WINDOW_H, type HeatModel, type Normals, type WindowObs } from "./heatModel.js";

/**
 * Réserve de fioul : la cuve suivie à partir du temps de marche du brûleur.
 *
 * L'utilisateur relève la jauge (litres, date) et note les livraisons (niveau après le plein).
 * NeoHome apprend le débit du brûleur (L/h) sur toutes les suites de relevés où la prise de la
 * chaudière a mesuré : litres consommés contre heures exactes de brûleur actif (voir `learnRate`).
 * Niveau estimé = dernier relevé − débit × heures de brûleur depuis.
 * Sans relevé assez espacé, on peut donner le débit à la main (gicleur 0,85 USgal/h × 3,785 ≈ 3,2 L/h).
 */

export type FuelKind = "reading" | "refill";

export interface FuelReading {
  id: string;
  at: number;
  /** Litres dans la cuve à cet instant (après la livraison pour un plein). */
  liters: number;
  kind: FuelKind;
  note?: string;
}

export interface FuelSettings {
  /** Contenance de la cuve (L), pour afficher un pourcentage. */
  capacity: number | null;
  /** Réserve à ne pas entamer (fond de cuve, boues) : 100 L par défaut. */
  reserve: number;
  /** M'alerter quand la réserve est à moins de N jours. */
  alertDays: number;
  /** Débit du brûleur donné à la main (L/h) ; sinon le débit appris. */
  rateOverride: number | null;
}

export const DEFAULT_FUEL_SETTINGS: FuelSettings = { capacity: null, reserve: 100, alertDays: 15, rateOverride: null };

/** 1 gallon américain = 3,785 L (débit des gicleurs en USgal/h). */
export const USGAL_L = 3.785;
/** Un relevé de jauge sans nouvelle depuis plus longtemps : petit rappel. */
export const STALE_DAYS = 30;

const H = 3600e3;
const DAY = 24 * H;
const round1 = (x: number) => Math.round(x * 10) / 10;
const round2 = (x: number) => Math.round(x * 100) / 100;
/** Minuit du jour suivant (robuste aux changements d'heure). */
const nextDay = (dayStart: number) => startOfDay(dayStart + 30 * H);

/* ---------- Temps de marche du brûleur ---------- */

export type Interval = [number, number];

/** Au-delà, une mesure « brûleur actif » sans nouvelle ne compte plus (NeoHome arrêté, prise muette). */
export const MAX_HOLD_MS = 4 * H;

/** Plages où le brûleur tournait (allumage + flamme), d'après la puissance de la prise. */
export function burnerIntervals(points: Array<[number, number]>, from: number, to: number, t: BoilerThresholds): Interval[] {
  const pts: Array<[number, number]> = [];
  const sorted = [...points].sort((a, b) => a[0] - b[0]);
  for (let i = 0; i < sorted.length; i++) {
    const [time, w] = sorted[i]!;
    pts.push([time, w]);
    const next = sorted[i + 1]?.[0] ?? to;
    if (w >= t.burnMin && next - time > MAX_HOLD_MS) pts.push([time + MAX_HOLD_MS, t.levels.standby]);
  }
  const out: Interval[] = [];
  for (const s of timeline(pts, from, to, t)) {
    if (s.phase !== "burn" && s.phase !== "ignition") continue;
    const last = out.at(-1);
    if (last && last[1] >= s.start) last[1] = Math.max(last[1], s.end);
    else out.push([s.start, s.end]);
  }
  return out;
}

/** Plages d'après l'historique 1/0 du capteur virtuel « boiler.burnerOn » (repli sans la puissance). */
export function intervalsFromOnOff(points: Array<[number, number]>, to: number): Interval[] {
  const out: Interval[] = [];
  let start: number | null = null;
  for (const [t, v] of points) {
    if (t > to) break;
    if (v && start === null) start = t;
    else if (!v && start !== null) {
      if (t > start) out.push([start, t]);
      start = null;
    }
  }
  if (start !== null && to > start) out.push([start, to]);
  return out;
}

/**
 * Compteur d'heures de brûleur : heures exactes entre deux instants quelconques.
 * Avant `coverFrom` (début de l'historique), le temps de marche est inconnu.
 */
/** Retire des plages les trous (prise muette) : on n'y sait rien du brûleur. */
function subtract(iv: Interval[], gaps: Interval[]): Interval[] {
  let out = iv.map((x) => [...x] as Interval);
  for (const [g0, g1] of gaps) {
    const next: Interval[] = [];
    for (const [a, b] of out) {
      if (b <= g0 || a >= g1) next.push([a, b]);
      else {
        if (a < g0) next.push([a, g0]);
        if (b > g1) next.push([g1, b]);
      }
    }
    out = next;
  }
  return out;
}

/** Silences de plus de `maxGapMs` entre deux mesures de la prise (et jusqu'à `to`). */
export function dataGaps(times: number[], from: number, to: number, maxGapMs = MAX_GAP_MS): Interval[] {
  const ts = times.filter((t) => t >= from && t <= to).sort((a, b) => a - b);
  const out: Interval[] = [];
  for (let i = 0; i < ts.length; i++) {
    const a = ts[i]!;
    const b = ts[i + 1] ?? to;
    if (b - a > maxGapMs) out.push([a, b]);
  }
  return out;
}

/** Au-delà de ce silence, la prise est considérée muette (débranchée, hors réseau). */
export const MAX_GAP_MS = 6 * H;

/** Prise coupée (0 W) et sans nouvelles : rien n'a changé. On attend ce délai avant de la dire muette. */
export const OFF_SILENCE_MS = 24 * H;

/**
 * Ce que le compteur d'énergie de la prise dit d'un silence. Une prise ne publie que les changements :
 * coupée par NeoHome (hors-gel), elle se tait des heures sans être muette, et la chaudière n'a rien brûlé.
 * Pour chaque trou : heures de brûleur au plus possibles (kWh passés ÷ puissance minimale du brûleur),
 * ou null quand on ne sait rien (pas de compteur, ou chaudière sous tension au début puis compteur figé :
 * la prise a été retirée du circuit et la chaudière a pu tourner sans elle).
 * Les trous où la chaudière n'a rien pu brûler sont retirés : ce sont des heures mesurées, à zéro.
 */
export function qualifyGaps(
  gaps: Interval[],
  power: Array<[number, number]>,
  energy: Array<[number, number]>,
  t: BoilerThresholds,
  to: number,
): { gaps: Interval[]; caps: Array<number | null> } {
  const pw = [...power].sort((a, b) => a[0] - b[0]);
  const en = [...energy].sort((a, b) => a[0] - b[0]);
  /** Indice du premier point après `time` (recherche par moitiés : l'historique d'une prise est long). */
  const firstAfter = (pts: Array<[number, number]>, time: number) => {
    let lo = 0;
    let hi = pts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (pts[mid]![0] <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const lastAtOrBefore = (pts: Array<[number, number]>, time: number) => pts[firstAfter(pts, time) - 1] ?? null;
  const out: Interval[] = [];
  const caps: Array<number | null> = [];
  for (const g of gaps) {
    const [g0, g1] = g;
    const before = lastAtOrBefore(pw, g0);
    const startOff = before !== null && before[1] < t.offMax;
    // Silence en cours, prise coupée : rien à signaler tant qu'il reste court.
    if (g1 >= to && startOff && g1 - g0 < OFF_SILENCE_MS) continue;
    const e0 = lastAtOrBefore(en, g0);
    const e1 = en[firstAfter(en, g1 - 1)] ?? null;
    let cap: number | null = null;
    if (e0 && e1 && e1[1] >= e0[1]) {
      const wh = (e1[1] - e0[1]) * 1000;
      const inCircuit = wh >= 0.5 * t.levels.standby * ((g1 - g0) / H);
      if (startOff || inCircuit) cap = wh / t.burnMin;
    }
    if (cap !== null && cap < 1 / 60) continue; // moins d'une minute de brûleur possible : chaudière arrêtée
    out.push(g);
    caps.push(cap);
  }
  return { gaps: out, caps };
}

/**
 * Compteur d'heures de brûleur : heures exactes entre deux instants quelconques.
 * Avant `coverFrom` (début de l'historique), le temps de marche est inconnu. Pendant les trous
 * (prise muette), les heures viennent de l'estimation (modèle de chauffe) si on en a une.
 */
export class BurnClock {
  private readonly iv: Interval[];
  private readonly cumStart: number[];

  constructor(
    intervals: Interval[],
    readonly coverFrom: number | null,
    readonly gaps: Interval[] = [],
    private readonly estimate: ((a: number, b: number) => number) | null = null,
    /** Par trou : heures de brûleur au plus possibles d'après le compteur d'énergie (null : inconnu). */
    private readonly caps: Array<number | null> = [],
  ) {
    this.iv = subtract([...intervals].sort((a, b) => a[0] - b[0]), gaps);
    this.cumStart = [];
    let acc = 0;
    for (const [a, b] of this.iv) {
      this.cumStart.push(acc);
      acc += b - a;
    }
  }

  /** Le même compteur, avec les trous comblés par `estimate` (heures de brûleur sur [a, b]). */
  withEstimate(estimate: (a: number, b: number) => number): BurnClock {
    return new BurnClock(this.iv, this.coverFrom, this.gaps, estimate, this.caps);
  }

  get estimated(): boolean {
    return this.estimate !== null;
  }

  /** Millisecondes de brûleur actif avant `t`. */
  private cum(t: number): number {
    let lo = 0;
    let hi = this.iv.length - 1;
    let idx = -1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (this.iv[mid]![0] <= t) {
        idx = mid;
        lo = mid + 1;
      } else hi = mid - 1;
    }
    if (idx < 0) return 0;
    const [a, b] = this.iv[idx]!;
    return this.cumStart[idx]! + Math.min(t, b) - a;
  }

  /** Heures de brûleur actif entre `a` et `b` (mesurées, plus estimées pendant les trous). */
  hours(a: number, b: number): number {
    if (b <= a) return 0;
    let h = (this.cum(b) - this.cum(a)) / H;
    if (this.estimate) {
      for (let i = 0; i < this.gaps.length; i++) {
        const [g0, g1] = this.gaps[i]!;
        const x = Math.max(a, g0);
        const y = Math.min(b, g1);
        if (y <= x) continue;
        const cap = this.caps[i] ?? null;
        const est = this.estimate(x, y);
        h += cap === null ? est : Math.min(est, (cap * (y - x)) / (g1 - g0));
      }
    }
    return h;
  }

  /** Durée (ms) des trous de la prise entre `a` et `b`. */
  gapMs(a: number, b: number): number {
    let ms = 0;
    for (const [g0, g1] of this.gaps) ms += Math.max(0, Math.min(b, g1) - Math.max(a, g0));
    return ms;
  }

  /** L'historique couvre-t-il l'instant `t` ? */
  covers(t: number): boolean {
    return this.coverFrom !== null && t >= this.coverFrom;
  }
}

/* ---------- Débit appris ---------- */

export interface LearnedRate {
  /** L/h */
  value: number;
  from: number;
  to: number;
  liters: number;
  hours: number;
}

export const LEARN = { minHours: 8, minLiters: 30, minRate: 0.5, maxRate: 15 };

/**
 * Débit appris sur TOUTES les suites de relevés où la prise a mesuré : droites des moindres carrés
 * « litres = a − débit × heures de brûleur cumulées », une par suite, avec la même pente.
 * Une suite s'arrête à une livraison (le niveau saute) et à un intervalle où la prise a été muette
 * plus d'un quart du temps (heures de brûleur trop incertaines) ; elle reprend au relevé suivant.
 * Une jauge à aiguille se lit à quelques dizaines de litres près : deux relevés rapprochés donneraient
 * un débit absurde, alors que la pente sur toutes les suites lisse ces erreurs de lecture. Le débit du
 * brûleur ne change pas avec un plein : les suites d'avant la livraison comptent aussi.
 */
export function learnRate(entries: FuelReading[], clock: BurnClock): LearnedRate | null {
  const list = [...entries].sort((a, b) => a.at - b.at).filter((e) => clock.covers(e.at));
  const runs: FuelReading[][] = [];
  let run: FuelReading[] = [];
  for (const e of list) {
    const prev = run.at(-1);
    if (prev && e.kind === "reading" && clock.gapMs(prev.at, e.at) <= 0.25 * (e.at - prev.at)) run.push(e);
    else {
      if (run.length > 1) runs.push(run);
      run = [e];
    }
  }
  if (run.length > 1) runs.push(run);
  let sxx = 0;
  let sxy = 0;
  let hours = 0;
  let liters = 0;
  for (const r of runs) {
    const t0 = r[0]!.at;
    const pts = r.map((e) => ({ x: clock.hours(t0, e.at), y: e.liters }));
    const n = pts.length;
    const mx = pts.reduce((s, p) => s + p.x, 0) / n;
    const my = pts.reduce((s, p) => s + p.y, 0) / n;
    sxx += pts.reduce((s, p) => s + (p.x - mx) ** 2, 0);
    sxy += pts.reduce((s, p) => s + (p.x - mx) * (p.y - my), 0);
    hours += pts[n - 1]!.x;
    liters += pts[0]!.y - pts[n - 1]!.y;
  }
  if (!runs.length || hours < LEARN.minHours || liters < LEARN.minLiters || sxx <= 0) return null;
  const value = -sxy / sxx;
  if (value < LEARN.minRate || value > LEARN.maxRate) return null;
  return { value: round2(value), from: runs[0]![0]!.at, to: runs.at(-1)!.at(-1)!.at, liters: round1(liters), hours: round2(hours) };
}

/* ---------- Météo : litres ≈ k × degrés-heures ---------- */

/**
 * Degrés-heures sous `indoor` entre `from` et `to` (température tenue jusqu'au point suivant,
 * au plus 3 h). Null si moins de 60 % de la période est couverte.
 */
export function degreeHours(temps: Array<[number, number]>, from: number, to: number, indoor: number): number | null {
  const pts = temps.filter(([t]) => t < to).sort((a, b) => a[0] - b[0]);
  let sum = 0;
  let covered = 0;
  for (let i = 0; i < pts.length; i++) {
    const [t, temp] = pts[i]!;
    const a = Math.max(t, from);
    const b = Math.min(pts[i + 1]?.[0] ?? to, t + 3 * H, to);
    if (b <= a) continue;
    sum += Math.max(0, indoor - temp) * ((b - a) / H);
    covered += b - a;
  }
  if (covered < 0.6 * (to - from)) return null;
  return (sum * (to - from)) / covered;
}

export interface WeatherFit {
  /** Litres par degré-heure. */
  k: number;
  days: number;
}

/** k par moindres carrés passant par zéro (litres/jour contre degrés-heures/jour). */
export function fitK(days: Array<{ liters: number; dh: number | null }>): WeatherFit | null {
  const ok = days.filter((d): d is { liters: number; dh: number } => d.dh !== null && d.dh >= 0);
  if (ok.length < 4) return null;
  const sxy = ok.reduce((a, d) => a + d.liters * d.dh, 0);
  const sxx = ok.reduce((a, d) => a + d.dh * d.dh, 0);
  const sy = ok.reduce((a, d) => a + d.liters, 0);
  if (sxx <= 0 || sy <= 0) return null;
  return { k: sxy / sxx, days: ok.length };
}

/* ---------- Projection jour par jour ---------- */

export interface ProjectionInput {
  now: number;
  level: number;
  reserve: number;
  /** Litres par jour hors prévisions (moyenne des 7 derniers jours). */
  perDay: number | null;
  weather?: { k: number; indoor: number; hourly: Array<[number, number]> } | null;
  /** Litres prévus heure par heure [début de l'heure, L] (modèle de chauffe) : passe devant `weather`. */
  hourlyLiters?: Array<[number, number]> | null;
  horizonDays?: number;
}

export interface Projection {
  points: Array<[number, number]>;
  reserveAt: number | null;
  emptyAt: number | null;
  /** Jours de la projection calculés avec les prévisions météo. */
  weatherDays: number;
}

/** Litres consommés sur [a, b] d'après les prévisions horaires (null si trop peu d'heures). */
function forecastLiters(w: NonNullable<ProjectionInput["weather"]>, a: number, b: number): number | null {
  const hours = w.hourly.filter(([t]) => t >= a - H / 2 && t < b - H / 2);
  const expected = (b - a) / H;
  if (expected <= 0 || hours.length < Math.max(1, expected * 0.5)) return null;
  const dh = hours.reduce((s, [, temp]) => s + Math.max(0, w.indoor - temp), 0) * (expected / hours.length);
  return w.k * dh;
}

/**
 * Litres sur [a, b] d'après les litres heure par heure (heures consécutives) : sommes cumulées,
 * null si moins de la moitié de la période est couverte.
 */
function hourlyIntegrator(hourly: Array<[number, number]>): (a: number, b: number) => number | null {
  const t0 = hourly[0]![0];
  const cum = [0];
  for (const [, l] of hourly) cum.push(cum[cum.length - 1]! + l);
  const n = hourly.length;
  // Litres cumulés jusqu'à l'instant t (interpolés dans l'heure).
  const upTo = (t: number) => {
    const x = Math.min(n, Math.max(0, (t - t0) / H));
    const i = Math.floor(x);
    return cum[i]! + (i < n ? (x - i) * hourly[i]![1] : 0);
  };
  return (a, b) => {
    const covered = Math.min(b, t0 + n * H) - Math.max(a, t0);
    const expected = b - a;
    if (expected <= 0 || covered < Math.max(H / 2, expected * 0.5)) return null;
    return ((upTo(b) - upTo(a)) * expected) / covered;
  };
}

export function project(input: ProjectionInput): Projection {
  const { now, reserve } = input;
  const horizon = input.horizonDays ?? 180;
  const points: Array<[number, number]> = [[now, round1(input.level)]];
  let level = input.level;
  let reserveAt: number | null = level <= reserve ? now : null;
  let emptyAt: number | null = level <= 0 ? now : null;
  let weatherDays = 0;
  const modelLiters = input.hourlyLiters?.length ? hourlyIntegrator(input.hourlyLiters) : null;
  if (!input.weather && !modelLiters && !(input.perDay && input.perDay > 0)) return { points, reserveAt, emptyAt, weatherDays };
  let a = now;
  for (let i = 0; i < horizon && level > 0; i++) {
    const b = nextDay(startOfDay(a));
    const fromWeather = modelLiters ? modelLiters(a, b) : input.weather ? forecastLiters(input.weather, a, b) : null;
    const used = fromWeather ?? ((input.perDay ?? 0) * (b - a)) / DAY;
    if (fromWeather !== null) weatherDays++;
    const next = level - used;
    const cross = (target: number) => (used > 0 ? a + ((level - target) / used) * (b - a) : b);
    if (reserveAt === null && next <= reserve) reserveAt = Math.round(cross(reserve));
    if (emptyAt === null && next <= 0) emptyAt = Math.round(cross(0));
    level = Math.max(0, next);
    points.push([emptyAt !== null && level === 0 ? emptyAt : b, round1(level)]);
    a = b;
    // Plus de prévisions et pas de consommation habituelle : inutile de continuer.
    if (fromWeather === null && !(input.perDay && input.perDay > 0)) break;
  }
  return { points, reserveAt, emptyAt, weatherDays };
}

/* ---------- Rapport ---------- */

export type FuelStatus = "empty" | "no-rate" | "ok" | "soon" | "reserve";

export interface FuelReport {
  now: number;
  status: FuelStatus;
  /** Une phrase : quand la réserve sera atteinte, ou ce qu'il manque. */
  summary: string;
  level: { liters: number; pct: number | null; anchor: FuelReading; burnHoursSince: number } | null;
  rate: { value: number | null; source: "learned" | "override" | "none"; learned: LearnedRate | null };
  perDay: { d3: number | null; d7: number | null };
  daysLeft: { reserve: number | null; empty: number | null };
  dates: { reserve: number | null; empty: number | null; /** Fourchette de la date de réserve (modèle de chauffe). */ reserveRange?: [number, number] | null };
  weather: {
    used: boolean;
    /** Litres par degré-heure. */
    k: number | null;
    indoorC: number | null;
    days: number;
    forecastDays: number;
    note: string;
    /** Modèle de chauffe appris : heures de brûleur = base + k × degrés-heures + c × montée dedans. */
    model?: {
      /** Heures de brûleur par jour sans demande. */
      base: number;
      hoursPerDegreeHour: number;
      /** Litres par degré-jour (1 °C d'écart pendant 24 h). */
      litersPerDegreeDay: number;
      margin: number;
      /** Heures de brûleur pour monter la maison de 1 °C. */
      storage: number;
      /** Constante de temps de la maison (h) : en combien de temps elle perd ~63 % de son écart. */
      tauHours: number | null;
      r2: number;
      /** Fenêtres de 6 h apprises. */
      windows: number;
      spread: number;
      /** Confiance (0–1) : 0 = règle de départ seule, 1 = bien appris. */
      confidence: number;
      normalsDays: number;
      mode: string;
    } | null;
  };
  series: { estimate: Array<[number, number]>; projection: Array<[number, number]> };
  daily: Array<{ day: string; burnHours: number; liters: number | null; /** Prise muette ce jour-là : heures en partie estimées. */ estimated?: boolean }>;
  readings: FuelReading[];
  settings: FuelSettings;
  lastEntryAt: number | null;
  /** Pas de relevé depuis plus de 30 jours. */
  stale: boolean;
  /** Historique du brûleur disponible depuis. */
  burnerSince: number | null;
  alert: { sentAt: number | null };
}

export interface ReportInput {
  now: number;
  entries: FuelReading[];
  settings: FuelSettings;
  clock: BurnClock;
  /** Températures extérieures relevées (8 derniers jours). */
  outside?: Array<[number, number]>;
  /** Prévisions horaires [t, °C]. */
  forecast?: Array<[number, number]>;
  /** Température moyenne dedans (°C). */
  indoorC?: number | null;
  alertSentAt?: number | null;
  /** Modèle de chauffe et heures de brûleur prévues heure par heure. */
  heat?: HeatProjection | null;
}

export interface HeatProjection {
  model: HeatModel;
  /** [début de l'heure, heures de brûleur prévues]. */
  hours: Array<[number, number]>;
  forecastDays: number;
  normalsDays: number;
  mode: "home" | "away" | "frost";
}

const frDate = (t: number) => new Date(t).toLocaleDateString("fr-FR", { day: "numeric", month: "long", timeZone: houseTz() });
const plural = (n: number, w: string) => `${n} ${w}${n > 1 ? "s" : ""}`;

export function fuelReport(input: ReportInput): FuelReport {
  const { now, settings, clock } = input;
  const entries = [...input.entries].sort((a, b) => a.at - b.at);
  const anchor = entries.filter((e) => e.at <= now).at(-1) ?? null;
  const learned = learnRate(entries, clock);
  const rateValue = settings.rateOverride ?? learned?.value ?? null;
  const rate: FuelReport["rate"] = { value: rateValue, source: settings.rateOverride ? "override" : learned ? "learned" : "none", learned };

  // Jour par jour (14 jours pleins + aujourd'hui)
  const daily: FuelReport["daily"] = [];
  const today = startOfDay(now);
  let s = today;
  const starts: number[] = [];
  for (let i = 0; i < 14; i++) {
    s = startOfDay(s - 12 * H);
    starts.unshift(s);
  }
  for (const d of [...starts, today]) {
    if (!clock.covers(d) && !(d === today && clock.covers(now))) continue;
    const e = d === today ? now : nextDay(d);
    const bh = clock.hours(Math.max(d, clock.coverFrom ?? d), e);
    const estimated = clock.gapMs(d, e) > 0;
    daily.push({ day: dayKey(d + H), burnHours: round2(bh), liters: rateValue ? round1(bh * rateValue) : null, ...(estimated ? { estimated } : {}) });
  }
  const full = daily.filter((d) => d.day !== dayKey(today + H));
  const avg = (n: number) => {
    const last = full.slice(-n);
    if (!last.length || rateValue === null) return null;
    return round1(last.reduce((a, d) => a + d.burnHours, 0) / last.length * rateValue);
  };
  const perDay = { d3: avg(3), d7: avg(7) };

  // Niveau estimé
  let level: FuelReport["level"] = null;
  if (anchor) {
    const burnHoursSince = clock.hours(anchor.at, now);
    const liters = Math.max(0, anchor.liters - (rateValue ?? 0) * burnHoursSince);
    level = { liters: round1(liters), pct: settings.capacity ? Math.round((liters / settings.capacity) * 100) : null, anchor, burnHoursSince: round2(burnHoursSince) };
  }

  // Météo
  const indoor = input.indoorC ?? null;
  let weather: FuelReport["weather"] = { used: false, k: null, indoorC: indoor, days: 0, forecastDays: 0, note: "" };
  let model: ProjectionInput["weather"] = null;
  const heat = input.heat && rateValue !== null && input.heat.hours.length >= 24 ? input.heat : null;
  if (heat) {
    const m = heat.model;
    const confidence = Math.max(0, Math.min(1, (1 - m.priorShare) * (1 - (m.spread - 0.08) / 0.52)));
    weather = {
      used: true,
      k: Math.round(m.k * rateValue! * 10000) / 10000,
      indoorC: indoor,
      days: Math.round((m.windows * WINDOW_H) / 24),
      forecastDays: heat.forecastDays,
      note: "",
      model: {
        base: round2(m.base),
        hoursPerDegreeHour: Math.round(m.k * 100000) / 100000,
        litersPerDegreeDay: round2(m.k * 24 * rateValue!),
        margin: m.margin,
        storage: round2(m.c),
        tauHours: m.c > 0.05 ? Math.round(m.c / m.k) : null,
        r2: round2(m.r2),
        windows: m.windows,
        spread: round2(m.spread),
        confidence: round2(confidence),
        normalsDays: heat.normalsDays,
        mode: heat.mode,
      },
    };
  } else if (rateValue !== null && indoor !== null && input.outside?.length) {
    const days = full.slice(-7).map((d) => {
      const ds = startOfDay(Date.parse(`${d.day}T12:00:00Z`));
      return { liters: d.burnHours * rateValue, dh: degreeHours(input.outside!, ds, nextDay(ds), indoor) };
    });
    const fit = fitK(days);
    const hourly = (input.forecast ?? []).filter(([t]) => t >= now - H);
    if (fit && hourly.length >= 12) {
      model = { k: fit.k, indoor, hourly };
      weather = { used: true, k: Math.round(fit.k * 10000) / 10000, indoorC: indoor, days: fit.days, forecastDays: 0, note: "" };
    } else if (!fit) weather.note = "Pas encore assez d'historique (brûleur et température dehors) pour tenir compte de la météo : la projection suit la moyenne des 7 derniers jours.";
    else weather.note = "Pas de prévisions météo : la projection suit la moyenne des 7 derniers jours.";
  } else weather.note = rateValue === null ? "" : "Pas de température dehors enregistrée : la projection suit la moyenne des 7 derniers jours.";

  // Projection
  const usual = perDay.d7 ?? perDay.d3;
  const litersAt = (f: number): Array<[number, number]> | null => (heat ? heat.hours.map(([t, h]) => [t, h * rateValue! * f] as [number, number]) : null);
  const run = (f: number) => (level && rateValue !== null ? project({ now, level: level.liters, reserve: settings.reserve, perDay: usual === null ? null : usual * f, weather: model, hourlyLiters: litersAt(f) }) : null);
  const proj = run(1);
  let reserveRange: [number, number] | null = null;
  if (heat && proj?.reserveAt) {
    const spread = heat.model.spread;
    const early = run(1 + spread)?.reserveAt ?? proj.reserveAt;
    const late = run(1 - spread)?.reserveAt ?? null;
    reserveRange = late ? [early, late] : null;
  }
  if (proj && heat) {
    const fd = Math.min(heat.forecastDays, proj.weatherDays);
    const later = heat.normalsDays > 0 ? ", puis les normales de saison" : ", puis la moyenne des 7 derniers jours";
    const mode = heat.mode === "frost" ? " La maison est en hors-gel : consigne basse, peu de fioul." : heat.mode === "away" ? " La maison est en Absent (Éco)." : "";
    const learnt = heat.model.priorShare > 0.5 ? "encore surtout la règle des degrés-jours, affinée par" : "appris sur";
    const hoursLearnt = heat.model.windows * WINDOW_H;
    const span = hoursLearnt >= 48 ? plural(Math.round(hoursLearnt / 24), "jour") : `${hoursLearnt} h`;
    weather.note = `Calcul selon les températures dedans et dehors (${learnt} ${span} de mesures, confiance ${Math.round(weather.model!.confidence * 100)} %) : prévisions météo sur ${plural(fd, "jour")}${later}.${mode}`;
  } else if (proj && weather.used) {
    weather.forecastDays = proj.weatherDays;
    weather.note = `Les ${plural(proj.weatherDays, "prochain")} jours suivent les prévisions météo (plus froid = plus de fioul), ensuite la moyenne des 7 derniers jours.`;
  }
  const dates: FuelReport["dates"] = { reserve: proj?.reserveAt ?? null, empty: proj?.emptyAt ?? null, ...(heat ? { reserveRange } : {}) };
  const daysTo = (t: number | null) => (t === null ? null : Math.max(0, Math.floor((t - now) / DAY)));
  const daysLeft = { reserve: daysTo(dates.reserve), empty: daysTo(dates.empty) };

  // Courbe estimée (90 jours) : chaque repère, puis la descente jusqu'au suivant.
  const estimate: Array<[number, number]> = [];
  const since = now - 90 * DAY;
  const shown = entries.filter((e) => e.at <= now);
  for (let i = 0; i < shown.length; i++) {
    const e = shown[i]!;
    const end = shown[i + 1]?.at ?? now;
    if (end < since) continue;
    const at = (t: number) => round1(Math.max(0, e.liters - (rateValue ?? 0) * clock.hours(e.at, t)));
    const start = Math.max(e.at, since);
    const step = Math.max(6 * H, (end - start) / 60);
    estimate.push([start, at(start)]);
    for (let t = start + step; t < end - 60_000; t += step) estimate.push([t, at(t)]);
    estimate.push([i + 1 < shown.length ? end - 1 : end, at(end)]);
  }

  const lastEntryAt = entries.at(-1)?.at ?? null;
  const stale = lastEntryAt !== null && now - lastEntryAt > STALE_DAYS * DAY;
  let status: FuelStatus;
  let summary: string;
  if (!level) {
    status = "empty";
    summary = "Relève la jauge de la cuve pour démarrer le suivi.";
  } else if (level.liters <= settings.reserve) {
    status = "reserve";
    summary = `Réserve atteinte : il reste environ ${Math.round(level.liters)} L. Commande vite.`;
  } else if (rateValue === null) {
    status = "no-rate";
    summary = "Encore un relevé de jauge (après quelques heures de chauffe) pour que NeoHome apprenne le débit du brûleur, ou indique le débit du gicleur.";
  } else if (dates.reserve !== null) {
    const n = daysLeft.reserve!;
    status = n < settings.alertDays ? "soon" : "ok";
    const range = reserveRange && frDate(reserveRange[0]) !== frDate(reserveRange[1]) ? `, entre le ${frDate(reserveRange[0])} et le ${frDate(reserveRange[1])}` : "";
    summary = `Réserve atteinte vers le ${frDate(dates.reserve)} (${n === 0 ? "aujourd'hui" : plural(n, "jour")}${range}).`;
  } else {
    status = "ok";
    summary = usual === 0 || usual === null ? "Pas de consommation ces derniers jours : pas de date de réserve." : "Réserve pas atteinte dans les 6 prochains mois.";
  }

  return {
    now,
    status,
    summary,
    level,
    rate,
    perDay,
    daysLeft,
    dates,
    weather,
    series: { estimate, projection: proj && proj.points.length > 1 ? proj.points : [] },
    daily,
    readings: [...entries].reverse(),
    settings,
    lastEntryAt,
    stale,
    burnerSince: clock.coverFrom,
    alert: { sentAt: input.alertSentAt ?? null },
  };
}

/* ---------- Alertes ---------- */

export interface FuelAlertState {
  /** Alerte « pense à commander » envoyée (réarmée par une livraison). */
  reserve?: { at: number; refillId: string | null };
  /** Rappel « pas de relevé » envoyé pour ce dernier relevé. */
  stale?: { lastEntryAt: number };
}

export interface FuelNotice {
  title: string;
  message: string;
  level: "info" | "warning" | "alert";
}

const about = (l: number) => Math.max(0, Math.round(l / 10) * 10);

/** Une seule alerte par baisse (réarmée après une livraison), et un rappel doux sans relevé depuis 30 jours. */
export function fuelAlerts(r: FuelReport, entries: FuelReading[], prev: FuelAlertState): { notices: FuelNotice[]; state: FuelAlertState } {
  const state: FuelAlertState = { ...prev };
  const notices: FuelNotice[] = [];
  const lastRefill = [...entries].sort((a, b) => a.at - b.at).filter((e) => e.kind === "refill").at(-1)?.id ?? null;
  if (state.reserve && lastRefill !== state.reserve.refillId) delete state.reserve;
  const reached = r.status === "reserve";
  const soonAt = r.rate.value !== null && r.daysLeft.reserve !== null && r.daysLeft.reserve < r.settings.alertDays ? r.dates.reserve : null;
  if (!state.reserve && r.level && (reached || soonAt !== null)) {
    notices.push({
      title: reached ? "Fioul : réserve atteinte" : "Fioul à commander",
      message:
        reached || soonAt === null
          ? `Fioul : environ ${about(r.level.liters)} L, la réserve est atteinte. Commande vite pour ne pas pomper le fond de la cuve.`
          : `Fioul : environ ${about(r.level.liters)} L, la réserve sera atteinte vers le ${frDate(soonAt)}. Pense à commander.`,
      level: reached ? "alert" : "warning",
    });
    state.reserve = { at: r.now, refillId: lastRefill };
  }
  if (r.stale && r.lastEntryAt !== null && state.stale?.lastEntryAt !== r.lastEntryAt) {
    const days = Math.floor((r.now - r.lastEntryAt) / DAY);
    notices.push({ title: "Fioul : un coup d'œil à la jauge ?", message: `Pas de relevé de la jauge depuis ${days} jours. Un relevé garde l'estimation du fioul juste.`, level: "info" });
    state.stale = { lastEntryAt: r.lastEntryAt };
  }
  return { notices, state };
}

/** Heures de brûleur par jour, en moyenne sur les 14 derniers jours mesurés en entier (null sans assez de jours). */
export function meanMeasuredHours(clock: BurnClock, now: number): number | null {
  let sum = 0;
  let n = 0;
  for (let d = startOfDay(now - 14 * DAY); d < startOfDay(now); d = nextDay(d)) {
    const e = nextDay(d);
    if (!clock.covers(d) || clock.gapMs(d, e) > 0) continue;
    sum += clock.hours(d, e);
    n++;
  }
  return n >= 2 ? sum / n : null;
}

/* ---------- Service ---------- */

/** Jours d'historique pour apprendre le modèle de chauffe. */
export const HEAT_DAYS = 45;
/** Horizon de la projection (jours). */
export const HORIZON_DAYS = 180;


export interface FuelDeps {
  store: Store;
  /** Prise de la chaudière. */
  plugId: () => string | undefined;
  /** Têtes et thermostats (température moyenne dedans). */
  heaterIds?: () => string[];
  notify?: (n: FuelNotice) => void;
  now?: () => number;
}

export interface NewFuelReading {
  liters: number;
  at?: number;
  kind: FuelKind;
  note?: string;
}

export class FuelService {
  private cache: { at: number; report: FuelReport } | null = null;

  constructor(private readonly deps: FuelDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  readings(): FuelReading[] {
    return [...this.deps.store.setting<FuelReading[]>("fuel.readings", [])].sort((a, b) => a.at - b.at);
  }

  settings(): FuelSettings {
    return { ...DEFAULT_FUEL_SETTINGS, ...this.deps.store.setting<Partial<FuelSettings>>("fuel.settings", {}) };
  }

  setSettings(s: FuelSettings) {
    this.deps.store.setSetting("fuel.settings", s);
    this.cache = null;
  }

  add(r: NewFuelReading): FuelReading {
    const at = Math.round(r.at ?? this.now());
    const reading: FuelReading = { id: `f${at.toString(36)}${Math.random().toString(36).slice(2, 6)}`, at, liters: round1(r.liters), kind: r.kind, ...(r.note ? { note: r.note } : {}) };
    this.deps.store.setSetting("fuel.readings", [...this.readings(), reading].sort((a, b) => a.at - b.at));
    this.cache = null;
    return reading;
  }

  remove(id: string): boolean {
    const all = this.readings();
    const next = all.filter((r) => r.id !== id);
    if (next.length === all.length) return false;
    this.deps.store.setSetting("fuel.readings", next);
    this.cache = null;
    return true;
  }

  /** Heures de brûleur : la puissance de la prise (exacte), sinon l'historique on/off du brûleur. */
  clock(from: number, now: number): BurnClock {
    const { store } = this.deps;
    const plug = this.deps.plugId();
    if (plug) {
      const before = store.lastPointBefore(plug, "powerW", from);
      const pts = store.historyPoints(plug, "powerW", from);
      if (before || pts.length) {
        const all = [...(before ? [before] : []), ...pts];
        const manual = store.setting<BoilerThresholds | null>("boiler.thresholds", null);
        const t = manual ?? calibrate(all.filter(([time]) => time > now - 7 * DAY));
        const coverFrom = before ? from : all[0]![0];
        // Prise muette (débranchée, hors réseau) : trous où le brûleur est inconnu.
        const energyBefore = store.lastPointBefore(plug, "energyKWh", from);
        const energy = [...(energyBefore ? [energyBefore] : []), ...store.historyPoints(plug, "energyKWh", from)];
        const times = [...all.map(([time]) => time), ...energy.map(([time]) => time).filter((time) => time >= from)];
        if (before) times.push(from);
        // Prise coupée par NeoHome (hors-gel) : silence sans consommation, la chaudière n'a rien brûlé.
        const q = qualifyGaps(dataGaps(times, coverFrom, now), all, energy, t, now);
        return new BurnClock(burnerIntervals(all, from, now, t), coverFrom, q.gaps, null, q.caps);
      }
    }
    const before = store.lastPointBefore("boiler", "burnerOn", from);
    const pts = store.historyPoints("boiler", "burnerOn", from);
    if (!before && !pts.length) return new BurnClock([], null);
    const all = [...(before ? [[from, before[1]] as [number, number]] : []), ...pts];
    return new BurnClock(intervalsFromOnOff(all, now), all[0]![0]);
  }

  /** Température moyenne des têtes sur 7 jours (repli : 19 °C). */
  private indoor(now: number): number {
    const ids = this.deps.heaterIds?.() ?? [];
    let sum = 0;
    let n = 0;
    for (const id of ids) {
      for (const [, v] of this.deps.store.historyPoints(id, "temperature", now - 7 * DAY)) {
        if (v > 0 && v < 35) {
          sum += v;
          n++;
        }
      }
    }
    return n >= 20 ? round1(sum / n) : 19;
  }

  /**
   * Modèle de chauffe (heures de brûleur selon dedans / dehors) appris sur les 45 derniers jours
   * où la prise a mesuré, projection heure par heure (prévisions, puis normales de saison), et
   * estimation des heures de brûleur pendant les trous de la prise.
   */
  private heat(clock: BurnClock, now: number, f: Forecast | undefined): { projection: HeatProjection; estimate: (a: number, b: number) => number } | null {
    const { store } = this.deps;
    const start = hourFloor(startOfDay(now - HEAT_DAYS * DAY) - 2 * DAY);
    const pastEnd = hourFloor(now);
    const idx = (t: number) => Math.floor((t - start) / H);
    // Dehors : mesures (toutes les 30 min), puis prévisions, puis normales de saison ; lissé (inertie).
    const pastOut = hourly(store.historyPoints("outside", "temperature", start - 4 * H), start, pastEnd, 4);
    const normals = store.extra<Normals>("climateNormals")?.value ?? null;
    const future = futureOutside(pastEnd, HORIZON_DAYS * 24, {
      hourly: f?.hourly?.map((h) => [h.t, h.temp] as [number, number]) ?? [],
      daily: f?.daily?.map((d) => ({ date: d.date, tmin: d.tmin, tmax: d.tmax })) ?? [],
      normals,
    });
    const out = smooth([...pastOut, ...future.map((x) => x.temp)]);
    // Dedans : moyenne des têtes et thermostats, heure par heure.
    const ids = this.deps.heaterIds?.() ?? [];
    const inside = meanSeries(
      ids.map((id) => hourly(store.historyPoints(id, "temperature", start - 6 * H).filter(([, v]) => v > 0 && v < 35), start, pastEnd, 6)),
      pastOut.length,
    );
    // Fenêtres de 6 h où la prise a mesuré : dès les premières heures, le modèle apprend. Les montées et
    // descentes de température dedans ne sont plus écartées : elles apprennent l'inertie (c).
    // Le réglage du thermostat de la chaudière change la loi : on n'apprend que depuis le dernier.
    const aquastatSince = store.setting<{ since?: number | null }>("boiler.aquastat", {}).since ?? 0;
    const windows: WindowObs[] = [];
    const w0 = Math.ceil(start / (WINDOW_H * H)) * WINDOW_H * H;
    for (let a = w0; a + WINDOW_H * H <= pastEnd; a += WINDOW_H * H) {
      const b = a + WINDOW_H * H;
      if (a < aquastatSince) continue;
      if (!clock.covers(a) || clock.gapMs(a, b) > 0) continue;
      const i = idx(a);
      const j = idx(b);
      if (j >= inside.length) continue;
      windows.push({ hours: clock.hours(a, b), inside: inside.slice(i, j + 1), outside: out.slice(i, j), ageDays: (now - b) / DAY });
    }
    const model = learnHeatModel(windows);
    if (!model) return null;

    // Consigne à venir selon le mode de la maison.
    const temps = { comfort: 20, eco: 17, night: 16, frost: 8, ...store.setting<Record<string, number>>("heating.presets", {}) };
    const mode = store.setting<{ mode: "home" | "away" | "frost"; arrival?: number | null; preheatMinutes?: number }>("heating.mode", { mode: "home" });
    const log = store.setting<Array<{ at: number; mode: string }>>("heating.modeLog", []);
    const modeAt = (t: number) => log.find((x) => x.at <= t)?.mode ?? "home";
    let sum = 0;
    let n = 0;
    for (let i = Math.max(0, idx(now - 30 * DAY)); i < inside.length; i++) {
      const v = inside[i];
      if (v === null || v === undefined || modeAt(start + i * H) !== "home") continue;
      sum += v;
      n++;
    }
    const homeIndoor = n >= 48 ? sum / n : temps.comfort - 1;
    const back = mode.mode !== "home" && mode.arrival ? mode.arrival - (mode.preheatMinutes ?? 240) * 60_000 : null;
    const target = (t: number) => (mode.mode === "home" || (back !== null && t >= back) ? homeIndoor : mode.mode === "frost" ? temps.frost : temps.eco);
    // La maison part de sa température actuelle et suit la consigne avec son inertie.
    const lastInside = [...inside].reverse().find((v) => v !== null && v !== undefined) ?? homeIndoor;
    const burn = simulateBurn(model, lastInside, future.map((x, i) => ({ target: target(x.t), outside: out[pastOut.length + i] ?? x.temp })));
    const hours: Array<[number, number]> = future.map((x, i) => [x.t, burn[i]!]);
    const countDays = (src: (s: string) => boolean) => Math.floor(future.filter((x) => src(x.source)).length / 24);

    // Trous de la prise : heures estimées d'après les températures mesurées pendant le trou.
    const estimate = (a: number, b: number) => {
      let h = 0;
      for (let t = hourFloor(a); t < b; t += H) {
        const part = (Math.min(b, t + H) - Math.max(a, t)) / H;
        if (part <= 0) continue;
        const i = idx(t);
        const o = out[i];
        const t0 = inside[i] ?? homeIndoor;
        const t1 = inside[i + 1] ?? t0;
        h += part * (o === null || o === undefined ? model.meanHours / 24 : hourBurn(model, t0, t1, o));
      }
      return h;
    };
    return {
      projection: { model, hours, forecastDays: countDays((s) => s !== "normals"), normalsDays: countDays((s) => s === "normals"), mode: mode.mode },
      estimate,
    };
  }

  report(maxAgeMs = 30_000, now = this.now()): FuelReport {
    if (this.cache && now - this.cache.at < maxAgeMs && now >= this.cache.at) return this.cache.report;
    const { store } = this.deps;
    const entries = this.readings();
    // Historique utile : les relevés des 4 derniers mois (apprentissage, courbe) et le dernier repère.
    const recent = entries.filter((e) => e.at >= now - 120 * DAY)[0]?.at ?? now;
    const first = Math.min(recent, entries.at(-1)?.at ?? now, now - (HEAT_DAYS + 3) * DAY);
    const from = Math.max(now - 400 * DAY, first - DAY);
    const f = store.extra<Forecast>("forecast")?.value;
    const measured = this.clock(from, now);
    let heat: ReturnType<FuelService["heat"]> = null;
    try {
      heat = this.heat(measured, now, f);
    } catch {
      heat = null; // le modèle est un plus : sans lui, la projection d'avant
    }
    // Sans modèle, un trou de la prise compterait zéro heure (« la cuve ne baisse plus ») : on le
    // comble avec la moyenne des derniers jours mesurés en entier.
    const fallback = heat ? null : meanMeasuredHours(measured, now);
    const report = fuelReport({
      now,
      entries,
      settings: this.settings(),
      clock: heat ? measured.withEstimate(heat.estimate) : fallback !== null ? measured.withEstimate((a, b) => (fallback * (b - a)) / DAY) : measured,
      heat: heat?.projection ?? null,
      outside: store.historyPoints("outside", "temperature", now - 9 * DAY),
      forecast: f?.hourly?.map((h) => [h.t, h.temp] as [number, number]) ?? [],
      indoorC: this.indoor(now),
      alertSentAt: store.setting<FuelAlertState>("fuel.alertState", {}).reserve?.at ?? null,
    });
    this.cache = { at: now, report };
    return report;
  }

  /** Vérifie les alertes (toutes les 30 minutes et après chaque relevé). */
  check(now = this.now()): FuelNotice[] {
    const { store } = this.deps;
    const entries = this.readings();
    if (!entries.length) return [];
    const r = this.report(0, now);
    const prev = store.setting<FuelAlertState>("fuel.alertState", {});
    const { notices, state } = fuelAlerts(r, entries, prev);
    if (JSON.stringify(state) !== JSON.stringify(prev)) {
      store.setSetting("fuel.alertState", state);
      this.cache = null;
    }
    for (const n of notices) this.deps.notify?.(n);
    return notices;
  }
}
