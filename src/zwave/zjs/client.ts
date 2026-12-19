import { EventEmitter } from "node:events";
import { statusName, valueKey, type EventMessage, type NodeState, type ResultMessage, type ServerMessage, type ServerVersion, type ValueId, type ValueState } from "./protocol.js";

/** Schéma demandé au serveur (borné par ce qu'il accepte). */
const WANTED_SCHEMA = 35;

export interface ZjsEvents {
  ready: [{ nodes: NodeState[]; version: ServerVersion }];
  disconnected: [string];
  /** Une valeur a changé (temps réel). */
  value: [{ nodeId: number; value: ValueState; time: number }];
  status: [{ nodeId: number; status: string; time: number }];
  "node-added": [NodeState];
  "node-removed": [{ nodeId: number }];
  /** Le nœud a fini son interview : on reprend son état complet. */
  "node-ready": [NodeState];
  /** Événements du contrôleur (inclusion, exclusion, S2…). */
  controller: [{ event: string; data: Record<string, unknown> }];
}

type WsLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  addEventListener(type: "open" | "message" | "close" | "error", fn: (ev: { data?: unknown; reason?: string; message?: string }) => void): void;
};

export interface ZjsClientOptions {
  url: string;
  /** Pour les tests : fabrique de WebSocket (global WebSocket de Node 22 par défaut). */
  createSocket?: (url: string) => WsLike;
  reconnectMs?: number;
  /** Délai laissé au serveur pour finir sa poignée de main avant de retenter (90 s). */
  handshakeMs?: number;
  timeoutMs?: number;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

export class ZjsError extends Error {
  constructor(
    message: string,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ZjsError";
  }
}

/**
 * Client du serveur WebSocket Z-Wave JS. Tient à jour une image du réseau
 * (nœuds, valeurs, statuts) et la diffuse en événements.
 */
export class ZjsClient extends EventEmitter<ZjsEvents> {
  private ws: WsLike | null = null;
  private seq = 0;
  private pending = new Map<string, { resolve: (r: unknown) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private closed = false;
  readonly nodes = new Map<number, NodeState>();
  version: ServerVersion | null = null;
  connected = false;
  lastError: string | null = null;

  constructor(private readonly opts: ZjsClientOptions) {
    super();
  }

  private log(level: "info" | "warn" | "error", msg: string) {
    this.opts.log?.(level, msg);
  }

  start() {
    this.closed = false;
    this.connect();
  }

  private connect() {
    const make = this.opts.createSocket ?? ((url: string) => new WebSocket(url) as unknown as WsLike);
    let ws: WsLike;
    try {
      ws = make(this.opts.url);
    } catch (err) {
      this.lastError = (err as Error).message;
      this.scheduleReconnect();
      return;
    }
    this.ws = ws;
    let over = false;
    /** Cette connexion est finie (fermée, refusée, ou muette) : on nettoie et on retentera. */
    const lost = (reason: string) => {
      if (over) return;
      over = true;
      clearTimeout(watchdog);
      const was = this.connected;
      this.connected = false;
      if (this.ws === ws) this.ws = null;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new ZjsError("Connexion Z-Wave JS fermée"));
      }
      this.pending.clear();
      if (was) {
        this.log("warn", `Z-Wave JS déconnecté${reason ? ` : ${reason}` : ""}`);
        this.emit("disconnected", reason);
      }
      try {
        ws.close();
      } catch {
        /* déjà fermée */
      }
      this.scheduleReconnect();
    };
    // Un port qui accepte la connexion sans jamais répondre ne doit pas bloquer NeoHome pour de bon.
    const watchdog = setTimeout(() => {
      if (this.connected) return;
      this.lastError = "Z-Wave JS ne répond pas";
      lost("");
    }, this.opts.handshakeMs ?? 90_000);
    watchdog.unref?.();
    ws.addEventListener("message", (ev) => !over && void this.onMessage(String(ev.data)));
    ws.addEventListener("close", (ev) => lost(ev.reason ?? ""));
    ws.addEventListener("error", (ev) => {
      if (over) return;
      this.lastError = ev.message ?? "erreur WebSocket";
      // Connexion refusée (le service de la clé met ~40 s à démarrer) : le WebSocket de Node ne
      // signale alors qu'une erreur, sans fermeture. Sans ceci, NeoHome ne réessayait jamais.
      if (!this.connected) lost("");
    });
  }

