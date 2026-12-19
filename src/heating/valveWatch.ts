import { degC, valueAt, type Sample } from "./calibration.js";
import { tzFormat } from "../tz.js";

/**
 * État réel des têtes (ce qu'elles disent de leur mode et de leur consigne) et surveillance
 * « vanne qui ne ferme pas » : une pièce en hors-gel dont la température monte quand même
 * pendant que le brûleur tourne, signe d'une tête mal recalée ou d'un pointeau bloqué.
 *
 * Tout est pur ici (pas de base, pas d'horloge) : le planning fournit les mesures.
 */

/** Une consigne à 10 °C ou moins, c'est du hors-gel (la Fibaro ne descend pas sous 10 °C). */
export const FROST_LIKE_MAX = 10;

export interface ValveState {
  /** On sait quelque chose de la tête (mode ou consigne). */
  known: boolean;
  /** Mode arrêt (hors-gel sur les modèles qui le gardent). */
  off: boolean;
  setpoint: number | null;
}

const isOffMode = (v: unknown) => v === 0 || (typeof v === "string" && /^(off|0)$/i.test(v.trim()));

/** État d'une tête d'après ses dernières lectures (`mode` : 0 = arrêt ; `setpoint`). */
export function valveState(readings: Array<{ key: string; value: unknown }>): ValveState {
  const mode = readings.find((r) => r.key === "mode")?.value;
  const sp = readings.find((r) => r.key === "setpoint")?.value;
  const setpoint = typeof sp === "number" && Number.isFinite(sp) ? sp : null;
  const off = isOffMode(mode);
  return { known: mode !== undefined || setpoint !== null, off, setpoint };
}

/** La tête est en hors-gel (mode arrêt, ou consigne de 10 °C ou moins). Inconnue : non. */
export function isFrostLike(s: ValveState): boolean {
  return s.known && (s.off || (s.setpoint !== null && s.setpoint <= FROST_LIKE_MAX));
}

/** La tête chauffe au-dessus de `limit` (pas en arrêt, consigne connue et plus haute). */
export function isAbove(s: ValveState, limit: number): boolean {
  return s.known && !s.off && s.setpoint !== null && s.setpoint > limit + 1e-9;
}

/**
 * La tête est restée en hors-gel sur toute la période `[from, to]`, d'après l'historique de
 * son mode et de sa consigne (chaque série commence par la valeur tenue avant `from`).
 */
export function frostLikeThroughout(mode: Sample[], setpoint: Sample[], from: number, to: number): boolean {
  const times = [from, ...[...mode, ...setpoint].map(([t]) => t).filter((t) => t > from && t <= to)];
  return times.every((t) => {
    const m = valueAt(mode, t);
    const s = valueAt(setpoint, t);
    if (m === null && s === null) return false;
    return m === 0 || (s !== null && s <= FROST_LIKE_MAX);
  });
}

/** Minutes de brûleur allumé sur `[from, to]` (série 1/0, qui commence par la valeur tenue avant `from`). */
export function burnerMinutes(burner: Sample[], from: number, to: number): number {
  const pts = burner.filter(([t]) => t <= to);
  let ms = 0;
  for (let i = 0; i < pts.length; i++) {
    const [t, v] = pts[i]!;
    const end = i + 1 < pts.length ? pts[i + 1]![0] : to;
    const a = Math.max(t, from);
    if (v >= 0.5 && end > a) ms += end - a;
  }
  return ms / 60e3;
}

const hourFmt = () => tzFormat("en-GB", { hour: "2-digit", hourCycle: "h23" });
const parisHour = (t: number) => Number(hourFmt().format(new Date(t)));

export const STUCK = {
  /** Au moins 4 °C au-dessus de ce qui est demandé… */
  gap: 4,
  /** … et +1,5 °C en 2 h. */
  rise: 1.5,
  windowMs: 2 * 3600e3,
  /** La nuit seulement (20 h – 8 h, heure de Paris) : pas de faux positif dû au soleil. */
  nightFrom: 20,
  nightTo: 8,
  /** Le brûleur a tourné au moins 15 min pendant ces 2 h (quand on suit la chaudière). */
  burnerMinMinutes: 15,
  /** Une alerte par pièce et par 24 h au plus. */
  repeatMs: 24 * 3600e3,
};
export type StuckRules = typeof STUCK;

