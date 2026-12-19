import { EventEmitter } from "node:events";
import { request as httpRequest, type ClientRequest, type IncomingMessage } from "node:http";
import WebSocket from "ws";
import type { Store } from "../store/db.js";

/**
 * Accès à distance sans réglage de box : NeoHome ouvre lui-même une connexion sortante vers le
 * relais (un tunnel WebSocket) et la garde ouverte. Les requêtes des applis arrivent par là ;
 * NeoHome se les adresse à lui-même, sur cette machine, et renvoie la réponse dans le tunnel.
 *
 * Le relais ne remplace pas la connexion à NeoHome : compte et mot de passe sont demandés comme
 * en local. L'accès à distance est éteint par défaut ; seul un administrateur l'allume.
 */

export interface RemoteAccess {
  relay: string;
  id: string;
  secret: string;
  enabled: boolean;
}

export interface RemoteState {
  /** Un relais est prévu sur cette installation. */
  available: boolean;
  enabled: boolean;
  connected: boolean;
  /** Lien à ouvrir dans un navigateur. */
  address: string | null;
  /** Adresse à donner aux applis (iPhone, télé). */
  appAddress: string | null;
  error: string | null;
  /** Pourquoi l'accès à distance ne peut pas être allumé ici (null : rien ne s'y oppose). */
  blocked: string | null;
}

export interface RemoteTunnelOptions {
  store: Store;
  /** Adresse du relais (https://…), vide pour ne pas proposer l'accès à distance. */
  relayUrl: string;
  /** Port de NeoHome sur cette machine. */
  localPort: number;
  houseName: () => string;
  /** Raison de refuser l'accès à distance, s'il y en a une (installation sans comptes, par exemple). */
  blocked?: () => string | null;
  fetch?: typeof fetch;
  retryMs?: { min: number; max: number };
  log?: { info: (m: string) => void; warn: (m: string) => void };
}

const SETTING = "remote.access";

/**
 * Le relais de l'éditeur a changé de nom le 18/12/2026 (relais.neovation.fr → relais.neohome.fr) : c'est
 * le même relais, avec les mêmes inscriptions. Une maison inscrite sous l'ancien nom garde donc son
 * identifiant et son secret, et son adresse suit le nouveau nom. Sans ça, elle se réinscrirait et
 * changerait d'adresse, ce qui couperait toute la famille.
 */
const RELAY_RENAMED: Record<string, string> = { "https://relais.neovation.fr": "https://relais.neohome.fr" };
/** L'adresse d'un relais, sous son nom d'aujourd'hui et sans barre finale. */
export function relayNow(url: string): string {
  const u = url.replace(/\/+$/, "");
  return RELAY_RENAMED[u] ?? u;
}
const HOP = new Set(["connection", "keep-alive", "transfer-encoding", "upgrade", "te", "trailer", "proxy-authorization", "proxy-authenticate", "proxy-connection"]);

export class RemoteTunnel extends EventEmitter<{ change: [] }> {
  private ws: WebSocket | null = null;
  private connected = false;
  private error: string | null = null;
  private retry: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;
  private lastBeat = 0;
  private delay: number;
  private stopped = true;
  private local = new Map<number, ClientRequest>();

  constructor(private readonly opts: RemoteTunnelOptions) {
    super();
    this.delay = opts.retryMs?.min ?? 2_000;
  }

  private get access(): RemoteAccess | null {
    const a = this.opts.store.setting<RemoteAccess | null>(SETTING, null);
    if (!a) return null;
    // Inscription faite sous l'ancien nom du relais : on la range sous le nouveau, une fois pour toutes.
    const relay = relayNow(a.relay);
    if (relay === a.relay) return a;
    const moved = { ...a, relay };
    this.opts.store.setSetting(SETTING, moved);
    this.opts.log?.info(`accès à distance : le relais s'appelle maintenant ${relay}, inscription gardée`);
    return moved;
  }
  private get relay(): string {
    return relayNow(this.opts.relayUrl);
  }

