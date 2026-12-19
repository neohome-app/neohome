import { z } from "zod";
import type { ValveProfile } from "../profiles.js";

/**
 * Correction des têtes par une sonde de pièce.
 *
 * Une tête thermostatique (Spirit) mesure la température collée au radiateur : elle croit la
 * pièce plus chaude qu'elle n'est et coupe trop tôt. Avec un thermomètre posé dans la pièce,
 * NeoHome connaît l'écart et l'ajoute à la consigne envoyée : pour 20 °C voulus, une tête qui
 * lit 1,5 °C de trop reçoit 21,5 °C. Rien d'autre n'est touché (aucun paramètre Z-Wave) : ça
 * marche avec toutes les têtes, quel que soit leur protocole.
 *
 * Deuxième façon de faire, le « tout ou rien » (hystérésis, choisi par défaut) : NeoHome ouvre le
 * radiateur (consigne voulue + 4 °C) quand la pièce passe sous la consigne − écart/2, et le ferme
 * (8 °C, hors-gel de la tête) quand elle dépasse la consigne + écart/2. Pour 20 °C et un écart de
 * 1 °C, la pièce reste entre 19,5 et 20,5 °C. Un ordre par bascule, 10 min au moins entre deux.
 *
 * Tout ce qui décide est ici, en fonctions pures (faciles à tester) ; HeatingService les appelle.
 *  - consigne corrigée, arrondie au pas de la tête et bornée ;
 *  - frein : on ne réveille une tête à piles que pour un écart d'au moins 0,5 °C, et pas plus
 *    d'une fois toutes les 20 min (sauf changement de programme, appliqué tout de suite) ;
 *  - fenêtre ouverte : chute brutale de la pièce → hors-gel 15 min ;
 *  - panne de chauffe : la pièce reste froide et ne monte pas → une alerte.
 */

export const RULES = {
  /** Fenêtre de lissage des mesures (moyenne pondérée dans le temps). */
  smoothMs: 30 * 60e3,
  /** Au-delà, une mesure est trop vieille pour corriger. */
  staleMs: 45 * 60e3,
  /**
   * Sonde de pièce (Zigbee, SONOFF SNZB-02D…) : elle n'envoie qu'aux changements de température,
   * et une pièce stable la nuit peut rester ~50 min sans rien envoyer. Silence normal jusqu'à 2 h
   * (≈ deux comptes rendus périodiques manqués) ; au-delà, elle est vraiment muette.
   */
  probeStaleMs: 2 * 3600e3,
  /**
   * Une tête qui donne encore signe de vie (autre lecture récente) garde sa dernière température
   * jusqu'à ce délai : la Spirit n'envoie sa température que quand elle change.
   */
  aliveTempMs: 6 * 3600e3,
  /** Correction maximale, dans un sens comme dans l'autre. */
  maxOffset: 5,
  /** Écart minimal avant de renvoyer une consigne corrigée. */
  minDelta: 0.5,
  /** Délai minimal entre deux corrections d'une même tête. */
  minIntervalMs: 20 * 60e3,
  window: {
    /** Chute qui fait penser à une fenêtre ouverte… */
    drop: 1.0,
    /** … en au plus ce temps. */
    withinMs: 10 * 60e3,
    /** Durée de la pause hors-gel. */
    pauseMs: 15 * 60e3,
    /** Après la pause, on ne surveille à nouveau que si la pièce ne baisse plus (moins de 0,3 °C en 10 min). */
    stableDrop: 0.3,
  },
  hysteresis: {
    /** Écart toléré par défaut (20 °C voulus → 19,5 – 20,5 °C). */
    width: 1.0,
    minWidth: 0.4,
    maxWidth: 3.0,
    /** Radiateur ouvert : consigne voulue + 4 °C (la tête se voit bien sous sa consigne et ouvre). */
    boost: 4,
    /** Au moins 10 min entre deux bascules d'une même tête (sauf consigne voulue changée). */
    minSwitchMs: 10 * 60e3,
  },
  failure: {
    /** Pièce sous la consigne d'au moins… */
    gap: 1.5,
    /** … pendant… */
    durationMs: 2 * 3600e3,
    /** … sans monter d'au moins… */
    minRise: 0.3,
    /** Une alerte au plus toutes les 12 h par pièce. */
    repeatMs: 12 * 3600e3,
  },
} as const;
export type Rules = typeof RULES;

