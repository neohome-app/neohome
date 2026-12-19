import { EventEmitter } from "node:events";
import type { Action, ActionSet, CommandBackend, HeatMode } from "../../commands/types.js";
import type { Device } from "../../devices.js";
import { aliasesOf, brand, discoverEntities, guessKind, suggestedName, writeTarget, type EntitySpec } from "../../entities/discover.js";
import type { Ingest } from "../../ingest.js";
import { profileFor } from "../../profiles.js";
import type { EntityRow, Store } from "../../store/db.js";
import { AdminError, type NetworkAdmin, type NodeSummary, type Phase, type SessionEvent } from "../admin.js";
import type { ZjsClient } from "./client.js";
import { SECURITY_CLASS_NAMES, statusName, valueKey, type NodeState, type ValueId } from "./protocol.js";

/** Modes de thermostat Z-Wave (Thermostat Mode CC) ↔ modes NeoHome. */
const MODE_TO_ZWAVE: Record<HeatMode, number> = { off: 0, heat: 1, eco: 11, boost: 15 };

export interface ZwaveNetworkOptions {
  store: Store;
  ingest: Ingest;
  devices: () => Device[];
  /** Délai minimal entre deux lectures à la demande d'un même appareil (préserve les piles). */
  refreshMinMs?: number;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

/**
 * Le réseau Z-Wave vu par NeoHome, en direct (WebSocket Z-Wave JS) :
 * ingestion temps réel, entités découvertes, lecture à la demande,
 * pilotage natif et administration (inclusion S2, exclusion, ping…).
 */
export class ZwaveNetwork extends EventEmitter implements CommandBackend, NetworkAdmin {
  readonly id = "zwave";
  private lastRefresh = new Map<string, number>();
  private baseline = new Set<number>();
  private timer: NodeJS.Timeout | null = null;
  private pendingDsk = false;
  readonly session = {
    phase: "idle" as Phase,
    startedAt: null as number | null,
    endsAt: null as number | null,
    pin: null as string | null,
    granted: false,
    dskValidated: false,
    requested: [] as string[],
    added: [] as number[],
    removed: [] as number[],
    events: [] as SessionEvent[],
  };

  constructor(
    readonly client: ZjsClient,
    private readonly opts: ZwaveNetworkOptions,
  ) {
    super();
    client.on("ready", ({ nodes }) => this.onReady(nodes));
    client.on("value", ({ nodeId, value, time }) => this.ingestValue(nodeId, value, time));
    client.on("status", ({ nodeId, status, time }) => this.ingestStatus(nodeId, status, time));
    client.on("node-ready", (n) => this.syncEntities(n));
    client.on("node-added", (n) => this.markAdded(n.nodeId));
    client.on("node-removed", ({ nodeId }) => this.markRemoved(nodeId));
    client.on("controller", (e) => this.onController(e.event, e.data));
  }

  get enabled() {
    return true;
  }
  get connected() {
    return this.client.connected;
  }

  private deviceByNode(nodeId: number) {
    return this.opts.devices().find((d) => d.integration === "zwave" && d.nodeId === nodeId);
  }

  /* ---------- Ingestion ---------- */

  private onReady(nodes: NodeState[]) {
    const now = Date.now();
    // La clé donne la liste complète de ses nœuds : ceux qu'on avait en mémoire et qui n'y sont plus (essais
    // d'inclusion ratés, appareils retirés pendant que NeoHome était arrêté) sont des fantômes. On les oublie,
    // sauf s'ils portent encore un appareil de la maison : celui-là doit continuer à se signaler.
    const live = new Set(nodes.map((n) => n.nodeId));
    for (const id of this.opts.store.knownNodeIds()) if (!live.has(id) && !this.deviceByNode(id)) this.opts.store.forgetNode(id);
    for (const n of nodes) {
      this.ingestStatus(n.nodeId, statusName(n.status), now);
      this.syncEntities(n);
      const seen = typeof n.lastSeen === "string" || typeof n.lastSeen === "number" ? new Date(n.lastSeen).getTime() : NaN;
      // Sans date fiable, on n'écrase pas une lecture plus récente : on date au plus tôt.
      const time = Number.isFinite(seen) ? seen : 0;
      if (time) for (const v of n.values) this.ingestValue(n.nodeId, v, time);
    }
  }

  /** Crée les entités d'un appareil déjà au registre (en gardant les choix de l'utilisateur). */
  syncEntities(node: NodeState) {
    const d = this.deviceByNode(node.nodeId);
    if (!d) return;
    const specs = discoverEntities(node, d.kind);
    this.opts.store.saveEntities(d.id, specs.map(toRow));
  }

