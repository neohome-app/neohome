import { randomUUID } from "node:crypto";
import { houseTz, tzFormat } from "../tz.js";
import { z } from "zod";
import type { Notification } from "../automation/engine.js";
import type { PlanItem } from "../automation/scenes.js";
import type { Device } from "../devices.js";
import { profileFor } from "../profiles.js";
import type { Room } from "../registry/repo.js";
import type { Store } from "../store/db.js";
import {
  FAILURE_IDLE,
  NO_SENSOR,
  RULES,
  WINDOW_IDLE,
  correctedSetpoint,
  degC,
  failureMessage,
  failureStep,
  hysteresisBand,
  hysteresisSetpoint,
  hysteresisStep,
  hysteresisWhy,
  measure,
  nextSetpoint,
  normalizeSensorSettings,
  offsetOf,
  parseSensorSettings,
  type Decision,
  type FailureState,
  type HystDecision,
  type HystMemory,
  type Measure,
  type Sample,
  type SensorSettings,
  type ValveHeat,
  type ValveMemory,
  type WindowEvent,
  type WindowState,
  windowStep,
  valueAt,
} from "./calibration.js";
import { STUCK, frostLikeThroughout, isAbove, isFrostLike, stuckRequested, stuckValveCheck, stuckValveMessage, valveState, FROST_LIKE_MAX, type ValveState } from "./valveWatch.js";

/**
 * Planning de chauffage : des programmes hebdomadaires réutilisables (« Chambre semaine »)
 * affectés aux pièces. Un programme dit, pour chaque jour, à quelle heure on passe en
 * Confort, Éco, Nuit ou Hors-gel ; les températures de ces préréglages sont communes à
 * la maison. Une dérogation (« 22 °C jusqu'au prochain créneau ») passe devant le programme.
 *
 * Les ordres ne partent qu'aux changements : une vanne à piles n'est pas réveillée pour rien.
 */

export const PRESETS = ["comfort", "eco", "night", "frost"] as const;
export const Preset = z.enum(PRESETS);
export type Preset = z.infer<typeof Preset>;

export const PRESET_LABELS: Record<Preset, string> = { comfort: "Confort", eco: "Éco", night: "Nuit", frost: "Hors-gel" };

export const PresetTemps = z.object({
  comfort: z.number().min(10).max(26),
  eco: z.number().min(8).max(24),
  night: z.number().min(8).max(24),
  frost: z.number().min(5).max(12),
});
export type PresetTemps = z.infer<typeof PresetTemps>;
export const DEFAULT_TEMPS: PresetTemps = { comfort: 20, eco: 17, night: 16, frost: 8 };

const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const Slot = z.object({ at: HHMM, preset: Preset });
export type Slot = z.infer<typeof Slot>;

/** Jours 1 = lundi … 7 = dimanche. */
const Days = z.object({ 1: z.array(Slot).max(12), 2: z.array(Slot).max(12), 3: z.array(Slot).max(12), 4: z.array(Slot).max(12), 5: z.array(Slot).max(12), 6: z.array(Slot).max(12), 7: z.array(Slot).max(12) });

export const ProgramInput = z.object({
  name: z.string().trim().min(1).max(60),
  days: Days,
});
export type ProgramInput = z.infer<typeof ProgramInput>;
export interface Program extends ProgramInput {
  id: string;
}

export const OverrideInput = z
  .object({
    preset: Preset.optional(),
    setpoint: z.number().min(5).max(28).optional(),
    /** "next" = jusqu'au prochain créneau du programme, sinon une durée en minutes. */
    until: z.union([z.literal("next"), z.number().int().min(15).max(7 * 24 * 60)]),
  })
  .refine((o) => o.preset !== undefined || o.setpoint !== undefined, "Préciser un préréglage ou une température");
export interface Override {
  preset?: Preset;
  setpoint?: number;
  until: number;
  at: number;
}

export interface RoomHeating {
  programId: string | null;
  override: Override | null;
  /** Dernier réglage envoyé (pour n'envoyer qu'aux changements), et la consigne de chaque tête. */
  applied: { key: string; at: number; setpoints?: Record<string, number> } | null;
  /** Dernier échec, pour réessayer sans insister. */
  failedAt?: number | null;
  lastError?: string | null;
  /**
   * « Suit les modes de la maison » (vrai si absent). Une pièce qui ne les suit pas
   * (chambre laissée en hors-gel) n'est touchée ni par Absent, ni par Hors-gel, ni par
   * l'arrivée prévue, ni par les scènes qui visent « toute la maison ».
   */
  followHouseMode?: boolean;
  /**
   * Consigne de la pièce sans programme (« Manuel ») : la température voulue quand il n'y a ni
   * dérogation, ni mode de la maison qui s'impose. null / absent = pas de consigne (les têtes
   * gardent la leur, rien n'est envoyé).
   */
  manualSetpoint?: number | null;
}

/** La pièce suit-elle les modes de la maison ? (lu directement en base : sert aussi aux scènes) */
export function followsHouseMode(store: Store, roomId: string): boolean {
  return store.setting<Record<string, RoomHeating>>("heating.rooms", {})[roomId]?.followHouseMode !== false;
}

/** Après une arrivée prévue, les pièces sans programme restent en Confort ce temps-là. */
const ARRIVAL_COMFORT_MS = 4 * 3600e3;

export const HouseModeInput = z.object({
  mode: z.enum(["home", "away", "frost"]),
  /** Arrivée prévue (ms) : la maison reste dans `mode` jusqu'au préchauffage, puis repasse en Présent. */
  arrival: z.number().int().positive().nullable().default(null),
  /** Durée de préchauffage avant l'arrivée, en minutes. */
  preheatMinutes: z.number().int().min(0).max(24 * 60).default(240),
});
export type HouseMode = z.infer<typeof HouseModeInput> & {
  since: number;
  comfortUntil?: number | null;
  /**
   * Pièces sans programme qui chauffaient au moment de partir : ce sont les seules que
   * l'arrivée prévue remet en Confort. null = inconnu (mode choisi avant cette version) :
   * toutes les pièces sans programme qui suivent les modes.
   */
  heatedRooms?: string[] | null;
};
export const MODE_LABELS: Record<HouseMode["mode"], string> = { home: "Présent", away: "Absent", frost: "Hors-gel" };

export interface Target {
  /** manual : consigne de la pièce sans programme. */
  source: "program" | "override" | "mode" | "arrival" | "manual";
  preset: Preset | null;
  setpoint: number;
  frost: boolean;
  since: number | null;
  next: { at: number; preset: Preset; setpoint: number } | null;
  /** Absent sur une pièce sans programme : seules les têtes réglées plus haut que la consigne la reçoivent. */
  lowerOnly?: boolean;
}

