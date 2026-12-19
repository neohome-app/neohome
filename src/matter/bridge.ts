import { EventEmitter } from "node:events";
import type { Action, ActionSet, CommandBackend } from "../commands/types.js";
import type { Device, DeviceKind } from "../devices.js";
import type { Ingest } from "../ingest.js";
import type { MatterServerInfo, MatterTransport } from "./connection.js";
import { decodeSetupCode, setupFingerprint } from "./payload.js";
import { actionSet, coverOps, CL, lightOps, nodeControls, nodeReadings, nodeTitle, normalizePairingCode, NodeView, readingKeys, suggestKind, type MatterNodeData, type MatterOp } from "./model.js";

export class MatterError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "MatterError";
  }
}

export interface MatterNodeView {
  nodeId: number;
  title: string;
  vendor: string | null;
  product: string | null;
  available: boolean;
  bridge: boolean;
  kind: DeviceKind;
  readings: string[];
  owner: { id: string; name: string } | null;
  /** Appairé pendant cette session de NeoHome. */
  isNew: boolean;
}

export interface MatterThreadView {
  /** Routeur de bordure Thread joignable (API REST d'OpenThread). */
  reachable: boolean;
  state: string | null;
  networkName: string | null;
  /** Les identifiants du réseau Thread ont été transmis au serveur Matter. */
  credentialsSet: boolean;
}

export interface MatterState {
  configured: true;
  connected: boolean;
  sdk: string | null;
  bluetooth: boolean;
  thread: MatterThreadView;
  commissioning: { active: boolean; startedAt: number | null };
  events: Array<{ t: number; level: "info" | "ok" | "warn" | "error"; msg: string }>;
  nodes: MatterNodeView[];
}

export interface MatterBridgeOptions {
  devices: () => Device[];
  ingest?: Ingest;
  /** API REST du routeur de bordure Thread (OpenThread), pour son jeu de données. */
  otbrUrl?: string;
  fetch?: typeof fetch;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
  now?: () => number;
  repeatMs?: number;
  /**
   * Mémoire « empreinte du code → appareil » (réglage de la maison) : elle permet de dire tout de suite
   * « cet appareil est déjà relié » quand on scanne à nouveau son code. Jamais le code lui-même.
   */
  codes?: { get: () => Record<string, number>; set: (codes: Record<string, number>) => void };
}

/** Ce que NeoHome sait déjà de l'appareil que désigne un code. */
export interface Recognized {
  /** L'appareil appairé avec ce même code, s'il est toujours là. */
  exact: MatterNodeView | null;
  /** Les appareils du même fabricant et du même modèle (le QR code le dit, pas le code à 11 chiffres). */
  sameModel: MatterNodeView[];
}

/** Durée maximale d'un appairage (Bluetooth, puis entrée dans le réseau Thread ou Wi-Fi). */
const COMMISSION_TIMEOUT_MS = 5 * 60_000;

/**
 * Client du serveur Matter : suit les nœuds appairés, traduit leurs attributs en lectures
 * NeoHome, appaire avec un code, et pilote lampes, prises, volets et thermostats.
 */
export class MatterBridge extends EventEmitter<{ change: [MatterState]; nodes: [] }> implements CommandBackend {
  readonly id = "matter";
  private nodes = new Map<number, MatterNodeData>();
  private recorded = new Map<string, { json: string; at: number }>();
  private fresh = new Set<number>();
  private events: MatterState["events"] = [];
  private commissioning: { startedAt: number; token: number } | null = null;
  private commissionSeq = 0;
  private thread: MatterThreadView = { reachable: false, state: null, networkName: null, credentialsSet: false };
  private readonly now: () => number;