  private ingestStatus(nodeId: number, status: string, time: number) {
    this.opts.store.upsertNodeStatus(nodeId, status, time);
    const d = this.deviceByNode(nodeId);
    if (d) this.opts.ingest.recordReading(d.id, "nodeStatus", status, time, "zwave");
  }

  private ingestValue(nodeId: number, v: ValueId & { value?: unknown }, time: number) {
    if (v.value === undefined) return;
    this.opts.store.upsertValue({
      kind: "value",
      nodeId,
      nodeRef: String(nodeId),
      commandClass: v.commandClass,
      commandClassRaw: String(v.commandClass),
      endpoint: v.endpoint ?? 0,
      property: String(v.property),
      propertyKey: v.propertyKey === undefined ? null : String(v.propertyKey),
      value: v.value,
      time,
    });
    const d = this.deviceByNode(nodeId);
    if (!d) return;
    const key = valueKey(v);
    for (const e of this.opts.store.entities(d.id)) {
      const same = valueKey((e.ref as { valueId: ValueId }).valueId) === key;
      // Même mesure par un autre canal (puissance au capteur plutôt qu'au compteur) : on la prend aussi.
      const alias = !same && e.enabled && aliasesOf(e.key)?.(v) === true && typeof v.value === "number";
      if (same || alias) this.opts.ingest.recordReading(d.id, e.key, v.value, time, "zwave");
    }
  }

  /* ---------- Lecture à la demande ---------- */

  /**
   * Interroge l'appareil maintenant (température, consigne, état…). Les vannes Spirit et
   * Fibaro écoutent en permanence (FLiRS) : réponse en 1 à 2 s. Limité à une fois par minute.
   * `only` restreint la lecture à quelques informations (relance automatique d'une température
   * figée) : cette lecture partielle ne compte pas dans la limite d'une fois par minute.
   */
  async refresh(device: Device, force = false, only?: readonly string[]): Promise<{ refreshed: string[]; skipped?: string }> {
    if (device.integration !== "zwave" || device.nodeId === null) return { refreshed: [], skipped: "pas un appareil Z-Wave" };
    const node = this.client.nodes.get(device.nodeId);
    if (!node) return { refreshed: [], skipped: "nœud absent du réseau" };
    const last = this.lastRefresh.get(device.id) ?? 0;
    if (!force && !only && Date.now() - last < (this.opts.refreshMinMs ?? 60_000)) return { refreshed: [], skipped: "lu il y a moins d'une minute" };
    if (node.isListening === false && !node.isFrequentListening) return { refreshed: [], skipped: "appareil endormi : il enverra ses valeurs à son réveil" };
    if (!only) this.lastRefresh.set(device.id, Date.now());
    const wanted = this.opts.store
      .entities(device.id)
      .filter((e) => e.enabled && (e.category === "primary" || e.category === "control" || e.category === "sensor") && (!only || only.includes(e.key)));
    const refreshed: string[] = [];
    // La puissance au capteur se lit aussi (le compteur d'une prise Fibaro peut rester figé).
    const extra = wanted.flatMap((e) => {
      const alias = aliasesOf(e.key);
      const own = valueKey((e.ref as { valueId: ValueId }).valueId);
      return alias ? node.values.filter((v) => alias(v) && valueKey(v) !== own).map((v) => ({ ...e, ref: { ...(e.ref as object), valueId: { commandClass: v.commandClass, endpoint: v.endpoint ?? 0, property: v.property, propertyKey: v.propertyKey } } })) : [];
    });
    for (const e of [...wanted, ...extra]) {
      const id = (e.ref as { valueId: ValueId }).valueId;
      try {
        const value = await this.client.pollValue(device.nodeId, id);
        if (value !== undefined) {
          this.ingestValue(device.nodeId, { ...id, value }, Date.now());
          refreshed.push(e.key);
        }
      } catch {
        /* une valeur qui ne répond pas n'empêche pas les autres */
      }
    }
    return { refreshed };
  }

  /* ---------- Pilotage natif ---------- */

  private entity(device: Device, key: string): EntityRow | undefined {
    return this.opts.store.entities(device.id).find((e) => e.key === key);
  }

  async actionsFor(device: Device): Promise<ActionSet> {
    const set: ActionSet = {};
    const sp = this.entity(device, "setpoint");
    if (sp?.writable) {
      const p = profileFor(device);
      set.setpoint = p ? { ...p.setpoint } : { min: sp.min ?? 5, max: sp.max ?? 30, step: 0.5 };
    }
    const mode = this.entity(device, "mode");
    if (mode?.writable) {
      const states = Object.keys(mode.states ?? { 0: "", 1: "" }).map(Number);
      const allowed = profileFor(device)?.modes ?? (["heat", "eco", "boost", "off"] as HeatMode[]);
      const modes = (["heat", "eco", "boost", "off"] as HeatMode[]).filter((m) => allowed.includes(m) && states.includes(MODE_TO_ZWAVE[m]));
      if (modes.length) set.modes = modes;
    }
    if (this.entity(device, "on")) set.power = true;
    return set;
  }

