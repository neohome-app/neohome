import { randomUUID } from "node:crypto";
import { houseTz } from "../tz.js";
import { z } from "zod";
import type { CommandService } from "../commands/service.js";
import type { Device } from "../devices.js";
import type { Room } from "../registry/repo.js";
import type { Store } from "../store/db.js";
import { parse as parseExpr } from "../expr.js";
import { followsHouseMode } from "../heating/schedule.js";
import { applyScene, type SceneRepo } from "./scenes.js";
import { coverText, lightText } from "../commands/light.js";

/**
 * Scénarios : QUAND (déclencheur) → SI (conditions) → ALORS (actions).
 * Exemple : « quand il fait moins de 5 °C dehors, si la prise chaudière est coupée,
 * alors la rallumer et me prévenir ».
 */

const Value = z.union([z.number(), z.string(), z.boolean()]);

export const Trigger = z.discriminatedUnion("type", [
  /** Passage d'un seuil (déclenche une fois, se réarme de l'autre côté). */
  z.object({ type: z.literal("threshold"), deviceId: z.string(), key: z.string(), op: z.enum(["below", "above"]), value: z.number(), hysteresis: z.number().min(0).max(20).default(0.5) }),
  /** Une valeur prend un état (ou l'un des états) donné. */
  z.object({ type: z.literal("state"), deviceId: z.string(), key: z.string(), to: z.union([Value, z.array(Value)]) }),
  /** Chaque jour à heure fixe (jours : 1 = lundi … 7 = dimanche). */
  z.object({ type: z.literal("time"), at: z.string().regex(/^\d{2}:\d{2}$/), days: z.array(z.number().int().min(1).max(7)).default([1, 2, 3, 4, 5, 6, 7]) }),
  /** Lever ou coucher du soleil, avec un décalage en minutes (négatif = avant). */
  z.object({ type: z.literal("sun"), event: z.enum(["sunrise", "sunset"]), offset: z.number().int().min(-240).max(240).default(0), days: z.array(z.number().int().min(1).max(7)).default([1, 2, 3, 4, 5, 6, 7]) }),
  /** Couleur Tempo du lendemain connue (vérifiée chaque jour à l'heure donnée). */
  z.object({ type: z.literal("tempo"), colors: z.array(z.union([z.literal(1), z.literal(2), z.literal(3)])).min(1), at: z.string().regex(/^\d{2}:\d{2}$/).default("20:00") }),
  /** La maison change de mode (Présent, Absent, Hors-gel). */
  z.object({ type: z.literal("mode"), to: z.array(z.enum(["home", "away", "frost"])).min(1) }),
  /** Appui sur un bouton sans fil ; `action` = l'appui attendu (« single », « double », « long »…), null = n'importe lequel. */
  z.object({ type: z.literal("button"), deviceId: z.string(), action: z.string().trim().min(1).max(40).nullable().default(null) }),
]);
export type Trigger = z.infer<typeof Trigger>;

export const Condition = z.discriminatedUnion("type", [
  z.object({ type: z.literal("value"), deviceId: z.string(), key: z.string(), op: z.enum(["<", "<=", ">", ">=", "=", "!="]), value: Value }),
  z.object({ type: z.literal("time"), after: z.string().regex(/^\d{2}:\d{2}$/), before: z.string().regex(/^\d{2}:\d{2}$/) }),
  z.object({ type: z.literal("days"), days: z.array(z.number().int().min(1).max(7)) }),
  z.object({ type: z.literal("mode"), is: z.array(z.enum(["home", "away", "frost"])).min(1) }),
  z.object({ type: z.literal("tempo"), day: z.enum(["today", "tomorrow"]), colors: z.array(z.union([z.literal(1), z.literal(2), z.literal(3)])).min(1) }),
  z.object({ type: z.literal("sun"), when: z.enum(["day", "night"]) }),
  /** Mode expert : une expression NeoHome, vraie ou fausse. */
  z.object({ type: z.literal("expr"), expr: z.string().trim().min(1).max(1000) }),
]);
export type Condition = z.infer<typeof Condition>;

