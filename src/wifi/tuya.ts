import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { EventEmitter } from "node:events";
import { connect, type Socket } from "node:net";
import type { Action, ActionSet, LightCaps } from "../commands/types.js";
import type { DeviceKind } from "../devices.js";
import { WifiError } from "./http.js";
import { cameraReadings, isTuyaCamera } from "./tuyaCamera.js";
import { hexToRgb, rgbToHex } from "./wiz.js";

/**
 * Tuya en local (prises, ampoules… LSC Smart Connect d'Action, Smart Life, et bien d'autres
 * marques) : NeoHome parle directement à l'appareil sur le réseau de la maison, en TCP sur le
 * port 6668, sans passer par le cloud Tuya.
 *
 * Trois générations du protocole sont prises en charge :
 *  - 3.3 : trames 55AA, charge chiffrée en AES-ECB avec la clé de l'appareil, contrôle CRC32 ;
 *  - 3.4 : mêmes trames, mais une clé de session est négociée à chaque connexion et le contrôle
 *          devient un HMAC-SHA256 ;
 *  - 3.5 : trames 6699 chiffrées en AES-GCM avec la clé de session.
 *
 * Deux choses à savoir :
 *  - chaque appareil a une « clé locale » de 16 caractères, fixée lors de son appairage dans
 *    l'appli du fabricant ; sans elle on peut le trouver sur le réseau, pas le lire ni le piloter ;
 *  - l'appareil annonce sa présence en UDP (ports 6666 / 6667), ou répond à un appel sur le
 *    port 7000 pour les plus récents : c'est ce qui donne son identifiant, son adresse et sa
 *    version de protocole, sans aucune clé.
 */
export const TUYA_PORT = 6668;
export const TUYA_UDP_PLAIN = 6666;
export const TUYA_UDP_ENCRYPTED = 6667;
export const TUYA_UDP_SOLICIT = 7000;

export type TuyaVersion = "3.3" | "3.4" | "3.5";
export const TUYA_VERSIONS: readonly TuyaVersion[] = ["3.3", "3.4", "3.5"];

export const CMD = {
  SESS_KEY_NEG_START: 0x03,
  SESS_KEY_NEG_RESP: 0x04,
  SESS_KEY_NEG_FINISH: 0x05,
  CONTROL: 0x07,
  STATUS: 0x08,
  HEART_BEAT: 0x09,
  DP_QUERY: 0x0a,
  CONTROL_NEW: 0x0d,
  DP_QUERY_NEW: 0x10,
  UPDATEDPS: 0x12,
  UDP_NEW: 0x13,
  BROADCAST_LPV34: 0x23,
  REQ_DEVINFO: 0x25,
} as const;

/** Commandes envoyées sans l'en-tête de version devant la charge. */
const NO_HEADER = new Set<number>([CMD.DP_QUERY, CMD.DP_QUERY_NEW, CMD.UPDATEDPS, CMD.HEART_BEAT, CMD.SESS_KEY_NEG_START, CMD.SESS_KEY_NEG_RESP, CMD.SESS_KEY_NEG_FINISH]);

const PREFIX_55AA = Buffer.from("000055aa", "hex");
const SUFFIX_55AA = Buffer.from("0000aa55", "hex");
const PREFIX_6699 = Buffer.from("00006699", "hex");
const SUFFIX_6699 = Buffer.from("00009966", "hex");
const MAX_FRAME = 4096;

/** Clé connue de tous qui chiffre les annonces UDP (la même pour tous les appareils Tuya). */
export const TUYA_UDP_KEY = createHash("md5").update("yGAdlopoPVldABfn").digest();

export class TuyaError extends WifiError {
  constructor(message: string, status = 502) {
    super(message, status);
    this.name = "TuyaError";
  }
}

/* ------------------------------------------------------------------ */
/* Chiffrement                                                         */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function ecbEncrypt(key: Buffer, data: Buffer, pad = true): Buffer {
  const c = createCipheriv("aes-128-ecb", key, null);
  c.setAutoPadding(pad);
  return Buffer.concat([c.update(data), c.final()]);
}

export function ecbDecrypt(key: Buffer, data: Buffer, pad = true): Buffer {
  const d = createDecipheriv("aes-128-ecb", key, null);
  d.setAutoPadding(pad);
  return Buffer.concat([d.update(data), d.final()]);
}

function gcmEncrypt(key: Buffer, iv: Buffer, aad: Buffer, data: Buffer): { text: Buffer; tag: Buffer } {
  const c = createCipheriv("aes-128-gcm", key, iv);
  c.setAAD(aad);
  const text = Buffer.concat([c.update(data), c.final()]);
  return { text, tag: c.getAuthTag() };
}

