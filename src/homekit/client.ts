import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { connect, type Socket } from "node:net";
import { edSign, edVerify, hkdf, newExchange, newIdentity, nonce, open, seal } from "./crypto.js";
import { srpClient } from "./srp.js";
import { decodeTlv, encodeTlv, TLV } from "./tlv.js";

/**
 * Client HomeKit (protocole HAP sur IP) : NeoHome tient le rôle que tient d'habitude l'iPhone.
 *
 *  1. Appairage (une seule fois, `pairSetup`) : le code à 8 chiffres de l'accessoire prouve qu'on
 *     l'a entre les mains (SRP). Chacun garde ensuite la clé publique durable de l'autre.
 *  2. À chaque connexion (`verify`) : échange de clés éphémères signé par ces clés durables, puis
 *     tout passe chiffré (ChaCha20-Poly1305) sur la même connexion TCP.
 *  3. Dialogue en HTTP dans ce tunnel : `/accessories` décrit ce que l'accessoire sait faire,
 *     `/characteristics` lit et écrit les valeurs, et l'accessoire pousse lui-même ses changements.
 *
 * Tout se passe sur le réseau de la maison : ni compte Apple, ni cloud.
 */

export class HapError extends Error {
  constructor(
    message: string,
    readonly status = 502,
    /** Code d'erreur d'appairage rendu par l'accessoire, s'il y en a un. */
    readonly code?: number,
  ) {
    super(message);
    this.name = "HapError";
  }
}

/** Identité de NeoHome vue par les accessoires (la même pour tous). */
export interface HapController {
  id: string;
  /** Graine secrète Ed25519, en hexadécimal. Ne quitte jamais le serveur. */
  secret: string;
  publicKey: string;
}

/** Ce qu'on garde d'un accessoire appairé. */
export interface HapPairing {
  /** Identifiant d'appairage de l'accessoire (son « adresse » HomeKit, AA:BB:CC:DD:EE:FF). */
  accessoryId: string;
  /** Clé publique durable de l'accessoire, en hexadécimal. */
  accessoryKey: string;
}

export function newController(): HapController {
  const { secret, publicKey } = newIdentity();
  return { id: randomUUID().toUpperCase(), secret: secret.toString("hex"), publicKey: publicKey.toString("hex") };
}

export interface HapCharacteristic {
  iid: number;
  type: string;
  value?: unknown;
  perms?: string[];
  format?: string;
  minValue?: number;
  maxValue?: number;
  minStep?: number;
}
export interface HapService {
  iid: number;
  type: string;
  primary?: boolean;
  characteristics: HapCharacteristic[];
}
export interface HapAccessory {
  aid: number;
  services: HapService[];
}
export interface HapValue {
  aid: number;
  iid: number;
  value: unknown;
}

interface HttpMessage {
  event: boolean;
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

const PAIRING_ERRORS: Record<number, string> = {
  1: "L'accessoire a rencontré une erreur.",
  2: "Code HomeKit refusé : vérifie les 8 chiffres.",
  3: "Trop d'essais rapprochés : patiente un peu avant de recommencer.",
  4: "L'accessoire ne peut pas accepter un contrôleur de plus.",
  5: "Trop d'essais ratés : débranche l'accessoire, rebranche-le, puis recommence.",
  6: "L'accessoire est déjà relié à un autre contrôleur HomeKit (l'appli Maison d'Apple, une autre box). Retire-le là-bas d'abord.",
  7: "L'accessoire est occupé par un autre appairage : recommence dans une minute.",
};

const PAIRING = "application/pairing+tlv8";
const JSON_TYPE = "application/hap+json";
const FRAME_MAX = 1024;

/** Découpe un flux d'octets en messages HTTP (réponses et événements poussés). */
export class HttpParser {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer): HttpMessage[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: HttpMessage[] = [];
    for (;;) {
      const m = this.next();
      if (!m) break;
      out.push(m);
    }
    return out;
  }