/* ---------- Réglages d'une pièce ---------- */

export const SensorRef = z.object({ deviceId: z.string().min(1).max(80), key: z.string().min(1).max(80) });
export type SensorRef = z.infer<typeof SensorRef>;

/**
 * Comment la sonde règle les têtes :
 *  - « none » : elle ne fait que mesurer (fenêtre ouverte, alerte « ne chauffe pas ») ;
 *  - « offset » (correction douce) : l'écart tête / pièce est ajouté à la consigne envoyée ;
 *  - « hysteresis » (tout ou rien) : NeoHome ouvre le radiateur sous la consigne − écart/2 et le
 *    ferme au-dessus de la consigne + écart/2 (20 °C, écart 1 °C → entre 19,5 et 20,5 °C).
 */
export const REGULATIONS = ["none", "offset", "hysteresis"] as const;
export const Regulation = z.enum(REGULATIONS);
export type Regulation = z.infer<typeof Regulation>;

export const SensorSettingsInput = z.object({
  referenceSensor: SensorRef.nullable(),
  /** Mode de régulation (par défaut : celui en place, sinon tout ou rien dès qu'une sonde est choisie). */
  regulation: Regulation.optional(),
  /** Écart toléré en °C pour le tout ou rien (0,4 à 3, au dixième). */
  hysteresis: z.number().min(RULES.hysteresis.minWidth).max(RULES.hysteresis.maxWidth).optional(),
  /** Ancien réglage (app iPhone) : vrai = régler les têtes avec la sonde, faux = ne pas les régler. */
  correction: z.boolean().optional(),
  /** Détecter une fenêtre ouverte (par défaut : oui dès qu'une sonde est choisie). */
  windowDetection: z.boolean().optional(),
});

export interface SensorSettings {
  referenceSensor: SensorRef | null;
  regulation: Regulation;
  /** Écart toléré du tout ou rien, en °C. */
  hysteresis: number;
  /** Les têtes sont réglées par la sonde (regulation ≠ « none ») : gardé pour l'app iPhone. */
  correction: boolean;
  windowDetection: boolean;
}
export const NO_SENSOR: SensorSettings = { referenceSensor: null, regulation: "none", hysteresis: RULES.hysteresis.width, correction: false, windowDetection: false };

function roundWidth(v: number): number {
  const h = RULES.hysteresis;
  return Math.round(Math.min(h.maxWidth, Math.max(h.minWidth, v)) * 10) / 10;
}

/**
 * Réglages tels qu'enregistrés, remis au format du jour. Un ancien réglage `correction: true`
 * sans `regulation` est la correction douce (« offset ») d'avant le tout ou rien.
 */
export function normalizeSensorSettings(stored: Partial<SensorSettings> | null | undefined): SensorSettings {
  if (!stored?.referenceSensor) return { ...NO_SENSOR };
  const regulation: Regulation = stored.regulation && (REGULATIONS as readonly string[]).includes(stored.regulation) ? stored.regulation : stored.correction ? "offset" : "none";
  const hysteresis = typeof stored.hysteresis === "number" && Number.isFinite(stored.hysteresis) ? roundWidth(stored.hysteresis) : RULES.hysteresis.width;
  return { referenceSensor: stored.referenceSensor, regulation, hysteresis, correction: regulation !== "none", windowDetection: stored.windowDetection ?? false };
}

/**
 * Nouveau réglage d'une pièce, d'après ce qui est envoyé et le réglage en place.
 *  - `regulation` donné : il fait foi ;
 *  - sinon `correction: false` → « none » ; `correction: true` → le mode en place s'il règle déjà, sinon tout ou rien ;
 *  - ni l'un ni l'autre : le mode en place, ou tout ou rien pour une première sonde.
 */