function gcmDecrypt(key: Buffer, iv: Buffer, aad: Buffer, data: Buffer, tag: Buffer): Buffer {
  const d = createDecipheriv("aes-128-gcm", key, iv);
  d.setAAD(aad);
  d.setAuthTag(tag);
  return Buffer.concat([d.update(data), d.final()]);
}

const hmac = (key: Buffer, data: Buffer) => createHmac("sha256", key).update(data).digest();

/** La clé locale telle qu'on la saisit (16 caractères) → 16 octets. */
export function tuyaKey(localKey: string): Buffer {
  const key = Buffer.from(localKey, "latin1");
  if (key.length !== 16) throw new TuyaError("La clé locale d'un appareil Tuya fait 16 caractères", 400);
  return key;
}

/* ------------------------------------------------------------------ */
/* Trames                                                              */
/* ------------------------------------------------------------------ */

export interface TuyaFrame {
  seq: number;
  cmd: number;
  /** Code de retour de l'appareil (0 = accepté) ; null dans le sens NeoHome → appareil. */
  retcode: number | null;
  payload: Buffer;
}

/** Trame 55AA (3.3 : CRC32 ; 3.4 : HMAC-SHA256 quand `hmacKey` est donné). */
export function pack55aa(f: { seq: number; cmd: number; retcode?: number | null; payload: Buffer }, hmacKey?: Buffer): Buffer {
  const ret = typeof f.retcode === "number" ? 4 : 0;
  const head = Buffer.alloc(16 + ret);
  PREFIX_55AA.copy(head, 0);
  head.writeUInt32BE(f.seq >>> 0, 4);
  head.writeUInt32BE(f.cmd, 8);
  head.writeUInt32BE(ret + f.payload.length + (hmacKey ? 32 : 4) + 4, 12);
  if (ret) head.writeUInt32BE(f.retcode! >>> 0, 16);
  const body = Buffer.concat([head, f.payload]);
  let check: Buffer;
  if (hmacKey) check = hmac(hmacKey, body);
  else {
    check = Buffer.alloc(4);
    check.writeUInt32BE(crc32(body), 0);
  }
  return Buffer.concat([body, check, SUFFIX_55AA]);
}

/** `check: false` : on lit la trame même si son contrôle est faux (annonces UDP, où il ne protège rien). */
export function unpack55aa(buf: Buffer, opts: { hmacKey?: Buffer; retcode: boolean; check?: boolean }): TuyaFrame {
  if (buf.length < 24 || !buf.subarray(0, 4).equals(PREFIX_55AA)) throw new TuyaError("Trame Tuya illisible");
  const length = buf.readUInt32BE(12);
  const total = 16 + length;
  const checkLen = opts.hmacKey ? 32 : 4;
  const ret = opts.retcode ? 4 : 0;
  if (buf.length < total || length < ret + checkLen + 4) throw new TuyaError("Trame Tuya incomplète");
  const body = buf.subarray(0, total - checkLen - 4);
  const check = buf.subarray(total - checkLen - 4, total - 4);
  const ok = opts.hmacKey ? check.equals(hmac(opts.hmacKey, body)) : check.readUInt32BE(0) === crc32(body);
  if (!ok && opts.check !== false) throw new TuyaError(opts.hmacKey ? "Contrôle de la trame refusé : la clé locale n'est pas la bonne" : "Trame Tuya abîmée");
  return { seq: buf.readUInt32BE(4), cmd: buf.readUInt32BE(8), retcode: ret ? buf.readUInt32BE(16) : null, payload: Buffer.from(body.subarray(16 + ret)) };
}

/** Trame 6699 (3.5) : charge chiffrée en AES-GCM, l'en-tête sert de donnée authentifiée. */
export function pack6699(f: { seq: number; cmd: number; retcode?: number | null; payload: Buffer }, key: Buffer, iv: Buffer = randomBytes(12)): Buffer {
  const raw = typeof f.retcode === "number" ? Buffer.concat([u32(f.retcode), f.payload]) : f.payload;
  const head = Buffer.alloc(18);
  PREFIX_6699.copy(head, 0);
  head.writeUInt16BE(0, 4);
  head.writeUInt32BE(f.seq >>> 0, 6);
  head.writeUInt32BE(f.cmd, 10);
  head.writeUInt32BE(12 + raw.length + 16, 14);
  const { text, tag } = gcmEncrypt(key, iv, head.subarray(4), raw);
  return Buffer.concat([head, iv, text, tag, SUFFIX_6699]);
}

