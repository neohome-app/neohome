import { createHash, randomBytes } from "node:crypto";
import { isIPv4 } from "node:net";

/** `fetch` injectable (remplacé par un faux dans les tests). */
export type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export class WifiError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "WifiError";
  }
}

export interface Credentials {
  /** `admin` pour les Shelly (seul utilisateur possible). */
  username?: string;
  password: string;
}

export interface Challenge {
  scheme: "basic" | "digest";
  realm?: string;
  nonce?: string;
  qop?: string;
  algorithm?: string;
  opaque?: string;
  stale?: boolean;
}

/** Lit l'en-tête `WWW-Authenticate` d'une réponse 401 (Basic ou Digest). */
export function parseChallenge(header: string | null | undefined): Challenge | null {
  if (!header) return null;
  const m = /^\s*(basic|digest)\b(.*)$/i.exec(header);
  if (!m) return null;
  const scheme = m[1]!.toLowerCase() as Challenge["scheme"];
  const params: Record<string, string> = {};
  for (const p of m[2]!.matchAll(/([a-z0-9_-]+)\s*=\s*(?:"([^"]*)"|([^\s,]+))/gi)) params[p[1]!.toLowerCase()] = p[2] ?? p[3] ?? "";
  return {
    scheme,
    realm: params.realm,
    nonce: params.nonce,
    // « auth,auth-int » : on ne sait faire que « auth ».
    qop: params.qop ? (params.qop.split(",").map((q) => q.trim()).includes("auth") ? "auth" : undefined) : undefined,
    algorithm: params.algorithm,
    opaque: params.opaque,
    stale: params.stale?.toLowerCase() === "true",
  };
}

const hashOf = (algorithm: string | undefined) => (/sha-?256/i.test(algorithm ?? "") ? "sha256" : "md5");
const h = (algo: string, s: string) => createHash(algo).update(s).digest("hex");

/**
 * Réponse Digest (RFC 7616). Pour les Shelly Gen2+ : SHA-256, utilisateur `admin`, realm = identifiant
 * de l'appareil ; ha1 = SHA256(admin:realm:mot de passe), ha2 = SHA256(méthode:uri),
 * response = SHA256(ha1:nonce:nc:cnonce:auth:ha2).
 * https://shelly-api-docs.shelly.cloud/gen2/General/Authentication
 */
export function digestAuthorization(c: Challenge, opts: { username: string; password: string; method: string; uri: string; nc: number; cnonce: string }): string {
  const algo = hashOf(c.algorithm);
  const ha1 = h(algo, `${opts.username}:${c.realm ?? ""}:${opts.password}`);
  const ha2 = h(algo, `${opts.method}:${opts.uri}`);
  const nc = opts.nc.toString(16).padStart(8, "0");
  const response = c.qop ? h(algo, `${ha1}:${c.nonce ?? ""}:${nc}:${opts.cnonce}:${c.qop}:${ha2}`) : h(algo, `${ha1}:${c.nonce ?? ""}:${ha2}`);
  const parts = [`username="${opts.username}"`, `realm="${c.realm ?? ""}"`, `nonce="${c.nonce ?? ""}"`, `uri="${opts.uri}"`, `response="${response}"`];
  if (c.algorithm) parts.push(`algorithm=${c.algorithm}`);
  if (c.qop) parts.push(`qop=${c.qop}`, `nc=${nc}`, `cnonce="${opts.cnonce}"`);
  if (c.opaque) parts.push(`opaque="${c.opaque}"`);
  return `Digest ${parts.join(", ")}`;
}

export interface RequestOptions {
  method?: string;
  body?: string;
  headers?: Record<string, string>;
  /** Pour un flux (SSE) : pas de délai maximal, on arrête avec ce signal. */
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * Requêtes HTTP vers un appareil du réseau local, avec authentification Basic ou Digest
 * si l'appareil la demande (le défi est gardé pour les requêtes suivantes, `nc` incrémenté).
 */
export class HttpSession {
  private challenge: Challenge | null = null;
  private nc = 0;

  constructor(
    private readonly fetchFn: FetchFn,
    readonly base: string,
    private creds: Credentials | undefined,
    private readonly defaultUser = "admin",
    private readonly timeoutMs = 5_000,
  ) {}

  setCredentials(creds: Credentials | undefined) {
    this.creds = creds;
    this.challenge = null;
  }

  private authHeader(method: string, uri: string): string | undefined {
    const c = this.challenge;
    if (!c || !this.creds) return undefined;
    const username = this.creds.username || this.defaultUser;
    if (c.scheme === "basic") return `Basic ${Buffer.from(`${username}:${this.creds.password}`).toString("base64")}`;
    return digestAuthorization(c, { username, password: this.creds.password, method, uri, nc: ++this.nc, cnonce: randomBytes(8).toString("hex") });
  }

  async request(path: string, opts: RequestOptions = {}): Promise<Response> {
    const method = opts.method ?? "GET";
    const url = `${this.base}${path}`;
    const send = async () => {
      const headers: Record<string, string> = { ...(opts.headers ?? {}) };
      const auth = this.authHeader(method, path);
      if (auth) headers.authorization = auth;
      const signal = opts.signal ?? AbortSignal.timeout(opts.timeoutMs ?? this.timeoutMs);
      try {
        return await this.fetchFn(url, { method, headers, body: opts.body, signal });
      } catch (err) {
        const e = err as Error;
        if (e.name === "TimeoutError") throw new WifiError("L'appareil ne répond pas (délai dépassé)", 504);
        if (e.name === "AbortError") throw e;
        throw new WifiError(`L'appareil est injoignable (${(e as { cause?: { code?: string } }).cause?.code ?? e.message})`, 502);
      }
    };
    let res = await send();
    if (res.status === 401) {
      const c = parseChallenge(res.headers.get("www-authenticate"));
      await res.body?.cancel().catch(() => {});
      if (!this.creds) throw new WifiError("Cet appareil est protégé par un mot de passe : indique-le pour l'ajouter.", 401);
      if (!c) throw new WifiError("Authentification refusée par l'appareil", 401);
      this.challenge = c;
      this.nc = 0;
      res = await send();
      if (res.status === 401) {
        await res.body?.cancel().catch(() => {});
        throw new WifiError("Mot de passe refusé par l'appareil", 401);
      }
    }
    return res;
  }

  async json<T = unknown>(path: string, opts: RequestOptions = {}): Promise<T> {
    const res = await this.request(path, opts);
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new WifiError(`L'appareil a répondu ${res.status} sur ${path}`, res.status === 404 ? 404 : 502);
    }
    try {
      return (await res.json()) as T;
    } catch {
      throw new WifiError(`Réponse illisible sur ${path}`, 502);
    }
  }
}

/* ---------------- Adresses ---------------- */

/** Adresses du réseau local (privées, lien local, CGNAT/Tailscale). Rien sur Internet. */
export function isLanIPv4(ip: string): boolean {
  if (!isIPv4(ip)) return false;
  const [a, b] = ip.split(".").map(Number) as [number, number];
  return a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254) || (a === 100 && b >= 64 && b <= 127) || a === 127;
}