  private next(): HttpMessage | null {
    // Garde-fou : un accessoire ne répond jamais par des mégaoctets.
    if (this.buf.length > 8 * 1024 * 1024) throw new HapError("réponse démesurée de l'accessoire");
    const end = this.buf.indexOf("\r\n\r\n");
    if (end < 0) {
      if (this.buf.length > 64 * 1024) throw new HapError("réponse illisible de l'accessoire");
      return null;
    }
    const [start, ...lines] = this.buf.subarray(0, end).toString("latin1").split("\r\n");
    const m = /^(HTTP|EVENT)\/1\.[01] (\d{3})/.exec(start ?? "");
    if (!m) throw new HapError("réponse illisible de l'accessoire");
    const headers: Record<string, string> = {};
    for (const l of lines) {
      const i = l.indexOf(":");
      if (i > 0) headers[l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
    }
    const status = Number(m[2]);
    const from = end + 4;
    let body: Buffer;
    let used: number;
    if (/chunked/i.test(headers["transfer-encoding"] ?? "")) {
      const parts: Buffer[] = [];
      let i = from;
      for (;;) {
        const eol = this.buf.indexOf("\r\n", i);
        if (eol < 0) return null;
        const size = parseInt(this.buf.subarray(i, eol).toString("latin1").split(";")[0]!.trim(), 16);
        if (!Number.isFinite(size) || size < 0) throw new HapError("réponse illisible de l'accessoire");
        if (size === 0) {
          // Fin : éventuels en-têtes de queue, puis une ligne vide.
          const tail = this.buf.indexOf("\r\n\r\n", eol);
          if (tail < 0) return null;
          used = tail + 4;
          break;
        }
        if (this.buf.length < eol + 2 + size + 2) return null;
        parts.push(this.buf.subarray(eol + 2, eol + 2 + size));
        i = eol + 2 + size + 2;
      }
      body = Buffer.concat(parts);
    } else {
      const len = status === 204 ? 0 : Number(headers["content-length"] ?? 0) || 0;
      if (this.buf.length < from + len) return null;
      body = Buffer.from(this.buf.subarray(from, from + len));
      used = from + len;
    }
    this.buf = this.buf.subarray(used);
    return { event: m[1] === "EVENT", status, headers, body };
  }
}

export interface HapTarget {
  host: string;
  port: number;
}

export interface HapClientOptions {
  /** Délai d'attente d'une réponse (10 s par défaut ; l'appairage en a 30). */
  timeoutMs?: number;
  connect?: (target: HapTarget) => Socket;
}

/**
 * Une connexion à un accessoire. Les requêtes passent une à la fois ; les changements poussés
 * par l'accessoire sortent par l'événement `values`.
 */
export class HapClient extends EventEmitter<{ values: [HapValue[]]; close: [] }> {
  private socket: Socket | null = null;
  /** La connexion en cours (ouverte ou en train de s'ouvrir) : les événements d'une ancienne sont ignorés. */
  private current: Socket | null = null;
  private opening: Promise<void> | null = null;
  private parser = new HttpParser();
  private cipher: { write: Buffer; read: Buffer; out: bigint; in: bigint; pending: Buffer } | null = null;
  private waiting: { resolve: (m: HttpMessage) => void; reject: (e: Error) => void; timer: NodeJS.Timeout } | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private verified = false;

  constructor(
    readonly target: HapTarget,
    private readonly opts: HapClientOptions = {},
  ) {
    super();
  }

  get secure() {
    return this.verified && this.socket !== null;
  }

  /* ---------------- Connexion ---------------- */

  private openSocket(): Promise<void> {
    if (this.socket) return Promise.resolve();
    this.opening ??= new Promise<void>((resolve, reject) => {
      const s = this.opts.connect ? this.opts.connect(this.target) : connect({ host: this.target.host, port: this.target.port });
      this.current = s;
      let settled = false;
      const timer = setTimeout(() => s.destroy(new HapError("l'accessoire ne répond pas", 504)), this.opts.timeoutMs ?? 10_000);
      s.setNoDelay(true);
      s.setKeepAlive(true, 30_000);
      s.once("connect", () => {
        clearTimeout(timer);
        if (this.current !== s) return void s.destroy();
        settled = true;
        this.socket = s;
        this.opening = null;
        resolve();
      });
      s.on("data", (d) => this.current === s && this.onData(d));
      const gone = (err: Error) => {
        clearTimeout(timer);
        if (!settled) {
          settled = true;
          if (this.current === s) this.opening = null;
          reject(err instanceof HapError ? err : new HapError(`connexion impossible (${(err as NodeJS.ErrnoException).code ?? err.message})`, 504));
        }
        // Une ancienne connexion qui finit de se fermer ne doit pas emporter la nouvelle.
        if (this.current === s) this.drop(err);
      };
      s.on("error", gone);
      s.on("close", () => gone(new HapError("connexion fermée par l'accessoire", 504)));
    });
    return this.opening;
  }

  private drop(err: Error) {
    const had = this.socket !== null;
    const s = this.current;
    this.current = null;
    this.socket = null;
    this.opening = null;
    s?.destroy();
    this.cipher = null;
    this.verified = false;
    this.parser = new HttpParser();
    const w = this.waiting;
    this.waiting = null;
    if (w) {
      clearTimeout(w.timer);
      w.reject(err instanceof HapError ? err : new HapError(err.message, 504));
    }
    if (had) this.emit("close");
  }

