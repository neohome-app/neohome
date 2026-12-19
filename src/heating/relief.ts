import { z } from "zod";
import { houseTz } from "../tz.js";
import type { Notification } from "../automation/engine.js";
import type { PlanItem } from "../automation/scenes.js";
import { TRV_SETPOINT } from "../commands/types.js";
import type { Device } from "../devices.js";
import type { Room } from "../registry/repo.js";
import type { Store } from "../store/db.js";
import { isFrostLike, valveState } from "./valveWatch.js";

/**
 * Radiateur de décharge : tant que la chaudière est sous tension, le circulateur doit toujours
 * trouver une vanne ouverte. Quand toutes les têtes sont fermées, NeoHome en ouvre une — celle
 * que l'utilisateur a désignée, ou une autre si elle ne peut pas jouer son rôle (pile à plat,
 * tête muette). Si aucune ne confirme son ouverture, la prise de la chaudière est coupée.
 *
 * `reliefStep` est pur (pas de base, pas d'horloge) ; `ReliefGuard` l'applique chaque minute.
 */

/** Toutes les vannes fermées depuis ce délai : on ouvre la décharge. */
export const HOLD_MS = 2 * 60e3;
/** Délai laissé à une tête pour confirmer qu'elle s'est ouverte. */
export const CONFIRM_MS = 10 * 60e3;
/** Sans nouvelle d'une tête depuis ce délai, on ne sait plus dans quel état elle est. */
export const SILENT_MS = 3 * 3600e3;
/** Pile à ce niveau ou en dessous : la tête n'est plus sollicitée. */
export const BATTERY_MIN = 10;
/** Pile remontée à ce niveau : la tête reprend son rôle. */
export const BATTERY_BACK = 15;
/** Ouverture de vanne, en %, au-dessus de laquelle l'eau passe. */
export const OPEN_PERCENT = 2;
/** Une autre vanne ouverte depuis ce délai : la décharge se referme (évite d'ouvrir et fermer sans arrêt). */
export const RELEASE_MS = 5 * 60e3;
/** Après un échec complet, nouvel essai des têtes au bout de ce délai. */
export const RETRY_MS = 30 * 60e3;

export const ReliefInput = z.object({ deviceId: z.string().min(1).nullable() });

export type Opening = "open" | "closed" | "unknown";

export interface ReliefHead {
  id: string;
  name: string;
  /** Peut servir de décharge (tête thermostatique, pas un thermostat mural). */
  candidate: boolean;
  opening: Opening;
  /** A donné des nouvelles récemment. */
  responsive: boolean;
  battery: number | null;
  setpoint: number | null;
  /** En hors-gel (arrêt, ou consigne de 10 °C ou moins). */
  frost: boolean;
  /** Consigne la plus haute acceptée : c'est elle qui ouvre la vanne en grand. */
  max: number;
}

export interface ReliefState {
  phase: "idle" | "opening" | "open" | "blocked";
  /** Tête forcée ouverte en ce moment. */
  deviceId: string | null;
  /** Début de la phase en cours. */
  since: number | null;
  /** Toutes les vannes sont fermées depuis… */
  closedSince: number | null;
  /** Décharge ouverte : une autre vanne est ouverte depuis… */
  openSince: number | null;
  /** Têtes essayées sans succès pendant cet épisode. */
  tried: string[];
  /** Réglage de la tête forcée avant qu'on y touche. */
  prev: { setpoint: number | null; frost: boolean } | null;
  /** Tête désignée laissée en hors-gel parce que sa pile est presque vide. */
  parked: string | null;
  /** Dernière coupure de la chaudière par cette règle. */
  cutAt: number | null;
  /** Dernier avertissement « la tête désignée n'a pas répondu ». */
  warnedAt: number | null;
}

export const RELIEF_IDLE: ReliefState = { phase: "idle", deviceId: null, since: null, closedSince: null, openSince: null, tried: [], prev: null, parked: null, cutAt: null, warnedAt: null };