  constructor(
    private readonly transport: MatterTransport,
    private readonly opts: MatterBridgeOptions,
  ) {
    super();
    this.now = opts.now ?? Date.now;
    transport.on("open", (info) => void this.onOpen(info));
    transport.on("close", () => this.changed());
    transport.on("event", (name, data) => {
      try {
        this.onEvent(name, data);
      } catch (err) {
        opts.log?.("error", `Matter : événement illisible ${name} (${(err as Error).message})`);
      }
    });
  }

  get connected(): boolean {
    return this.transport.connected;
  }

  /* ---------------- Réception ---------------- */

  private async onOpen(info: MatterServerInfo) {
    this.thread.credentialsSet = Boolean(info.thread_credentials_set);
    try {
      const list = await this.transport.command<MatterNodeData[]>("start_listening", {}, 120_000);
      this.nodes = new Map((list ?? []).map((n) => [Number(n.node_id), { ...n, node_id: Number(n.node_id) }]));
      const at = this.now();
      for (const n of this.nodes.values()) this.recordNode(n, at);
      this.emit("nodes");
    } catch (err) {
      this.push("error", `Lecture des appareils impossible : ${(err as Error).message}`);
    }
    void this.refreshThread();
    this.changed();
  }

  private onEvent(name: string, data: unknown) {
    const at = this.now();
    switch (name) {
      case "node_added":
      case "node_updated": {
        const n = data as MatterNodeData;
        const id = Number(n.node_id);
        const known = this.nodes.has(id);
        this.nodes.set(id, { ...n, node_id: id });
        if (name === "node_added" && !known) {
          this.fresh.add(id);
          this.push("ok", `${nodeTitle(new NodeView(n))} a rejoint NeoHome.`);
        }
        this.recordNode(this.nodes.get(id)!, at);
        this.emit("nodes");
        break;
      }
      case "node_removed": {
        const id = Number(data);
        this.nodes.delete(id);
        this.fresh.delete(id);
        this.push("warn", `L'appareil Matter ${id} a été retiré.`);
        this.emit("nodes");
        break;
      }
      case "attribute_updated": {
        const [nid, path, value] = data as [number, string, unknown];
        const n = this.nodes.get(Number(nid));
        if (!n) return;
        n.attributes[path] = value;
        this.recordNode(n, at);
        return; // pas de « change » : trop fréquent, les lectures suivent leur propre chemin
      }
      case "server_info_updated": {
        this.thread.credentialsSet = Boolean((data as MatterServerInfo).thread_credentials_set);
        break;
      }
      default:
        return;
    }
    this.changed();
  }

  private ownerOf(nodeId: number): Device | undefined {
    const id = String(nodeId);
    return this.opts.devices().find((d) => d.integration === "matter" && d.externalId === id);
  }

  private recordNode(n: MatterNodeData, at: number) {
    const dev = this.ownerOf(n.node_id);
    if (!dev) return;
    const readings: Record<string, unknown> = { ...nodeReadings(new NodeView(n)), nodeStatus: n.available ? "Alive" : "Dead" };
    const repeat = this.opts.repeatMs ?? 10 * 60_000;
    for (const [key, value] of Object.entries(readings)) {
      const k = `${dev.id}\u0000${key}`;
      const json = JSON.stringify(value);
      const prev = this.recorded.get(k);
      if (prev && prev.json === json && at - prev.at < repeat) continue;
      this.recorded.set(k, { json, at });
      this.opts.ingest?.recordReading(dev.id, key, value, at, "matter");
    }
  }

  /** Après l'ajout d'un appareil à la maison : enregistre son état actuel. */
  replay(nodeId: number): void {
    const n = this.nodes.get(nodeId);
    if (n) this.recordNode(n, this.now());
  }

  private push(level: MatterState["events"][number]["level"], msg: string) {
    this.events.push({ t: this.now(), level, msg });
    if (this.events.length > 30) this.events.splice(0, this.events.length - 30);
    this.opts.log?.(level === "error" ? "error" : level === "warn" ? "warn" : "info", `Matter : ${msg}`);
  }

  private changed() {
    this.emit("change", this.state());
  }

