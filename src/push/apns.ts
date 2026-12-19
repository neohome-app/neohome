import { createPrivateKey, sign } from "node:crypto";
import { connect, type ClientHttp2Session } from "node:http2";
import { z } from "zod";
import type { Store } from "../store/db.js";

/**
 * Notifications de l'appli iPhone (Apple Push Notification service).
 *
 * Il faut une clé APNs (.p8) du compte développeur Apple qui publie l'appli :
 * identifiant de la clé (Key ID), identifiant d'équipe (Team ID) et contenu du fichier.
 * Les téléphones sont gardés dans la même table que les abonnements Web Push,
 * avec une « adresse » de la forme apns:production:<jeton>.
 */

export const ApnsSettings = z.object({
  keyId: z.string().trim().max(20).default(""),
  teamId: z.string().trim().max(20).default(""),
  /** Contenu du fichier AuthKey_XXXX.p8 (PEM). */
  key: z.string().max(4000).default(""),
  bundleId: z.string().trim().max(200).default("fr.neovation.neohome"),
});
export type ApnsSettings = z.infer<typeof ApnsSettings>;

export type ApnsEnv = "production" | "sandbox";
export const APNS_PREFIX = "apns:";

export function apnsEndpoint(token: string, env: ApnsEnv) {
  return `${APNS_PREFIX}${env}:${token.toLowerCase()}`;
}
export function parseApnsEndpoint(endpoint: string): { env: ApnsEnv; token: string } | null {
  const m = /^apns:(production|sandbox):([0-9a-f]{32,200})$/.exec(endpoint);
  return m ? { env: m[1] as ApnsEnv, token: m[2]! } : null;
}

export interface ApnsMessage {
  title: string;
  body: string;
  url?: string;
  tag?: string;
  level?: "info" | "warning" | "alert";
}

/** Ce qu'il faut pour parler à Apple (remplaçable dans les tests). */
export type ApnsTransport = (
  env: ApnsEnv,
  path: string,
  headers: Record<string, string>,
  body: string,
) => Promise<{ status: number; body: string }>;

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** Appel HTTP vers le relais (remplaçable dans les tests). */
export type RelayFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; json(): Promise<unknown> }>;

export interface ApnsOptions {
  transport?: ApnsTransport;
  now?: () => number;
  /** Relais de l'éditeur (push.neohome.fr) : utilisé quand aucune clé n'est réglée ici. */
  relayUrl?: string;
  relayFetch?: RelayFetch;
  /** Nom et version envoyés au relais à l'inscription. */
  site?: () => string;
  version?: string;
  /** Appelé après l'inscription au relais, ou quand il refuse faute d'abonnement (le service d'abonnement doit connaître l'installation). */
  relaisChange?: () => void;
}

export class ApnsService {
  private jwt: { token: string; at: number } | null = null;
  private sessions = new Map<ApnsEnv, ClientHttp2Session>();
  private readonly transport?: ApnsTransport;
  private readonly now: () => number;
  private registering: Promise<{ install: string; secret: string }> | null = null;

  constructor(
    private readonly store: Store,
    opts: ApnsOptions | ApnsTransport = {},
    now?: () => number,
  ) {
    const o: ApnsOptions = typeof opts === "function" ? { transport: opts, now } : opts;
    this.opts = o;
    this.transport = o.transport;
    this.now = o.now ?? now ?? Date.now;
  }
  private readonly opts: ApnsOptions;

  /** La clé est-elle réglée ici (cas de l'éditeur lui-même) ? Sinon on passe par le relais. */
  get localKey() {
    const s = this.settings();
    return Boolean(s.keyId && s.teamId && s.key && s.bundleId);
  }
  get viaRelay() {
    return !this.localKey && Boolean(this.opts.relayUrl);
  }