const SEED: Program[] = [
  {
    id: "semaine-type",
    name: "Semaine type",
    days: {
      1: [{ at: "06:30", preset: "comfort" }, { at: "08:30", preset: "eco" }, { at: "17:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      2: [{ at: "06:30", preset: "comfort" }, { at: "08:30", preset: "eco" }, { at: "17:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      3: [{ at: "06:30", preset: "comfort" }, { at: "08:30", preset: "eco" }, { at: "17:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      4: [{ at: "06:30", preset: "comfort" }, { at: "08:30", preset: "eco" }, { at: "17:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      5: [{ at: "06:30", preset: "comfort" }, { at: "08:30", preset: "eco" }, { at: "17:30", preset: "comfort" }, { at: "23:00", preset: "night" }],
      6: [{ at: "08:00", preset: "comfort" }, { at: "23:00", preset: "night" }],
      7: [{ at: "08:00", preset: "comfort" }, { at: "22:30", preset: "night" }],
    },
  },
  {
    id: "chambre",
    name: "Chambre",
    days: {
      1: [{ at: "06:30", preset: "comfort" }, { at: "08:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      2: [{ at: "06:30", preset: "comfort" }, { at: "08:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      3: [{ at: "06:30", preset: "comfort" }, { at: "08:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      4: [{ at: "06:30", preset: "comfort" }, { at: "08:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
      5: [{ at: "06:30", preset: "comfort" }, { at: "08:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "23:00", preset: "night" }],
      6: [{ at: "08:30", preset: "comfort" }, { at: "10:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "23:00", preset: "night" }],
      7: [{ at: "08:30", preset: "comfort" }, { at: "10:00", preset: "eco" }, { at: "20:30", preset: "comfort" }, { at: "22:30", preset: "night" }],
    },
  },
  {
    id: "maison-vide",
    name: "Maison vide",
    days: { 1: [{ at: "00:00", preset: "frost" }], 2: [{ at: "00:00", preset: "frost" }], 3: [{ at: "00:00", preset: "frost" }], 4: [{ at: "00:00", preset: "frost" }], 5: [{ at: "00:00", preset: "frost" }], 6: [{ at: "00:00", preset: "frost" }], 7: [{ at: "00:00", preset: "frost" }] },
  },
];

/* ---------- Heure locale de la maison (les fonctions « paris* » suivent houseTz(), cf. src/tz.ts) ---------- */

const fmt = () => tzFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" });
const WD = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function parisParts(t: number) {
  const p = Object.fromEntries(fmt().formatToParts(new Date(t)).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), hh: Number(p.hour), mm: Number(p.minute), day: WD.indexOf(p.weekday!) + 1 };
}

/** Instant UTC d'une heure locale de Paris (gère les changements d'heure). */
export function parisToUtc(y: number, m: number, d: number, hh: number, mm: number): number {
  let guess = Date.UTC(y, m - 1, d, hh, mm);
  for (let i = 0; i < 3; i++) {
    const p = parisParts(guess);
    const diff = Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm) - Date.UTC(y, m - 1, d, hh, mm);
    if (diff === 0) break;
    guess -= diff;
  }
  return guess;
}

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const sorted = (slots: Slot[]) => [...slots].sort((a, b) => minutes(a.at) - minutes(b.at));
const dayOf = (p: Program, day: number) => sorted(p.days[day as 1] ?? []);

/** Tous les changements du programme, en instants absolus, de `from - 8 j` à `from + 8 j`. */
function changes(p: Program, from: number): Array<{ at: number; preset: Preset }> {
  const out: Array<{ at: number; preset: Preset }> = [];
  for (let k = -8; k <= 8; k++) {
    const q = parisParts(from + k * 864e5);
    for (const s of dayOf(p, q.day)) out.push({ at: parisToUtc(q.y, q.m, q.d, Number(s.at.slice(0, 2)), Number(s.at.slice(3, 5))), preset: s.preset });
  }
  return out.sort((a, b) => a.at - b.at).filter((c, i, a) => i === 0 || c.at !== a[i - 1]!.at);
}

/** Préréglage en vigueur à l'instant `t`, depuis quand, et le prochain changement. */
export function programAt(p: Program, t: number): { preset: Preset; since: number | null; next: { at: number; preset: Preset } | null } | null {
  const list = changes(p, t);
  let cur: { at: number; preset: Preset } | null = null;
  let next: { at: number; preset: Preset } | null = null;
  for (const c of list) {
    if (c.at <= t) cur = c;
    else if (!next && (!cur || c.preset !== cur.preset)) next = c;
  }
  if (!cur) return null;
  return { preset: cur.preset, since: cur.at, next };
}

export function targetFor(p: Program | null, h: RoomHeating, temps: PresetTemps, t: number): Target | null {
  const prog = p ? programAt(p, t) : null;
  const temp = (x: Preset) => temps[x];
  const next = prog?.next ? { at: prog.next.at, preset: prog.next.preset, setpoint: temp(prog.next.preset) } : null;
  if (h.override && h.override.until > t) {
    const o = h.override;
    const preset = o.preset ?? null;
    const setpoint = o.setpoint ?? temp(o.preset!);
    const after = p ? programAt(p, o.until) : null;
    return { source: "override", preset, setpoint, frost: preset === "frost", since: o.at, next: after ? { at: o.until, preset: after.preset, setpoint: temp(after.preset) } : null };
  }
  if (!prog) return null;
  return { source: "program", preset: prog.preset, setpoint: temp(prog.preset), frost: prog.preset === "frost", since: prog.since, next };
}

/* ---------- Sonde de pièce ---------- */

/** Ce que le planning retient d'une pièce corrigée par sonde. */
export interface RoomCalibration {
  /** Dernière consigne corrigée de chaque tête. */
  valves: Record<string, ValveMemory>;
  /** Tout ou rien : état envoyé à chaque tête (ouvert / fermé), pour quelle consigne, depuis quand. */
  hyst?: Record<string, HystMemory>;
  /**
   * Têtes laissées à 24 °C ou 8 °C par le tout ou rien, et la consigne voulue d'alors : si la pièce
   * n'a plus de consigne (dérogation finie sans programme), on leur rend cette consigne.
   */
  pilot?: { wanted: number; devices: string[] } | null;
  window: WindowState;
  failure: FailureState;
}
const CAL_IDLE: RoomCalibration = { valves: {}, hyst: {}, pilot: null, window: WINDOW_IDLE, failure: FAILURE_IDLE };

/** Le dernier envoi d'une pièce venait du tout ou rien (clé « heat:20|v1=open:24,… »). */
const HYST_KEY = /=(open|closed):/;

/** La tête dit être en mode chauffe (Z-Wave : 1). */
const isHeatMode = (v: unknown) => v === 1 || (typeof v === "string" && /^(1|heat)$/i.test(v.trim()));

/** Une température qu'on peut choisir comme sonde de pièce. */
export interface SensorCandidate {
  deviceId: string;
  key: string;
  name: string;
  label: string;
  room: string;
  roomName: string;
  value: number;
  at: number;
  /** Dans la pièce elle-même. */
  here: boolean;
}

/** Pour une tête : ce qui a été mesuré et ce qu'on lui enverrait maintenant. */
interface ValveCalc {
  device: Device;
  /** La tête est corrigée par la sonde. */
  corrigible: boolean;
  /** Pourquoi elle ne l'est pas (capteur déporté, thermostat mural). */
  skipped: "external" | "kind" | null;
  valve: Measure | null;
  offset: number | null;
  /** Consigne corrigée (ou la consigne voulue quand on ne peut pas corriger). */
  desired: number | null;
  decision: Decision | null;
  /** Tout ou rien : ouvert ou fermé (null si la tête n'est pas réglée ainsi en ce moment). */
  hyst: HystDecision | null;
  /** Correction impossible pour l'instant, et pourquoi. */
  issue: string | null;
}

interface RoomCalc {
  settings: SensorSettings;
  room: Measure | null;
  roomIssue: string | null;
  samples: Sample[];
  valves: ValveCalc[];
}

/** « 50 min », « 1 h 10 ». */
function duration(ms: number): string {
  const m = Math.round(ms / 60e3);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  return m % 60 ? `${h} h ${String(m % 60).padStart(2, "0")}` : `${h} h`;
}

const isTempKey = (key: string, unit: string | undefined) => key === "temperature" || (/°/.test(unit ?? "") && !/setpoint|consigne|device|internal|cpu|chip|dew|ros[ée]e/i.test(key));

/* ---------- Service ---------- */

export interface HeatingDeps {
  store: Store;
  devices: () => Device[];
  rooms: () => Room[];
  apply: (plan: PlanItem[], origin: string) => Promise<{ applied: unknown[]; skipped: Array<{ reason: string }>; failed: Array<{ name: string; error: string }> }>;
  /** Le pilotage peut-il envoyer des ordres ? */
  enabled: () => boolean;
  now?: () => number;
  log?: (level: "info" | "warn", msg: string) => void;
  /** Prévenu à chaque changement de mode (scénarios « quand la maison passe en… »). */
  onModeChange?: (mode: HouseMode["mode"]) => void;
  /** Alerte (pièce qui ne chauffe pas). */
  notify?: (n: Notification) => void | Promise<void>;
  /** Têtes tenues par la règle de décharge (forcée ouverte, ou laissée en hors-gel) : le planning ne leur envoie rien. */
  held?: () => string[];
}

const isHeating = (d: Device) => d.kind === "trv" || d.kind === "thermostat";

export class HeatingService {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly deps: HeatingDeps) {
    if (deps.store.setting<Program[] | null>("heating.programs", null) === null) deps.store.setSetting("heating.programs", SEED);
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  temps(): PresetTemps {
    return { ...DEFAULT_TEMPS, ...this.deps.store.setting<Partial<PresetTemps>>("heating.presets", {}) };
  }
  setTemps(input: unknown) {
    const t = PresetTemps.parse(input);
    this.deps.store.setSetting("heating.presets", t);
    void this.tick();
    return t;
  }

  mode(): HouseMode {
    return this.deps.store.setting<HouseMode>("heating.mode", { mode: "home", arrival: null, preheatMinutes: 240, since: 0 });
  }
  setMode(input: unknown, why = "Choisi dans NeoHome"): HouseMode {
    const m = HouseModeInput.parse(input);
    const now = this.now();
    if (m.arrival !== null && m.arrival <= now) throw Object.assign(new Error("L'heure d'arrivée est déjà passée"), { status: 400 });
    if (m.arrival !== null && m.mode === "home") throw Object.assign(new Error("Une arrivée se prévoit depuis Absent ou Hors-gel"), { status: 400 });
    const prev = this.mode();
    // En partant, on note les pièces sans programme qui chauffent : l'arrivée ne réchauffera qu'elles.
    // D'Absent à Hors-gel (déjà parti), on garde la liste prise au départ.
    const heatedRooms = m.mode === "home" ? null : prev.mode !== "home" ? (prev.heatedRooms ?? null) : this.heatedRoomsNow();
    const next: HouseMode = { ...m, since: now, comfortUntil: null, heatedRooms };
    this.deps.store.setSetting("heating.mode", next);
    this.logMode(next.mode, m.arrival ? `${why} — arrivée prévue le ${new Date(m.arrival).toLocaleString("fr-FR", { timeZone: houseTz(), weekday: "long", day: "numeric", month: "long", hour: "2-digit", minute: "2-digit" })}` : why);
    // Changement de mode : les dérogations en cours sont levées, tout est renvoyé
    // (sauf dans les pièces qui ne suivent pas les modes : rien ne change pour elles).
    const rooms = this.roomsState();
    for (const id of Object.keys(rooms)) if (rooms[id]!.followHouseMode !== false) rooms[id] = { ...rooms[id]!, override: null, applied: null, failedAt: null };
    this.deps.store.setSetting("heating.rooms", rooms);
    void this.tick();
    this.deps.onModeChange?.(next.mode);
    return next;
  }

  private logMode(mode: HouseMode["mode"], why: string) {
    const log = this.deps.store.setting<Array<{ at: number; mode: string; why: string }>>("heating.modeLog", []);
    this.deps.store.setSetting("heating.modeLog", [{ at: this.now(), mode, why }, ...log].slice(0, 100));
  }

  /** Mode réellement en vigueur (le préchauffage d'une arrivée prévue fait repasser en Présent). */
  effectiveMode(now = this.now()): { mode: HouseMode["mode"]; arrivalComfort: boolean; preheatAt: number | null } {
    let m = this.mode();
    if (m.arrival !== null) {
      const preheatAt = m.arrival - m.preheatMinutes * 60e3;
      if (now >= preheatAt) {
        m = { mode: "home", arrival: null, preheatMinutes: m.preheatMinutes, since: now, comfortUntil: m.arrival + ARRIVAL_COMFORT_MS, heatedRooms: m.heatedRooms ?? null };
        this.deps.store.setSetting("heating.mode", m);
        const rooms = this.roomsState();
        for (const id of Object.keys(rooms)) if (rooms[id]!.followHouseMode !== false) rooms[id] = { ...rooms[id]!, applied: null, failedAt: null };
        this.deps.store.setSetting("heating.rooms", rooms);
        this.deps.log?.("info", "Arrivée prévue : préchauffage, la maison repasse en Présent");
        this.logMode("home", "Préchauffage pour l'arrivée prévue");
        this.deps.onModeChange?.("home");
      } else return { mode: m.mode, arrivalComfort: false, preheatAt };
    }
    return { mode: m.mode, arrivalComfort: m.mode === "home" && (m.comfortUntil ?? 0) > now, preheatAt: null };
  }

  /**
   * Réglage voulu pour une pièce : dérogation, puis mode de la maison, puis programme.
   *
   *  - Pièce qui ne suit pas les modes : son programme seulement (ou rien sans programme).
   *  - Hors-gel : hors-gel partout.
   *  - Absent ne fait que baisser : Éco, ou ce que la pièce aurait sans le mode si c'est plus bas
   *    (Nuit, Hors-gel). Sans programme, seules les têtes réglées plus haut qu'Éco passent en Éco ;
   *    une tête en hors-gel ou déjà assez basse n'est pas touchée.
   *  - Arrivée prévue : les pièces avec programme le reprennent (préchauffage) ; Confort pour les
   *    pièces sans programme seulement si elles chauffaient au départ, les autres restent comme elles sont.
   *  - Pièce sans programme avec une consigne de pièce (manualSetpoint) : cette consigne, comme un
   *    programme qui ne change jamais (Absent : min(Éco, consigne) ; l'arrivée la reprend telle quelle).
   *
   * Priorité : dérogation > mode de la maison (si la pièce le suit) > programme > consigne de la pièce > rien.
   */
  targetForRoom(roomId: string, now = this.now()): Target | null {
    const h = this.room(roomId);
    const prog = h.programId ? this.program(h.programId) : null;
    const temps = this.temps();
    if (h.override && h.override.until > now) return targetFor(prog, h, temps, now);
    const manual: Target | null = !prog && typeof h.manualSetpoint === "number" ? { source: "manual", preset: null, setpoint: h.manualSetpoint, frost: false, since: null, next: null } : null;
    const own = targetFor(prog, { ...h, override: null }, temps, now) ?? manual;
    if (h.followHouseMode === false) return own;
    const eff = this.effectiveMode(now);
    const m = this.mode();
    const preheat = eff.preheatAt ? { at: eff.preheatAt, preset: "comfort" as Preset, setpoint: temps.comfort } : null;
    if (eff.mode === "frost") return { source: "mode", preset: "frost", setpoint: temps.frost, frost: true, since: m.since || null, next: preheat };
    if (eff.mode === "away") {
      const eco = temps.eco;
      const ecoTarget: Target = { source: "mode", preset: "eco", setpoint: eco, frost: false, since: m.since || null, next: preheat };
      if (own) {
        if (!own.frost && own.setpoint > eco) return ecoTarget;
        // Le programme est déjà plus bas qu'Éco : il continue, plafonné à Éco ensuite.
        const n = own.next && own.next.setpoint > eco ? { ...own.next, preset: "eco" as Preset, setpoint: eco } : own.next;
        return { ...own, next: preheat && (!n || preheat.at < n.at) ? preheat : n };
      }
      return this.heaterStates(roomId).some((s) => isAbove(s, eco)) ? { ...ecoTarget, lowerOnly: true } : null;
    }
    if (eff.arrivalComfort && !prog && !manual && (m.heatedRooms == null || m.heatedRooms.includes(roomId))) {
      return { source: "arrival", preset: "comfort", setpoint: temps.comfort, frost: false, since: m.since || null, next: null };
    }
    return own;
  }

  /** Ce que disent les têtes d'une pièce de leur mode et de leur consigne. */
  private heaterStates(roomId: string): ValveState[] {
    const held = new Set(this.deps.held?.() ?? []);
    return this.deps
      .devices()
      .filter((d) => d.room === roomId && isHeating(d) && !held.has(d.id))
      .map((d) => valveState(this.deps.store.readingsFor(d.id)));
  }

  /** Pièces sans programme, qui suivent les modes, dont une tête chauffe (consigne au-dessus du hors-gel). */
  private heatedRoomsNow(): string[] {
    const heated = new Set(this.deps.devices().filter(isHeating).map((d) => d.room));
    return [...heated].filter((id) => {
      const h = this.room(id);
      return !h.programId && h.followHouseMode !== false && this.heaterStates(id).some((s) => isAbove(s, FROST_LIKE_MAX));
    });
  }

  /**
   * Réglage que le planning veut pour une tête en ce moment (pour la rendre après un forçage).
   * `null` : la pièce n'a ni programme ni consigne, la tête garde le réglage qu'on lui a donné.
   */
  planFor(deviceId: string): PlanItem | null {
    const device = this.deps.devices().find((d) => d.id === deviceId);
    if (!device || !isHeating(device)) return null;
    const h = this.room(device.room);
    const target = this.targetForRoom(device.room);
    if (!target || target.lowerOnly) return null;
    if (target.frost || h.applied?.key === "window") return { device, frost: true };
    return { device, mode: "heat", setpoint: h.applied?.setpoints?.[deviceId] ?? target.setpoint };
  }

  /** « Suit les modes de la maison » pour une pièce. */
  setFollowHouseMode(roomId: string, follow: boolean) {
    if (!this.deps.rooms().some((r) => r.id === roomId)) throw Object.assign(new Error("Pièce inconnue"), { status: 404 });
    this.saveRoom(roomId, { ...this.room(roomId), followHouseMode: follow, applied: null, failedAt: null });
    void this.tick();
    return this.view(roomId);
  }

  /**
   * Une seule fois : les pièces sans programme dont les têtes sont en hors-gel (arrêt, ou consigne
   * de 10 °C ou moins) ne suivent plus les modes de la maison, pour qu'Absent, l'arrivée ou une
   * scène ne les réchauffe pas. Les pièces qui chauffent sont marquées comme suivant les modes.
   * Une pièce dont les têtes n'ont encore rien dit est revue plus tard (7 jours au plus).
   * @returns les pièces passées en « ne suit pas les modes ».
   */
  migrateFollowHouseMode(now = this.now()): string[] {
    const KEY = "heating.migrations";
    const done = this.deps.store.setting<{ followHouseMode?: { startedAt: number; doneAt: number | null } }>(KEY, {});
    const mig = done.followHouseMode ?? { startedAt: now, doneAt: null };
    if (mig.doneAt) return [];
    const rooms = this.roomsState();
    const changed: string[] = [];
    let pending = 0;
    for (const r of this.deps.rooms()) {
      const h = rooms[r.id] ?? { programId: null, override: null, applied: null };
      if (h.programId || h.followHouseMode !== undefined) continue;
      const states = this.heaterStates(r.id);
      if (!states.length) continue;
      if (states.some((s) => !s.known)) {
        pending++;
        continue;
      }
      const frost = states.every(isFrostLike);
      rooms[r.id] = { ...h, followHouseMode: !frost };
      if (frost) changed.push(r.name);
    }
    this.deps.store.setSetting("heating.rooms", rooms);
    this.deps.store.setSetting(KEY, { ...done, followHouseMode: { startedAt: mig.startedAt, doneAt: pending === 0 || now - mig.startedAt > 7 * 864e5 ? now : null } });
    for (const name of changed) {
      this.logEvent(`${name} : ne suit plus les modes de la maison`, "Pièce sans programme laissée en hors-gel : NeoHome ne la réchauffera plus en mode Absent, à l'arrivée prévue ni avec une scène « toute la maison ». Tu peux changer ça dans le planning de la pièce.");
      this.deps.log?.("info", `Chauffage : ${name} ne suit plus les modes de la maison (pièce en hors-gel sans programme)`);
    }
    return changed;
  }

  programs(): Program[] {
    return this.deps.store.setting<Program[]>("heating.programs", []);
  }
  program(id: string) {
    return this.programs().find((p) => p.id === id) ?? null;
  }
  private savePrograms(list: Program[]) {
    this.deps.store.setSetting("heating.programs", list);
  }
  createProgram(input: unknown): Program {
    const p = ProgramInput.parse(input);
    const id = `${p.name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 30) || "programme"}-${randomUUID().slice(0, 4)}`;
    const prog = { id, ...p };
    this.savePrograms([...this.programs(), prog]);
    return prog;
  }
  updateProgram(id: string, input: unknown): Program {
    const list = this.programs();
    const i = list.findIndex((p) => p.id === id);
    if (i < 0) throw Object.assign(new Error("Programme inconnu"), { status: 404 });
    const p = { id, ...ProgramInput.parse(input) };
    list[i] = p;
    this.savePrograms(list);
    void this.tick();
    return p;
  }
  removeProgram(id: string) {
    const used = Object.entries(this.roomsState()).filter(([, h]) => h.programId === id).map(([r]) => this.deps.rooms().find((x) => x.id === r)?.name ?? r);
    if (used.length) throw Object.assign(new Error(`Programme utilisé par : ${used.join(", ")}`), { status: 409 });
    this.savePrograms(this.programs().filter((p) => p.id !== id));
  }

  roomsState(): Record<string, RoomHeating> {
    return this.deps.store.setting<Record<string, RoomHeating>>("heating.rooms", {});
  }
  room(id: string): RoomHeating {
    return this.roomsState()[id] ?? { programId: null, override: null, applied: null };
  }
  private saveRoom(id: string, h: RoomHeating) {
    this.deps.store.setSetting("heating.rooms", { ...this.roomsState(), [id]: h });
  }

  assign(roomId: string, programId: string | null) {
    if (!this.deps.rooms().some((r) => r.id === roomId)) throw Object.assign(new Error("Pièce inconnue"), { status: 404 });
    if (programId && !this.program(programId)) throw Object.assign(new Error("Programme inconnu"), { status: 404 });
    const h = this.room(roomId);
    this.saveRoom(roomId, { ...h, programId, applied: null, failedAt: null, lastError: null, override: programId ? h.override : null });
    void this.tick();
    return this.view(roomId);
  }

  /** Bornes d'une consigne de pièce : celles que toutes ses têtes acceptent (Spirit 8–28, Fibaro 10–30), au pas de 0,5. */
  setpointBounds(roomId: string): { min: number; max: number; step: number } {
    const ps = this.deps
      .devices()
      .filter((d) => d.room === roomId && isHeating(d))
      .map((d) => profileFor(d))
      .filter((p): p is NonNullable<typeof p> => p !== null);
    if (!ps.length) return { min: 5, max: 28, step: 0.5 };
    return { min: Math.max(...ps.map((p) => p.setpoint.min)), max: Math.min(...ps.map((p) => p.setpoint.max)), step: 0.5 };
  }

  /**
   * Consigne de la pièce sans programme (null = plus de consigne : les têtes gardent la leur).
   * Une valeur remplace aussi la dérogation en cours : c'est la nouvelle température de la pièce.
   */
  setManualSetpoint(roomId: string, value: number | null) {
    if (!this.deps.rooms().some((r) => r.id === roomId)) throw Object.assign(new Error("Pièce inconnue"), { status: 404 });
    const h = this.room(roomId);
    let v: number | null = null;
    if (value !== null) {
      const b = this.setpointBounds(roomId);
      v = Math.round(value / b.step) * b.step;
      if (!Number.isFinite(v) || v < b.min - 1e-9 || v > b.max + 1e-9) throw Object.assign(new Error(`La consigne doit rester entre ${b.min.toLocaleString("fr-FR")} et ${b.max.toLocaleString("fr-FR")} °C`), { status: 400 });
    }
    this.saveRoom(roomId, { ...h, manualSetpoint: v, override: v !== null && !h.programId ? null : h.override, failedAt: null });
    void this.tick();
    return this.view(roomId);
  }

  /**
   * Consigne de départ d'une pièce sans programme dont on active la régulation par sonde : la
   * consigne actuelle de ses têtes (médiane de celles en chauffe), sinon Confort ; au pas de 0,5.
   * Une pièce que la sonde pilotait déjà reprend la consigne voulue d'alors (pas les 24 °C envoyés).
   */
  initialManualSetpoint(roomId: string): number {
    const b = this.setpointBounds(roomId);
    const pilot = this.calState(roomId).pilot;
    const heating = this.heaterStates(roomId)
      .filter((s) => s.known && !s.off && s.setpoint !== null && s.setpoint > FROST_LIKE_MAX)
      .map((s) => s.setpoint!)
      .sort((a, b) => a - b);
    const mid = heating.length ? (heating.length % 2 ? heating[(heating.length - 1) / 2]! : (heating[heating.length / 2 - 1]! + heating[heating.length / 2]!) / 2) : null;
    const raw = pilot?.wanted ?? mid ?? this.temps().comfort;
    return Math.min(b.max, Math.max(b.min, Math.round(raw / b.step) * b.step));
  }

  /** @param opts.maxMs durée maximale de la dérogation (les invités : 3 h au plus). */
  setOverride(roomId: string, input: unknown, opts: { maxMs?: number } = {}) {
    const o = OverrideInput.parse(input);
    const h = this.room(roomId);
    const now = this.now();
    const prog = h.programId ? this.program(h.programId) : null;
    const nextChange = prog ? programAt(prog, now)?.next?.at : undefined;
    let until = o.until === "next" ? (nextChange ?? now + 3 * 3600e3) : now + o.until * 60e3;
    if (opts.maxMs !== undefined) until = Math.min(until, now + opts.maxMs);
    this.saveRoom(roomId, { ...h, override: { preset: o.preset, setpoint: o.setpoint, until, at: now }, applied: null, failedAt: null });
    void this.tick();
    return this.view(roomId);
  }

  clearOverride(roomId: string) {
    this.saveRoom(roomId, { ...this.room(roomId), override: null, applied: null, failedAt: null });
    void this.tick();
    return this.view(roomId);
  }

  view(roomId: string) {
    const h = this.room(roomId);
    const prog = h.programId ? this.program(h.programId) : null;
    const target = this.targetForRoom(roomId);
    return {
      room: roomId,
      programId: h.programId,
      programName: prog?.name ?? null,
      followHouseMode: h.followHouseMode !== false,
      /** Consigne de la pièce sans programme (null : pas de consigne, les têtes gardent la leur). */
      manualSetpoint: typeof h.manualSetpoint === "number" ? h.manualSetpoint : null,
      override: h.override && h.override.until > this.now() ? h.override : null,
      target,
      applied: h.applied,
      lastError: h.lastError ?? null,
      calibration: this.calibrationView(roomId, target),
    };
  }

  overview() {
    const eff = this.effectiveMode();
    const mode = this.mode();
    // Préchauffage en cours : l'heure d'arrivée reste connue jusqu'à ce qu'elle soit passée.
    const arrivingAt = mode.mode === "home" && mode.comfortUntil && mode.comfortUntil - ARRIVAL_COMFORT_MS > this.now() ? mode.comfortUntil - ARRIVAL_COMFORT_MS : null;
    return {
      mode: { ...mode, effective: eff.mode, preheatAt: eff.preheatAt, arrivingAt },
      temps: this.temps(),
      labels: PRESET_LABELS,
      programs: this.programs(),
      rooms: this.deps.rooms().map((r) => ({ ...this.view(r.id), name: r.name, heaters: this.deps.devices().filter((d) => d.room === r.id && isHeating(d)).length })),
    };
  }

  /* ---------- Sonde de pièce ---------- */

  /** Réglage de la sonde d'une pièce (un ancien `correction: true` est la correction douce). */
  sensorSettings(roomId: string): SensorSettings {
    const stored = this.deps.store.setting<Record<string, Partial<SensorSettings>>>("heating.sensors", {})[roomId];
    return stored ? normalizeSensorSettings(stored) : { ...NO_SENSOR };
  }

  /** Choisit la sonde d'une pièce et ses options (régulation des têtes, écart toléré, fenêtre ouverte). */
  setSensor(roomId: string, input: unknown) {
    if (!this.deps.rooms().some((r) => r.id === roomId)) throw Object.assign(new Error("Pièce inconnue"), { status: 404 });
    const s = parseSensorSettings(input, this.sensorSettings(roomId));
    if (s.referenceSensor) {
      const ref = s.referenceSensor;
      if (!this.deps.devices().some((d) => d.id === ref.deviceId)) throw Object.assign(new Error("Appareil inconnu"), { status: 404 });
      if (!this.sensorCandidates(roomId).some((c) => c.deviceId === ref.deviceId && c.key === ref.key)) throw Object.assign(new Error("Cet appareil ne donne pas la température de la pièce"), { status: 400 });
    }
    this.deps.store.setSetting("heating.sensors", { ...this.deps.store.setting<Record<string, SensorSettings>>("heating.sensors", {}), [roomId]: s });
    // Régulation activée dans une pièce « Manuel » sans consigne : on fixe la consigne de la pièce
    // d'après ses têtes, sinon la sonde n'aurait rien à tenir.
    const h = this.room(roomId);
    if (s.referenceSensor && s.regulation !== "none" && !h.programId && typeof h.manualSetpoint !== "number") {
      const v = this.initialManualSetpoint(roomId);
      this.saveRoom(roomId, { ...h, manualSetpoint: v, failedAt: null });
      const name = this.deps.rooms().find((r) => r.id === roomId)?.name ?? roomId;
      this.logEvent(`${name} : consigne de la pièce fixée à ${degC(v, true)}`, "Régulation par sonde activée dans une pièce sans programme : NeoHome reprend la consigne actuelle des radiateurs et la tient avec la sonde. Change-la avec − / + dans la pièce.");
    }
    // Nouveau réglage : on repart de zéro (la nouvelle régulation s'applique tout de suite).
    const cal = this.calState(roomId);
    this.saveCal(roomId, { valves: {}, hyst: {}, pilot: cal.pilot ?? null, window: s.windowDetection && cal.window.phase !== "open" ? cal.window : WINDOW_IDLE, failure: s.referenceSensor ? cal.failure : FAILURE_IDLE });
    void this.tick();
    return this.view(roomId);
  }

  /** Températures qu'on peut prendre comme sonde : celles de la pièce d'abord. */
  sensorCandidates(roomId: string): SensorCandidate[] {
    const roomNames = new Map(this.deps.rooms().map((r) => [r.id, r.name]));
    const out: SensorCandidate[] = [];
    for (const d of this.deps.devices()) {
      // Une tête qui mesure sur le radiateur ne peut pas servir de référence.
      const p = profileFor(d);
      if (d.kind === "trv" && p && !p.externalSensor) continue;
      const ents = new Map(this.deps.store.entities(d.id).map((e) => [e.key, e]));
      for (const r of this.deps.store.readingsFor(d.id)) {
        if (typeof r.value !== "number" || !isTempKey(r.key, ents.get(r.key)?.unit)) continue;
        out.push({ deviceId: d.id, key: r.key, name: d.name, label: ents.get(r.key)?.label ?? "Température", room: d.room, roomName: roomNames.get(d.room) ?? d.room, value: r.value, at: r.time, here: d.room === roomId });
      }
    }
    return out.sort((a, b) => Number(b.here) - Number(a.here) || a.roomName.localeCompare(b.roomName, "fr") || a.name.localeCompare(b.name, "fr"));
  }

  /** Dernière température de la sonde de la pièce (affichage), ou null. */
  referenceReading(roomId: string): { value: number; at: number; deviceId: string; key: string } | null {
    const ref = this.sensorSettings(roomId).referenceSensor;
    if (!ref) return null;
    const r = this.deps.store.readingsFor(ref.deviceId).find((x) => x.key === ref.key);
    return r && typeof r.value === "number" ? { value: r.value, at: r.time, deviceId: ref.deviceId, key: ref.key } : null;
  }

  /** Consigne voulue quand les têtes sont réglées par la sonde (sinon null : la consigne des têtes fait foi). */
  wantedSetpoint(roomId: string): number | null {
    const s = this.sensorSettings(roomId);
    if (!s.referenceSensor || s.regulation === "none") return null;
    const t = this.targetForRoom(roomId);
    return t && !t.frost ? t.setpoint : null;
  }

  private calState(roomId: string): RoomCalibration {
    const c = this.deps.store.setting<Record<string, RoomCalibration>>("heating.calibration", {})[roomId];
    return c ? { valves: { ...c.valves }, hyst: { ...(c.hyst ?? {}) }, pilot: c.pilot ?? null, window: c.window ?? WINDOW_IDLE, failure: c.failure ?? FAILURE_IDLE } : { ...CAL_IDLE, valves: {}, hyst: {} };
  }
  private saveCal(roomId: string, c: RoomCalibration) {
    this.deps.store.setSetting("heating.calibration", { ...this.deps.store.setting<Record<string, RoomCalibration>>("heating.calibration", {}), [roomId]: c });
  }

  /** Mesures d'une lecture sur les 3 dernières heures (avec la valeur tenue au début). */
  private samples(deviceId: string, key: string, now: number): Sample[] {
    const since = now - 3 * 3600e3;
    const before = this.deps.store.lastPointBefore(deviceId, key, since);
    return [...(before ? [before] : []), ...this.deps.store.historyPoints(deviceId, key, since)].filter(([t]) => t <= now);
  }

  /** Dernier signe de vie d'un appareil (n'importe quelle lecture). */
  private seenAt(deviceId: string): number | null {
    const times = this.deps.store.readingsFor(deviceId).map((r) => r.time);
    return times.length ? Math.max(...times) : null;
  }

  /** Mesures de la pièce et des têtes, et la consigne qu'on enverrait à chaque tête pour `wanted`. */
  private calc(roomId: string, wanted: number | null, now: number, cal: RoomCalibration): RoomCalc {
    const settings = this.sensorSettings(roomId);
    const ref = settings.referenceSensor;
    const heaters = this.deps.devices().filter((d) => d.room === roomId && isHeating(d));
    let room: Measure | null = null;
    let roomIssue: string | null = null;
    let samples: Sample[] = [];
    if (ref) {
      if (!this.deps.devices().some((d) => d.id === ref.deviceId)) roomIssue = "la sonde a été retirée de la maison";
      else {
        samples = this.samples(ref.deviceId, ref.key, now);
        const m = measure(samples, now, { seenAt: this.seenAt(ref.deviceId), rules: { ...RULES, staleMs: RULES.probeStaleMs } });
        if (m.ok) room = m.m;
        else roomIssue = m.reason === "missing" ? "la sonde n'a encore rien mesuré" : `la sonde n'a rien envoyé depuis ${duration(now - m.at!)}`;
      }
    }
    const hysteresis = settings.regulation === "hysteresis";
    const valves = heaters.map((device): ValveCalc => {
      const p = profileFor(device);
      const skipped = p?.externalSensor ? "external" : device.kind !== "trv" ? "kind" : null;
      const corrigible = Boolean(ref && settings.regulation !== "none" && skipped === null && device.id !== ref.deviceId);
      let valve: Measure | null = null;
      let issue: string | null = null;
      if (ref && skipped === null) {
        const m = measure(this.samples(device.id, "temperature", now), now, { seenAt: this.seenAt(device.id) });
        if (m.ok) valve = m.m;
        else if (!hysteresis) issue = m.reason === "missing" ? "la tête n'a pas encore donné sa température" : `la tête n'a rien envoyé depuis ${duration(now - m.at!)}`;
      }
      if (!issue && roomIssue) issue = roomIssue;
      const offset = room && valve ? offsetOf(valve.value, room.value) : null;
      if (!corrigible || wanted === null) return { device, corrigible, skipped, valve, offset, desired: wanted, decision: null, hyst: null, issue: corrigible ? issue : null };
      // Tout ou rien : seule la pièce compte (la mesure de la tête ne sert pas).
      if (hysteresis) {
        if (!room || !p) return { device, corrigible, skipped, valve, offset, desired: wanted, decision: null, hyst: null, issue: issue ?? "modèle de tête inconnu" };
        const hyst = hysteresisStep(room.last, wanted, settings.hysteresis, cal.hyst?.[device.id] ?? null, now);
        return { device, corrigible, skipped, valve, offset, desired: hysteresisSetpoint(hyst.state, wanted, p.setpoint), decision: null, hyst, issue: null };
      }
      const desired = offset !== null && p ? correctedSetpoint(wanted, offset, p.setpoint) : wanted;
      return { device, corrigible, skipped, valve, offset, desired, decision: nextSetpoint(desired, wanted, cal.valves[device.id] ?? null, now), hyst: null, issue: offset === null ? issue : null };
    });
    return { settings, room, roomIssue, samples, valves };
  }

  private calibrationView(roomId: string, target: Target | null) {
    const now = this.now();
    const cal = this.calState(roomId);
    const wanted = target && !target.frost ? target.setpoint : null;
    const c = this.calc(roomId, wanted, now, cal);
    const ref = c.settings.referenceSensor;
    const dev = ref ? this.deps.devices().find((d) => d.id === ref.deviceId) : undefined;
    const applied = this.room(roomId).applied;
    const label = ref && dev ? (this.deps.store.entities(dev.id).find((e) => e.key === ref.key)?.label ?? "Température") : null;
    const hystOn = c.settings.regulation === "hysteresis";
    return {
      sensor: ref ? { ...ref, name: dev?.name ?? ref.deviceId, label } : null,
      /** Les têtes sont réglées par la sonde (gardé pour l'app iPhone : regulation ≠ « none »). */
      correction: c.settings.correction,
      regulation: c.settings.regulation,
      /** Écart toléré du tout ou rien (°C) et ses bornes pour la consigne voulue. */
      hysteresis: c.settings.hysteresis,
      band: hystOn && wanted !== null ? hysteresisBand(wanted, c.settings.hysteresis) : null,
      windowDetection: c.settings.windowDetection,
      room: c.room,
      wanted,
      valves: c.valves.map((v) => {
        const mem = cal.hyst?.[v.device.id];
        const state: ValveHeat | null = v.hyst ? (mem && mem.wanted === wanted ? mem.state : v.hyst.state) : null;
        return {
          deviceId: v.device.id,
          name: v.device.name,
          corrected: v.corrigible,
          skipped: v.skipped,
          temperature: v.valve?.value ?? null,
          temperatureAt: v.valve?.at ?? null,
          offset: v.offset,
          /** Consigne qu'on enverrait maintenant (après le frein). */
          next: v.decision?.sent ?? v.desired,
          /** Dernière consigne envoyée par le planning. */
          sent: applied?.setpoints?.[v.device.id] ?? cal.valves[v.device.id]?.sent ?? null,
          lastCorrectionAt: cal.valves[v.device.id]?.at ?? null,
          /** Tout ou rien : radiateur ouvert ou fermé par la sonde (null si la tête n'est pas pilotée ainsi). */
          state,
          open: state === "open",
          closed: state === "closed",
          /** Dernière bascule ouvert / fermé. */
          lastSwitchAt: v.hyst ? (mem?.at ?? null) : null,
          issue: v.issue,
        };
      }),
      window: cal.window.phase === "idle" ? null : cal.window,
      failure: cal.failure,
      /** La correction ne peut pas s'appliquer pour l'instant (consigne normale envoyée). */
      fallback: c.settings.correction ? (c.roomIssue ?? c.valves.find((v) => v.corrigible && v.issue)?.issue ?? null) : null,
    };
  }

  /** Fil d'activité du chauffage (fenêtres ouvertes…). */
  private logEvent(title: string, why: string) {
    const log = this.deps.store.setting<Array<{ at: number; title: string; why: string }>>("heating.events", []);
    this.deps.store.setSetting("heating.events", [{ at: this.now(), title, why }, ...log].slice(0, 100));
  }

  private onWindow(roomName: string, e: WindowEvent) {
    if (e.type === "open") {
      this.logEvent(`${roomName} : fenêtre ouverte ?`, `La température est tombée de ${degC(e.from)} à ${degC(e.to)} en ${e.minutes} min : chauffage en pause ${Math.round(RULES.window.pauseMs / 60e3)} min, il reprend tout seul.`);
      this.deps.log?.("info", `Fenêtre ouverte ? ${roomName} : ${e.from} → ${e.to} °C en ${e.minutes} min`);
    } else if (e.type === "resume") {
      this.logEvent(`${roomName} : le chauffage reprend`, "Fin de la pause après la fenêtre ouverte.");
    }
  }

  /** Historique d'une lecture depuis `from`, avec la valeur tenue juste avant. */
  private series(deviceId: string, key: string, from: number, now: number): Sample[] {
    const before = this.deps.store.lastPointBefore(deviceId, key, from);
    return [...(before ? [before] : []), ...this.deps.store.historyPoints(deviceId, key, from)].filter(([t]) => t <= now);
  }

  /** Température de la pièce : sa sonde, sinon un capteur de la pièce, sinon la mesure d'une tête. */
  private roomTemperatureSource(roomId: string, heaters: Device[]): { deviceId: string; key: string } | null {
    const ref = this.sensorSettings(roomId).referenceSensor;
    if (ref && this.deps.devices().some((d) => d.id === ref.deviceId)) return ref;
    const here = this.sensorCandidates(roomId).find((c) => c.here);
    if (here) return { deviceId: here.deviceId, key: here.key };
    const h = heaters.find((d) => this.deps.store.readingsFor(d.id).some((r) => r.key === "temperature" && typeof r.value === "number"));
    return h ? { deviceId: h.id, key: "temperature" } : null;
  }

  /**
   * « Vanne qui ne ferme pas » : têtes en hors-gel, mais la pièce monte la nuit pendant que le
   * brûleur tourne (voir stuckValveCheck). Une alerte par pièce et par 24 h.
   */
  private checkStuckValve(roomId: string, roomName: string, heaters: Device[], now: number, pilotedWanted: number | null = null) {
    try {
      const states = heaters.map((d) => valveState(this.deps.store.readingsFor(d.id)));
      if (!states.length || !states.every(isFrostLike)) return;
      const from = now - STUCK.windowMs;
      const frostThroughout = heaters.every((d) => frostLikeThroughout(this.series(d.id, "mode", from, now), this.series(d.id, "setpoint", from, now), from, now));
      if (!frostThroughout) return;
      const src = this.roomTemperatureSource(roomId, heaters);
      if (!src) return;
      const samples = this.samples(src.deviceId, src.key, now);
      const m = measure(samples, now, { seenAt: this.seenAt(src.deviceId) });
      const temps = this.temps();
      // Ce qui est demandé : la consigne, ou en mode arrêt le hors-gel du modèle (Fibaro : 10 °C au plus bas).
      // Pièce en tout ou rien : la consigne voulue (un radiateur fermé par la sonde n'est pas un hors-gel).
      const requested = stuckRequested(
        heaters.map((d, i) => ({ state: states[i]!, frostMin: profileFor(d)?.setpoint.min ?? temps.frost })),
        temps.frost,
        pilotedWanted,
      );
      const burner = this.deps.store.readingsFor("boiler").some((r) => r.key === "burnerOn") ? this.series("boiler", "burnerOn", from, now) : null;
      const memo = this.deps.store.setting<Record<string, number>>("heating.stuckValve", {});
      const alert = stuckValveCheck({ now, temperature: m.ok ? m.m.value : null, before: valueAt(samples, from), requested, frostThroughout, burner, lastAlertAt: memo[roomId] ?? null });
      if (!alert) return;
      this.deps.store.setSetting("heating.stuckValve", { ...memo, [roomId]: now });
      void Promise.resolve(this.deps.notify?.({ at: now, title: `${roomName} : vanne qui ne ferme pas ?`, message: stuckValveMessage(roomName, alert, pilotedWanted !== null), source: "chauffage", level: "warning", url: `/#/pieces/${roomId}` })).catch(() => {});
      this.deps.log?.("warn", `Chauffage : ${roomName} chauffe en hors-gel (${alert.temperature.toFixed(1)} °C pour ${alert.requested} °C, +${alert.rise.toFixed(1)} °C en 2 h)`);
    } catch (err) {
      this.deps.log?.("warn", `Chauffage : surveillance des vannes de ${roomName} impossible (${(err as Error).message})`);
    }
  }

  /**
   * Sonde muette alors qu'elle pilote la pièce : une alerte par épisode (les têtes repassent à la
   * consigne normale en attendant), puis une note quand elle revient.
   */
  private watchSilentSensor(roomId: string, roomName: string, issue: string | null, now: number) {
    const memo = this.deps.store.setting<Record<string, number>>("heating.sensorSilent", {});
    const silent = issue !== null && /rien envoyé|retirée/.test(issue);
    const notify = (title: string, message: string, level: "info" | "warning") =>
      void Promise.resolve(this.deps.notify?.({ at: now, title, message, source: "chauffage", level, url: `/#/pieces/${roomId}` })).catch(() => {});
    if (silent && memo[roomId] === undefined) {
      this.deps.store.setSetting("heating.sensorSilent", { ...memo, [roomId]: now });
      notify(
        `${roomName} : la sonde ne répond plus`,
        `${issue!.charAt(0).toUpperCase()}${issue!.slice(1)}. En attendant, les radiateurs reçoivent la consigne normale (sans régulation par la sonde). Si plusieurs sondes Zigbee se taisent en même temps, regarde Zigbee2MQTT et la clé Sonoff.`,
        "warning",
      );
      this.deps.log?.("warn", `Chauffage : ${roomName}, sonde muette (${issue})`);
    } else if (!silent && memo[roomId] !== undefined) {
      const { [roomId]: _gone, ...rest } = memo;
      this.deps.store.setSetting("heating.sensorSilent", rest);
      if (issue === null) notify(`${roomName} : la sonde est de retour`, "La régulation par la sonde reprend.", "info");
    }
  }

  /**
   * Plus de consigne pour la pièce (ni programme, ni dérogation) alors que la sonde pilotait ses
   * têtes en tout ou rien : on leur rend la main à la dernière consigne voulue, pour ne pas
   * laisser un radiateur bloqué à 24 °C (ou à 8 °C).
   */
  private async handBack(roomId: string, h: RoomHeating, heaters: Device[], now: number) {
    const pilot = this.calState(roomId).pilot;
    if (!pilot) return;
    if (h.failedAt && now - h.failedAt < 10 * 60e3) return;
    // En Absent, on ne remonte jamais au-dessus d'Éco.
    const base = this.effectiveMode(now).mode === "away" ? Math.min(pilot.wanted, this.temps().eco) : pilot.wanted;
    const plan: PlanItem[] = heaters.filter((d) => pilot.devices.includes(d.id)).map((device) => ({ device, mode: "heat", setpoint: base }));
    try {
      const failed = plan.length ? (await this.deps.apply(plan, `fin de régulation par sonde · ${base}`)).failed : [];
      const ok = failed.length === 0;
      this.saveRoom(roomId, { ...this.room(roomId), applied: ok ? { key: `manual:${base}`, at: now } : h.applied, failedAt: ok ? null : now, lastError: ok ? null : failed.map((f) => `${f.name} : ${f.error}`).join(" · ") });
      if (ok) this.saveCal(roomId, { ...this.calState(roomId), hyst: {}, pilot: null });
      this.deps.log?.(ok ? "info" : "warn", `Planning ${roomId} → fin de la régulation par sonde, têtes à ${base} °C${ok ? "" : ` (échec : ${failed.length})`}`);
    } catch (err) {
      this.saveRoom(roomId, { ...this.room(roomId), failedAt: now, lastError: (err as Error).message });
    }
  }

  start() {
    this.migrateFollowHouseMode();
    void this.tick();
    this.timer = setInterval(() => void this.tick(), 60_000);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  /** Applique, pièce par pièce, le réglage voulu s'il a changé depuis le dernier envoi. */
  async tick(): Promise<void> {
    if (this.busy || !this.deps.enabled()) return;
    this.busy = true;
    try {
      const now = this.now();
      this.effectiveMode(now);
      // Têtes muettes au démarrage : la reprise « suit les modes » réessaie jusqu'à les connaître.
      if (!this.deps.store.setting<{ followHouseMode?: { doneAt: number | null } }>("heating.migrations", {}).followHouseMode?.doneAt) this.migrateFollowHouseMode(now);
      const heated = new Set(this.deps.devices().filter(isHeating).map((d) => d.room));
      for (const roomId of heated) {
        const held = new Set(this.deps.held?.() ?? []);
        let h = this.room(roomId);
        if (h.override && h.override.until <= now) {
          h = { ...h, override: null };
          this.saveRoom(roomId, h);
        }
        const prog = h.programId ? this.program(h.programId) : null;
        const target = this.targetForRoom(roomId, now);
        const heaters = this.deps.devices().filter((d) => d.room === roomId && isHeating(d));
        if (!heaters.length) continue;
        const roomName = this.deps.rooms().find((r) => r.id === roomId)?.name ?? roomId;

        // Sonde de la pièce : fenêtre ouverte, panne de chauffe, consignes corrigées.
        const wanted = target && !target.frost ? target.setpoint : null;
        const cal = this.calState(roomId);
        const calBefore = JSON.stringify(cal);
        const c = this.calc(roomId, wanted, now, cal);
        const ref = c.settings.referenceSensor;
        if (ref && c.settings.windowDetection) {
          const r = windowStep(cal.window, c.room ? c.samples : [], now, wanted !== null);
          cal.window = r.state;
          if (r.event) this.onWindow(roomName, r.event);
        } else cal.window = WINDOW_IDLE;
        if (ref) {
          const r = failureStep(cal.failure, c.room?.value ?? null, cal.window.phase === "idle" ? wanted : null, c.samples, now);
          cal.failure = r.state;
          if (r.alert) {
            void Promise.resolve(this.deps.notify?.({ at: now, title: `${roomName} : ne chauffe pas`, message: failureMessage(roomName, r.alert), source: "chauffage", level: "warning", url: `/#/pieces/${roomId}` })).catch(() => {});
            this.deps.log?.("warn", `Chauffage : ${roomName} ne chauffe pas (${r.alert.temperature} °C pour ${r.alert.wanted} °C)`);
          }
        } else cal.failure = FAILURE_IDLE;
        this.watchSilentSensor(roomId, roomName, ref && c.settings.correction ? c.roomIssue : null, now);
        // Tout ou rien en pause (hors-gel, fenêtre ouverte, sonde muette, réglage changé) : on oublie
        // l'état des têtes ; à la reprise, elles repartent tout de suite selon la pièce.
        const hystActive = c.valves.some((v) => v.hyst) && cal.window.phase !== "open" && target !== null && !target.frost;
        if (!hystActive) cal.hyst = {};
        if (JSON.stringify(cal) !== calBefore) this.saveCal(roomId, cal);
        // Une tête forcée ouverte chauffe sa pièce exprès : ce n'est pas une vanne bloquée.
        if (!heaters.some((d) => held.has(d.id))) this.checkStuckValve(roomId, roomName, heaters, now, hystActive ? wanted : null);
        if (!target) {
          if (cal.pilot) await this.handBack(roomId, h, heaters, now);
          continue;
        }

        const label = target.preset ? PRESET_LABELS[target.preset] : `${target.setpoint} °C`;
        const baseOrigin =
          target.source === "override"
            ? `dérogation ${label}`
            : target.source === "mode"
              ? `mode ${MODE_LABELS[this.mode().mode]} · ${label}`
              : target.source === "arrival"
                ? `arrivée prévue · ${label}`
                : target.source === "manual"
                  ? `consigne de la pièce · ${target.setpoint}`
                  : `planning ${prog?.name ?? ""} · ${label}`;

        let key: string;
        let items: Array<{ item: PlanItem; origin: string }>;
        let setpoints: Record<string, number> | undefined;
        const memory: Record<string, ValveMemory> = {};
        const hystMemory: Record<string, HystMemory> = {};
        const states: Record<string, ValveHeat> = {};
        if (cal.window.phase === "open") {
          key = "window";
          const why = `fenêtre ouverte · ${roomName}${cal.window.from !== undefined && cal.window.to !== undefined ? ` : ${degC(cal.window.from)} → ${degC(cal.window.to)}` : ""}`;
          items = heaters.map((device) => ({ item: { device, frost: true }, origin: why }));
        } else if (target.frost) {
          key = "frost";
          items = heaters.map((device) => ({ item: { device, frost: true }, origin: baseOrigin }));
        } else {
          const base = target.setpoint;
          const origin0 = h.applied?.key === "window" ? `${baseOrigin} | reprise après la fenêtre ouverte` : baseOrigin;
          const wasPiloted = HYST_KEY.test(h.applied?.key ?? "");
          setpoints = {};
          items = [];
          for (const v of c.valves) {
            // Absent, pièce sans programme : une tête déjà en hors-gel ou assez basse n'est pas touchée.
            if (target.lowerOnly && !isAbove(valveState(this.deps.store.readingsFor(v.device.id)), base)) continue;
            // Tout ou rien : ouvert (voulue + 4 °C) ou fermé (8 °C), un seul ordre par bascule.
            if (v.hyst && c.room && v.desired !== null) {
              const sp = v.desired;
              setpoints[v.device.id] = sp;
              states[v.device.id] = v.hyst.state;
              if (v.hyst.switched) hystMemory[v.device.id] = { state: v.hyst.state, wanted: base, at: now };
              // La tête est déjà en chauffe : la consigne suffit (une seule commande, piles ménagées).
              const heatMode = isHeatMode(this.deps.store.readingsFor(v.device.id).find((r) => r.key === "mode")?.value);
              items.push({ item: { device: v.device, ...(heatMode ? {} : { mode: "heat" as const }), setpoint: sp }, origin: `${origin0} | ${hysteresisWhy(c.room.last, base, c.settings.hysteresis, v.hyst.state)}` });
              continue;
            }
            const sp = v.decision ? v.decision.sent : base;
            setpoints[v.device.id] = sp;
            if (v.decision && v.decision.reason !== "hold") memory[v.device.id] = { sent: sp, base, at: now };
            let origin = origin0;
            const without = c.settings.regulation === "hysteresis" ? "sans régulation par sonde" : "sans correction";
            if (v.corrigible && sp !== base && c.room && v.valve) origin = `${origin0} | correction par sonde : pièce ${degC(c.room.value)}, tête ${degC(v.valve.value)}, pour ${degC(base, true)} voulus`;
            else if (v.corrigible && v.issue) origin = `${origin0} | ${without} : ${v.issue}`;
            else if (wasPiloted && !v.corrigible && v.skipped === null) origin = `${origin0} | régulation par sonde arrêtée : la tête se règle seule`;
            items.push({ item: { device: v.device, mode: "heat", setpoint: sp }, origin });
          }
          const ids = Object.keys(setpoints).sort();
          key = ids.every((id) => setpoints![id] === base && !states[id]) ? `heat:${base}` : `heat:${base}|${ids.map((id) => `${id}=${states[id] ? `${states[id]}:` : ""}${setpoints![id]}`).join(",")}`;
        }
        if (h.applied?.key === key) {
          // Rien à envoyer : les têtes sont déjà dans cet état (on note seulement l'état choisi).
          if (Object.keys(hystMemory).length) {
            const cur = this.calState(roomId);
            this.saveCal(roomId, { ...cur, hyst: { ...cur.hyst, ...hystMemory } });
          }
          continue;
        }
        if (h.failedAt && now - h.failedAt < 10 * 60e3) continue;

        // Même consigne voulue : seules les têtes dont la consigne change sont réveillées.
        const prev = h.applied?.setpoints && h.applied.key.split("|")[0] === key.split("|")[0] ? h.applied.setpoints : null;
        let toSend = prev ? items.filter((i) => prev[i.item.device.id] !== i.item.setpoint) : items;
        // Consigne de la pièce (Manuel) : une tête qui est déjà à cette consigne, en chauffe, n'est pas réveillée.
        if (target.source === "manual") {
          toSend = toSend.filter((i) => {
            if (i.item.frost || i.item.setpoint === undefined) return true;
            const rd = this.deps.store.readingsFor(i.item.device.id);
            const st = valveState(rd);
            const mode = rd.find((r) => r.key === "mode")?.value;
            return !(st.setpoint === i.item.setpoint && !st.off && (mode === undefined || isHeatMode(mode)));
          });
        }
        // Têtes tenues par la règle de décharge : elle leur rendra ce réglage elle-même.
        toSend = toSend.filter((i) => !held.has(i.item.device.id));
        // Un envoi par origine (le fil d'activité dit pourquoi chaque tête a reçu sa consigne).
        const groups: Array<{ origin: string; plan: PlanItem[] }> = [];
        for (const i of toSend) {
          const g = groups.find((x) => x.origin === i.origin);
          if (g) g.plan.push(i.item);
          else groups.push({ origin: i.origin, plan: [i.item] });
        }
        const what = key === "window" ? "fenêtre ouverte, hors-gel" : label;
        try {
          const failed: Array<{ name: string; error: string }> = [];
          for (const g of groups) failed.push(...(await this.deps.apply(g.plan, g.origin)).failed);
          const ok = failed.length === 0;
          // Repartir de l'état en base : un réglage changé pendant l'envoi (programme, « suit les modes »…) n'est pas écrasé.
          this.saveRoom(roomId, { ...this.room(roomId), applied: ok ? { key, at: now, ...(setpoints ? { setpoints } : {}) } : h.applied, failedAt: ok ? null : now, lastError: ok ? null : failed.map((f) => `${f.name} : ${f.error}`).join(" · ") });
          if (ok) {
            const cur = this.calState(roomId);
            // Têtes pilotées en tout ou rien : à qui rendre la main si la pièce perd sa consigne.
            const piloted = Object.keys(states);
            const pilot = piloted.length ? { wanted: target.setpoint, devices: piloted } : key === "window" ? (cur.pilot ?? null) : null;
            const next = { ...cur, valves: { ...cur.valves, ...memory }, hyst: { ...cur.hyst, ...hystMemory }, pilot };
            if (JSON.stringify(next) !== JSON.stringify(cur)) this.saveCal(roomId, next);
          }
          const detail = Object.keys(states).length
            ? ` (sonde : ${Object.entries(states).map(([id, st]) => `${heaters.find((d) => d.id === id)?.name ?? id} ${st === "open" ? "ouvert" : "fermé"}`).join(", ")})`
            : setpoints && key.includes("|")
              ? ` (corrigé : ${Object.values(setpoints).join(" / ")} °C)`
              : "";
          this.deps.log?.(ok ? "info" : "warn", `Planning ${roomId} → ${what}${detail}${ok ? "" : ` (échec : ${failed.length})`}`);
        } catch (err) {
          this.saveRoom(roomId, { ...this.room(roomId), failedAt: now, lastError: (err as Error).message });
          this.deps.log?.("warn", `Planning ${roomId} : ${(err as Error).message}`);
        }
      }
    } finally {
      this.busy = false;
    }
  }
}