  /* ---------------- Thread ---------------- */

  private async otbr(path: string, accept: string): Promise<string | null> {
    if (!this.opts.otbrUrl) return null;
    const f = this.opts.fetch ?? fetch;
    try {
      const res = await f(`${this.opts.otbrUrl.replace(/\/+$/, "")}${path}`, { headers: { accept }, signal: AbortSignal.timeout(5_000) });
      if (!res.ok) return null;
      return await res.text();
    } catch {
      return null;
    }
  }

  /** État du routeur de bordure Thread (rôle, nom du réseau). */
  async refreshThread(): Promise<MatterThreadView> {
    const raw = await this.otbr("/node", "application/json");
    if (raw === null) this.thread = { ...this.thread, reachable: false, state: null, networkName: null };
    else {
      let j: Record<string, unknown> = {};
      try {
        j = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        /* réponse inattendue */
      }
      const s = j.State ?? j.state;
      const name = j.NetworkName ?? j.networkName;
      this.thread = { ...this.thread, reachable: true, state: typeof s === "string" ? s : typeof s === "number" ? String(s) : null, networkName: typeof name === "string" ? name : null };
    }
    this.thread.credentialsSet = Boolean(this.transport.info?.thread_credentials_set);
    this.changed();
    return this.thread;
  }

  /** Transmet au serveur Matter les identifiants du réseau Thread de la maison. */
  async syncThreadDataset(): Promise<boolean> {
    const hex = (await this.otbr("/node/dataset/active", "text/plain"))?.trim().replace(/^"|"$/g, "") ?? "";
    if (!/^[0-9a-f]{20,}$/i.test(hex)) return false;
    await this.transport.command("set_thread_dataset", { dataset: hex });
    this.thread.credentialsSet = true;
    return true;
  }

  /* ---------------- Appairage ---------------- */

  /**
   * Appaire un appareil avec son code (QR ou 11 chiffres). Rend la main tout de suite : la suite
   * (Bluetooth, réseau Thread, lecture des capacités) arrive dans le journal et la liste.
   */
  commission(code: string): string | null {
    if (!this.transport.connected) throw new MatterError("Le serveur Matter ne répond pas : vérifie qu'il tourne sur le Pi.", 503);
    if (this.commissioning) throw new MatterError("Un appairage est déjà en cours : attends qu'il se termine.", 409);
    let normalized: string;
    try {
      normalized = normalizePairingCode(code);
    } catch (err) {
      throw new MatterError((err as Error).message);
    }
    // Déjà relié ? Un appareil appairé ne s'annonce plus : le chercher trois minutes ne donnerait rien, et
    // laisserait croire à une panne. On le dit tout de suite.
    const payload = decodeSetupCode(normalized);
    const known = this.recognize(normalized);
    if (known.exact?.available) throw new MatterError(alreadyLinked(known.exact), 409);
    const notice = known.exact ? knownButSilent(known.exact) : known.sameModel.length ? sameModelNotice(known.sameModel) : null;
    const token = ++this.commissionSeq;
    const current = () => this.commissioning?.token === token;
    this.commissioning = { startedAt: this.now(), token };
    this.push("info", "Appairage lancé : garde l'appareil sous tension, à quelques mètres du Pi. Ça peut prendre une à deux minutes.");
    if (notice) this.push("warn", notice);
    this.changed();
    void (async () => {
      try {
        // Les identifiants Thread peuvent avoir changé (nouveau réseau) : on les renvoie à chaque fois.
        const thread = await this.syncThreadDataset().catch(() => false);
        if (!thread && this.opts.otbrUrl) this.push("warn", "Routeur Thread injoignable : seuls les appareils Wi-Fi ou déjà en réseau pourront s'appairer.");
        // Sans Bluetooth, seuls les appareils déjà sur le réseau (Wi-Fi, Ethernet) peuvent s'appairer.
        const networkOnly = !this.transport.info?.bluetooth_enabled;
        const n = await this.transport.command<MatterNodeData>("commission_with_code", { code: normalized, network_only: networkOnly }, COMMISSION_TIMEOUT_MS);
        const id = Number(n.node_id);
        if (payload) this.remember(setupFingerprint(payload), id);
        if (!this.nodes.has(id)) {
          this.nodes.set(id, { ...n, node_id: id });
          this.fresh.add(id);
          this.push("ok", `${nodeTitle(new NodeView(n))} est appairé : range-le dans une pièce.`);
          this.emit("nodes");
        }
      } catch (err) {
        // Annulé entre-temps : l'échec attendu ne mérite pas d'alerte.
        if (current()) this.push("error", `Appairage échoué : ${explain((err as Error).message)}`);
      } finally {
        if (current()) this.commissioning = null;
        this.changed();
      }
    })();
    return notice;
  }