  private scheduleReconnect() {
    if (this.closed || this.reconnectTimer) return;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.connect();
    }, this.opts.reconnectMs ?? 5_000);
  }

  close() {
    this.closed = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
  }

  private async onMessage(text: string) {
    let msg: ServerMessage;
    try {
      msg = JSON.parse(text) as ServerMessage;
    } catch {
      return;
    }
    if (msg.type === "version") {
      this.version = msg;
      try {
        await this.command("set_api_schema", { schemaVersion: Math.max(msg.minSchemaVersion, Math.min(msg.maxSchemaVersion, WANTED_SCHEMA)) });
        const res = (await this.command("start_listening", {}, 60_000)) as { state?: { nodes?: NodeState[] } };
        this.nodes.clear();
        for (const n of res.state?.nodes ?? []) this.nodes.set(n.nodeId, n);
        this.connected = true;
        this.lastError = null;
        this.log("info", `Z-Wave JS ${msg.driverVersion} : ${this.nodes.size} nœuds`);
        this.emit("ready", { nodes: [...this.nodes.values()], version: msg });
      } catch (err) {
        this.lastError = (err as Error).message;
        this.log("error", `Z-Wave JS : démarrage impossible (${this.lastError})`);
        this.ws?.close();
      }
      return;
    }
    if (msg.type === "result") return this.onResult(msg);
    if (msg.type === "event") return this.onEvent(msg);
  }

  private onResult(msg: ResultMessage) {
    const p = this.pending.get(msg.messageId);
    if (!p) return;
    this.pending.delete(msg.messageId);
    clearTimeout(p.timer);
    if (msg.success) p.resolve(msg.result ?? {});
    else p.reject(new ZjsError(msg.zwaveErrorMessage ?? msg.message ?? msg.errorCode ?? "échec", msg.errorCode));
  }

  private upsertValue(nodeId: number, v: ValueId & { metadata?: ValueState["metadata"] }, value: unknown, withValue = true) {
    const node = this.nodes.get(nodeId);
    if (!node) return null;
    const key = valueKey(v);
    let cur = node.values.find((x) => valueKey(x) === key);
    if (!cur) {
      cur = { commandClass: v.commandClass, endpoint: v.endpoint ?? 0, property: v.property, propertyKey: v.propertyKey, metadata: v.metadata ?? { type: "any" } };
      node.values.push(cur);
    }
    if (v.metadata) cur.metadata = v.metadata;
    if (withValue) cur.value = value;
    return cur;
  }

  private onEvent(msg: EventMessage) {
    const e = msg.event;
    const now = Date.now();
    if (e.source === "node" && typeof e.nodeId === "number") {
      const args = (e.args ?? {}) as Record<string, unknown> & ValueId;
      switch (e.event) {
        case "value updated":
        case "value added":
        case "value notification": {
          const newValue = e.event === "value notification" ? args.value : args.newValue;
          const v = this.upsertValue(e.nodeId, args, newValue);
          if (v) this.emit("value", { nodeId: e.nodeId, value: v, time: now });
          return;
        }
        case "metadata updated":
          this.upsertValue(e.nodeId, { ...args, metadata: args.metadata as ValueState["metadata"] }, undefined, false);
          return;
        case "alive":
        case "dead":
        case "sleep":
        case "wake up": {
          const status = { alive: "Alive", dead: "Dead", sleep: "Asleep", "wake up": "Awake" }[e.event]!;
          const node = this.nodes.get(e.nodeId);
          if (node) node.status = ["Unknown", "Asleep", "Awake", "Dead", "Alive"].indexOf(status);
          this.emit("status", { nodeId: e.nodeId, status, time: now });
          return;
        }
        case "ready":
        case "interview completed": {
          const state = (e.nodeState ?? e.node) as NodeState | undefined;
          if (state?.values) this.nodes.set(e.nodeId, state);
          const n = this.nodes.get(e.nodeId);
          if (n) this.emit("node-ready", n);
          return;
        }
        default:
          return;
      }
    }
    if (e.source === "controller") {
      if (e.event === "node added") {
        const node = e.node as NodeState | undefined;
        if (node) {
          node.values ??= [];
          this.nodes.set(node.nodeId, node);
          this.emit("node-added", node);
        }
      } else if (e.event === "node removed") {
        const id = Number((e.node as { nodeId?: number } | undefined)?.nodeId);
        if (Number.isInteger(id)) {
          this.nodes.delete(id);
          this.emit("node-removed", { nodeId: id });
        }
      }
      const { source: _s, event: name, ...data } = e;
      this.emit("controller", { event: name, data });
    }
  }

  /** Envoie une commande et attend sa réponse. */
  command(command: string, params: Record<string, unknown> = {}, timeoutMs?: number): Promise<unknown> {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(new ZjsError("Z-Wave JS non connecté"));
    const messageId = String(++this.seq);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(messageId);
        reject(new ZjsError(`Pas de réponse de Z-Wave JS (${command})`));
      }, timeoutMs ?? this.opts.timeoutMs ?? 30_000);
      this.pending.set(messageId, { resolve, reject, timer });
      ws.send(JSON.stringify({ messageId, command, ...params }));
    });
  }

  /* ---------- Raccourcis ---------- */

  setValue(nodeId: number, valueId: ValueId, value: unknown) {
    return this.command("node.set_value", { nodeId, valueId, value });
  }

  async pollValue(nodeId: number, valueId: ValueId): Promise<unknown> {
    const r = (await this.command("node.poll_value", { nodeId, valueId }, 40_000)) as { value?: unknown };
    return r.value;
  }

  refreshValues(nodeId: number) {
    return this.command("node.refresh_values", { nodeId }, 60_000);
  }

  async ping(nodeId: number): Promise<boolean> {
    const r = (await this.command("node.ping", { nodeId }, 40_000)) as { responded?: boolean };
    return r.responded === true;
  }

  nodeStatus(nodeId: number): string {
    return statusName(this.nodes.get(nodeId)?.status);
  }
}
