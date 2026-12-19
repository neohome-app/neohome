import { createHash, createHmac, randomBytes } from "node:crypto";
import { existsSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client, type SFTPWrapper } from "ssh2";
import { z } from "zod";

/**
 * Destinations des sauvegardes hors de la machine. Chacune sait envoyer, lister, supprimer et se tester.
 * Les sauvegardes envoyées sont toujours chiffrées (voir BackupService) : la destination ne voit qu'un fichier opaque.
 */

export const BACKUP_NAME = /^neohome-\d{8}-\d{4}\.(db|nhb|tgz)$/;

const base = {
  id: z.string().min(1).max(40),
  name: z.string().max(80).default(""),
  enabled: z.boolean().default(true),
  /** Supprimer là-bas les sauvegardes hors conservation (7 jours, 4 semaines, 6 mois). */
  prune: z.boolean().default(true),
};
export const DestinationConfig = z.discriminatedUnion("type", [
  z.object({ ...base, type: z.literal("folder"), path: z.string().min(1).max(300) }),
  z.object({ ...base, type: z.literal("webdav"), url: z.string().url(), user: z.string().max(200).default(""), password: z.string().max(500).default("") }),
  z.object({
    ...base,
    type: z.literal("s3"),
    endpoint: z.string().url(),
    region: z.string().max(40).default("us-east-1"),
    bucket: z.string().min(1).max(100),
    prefix: z.string().max(200).default("neohome"),
    accessKey: z.string().min(1).max(200),
    secretKey: z.string().max(300).default(""),
  }),
  z.object({
    ...base,
    type: z.literal("sftp"),
    host: z.string().min(1).max(200),
    port: z.number().int().min(1).max(65535).default(22),
    user: z.string().min(1).max(100),
    password: z.string().max(500).default(""),
    privateKey: z.string().max(10000).default(""),
    path: z.string().max(300).default("neohome-sauvegardes"),
    /** Empreinte SHA-256 de la clé du serveur, retenue à la première connexion. */
    hostKey: z.string().max(100).default(""),
  }),
  z.object({
    ...base,
    type: z.literal("gdrive"),
    clientId: z.string().max(200).default(""),
    clientSecret: z.string().max(200).default(""),
    refreshToken: z.string().max(600).default(""),
    account: z.string().max(200).default(""),
    /** Dossier créé par NeoHome dans « Mon Drive » (NeoHome ne voit que ce qu'il a créé). */
    folder: z.string().max(100).default("NeoHome"),
    folderId: z.string().max(200).default(""),
  }),
  z.object({
    ...base,
    type: z.literal("dropbox"),
    appKey: z.string().max(100).default(""),
    refreshToken: z.string().max(500).default(""),
    account: z.string().max(200).default(""),
    /** Sous-dossier dans le dossier de l'app : une maison par sous-dossier si plusieurs installations partagent un compte. */
    folder: z.string().max(100).default("maison"),
  }),
]);
export type DestinationConfig = z.infer<typeof DestinationConfig>;

/** Champs secrets, masqués dans l'interface. */
export const SECRET_FIELDS = ["password", "secretKey", "privateKey", "refreshToken", "clientSecret"] as const;

export interface Destination {
  upload(name: string, data: Buffer): Promise<void>;
  /** Noms des sauvegardes NeoHome présentes. */
  list(): Promise<string[]>;
  remove(name: string): Promise<void>;
  /** Lève une erreur claire si la destination est injoignable ou refuse l'accès. */
  test(): Promise<void>;
  /** Informations apprises en route (empreinte SFTP) à enregistrer dans les réglages. */
  learned?: () => Partial<DestinationConfig>;
}

type Fetch = typeof fetch;

async function check(res: Response, what: string) {
  if (res.ok) return res;
  const body = await res.text().catch(() => "");
  const hint = res.status === 401 || res.status === 403 ? "accès refusé (identifiants ?)" : res.status === 404 ? "introuvable (adresse, dossier ou compartiment ?)" : `erreur ${res.status}`;
  throw new Error(`${what} : ${hint}${body && body.length < 200 ? ` — ${body.replace(/\s+/g, " ").trim()}` : ""}`);
}