  /** Ce code désigne-t-il un appareil que NeoHome connaît déjà ? Ne lance rien. */
  recognize(code: string): Recognized {
    let payload: ReturnType<typeof decodeSetupCode> = null;
    try {
      payload = decodeSetupCode(normalizePairingCode(code));
    } catch {
      /* code illisible : rien de connu */
    }
    if (!payload) return { exact: null, sameModel: [] };
    const id = this.opts.codes?.get()[setupFingerprint(payload)];
    const exactNode = id === undefined ? undefined : this.nodes.get(id);
    const sameModel =
      payload.vendorId === undefined || payload.productId === undefined
        ? []
        : [...this.nodes.values()].filter((n) => {
            const v = new NodeView(n);
            return n.node_id !== exactNode?.node_id && v.vendorId === payload.vendorId && v.productId === payload.productId;
          });
    return { exact: exactNode ? this.view(exactNode) : null, sameModel: sameModel.map((n) => this.view(n)) };
  }

  private remember(fingerprint: string, nodeId: number) {
    const store = this.opts.codes;
    if (!store) return;
    try {
      // Un appareil remis à zéro puis appairé à nouveau change de numéro : sa vieille empreinte suit.
      store.set({ ...store.get(), [fingerprint]: nodeId });
    } catch (err) {
      this.opts.log?.("warn", `Matter : empreinte du code non enregistrée (${(err as Error).message})`);
    }
  }

  private forget(nodeId: number) {
    const store = this.opts.codes;
    if (!store) return;
    try {
      const all = store.get();
      const kept = Object.fromEntries(Object.entries(all).filter(([, id]) => id !== nodeId));
      if (Object.keys(kept).length !== Object.keys(all).length) store.set(kept);
    } catch {
      /* sans gravité : une empreinte orpheline ne désigne plus personne */
    }
  }

  /**
   * Abandonne l'attente d'un appairage. Le serveur peut chercher encore un peu de son côté : si
   * l'appareil finit par répondre, il apparaît quand même dans la liste.
   */
  cancelCommission(): void {
    if (!this.commissioning) return;
    this.commissioning = null;
    this.push("info", "Appairage annulé.");
    this.changed();
  }

  async remove(nodeId: number): Promise<void> {
    this.need(nodeId);
    await this.transport.command("remove_node", { node_id: nodeId }, 60_000);
    this.nodes.delete(nodeId);
    this.forget(nodeId);
    this.push("info", `Appareil Matter ${nodeId} retiré.`);
    this.emit("nodes");
    this.changed();
  }

  private need(nodeId: number): MatterNodeData {
    const n = this.nodes.get(nodeId);
    if (!n) throw new MatterError("Appareil Matter inconnu", 404);
    return n;
  }

  /* ---------------- Vue ---------------- */

  node(nodeId: number): MatterNodeData | undefined {
    return this.nodes.get(nodeId);
  }