export type ReliefAction =
  | { type: "open"; deviceId: string; setpoint: number }
  | { type: "restore"; deviceId: string; prev: ReliefState["prev"] }
  | { type: "park"; deviceId: string }
  | { type: "unpark"; deviceId: string }
  | { type: "cut" }
  | { type: "notify"; level: Notification["level"]; title: string; message: string };

type Reading = { key: string; value: unknown; time: number };

/** Ouverture d'une tête d'après ses dernières lectures : la vanne si elle la dit, sinon consigne contre température. */
export function headOpening(readings: Reading[], now: number): { opening: Opening; responsive: boolean } {
  const last = Math.max(0, ...readings.map((r) => r.time));
  const responsive = last > 0 && now - last <= SILENT_MS;
  if (!responsive) return { opening: "unknown", responsive };
  const num = (key: string) => {
    const v = readings.find((r) => r.key === key)?.value;
    return typeof v === "number" && Number.isFinite(v) ? v : null;
  };
  const valve = num("valvePosition");
  if (valve !== null) return { opening: valve > OPEN_PERCENT ? "open" : "closed", responsive };
  const st = valveState(readings);
  if (!st.known) return { opening: "unknown", responsive };
  if (st.off) return { opening: "closed", responsive };
  const t = num("temperature");
  if (st.setpoint === null || t === null) return { opening: "unknown", responsive };
  return { opening: st.setpoint > t + 0.3 ? "open" : "closed", responsive };
}

const batteryOk = (h: ReliefHead) => h.battery === null || h.battery > BATTERY_MIN;

/** Tête à ouvrir : la désignée si elle peut, sinon celle qui a la meilleure pile. */
export function pickRelief(heads: ReliefHead[], configured: string, state: ReliefState): ReliefHead | null {
  const usable = heads.filter((h) => h.candidate && h.responsive && batteryOk(h) && h.id !== state.parked && !state.tried.includes(h.id));
  return usable.find((h) => h.id === configured) ?? [...usable].sort((a, b) => (b.battery ?? 50) - (a.battery ?? 50))[0] ?? null;
}

/** La tête forcée a-t-elle pris son ordre ? (vanne ouverte, ou consigne haute relue) */
const confirmed = (h: ReliefHead | undefined) => Boolean(h && h.responsive && (h.opening === "open" || (h.setpoint !== null && h.setpoint >= h.max - 0.25)));

export interface ReliefStepInput {
  now: number;
  /** Tête désignée par l'utilisateur (null : règle inactive). */
  configured: string | null;
  /** La prise de la chaudière est allumée (null : on ne sait pas). */
  boilerOn: boolean | null;
  heads: ReliefHead[];
  state: ReliefState;
}