/* ---------- Dossier (clé USB, NAS monté) ---------- */

class FolderDestination implements Destination {
  constructor(private readonly c: Extract<DestinationConfig, { type: "folder" }>) {}
  private dir() {
    if (!existsSync(this.c.path)) throw new Error(`Dossier ${this.c.path} introuvable (clé ou NAS non monté ?)`);
    return this.c.path;
  }
  async upload(name: string, data: Buffer) {
    writeFileSync(join(this.dir(), name), data);
  }
  async list() {
    return readdirSync(this.dir()).filter((f) => BACKUP_NAME.test(f));
  }
  async remove(name: string) {
    rmSync(join(this.dir(), name), { force: true });
  }
  async test() {
    const probe = join(this.dir(), `.neohome-test-${randomBytes(4).toString("hex")}`);
    writeFileSync(probe, "ok");
    rmSync(probe, { force: true });
  }
}

/* ---------- WebDAV (Nextcloud, Synology, kDrive, pCloud, Koofr…) ---------- */

class WebdavDestination implements Destination {
  constructor(
    private readonly c: Extract<DestinationConfig, { type: "webdav" }>,
    private readonly http: Fetch,
  ) {}
  private url(name = "") {
    return `${this.c.url.replace(/\/+$/, "")}/${encodeURIComponent(name)}`;
  }
  private headers(extra: Record<string, string> = {}) {
    const h: Record<string, string> = { ...extra };
    if (this.c.user) h.authorization = `Basic ${Buffer.from(`${this.c.user}:${this.c.password}`).toString("base64")}`;
    return h;
  }
  async upload(name: string, data: Buffer) {
    await check(await this.http(this.url(name), { method: "PUT", headers: this.headers({ "content-type": "application/octet-stream" }), body: new Uint8Array(data), signal: AbortSignal.timeout(600_000) }), "Envoi WebDAV");
  }
  async list() {
    const res = await check(await this.http(this.url(), { method: "PROPFIND", headers: this.headers({ depth: "1", "content-type": "application/xml" }), body: '<?xml version="1.0"?><d:propfind xmlns:d="DAV:"><d:prop><d:getlastmodified/></d:prop></d:propfind>', signal: AbortSignal.timeout(30_000) }), "Liste WebDAV");
    const xml = await res.text();
    const names = [...xml.matchAll(/<(?:[a-z0-9]+:)?href>([^<]+)<\/(?:[a-z0-9]+:)?href>/gi)].map((m) => decodeURIComponent(m[1]!.replace(/\/+$/, "").split("/").pop() ?? ""));
    return names.filter((n) => BACKUP_NAME.test(n));
  }
  async remove(name: string) {
    const res = await this.http(this.url(name), { method: "DELETE", headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!res.ok && res.status !== 404) await check(res, "Suppression WebDAV");
  }
  async test() {
    // Crée le dossier s'il n'existe pas (405 = existe déjà), puis le liste.
    await this.http(this.url().replace(/\/$/, ""), { method: "MKCOL", headers: this.headers(), signal: AbortSignal.timeout(30_000) }).catch(() => null);
    await this.list();
  }
}

/* ---------- S3 compatible (Backblaze B2, Scaleway, OVH, Wasabi, AWS, MinIO) ---------- */

const sha256 = (d: string | Uint8Array) => createHash("sha256").update(d).digest("hex");
const hmac = (k: string | Buffer, d: string) => createHmac("sha256", k).update(d).digest();
const rfc3986 = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

/** Signature AWS v4 (en-têtes host, x-amz-content-sha256, x-amz-date). */
export function signS3(method: string, url: URL, region: string, accessKey: string, secretKey: string, body: Uint8Array | undefined, now = new Date()) {
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const date = amzDate.slice(0, 8);
  const payload = sha256(body ?? "");
  const query = [...url.searchParams.entries()].map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).sort().join("&");
  const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${payload}\nx-amz-date:${amzDate}\n`;
  const signed = "host;x-amz-content-sha256;x-amz-date";
  const request = [method, url.pathname, query, canonicalHeaders, signed, payload].join("\n");
  const scope = `${date}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(request)].join("\n");
  const key = hmac(hmac(hmac(hmac(`AWS4${secretKey}`, date), region), "s3"), "aws4_request");
  const signature = createHmac("sha256", key).update(toSign).digest("hex");
  return {
    "x-amz-date": amzDate,
    "x-amz-content-sha256": payload,
    authorization: `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, SignedHeaders=${signed}, Signature=${signature}`,
  };
}

