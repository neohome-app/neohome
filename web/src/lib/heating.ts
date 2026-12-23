import { tr, locale } from "./i18n.js";
export type Preset = "comfort" | "eco" | "night" | "frost";
export type Slot = { at: string; preset: Preset };
export type Days = Record<1 | 2 | 3 | 4 | 5 | 6 | 7, Slot[]>;
export type Program = { id: string; name: string; days: Days };
export type Temps = Record<Preset, number>;
export type Target = {
  /** manual : consigne de la pièce sans programme. */
  source: "program" | "override" | "mode" | "arrival" | "manual";
  preset: Preset | null;
  setpoint: number;
  frost: boolean;
  since: number | null;
  next: { at: number; preset: Preset; setpoint: number } | null;
};
export type RoomView = {
  room: string;
  name?: string;
  heaters?: number;
  programId: string | null;
  programName: string | null;
  /** « Suit les modes de la maison » (Absent, Hors-gel, arrivée prévue, scènes « toute la maison »). */
  followHouseMode?: boolean;
  /** Consigne de la pièce sans programme (null : les têtes gardent la leur). */
  manualSetpoint?: number | null;
  override: { preset?: Preset; setpoint?: number; until: number; at: number } | null;
  target: Target | null;
  applied: { key: string; at: number; setpoints?: Record<string, number> } | null;
  lastError: string | null;
  calibration?: Calibration;
};

/** Sonde de la pièce : réglage et état de la correction des têtes. */
export type SensorRef = { deviceId: string; key: string };
/** none : la sonde mesure seulement ; offset : correction douce ; hysteresis : tout ou rien. */
export type Regulation = "none" | "offset" | "hysteresis";
export type SensorSettings = { referenceSensor: SensorRef | null; regulation: Regulation; hysteresis: number; correction: boolean; windowDetection: boolean };
export type SensorCandidate = SensorRef & { name: string; label: string; room: string; roomName: string; value: number; at: number; here: boolean };
export const HYST = { min: 0.4, max: 3, step: 0.1, default: 1 } as const;
export type Calibration = {
  sensor: (SensorRef & { name: string; label: string | null }) | null;
  correction: boolean;
  regulation: Regulation;
  hysteresis: number;
  /** Bornes de l'écart toléré pour la consigne voulue (tout ou rien seulement). */
  band: { low: number; high: number } | null;
  windowDetection: boolean;
  /** Pièce : valeur lissée sur 30 min, dernière valeur reçue et sa date. */
  room: { value: number; last: number; at: number } | null;
  wanted: number | null;
  valves: Array<{
    deviceId: string;
    name: string;
    corrected: boolean;
    skipped: "external" | "kind" | null;
    temperature: number | null;
    temperatureAt: number | null;
    offset: number | null;
    next: number | null;
    sent: number | null;
    lastCorrectionAt: number | null;
    /** Tout ou rien : radiateur ouvert ou fermé par la sonde (null s'il n'est pas piloté ainsi). */
    state: "open" | "closed" | null;
    open: boolean;
    closed: boolean;
    lastSwitchAt: number | null;
    issue: string | null;
  }>;
  window: { phase: "open" | "settling"; since: number; until?: number; from?: number; to?: number } | null;
  failure: { belowSince: number | null; alertedAt: number | null };
  fallback: string | null;
};
/** `arrivingAt` : heure d'arrivée pendant le préchauffage (la maison est déjà repassée en Présent). */
export type HouseMode = { mode: "home" | "away" | "frost"; arrival: number | null; preheatMinutes: number; since: number; effective: "home" | "away" | "frost"; preheatAt: number | null; arrivingAt?: number | null };
export const MODE_LABELS = { home: tr("Présent"), away: tr("Absent"), frost: tr("Hors-gel") } as const;
export type Overview = { mode: HouseMode; temps: Temps; labels: Record<Preset, string>; programs: Program[]; rooms: RoomView[] };

export const PRESETS: Preset[] = ["comfort", "eco", "night", "frost"];
export const LABELS: Record<Preset, string> = { comfort: tr("Confort"), eco: tr("Éco"), night: tr("Nuit"), frost: tr("Hors-gel") };
export const COLORS: Record<Preset, string> = { comfort: "var(--ember)", eco: "var(--moss)", night: "#7b6cf6", frost: "var(--glacier)" };
export const DAY_NAMES = [tr("Lundi"), tr("Mardi"), tr("Mercredi"), tr("Jeudi"), tr("Vendredi"), tr("Samedi"), tr("Dimanche")];
export const DAY_SHORT = [tr("Lun"), tr("Mar"), tr("Mer"), tr("Jeu"), tr("Ven"), tr("Sam"), tr("Dim")];

const min = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
export const sortSlots = (s: Slot[]) => [...s].sort((a, b) => min(a.at) - min(b.at));

/** Préréglage en vigueur à minuit au début du jour `day` (le dernier de la veille, en remontant la semaine). */
function startPreset(p: Program, day: number): Preset {
  for (let k = 1; k <= 7; k++) {
    const d = (((day - 1 - k) % 7) + 7) % 7 + 1;
    const s = sortSlots(p.days[d as 1] ?? []);
    if (s.length) return s.at(-1)!.preset;
  }
  return "eco";
}

/** Bandes colorées d'une journée : [début en minutes, fin, préréglage]. */
export function segments(p: Program, day: number): Array<{ from: number; to: number; preset: Preset }> {
  const slots = sortSlots(p.days[day as 1] ?? []);
  const out: Array<{ from: number; to: number; preset: Preset }> = [];
  let cur = startPreset(p, day);
  let from = 0;
  for (const s of slots) {
    const m = min(s.at);
    if (m > from) out.push({ from, to: m, preset: cur });
    cur = s.preset;
    from = m;
  }
  out.push({ from, to: 1440, preset: cur });
  return out.filter((x) => x.to > x.from);
}

export const hm = (t: number) => new Date(t).toLocaleTimeString(locale, { hour: "2-digit", minute: "2-digit" });
export function when(t: number, now = Date.now()) {
  const d = new Date(t);
  const today = new Date(now);
  const tomorrow = new Date(now + 864e5);
  const far = Math.abs(t - now) > 6 * 864e5; // au-delà de six jours, « vendredi » ne suffit plus
  const day =
    d.toDateString() === today.toDateString()
      ? ""
      : d.toDateString() === tomorrow.toDateString()
        ? tr("demain ")
        : far
          ? tr("le {d} ", { d: d.toLocaleDateString(locale, { day: "numeric", month: "long" }) })
          : `${d.toLocaleDateString(locale, { weekday: "long" })} `;
  return tr("{day}à {t}", { day, t: hm(t) });
}

/** Temps restant, en clair : « 1 j 13 h », « 5 h 12 min », « 12 min ». */
export function countdown(ms: number): string {
  const min = Math.ceil(ms / 60e3);
  if (min <= 1) return tr("moins d'une minute");
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 24) return min % 60 ? tr("{h} h {min} min", { h, min: String(min % 60).padStart(2, "0") }) : `${h} h`;
  const d = Math.floor(h / 24);
  return h % 24 ? `${d} j ${h % 24} h` : `${d} j`;
}

/** Jour et heure locaux pour les champs date / heure d'un formulaire. */
export function localParts(t: number): { date: string; time: string } {
  const d = new Date(t);
  const p = (n: number) => String(n).padStart(2, "0");
  return { date: `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`, time: `${p(d.getHours())}:${p(d.getMinutes())}` };
}