  private relayFetch(): RelayFetch {
    return this.opts.relayFetch ?? ((url, init) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }));
  }
  private async relayCreds(force = false): Promise<{ install: string; secret: string }> {
    const saved = this.store.setting<{ install?: string; secret?: string }>("push.relay", {});
    if (!force && saved.install && saved.secret) return { install: saved.install, secret: saved.secret };
    this.registering ??= (async () => {
      const r = await this.relayFetch()(`${this.opts.relayUrl}/v1/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: this.opts.site?.() ?? "", version: this.opts.version ?? "" }),
      });
      if (r.status !== 201) throw new Error(`Relais des notifications indisponible (erreur ${r.status})`);
      const b = (await r.json()) as { install: string; secret: string };
      this.store.setSetting("push.relay", b);
      this.opts.relaisChange?.();
      return b;
    })().finally(() => (this.registering = null));
    return this.registering;
  }
  private async sendViaRelay(token: string, env: ApnsEnv, m: ApnsMessage, retried = false): Promise<{ ok: boolean; gone?: boolean; error?: string }> {
    const c = await this.relayCreds();
    const r = await this.relayFetch()(`${this.opts.relayUrl}/v1/send`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${c.install}.${c.secret}` },
      body: JSON.stringify({ token, environment: env, title: m.title, body: m.body, url: m.url, tag: m.tag, level: m.level }),
    });
    if (r.status === 401 && !retried) {
      await this.relayCreds(true);
      return this.sendViaRelay(token, env, m, true);
    }
    if (r.status === 402) {
      // Pas d'abonnement Confort (ou le service d'abonnement ne connaît pas encore cette installation).
      this.opts.relaisChange?.();
      const j = (await r.json().catch(() => null)) as { error?: string } | null;
      return { ok: false, error: j?.error ?? "Notifications hors de la maison : abonnement non actif" };
    }
    if (r.status !== 200) return { ok: false, error: `Relais : erreur ${r.status}` };
    return (await r.json()) as { ok: boolean; gone?: boolean; error?: string };
  }

  settings(): ApnsSettings {
    return ApnsSettings.parse(this.store.setting<unknown>("push.apns", {}));
  }
  get configured() {
    return this.localKey || Boolean(this.opts.relayUrl);
  }
  publicSettings() {
    const s = this.settings();
    return { keyId: s.keyId, teamId: s.teamId, bundleId: s.bundleId, key: s.key ? "•••• (clé enregistrée)" : "", configured: this.configured, relay: this.viaRelay ? this.opts.relayUrl : null };
  }
  save(input: unknown) {
    const cur = this.settings();
    const raw = (input ?? {}) as Record<string, unknown>;
    const key = typeof raw.key === "string" && raw.key.trim() && !raw.key.startsWith("••••") ? raw.key.trim() : cur.key;
    if (key && key !== cur.key) {
      try {
        createPrivateKey(key);
      } catch {
        throw new Error("Clé APNs illisible : colle tout le contenu du fichier .p8, lignes BEGIN/END comprises.");
      }
    }
    const next = ApnsSettings.parse({
      keyId: typeof raw.keyId === "string" ? raw.keyId : cur.keyId,
      teamId: typeof raw.teamId === "string" ? raw.teamId : cur.teamId,
      bundleId: typeof raw.bundleId === "string" && raw.bundleId.trim() ? raw.bundleId : cur.bundleId,
      key,
    });
    this.store.setSetting("push.apns", next);
    this.jwt = null;
    return this.publicSettings();
  }

  /** Jeton d'authentification auprès d'Apple (ES256), renouvelé toutes les 50 min. */
  private token(): string {
    if (this.jwt && this.now() - this.jwt.at < 50 * 60e3) return this.jwt.token;
    const s = this.settings();
    const iat = Math.floor(this.now() / 1000);
    const head = b64url(JSON.stringify({ alg: "ES256", kid: s.keyId }));
    const claims = b64url(JSON.stringify({ iss: s.teamId, iat }));
    const sig = sign("sha256", Buffer.from(`${head}.${claims}`), { key: createPrivateKey(s.key), dsaEncoding: "ieee-p1363" });
    this.jwt = { token: `${head}.${claims}.${b64url(sig)}`, at: this.now() };
    return this.jwt.token;
  }

  private http2(env: ApnsEnv, path: string, headers: Record<string, string>, body: string): Promise<{ status: number; body: string }> {
    if (this.transport) return this.transport(env, path, headers, body);
    let session = this.sessions.get(env);
    if (!session || session.closed || session.destroyed) {
      session = connect(env === "production" ? "https://api.push.apple.com" : "https://api.sandbox.push.apple.com");
      session.on("error", () => this.sessions.delete(env));
      session.on("close", () => this.sessions.delete(env));
      session.setTimeout(10 * 60e3, () => session?.close());
      this.sessions.set(env, session);
    }
    const s = session;
    return new Promise((resolve, reject) => {
      const req = s.request({ ":method": "POST", ":path": path, ...headers });
      let status = 0;
      let data = "";
      req.setEncoding("utf8");
      req.on("response", (h) => (status = Number(h[":status"] ?? 0)));
      req.on("data", (c: string) => (data += c));
      req.on("end", () => resolve({ status, body: data }));
      req.on("error", reject);
      req.setTimeout(15_000, () => req.close());
      req.end(body);
    });
  }

  /**
   * Envoie à un téléphone. « gone » : le jeton n'est plus valable (appli supprimée, autre
   * environnement…), l'abonnement doit être retiré.
   */
  async send(endpoint: string, m: ApnsMessage): Promise<{ ok: boolean; gone?: boolean; error?: string }> {
    const t = parseApnsEndpoint(endpoint);
    if (!t) return { ok: false, gone: true, error: "jeton invalide" };
    if (this.viaRelay) return this.sendViaRelay(t.token, t.env, m);
    if (!this.localKey) return { ok: false, error: "notifications iPhone non réglées" };
    const s = this.settings();
    const payload = JSON.stringify({
      aps: {
        alert: { title: m.title, body: m.body },
        sound: "default",
        ...(m.level === "alert" ? { "interruption-level": "time-sensitive" } : {}),
        ...(m.tag ? { "thread-id": m.tag } : {}),
      },
      ...(m.url ? { url: m.url } : {}),
    });
    const res = await this.http2(
      t.env,
      `/3/device/${t.token}`,
      {
        authorization: `bearer ${this.token()}`,
        "apns-topic": s.bundleId,
        "apns-push-type": "alert",
        "apns-priority": "10",
        "apns-expiration": String(Math.floor(this.now() / 1000) + 24 * 3600),
        ...(m.tag ? { "apns-collapse-id": m.tag.slice(0, 64) } : {}),
        "content-type": "application/json",
      },
      payload,
    );
    if (res.status === 200) return { ok: true };
    let reason = "";
    try {
      reason = (JSON.parse(res.body) as { reason?: string }).reason ?? "";
    } catch {
      /* corps vide */
    }
    const gone = res.status === 410 || ["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"].includes(reason);
    if (res.status === 403) this.jwt = null;
    return { ok: false, gone, error: `Apple : ${reason || `erreur ${res.status}`}` };
  }

  close() {
    for (const s of this.sessions.values()) s.close();
    this.sessions.clear();
  }
}