/**
 * `retcode` : `true` quand la trame vient d'un appareil en TCP (4 octets de code retour en tête
 * de la charge déchiffrée), `"auto"` pour les annonces UDP où ce code est parfois absent.
 */
export function unpack6699(buf: Buffer, key: Buffer, opts: { retcode: boolean | "auto" }): TuyaFrame {
  if (buf.length < 18 + 12 + 16 + 4 || !buf.subarray(0, 4).equals(PREFIX_6699)) throw new TuyaError("Trame Tuya illisible");
  const length = buf.readUInt32BE(14);
  const total = 18 + length + 4;
  if (buf.length < total || length < 28) throw new TuyaError("Trame Tuya incomplète");
  const iv = buf.subarray(18, 30);
  const text = buf.subarray(30, 18 + length - 16);
  const tag = buf.subarray(18 + length - 16, 18 + length);
  let plain: Buffer;
  try {
    plain = gcmDecrypt(key, iv, buf.subarray(4, 18), text, tag);
  } catch {
    throw new TuyaError("Déchiffrement refusé : la clé locale n'est pas la bonne");
  }
  let retcode: number | null = null;
  const strip = opts.retcode === true || (opts.retcode === "auto" && plain[0] !== 0x7b && plain[4] === 0x7b);
  if (strip && plain.length >= 4) {
    retcode = plain.readUInt32BE(0);
    plain = plain.subarray(4);
  }
  return { seq: buf.readUInt32BE(6), cmd: buf.readUInt32BE(10), retcode, payload: Buffer.from(plain) };
}

function u32(n: number): Buffer {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(n >>> 0, 0);
  return b;
}

/**
 * Découpe un flux TCP en trames entières. Rend les trames complètes et ce qui reste à compléter ;
 * des octets qui ne commencent pas par un préfixe connu sont jetés jusqu'au prochain préfixe.
 */
export function splitFrames(buffer: Buffer): { frames: Buffer[]; rest: Buffer } {
  const frames: Buffer[] = [];
  let buf = buffer;
  for (;;) {
    const a = buf.indexOf(PREFIX_55AA);
    const b = buf.indexOf(PREFIX_6699);
    const start = a < 0 ? b : b < 0 ? a : Math.min(a, b);
    if (start < 0) return { frames, rest: buf.subarray(Math.max(0, buf.length - 3)) };
    buf = buf.subarray(start);
    const is6699 = buf.subarray(0, 4).equals(PREFIX_6699);
    const headLen = is6699 ? 18 : 16;
    if (buf.length < headLen) return { frames, rest: buf };
    const length = buf.readUInt32BE(is6699 ? 14 : 12);
    if (length > MAX_FRAME) {
      buf = buf.subarray(4); // longueur absurde : faux préfixe, on cherche le suivant
      continue;
    }
    const total = headLen + length + (is6699 ? 4 : 0);
    if (buf.length < total) return { frames, rest: buf };
    frames.push(buf.subarray(0, total));
    buf = buf.subarray(total);
  }
}

const versionHeader = (v: TuyaVersion) => Buffer.concat([Buffer.from(v, "latin1"), Buffer.alloc(12)]);

/** NeoHome → appareil : met la charge en forme et la chiffre selon la version. `key` = clé locale (3.3) ou clé de session (3.4, 3.5). */
export function encodeMessage(version: TuyaVersion, key: Buffer, seq: number, cmd: number, data: Buffer): Buffer {
  const withHeader = !NO_HEADER.has(cmd);
  if (version === "3.5") return pack6699({ seq, cmd, payload: withHeader ? Buffer.concat([versionHeader(version), data]) : data }, key);
  if (version === "3.4") return pack55aa({ seq, cmd, payload: ecbEncrypt(key, withHeader ? Buffer.concat([versionHeader(version), data]) : data) }, key);
  const enc = ecbEncrypt(key, data);
  return pack55aa({ seq, cmd, payload: withHeader ? Buffer.concat([versionHeader(version), enc]) : enc });
}