export function parseSensorSettings(input: unknown, prev: SensorSettings = NO_SENSOR): SensorSettings {
  const s = SensorSettingsInput.parse(input);
  if (!s.referenceSensor) return { ...NO_SENSOR };
  const fresh = !prev.referenceSensor;
  const active: Regulation = prev.regulation !== "none" ? prev.regulation : "hysteresis";
  const regulation: Regulation = s.regulation ?? (s.correction === false ? "none" : s.correction === true ? active : fresh ? "hysteresis" : prev.regulation);
  const hysteresis = roundWidth(s.hysteresis ?? prev.hysteresis ?? RULES.hysteresis.width);
  const windowDetection = s.windowDetection ?? (fresh ? true : prev.windowDetection);
  return { referenceSensor: s.referenceSensor, regulation, hysteresis, correction: regulation !== "none", windowDetection };
}

/* ---------- Mesures ---------- */

export type Sample = [time: number, value: number];

/** Valeur en vigueur à l'instant `t` (la dernière mesure avant ou à `t`), ou null. */
export function valueAt(samples: Sample[], t: number): number | null {
  let v: number | null = null;
  for (const [at, x] of samples) {
    if (at <= t) v = x;
    else break;
  }
  return v;
}

/**
 * Moyenne pondérée dans le temps sur `[now - windowMs, now]` : une mesure compte pour la durée
 * pendant laquelle elle est restée la dernière connue. Les capteurs qui n'envoient qu'aux
 * changements sont ainsi bien traités. `samples` triés par date croissante.
 */
export function smooth(samples: Sample[], now: number, windowMs: number): number | null {
  const pts = samples.filter(([t]) => t <= now);
  if (!pts.length) return null;
  const from = now - windowMs;
  let start = pts.findIndex(([t]) => t >= from);
  if (start === -1) return pts.at(-1)![1];
  // La valeur tenue au début de la fenêtre (dernière mesure d'avant), si elle existe.
  const seg: Sample[] = start > 0 ? [[from, pts[start - 1]![1]], ...pts.slice(start)] : pts.slice(start);
  let sum = 0;
  let dur = 0;
  for (let i = 0; i < seg.length; i++) {
    const [t, v] = seg[i]!;
    const end = i + 1 < seg.length ? seg[i + 1]![0] : now;
    const d = Math.max(0, end - t);
    sum += v * d;
    dur += d;
  }
  return dur > 0 ? sum / dur : seg.at(-1)![1];
}

export interface Measure {
  /** Valeur lissée. */
  value: number;
  /** Dernière valeur reçue. */
  last: number;
  /** Date de la dernière valeur reçue. */
  at: number;
}

/**
 * Mesure exploitable, ou la raison pour laquelle elle ne l'est pas.
 * @param seenAt dernier signe de vie de l'appareil (n'importe quelle lecture), pour les appareils
 *               qui n'envoient leur température qu'aux changements.
 */
export function measure(samples: Sample[], now: number, opts: { seenAt?: number | null; rules?: Rules } = {}): { ok: true; m: Measure } | { ok: false; reason: "missing" | "stale"; at: number | null } {
  const rules = opts.rules ?? RULES;
  const pts = samples.filter(([t]) => t <= now);
  const lastPt = pts.at(-1);
  if (!lastPt) return { ok: false, reason: "missing", at: null };
  const age = now - lastPt[0];
  const alive = opts.seenAt !== undefined && opts.seenAt !== null && now - opts.seenAt <= rules.staleMs && age <= rules.aliveTempMs;
  if (age > rules.staleMs && !alive) return { ok: false, reason: "stale", at: lastPt[0] };
  const value = smooth(pts, now, rules.smoothMs)!;
  return { ok: true, m: { value: round1(value), last: lastPt[1], at: lastPt[0] } };
}

/* ---------- Consigne corrigée ---------- */