class S3Destination implements Destination {
  constructor(
    private readonly c: Extract<DestinationConfig, { type: "s3" }>,
    private readonly http: Fetch,
  ) {}
  private prefix() {
    const p = this.c.prefix.replace(/^\/+|\/+$/g, "");
    return p ? `${p}/` : "";
  }
  private url(key = "", query: Record<string, string> = {}) {
    const path = [this.c.bucket, ...`${key}`.split("/").filter(Boolean)].map(rfc3986).join("/");
    const u = new URL(`${this.c.endpoint.replace(/\/+$/, "")}/${path}`);
    for (const [k, v] of Object.entries(query)) u.searchParams.set(k, v);
    return u;
  }
  private async send(method: string, url: URL, body?: Buffer) {
    const bytes = body ? new Uint8Array(body) : undefined;
    const headers = signS3(method, url, this.c.region, this.c.accessKey, this.c.secretKey, bytes);
    // URLSearchParams encode les espaces en « + » : on reconstruit la requête comme signée.
    const q = [...url.searchParams.entries()].map(([k, v]) => `${rfc3986(k)}=${rfc3986(v)}`).sort().join("&");
    const target = `${url.origin}${url.pathname}${q ? `?${q}` : ""}`;
    return this.http(target, { method, headers, body: bytes, signal: AbortSignal.timeout(method === "PUT" ? 600_000 : 30_000) });
  }
  async upload(name: string, data: Buffer) {
    await check(await this.send("PUT", this.url(this.prefix() + name), data), "Envoi S3");
  }
  async list() {
    const out: string[] = [];
    let token: string | undefined;
    do {
      const q: Record<string, string> = { "list-type": "2", prefix: this.prefix() };
      if (token) q["continuation-token"] = token;
      const xml = await (await check(await this.send("GET", this.url("", q)), "Liste S3")).text();
      for (const m of xml.matchAll(/<Key>([^<]+)<\/Key>/g)) out.push(m[1]!.split("/").pop()!);
      token = /<IsTruncated>true<\/IsTruncated>/.test(xml) ? xml.match(/<NextContinuationToken>([^<]+)<\/NextContinuationToken>/)?.[1] : undefined;
    } while (token);
    return out.filter((n) => BACKUP_NAME.test(n));
  }
  async remove(name: string) {
    const res = await this.send("DELETE", this.url(this.prefix() + name));
    if (!res.ok && res.status !== 404) await check(res, "Suppression S3");
  }
  async test() {
    await this.list();
  }
}

/* ---------- SFTP (autre serveur, NAS, VPS) ---------- */

class SftpDestination implements Destination {
  private seenKey = "";
  constructor(private readonly c: Extract<DestinationConfig, { type: "sftp" }>) {}

  learned = () => (this.seenKey && !this.c.hostKey ? { hostKey: this.seenKey } : {});