  async send(device: Device, a: Action): Promise<void> {
    if (device.nodeId === null) throw new Error("Appareil sans nœud Z-Wave");
    const key = a.action === "setpoint" ? "setpoint" : a.action === "mode" ? "mode" : "on";
    const e = this.entity(device, key);
    if (!e) throw new Error("Action non disponible sur cet appareil");
    const target = writeTarget({ key: e.key, ref: e.ref as EntitySpec["ref"] });
    const value = a.action === "mode" ? MODE_TO_ZWAVE[a.value] : a.value;
    await this.client.setValue(device.nodeId, target, value);
  }

  /** Écrit une valeur quelconque (réglage avancé d'une entité modifiable). */
  async writeEntity(device: Device, key: string, value: unknown) {
    const e = this.entity(device, key);
    if (!e?.writable || device.nodeId === null) throw new AdminError("Valeur non modifiable", 409);
    await this.client.setValue(device.nodeId, writeTarget({ key: e.key, ref: e.ref as EntitySpec["ref"] }), value);
  }

  /* ---------- Administration ---------- */

  private event(level: SessionEvent["level"], msg: string) {
    this.session.events.push({ t: Date.now(), level, msg });
    if (this.session.events.length > 60) this.session.events.shift();
    this.emit("change");
  }

  summarize(n: NodeState): NodeSummary & { kind: string; suggestedName: string; securityLabel: string } {
    return {
      id: n.nodeId,
      name: n.name ?? null,
      location: n.location ?? null,
      manufacturer: brand(n.deviceConfig?.manufacturer) ?? null,
      product: n.deviceConfig?.description ?? n.deviceConfig?.label ?? n.label ?? null,
      status: statusName(n.status),
      interviewStage: n.interviewStage === undefined ? null : String(n.interviewStage),
      ready: n.ready === true,
      security: n.highestSecurityClass === undefined ? null : (SECURITY_CLASS_NAMES[n.highestSecurityClass] ?? null),
      securityLabel: n.highestSecurityClass === undefined ? "inconnue" : (SECURITY_CLASS_NAMES[n.highestSecurityClass] ?? "inconnue"),
      battery: n.isListening === false,
      failed: statusName(n.status) === "Dead",
      controller: n.isControllerNode === true,
      lastActive: typeof n.lastSeen === "number" ? n.lastSeen : typeof n.lastSeen === "string" ? new Date(n.lastSeen).getTime() : null,
      kind: guessKind(n),
      suggestedName: suggestedName(n),
    };
  }

  async nodes(): Promise<NodeSummary[]> {
    return [...this.client.nodes.values()].sort((a, b) => a.nodeId - b.nodeId).map((n) => this.summarize(n));
  }

  /** Ce qu'un nœud propose, pour l'écran « garder / masquer » avant l'ajout à la maison. */
  preview(nodeId: number) {
    const n = this.client.nodes.get(nodeId);
    if (!n) throw new AdminError("Nœud inconnu", 404);
    const kind = guessKind(n);
    return { node: this.summarize(n), kind, entities: discoverEntities(n, kind) };
  }

  state() {
    const s = this.session;
    return {
      enabled: true,
      connected: this.client.connected,
      mode: "direct",
      driver: this.client.version?.driverVersion ?? null,
      session: { ...s, pin: s.pin ? "•••••" : null, hasPin: Boolean(s.pin), waitingPin: this.pendingDsk && !s.pin },
      nodes: { at: Date.now(), nodes: [...this.client.nodes.values()].sort((a, b) => a.nodeId - b.nodeId).map((n) => this.summarize(n)) },
    };
  }

  private reset(phase: Phase, ms: number) {
    Object.assign(this.session, { phase, startedAt: Date.now(), endsAt: Date.now() + ms, granted: false, dskValidated: false, requested: [], added: [], removed: [], events: [] });
    this.pendingDsk = false;
    this.baseline = new Set(this.client.nodes.keys());
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.stop("Expirée (délai écoulé)"), ms);
  }

  async startInclusion(pin?: string | null) {
    if (this.session.phase !== "idle") throw new AdminError(`Une ${this.session.phase} est déjà en cours`, 409);
    this.session.pin = pin ? this.cleanPin(pin) : null;
    await this.client.command("controller.begin_inclusion", { options: { strategy: 0 } });
    this.reset("inclusion", 4 * 60_000);
    this.event("info", "Inclusion lancée : fais un triple-clic sur l'appareil");
  }