const round1 = (v: number) => Math.round(v * 10) / 10;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const roundStep = (v: number, step: number) => Math.round(Math.round(v / step) * step * 100) / 100;

/** Écart tête − pièce, limité à ±5 °C. */
export function offsetOf(valveTemp: number, roomTemp: number, rules: Rules = RULES): number {
  return round1(clamp(valveTemp - roomTemp, -rules.maxOffset, rules.maxOffset));
}

/** Consigne à envoyer pour obtenir `wanted` dans la pièce : arrondie au pas de la tête, dans ses bornes. */
export function correctedSetpoint(wanted: number, offset: number, setpoint: ValveProfile["setpoint"]): number {
  return clamp(roundStep(wanted + offset, setpoint.step), setpoint.min, setpoint.max);
}

/** Ce dont on se souvient pour une tête : dernière consigne envoyée, pour quelle consigne voulue, et quand elle a changé. */
export interface ValveMemory {
  sent: number;
  base: number;
  at: number;
}

export type Decision = { sent: number; reason: "first" | "base" | "correction" | "hold" };

/**
 * Faut-il changer la consigne envoyée à une tête ?
 *  - consigne voulue changée (programme, dérogation, mode) : tout de suite, avec la correction du moment ;
 *  - sinon seulement pour un écart ≥ 0,5 °C et 20 min après la précédente correction.
 */
export function nextSetpoint(desired: number, base: number, last: ValveMemory | null, now: number, rules: Rules = RULES): Decision {
  if (!last) return { sent: desired, reason: "first" };
  if (last.base !== base) return { sent: desired, reason: "base" };
  if (Math.abs(desired - last.sent) >= rules.minDelta - 1e-9 && now - last.at >= rules.minIntervalMs) return { sent: desired, reason: "correction" };
  return { sent: last.sent, reason: "hold" };
}

/* ---------- Tout ou rien (hystérésis) ---------- */

/** Ce que NeoHome demande au radiateur : chauffer (ouvert) ou non (fermé). */
export type ValveHeat = "open" | "closed";

/** Ce dont on se souvient pour une tête en tout ou rien : son état, pour quelle consigne voulue, depuis quand. */
export interface HystMemory {
  state: ValveHeat;
  wanted: number;
  /** Dernière bascule (ou mise en route). */
  at: number;
}

export interface HystDecision {
  state: ValveHeat;
  /**
   * first : mise en route (ou reprise) ; target : consigne voulue changée ; below / above : bascule ;
   * hold : rien à changer ; wait : bascule voulue, mais moins de 10 min après la précédente.
   */
  reason: "first" | "target" | "below" | "above" | "hold" | "wait";
  /** Un ordre est à envoyer (état nouveau ou mise en route). */
  switched: boolean;
}

/** Bornes de l'écart toléré : 20 °C, écart 1 °C → 19,5 – 20,5 °C. */
export function hysteresisBand(wanted: number, width: number): { low: number; high: number } {
  return { low: round1(wanted - width / 2), high: round1(wanted + width / 2) };
}

/**
 * Un pas du tout ou rien pour une tête.
 *  - pièce ≤ bas de l'écart → ouvert ; pièce ≥ haut de l'écart → fermé ; entre les deux : on ne change rien ;
 *  - mise en route ou consigne voulue changée : ouvert si la pièce est sous la consigne, sinon fermé, tout de suite ;
 *  - au moins 10 min entre deux bascules d'une même tête.
 * @param room dernière valeur de la sonde de la pièce (la bande de 1 °C et les 10 min entre bascules suffisent contre le yo-yo).
 */
export function hysteresisStep(room: number, wanted: number, width: number, last: HystMemory | null, now: number, rules: Rules = RULES): HystDecision {
  if (!last || last.wanted !== wanted) return { state: room < wanted - 1e-9 ? "open" : "closed", reason: last ? "target" : "first", switched: true };
  const { low, high } = hysteresisBand(wanted, width);
  const desired: ValveHeat = room <= low + 1e-9 ? "open" : room >= high - 1e-9 ? "closed" : last.state;
  if (desired === last.state) return { state: last.state, reason: "hold", switched: false };
  if (now - last.at < rules.hysteresis.minSwitchMs) return { state: last.state, reason: "wait", switched: false };
  return { state: desired, reason: desired === "open" ? "below" : "above", switched: true };
}