/** Les actions simples (tout sauf le bloc « si »). */
export const BaseAction = z.discriminatedUnion("type", [
  z.object({ type: z.literal("scene"), sceneId: z.string() }),
  z.object({ type: z.literal("heat"), deviceId: z.string(), mode: z.enum(["off", "heat", "eco", "boost"]).optional(), setpoint: z.number().min(4).max(30).optional(), frost: z.boolean().optional() }),
  z.object({ type: z.literal("power"), deviceId: z.string(), value: z.boolean() }),
  /** Régler une lumière : seuls les champs donnés changent (`on: false` l'éteint). */
  z.object({ type: z.literal("light"), deviceId: z.string(), on: z.boolean().optional(), brightness: z.number().min(1).max(100).optional(), kelvin: z.number().min(1000).max(10000).optional(), color: z.string().regex(/^#[0-9a-fA-F]{6}$/).optional() }),
  /**
   * Volets : 0 = fermé, 100 = grand ouvert. Plusieurs volets d'un coup (`deviceIds`), ou `all` : tous
   * ceux de la maison, y compris ceux ajoutés plus tard. `deviceId` seul : un volet (anciens scénarios).
   */
  z.object({ type: z.literal("cover"), deviceId: z.string().optional(), deviceIds: z.array(z.string()).max(60).optional(), all: z.boolean().optional(), position: z.number().min(0).max(100) }),
  z.object({ type: z.literal("notify"), message: z.string().min(1).max(300) }),
  z.object({ type: z.literal("wait"), minutes: z.number().min(0.1).max(720) }),
  z.object({ type: z.literal("mode"), mode: z.enum(["home", "away", "frost"]) }),
]);
export type BaseAction = z.infer<typeof BaseAction>;

/**
 * Bloc « si » au milieu des actions, façon Jeedom : ses propres conditions, puis « alors » ou « sinon ».
 * Exemple : au coucher du soleil, tout fermer ; SI quelqu'un est dans la cuisine, ALORS porte-fenêtre à 20 %,
 * SINON fermée. Trois niveaux de blocs l'un dans l'autre au plus.
 */
export interface IfAction {
  type: "if";
  conditions: Condition[];
  match: "all" | "any";
  then: AutoAction[];
  else: AutoAction[];
}
export type AutoAction = BaseAction | IfAction;
type IfActionInput = { type: "if"; conditions: z.input<typeof Condition>[]; match?: "all" | "any"; then?: AutoActionInput[]; else?: AutoActionInput[] };
type AutoActionInput = z.input<typeof BaseAction> | IfActionInput;

/** Profondeur maximale des blocs « si » l'un dans l'autre. */
export const IF_DEPTH = 3;

const IfActionSchema = z.object({
  type: z.literal("if"),
  conditions: z.array(Condition).min(1).max(10),
  match: z.enum(["all", "any"]).default("all"),
  then: z.array(z.lazy(() => AutoAction)).max(20).default([]),
  else: z.array(z.lazy(() => AutoAction)).max(20).default([]),
});
export const AutoAction: z.ZodType<AutoAction, z.ZodTypeDef, AutoActionInput> = z.lazy(() =>
  // Choisi d'après « type » : une action mal remplie donne une erreur précise, pas « aucune forme ne convient ».
  z.discriminatedUnion("type", [...BaseAction.options, IfActionSchema]).superRefine((a, ctx) => {
    if (a.type === "if" && ifDepth([a]) > IF_DEPTH) ctx.addIssue({ code: z.ZodIssueCode.custom, message: `Au plus ${IF_DEPTH} blocs « si » l'un dans l'autre` });
  }),
);

/** Profondeur des blocs « si » d'une liste d'actions (0 : aucun). */
export function ifDepth(actions: AutoAction[]): number {
  let max = 0;
  for (const a of actions) if (a.type === "if") max = Math.max(max, 1 + ifDepth([...a.then, ...a.else]));
  return max;
}

/** Toutes les actions simples d'une liste, y compris dans les blocs « si ». */
export function flatActions(actions: AutoAction[]): BaseAction[] {
  return actions.flatMap((a) => (a.type === "if" ? flatActions([...a.then, ...a.else]) : [a]));
}

/** Toutes les conditions des blocs « si » d'une liste d'actions. */
function ifConditions(actions: AutoAction[]): Condition[] {
  return actions.flatMap((a) => (a.type === "if" ? [...a.conditions, ...ifConditions([...a.then, ...a.else])] : []));
}

/** Les volets visés par une action « volets », dans l'ordre, sans doublon. */
export function coverTargets(act: Extract<BaseAction, { type: "cover" }>, devices: Array<Pick<Device, "id" | "kind">>): string[] {
  const ids = act.all ? devices.filter((d) => d.kind === "cover").map((d) => d.id) : [...(act.deviceIds ?? []), ...(act.deviceId ? [act.deviceId] : [])];
  return [...new Set(ids)];
}

/** Pause entre deux volets d'une même action : la passerelle radio les envoie un par un. */
export const COVER_GAP_MS = 1_000;
/**
 * Délai avant de vérifier qu'un volet a obéi. Une minute : le temps que les autres volets du même ordre
 * soient arrivés. Relancer plus tôt, c'est renvoyer l'ordre au milieu du trafic radio (vu en essai le 16/12 :
 * la relance à 20 s s'est perdue comme le premier ordre ; envoyé seul six minutes plus tard, il est passé).
 */
export const COVER_CHECK_MS = 60_000;
/** Entre deux volets relancés : plus large qu'au premier envoi, la passerelle vient de montrer qu'elle en perd. */
export const COVER_RETRY_GAP_MS = 3_000;
/** Nombre d'envois en tout pour un volet qui ne bouge pas : l'ordre du scénario, puis deux relances. */
export const COVER_TRIES = 3;
/**
 * Un volet resté sur place mais dont la passerelle garde encore la position demandée comme cible n'est pas sourd :
 * il attend son tour ou il roule (la passerelle iDiamant ne donne la position qu'à l'arrivée). On lui laisse
 * ce nombre de vérifications de plus avant de le relancer. Un ordre perdu, lui, se reconnaît tout de suite :
 * la passerelle remet la cible à l'ancienne position.
 */
export const COVER_WAITS = 2;

export const AutomationInput = z.object({
  name: z.string().trim().min(1).max(80),
  description: z.string().max(300).default(""),
  enabled: z.boolean().default(true),
  trigger: Trigger,
  /** Déclencheurs supplémentaires (« ou quand… »). */
  extraTriggers: z.array(Trigger).max(5).default([]),
  conditions: z.array(Condition).max(10).default([]),
  /** all = toutes les conditions (ET), any = au moins une (OU). */
  match: z.enum(["all", "any"]).default("all"),
  actions: z.array(AutoAction).min(1).max(20),
  /** Sinon : actions exécutées quand les conditions ne sont pas remplies. */
  elseActions: z.array(AutoAction).max(20).default([]),
  /** Pause minimale entre deux exécutions (minutes). */
  cooldownMinutes: z.number().min(0).max(1440).default(5),
});
export type AutomationInput = z.infer<typeof AutomationInput>;
/** Forme acceptée à l'entrée (champs facultatifs complétés par défaut). */
export type AutomationDraft = z.input<typeof AutomationInput>;

export interface Automation extends AutomationInput {
  id: string;
  lastRunAt: number | null;
  lastStatus: string | null;
}

export interface AutomationRun {
  id: number;
  automationId: string;
  at: number;
  trigger: string;
  status: "ok" | "partial" | "error" | "skipped";
  detail: string | null;
}

export interface Notification {
  at: number;
  title: string;
  message: string;
  source: string;
  level: "info" | "warning" | "alert";
  /** Page à ouvrir depuis la notification du téléphone (par défaut d'après la source). */
  url?: string;
  /** Boutons de la notification du téléphone. */
  actions?: Array<{ action: string; title: string; url?: string }>;
  /** Où l'alerte est partie, noté après l'envoi : téléphones abonnés, téléphones joints, webhook. */
  delivery?: { subscribed: number; phones: number; failed: number; webhook?: boolean };
}

export interface EngineDeps {
  store: Store;
  scenes: SceneRepo;
  commands: CommandService;
  devices: () => Device[];
  rooms: () => Room[];
  /** Lecture courante d'une valeur (appareil ou capteur virtuel). */
  read: (deviceId: string, key: string) => unknown;
  notify: (n: Notification) => Promise<void> | void;
  /** Lever / coucher du soleil du jour contenant `t`. */
  sun?: (t: number) => { sunrise: number; sunset: number } | null;
  /** Couleur Tempo d'un jour (AAAA-MM-JJ) : 1 bleu, 2 blanc, 3 rouge. */
  tempo?: (day: string) => 1 | 2 | 3 | null;
  /** Pause entre deux volets d'une même action (COVER_GAP_MS par défaut ; 0 dans les essais). */
  coverGapMs?: number;
  /** Délai avant de vérifier qu'un volet a bougé (COVER_CHECK_MS par défaut ; quelques ms dans les essais). */
  coverCheckMs?: number;
  /** Écart entre deux volets relancés (COVER_RETRY_GAP_MS par défaut). */
  coverRetryGapMs?: number;
  /**
   * Relit un appareil à l'instant. La vérification des volets s'en sert : la dernière position connue peut
   * dater (une passerelle qui abandonne un ordre cesse d'être suivie, alors que le volet part parfois en retard).
   */
  refresh?: (deviceId: string) => Promise<unknown>;
  houseMode?: () => "home" | "away" | "frost";
  /** Évalue une expression (mode expert). */
  expr?: (src: string) => unknown;
  setHouseMode?: (mode: "home" | "away" | "frost") => void;
  now?: () => number;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

const SEED: Array<AutomationDraft & { id: string }> = [
  {
    id: "gel-chaudiere",
    name: "Gel dehors : rallumer la chaudière",
    description: "Quand il fait moins de 5 °C dehors, la prise de la chaudière est rallumée si elle était coupée, et je suis prévenu.",
    enabled: false,
    trigger: { type: "threshold", deviceId: "outside", key: "temperature", op: "below", value: 5, hysteresis: 1 },
    conditions: [{ type: "value", deviceId: "plug-chaudiere", key: "on", op: "=", value: false }],
    actions: [
      { type: "power", deviceId: "plug-chaudiere", value: true },
      { type: "notify", message: "Il fait {value} °C dehors : prise de la chaudière rallumée." },
    ],
    cooldownMinutes: 60,
  },
  {
    id: "chaudiere-defaut",
    name: "Alerte si la chaudière rate ses allumages",
    description: "Prévient quand le brûleur tente de s'allumer sans y arriver (mise en sécurité probable). L'alerte « brûleur pas démarré depuis… » se règle sur la page Chaudière.",
    enabled: true,
    trigger: { type: "state", deviceId: "boiler", key: "health", to: ["ignition-failures"] },
    conditions: [],
    actions: [{ type: "notify", message: "Chaudière : {boilerHeadline}. {boilerDetail}" }],
    cooldownMinutes: 120,
  },
  {
    id: "confort-matin",
    name: "Confort le matin",
    description: "En semaine à 6 h 30, toute la maison passe en Confort.",
    enabled: false,
    trigger: { type: "time", at: "06:30", days: [1, 2, 3, 4, 5] },
    conditions: [],
    actions: [{ type: "scene", sceneId: "confort" }],
    cooldownMinutes: 5,
  },
];

function clock(t: number) {
  const parts = new Intl.DateTimeFormat("fr-FR", { timeZone: houseTz(), hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(new Date(t));
  const hh = parts.find((p) => p.type === "hour")!.value;
  const mm = parts.find((p) => p.type === "minute")!.value;
  const wd = ["lun.", "mar.", "mer.", "jeu.", "ven.", "sam.", "dim."].indexOf(parts.find((p) => p.type === "weekday")!.value) + 1;
  return { hhmm: `${hh}:${mm}`, day: wd || 1 };
}
const isoDay = (t: number) => new Intl.DateTimeFormat("en-CA", { timeZone: houseTz() }).format(new Date(t));
const TEMPO_FR: Record<number, string> = { 1: "bleu", 2: "blanc", 3: "rouge" };
const MODE_FR: Record<string, string> = { home: "Présent", away: "Absent", frost: "Hors-gel" };
const triggersOf = (a: Automation) => [a.trigger, ...(a.extraTriggers ?? [])];

function compare(a: unknown, op: string, b: unknown): boolean {
  if (op === "=") return a === b || String(a) === String(b);
  if (op === "!=") return !(a === b || String(a) === String(b));
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  return op === "<" ? x < y : op === "<=" ? x <= y : op === ">" ? x > y : x >= y;
}

export class AutomationEngine {
  /** Seuils : true = armé (prêt à déclencher au prochain passage). */
  private armed = new Map<string, boolean>();
  private lastState = new Map<string, unknown>();
  private lastTimeFire = new Map<string, string>();
  private running = new Set<string>();
  private timer: NodeJS.Timeout | null = null;

  private get coverGapMs() {
    return this.deps.coverGapMs ?? COVER_GAP_MS;
  }
  private get coverCheckMs() {
    return this.deps.coverCheckMs ?? COVER_CHECK_MS;
  }
  private get coverRetryGapMs() {
    return this.deps.coverRetryGapMs ?? COVER_RETRY_GAP_MS;
  }
  private stopped = false;
  /** Vérifications de volets en cours (les essais les attendent). */
  private coverChecks = new Set<Promise<void>>();

  constructor(private readonly deps: EngineDeps) {
    const n = (deps.store.db.prepare("SELECT COUNT(*) AS n FROM automations").get() as { n: number }).n;
    if (n === 0)
      for (const { id, ...a } of SEED) this.insert(id, AutomationInput.parse(a));
    // L'alerte « brûleur à l'arrêt » est désormais réglée sur la page Chaudière : le scénario fourni ne garde que les allumages ratés.
    const old = this.get("chaudiere-defaut");
    if (old && Array.isArray((old.trigger as { to?: unknown }).to) && ((old.trigger as { to: unknown[] }).to).includes("no-heat")) {
      const seed = SEED.find((x) => x.id === "chaudiere-defaut")!;
      const { id: _i, ...rest } = seed;
      this.update("chaudiere-defaut", { ...rest, enabled: old.enabled });
    }
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  /* ---------- Stockage ---------- */

  private insert(id: string, a: AutomationInput) {
    const now = this.now();
    const { name, enabled, ...def } = a;
    this.deps.store.db
      .prepare("INSERT INTO automations (id, name, enabled, definition_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, name, enabled ? 1 : 0, JSON.stringify(def), now, now);
  }

  list(): Automation[] {
    const rows = this.deps.store.db.prepare("SELECT * FROM automations ORDER BY created_at, id").all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: r.id as string,
      name: r.name as string,
      enabled: r.enabled === 1,
      ...({ extraTriggers: [], match: "all", elseActions: [], ...JSON.parse(r.definition_json as string) } as Omit<AutomationInput, "name" | "enabled">),
      lastRunAt: (r.last_run_at as number | null) ?? null,
      lastStatus: (r.last_status as string | null) ?? null,
    }));
  }

  get(id: string) {
    return this.list().find((a) => a.id === id);
  }

  create(input: unknown): Automation {
    const a = AutomationInput.parse(input);
    this.validateExprs(a);
    const id = `auto-${randomUUID().slice(0, 8)}`;
    this.insert(id, a);
    this.prime(this.get(id)!);
    return this.get(id)!;
  }

  update(id: string, input: unknown): Automation {
    if (!this.get(id)) throw Object.assign(new Error("Scénario inconnu"), { status: 404 });
    const a = AutomationInput.parse(input);
    this.validateExprs(a);
    const { name, enabled, ...def } = a;
    this.deps.store.db.prepare("UPDATE automations SET name = ?, enabled = ?, definition_json = ?, updated_at = ? WHERE id = ?").run(name, enabled ? 1 : 0, JSON.stringify(def), this.now(), id);
    this.armed.delete(id);
    this.prime(this.get(id)!);
    return this.get(id)!;
  }

  private validateExprs(a: AutomationInput) {
    for (const c of [...a.conditions, ...ifConditions([...a.actions, ...a.elseActions])])
      if (c.type === "expr") parseExpr(c.expr); // lève une erreur claire si l'expression est mal écrite
  }

  setEnabled(id: string, enabled: boolean) {
    this.deps.store.db.prepare("UPDATE automations SET enabled = ?, updated_at = ? WHERE id = ?").run(enabled ? 1 : 0, this.now(), id);
    const a = this.get(id);
    if (a) this.prime(a);
    return a;
  }

  remove(id: string) {
    this.deps.store.db.prepare("DELETE FROM automations WHERE id = ?").run(id);
    this.deps.store.db.prepare("DELETE FROM automation_runs WHERE automation_id = ?").run(id);
  }

  runs(id?: string, limit = 30): AutomationRun[] {
    const rows = (
      id
        ? this.deps.store.db.prepare("SELECT * FROM automation_runs WHERE automation_id = ? ORDER BY id DESC LIMIT ?").all(id, limit)
        : this.deps.store.db.prepare("SELECT * FROM automation_runs ORDER BY id DESC LIMIT ?").all(limit)
    ) as Array<Record<string, unknown>>;
    return rows.map((r) => ({ id: r.id as number, automationId: r.automation_id as string, at: r.at as number, trigger: r.trigger as string, status: r.status as AutomationRun["status"], detail: (r.detail as string | null) ?? null }));
  }

  /* ---------- Évaluation ---------- */

  /** État initial d'un seuil : s'il est déjà franchi, on attend qu'il repasse de l'autre côté. */
  private prime(a: Automation) {
    triggersOf(a).forEach((t, i) => {
      if (t.type !== "threshold") return;
      const k = `${a.id}#${i}`;
      const v = Number(this.deps.read(t.deviceId, t.key));
      if (!Number.isFinite(v)) return this.armed.set(k, true);
      const crossed = t.op === "below" ? v < t.value : v > t.value;
      this.armed.set(k, !crossed);
    });
  }

  start() {
    for (const a of this.list()) this.prime(a);
    this.timer = setInterval(() => this.tick(), 20_000);
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
  }

  /** Attend la fin des vérifications de volets en cours (essais). */
  async coverChecksDone(): Promise<void> {
    while (this.coverChecks.size) await Promise.all([...this.coverChecks]);
  }

  /** Position d'un volet, si elle est connue. */
  private coverAt(id: string): number | null {
    const v = this.deps.read(id, "position");
    return typeof v === "number" ? v : null;
  }

  /** « Volet roulant (Salle de bains, Rez-de-chaussée) » : deux volets portent souvent le même nom. */
  private coverLabel(id: string): string {
    const d = this.deps.devices().find((x) => x.id === id);
    const room = d?.room ? this.deps.rooms().find((r) => r.id === d.room) : undefined;
    const where = room ? [room.name, room.floor].filter(Boolean).join(", ") : "";
    return `${d?.name ?? id}${where ? ` (${where})` : ""}`;
  }

  /**
   * Après un ordre de volets : vérifie que chacun a bougé. Une passerelle radio (iDiamant…) peut accepter
   * l'ordre puis le perdre en route, sans rien dire.
   *
   * Une seule preuve compte : **la position a changé**. Le « en mouvement » d'une passerelle ne veut dire que
   * « un ordre est en attente » (le 16/12 en essai, il a fait noter « réussi » un volet resté fermé).
   *
   * Un volet resté sur place reçoit de nouveau l'ordre, une minute plus tard, quand les autres sont arrivés
   * et que la radio est calme ; au bout de COVER_TRIES envois sans effet, le scénario le note et une alerte part.
   * En arrière-plan : les actions suivantes du scénario n'attendent pas.
   */
  private watchCovers(a: Automation, origin: string, position: number, before: Map<string, number>) {
    // Seuls les volets dont on connaît la position, et qui avaient du chemin à faire, se vérifient.
    const watched = [...before].filter(([, from]) => from !== position).map(([id]) => id);
    if (!watched.length) return;
    const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms).unref?.());
    const names = (ids: string[]) => ids.map((id) => this.coverLabel(id)).join(", ");
    /** Ceux qui n'ont pas bougé, après une relecture à l'instant. Position illisible : on ne peut pas dire qu'il a obéi. */
    const still = async (ids: string[]) => {
      for (const id of ids) await this.deps.refresh?.(id).catch(() => {});
      return ids.filter((id) => {
        const at = this.coverAt(id);
        return at === null || at === before.get(id);
      });
    };
    /** La passerelle a-t-elle encore cet ordre en attente ? (position visée toujours égale à celle demandée) */
    const queued = (id: string) => this.deps.read(id, "positionTarget") === position;
    const job = (async () => {
      let pending = watched;
      const tries = new Map(watched.map((id) => [id, 1]));
      const waits = new Map<string, number>();
      const resent = new Set<string>();
      const failed: string[] = [];
      while (pending.length) {
        await sleep(this.coverCheckMs);
        if (this.stopped) return;
        const next: string[] = [];
        const again: string[] = [];
        for (const id of await still(pending)) {
          const waited = waits.get(id) ?? 0;
          if (queued(id) && waited < COVER_WAITS) {
            waits.set(id, waited + 1); // en file d'attente ou en route : on attend, sans rien renvoyer
            next.push(id);
          } else if (tries.get(id)! < COVER_TRIES) {
            again.push(id);
            next.push(id);
          } else failed.push(id);
        }
        if (again.length) this.deps.log?.("warn", `${origin} : ${names(again)} n'a pas bougé, nouvel envoi`);
        for (const [i, id] of again.entries()) {
          if (i) await sleep(this.coverRetryGapMs);
          tries.set(id, tries.get(id)! + 1);
          resent.add(id);
          await this.deps.commands.send(id, { action: "cover", value: { position } }, origin).catch(() => {});
        }
        pending = next;
      }
      const saved = [...resent].filter((id) => !failed.includes(id));
      pending = failed;
      const real = a.id !== "assistant";
      if (saved.length && real) this.logRun(a, "vérification", pending.length ? "partial" : "ok", `a obéi après relance : ${names(saved)}`);
      if (!pending.length) return;
      const text = `${pending.length > 1 ? "n'ont pas bougé" : "n'a pas bougé"} après ${COVER_TRIES} essais : ${names(pending)}`;
      if (real) this.logRun(a, "vérification", "partial", `⚠ ${text}`);
      await this.deps.notify({ at: this.now(), title: a.name, message: `Volets : ${text}. La passerelle a accepté l'ordre, mais le volet n'a pas suivi.`, source: a.id, level: "alert" });
    })().catch((err) => void this.deps.log?.("warn", `Vérification des volets : ${(err as Error).message}`));
    this.coverChecks.add(job);
    void job.finally(() => this.coverChecks.delete(job));
  }

  /** Une nouvelle valeur est arrivée (appareil ou capteur virtuel). */
  onReading(deviceId: string, key: string, value: unknown) {
    for (const a of this.list()) {
      if (!a.enabled) continue;
      triggersOf(a).forEach((t, i) => {
        const k = `${a.id}#${i}`;
        if (t.type === "threshold" && t.deviceId === deviceId && t.key === key) {
          const v = Number(value);
          if (!Number.isFinite(v)) return;
          const crossed = t.op === "below" ? v < t.value : v > t.value;
          const rearm = t.op === "below" ? v >= t.value + t.hysteresis : v <= t.value - t.hysteresis;
          const armed = this.armed.get(k) ?? true;
          if (crossed && armed) {
            this.armed.set(k, false);
            void this.fire(a, `${deviceId}.${key} = ${v}`, { value: v });
          } else if (!armed && rearm) this.armed.set(k, true);
        } else if (t.type === "state" && t.deviceId === deviceId && t.key === key) {
          const prev = this.lastState.get(k);
          this.lastState.set(k, value);
          const targets = Array.isArray(t.to) ? t.to : [t.to];
          const hit = targets.some((x) => String(x) === String(value));
          const was = prev !== undefined && targets.some((x) => String(x) === String(prev));
          if (hit && !was) void this.fire(a, `${deviceId}.${key} → ${String(value)}`, { value });
        }
      });
    }
  }

  /**
   * Un bouton sans fil vient d'être pressé : un évènement, pas une valeur (deux appuis identiques comptent deux fois).
   * La pause minimale ne s'applique pas : un appui est un geste voulu, et le suivant doit pouvoir arrêter une porte.
   */
  onButton(deviceId: string, action: string) {
    for (const a of this.list()) {
      if (!a.enabled) continue;
      if (triggersOf(a).some((t) => t.type === "button" && t.deviceId === deviceId && (t.action === null || t.action === action))) void this.fire(a, `bouton ${deviceId} : ${action}`, { value: action }, { noCooldown: true });
    }
  }

  /** La maison vient de changer de mode. */
  onModeChange(mode: "home" | "away" | "frost") {
    for (const a of this.list()) {
      if (!a.enabled) continue;
      if (triggersOf(a).some((t) => t.type === "mode" && t.to.includes(mode))) void this.fire(a, `mode : ${MODE_FR[mode]}`, { value: MODE_FR[mode] });
    }
  }

  /** Déclencheurs horaires (appelé toutes les 20 s). */
  tick() {
    const now = this.now();
    const { hhmm, day } = clock(now);
    const today = isoDay(now);
    const sun = this.deps.sun?.(now) ?? null;
    for (const a of this.list()) {
      if (!a.enabled) continue;
      triggersOf(a).forEach((t, i) => {
        let label: string | null = null;
        let ctx: Record<string, unknown> = {};
        if (t.type === "time" && t.at === hhmm && t.days.includes(day)) label = `heure : ${hhmm}`;
        else if (t.type === "sun" && sun && t.days.includes(day)) {
          const at = clock((t.event === "sunrise" ? sun.sunrise : sun.sunset) + t.offset * 60e3).hhmm;
          if (at === hhmm) label = `${t.event === "sunrise" ? "lever" : "coucher"} du soleil${t.offset ? ` ${t.offset > 0 ? "+" : ""}${t.offset} min` : ""}`;
        } else if (t.type === "tempo" && t.at === hhmm) {
          const c = this.deps.tempo?.(isoDay(now + 864e5)) ?? null;
          if (c && t.colors.includes(c)) {
            label = `Tempo demain : ${TEMPO_FR[c]}`;
            ctx = { value: TEMPO_FR[c] };
          }
        }
        if (!label) return;
        const key = `${today} ${hhmm}`;
        const k = `${a.id}#${i}`;
        if (this.lastTimeFire.get(k) === key) return;
        this.lastTimeFire.set(k, key);
        void this.fire(a, label, ctx);
      });
    }
  }

  /** Évalue une condition : null si remplie, sinon la raison. */
  private check(c: Condition): string | null {
    const now = this.now();
    const { hhmm, day } = clock(now);
    switch (c.type) {
      case "value": {
        const v = this.deps.read(c.deviceId, c.key);
        return compare(v, c.op, c.value) ? null : `${c.deviceId}.${c.key} = ${String(v)} (attendu ${c.op} ${String(c.value)})`;
      }
      case "time": {
        const inside = c.after <= c.before ? hhmm >= c.after && hhmm < c.before : hhmm >= c.after || hhmm < c.before;
        return inside ? null : `hors de la plage ${c.after}–${c.before}`;
      }
      case "days":
        return c.days.includes(day) ? null : "jour non prévu";
      case "mode": {
        const m = this.deps.houseMode?.() ?? "home";
        return c.is.includes(m) ? null : `maison en ${MODE_FR[m]}`;
      }
      case "tempo": {
        const col = this.deps.tempo?.(isoDay(c.day === "today" ? now : now + 864e5)) ?? null;
        return col && c.colors.includes(col) ? null : `Tempo ${c.day === "today" ? "aujourd'hui" : "demain"} : ${col ? TEMPO_FR[col] : "inconnu"}`;
      }
      case "expr": {
        if (!this.deps.expr) return "expressions indisponibles";
        try {
          const v = this.deps.expr(c.expr);
          return v !== null && v !== false && v !== 0 && v !== "" ? null : `« ${c.expr} » est faux`;
        } catch (err) {
          return `expression invalide : ${(err as Error).message}`;
        }
      }
      case "sun": {
        const s = this.deps.sun?.(now);
        if (!s) return "heure du soleil inconnue";
        const isDay = now >= s.sunrise && now < s.sunset;
        return isDay === (c.when === "day") ? null : c.when === "day" ? "il fait nuit" : "il fait jour";
      }
    }
  }

  private conditionsMet(a: Pick<Automation, "conditions" | "match">): { ok: boolean; why?: string } {
    if (!a.conditions.length) return { ok: true };
    const why = a.conditions.map((c) => this.check(c));
    if ((a.match ?? "all") === "any") return why.some((w) => w === null) ? { ok: true } : { ok: false, why: why.join(" ; ") };
    const first = why.find((w) => w !== null);
    return first ? { ok: false, why: first } : { ok: true };
  }

  private logRun(a: Automation, trigger: string, status: AutomationRun["status"], detail: string) {
    const at = this.now();
    this.deps.store.db.prepare("INSERT INTO automation_runs (automation_id, at, trigger, status, detail) VALUES (?, ?, ?, ?, ?)").run(a.id, at, trigger, status, detail);
    if (status !== "skipped") this.deps.store.db.prepare("UPDATE automations SET last_run_at = ?, last_status = ? WHERE id = ?").run(at, status, a.id);
  }

  /** Exécute un scénario : conditions, pause minimale, puis les actions dans l'ordre. */
  async fire(a: Automation, trigger: string, ctx: Record<string, unknown>, opts: { force?: boolean; noCooldown?: boolean } = {}): Promise<AutomationRun["status"]> {
    if (this.running.has(a.id)) return "skipped";
    if (!opts.force) {
      if (!opts.noCooldown && a.lastRunAt && this.now() - a.lastRunAt < a.cooldownMinutes * 60_000) {
        this.logRun(a, trigger, "skipped", "pause minimale entre deux exécutions");
        return "skipped";
      }
    }
    let actions = a.actions;
    let prefix = "";
    if (!opts.force) {
      const cond = this.conditionsMet(a);
      if (!cond.ok) {
        if (!a.elseActions?.length) {
          this.logRun(a, trigger, "skipped", `condition non remplie : ${cond.why}`);
          return "skipped";
        }
        actions = a.elseActions;
        prefix = `sinon (${cond.why}) : `;
      }
    }
    this.running.add(a.id);
    const done: string[] = [];
    const errors: string[] = [];
    try {
      await this.runList(a, actions, ctx, done, errors);
    } finally {
      this.running.delete(a.id);
    }
    const status = errors.length === 0 ? "ok" : done.length ? "partial" : "error";
    this.logRun(a, trigger, status, prefix + [...done, ...errors.map((e) => `⚠ ${e}`)].join(" · "));
    this.deps.log?.(status === "ok" ? "info" : "warn", `Scénario « ${a.name} » (${trigger}) : ${status}`);
    return status;
  }

  private fill(text: string, ctx: Record<string, unknown>) {
    return text.replace(/\{(\w+)\}/g, (_, k: string) => {
      if (k === "value") return typeof ctx.value === "number" ? ctx.value.toLocaleString("fr-FR") : String(ctx.value ?? "");
      if (k === "boilerHeadline") return String(this.deps.read("boiler", "headline") ?? "");
      if (k === "boilerDetail") return String(this.deps.read("boiler", "detail") ?? "");
      return `{${k}}`;
    });
  }

  /** Exécute des actions tout de suite (assistant), sans créer de scénario. */
  async runNow(actions: unknown, origin = "assistant"): Promise<{ done: string[]; errors: string[] }> {
    const list = z.array(AutoAction).min(1).max(30).parse(actions);
    const fake = { id: "assistant", name: origin } as Automation;
    const done: string[] = [];
    const errors: string[] = [];
    for (const act of list) {
      if (act.type === "if") {
        await this.runList(fake, [act], {}, done, errors);
        continue;
      }
      try {
        done.push(await this.runAction(fake, act, {}));
      } catch (err) {
        const id = "deviceId" in act ? act.deviceId : null;
        const name = id ? (this.deps.devices().find((d) => d.id === id)?.name ?? id) : null;
        errors.push(`${name ? `${name} : ` : ""}${(err as Error).message}`);
      }
    }
    return { done, errors };
  }

  /** Les actions dans l'ordre ; un bloc « si » relit ses conditions au moment où on y arrive. */
  private async runList(a: Automation, actions: AutoAction[], ctx: Record<string, unknown>, done: string[], errors: string[]) {
    for (const act of actions) {
      if (act.type === "if") {
        const cond = this.conditionsMet(act);
        const branch = cond.ok ? act.then : act.else;
        done.push(cond.ok ? "si : oui" : `si : non (${cond.why})`);
        await this.runList(a, branch, ctx, done, errors);
        continue;
      }
      try {
        done.push(await this.runAction(a, act, ctx));
      } catch (err) {
        errors.push((err as Error).message);
      }
    }
  }

  private async runAction(a: Automation, act: BaseAction, ctx: Record<string, unknown>): Promise<string> {
    const origin = `scénario ${a.name}`;
    const device = (id: string) => {
      const d = this.deps.devices().find((x) => x.id === id);
      if (!d) throw new Error(`Appareil inconnu : ${id}`);
      return d;
    };
    switch (act.type) {
      case "scene": {
        const scene = this.deps.scenes.get(act.sceneId);
        if (!scene) throw new Error(`Scène inconnue : ${act.sceneId}`);
        const r = await applyScene(scene, { devices: this.deps.devices(), rooms: this.deps.rooms(), commands: this.deps.commands, followsHouseMode: (room) => followsHouseMode(this.deps.store, room), origin });
        return `scène ${scene.name} (${r.applied.length} appareil${r.applied.length > 1 ? "s" : ""}${r.failed.length ? `, ${r.failed.length} en échec` : ""})`;
      }
      case "heat": {
        const r = await this.deps.commands.applyPlan([{ device: device(act.deviceId), mode: act.mode, setpoint: act.setpoint, frost: act.frost }], origin);
        if (r.failed.length) throw new Error(r.failed[0]!.error);
        return `${device(act.deviceId).name} : ${r.applied[0]?.what ?? "rien à faire"}`;
      }
      case "power": {
        await this.deps.commands.send(act.deviceId, { action: "power", value: act.value }, origin);
        return `${device(act.deviceId).name} ${act.value ? "allumée" : "coupée"}`;
      }
      case "light": {
        const { type: _t, deviceId, ...set } = act;
        // Une action « lumière » sans réglage veut dire : l'allumer telle qu'elle était.
        const value = Object.values(set).some((v) => v !== undefined) ? set : { on: true };
        const sent = await this.deps.commands.send(deviceId, { action: "light", value }, origin);
        return `${device(deviceId).name} : ${lightText(sent.action.value)}`;
      }
      case "cover": {
        const ids = coverTargets(act, this.deps.devices());
        if (!ids.length) throw new Error(act.all ? "Aucun volet dans la maison" : "Aucun volet choisi");
        const what = coverText({ position: act.position });
        // Où est chaque volet avant l'ordre : c'est ce qui permettra de voir s'il a obéi.
        const before = new Map<string, number>();
        const note = (id: string) => {
          const at = this.coverAt(id);
          if (at !== null) before.set(id, at);
        };
        // Un seul volet : comme avant.
        if (ids.length === 1 && !act.all) {
          note(ids[0]!);
          const sent = await this.deps.commands.send(ids[0]!, { action: "cover", value: { position: act.position } }, origin);
          this.watchCovers(a, origin, act.position, before);
          return `${device(ids[0]!).name} : ${coverText(sent.action.value)}`;
        }
        // Plusieurs : l'un après l'autre ; un volet qui ne répond pas n'empêche pas les autres.
        const done: string[] = [];
        const failed: string[] = [];
        for (const [i, id] of ids.entries()) {
          if (i) await new Promise((r) => setTimeout(r, this.coverGapMs));
          const name = this.deps.devices().find((d) => d.id === id)?.name ?? id;
          try {
            note(id);
            await this.deps.commands.send(id, { action: "cover", value: { position: act.position } }, origin);
            done.push(name);
          } catch (err) {
            before.delete(id);
            failed.push(`${name} (${(err as Error).message})`);
          }
        }
        if (!done.length) throw new Error(`aucun volet n'a répondu : ${failed.join(" ; ")}`);
        this.watchCovers(a, origin, act.position, before);
        return `${done.length} volet${done.length > 1 ? "s" : ""} : ${what}${failed.length ? ` ; en échec : ${failed.join(" ; ")}` : ""}`;
      }
      case "notify": {
        const message = this.fill(act.message, ctx);
        await this.deps.notify({ at: this.now(), title: a.name, message, source: a.id, level: "alert" });
        return "alerte envoyée";
      }
      case "wait":
        await new Promise((r) => setTimeout(r, act.minutes * 60_000));
        return `attente ${act.minutes} min`;
      case "mode": {
        if (!this.deps.setHouseMode) throw new Error("Modes de la maison indisponibles");
        this.deps.setHouseMode(act.mode);
        return `maison en ${MODE_FR[act.mode]}`;
      }
    }
  }
}
