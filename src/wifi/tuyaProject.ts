import { createHash, createHmac, randomUUID } from "node:crypto";
import { TuyaError } from "./tuya.js";

/**
 * La méthode officielle de Tuya pour récupérer les clés locales : l'utilisateur crée (gratuitement)
 * son propre projet sur la plateforme Tuya IoT, y relie son appli Smart Life, et donne à NeoHome
 * l'identifiant et le secret du projet. NeoHome lit alors, une fois, la liste des appareils et
 * leur clé ; tout le pilotage se fait ensuite en direct sur le réseau de la maison.
 *
 * Signature des requêtes : https://developer.tuya.com/en/docs/iot/new-singnature
 */

type Fetch = typeof fetch;

/** Les centres de données de Tuya, dans l'ordre où on les essaie (l'Europe d'abord). */
/** Un appareil du compte Smart Life, tel que le cloud Tuya le décrit. */
export interface TuyaCloudDevice {
  id: string;
  name: string;
  /** Clé locale (16 caractères) : le secret qui permet de piloter l'appareil sur le réseau. */
  localKey: string;
  category: string;
  productId: string;
  productName: string;
  online: boolean;
  /** Passe par une passerelle (Zigbee, Bluetooth) : pas joignable directement en Wi-Fi. */
  sub: boolean;
}

export const TUYA_REGIONS = [
  { id: "eu", label: "Europe centrale", url: "https://openapi.tuyaeu.com" },
  { id: "weaz", label: "Europe de l'Ouest", url: "https://openapi-weaz.tuyaeu.com" },
  { id: "us", label: "Amérique de l'Ouest", url: "https://openapi.tuyaus.com" },
  { id: "ueaz", label: "Amérique de l'Est", url: "https://openapi-ueaz.tuyaus.com" },
  { id: "cn", label: "Chine", url: "https://openapi.tuyacn.com" },
  { id: "in", label: "Inde", url: "https://openapi.tuyain.com" },
] as const;

export interface TuyaProject {
  kind: "project";
  /** Access ID / Client ID du projet. */
  accessId: string;
  /** Access Secret / Client Secret du projet : ne quitte jamais le serveur. */
  accessSecret: string;
  endpoint: string;
  region: string;
  accessToken: string;
  expiresAt: number;
}

const EMPTY_SHA256 = createHash("sha256").update("").digest("hex");

/** Chemin + paramètres triés, comme Tuya les signe. */
export function canonicalUrl(path: string, params?: Record<string, string>): string {
  const keys = Object.keys(params ?? {}).sort();
  return keys.length ? `${path}?${keys.map((k) => `${k}=${params![k]}`).join("&")}` : path;
}

/** sign = HMAC-SHA256(secret, accessId + token + t + nonce + « GET\n<sha256 du corps>\n\n<url> »), en majuscules. */
export function signOpenApi(o: { accessId: string; secret: string; token?: string; t: string; nonce: string; method: string; url: string; body?: string }): string {
  const bodyHash = o.body ? createHash("sha256").update(o.body).digest("hex") : EMPTY_SHA256;
  const stringToSign = [o.method, bodyHash, "", o.url].join("\n");
  return createHmac("sha256", o.secret)
    .update(o.accessId + (o.token ?? "") + o.t + o.nonce + stringToSign)
    .digest("hex")
    .toUpperCase();
}

/** Les refus de Tuya, en clair pour quelqu'un qui n'est pas développeur. */
export function explainTuyaCode(code: unknown, msg: unknown): string {
  const c = String(code ?? "");
  const m = String(msg ?? "");
  if (c === "1004" || c === "1005" || /sign invalid|clientId is invalid|client_id/i.test(m)) return "L'identifiant ou le secret du projet ne sont pas les bons : recopie-les depuis la page « Overview » du projet Tuya.";
  if (c === "1010" || c === "1011") return "La connexion au projet Tuya a expiré : réessaie.";
  if (c === "28841002" || /expired/i.test(m)) return "L'essai gratuit du projet Tuya a expiré : sur iot.tuya.com, ouvre le projet, puis « Service API » et prolonge le service IoT Core (c'est gratuit).";
  if (c === "28841105" || c === "1106" || /permission|not authorized/i.test(m)) return "Le projet Tuya n'a pas le droit de lire les appareils : sur iot.tuya.com, vérifie que le service « IoT Core » est bien activé dans le projet.";
  if (c === "2017" || /data center/i.test(m)) return "Le projet Tuya et l'appli Smart Life ne sont pas sur le même centre de données : crée le projet en « Central Europe Data Center ».";
  return `Tuya refuse la demande${m ? ` : ${m}` : ""}${c ? ` (code ${c})` : ""}.`;
}

async function call(f: Fetch, endpoint: string, o: { accessId: string; secret: string; token?: string; path: string; params?: Record<string, string>; now?: () => number }): Promise<unknown> {
  const t = String((o.now ?? Date.now)());
  const nonce = randomUUID();
  const url = canonicalUrl(o.path, o.params);
  const sign = signOpenApi({ accessId: o.accessId, secret: o.secret, token: o.token, t, nonce, method: "GET", url });
  const headers: Record<string, string> = { client_id: o.accessId, t, nonce, sign, sign_method: "HMAC-SHA256" };
  if (o.token) headers.access_token = o.token;
  const res = await f(endpoint + url, { headers, signal: AbortSignal.timeout(15_000) });
  const body = (await res.json().catch(() => null)) as { success?: boolean; result?: unknown; code?: unknown; msg?: unknown } | null;
  if (!body) throw new TuyaError(`Réponse illisible du cloud Tuya (HTTP ${res.status}).`, 502);
  if (!body.success) throw Object.assign(new TuyaError(explainTuyaCode(body.code, body.msg), 409), { tuyaCode: String(body.code ?? "") });
  return body.result;
}