/** Appareil → NeoHome : rend la trame avec sa charge en clair, en-tête de version retiré. */
export function decodeMessage(version: TuyaVersion, key: Buffer, raw: Buffer): TuyaFrame {
  const tag = Buffer.from(version, "latin1");
  const strip = (p: Buffer) => (p.length >= 15 && p.subarray(0, 3).equals(tag) ? p.subarray(15) : p);
  if (raw.subarray(0, 4).equals(PREFIX_6699)) {
    const f = unpack6699(raw, key, { retcode: true });
    return { ...f, payload: strip(f.payload) };
  }
  if (version === "3.4") {
    const f = unpack55aa(raw, { hmacKey: key, retcode: true });
    return { ...f, payload: f.payload.length ? strip(ecbDecrypt(key, f.payload)) : f.payload };
  }
  // Certains appareils 3.3 poussent leur état sans code retour : l'en-tête de version suit alors la longueur.
  const f = unpack55aa(raw, { retcode: !(raw.length >= 19 && raw.subarray(16, 19).equals(tag)) });
  const body = strip(f.payload);
  if (!body.length) return { ...f, payload: body };
  try {
    return { ...f, payload: ecbDecrypt(key, body) };
  } catch {
    return { ...f, payload: body }; // message d'erreur en clair (« data unvalid »…)
  }
}

/* ------------------------------------------------------------------ */
/* Annonces sur le réseau (aucune clé d'appareil nécessaire)            */
/* ------------------------------------------------------------------ */

export interface TuyaAnnounce {
  /** Identifiant Tuya de l'appareil (`gwId`). */
  id: string;
  ip: string;
  version: string;
  /** Identifiant du modèle chez Tuya. */
  productKey: string | null;
  /** L'appareil exige la clé locale pour être lu. */
  encrypted: boolean;
}

/** Une annonce UDP (ports 6666, 6667 ou 7000) → ce qu'elle dit de l'appareil ; null si ce n'en est pas une. */
export function decodeAnnounce(datagram: Buffer): TuyaAnnounce | null {
  let text: string;
  try {
    if (datagram.subarray(0, 4).equals(PREFIX_6699)) {
      text = unpack6699(datagram, TUYA_UDP_KEY, { retcode: "auto" }).payload.toString("utf8");
    } else if (datagram.subarray(0, 4).equals(PREFIX_55AA)) {
      const { payload } = unpack55aa(datagram, { retcode: true, check: false });
      text = payload[0] === 0x7b ? payload.toString("utf8") : ecbDecrypt(TUYA_UDP_KEY, payload).toString("utf8");
    } else text = ecbDecrypt(TUYA_UDP_KEY, datagram).toString("utf8");
    const j = JSON.parse(text.replace(/\0+$/, "")) as Record<string, unknown>;
    const id = typeof j.gwId === "string" ? j.gwId : typeof j.devId === "string" ? j.devId : null;
    if (!id || typeof j.ip !== "string") return null;
    return { id, ip: j.ip, version: typeof j.version === "string" ? j.version : "3.3", productKey: typeof j.productKey === "string" ? j.productKey : null, encrypted: j.encrypt === true };
  } catch {
    return null;
  }
}

/** L'appel à diffuser sur le port 7000 pour que les appareils 3.5 récents se signalent à `replyTo`. */
export function solicitation(replyTo: string): Buffer {
  return pack6699({ seq: 1, cmd: CMD.REQ_DEVINFO, payload: Buffer.from(JSON.stringify({ from: "app", ip: replyTo })) }, TUYA_UDP_KEY);
}

/* ------------------------------------------------------------------ */
/* Clé de session (3.4 et 3.5)                                         */
/* ------------------------------------------------------------------ */

/** Clé de session tirée des deux aléas échangés à l'ouverture de la connexion. */
export function sessionKey(version: TuyaVersion, localKey: Buffer, clientNonce: Buffer, deviceNonce: Buffer): Buffer {
  const mix = Buffer.alloc(16);
  for (let i = 0; i < 16; i++) mix[i] = clientNonce[i]! ^ deviceNonce[i]!;
  if (version === "3.5") return gcmEncrypt(localKey, clientNonce.subarray(0, 12), Buffer.alloc(0), mix).text;
  return ecbEncrypt(localKey, mix, false);
}

/* ------------------------------------------------------------------ */
/* Connexion à un appareil                                             */
/* ------------------------------------------------------------------ */

export type Dps = Record<string, unknown>;

export interface TuyaTarget {
  host: string;
  port?: number;
  /** Identifiant Tuya de l'appareil. */
  id: string;
  /** Clé locale (16 caractères). */
  key: string;
  version: TuyaVersion;
}

export interface TuyaSessionOptions {
  /** Remplacé par une fausse connexion dans les tests. */
  connect?: (host: string, port: number) => Socket;
  timeoutMs?: number;
  /** Battement envoyé pour garder la connexion ouverte (10 s par défaut, 0 = aucun). */
  heartbeatMs?: number;
  now?: () => number;
}

interface Waiter {
  cmds: number[];
  done: (f: TuyaFrame) => void;
  fail: (e: Error) => void;
  timer: NodeJS.Timeout;
}