  view(n: MatterNodeData): MatterNodeView {
    const v = new NodeView(n);
    const owner = this.ownerOf(n.node_id);
    return {
      nodeId: n.node_id,
      title: nodeTitle(v),
      vendor: v.vendor,
      product: v.product,
      available: n.available,
      bridge: Boolean(n.is_bridge),
      kind: suggestKind(v),
      readings: readingKeys(v),
      owner: owner ? { id: owner.id, name: owner.name } : null,
      isNew: this.fresh.has(n.node_id),
    };
  }

  state(): MatterState {
    const info = this.transport.info;
    return {
      configured: true,
      connected: this.transport.connected,
      sdk: info?.sdk_version ?? null,
      bluetooth: Boolean(info?.bluetooth_enabled),
      thread: { ...this.thread },
      commissioning: { active: this.commissioning !== null, startedAt: this.commissioning?.startedAt ?? null },
      events: [...this.events],
      nodes: [...this.nodes.values()].map((n) => this.view(n)).sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.nodeId - b.nodeId),
    };
  }

  /* ---------------- Pilotage ---------------- */

  async actionsFor(device: Device): Promise<ActionSet> {
    const n = device.externalId ? this.nodes.get(Number(device.externalId)) : undefined;
    return n ? actionSet(nodeControls(new NodeView(n))) : {};
  }

  async send(device: Device, action: Action): Promise<void> {
    const n = device.externalId ? this.nodes.get(Number(device.externalId)) : undefined;
    if (!n) throw new MatterError(`${device.name} est inconnu du serveur Matter`, 404);
    if (!this.transport.connected) throw new MatterError("Le serveur Matter ne répond pas.", 503);
    const c = nodeControls(new NodeView(n));
    let ops: MatterOp[];
    try {
      if (action.action === "power" && c.onOff !== undefined) ops = [{ type: "command", ep: c.onOff, cluster: CL.onOff, command: action.value ? "On" : "Off" }];
      else if (action.action === "light" && (c.light || c.onOff !== undefined)) {
        const on = c.onOff !== undefined ? n.attributes[`${c.onOff}/${CL.onOff}/0`] : undefined;
        ops = lightOps(c, action.value, typeof on === "boolean" ? on : undefined);
      }
      else if (action.action === "cover" && c.cover) ops = coverOps(c, action.value);
      else if (action.action === "setpoint" && c.thermostat) ops = [{ type: "write", path: `${c.thermostat.ep}/${CL.thermostat}/18`, value: Math.round(action.value * 100) }];
      else if (action.action === "mode" && c.thermostat?.modes && (action.value === "off" || action.value === "heat")) ops = [{ type: "write", path: `${c.thermostat.ep}/${CL.thermostat}/28`, value: action.value === "off" ? 0 : 4 }];
      else throw new MatterError(`${device.name} ne sait pas faire cela`, 409);
    } catch (err) {
      if (err instanceof MatterError) throw err;
      throw new MatterError((err as Error).message, 409);
    }
    await this.run(n.node_id, `${action.action}`, ops);
  }

  /**
   * File par appareil : un ordre à la fois, et pendant qu'il part, seul le dernier ordre de même
   * nature attend (un curseur qu'on fait glisser n'envoie que sa position finale). Les ordres
   * remplacés sont considérés comme faits.
   */
  private queues = new Map<number, { busy: boolean; waiting: Map<string, { ops: MatterOp[]; done: Array<(e?: Error) => void> }> }>();

  private run(nodeId: number, slot: string, ops: MatterOp[]): Promise<void> {
    let q = this.queues.get(nodeId);
    if (!q) this.queues.set(nodeId, (q = { busy: false, waiting: new Map() }));
    const queue = q;
    return new Promise<void>((resolve, reject) => {
      const done = (e?: Error) => (e ? reject(e) : resolve());
      const prev = queue.waiting.get(slot);
      if (prev) prev.done.forEach((d) => d()); // remplacé : rien à envoyer pour lui
      queue.waiting.delete(slot); // le plus récent passe en dernier
      queue.waiting.set(slot, { ops, done: [done] });
      if (!queue.busy) void this.drain(nodeId, queue);
    });
  }

  private async drain(nodeId: number, q: { busy: boolean; waiting: Map<string, { ops: MatterOp[]; done: Array<(e?: Error) => void> }> }) {
    q.busy = true;
    try {
      while (q.waiting.size) {
        const [slot, job] = q.waiting.entries().next().value as [string, { ops: MatterOp[]; done: Array<(e?: Error) => void> }];
        q.waiting.delete(slot);
        try {
          for (const op of job.ops) {
            if (op.type === "command") await this.transport.command("device_command", { node_id: nodeId, endpoint_id: op.ep, cluster_id: op.cluster, command_name: op.command, payload: op.payload ?? {} }, 20_000);
            else await this.transport.command("write_attribute", { node_id: nodeId, attribute_path: op.path, value: op.value }, 20_000);
          }
          job.done.forEach((d) => d());
        } catch (err) {
          job.done.forEach((d) => d(err as Error));
        }
      }
    } finally {
      q.busy = false;
    }
  }

  close() {
    this.transport.close();
  }
}