export function reliefStep({ now, configured, boilerOn, heads, state }: ReliefStepInput): { state: ReliefState; actions: ReliefAction[] } {
  const s: ReliefState = { ...state, tried: [...state.tried] };
  const actions: ReliefAction[] = [];
  const release = () => {
    if (s.deviceId) actions.push({ type: "restore", deviceId: s.deviceId, prev: s.prev });
    s.deviceId = null;
    s.prev = null;
  };
  const idle = () => {
    release();
    s.phase = "idle";
    s.since = null;
    s.closedSince = null;
    s.openSince = null;
    s.tried = [];
  };

  // Pile de la tête désignée : presque vide, elle reste en hors-gel et passe la main.
  const cfg = configured ? heads.find((h) => h.id === configured) : undefined;
  if (s.parked && (s.parked !== configured || !cfg || (cfg.battery !== null && cfg.battery >= BATTERY_BACK))) {
    actions.push({ type: "unpark", deviceId: s.parked });
    s.parked = null;
  }
  if (cfg && cfg.battery !== null && cfg.battery <= BATTERY_MIN && s.parked !== cfg.id) {
    if (s.deviceId === cfg.id) {
      s.deviceId = null;
      s.prev = null;
      s.phase = "idle";
      s.since = null;
    }
    actions.push({ type: "park", deviceId: cfg.id });
    s.parked = cfg.id;
    actions.push({ type: "notify", level: "warning", title: `Pile presque vide : ${cfg.name} (${Math.round(cfg.battery)} %)`, message: `${cfg.name} reste en hors-gel pour ménager sa pile. Une autre tête prend le relais pour garder un passage d'eau quand la chaudière tourne.` });
  }

  // Règle inactive : aucune tête désignée, ou chaudière coupée (le circulateur ne tourne pas).
  if (!configured || boilerOn !== true) {
    idle();
    return { state: s, actions };
  }

  // Une vanne est ouverte ailleurs : l'eau passe. La décharge ne se referme que si ça dure.
  if (heads.some((h) => h.id !== s.deviceId && h.opening === "open")) {
    if (s.deviceId) {
      s.openSince ??= now;
      if (now - s.openSince < RELEASE_MS) return { state: s, actions };
    }
    idle();
    return { state: s, actions };
  }
  s.openSince = null;

  const open = (h: ReliefHead) => {
    actions.push({ type: "open", deviceId: h.id, setpoint: h.max });
    s.phase = "opening";
    s.deviceId = h.id;
    s.since = now;
    s.prev = { setpoint: h.setpoint, frost: h.frost };
  };
  /** Plus aucune tête à essayer : on coupe la chaudière si l'on est sûr que tout est fermé. */
  const lastResort = () => {
    const first = s.phase !== "blocked";
    s.phase = "blocked";
    if (first) s.since = now;
    const sure = heads.every((h) => h.opening === "closed" || s.tried.includes(h.id) || h.id === s.parked);
    if (sure && (s.cutAt === null || now - s.cutAt >= RETRY_MS)) {
      s.cutAt = now;
      actions.push({ type: "cut" });
      actions.push({ type: "notify", level: "alert", title: "Chaudière coupée par sécurité", message: "Toutes les vannes sont fermées et aucune tête n'a confirmé son ouverture : la prise de la chaudière est coupée pour protéger le circulateur. Elle se rallume si une pièce refroidit ou s'il gèle dehors." });
    } else if (first && !sure) {
      actions.push({ type: "notify", level: "warning", title: "Passage d'eau non vérifié", message: "Aucune tête n'a confirmé son ouverture, et certaines ne donnent plus de nouvelles : impossible de savoir si le circulateur trouve une vanne ouverte." });
    }
  };
  const next = () => {
    const h = pickRelief(heads, configured, s);
    if (h) open(h);
    else lastResort();
  };

  if (s.phase === "idle") {
    s.closedSince ??= now;
    if (now - s.closedSince >= HOLD_MS) next();
    return { state: s, actions };
  }

  if (s.phase === "blocked") {
    // Nouvel essai de toutes les têtes de temps en temps ; d'ici là, on recoupe si tout est sûr.
    if (now - (s.since ?? now) >= RETRY_MS) {
      s.tried = [];
      s.since = null;
      s.phase = "idle";
      next();
    } else lastResort();
    return { state: s, actions };
  }

  const active = heads.find((h) => h.id === s.deviceId);
  if (confirmed(active)) {
    if (s.phase === "opening") {
      s.phase = "open";
      s.since = now;
    }
    return { state: s, actions };
  }
  if (s.phase === "open" && active) {
    // Elle s'est refermée (consigne changée à la main, planning) : on redonne l'ordre.
    actions.push({ type: "open", deviceId: active.id, setpoint: active.max });
    s.phase = "opening";
    s.since = now;
    return { state: s, actions };
  }
  if (now - (s.since ?? now) < CONFIRM_MS) return { state: s, actions };

  // Pas de confirmation dans les temps : on la relâche et on essaie la suivante.
  const failed = s.deviceId!;
  if (failed === configured && (s.warnedAt === null || now - s.warnedAt >= 6 * 3600e3)) {
    s.warnedAt = now;
    actions.push({ type: "notify", level: "warning", title: `${active?.name ?? "La tête de décharge"} ne répond pas`, message: "Elle n'a pas confirmé son ouverture alors que toutes les autres vannes sont fermées. Une autre tête prend le relais." });
  }
  release();
  s.tried.push(failed);
  next();
  return { state: s, actions };
}

/* ---------- Service ---------- */