/**
 * Une connexion TCP ouverte avec un appareil : négociation de la clé de session si besoin,
 * lecture de l'état, ordres, et écoute des changements que l'appareil pousse de lui-même
 * (événement `dps`). L'appareil n'accepte qu'un petit nombre de connexions à la fois : on en
 * garde une seule, ouverte, plutôt que d'en rouvrir une à chaque relève.
 */
export class TuyaSession extends EventEmitter<{ dps: [Dps]; close: [Error | null] }> {
  private socket: Socket | null = null;
  private buffer: Buffer = Buffer.alloc(0);
  private key: Buffer;
  private readonly localKey: Buffer;
  private seq = 1;
  private waiters: Waiter[] = [];
  private beat: NodeJS.Timeout | null = null;
  private opening: Promise<void> | null = null;
  private closed = false;

  constructor(
    readonly target: TuyaTarget,
    private readonly opts: TuyaSessionOptions = {},
  ) {
    super();
    this.localKey = tuyaKey(target.key);
    this.key = this.localKey;
  }

  get connected() {
    return this.socket !== null && this.opening === null && !this.closed;
  }

  private get timeoutMs() {
    return this.opts.timeoutMs ?? 5_000;
  }

  /** Ouvre la connexion (et négocie la clé de session en 3.4 / 3.5). Sans effet si elle l'est déjà. */
  open(): Promise<void> {
    if (this.connected) return Promise.resolve();
    return (this.opening ??= this.doOpen().finally(() => (this.opening = null)));
  }