/**
 * Consigne qui ouvre ou ferme la tête : ouvert = voulue + 4 °C (au plus le maximum de la tête),
 * fermé = le minimum de la tête (8 °C sur une Spirit : un vrai hors-gel, jamais le mode arrêt).
 */
export function hysteresisSetpoint(state: ValveHeat, wanted: number, setpoint: ValveProfile["setpoint"], rules: Rules = RULES): number {
  if (state === "closed") return setpoint.min;
  return clamp(roundStep(wanted + rules.hysteresis.boost, setpoint.step), setpoint.min, setpoint.max);
}

/**
 * Pourquoi la tête est ouverte ou fermée, pour le fil d'activité :
 * « régulation par sonde : pièce 19,4 °C, sous 19,5 °C → radiateur ouvert ».
 */
export function hysteresisWhy(room: number, wanted: number, width: number, state: ValveHeat): string {
  const { low, high } = hysteresisBand(wanted, width);
  const verdict = state === "open" ? "radiateur ouvert" : "radiateur fermé";
  let where: string;
  if (room <= low + 1e-9) where = `sous ${degC(low)}`;
  else if (room >= high - 1e-9) where = `au-dessus de ${degC(high)}`;
  else if (state === "open") where = room < wanted - 1e-9 ? `sous les ${degC(wanted, true)} voulus` : `chauffe jusqu'à ${degC(high)}`;
  else where = room >= wanted - 1e-9 ? `déjà à la consigne (${degC(wanted, true)})` : `rouvre à ${degC(low)}`;
  return `régulation par sonde : pièce ${degC(room)}, ${where} → ${verdict}`;
}

/* ---------- Fenêtre ouverte ---------- */

export interface WindowState {
  phase: "idle" | "open" | "settling";
  /** Début de la phase. */
  since: number;
  /** Fin de la pause hors-gel (phase « open »). */
  until?: number;
  /** Température avant et après la chute. */
  from?: number;
  to?: number;
}
export const WINDOW_IDLE: WindowState = { phase: "idle", since: 0 };

export type WindowEvent = { type: "open"; from: number; to: number; minutes: number } | { type: "resume" } | { type: "rearmed" };

/** Plus forte chute sur les `withinMs` dernières minutes (en tenant compte de la valeur tenue au début). */
export function recentDrop(samples: Sample[], now: number, withinMs: number): { drop: number; from: number; to: number; minutes: number } | null {
  const pts = samples.filter(([t]) => t <= now);
  const last = pts.at(-1);
  if (!last || now - last[0] > withinMs) return null;
  const start = last[0] - withinMs;
  const held = valueAt(pts, start);
  const span: Sample[] = [...(held !== null ? [[start, held] as Sample] : []), ...pts.filter(([t]) => t > start && t < last[0])];
  if (!span.length) return null;
  let top = span[0]!;
  for (const p of span) if (p[1] > top[1]) top = p;
  return { drop: round1(top[1] - last[1]), from: top[1], to: last[1], minutes: Math.max(1, Math.round((last[0] - top[0]) / 60e3)) };
}

/**
 * Un pas de la détection de fenêtre ouverte (appelé à chaque tour du planning).
 * @param heating la pièce chauffe (consigne hors hors-gel) et la détection est active.
 */