  async startExclusion() {
    if (this.session.phase !== "idle") throw new AdminError(`Une ${this.session.phase} est déjà en cours`, 409);
    await this.client.command("controller.begin_exclusion", {});
    this.reset("exclusion", 3 * 60_000);
    this.event("info", "Exclusion lancée : fais un triple-clic sur l'appareil");
  }

  async stop(reason = "Arrêtée") {
    const phase = this.session.phase;
    if (phase === "idle") return;
    this.session.phase = "idle";
    this.session.endsAt = Date.now();
    if (this.timer) clearTimeout(this.timer);
    const done = this.session.added.length || this.session.removed.length;
    if (!done) await this.client.command(phase === "inclusion" ? "controller.stop_inclusion" : "controller.stop_exclusion", {}).catch(() => {});
    this.event("info", `${phase === "inclusion" ? "Inclusion" : "Exclusion"} ${reason.toLowerCase()}`);
  }

  private cleanPin(pin: string) {
    const clean = pin.replace(/\D/g, "");
    if (clean.length !== 5) throw new AdminError("Le code S2 fait 5 chiffres (début du DSK sur l'étiquette)");
    return clean;
  }

  setPin(pin: string) {
    this.session.pin = this.cleanPin(pin);
    this.event("info", "Code S2 enregistré");
    if (this.pendingDsk) void this.sendPin();
  }

  private async sendPin() {
    if (!this.session.pin) return;
    try {
      await this.client.command("controller.validate_dsk_and_enter_pin", { pin: this.session.pin });
      this.pendingDsk = false;
      this.session.dskValidated = true;
      this.event("ok", "Code S2 accepté");
    } catch (err) {
      this.event("error", `Code S2 refusé : ${(err as Error).message}`);
    }
  }

  private async onController(name: string, data: Record<string, unknown>) {
    if (name === "grant security classes") {
      const req = (data.requested ?? {}) as { securityClasses?: number[]; clientSideAuth?: boolean };
      this.session.requested = (req.securityClasses ?? []).map((c) => SECURITY_CLASS_NAMES[c] ?? String(c));
      try {
        // On accorde exactement ce que l'appareil demande.
        await this.client.command("controller.grant_security_classes", { inclusionGrant: { securityClasses: req.securityClasses ?? [], clientSideAuth: req.clientSideAuth ?? false } });
        this.session.granted = true;
        this.event("ok", `Sécurité accordée : ${this.session.requested.join(", ") || "aucune"}`);
      } catch (err) {
        this.event("error", `Sécurité refusée : ${(err as Error).message}`);
      }
    } else if (name === "validate dsk and enter pin") {
      this.pendingDsk = true;
      if (this.session.pin) await this.sendPin();
      else this.event("warn", "L'appareil demande son code S2 : saisis les 5 premiers chiffres du DSK");
    } else if (name === "inclusion started" || name === "exclusion started") {
      /* déjà annoncé */
    } else if (/failed|aborted/.test(name)) {
      this.event("error", name === "inclusion aborted" ? "Inclusion interrompue" : `Échec : ${name}`);
    }
  }

  private markAdded(nodeId: number) {
    if (this.session.added.includes(nodeId)) return;
    this.session.added.push(nodeId);
    this.event("ok", `Nouvel appareil : nœud ${nodeId} 🎉 Interview en cours…`);
    if (this.session.phase === "inclusion") void this.stop("Terminée");
  }

  private markRemoved(nodeId: number) {
    // Sorti du réseau : il ne doit plus ressortir comme « nœud hors service » dans Santé.
    if (!this.deviceByNode(nodeId)) this.opts.store.forgetNode(nodeId);
    if (!this.session.removed.includes(nodeId)) this.session.removed.push(nodeId);
    this.event("ok", `Nœud ${nodeId} retiré du réseau`);
    if (this.session.phase === "exclusion") void this.stop("Terminée");
  }

  async ping(node: number) {
    return this.client.ping(node);
  }
  async reinterview(node: number) {
    await this.client.command("node.refresh_info", { nodeId: node }, 60_000);
  }
  async removeFailed(node: number) {
    await this.client.command("controller.remove_failed_node", { nodeId: node }, 90_000);
    this.markRemoved(node);
  }

  close() {
    if (this.timer) clearTimeout(this.timer);
    this.client.close();
  }
}

export function toRow(e: EntitySpec): EntityRow {
  return { key: e.key, label: e.label, category: e.category, enabled: e.enabled, writable: e.writable, type: e.type, unit: e.unit, min: e.min, max: e.max, states: e.states, ref: e.ref };
}