  private async doOpen(): Promise<void> {
    const { host, port = TUYA_PORT } = this.target;
    this.closed = false;
    this.key = this.localKey;
    this.buffer = Buffer.alloc(0);
    const socket = (this.opts.connect ?? ((h, p) => connect({ host: h, port: p })))(host, port);
    this.socket = socket;
    // Une connexion remplacée entre-temps ne doit pas fermer la suivante.
    const mine = () => this.socket === socket;
    socket.on("data", (chunk: Buffer) => mine() && this.onData(chunk));
    socket.on("close", () => mine() && this.teardown(null));
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new TuyaError(`pas de réponse de ${host}`, 504)), this.timeoutMs);
      socket.once("connect", () => (clearTimeout(timer), resolve()));
      socket.once("error", (e) => (clearTimeout(timer), reject(new TuyaError(`connexion à ${host} impossible (${e.message})`, 504))));
    }).catch((e: Error) => {
      if (mine()) this.teardown(e);
      throw e;
    });
    socket.on("error", (e) => mine() && this.teardown(e));
    try {
      if (this.target.version !== "3.3") await this.negotiate();
    } catch (e) {
      this.teardown(e as Error);
      throw e;
    }
    const every = this.opts.heartbeatMs ?? 10_000;
    if (every > 0) this.beat = setInterval(() => void this.heartbeat().catch(() => {}), every);
  }

  /** Échange des aléas : NeoHome prouve qu'il a la clé locale, l'appareil aussi, puis les deux en tirent la clé de session. */
  private async negotiate(): Promise<void> {
    const v = this.target.version;
    const nonce = randomBytes(16);
    const wrap = (b: Buffer) => (v === "3.4" ? ecbEncrypt(this.localKey, b) : b);
    const reply = await this.exchange(CMD.SESS_KEY_NEG_START, wrap(nonce), [CMD.SESS_KEY_NEG_RESP], true);
    const body = v === "3.4" ? ecbDecrypt(this.localKey, reply.payload) : reply.payload;
    if (body.length < 48) throw new TuyaError("L'appareil a refusé l'ouverture de session : la clé locale n'est sans doute pas la bonne");
    const deviceNonce = body.subarray(0, 16);
    const proof = hmac(this.localKey, nonce);
    if (!timingSafeEqual(proof, body.subarray(16, 48))) throw new TuyaError("L'appareil ne connaît pas cette clé locale");
    this.write(this.frame(CMD.SESS_KEY_NEG_FINISH, wrap(hmac(this.localKey, deviceNonce)), true));
    this.key = sessionKey(v, this.localKey, nonce, deviceNonce);
  }

  /** `raw` : charge déjà prête (négociation), posée telle quelle dans la trame. */
  private frame(cmd: number, data: Buffer, raw = false): Buffer {
    const seq = this.seq++;
    const v = this.target.version;
    if (!raw) return encodeMessage(v, this.key, seq, cmd, data);
    return v === "3.5" ? pack6699({ seq, cmd, payload: data }, this.key) : pack55aa({ seq, cmd, payload: data }, this.key);
  }

  private write(frame: Buffer) {
    if (!this.socket || this.closed) throw new TuyaError("Connexion à l'appareil fermée", 504);
    this.socket.write(frame);
  }

  private exchange(cmd: number, data: Buffer, expect: number[], raw = false): Promise<TuyaFrame> {
    return new Promise<TuyaFrame>((resolve, reject) => {
      const w: Waiter = {
        cmds: expect,
        done: (f) => (clearTimeout(w.timer), resolve(f)),
        fail: (e) => (clearTimeout(w.timer), reject(e)),
        timer: setTimeout(() => {
          this.waiters = this.waiters.filter((x) => x !== w);
          reject(new TuyaError(`${this.target.host} ne répond pas`, 504));
        }, this.timeoutMs),
      };
      this.waiters.push(w);
      try {
        this.write(this.frame(cmd, data, raw));
      } catch (e) {
        this.waiters = this.waiters.filter((x) => x !== w);
        w.fail(e as Error);
      }
    });
  }

  private onData(chunk: Buffer) {
    const { frames, rest } = splitFrames(Buffer.concat([this.buffer, chunk]));
    this.buffer = Buffer.from(rest);
    for (const raw of frames) {
      let f: TuyaFrame;
      try {
        const handshake = raw.readUInt32BE(raw.subarray(0, 4).equals(PREFIX_6699) ? 10 : 8) === CMD.SESS_KEY_NEG_RESP;
        // La réponse de négociation est protégée par la clé locale et sa charge n'est pas un message ordinaire.
        if (handshake) f = raw.subarray(0, 4).equals(PREFIX_6699) ? unpack6699(raw, this.localKey, { retcode: true }) : unpack55aa(raw, { hmacKey: this.localKey, retcode: true });
        else f = decodeMessage(this.target.version, this.key, raw);
      } catch (e) {
        const w = this.waiters.shift();
        w?.fail(e as Error);
        continue;
      }
      const i = this.waiters.findIndex((w) => w.cmds.includes(f.cmd));
      if (i >= 0) this.waiters.splice(i, 1)[0]!.done(f);
      const dps = dpsOf(f.payload);
      if (dps && (f.cmd === CMD.STATUS || i < 0)) this.emit("dps", dps);
    }
  }

  private teardown(err: Error | null) {
    if (this.closed) return;
    this.closed = true;
    if (this.beat) clearInterval(this.beat);
    this.beat = null;
    const socket = this.socket;
    this.socket = null;
    socket?.removeAllListeners("data");
    socket?.destroy();
    const pending = this.waiters;
    this.waiters = [];
    for (const w of pending) w.fail(err ?? new TuyaError("Connexion à l'appareil fermée", 504));
    this.emit("close", err);
  }

  close() {
    this.teardown(null);
  }

  private async heartbeat(): Promise<void> {
    await this.exchange(CMD.HEART_BEAT, Buffer.from(JSON.stringify({ gwId: this.target.id, devId: this.target.id })), [CMD.HEART_BEAT]);
  }

  /** État complet de l'appareil : la valeur de chacun de ses points de données. */
  async status(): Promise<Dps> {
    await this.open();
    const { id, version } = this.target;
    const t = String(Math.floor((this.opts.now ?? Date.now)() / 1000));
    const f =
      version === "3.3"
        ? await this.exchange(CMD.DP_QUERY, Buffer.from(JSON.stringify({ gwId: id, devId: id, uid: id, t })), [CMD.DP_QUERY])
        : await this.exchange(CMD.DP_QUERY_NEW, Buffer.from("{}"), [CMD.DP_QUERY_NEW, CMD.DP_QUERY]);
    const dps = dpsOf(f.payload);
    if (!dps) throw new TuyaError(`Réponse inattendue de l'appareil : ${f.payload.toString("utf8").slice(0, 80) || "vide"}`);
    return dps;
  }

  /** Change un ou plusieurs points de données. L'appareil confirme, puis pousse son nouvel état. */
  async set(dps: Dps): Promise<void> {
    await this.open();
    const { id, version } = this.target;
    const t = Math.floor((this.opts.now ?? Date.now)() / 1000);
    const f =
      version === "3.3"
        ? await this.exchange(CMD.CONTROL, Buffer.from(JSON.stringify({ devId: id, uid: id, t: String(t), dps })), [CMD.CONTROL])
        : await this.exchange(CMD.CONTROL_NEW, Buffer.from(JSON.stringify({ protocol: 5, t, data: { dps } })), [CMD.CONTROL_NEW, CMD.CONTROL]);
    if (f.retcode) throw new TuyaError(`L'appareil a refusé l'ordre (code ${f.retcode})`);
  }

  /**
   * Envoie un ordre sans attendre l'accusé de réception. Pour les gestes en direct (faire tourner
   * une caméra puis l'arrêter) : certains appareils n'accusent réception qu'une fois le geste
   * fini, parfois plusieurs secondes après, et l'ordre suivant ne doit pas attendre derrière.
   */
  async fire(dps: Dps): Promise<void> {
    await this.open();
    const { id, version } = this.target;
    const t = Math.floor((this.opts.now ?? Date.now)() / 1000);
    if (version === "3.3") this.write(this.frame(CMD.CONTROL, Buffer.from(JSON.stringify({ devId: id, uid: id, t: String(t), dps }))));
    else this.write(this.frame(CMD.CONTROL_NEW, Buffer.from(JSON.stringify({ protocol: 5, t, data: { dps } }))));
  }
}

