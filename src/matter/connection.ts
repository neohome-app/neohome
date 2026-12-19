import { EventEmitter } from "node:events";

/**
 * Connexion WebSocket à matter-server (le contrôleur Matter du projet matter.js, qui parle le
 * même protocole que python-matter-server) : des commandes `{message_id, command, args}`, des
 * réponses `{message_id, result}` ou `{message_id, error_code, details}`, et des événements
 * `{event, data}`. Le premier message reçu décrit le serveur.
 */

export interface MatterServerInfo {
  fabric_id?: number;
  schema_version?: number;
  min_supported_schema_version?: number;
  sdk_version?: string;
  thread_credentials_set?: boolean;
  wifi_credentials_set?: boolean;
  bluetooth_enabled?: boolean;
}

export interface MatterTransport extends EventEmitter<{ open: [MatterServerInfo]; close: []; event: [string, unknown] }> {
  readonly connected: boolean;
  readonly info: MatterServerInfo | null;
  command<T = unknown>(command: string, args?: Record<string, unknown>, timeoutMs?: number): Promise<T>;
  close(): void;
}

export class MatterServerError extends Error {
  constructor(
    message: string,
    readonly code: number | null = null,
  ) {
    super(message);
    this.name = "MatterServerError";
  }
}

interface Pending {
  resolve: (v: unknown) => void;
  reject: (e: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
}

type WsLike = {
  readyState: number;
  onopen: ((e: unknown) => void) | null;
  onclose: ((e: unknown) => void) | null;
  onerror: ((e: unknown) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  send(data: string): void;
  close(): void;
};

/** Les grands entiers (identifiants de fabric 64 bits) deviennent des textes plutôt que d'être arrondis. */
export function parseJson(text: string): unknown {
  return JSON.parse(text.replace(/([:\[,]\s*)(\d{16,})(?=\s*[,}\]])/g, (m, pre: string, digits: string) => (Number.isSafeInteger(Number(digits)) ? m : `${pre}"${digits}"`)));
}

export class MatterConnection extends EventEmitter<{ open: [MatterServerInfo]; close: []; event: [string, unknown] }> implements MatterTransport {
  private ws: WsLike | null = null;
  private serverInfo: MatterServerInfo | null = null;
  private pending = new Map<string, Pending>();
  private seq = 0;
  private stopped = false;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private delay = 2_000;

  constructor(
    private readonly url: string,
    private readonly opts: { log?: (level: "info" | "warn" | "error", msg: string) => void; factory?: (url: string) => WsLike } = {},
  ) {
    super();
    this.open();
  }

  get connected(): boolean {
    return this.ws?.readyState === 1 && this.serverInfo !== null;
  }
  get info(): MatterServerInfo | null {
    return this.serverInfo;
  }

  private open() {
    if (this.stopped) return;
    let ws: WsLike;
    try {
      ws = this.opts.factory ? this.opts.factory(this.url) : (new WebSocket(this.url) as unknown as WsLike);
    } catch (err) {
      this.opts.log?.("warn", `Matter : connexion impossible à ${this.url} (${(err as Error).message})`);
      return this.later();
    }
    this.ws = ws;
    let dropped = false;
    // Une connexion refusée ne déclenche parfois qu'« error » (WebSocket de Node), sans « close » :
    // les deux mènent ici, une seule fois.
    const drop = () => {
      if (dropped || this.ws !== ws) return;
      dropped = true;
      clearTimeout(guard);
      const was = this.serverInfo !== null;
      this.ws = null;
      this.serverInfo = null;
      for (const [id, p] of this.pending) {
        if (p.timer) clearTimeout(p.timer);
        p.reject(new MatterServerError("Connexion au serveur Matter perdue"));
        this.pending.delete(id);
      }
      if (was) {
        this.opts.log?.("warn", "Matter : connexion au serveur perdue, nouvelle tentative…");
        this.emit("close");
      }
      try {
        ws.close();
      } catch {
        /* déjà fermée */
      }
      this.later();
    };
    // Pas de réponse du serveur en 20 s : on recommence.
    const guard = setTimeout(() => {
      if (!this.serverInfo) drop();
    }, 20_000);
    ws.onmessage = (e) => this.onMessage(typeof e.data === "string" ? e.data : String(e.data));
    ws.onclose = drop;
    ws.onerror = drop;
  }

  private later() {
    if (this.stopped || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.open();
    }, this.delay);
    this.delay = Math.min(this.delay * 2, 30_000);
  }

  private onMessage(text: string) {
    let msg: Record<string, unknown>;
    try {
      msg = parseJson(text) as Record<string, unknown>;
    } catch {
      return;
    }
    if (!this.serverInfo) {
      this.serverInfo = msg as MatterServerInfo;
      this.delay = 2_000;
      this.opts.log?.("info", `Matter : connecté au serveur (SDK ${this.serverInfo.sdk_version ?? "?"})`);
      this.emit("open", this.serverInfo);
      return;
    }
    if (typeof msg.event === "string") {
      if (msg.event === "server_info_updated") this.serverInfo = msg.data as MatterServerInfo;
      this.emit("event", msg.event, msg.data);
      return;
    }
    const id = typeof msg.message_id === "string" ? msg.message_id : msg.message_id !== undefined ? String(msg.message_id) : null;
    const p = id ? this.pending.get(id) : undefined;
    if (!id || !p) return;
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    if ("error_code" in msg) p.reject(new MatterServerError(typeof msg.details === "string" && msg.details ? msg.details : `Erreur du serveur Matter (${String(msg.error_code)})`, typeof msg.error_code === "number" ? msg.error_code : null));
    else p.resolve(msg.result);
  }

  command<T = unknown>(command: string, args: Record<string, unknown> = {}, timeoutMs = 30_000): Promise<T> {
    const ws = this.ws;
    if (!ws || !this.connected) return Promise.reject(new MatterServerError("Le serveur Matter ne répond pas"));
    const id = `nh${++this.seq}`;
    return new Promise<T>((resolve, reject) => {
      const timer = timeoutMs > 0 ? setTimeout(() => {
        this.pending.delete(id);
        reject(new MatterServerError(`Le serveur Matter n'a pas répondu à temps (${command})`));
      }, timeoutMs) : null;
      this.pending.set(id, { resolve: resolve as (v: unknown) => void, reject, timer });
      ws.send(JSON.stringify({ message_id: id, command, args }));
    });
  }

  close() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.ws?.close();
    this.ws = null;
  }
}