export interface ReliefDeps {
  store: Store;
  devices: () => Device[];
  rooms: () => Room[];
  /** Prise de la chaudière (aucune : la règle ne fait rien). */
  boilerPlug: () => Device | undefined;
  apply: (plan: PlanItem[], origin: string) => Promise<{ applied: unknown[]; skipped: Array<{ reason: string }>; failed: Array<{ name: string; error: string }> }>;
  /** Réglage que le planning veut pour cette tête (null : la pièce n'a ni programme ni consigne). */
  planFor: (deviceId: string) => PlanItem | null;
  /** Le pilotage peut-il envoyer des ordres ? */
  enabled: () => boolean;
  now?: () => number;
  log?: (level: "info" | "warn", msg: string) => void;
  notify?: (n: Notification) => void | Promise<void>;
}

const isHeating = (d: Device) => d.kind === "trv" || d.kind === "thermostat";

export class ReliefGuard {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(private readonly deps: ReliefDeps) {}

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /** Tête désignée (null : règle inactive). */
  configured(): string | null {
    const id = this.deps.store.setting<{ deviceId: string | null }>("heating.relief", { deviceId: null }).deviceId;
    return id && this.deps.devices().some((d) => d.id === id && d.kind === "trv") ? id : null;
  }

  setConfigured(input: unknown) {
    const { deviceId } = ReliefInput.parse(input);
    if (deviceId !== null && !this.deps.devices().some((d) => d.id === deviceId && d.kind === "trv")) throw Object.assign(new Error("Cette tête n'existe pas"), { status: 404 });
    this.deps.store.setSetting("heating.relief", { deviceId });
    void this.tick();
    return this.view();
  }

  state(): ReliefState {
    return { ...RELIEF_IDLE, ...this.deps.store.setting<Partial<ReliefState>>("heating.reliefState", {}) };
  }

  /** Têtes que le planning ne doit pas toucher : celle forcée ouverte, celle laissée en hors-gel. */
  held(): string[] {
    const s = this.state();
    return [s.deviceId, s.parked].filter((x): x is string => x !== null);
  }

  /** Tête forcée ouverte en ce moment (elle « demande » de la chaleur sans que la pièce en veuille). */
  forced(): string | null {
    return this.state().deviceId;
  }

  heads(now = this.now()): ReliefHead[] {
    return this.deps
      .devices()
      .filter(isHeating)
      .map((d) => {
        const readings = this.deps.store.readingsFor(d.id);
        const num = (key: string) => {
          const v = readings.find((r) => r.key === key)?.value;
          return typeof v === "number" && Number.isFinite(v) ? v : null;
        };
        const st = valveState(readings);
        return { id: d.id, name: d.name, candidate: d.kind === "trv", ...headOpening(readings, now), battery: num("battery"), setpoint: st.setpoint, frost: isFrostLike(st), max: TRV_SETPOINT.max };
      });
  }

  boilerOn(): boolean | null {
    const plug = this.deps.boilerPlug();
    if (!plug) return null;
    const on = this.deps.store.readingsFor(plug.id).find((r) => r.key === "on")?.value;
    return typeof on === "boolean" ? on : null;
  }