  state(): RemoteState {
    const a = this.access;
    const on = Boolean(a?.enabled && a.relay === this.relay);
    return { available: Boolean(this.relay), enabled: on, connected: on && this.connected, address: on ? `${a!.relay}/m/${a!.id}/` : null, appAddress: on ? `${a!.relay}/m/${a!.id}` : null, error: on ? this.error : null, blocked: this.opts.blocked?.() ?? null };
  }

  start() {
    this.stopped = false;
    if (this.state().enabled) this.connect();
  }

  stop() {
    this.stopped = true;
    this.close();
  }

  /** Allume l'accès à distance : inscrit la maison au relais la première fois, puis ouvre le tunnel. */
  async enable(): Promise<RemoteState> {
    if (!this.relay) throw Object.assign(new Error("Aucun relais n'est prévu sur cette installation"), { status: 409 });
    const blocked = this.opts.blocked?.();
    if (blocked) throw Object.assign(new Error(blocked), { status: 409 });
    let a = this.access;
    if (!a || a.relay !== this.relay) {
      let res: Response;
      try {
        res = await (this.opts.fetch ?? fetch)(`${this.relay}/v1/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: this.opts.houseName() }), signal: AbortSignal.timeout(15_000) });
      } catch (e) {
        throw Object.assign(new Error(`Le relais ne répond pas (${(e as Error).message})`), { status: 502 });
      }
      const body = (await res.json().catch(() => null)) as { id?: string; secret?: string; error?: string } | null;
      if (!res.ok || !body?.id || !body.secret) throw Object.assign(new Error(body?.error ?? `Le relais refuse l'inscription (${res.status})`), { status: 502 });
      a = { relay: this.relay, id: body.id, secret: body.secret, enabled: false };
    }
    this.opts.store.setSetting(SETTING, { ...a, enabled: true });
    this.error = null;
    this.close();
    this.stopped = false;
    this.connect();
    this.emit("change");
    return this.state();
  }

  /** Éteint l'accès à distance. L'inscription est gardée : rallumer redonne la même adresse. */
  disable(): RemoteState {
    const a = this.access;
    if (a) this.opts.store.setSetting(SETTING, { ...a, enabled: false });
    this.close();
    this.emit("change");
    return this.state();
  }

  private close() {
    if (this.retry) clearTimeout(this.retry);
    if (this.watchdog) clearInterval(this.watchdog);
    this.retry = this.watchdog = null;
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    ws?.removeAllListeners();
    ws?.on("error", () => {});
    ws?.terminate();
    for (const r of this.local.values()) r.destroy();
    this.local.clear();
  }

  private connect() {
    const a = this.access;
    if (this.stopped || !a?.enabled || this.ws) return;
    const ws = new WebSocket(`${a.relay.replace(/^http/, "ws")}/v1/tunnel`, { headers: { "x-neohome-house": a.id, "x-neohome-secret": a.secret }, handshakeTimeout: 15_000, maxPayload: 64 * 1024 * 1024 });
    this.ws = ws;
    const lost = (why: string) => {
      if (this.ws !== ws) return;
      const was = this.connected;
      this.close();
      this.error = why;
      if (was) this.opts.log?.warn(`Accès à distance : ${why}`);
      if (!this.stopped && this.access?.enabled) {
        this.retry = setTimeout(() => ((this.retry = null), this.connect()), this.delay);
        this.retry.unref?.();
        this.delay = Math.min(this.delay * 2, this.opts.retryMs?.max ?? 60_000);
      }
      this.emit("change");
    };
    ws.on("open", () => {
      this.connected = true;
      this.error = null;
      this.delay = this.opts.retryMs?.min ?? 2_000;
      this.lastBeat = Date.now();
      // Le relais envoie un signe de vie toutes les 25 s : sans nouvelles pendant 70 s, on rouvre le tunnel.
      this.watchdog = setInterval(() => Date.now() - this.lastBeat > 70_000 && lost("le relais ne donne plus signe de vie"), 10_000);
      this.watchdog.unref?.();
      this.opts.log?.info("Accès à distance : tunnel ouvert");
      this.emit("change");
    });
    ws.on("ping", () => (this.lastBeat = Date.now()));
    ws.on("unexpected-response", (_req, res) => lost(res.statusCode === 401 ? "le relais ne reconnaît plus cette maison" : `le relais répond ${res.statusCode}`));
    ws.on("error", (e) => lost(`relais injoignable (${e.message})`));
    ws.on("close", () => lost("tunnel fermé"));
    ws.on("message", (data: Buffer, isBinary: boolean) => {
      this.lastBeat = Date.now();
      if (isBinary) {
        if (data.length >= 5 && data[0] === 1) this.local.get(data.readUInt32BE(1))?.write(data.subarray(5));
        return;
      }
      let m: { t: string; id: number; method?: string; path?: string; headers?: Array<[string, string]>; body?: boolean };
      try {
        m = JSON.parse(data.toString("utf8"));
      } catch {
        return;
      }
      if (m.t === "req") this.serve(ws, m);
      else if (m.t === "end") this.local.get(m.id)?.end();
      else if (m.t === "abort") (this.local.get(m.id)?.destroy(), this.local.delete(m.id));
    });
  }

  /** Une requête arrivée par le tunnel : NeoHome se l'adresse à lui-même et renvoie la réponse. */
  private serve(ws: WebSocket, m: { id: number; method?: string; path?: string; headers?: Array<[string, string]>; body?: boolean }) {
    const say = (o: object) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
    const path = String(m.path ?? "/");
    if (!path.startsWith("/")) return void say({ t: "err", id: m.id, error: "Adresse invalide" });
    const headers: Record<string, string | string[]> = {};
    for (const [k, v] of m.headers ?? []) {
      const key = String(k).toLowerCase();
      if (HOP.has(key) || key === "host") continue;
      headers[key] = headers[key] === undefined ? v : ([] as string[]).concat(headers[key]!, v);
    }
    // NeoHome compare l'origine de la page à l'hôte demandé : on lui présente l'hôte public, celui du relais.
    const publicHost = headers["x-forwarded-host"];
    if (typeof publicHost === "string" && publicHost) headers.host = publicHost;
    const req = httpRequest({ host: "127.0.0.1", port: this.opts.localPort, method: m.method ?? "GET", path, headers });
    this.local.set(m.id, req);
    const done = () => this.local.get(m.id) === req && this.local.delete(m.id);
    req.on("response", (res: IncomingMessage) => {
      const pairs: Array<[string, string]> = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) if (!HOP.has(res.rawHeaders[i]!.toLowerCase())) pairs.push([res.rawHeaders[i]!, res.rawHeaders[i + 1]!]);
      say({ t: "res", id: m.id, status: res.statusCode, headers: pairs });
      res.on("data", (chunk: Buffer) => {
        if (ws.readyState !== WebSocket.OPEN) return void res.destroy();
        const head = Buffer.alloc(5);
        head.writeUInt8(2, 0);
        head.writeUInt32BE(m.id, 1);
        ws.send(Buffer.concat([head, chunk]));
        // Tunnel plus lent que NeoHome (vidéo, gros téléchargement) : on attend qu'il se vide.
        if (ws.bufferedAmount > 4 * 1024 * 1024) {
          res.pause();
          const wait = setInterval(() => {
            if (ws.readyState !== WebSocket.OPEN) return clearInterval(wait), void res.destroy();
            if (ws.bufferedAmount < 1024 * 1024) (clearInterval(wait), res.resume());
          }, 50);
        }
      });
      res.on("end", () => (done(), say({ t: "end", id: m.id })));
      res.on("error", () => (done(), say({ t: "err", id: m.id, error: "Réponse interrompue" })));
    });
    req.on("error", (e) => {
      if (!done()) return; // abandonnée par le relais
      say({ t: "err", id: m.id, error: `NeoHome n'a pas répondu (${e.message})` });
    });
    if (!m.body) req.end();
  }
}