  private session<T>(fn: (sftp: SFTPWrapper) => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const conn = new Client();
      let settled = false;
      // Une liaison qui se fige ne doit pas bloquer les sauvegardes suivantes.
      const timer = setTimeout(() => fail(new Error("délai dépassé (10 min)")), 600_000);
      const fail = (e: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        conn.end();
        reject(new Error(`SFTP ${this.c.host} : ${e.message}`));
      };
      conn.on("error", fail);
      conn.on("ready", () => {
        conn.sftp((err, sftp) => {
          if (err) return fail(err);
          fn(sftp).then(
            (v) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              conn.end();
              resolve(v);
            },
            (e: Error) => fail(e),
          );
        });
      });
      conn.connect({
        host: this.c.host,
        port: this.c.port,
        username: this.c.user,
        password: this.c.password || undefined,
        privateKey: this.c.privateKey || undefined,
        readyTimeout: 20_000,
        keepaliveInterval: 15_000,
        keepaliveCountMax: 4,
        // Première connexion : on retient l'empreinte du serveur ; ensuite elle doit être identique.
        hostVerifier: (key: Buffer) => {
          const fp = `SHA256:${createHash("sha256").update(key).digest("base64").replace(/=+$/, "")}`;
          this.seenKey = fp;
          return !this.c.hostKey || this.c.hostKey === fp;
        },
      });
    });
  }
  private dir() {
    return this.c.path.replace(/\/+$/, "") || ".";
  }
  private async mkdirp(sftp: SFTPWrapper) {
    let cur = this.c.path.startsWith("/") ? "" : ".";
    for (const part of this.dir().split("/").filter(Boolean)) {
      cur = cur === "" ? `/${part}` : `${cur}/${part}`;
      await new Promise<void>((r) => sftp.mkdir(cur, () => r()));
    }
  }
  async upload(name: string, data: Buffer) {
    await this.session(async (sftp) => {
      await this.mkdirp(sftp);
      await new Promise<void>((res, rej) => sftp.writeFile(`${this.dir()}/${name}`, data, (e) => (e ? rej(e) : res())));
    });
  }
  async list() {
    return this.session(
      (sftp) =>
        new Promise<string[]>((res, rej) =>
          sftp.readdir(this.dir(), (e, list) => {
            if (e) {
              if ((e as Error & { code?: number }).code === 2) return res([]); // dossier absent : rien encore
              return rej(e);
            }
            res(list.map((f) => f.filename).filter((n) => BACKUP_NAME.test(n)));
          }),
        ),
    );
  }
  async remove(name: string) {
    await this.session((sftp) => new Promise<void>((res) => sftp.unlink(`${this.dir()}/${name}`, () => res())));
  }
  async test() {
    await this.session(async (sftp) => {
      await this.mkdirp(sftp);
      const probe = `${this.dir()}/.neohome-test-${randomBytes(4).toString("hex")}`;
      await new Promise<void>((res, rej) => sftp.writeFile(probe, "ok", (e) => (e ? rej(e) : res())));
      await new Promise<void>((res) => sftp.unlink(probe, () => res()));
    });
  }
}

/* ---------- Dropbox (dossier d'application, connexion par code à copier) ---------- */

export const DROPBOX = {
  authorize: "https://www.dropbox.com/oauth2/authorize",
  token: "https://api.dropboxapi.com/oauth2/token",
  api: "https://api.dropboxapi.com/2",
  content: "https://content.dropboxapi.com/2",
};

/** Début de connexion : l'adresse à ouvrir, et le vérificateur PKCE à garder jusqu'au code. */
export function dropboxStart(appKey: string) {
  const verifier = randomBytes(48).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = `${DROPBOX.authorize}?${new URLSearchParams({ client_id: appKey, response_type: "code", token_access_type: "offline", code_challenge: challenge, code_challenge_method: "S256" })}`;
  return { url, verifier };
}