/**
 * Nettoie et vérifie une adresse saisie : IP du réseau local ou nom local
 * (`prise.local`, `shellyplug`, `x.lan`, `x.home`, `x.internal`), port facultatif.
 */
export function parseHost(input: string): { host: string; port: number } {
  let s = input.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "");
  let port = 80;
  const m = /^(.*):(\d{1,5})$/.exec(s);
  if (m) {
    s = m[1]!;
    port = Number(m[2]);
  }
  s = s.toLowerCase().replace(/\.$/, "");
  if (!s || port < 1 || port > 65535) throw new WifiError("Adresse invalide");
  if (isIPv4(s)) {
    if (!isLanIPv4(s) || s.startsWith("127.")) throw new WifiError("Cette adresse n'est pas sur le réseau de la maison (attendu : 192.168.x.x, 10.x.x.x…)");
    return { host: s, port };
  }
  if (!/^[a-z0-9]([a-z0-9-]{0,62})(\.[a-z0-9]([a-z0-9-]{0,62}))*$/.test(s)) throw new WifiError("Adresse invalide");
  if (s.includes(".") && !/\.(local|lan|home|internal|home\.arpa)$/.test(s)) throw new WifiError("Nom hors du réseau local : donne l'adresse IP de l'appareil (ex. 192.168.1.42)");
  return { host: s, port };
}

export const baseUrl = (host: string, port: number) => `http://${host}${port === 80 ? "" : `:${port}`}`;

export const slug = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 40);