/** « Lampe du salon » si l'appareil est rangé, sinon son nom de fabrique. */
const called = (n: MatterNodeView) => (n.owner ? `« ${n.owner.name} »` : n.title);

/** Même code, appareil joignable : rien à appairer. */
function alreadyLinked(n: MatterNodeView): string {
  return n.owner
    ? `Cet appareil est déjà relié à NeoHome : c'est ${called(n)}. Il n'y a rien à appairer.`
    : `Cet appareil est déjà relié à NeoHome (${n.title}). Il attend dans la liste des appareils trouvés : il ne reste qu'à le ranger dans une pièce.`;
}

/** Même code, mais l'appareil ne répond plus : on retente, en prévenant. */
function knownButSilent(n: MatterNodeView): string {
  return `NeoHome connaît déjà cet appareil (${called(n)}), mais il ne répond plus. Il a peut-être été remis à zéro : NeoHome tente de l'appairer à nouveau. Si ça réussit, retire l'ancien dans Réseau → Matter.`;
}

/** Même modèle, sans certitude que ce soit le même appareil : on cherche quand même. */
function sameModelNotice(nodes: MatterNodeView[]): string {
  const waiting = nodes.filter((n) => !n.owner);
  if (waiting.length) return `Un appareil de ce modèle est déjà relié à NeoHome et attend dans la liste (${waiting[0]!.title}). Si c'est celui-ci, range-le dans une pièce : inutile d'attendre. NeoHome cherche quand même, au cas où ce serait un deuxième.`;
  return `Un appareil de ce modèle est déjà installé (${nodes.map(called).join(", ")}). Si c'est celui-ci, il n'y a rien à faire. NeoHome cherche quand même, au cas où ce serait un deuxième.`;
}

/** Messages du serveur traduits pour un humain. */
function explain(msg: string): string {
  if (/timeout|timed out|à temps/i.test(msg)) return "l'appareil n'a pas répondu à temps. Rapproche-le du Pi, vérifie qu'il est en mode appairage (souvent : éteindre/rallumer) et recommence.";
  if (/no commissionable device|discovery of node/i.test(msg)) return "l'ampoule (ou l'appareil) n'a pas été trouvée en Bluetooth. Remets-la à zéro pour qu'elle s'annonce à nouveau, rapproche-la du Pi, et recommence.";
  if (/bluetooth|\bble\b/i.test(msg)) return `problème Bluetooth (${msg}). Vérifie que le Bluetooth du Pi est actif.`;
  if (/thread/i.test(msg)) return `problème de réseau Thread (${msg}). Vérifie que le routeur Thread tourne.`;
  if (/already|commissioned|fabric/i.test(msg)) return `${msg}. L'appareil est peut-être encore relié à une autre box : remets-le à zéro.`;
  return msg;
}