export function windowStep(state: WindowState, samples: Sample[], now: number, heating: boolean, rules: Rules = RULES): { state: WindowState; event?: WindowEvent } {
  const w = rules.window;
  if (state.phase === "open") {
    if (now >= (state.until ?? 0)) return { state: { phase: "settling", since: now }, event: { type: "resume" } };
    return { state };
  }
  if (state.phase === "settling") {
    const d = recentDrop(samples, now, w.withinMs);
    const stable = !d || d.drop < w.stableDrop;
    if (now - state.since >= w.withinMs && stable) return { state: { phase: "idle", since: now }, event: { type: "rearmed" } };
    return { state };
  }
  if (!heating) return { state };
  const d = recentDrop(samples, now, w.withinMs);
  if (d && d.drop >= w.drop - 1e-9) {
    return { state: { phase: "open", since: now, until: now + w.pauseMs, from: d.from, to: d.to }, event: { type: "open", from: d.from, to: d.to, minutes: d.minutes } };
  }
  return { state };
}

/* ---------- Panne de chauffe ---------- */

export interface FailureState {
  /** Depuis quand la pièce est nettement sous la consigne. */
  belowSince: number | null;
  /** Dernière alerte envoyée. */
  alertedAt: number | null;
}
export const FAILURE_IDLE: FailureState = { belowSince: null, alertedAt: null };

export interface FailureAlert {
  temperature: number;
  wanted: number;
  hours: number;
}

/**
 * Un pas de la surveillance « la pièce ne chauffe pas » : sous la consigne de 1,5 °C pendant 2 h,
 * en montant de moins de 0,3 °C → une alerte (12 h au moins entre deux alertes d'une pièce).
 * @param room mesure lissée de la pièce (null si absente ou trop vieille).
 * @param wanted consigne voulue, ou null si la pièce ne chauffe pas (hors-gel, fenêtre ouverte…).
 */
export function failureStep(state: FailureState, room: number | null, wanted: number | null, samples: Sample[], now: number, rules: Rules = RULES): { state: FailureState; alert?: FailureAlert } {
  const f = rules.failure;
  if (room === null || wanted === null || room > wanted - f.gap + 1e-9) return { state: { ...state, belowSince: null } };
  const belowSince = state.belowSince ?? now;
  const next = { ...state, belowSince };
  if (now - belowSince < f.durationMs) return { state: next };
  const before = valueAt(samples, now - f.durationMs);
  const rise = before === null ? 0 : room - before;
  if (rise >= f.minRise - 1e-9) return { state: next };
  if (state.alertedAt !== null && now - state.alertedAt < f.repeatMs) return { state: next };
  return { state: { ...next, alertedAt: now }, alert: { temperature: room, wanted, hours: Math.round((now - belowSince) / 3600e3) } };
}

/* ---------- Phrases ---------- */

const nf1 = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const nfx = new Intl.NumberFormat("fr-FR", { maximumFractionDigits: 1 });
/** « 19,2 °C » (toujours une décimale) ; « 20 °C » avec `short` pour une consigne ronde. */
export const degC = (v: number, short = false) => `${short ? nfx.format(v) : nf1.format(v)} °C`;

const FEMININE = /^(chambre|cuisine|salle|buanderie|cave|v[ée]randa|mezzanine|biblioth[èe]que|pi[èe]ce|lingerie|terrasse|suite|cellier|souillarde|grange|maison)\b/i;

/** « Le salon », « La chambre RDC », « L'entrée » : le nom de la pièce en début de phrase. */
export function roomPhrase(name: string): string {
  const n = name.trim();
  if (/^(le|la|les)\s|^l['’]/i.test(n)) return n.charAt(0).toUpperCase() + n.slice(1);
  const low = n.charAt(0).toLowerCase() + n.slice(1);
  if (/^[aeiouyàâäéèêëîïôöùûüh]/i.test(n)) return `L'${low}`;
  return `${FEMININE.test(n) ? "La" : "Le"} ${low}`;
}

/** Message de l'alerte « ne chauffe pas ». */
export function failureMessage(roomName: string, a: FailureAlert): string {
  return `${roomPhrase(roomName)} ne chauffe pas : ${degC(a.temperature)} depuis ${a.hours} h pour ${degC(a.wanted, true)} demandés. Vanne, piles ou chaudière à vérifier.`;
}