export function isNight(t: number, rules: StuckRules = STUCK): boolean {
  const h = parisHour(t);
  return h >= rules.nightFrom || h < rules.nightTo;
}

export interface StuckInput {
  now: number;
  /** Température de la pièce maintenant (lissée), et 2 h avant. */
  temperature: number | null;
  before: number | null;
  /** Consigne demandée aux têtes (hors-gel : 8 ou 10 °C selon le modèle). */
  requested: number;
  /** Toutes les têtes de la pièce sont restées en hors-gel pendant ces 2 h. */
  frostThroughout: boolean;
  /** Historique du brûleur (1/0) depuis 2 h, ou null si la chaudière n'est pas suivie. */
  burner: Sample[] | null;
  lastAlertAt: number | null;
}

export interface StuckAlert {
  temperature: number;
  requested: number;
  rise: number;
  burnerMinutes: number | null;
}

/**
 * La pièce chauffe-t-elle alors que ses têtes sont en hors-gel ? Toutes les conditions :
 * têtes en hors-gel depuis 2 h, pièce à 4 °C au moins au-dessus de la consigne et +1,5 °C
 * en 2 h, la nuit (toute la fenêtre de 2 h entre 20 h et 8 h), brûleur allumé au moins
 * 15 min sur la période si on suit la chaudière, et pas d'alerte dans les dernières 24 h.
 */
export function stuckValveCheck(i: StuckInput, rules: StuckRules = STUCK): StuckAlert | null {
  if (!i.frostThroughout || i.temperature === null || i.before === null) return null;
  if (i.temperature < i.requested + rules.gap - 1e-9) return null;
  const rise = i.temperature - i.before;
  if (rise < rules.rise - 1e-9) return null;
  // Les deux bouts de la fenêtre la nuit : toute la fenêtre l'est (la journée est d'un seul tenant).
  if (!isNight(i.now, rules) || !isNight(i.now - rules.windowMs, rules)) return null;
  let minutes: number | null = null;
  if (i.burner) {
    minutes = burnerMinutes(i.burner, i.now - rules.windowMs, i.now);
    if (minutes < rules.burnerMinMinutes - 1e-9) return null;
  }
  if (i.lastAlertAt !== null && i.now - i.lastAlertAt < rules.repeatMs) return null;
  return { temperature: i.temperature, requested: i.requested, rise, burnerMinutes: minutes };
}

/**
 * Message de l'alerte « vanne qui ne ferme pas ».
 * @param piloted la pièce est réglée en tout ou rien par sa sonde (le radiateur a été fermé par NeoHome).
 */
export function stuckValveMessage(roomName: string, a: StuckAlert, piloted = false): string {
  const state = piloted ? "alors que la sonde l'a fermé" : "alors qu'il est en hors-gel";
  return `${roomName} : le radiateur semble chauffer ${state} (${degC(a.temperature)} pour ${degC(a.requested, true)} demandés). Tête mal recalée ou pointeau de vanne bloqué : démonte la tête et vérifie que le pointeau bouge.`;
}

/**
 * Consigne « demandée » pour la surveillance : dans une pièce réglée en tout ou rien, c'est la
 * consigne voulue (un radiateur fermé par la sonde est à 8 °C, ce n'est pas un hors-gel) ;
 * sinon la consigne des têtes, ou en mode arrêt le hors-gel du modèle.
 */
export function stuckRequested(heads: Array<{ state: ValveState; frostMin: number }>, frost: number, pilotedWanted: number | null): number {
  if (pilotedWanted !== null) return pilotedWanted;
  return Math.max(...heads.map((h) => (h.state.off ? Math.max(frost, h.frostMin) : (h.state.setpoint ?? frost))));
}