  close() {
    this.drop(new HapError("connexion fermée", 499));
  }

  private onData(data: Buffer) {
    try {
      let plain = data;
      if (this.cipher) {
        const c = this.cipher;
        c.pending = c.pending.length ? Buffer.concat([c.pending, data]) : data;
        const parts: Buffer[] = [];
        while (c.pending.length >= 2) {
          const len = c.pending.readUInt16LE(0);
          if (c.pending.length < 2 + len + 16) break;
          parts.push(open(c.read, nonce(c.in++), c.pending.subarray(2, 2 + len + 16), c.pending.subarray(0, 2)));
          c.pending = c.pending.subarray(2 + len + 16);
        }
        plain = Buffer.concat(parts);
      }
      for (const m of this.parser.push(plain)) {
        if (m.event) {
          const values = parseValues(m.body);
          if (values.length) this.emit("values", values);
          continue;
        }
        const w = this.waiting;
        this.waiting = null;
        if (w) {
          clearTimeout(w.timer);
          w.resolve(m);
        }
      }
    } catch (err) {
      this.drop(err as Error);
    }
  }

  /* ---------------- HTTP ---------------- */

  private request(method: string, path: string, body?: Buffer, type?: string, timeoutMs?: number): Promise<HttpMessage> {
    const run = async () => {
      await this.openSocket();
      const head = [`${method} ${path} HTTP/1.1`, `Host: ${this.target.host}:${this.target.port}`];
      if (body) head.push(`Content-Type: ${type ?? JSON_TYPE}`, `Content-Length: ${body.length}`);
      const raw = Buffer.concat([Buffer.from(`${head.join("\r\n")}\r\n\r\n`, "latin1"), body ?? Buffer.alloc(0)]);
      return new Promise<HttpMessage>((resolve, reject) => {
        const timer = setTimeout(() => this.drop(new HapError("l'accessoire ne répond pas", 504)), timeoutMs ?? this.opts.timeoutMs ?? 10_000);
        this.waiting = { resolve, reject, timer };
        const s = this.socket;
        if (!s) return this.drop(new HapError("connexion fermée par l'accessoire", 504));
        if (!this.cipher) return void s.write(raw);
        const c = this.cipher;
        const frames: Buffer[] = [];
        for (let i = 0; i < raw.length; i += FRAME_MAX) {
          const chunk = raw.subarray(i, i + FRAME_MAX);
          const len = Buffer.alloc(2);
          len.writeUInt16LE(chunk.length);
          frames.push(len, seal(c.write, nonce(c.out++), chunk, len));
        }
        s.write(Buffer.concat(frames));
      });
    };
    const p = this.chain.then(run, run);
    this.chain = p.catch(() => {});
    return p;
  }