/** Demande un jeton d'accès pour le projet, sur un centre de données donné. */
async function token(f: Fetch, endpoint: string, accessId: string, secret: string, now?: () => number) {
  const r = (await call(f, endpoint, { accessId, secret, path: "/v1.0/token", params: { grant_type: "1" }, now })) as { access_token?: string; expire_time?: number };
  if (!r?.access_token) throw new TuyaError("Le cloud Tuya n'a pas donné de jeton d'accès.", 502);
  return { accessToken: r.access_token, expiresAt: (now ?? Date.now)() + Number(r.expire_time ?? 7200) * 1000 };
}

/**
 * Relie un projet : trouve tout seul son centre de données (l'utilisateur n'a pas à le savoir),
 * puis garde un jeton d'accès.
 */
export async function connectProject(accessId: string, accessSecret: string, opts: { fetch?: Fetch; now?: () => number } = {}): Promise<TuyaProject> {
  const id = accessId.trim();
  const secret = accessSecret.trim();
  if (!/^[a-z0-9]{10,40}$/i.test(id)) throw new TuyaError("L'Access ID ressemble à une suite de 20 lettres et chiffres : recopie-le depuis la page du projet Tuya.", 400);
  if (!/^[a-z0-9]{16,64}$/i.test(secret)) throw new TuyaError("L'Access Secret ressemble à une suite de 32 lettres et chiffres : recopie-le depuis la page du projet Tuya.", 400);
  const f = opts.fetch ?? fetch;
  let last: Error | null = null;
  for (const r of TUYA_REGIONS) {
    try {
      const tk = await token(f, r.url, id, secret, opts.now);
      return { kind: "project", accessId: id, accessSecret: secret, endpoint: r.url, region: r.id, ...tk };
    } catch (e) {
      last = e as Error;
      // Mauvais identifiants partout pareil : inutile d'essayer les autres centres.
      if ((e as { tuyaCode?: string }).tuyaCode === "1004") break;
    }
  }
  throw last ?? new TuyaError("Le cloud Tuya est injoignable.", 502);
}

/** Renouvelle le jeton s'il arrive à expiration. */
export async function freshProject(p: TuyaProject, opts: { fetch?: Fetch; now?: () => number } = {}): Promise<TuyaProject> {
  const now = (opts.now ?? Date.now)();
  if (p.expiresAt - 60_000 > now) return p;
  return { ...p, ...(await token(opts.fetch ?? fetch, p.endpoint, p.accessId, p.accessSecret, opts.now)) };
}

const asDevice = (d: Record<string, unknown>): TuyaCloudDevice | null =>
  typeof d.id === "string"
    ? {
        id: d.id,
        name: String(d.name ?? d.custom_name ?? ""),
        localKey: String(d.local_key ?? ""),
        category: String(d.category ?? ""),
        productId: String(d.product_id ?? ""),
        productName: String(d.product_name ?? ""),
        online: d.online === true || d.is_online === true,
        sub: d.sub === true,
      }
    : null;

/** Les appareils de tous les comptes Smart Life reliés au projet, avec leur clé locale. */
export async function listProjectDevices(p: TuyaProject, opts: { fetch?: Fetch; now?: () => number } = {}): Promise<TuyaCloudDevice[]> {
  const f = opts.fetch ?? fetch;
  const out = new Map<string, TuyaCloudDevice>();
  let lastRowKey = "";
  for (let page = 0; page < 50; page++) {
    const params: Record<string, string> = { size: "100" };
    if (lastRowKey) params.last_row_key = lastRowKey;
    const r = (await call(f, p.endpoint, { accessId: p.accessId, secret: p.accessSecret, token: p.accessToken, path: "/v1.0/iot-01/associated-users/devices", params, now: opts.now })) as {
      devices?: Array<Record<string, unknown>>;
      has_more?: boolean;
      last_row_key?: string;
    } | null;
    for (const raw of r?.devices ?? []) {
      const d = asDevice(raw);
      if (d) out.set(d.id, d);
    }
    if (!r?.has_more || !r.last_row_key || r.last_row_key === lastRowKey) break;
    lastRowKey = r.last_row_key;
  }
  // Une clé manquante dans la liste : on la demande à la fiche de l'appareil.
  for (const d of out.values()) {
    if (d.localKey.length === 16 || d.sub) continue;
    try {
      const one = asDevice((await call(f, p.endpoint, { accessId: p.accessId, secret: p.accessSecret, token: p.accessToken, path: `/v1.0/devices/${d.id}`, now: opts.now })) as Record<string, unknown>);
      if (one?.localKey) d.localKey = one.localKey;
    } catch {
      /* gardé sans clé : l'interface le dira */
    }
  }
  return [...out.values()];
}