/** Fin de connexion : le code copié par l'utilisateur contre un jeton de longue durée. */
export async function dropboxFinish(appKey: string, code: string, verifier: string, http: Fetch = fetch) {
  const res = await check(
    await http(DROPBOX.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: code.trim(), client_id: appKey, code_verifier: verifier }).toString(), signal: AbortSignal.timeout(30_000) }),
    "Connexion Dropbox",
  );
  const t = (await res.json()) as { refresh_token?: string; access_token: string; account_id?: string };
  if (!t.refresh_token) throw new Error("Dropbox n'a pas donné d'accès durable : recommence la connexion");
  let account = "";
  try {
    const me = await http(`${DROPBOX.api}/users/get_current_account`, { method: "POST", headers: { authorization: `Bearer ${t.access_token}` } });
    if (me.ok) account = ((await me.json()) as { email?: string }).email ?? "";
  } catch {
    // facultatif
  }
  return { refreshToken: t.refresh_token, account };
}

class DropboxDestination implements Destination {
  private access: { token: string; until: number } | null = null;
  constructor(
    private readonly c: Extract<DestinationConfig, { type: "dropbox" }>,
    private readonly http: Fetch,
  ) {}
  private async token() {
    if (this.access && this.access.until > Date.now() + 60_000) return this.access.token;
    if (!this.c.refreshToken || !this.c.appKey) throw new Error("Dropbox n'est pas connecté : clique sur « Se connecter à Dropbox »");
    const res = await check(
      await this.http(DROPBOX.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.c.refreshToken, client_id: this.c.appKey }).toString(), signal: AbortSignal.timeout(30_000) }),
      "Jeton Dropbox",
    );
    const t = (await res.json()) as { access_token: string; expires_in: number };
    this.access = { token: t.access_token, until: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }
  private async rpc(path: string, arg: unknown) {
    return check(await this.http(`${DROPBOX.api}${path}`, { method: "POST", headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" }, body: JSON.stringify(arg), signal: AbortSignal.timeout(30_000) }), "Dropbox");
  }
  private async content(path: string, arg: unknown, data: Buffer) {
    return check(
      await this.http(`${DROPBOX.content}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/octet-stream", "dropbox-api-arg": JSON.stringify(arg) },
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(600_000),
      }),
      "Envoi Dropbox",
    );
  }
  private dir() {
    const f = this.c.folder.replace(/^\/+|\/+$/g, "");
    return f ? `/${f}` : "";
  }
  async upload(name: string, data: Buffer) {
    const path = `${this.dir()}/${name}`;
    const CHUNK = 64 * 1024 * 1024;
    if (data.length <= CHUNK) {
      await this.content("/files/upload", { path, mode: "overwrite", mute: true }, data);
      return;
    }
    // Gros fichier : envoi par morceaux.
    const start = (await (await this.content("/files/upload_session/start", { close: false }, data.subarray(0, CHUNK))).json()) as { session_id: string };
    let offset = CHUNK;
    while (data.length - offset > CHUNK) {
      await this.content("/files/upload_session/append_v2", { cursor: { session_id: start.session_id, offset }, close: false }, data.subarray(offset, offset + CHUNK));
      offset += CHUNK;
    }
    await this.content("/files/upload_session/finish", { cursor: { session_id: start.session_id, offset }, commit: { path, mode: "overwrite", mute: true } }, data.subarray(offset));
  }
  async list() {
    const out: string[] = [];
    const res = await this.http(`${DROPBOX.api}/files/list_folder`, { method: "POST", headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" }, body: JSON.stringify({ path: this.dir() }), signal: AbortSignal.timeout(30_000) });
    // Sous-dossier pas encore créé (409 path/not_found) : rien encore.
    if (res.status === 409 && (await res.clone().text()).includes("not_found")) return [];
    let page = (await (await check(res, "Dropbox")).json()) as { entries: Array<{ name: string }>; has_more: boolean; cursor: string };
    out.push(...page.entries.map((e) => e.name));
    while (page.has_more) {
      page = (await (await this.rpc("/files/list_folder/continue", { cursor: page.cursor })).json()) as typeof page;
      out.push(...page.entries.map((e) => e.name));
    }
    return out.filter((n) => BACKUP_NAME.test(n));
  }
  async remove(name: string) {
    const res = await this.http(`${DROPBOX.api}/files/delete_v2`, { method: "POST", headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json" }, body: JSON.stringify({ path: `${this.dir()}/${name}` }) });
    if (!res.ok && res.status !== 409) await check(res, "Suppression Dropbox"); // 409 : déjà absent
  }
  async test() {
    await this.list();
  }
}

/* ---------- Google Drive (connexion « appareil » : google.com/device + code, portée drive.file) ---------- */

export const GOOGLE = {
  device: "https://oauth2.googleapis.com/device/code",
  token: "https://oauth2.googleapis.com/token",
  drive: "https://www.googleapis.com/drive/v3",
  upload: "https://www.googleapis.com/upload/drive/v3",
  /** NeoHome ne voit et ne touche que les fichiers qu'il a créés lui-même. */
  scope: "https://www.googleapis.com/auth/drive.file",
};

/** Étape 1 : un code à saisir sur google.com/device (depuis n'importe quel téléphone ou ordinateur). */
export async function googleDeviceStart(clientId: string, http: Fetch = fetch) {
  const res = await check(await http(GOOGLE.device, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ client_id: clientId, scope: GOOGLE.scope }).toString(), signal: AbortSignal.timeout(30_000) }), "Connexion Google");
  return (await res.json()) as { device_code: string; user_code: string; verification_url: string; expires_in: number; interval: number };
}

/** Étape 2 (répétée) : null tant que l'utilisateur n'a pas autorisé ; sinon l'accès durable. */
export async function googleDevicePoll(clientId: string, clientSecret: string, deviceCode: string, http: Fetch = fetch): Promise<{ refreshToken: string; accessToken: string } | null> {
  const res = await http(GOOGLE.token, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, device_code: deviceCode, grant_type: "urn:ietf:params:oauth:grant-type:device_code" }).toString(),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as { error?: string; refresh_token?: string; access_token?: string };
  if (body.error === "authorization_pending" || body.error === "slow_down") return null;
  if (body.error === "access_denied") throw new Error("Accès refusé dans Google");
  if (body.error === "expired_token") throw new Error("Le code a expiré : recommence la connexion");
  if (!res.ok || !body.refresh_token || !body.access_token) throw new Error(`Connexion Google : ${body.error ?? `erreur ${res.status}`}`);
  return { refreshToken: body.refresh_token, accessToken: body.access_token };
}

class GoogleDriveDestination implements Destination {
  private access: { token: string; until: number } | null = null;
  private folderId: string;
  constructor(
    private readonly c: Extract<DestinationConfig, { type: "gdrive" }>,
    private readonly http: Fetch,
  ) {
    this.folderId = c.folderId;
  }
  learned = () => (this.folderId && this.folderId !== this.c.folderId ? { folderId: this.folderId } : {});

  private async token() {
    if (this.access && this.access.until > Date.now() + 60_000) return this.access.token;
    if (!this.c.refreshToken) throw new Error("Google Drive n'est pas connecté : clique sur « Se connecter à Google »");
    const res = await check(
      await this.http(GOOGLE.token, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: this.c.refreshToken, client_id: this.c.clientId, client_secret: this.c.clientSecret }).toString(), signal: AbortSignal.timeout(30_000) }),
      "Jeton Google",
    );
    const t = (await res.json()) as { access_token: string; expires_in: number };
    this.access = { token: t.access_token, until: Date.now() + t.expires_in * 1000 };
    return t.access_token;
  }
  private async api(path: string, init: RequestInit = {}) {
    return this.http(`${GOOGLE.drive}${path}`, { ...init, headers: { authorization: `Bearer ${await this.token()}`, ...((init.headers as Record<string, string>) ?? {}) }, signal: init.signal ?? AbortSignal.timeout(30_000) });
  }
  private async files(q: string): Promise<Array<{ id: string; name: string }>> {
    const out: Array<{ id: string; name: string }> = [];
    let pageToken = "";
    do {
      const qs = new URLSearchParams({ q, fields: "nextPageToken,files(id,name)", pageSize: "1000", spaces: "drive" });
      if (pageToken) qs.set("pageToken", pageToken);
      const page = (await (await check(await this.api(`/files?${qs}`), "Liste Google Drive")).json()) as { files: Array<{ id: string; name: string }>; nextPageToken?: string };
      out.push(...page.files);
      pageToken = page.nextPageToken ?? "";
    } while (pageToken);
    return out;
  }
  /** Le dossier NeoHome : retrouvé, ou créé (dossier supprimé à la main : recréé). */
  private async folder() {
    if (this.folderId) {
      const r = await this.api(`/files/${encodeURIComponent(this.folderId)}?fields=id,trashed`);
      if (r.ok && !((await r.json()) as { trashed?: boolean }).trashed) return this.folderId;
    }
    const name = this.c.folder.replace(/'/g, "\\'");
    const found = await this.files(`name='${name}' and mimeType='application/vnd.google-apps.folder' and trashed=false`);
    if (found[0]) return (this.folderId = found[0].id);
    const res = await check(await this.api("/files?fields=id", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: this.c.folder, mimeType: "application/vnd.google-apps.folder" }) }), "Dossier Google Drive");
    return (this.folderId = ((await res.json()) as { id: string }).id);
  }
  async upload(name: string, data: Buffer) {
    const parent = await this.folder();
    // Envoi « reprenable » : une session, puis le fichier d'un coup (jusqu'à plusieurs Go).
    const start = await check(
      await this.http(`${GOOGLE.upload}/files?uploadType=resumable&fields=id`, {
        method: "POST",
        headers: { authorization: `Bearer ${await this.token()}`, "content-type": "application/json; charset=UTF-8", "x-upload-content-type": "application/octet-stream", "x-upload-content-length": String(data.length) },
        body: JSON.stringify({ name, parents: [parent] }),
        signal: AbortSignal.timeout(30_000),
      }),
      "Envoi Google Drive",
    );
    const session = start.headers.get("location");
    if (!session) throw new Error("Envoi Google Drive : pas d'adresse d'envoi");
    await check(await this.http(session, { method: "PUT", headers: { "content-type": "application/octet-stream" }, body: new Uint8Array(data), signal: AbortSignal.timeout(600_000) }), "Envoi Google Drive");
    // Même nom déjà présent (deux sauvegardes la même minute) : on garde la plus récente.
    const same = (await this.files(`'${parent}' in parents and name='${name}' and trashed=false`)).slice(0, -1);
    for (const f of same) await this.api(`/files/${encodeURIComponent(f.id)}`, { method: "DELETE" }).catch(() => null);
  }
  async list() {
    const parent = await this.folder();
    return [...new Set((await this.files(`'${parent}' in parents and trashed=false`)).map((f) => f.name))].filter((n) => BACKUP_NAME.test(n));
  }
  async remove(name: string) {
    const parent = await this.folder();
    for (const f of await this.files(`'${parent}' in parents and name='${name}' and trashed=false`)) {
      const r = await this.api(`/files/${encodeURIComponent(f.id)}`, { method: "DELETE" });
      if (!r.ok && r.status !== 404) await check(r, "Suppression Google Drive");
    }
  }
  async test() {
    await this.list();
  }
}

export function makeDestination(c: DestinationConfig, http: Fetch = fetch): Destination {
  switch (c.type) {
    case "folder":
      return new FolderDestination(c);
    case "webdav":
      return new WebdavDestination(c, http);
    case "s3":
      return new S3Destination(c, http);
    case "sftp":
      return new SftpDestination(c);
    case "dropbox":
      return new DropboxDestination(c, http);
    case "gdrive":
      return new GoogleDriveDestination(c, http);
  }
}

export const DESTINATION_LABEL: Record<DestinationConfig["type"], string> = {
  folder: "Dossier ou clé USB",
  webdav: "WebDAV",
  s3: "S3",
  sftp: "SFTP",
  dropbox: "Dropbox",
  gdrive: "Google Drive",
};