/** Les points de données d'une charge en clair (`dps` à la racine, ou sous `data` depuis la 3.4) ; null si elle n'en porte pas. */
export function dpsOf(payload: Buffer): Dps | null {
  if (payload[0] !== 0x7b) return null;
  try {
    const j = JSON.parse(payload.toString("utf8")) as { dps?: unknown; data?: { dps?: unknown } };
    const dps = j.dps ?? j.data?.dps;
    return dps && typeof dps === "object" ? (dps as Dps) : null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* Points de données → NeoHome                                         */
/* ------------------------------------------------------------------ */

/**
 * Ce que fait l'appareil, deviné d'après ses points de données (numérotation standard de Tuya) :
 *  - prise : 1 = marche, et pour celles qui mesurent 18 = courant (mA), 19 = puissance (0,1 W),
 *    20 = tension (0,1 V) ;
 *  - lumière récente : 20 = marche, 21 = mode, 22 = luminosité (10–1000), 23 = blanc (0–1000),
 *    24 = couleur ;
 *  - lumière ancienne : 1 = marche, 2 = mode, 3 = luminosité (25–255), 4 = blanc (0–255) ;
 *  - caméra : réglages à partir de 101 (voir tuyaCamera.ts), sans marche / arrêt.
 */
export interface TuyaProfile {
  kind: "plug" | "light" | "camera" | "unknown";
  /** Point « marche / arrêt ». */
  power: string | null;
  metering: boolean;
  light?: { generation: "new" | "old"; brightness: string | null; temp: string | null; color: string | null; mode: string | null };
}

export function tuyaProfile(dps: Dps): TuyaProfile {
  const has = (k: string, type: string) => typeof dps[k] === type;
  if (has("20", "boolean")) {
    return { kind: "light", power: "20", metering: false, light: { generation: "new", brightness: has("22", "number") ? "22" : null, temp: has("23", "number") ? "23" : null, color: has("24", "string") ? "24" : null, mode: has("21", "string") ? "21" : null } };
  }
  if (has("1", "boolean") && has("2", "string") && has("3", "number")) {
    return { kind: "light", power: "1", metering: false, light: { generation: "old", brightness: "3", temp: has("4", "number") ? "4" : null, color: has("5", "string") ? "5" : null, mode: "2" } };
  }
  if (has("1", "boolean")) return { kind: "plug", power: "1", metering: has("19", "number") || has("18", "number") };
  if (isTuyaCamera(dps)) return { kind: "camera", power: null, metering: false };
  return { kind: "unknown", power: null, metering: false };
}

export const tuyaKind = (p: TuyaProfile): DeviceKind => (p.kind === "light" ? "light" : p.kind === "camera" ? "camera" : "plug");

/** Blancs d'une ampoule Tuya : l'échelle 0–1000 (ou 0–255) va du plus chaud au plus froid. */
export const TUYA_KELVIN = { min: 2700, max: 6500 } as const;

const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const scale = (v: number, a: number, b: number, c: number, d: number) => c + ((clamp(v, a, b) - a) * (d - c)) / (b - a);

function hsvToRgb(h: number, s: number, v: number): { r: number; g: number; b: number } {
  const c = v * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = v - c;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return { r: (r! + m) * 255, g: (g! + m) * 255, b: (b! + m) * 255 };
}

function rgbToHsv(r: number, g: number, b: number): { h: number; s: number; v: number } {
  const [R, G, B] = [r / 255, g / 255, b / 255];
  const max = Math.max(R, G, B);
  const d = max - Math.min(R, G, B);
  const h = d === 0 ? 0 : max === R ? 60 * (((G - B) / d + 6) % 6) : max === G ? 60 * ((B - R) / d + 2) : 60 * ((R - G) / d + 4);
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

const hex4 = (n: number) => Math.round(n).toString(16).padStart(4, "0");

export function tuyaActions(p: TuyaProfile): ActionSet {
  if (!p.power) return {};
  if (!p.light) return { power: true };
  const light: LightCaps = { brightness: Boolean(p.light.brightness), color: Boolean(p.light.color && p.light.generation === "new"), ...(p.light.temp ? { kelvin: { ...TUYA_KELVIN } } : {}) };
  return { power: true, light };
}

/** Points de données → lectures NeoHome (mêmes noms que pour les autres protocoles). */
export function tuyaReadings(p: TuyaProfile, dps: Dps): Record<string, number | boolean | string> {
  if (p.kind === "camera") return cameraReadings(dps);
  const out: Record<string, number | boolean | string> = {};
  const n = (k: string | null) => (k && typeof dps[k] === "number" ? (dps[k] as number) : undefined);
  if (p.power && typeof dps[p.power] === "boolean") out.on = dps[p.power] as boolean;
  if (p.kind === "plug") {
    const mA = n("18");
    const dW = n("19");
    const dV = n("20");
    if (dW !== undefined) out.powerW = Math.round(dW) / 10;
    if (mA !== undefined) out.currentA = mA / 1000;
    if (dV !== undefined) out.voltage = Math.round(dV) / 10;
  }
  const l = p.light;
  if (l) {
    const top = l.generation === "new" ? 1000 : 255;
    const low = l.generation === "new" ? 10 : 25;
    const b = n(l.brightness);
    if (b !== undefined) out.brightness = Math.round(scale(b, low, top, 1, 100));
    const mode = l.mode && typeof dps[l.mode] === "string" ? (dps[l.mode] as string) : undefined;
    const t = n(l.temp);
    const c = l.color && typeof dps[l.color] === "string" ? (dps[l.color] as string) : undefined;
    if (mode === "colour" && c && l.generation === "new" && /^[0-9a-f]{12}$/i.test(c)) {
      const { r, g, b: blue } = hsvToRgb(parseInt(c.slice(0, 4), 16) % 360, parseInt(c.slice(4, 8), 16) / 1000, parseInt(c.slice(8, 12), 16) / 1000);
      out.color = rgbToHex(r, g, blue);
      out.lightMode = "color";
    } else if (mode === undefined || mode === "white") {
      // Au pas de 10 K : assez fin pour retrouver le même pourcentage que dans l'appli Smart Life.
      if (t !== undefined) out.colorTemp = Math.round(scale(t, 0, top, TUYA_KELVIN.min, TUYA_KELVIN.max) / 10) * 10;
      if (mode) out.lightMode = "white";
    } else out.lightMode = mode === "colour" ? "color" : "scene";
  }
  return out;
}

/** Un ordre NeoHome → points de données à écrire. */
export function tuyaCommand(action: Action, p: TuyaProfile): Dps {
  if (!p.power) throw new TuyaError("Cet appareil Tuya n'a pas de commande marche / arrêt connue", 409);
  if (action.action === "power") return { [p.power]: action.value };
  const l = p.light;
  if (action.action !== "light" || !l) throw new TuyaError("Cet appareil Tuya ne sait pas faire cela", 409);
  const v = action.value;
  if (v.on === false) return { [p.power]: false };
  const out: Dps = { [p.power]: true };
  const top = l.generation === "new" ? 1000 : 255;
  const low = l.generation === "new" ? 10 : 25;
  if (v.kelvin !== undefined && l.temp) {
    if (l.mode) out[l.mode] = "white";
    out[l.temp] = Math.round(scale(v.kelvin, TUYA_KELVIN.min, TUYA_KELVIN.max, 0, top));
    if (v.brightness !== undefined && l.brightness) out[l.brightness] = Math.round(scale(v.brightness, 1, 100, low, top));
  } else if (v.color !== undefined && l.color && l.generation === "new") {
    const { r, g, b } = hexToRgb(v.color);
    const hsv = rgbToHsv(r, g, b);
    // En couleur, la luminosité est portée par la couleur elle-même (sa « valeur »).
    const value = v.brightness !== undefined ? scale(v.brightness, 1, 100, 10, 1000) : Math.max(10, hsv.v * 1000);
    if (l.mode) out[l.mode] = "colour";
    out[l.color] = hex4(hsv.h) + hex4(hsv.s * 1000) + hex4(value);
  } else if (v.brightness !== undefined && l.brightness) {
    out[l.brightness] = Math.round(scale(v.brightness, 1, 100, low, top));
  }
  return out;
}