  start() {
    this.timer ??= setInterval(() => void this.tick(), 60_000);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async tick(): Promise<void> {
    if (this.busy || !this.deps.enabled()) return;
    this.busy = true;
    try {
      const now = this.now();
      const before = this.state();
      // Rien de désigné et rien en cours : on ne lit même pas les têtes.
      if (!this.configured() && before.phase === "idle" && !before.deviceId && !before.parked) return;
      const { state, actions } = reliefStep({ now, configured: this.configured(), boilerOn: this.boilerOn(), heads: this.heads(now), state: before });
      let next = state;
      // L'état est écrit avant les ordres : le planning sait tout de suite quelles têtes laisser tranquilles.
      this.deps.store.setSetting("heating.reliefState", next);
      for (const a of actions) {
        const device = "deviceId" in a ? this.deps.devices().find((d) => d.id === a.deviceId) : undefined;
        if (a.type === "notify") {
          void Promise.resolve(this.deps.notify?.({ at: now, title: a.title, message: a.message, source: "chauffage", level: a.level, url: "/#/energie" })).catch(() => {});
          continue;
        }
        if (a.type === "cut") {
          const plug = this.deps.boilerPlug();
          if (plug) await this.send([{ device: plug, power: false }], "sécurité du circulateur : aucune vanne ne confirme son ouverture");
          this.deps.log?.("warn", "Décharge : aucune vanne ouverte, prise de la chaudière coupée");
          continue;
        }
        if (!device) continue;
        if (a.type === "open") {
          const ok = await this.send([{ device, mode: "heat", setpoint: a.setpoint }], "radiateur de décharge : toutes les autres vannes sont fermées");
          this.deps.log?.(ok ? "info" : "warn", `Décharge : ouverture de ${device.name}${ok ? "" : " refusée"}`);
          // Ordre refusé : inutile d'attendre la confirmation, la tête suivante est essayée au prochain passage.
          if (!ok && next.deviceId === device.id) next = { ...next, phase: "idle", deviceId: null, since: null, prev: null, tried: [...next.tried, device.id] };
        } else if (a.type === "park") {
          await this.send([{ device, frost: true }], "pile presque vide : tête laissée en hors-gel");
        } else {
          // Retour au réglage du planning, ou à celui d'avant si la pièce n'en a pas.
          const prev = a.type === "restore" ? a.prev : null;
          const plan = this.deps.planFor(device.id) ?? (prev?.frost ? { device, frost: true } : prev?.setpoint != null ? { device, mode: "heat" as const, setpoint: prev.setpoint } : null);
          if (plan) await this.send([plan], a.type === "restore" ? "radiateur de décharge : une autre vanne s'est ouverte" : "pile remplacée : la tête reprend son réglage");
        }
      }
      if (next !== state) this.deps.store.setSetting("heating.reliefState", next);
    } finally {
      this.busy = false;
    }
  }

  private async send(plan: PlanItem[], origin: string): Promise<boolean> {
    try {
      const r = await this.deps.apply(plan, origin);
      return r.failed.length === 0 && r.skipped.length === 0;
    } catch (err) {
      this.deps.log?.("warn", `Décharge : ${(err as Error).message}`);
      return false;
    }
  }

  /** Pour les écrans : réglage, têtes proposées et ce que fait la règle en ce moment, en clair. */
  view(now = this.now()) {
    const s = this.state();
    const configured = this.configured();
    const heads = this.heads(now);
    const roomOf = new Map(this.deps.devices().map((d) => [d.id, this.deps.rooms().find((r) => r.id === d.room)?.name ?? d.room]));
    const name = (id: string | null) => heads.find((h) => h.id === id)?.name ?? null;
    const boilerOn = this.boilerOn();
    const at = (t: number | null) => (t === null ? "" : new Date(t).toLocaleTimeString("fr-FR", { timeZone: houseTz(), hour: "2-digit", minute: "2-digit" }));
    let text: string;
    if (!this.deps.boilerPlug()) text = "Pas de prise de chaudière : la règle ne peut pas savoir quand le circulateur tourne.";
    else if (!configured) text = "Aucun radiateur désigné.";
    else if (boilerOn !== true) text = "Chaudière coupée : rien à surveiller.";
    else if (s.phase === "open") text = `${name(s.deviceId)} ouvert depuis ${at(s.since)} : toutes les autres vannes sont fermées.`;
    else if (s.phase === "opening") text = `Ouverture de ${name(s.deviceId)} en cours.`;
    else if (s.phase === "blocked") text = "Aucune tête ne confirme son ouverture.";
    else text = heads.some((h) => h.opening === "open") ? "En veille : une vanne est ouverte." : "En veille.";
    const parked = heads.find((h) => h.id === s.parked);
    if (parked) text += ` ${parked.name} reste en hors-gel (pile à ${Math.round(parked.battery ?? 0)} %).`;
    return {
      deviceId: configured,
      phase: s.phase,
      active: s.deviceId,
      parked: s.parked,
      cutAt: s.cutAt,
      boilerOn,
      text,
      candidates: heads.filter((h) => h.candidate).map((h) => ({ id: h.id, name: h.name, room: roomOf.get(h.id) ?? "", battery: h.battery })),
    };
  }
}