  private async tlv(path: string, items: Parameters<typeof encodeTlv>[0], expect: number, timeoutMs?: number): Promise<Map<number, Buffer>> {
    const res = await this.request("POST", path, encodeTlv(items), PAIRING, timeoutMs);
    if (res.status !== 200) throw new HapError(res.status === 470 || res.status === 401 ? "L'accessoire refuse cette connexion." : `L'accessoire a répondu ${res.status}.`);
    const t = decodeTlv(res.body);
    const err = t.get(TLV.error)?.[0];
    if (err !== undefined) {
      const wait = t.get(TLV.retryDelay);
      const delay = wait?.length ? ` (${wait.readUIntLE(0, Math.min(wait.length, 6))} s)` : "";
      throw new HapError(`${PAIRING_ERRORS[err] ?? `L'accessoire a refusé (erreur ${err}).`}${err === 3 ? delay : ""}`, err === 2 ? 403 : 409, err);
    }
    if (t.get(TLV.state)?.[0] !== expect) throw new HapError("Réponse inattendue de l'accessoire pendant l'appairage.");
    return t;
  }

  /* ---------------- Appairage ---------------- */

  /**
   * Appaire NeoHome à l'accessoire avec son code à 8 chiffres (« 123-45-678 »).
   * La connexion est refermée ensuite : la suivante s'ouvre avec les clés échangées.
   */
  async pairSetup(pin: string, controller: HapController): Promise<HapPairing> {
    const slow = 30_000;
    try {
      const m2 = await this.tlv("/pair-setup", [[TLV.state, 1], [TLV.method, 0]], 2, slow);
      const salt = m2.get(TLV.salt);
      const serverKey = m2.get(TLV.publicKey);
      if (!salt || !serverKey) throw new HapError("Réponse incomplète de l'accessoire pendant l'appairage.");
      const srp = srpClient({ identity: "Pair-Setup", password: pin, salt, serverKey });
      const m4 = await this.tlv("/pair-setup", [[TLV.state, 3], [TLV.publicKey, srp.publicKey], [TLV.proof, srp.proof]], 4, slow);
      if (!srp.verify(m4.get(TLV.proof) ?? Buffer.alloc(0))) throw new HapError("L'accessoire n'a pas prouvé qu'il connaît le code : appairage abandonné.");

      const key = hkdf(srp.key, "Pair-Setup-Encrypt-Salt", "Pair-Setup-Encrypt-Info");
      const id = Buffer.from(controller.id, "utf8");
      const ltpk = Buffer.from(controller.publicKey, "hex");
      const mine = Buffer.concat([hkdf(srp.key, "Pair-Setup-Controller-Sign-Salt", "Pair-Setup-Controller-Sign-Info"), id, ltpk]);
      const sub = encodeTlv([[TLV.identifier, id], [TLV.publicKey, ltpk], [TLV.signature, edSign(Buffer.from(controller.secret, "hex"), mine)]]);
      const m6 = await this.tlv("/pair-setup", [[TLV.state, 5], [TLV.encryptedData, seal(key, nonce("PS-Msg05"), sub)]], 6, slow);

      let inner: Map<number, Buffer>;
      try {
        inner = decodeTlv(open(key, nonce("PS-Msg06"), m6.get(TLV.encryptedData) ?? Buffer.alloc(0)));
      } catch {
        throw new HapError("Réponse de l'accessoire illisible à la fin de l'appairage.");
      }
      const accId = inner.get(TLV.identifier);
      const accKey = inner.get(TLV.publicKey);
      const accSig = inner.get(TLV.signature);
      if (!accId || !accKey || !accSig) throw new HapError("Réponse incomplète de l'accessoire à la fin de l'appairage.");
      const theirs = Buffer.concat([hkdf(srp.key, "Pair-Setup-Accessory-Sign-Salt", "Pair-Setup-Accessory-Sign-Info"), accId, accKey]);
      if (!edVerify(accKey, theirs, accSig)) throw new HapError("La signature de l'accessoire est fausse : appairage abandonné.");
      return { accessoryId: accId.toString("utf8"), accessoryKey: accKey.toString("hex") };
    } finally {
      this.close();
    }
  }

  /** Ouvre la session chiffrée avec un accessoire déjà appairé. */
  async verify(controller: HapController, pairing: HapPairing): Promise<void> {
    if (this.secure) return;
    try {
      const ex = newExchange();
      const m2 = await this.tlv("/pair-verify", [[TLV.state, 1], [TLV.publicKey, ex.publicKey]], 2);
      const theirPub = m2.get(TLV.publicKey);
      const sealed = m2.get(TLV.encryptedData);
      if (!theirPub || !sealed) throw new HapError("Réponse incomplète de l'accessoire.");
      const shared = ex.shared(theirPub);
      const key = hkdf(shared, "Pair-Verify-Encrypt-Salt", "Pair-Verify-Encrypt-Info");
      let inner: Map<number, Buffer>;
      try {
        inner = decodeTlv(open(key, nonce("PV-Msg02"), sealed));
      } catch {
        throw new HapError("Réponse de l'accessoire illisible.");
      }
      const accId = inner.get(TLV.identifier);
      const accSig = inner.get(TLV.signature);
      if (!accId || !accSig || accId.toString("utf8") !== pairing.accessoryId) throw new HapError("Ce n'est pas l'accessoire attendu à cette adresse.", 409);
      if (!edVerify(Buffer.from(pairing.accessoryKey, "hex"), Buffer.concat([theirPub, accId, ex.publicKey]), accSig)) throw new HapError("L'accessoire n'a pas pu prouver son identité.", 409);

      const id = Buffer.from(controller.id, "utf8");
      const sub = encodeTlv([[TLV.identifier, id], [TLV.signature, edSign(Buffer.from(controller.secret, "hex"), Buffer.concat([ex.publicKey, id, theirPub]))]]);
      try {
        await this.tlv("/pair-verify", [[TLV.state, 3], [TLV.encryptedData, seal(key, nonce("PV-Msg03"), sub)]], 4);
      } catch (err) {
        // L'accessoire ne nous connaît plus (remis à zéro, ou retiré depuis une autre appli).
        if (err instanceof HapError && err.code === 2) throw new HapError("L'accessoire ne reconnaît plus NeoHome : il a été remis à zéro ou retiré. Appaire-le de nouveau.", 409, 2);
        throw err;
      }
      this.cipher = { write: hkdf(shared, "Control-Salt", "Control-Write-Encryption-Key"), read: hkdf(shared, "Control-Salt", "Control-Read-Encryption-Key"), out: 0n, in: 0n, pending: Buffer.alloc(0) };
      this.verified = true;
    } catch (err) {
      this.close();
      throw err;
    }
  }

  /* ---------------- Dialogue ---------------- */

  private async json(method: string, path: string, body?: unknown): Promise<{ status: number; data: unknown }> {
    if (!this.secure) throw new HapError("session HomeKit non ouverte", 500);
    const res = await this.request(method, path, body === undefined ? undefined : Buffer.from(JSON.stringify(body)));
    let data: unknown = null;
    if (res.body.length) {
      try {
        data = JSON.parse(res.body.toString("utf8"));
      } catch {
        throw new HapError("réponse illisible de l'accessoire");
      }
    }
    if (res.status === 470 || res.status === 401) {
      this.close();
      throw new HapError("L'accessoire refuse cette connexion.", 409);
    }
    return { status: res.status, data };
  }

  /** Tout ce que l'accessoire (ou le pont) expose. */
  async accessories(): Promise<HapAccessory[]> {
    const { status, data } = await this.json("GET", "/accessories");
    const list = (data as { accessories?: unknown } | null)?.accessories;
    if (status !== 200 || !Array.isArray(list)) throw new HapError(`L'accessoire n'a pas donné sa description (${status}).`);
    return list.flatMap((a) => {
      const acc = a as Partial<HapAccessory>;
      if (typeof acc.aid !== "number" || !Array.isArray(acc.services)) return [];
      return [{ aid: acc.aid, services: acc.services.filter((s) => s && typeof s.type === "string" && Array.isArray(s.characteristics)) }];
    });
  }

  async read(ids: Array<{ aid: number; iid: number }>): Promise<HapValue[]> {
    if (!ids.length) return [];
    const { status, data } = await this.json("GET", `/characteristics?id=${ids.map((i) => `${i.aid}.${i.iid}`).join(",")}`);
    if (status !== 200 && status !== 207) throw new HapError(`Lecture refusée par l'accessoire (${status}).`);
    return parseValues(data);
  }

  /** Écrit des valeurs. Lève une erreur si l'accessoire en refuse une. */
  async write(values: HapValue[]): Promise<void> {
    await this.put(values.map((v) => ({ aid: v.aid, iid: v.iid, value: v.value })));
  }

  /** Demande à l'accessoire de pousser les changements de ces valeurs sur cette connexion. */
  async subscribe(ids: Array<{ aid: number; iid: number }>): Promise<void> {
    if (ids.length) await this.put(ids.map((i) => ({ aid: i.aid, iid: i.iid, ev: true })));
  }

  private async put(characteristics: Array<Record<string, unknown>>): Promise<void> {
    const { status, data } = await this.json("PUT", "/characteristics", { characteristics });
    if (status === 204) return;
    const list = (data as { characteristics?: Array<{ status?: number }> } | null)?.characteristics;
    const bad = Array.isArray(list) ? list.find((c) => typeof c.status === "number" && c.status !== 0) : undefined;
    if (status === 207 && !bad) return;
    throw new HapError(bad?.status === -70402 ? "L'accessoire n'arrive pas à joindre l'appareil." : `L'accessoire a refusé l'ordre (${bad?.status ?? status}).`);
  }

  /** Retire NeoHome de l'accessoire, qui redevient appairable ailleurs. */
  async unpair(controller: HapController): Promise<void> {
    if (!this.secure) throw new HapError("session HomeKit non ouverte", 500);
    await this.tlv("/pairings", [[TLV.state, 1], [TLV.method, 4], [TLV.identifier, controller.id]], 2);
    this.close();
  }
}

function parseValues(data: unknown): HapValue[] {
  let obj = data;
  if (Buffer.isBuffer(data)) {
    try {
      obj = JSON.parse(data.toString("utf8"));
    } catch {
      return [];
    }
  }
  const list = (obj as { characteristics?: unknown } | null)?.characteristics;
  if (!Array.isArray(list)) return [];
  return list.flatMap((c) => {
    const v = c as Partial<HapValue> & { status?: number };
    return typeof v.aid === "number" && typeof v.iid === "number" && "value" in v && (v.status === undefined || v.status === 0) ? [{ aid: v.aid, iid: v.iid, value: v.value }] : [];
  });
}
