import type { Duplex } from "node:stream";

/**
 * Protocole Viessmann « 300 » (Optolink), tel que décrit par le wiki openv :
 * https://github.com/openv/openv/wiki/Protokoll-300
 *
 * Liaison série 4800 bauds, 8 bits, parité paire, 2 bits de stop (réglée par le relais ou le port, pas ici).
 *  - Au repos, le régulateur envoie 05 toutes les deux secondes environ.
 *  - 04 le remet au repos ; `16 00 00` juste après un 05 ouvre le dialogue, il répond 06.
 *  - Lecture : 41 05 00 01 <adresse, 2 octets> <nombre d'octets> <somme>
 *  - Réponse : 06 41 <longueur> 01 01 <adresse> <nombre> <données…> <somme>
 *  - Écriture : 41 <5 + n> 00 02 <adresse> <n> <données…> <somme>
 *  - Réponse : 06 41 <longueur> 01 02 <adresse> <n> […] <somme>
 *  - Somme : addition des octets qui suivent 41, modulo 256.
 *
 * Ce fichier lit et écrit n'importe quelle adresse : il ne décide de rien. Ce qu'on a le droit d'écrire, et
 * dans quelles bornes, est fixé une fois pour toutes dans `points.ts` (SETTINGS) et contrôlé par `service.ts`.
 */

const EOT = 0x04;
const ENQ = 0x05;
const ACK = 0x06;
const NAK = 0x15;
const START = 0x41;
const SYNC = Buffer.from([0x16, 0x00, 0x00]);
const READ = 0x01;
const WRITE = 0x02;

export class P300Error extends Error {
  constructor(
    message: string,
    /** « refused » : le régulateur ne connaît pas l'adresse (la liaison, elle, va bien). */
    readonly kind: "timeout" | "refused" | "checksum" | "closed" | "sync",
  ) {
    super(message);
  }
}

const sum = (b: Uint8Array) => b.reduce((s, x) => (s + x) & 0xff, 0);
export const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).toUpperCase().padStart(2, "0")).join(" ");

/** La trame qui demande `length` octets à l'adresse `address`. */
export function readRequest(address: number, length: number): Buffer {
  if (!Number.isInteger(address) || address < 0 || address > 0xffff) throw new RangeError("Adresse hors limites");
  if (!Number.isInteger(length) || length < 1 || length > 32) throw new RangeError("Longueur hors limites (1 à 32 octets)");
  const body = Buffer.from([0x05, 0x00, READ, address >> 8, address & 0xff, length]);
  return Buffer.concat([Buffer.from([START]), body, Buffer.from([sum(body)])]);
}

/** La trame qui écrit `data` à l'adresse `address`. */
export function writeRequest(address: number, data: Uint8Array): Buffer {
  if (!Number.isInteger(address) || address < 0 || address > 0xffff) throw new RangeError("Adresse hors limites");
  if (data.length < 1 || data.length > 8) throw new RangeError("Longueur hors limites (1 à 8 octets)");
  const body = Buffer.from([0x05 + data.length, 0x00, WRITE, address >> 8, address & 0xff, data.length, ...data]);
  return Buffer.concat([Buffer.from([START]), body, Buffer.from([sum(body)])]);
}

export interface P300Frame {
  /** 1 : réponse, 3 : erreur. */
  type: number;
  fn: number;
  address: number;
  data: Buffer;
}

/**
 * Cherche une réponse complète (06 41 …) dans ce qui a été reçu. Rend la trame et ce qui reste après elle,
 * `null` s'il en manque encore un bout. L'écho éventuel de notre propre demande (41 … sans 06 devant) est ignoré.
 */
export function takeResponse(rx: Buffer): { frame: P300Frame; rest: Buffer } | null {
  for (let i = rx.indexOf(ACK); i >= 0; i = rx.indexOf(ACK, i + 1)) {
    if (i + 1 >= rx.length) return null;
    if (rx[i + 1] !== START) continue;
    if (i + 2 >= rx.length) return null;
    const len = rx[i + 2]!;
    const end = i + 3 + len + 1;
    if (len < 5 || len > 40) continue;
    if (rx.length < end) return null;
    const body = rx.subarray(i + 2, end - 1);
    if (sum(body) !== rx[end - 1]) throw new P300Error(`Somme de contrôle fausse : ${hex(rx.subarray(i + 1, end))}`, "checksum");
    const n = body[5]!;
    return { frame: { type: body[1]! & 0x0f, fn: body[2]! & 0x1f, address: (body[3]! << 8) | body[4]!, data: Buffer.from(body.subarray(6, 6 + n)) }, rest: rx.subarray(end) };
  }
  return null;
}

export interface P300Options {
  /** Attente du 05 du régulateur à l'ouverture (il l'envoie toutes les 2 s). */
  syncTimeoutMs?: number;
  /** Attente d'une réponse à une lecture. */
  readTimeoutMs?: number;
}

/**
 * Dialogue avec un régulateur par un flux d'octets (port série, ou relais par le réseau).
 * Une seule demande à la fois, dans l'ordre. Si le régulateur est retombé au repos entre deux demandes
 * (il se remet alors à envoyer 05), le dialogue est rouvert tout seul.
 */
export class P300Link {
  private rx: Buffer = Buffer.alloc(0);
  private waiter: (() => void) | null = null;
  private chain: Promise<unknown> = Promise.resolve();
  private synced = false;
  private dead: Error | null = null;
  private readonly syncTimeoutMs: number;
  private readonly readTimeoutMs: number;

  constructor(
    private readonly io: Duplex,
    opts: P300Options = {},
  ) {
    this.syncTimeoutMs = opts.syncTimeoutMs ?? 12_000;
    this.readTimeoutMs = opts.readTimeoutMs ?? 3_000;
    io.on("data", (chunk: Buffer) => {
      this.rx = Buffer.concat([this.rx, chunk]);
      this.waiter?.();
    });
    const lost = (err?: Error) => {
      this.dead = new P300Error(err?.message ? `Liaison perdue : ${err.message}` : "Liaison fermée", "closed");
      this.synced = false;
      this.waiter?.();
    };
    io.on("error", lost);
    io.on("close", () => lost());
  }

  /** Attend que `test` trouve son compte dans ce qui arrive, au plus `ms`. Rend ce que `test` a rendu, ou null. */
  private async until<T>(ms: number, test: () => T | null): Promise<T | null> {
    const deadline = Date.now() + ms;
    for (;;) {
      if (this.dead) throw this.dead;
      const hit = test();
      if (hit !== null) return hit;
      const left = deadline - Date.now();
      if (left <= 0) return null;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(t);
          this.waiter = null;
          resolve();
        };
        const t = setTimeout(done, left);
        this.waiter = done;
      });
    }
  }

  private queue<T>(job: () => Promise<T>): Promise<T> {
    const p = this.chain.then(job, job);
    this.chain = p.catch(() => {});
    return p;
  }

  private async sync(): Promise<void> {
    this.synced = false;
    this.rx = Buffer.alloc(0);
    this.io.write(Buffer.from([EOT]));
    const deadline = Date.now() + this.syncTimeoutMs;
    while (Date.now() < deadline) {
      // Le 05 d'annonce : on répond tout de suite, c'est sa fenêtre d'écoute.
      const enq = await this.until(Math.max(1, deadline - Date.now()), () => (this.rx.includes(ENQ) ? true : null));
      if (!enq) break;
      this.rx = Buffer.alloc(0);
      this.io.write(SYNC);
      const ack = await this.until(1_500, () => (this.rx.includes(ACK) ? true : this.rx.includes(ENQ) || this.rx.includes(NAK) ? false : null));
      if (ack) {
        this.rx = Buffer.alloc(0);
        this.synced = true;
        return;
      }
    }
    throw new P300Error("Le régulateur ne répond pas (tête du cordon mal placée, relais muet, ou autre protocole)", "sync");
  }

  /** Ouvre le dialogue. Facultatif : la première lecture le fait d'elle-même. */
  open(): Promise<void> {
    return this.queue(() => this.sync());
  }

  /** Envoie une demande et attend sa réponse, en rouvrant le dialogue une fois si elle se perd. */
  private exchange(request: Buffer, fn: number, address: number, what: string): Promise<P300Frame> {
    const at = address.toString(16).toUpperCase().padStart(4, "0");
    return this.queue(async () => {
      for (let attempt = 0; ; attempt++) {
        if (this.dead) throw this.dead;
        // Un 05 arrivé entre deux demandes : le régulateur est retombé au repos, il faut rouvrir.
        if (!this.synced || this.rx.includes(ENQ)) await this.sync();
        this.rx = Buffer.alloc(0);
        this.io.write(request);
        const got = await this.until<{ frame: P300Frame; rest: Buffer } | { error: P300Error }>(this.readTimeoutMs, () => {
          try {
            return takeResponse(this.rx);
          } catch (e) {
            return { error: e as P300Error };
          }
        });
        if (got && "error" in got) {
          // Trame abîmée en route : on rouvre et on redemande une fois.
          this.synced = false;
          if (attempt === 0) continue;
          throw got.error;
        }
        if (!got) {
          // Pas de réponse : dialogue perdu. On rouvre et on redemande une fois.
          this.synced = false;
          if (attempt === 0) continue;
          throw new P300Error(`Pas de réponse à ${what} de ${at}`, "timeout");
        }
        this.rx = got.rest;
        const f = got.frame;
        if (f.type === 0x03) throw new P300Error(fn === WRITE ? `Le régulateur refuse l'écriture de ${at}` : `Adresse ${at} inconnue du régulateur`, "refused");
        if (f.type !== 0x01 || f.fn !== fn || f.address !== address) {
          this.synced = false;
          if (attempt === 0) continue;
          throw new P300Error(`Réponse inattendue à ${what} de ${at}`, "timeout");
        }
        return f;
      }
    });
  }

  /** Lit `length` octets à l'adresse `address`. */
  async read(address: number, length: number): Promise<Buffer> {
    const f = await this.exchange(readRequest(address, length), READ, address, "la lecture");
    if (f.data.length !== length) throw new P300Error(`Réponse inattendue à la lecture de ${address.toString(16).toUpperCase().padStart(4, "0")}`, "timeout");
    return f.data;
  }

  /**
   * Écrit `data` à l'adresse `address`. Le régulateur accuse réception ; à l'appelant de relire pour vérifier.
   * Une demande perdue est renvoyée une fois : réécrire la même valeur ne change rien.
   */
  async write(address: number, data: Uint8Array): Promise<void> {
    await this.exchange(writeRequest(address, data), WRITE, address, "l'écriture");
  }

  /** Rend la main au régulateur (il reprend ses annonces). */
  close(): void {
    if (this.dead) return;
    try {
      this.io.write(Buffer.from([EOT]));
    } catch {
      /* déjà fermé */
    }
    this.synced = false;
  }
}
