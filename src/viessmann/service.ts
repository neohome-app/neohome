import { connect as netConnect } from "node:net";
import type { Duplex } from "node:stream";
import { hex, P300Error, P300Link } from "./p300.js";
import { activityOf, CLOCK, decodeClock, decodeFault, familyOf, FAULTS, IDENT, POINTS, SETTINGS, type Fault, type PointValue, type Setting } from "./points.js";

/**
 * Chaudière Viessmann lue, et réglée pour ses consignes, par son port Optolink.
 *
 * Le cordon est branché sur une machine qui relaie la liaison série par le réseau (deploy/optolink) ; NeoHome
 * s'y connecte, ouvre le dialogue et relève les points de `points.ts`. La liaison tombe ? On se reconnecte,
 * de plus en plus espacé, sans jamais bloquer le reste de NeoHome.
 */

export const VIESSMANN_DEVICE = "chaudiere";
const SETTING = "viessmann.address";

export interface ViessmannDeps {
  setting: <T>(key: string, fallback: T) => T;
  setSetting: (key: string, value: unknown) => void;
  record: (deviceId: string, key: string, value: unknown, time: number) => void;
  onFirstContact?: (info: { deviceId: string; address: string; model: string }) => void;
  log?: (level: "info" | "warn" | "error", message: string) => void;
  /** Ouvre le flux vers le relais (remplacé dans les tests). */
  connect?: (host: string, port: number) => Duplex;
  now?: () => number;
  fastMs?: number;
  slowMs?: number;
  retryMs?: number;
  syncTimeoutMs?: number;
  readTimeoutMs?: number;
}

export interface ViessmannState {
  configured: boolean;
  address: string | null;
  connected: boolean;
  /** Identifiant brut du régulateur, et ce qu'on en reconnaît. */
  ident: string | null;
  model: string | null;
  known: boolean;
  lastOk: number | null;
  lastError: string | null;
  values: Record<string, PointValue>;
  activity: ReturnType<typeof activityOf> | null;
  /** Écart de l'horloge de la chaudière avec celle de NeoHome, en minutes (positif : elle avance). */
  clockDriftMin: number | null;
  faults: Fault[];
}

/** Un réglage refusé : la raison se dit telle quelle à l'utilisateur. */
export class SettingError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 409 | 429 | 502,
  ) {
    super(message);
  }
}

/** Les réglages qu'on peut changer, avec leurs bornes (pour l'écran). */
export const settingsList = (): Setting[] => SETTINGS.map((s) => ({ ...s }));

export function parseAddress(text: string): { host: string; port: number } {
  const m = /^\s*(?:tcp:\/\/)?([A-Za-z0-9.-]+)(?::(\d{1,5}))?\s*$/.exec(text);
  const port = m?.[2] ? Number(m[2]) : 3002;
  if (!m || port < 1 || port > 65535) throw new Error("Adresse attendue : celle de la machine qui porte le cordon, par exemple 192.168.1.50 ou 192.168.1.50:3002");
  return { host: m[1]!, port };
}

export class ViessmannService {
  private readonly now: () => number;
  private timer: NodeJS.Timeout | null = null;
  private socket: Duplex | null = null;
  private link: P300Link | null = null;
  private stopped = true;
  /** Change à chaque (re)démarrage : une boucle d'une adresse précédente s'arrête d'elle-même. */
  private run = 0;
  private failures = 0;
  private lastSlow = 0;
  private refused = new Set<string>();
  private recorded = new Map<string, { value: PointValue; time: number }>();
  private st: ViessmannState;
  /** Dates des écritures, par réglage : garde-fou contre un automatisme qui s'emballe (la mémoire du régulateur s'use). */
  private written = new Map<string, number[]>();

  constructor(private readonly deps: ViessmannDeps) {
    this.now = deps.now ?? (() => Date.now());
    this.st = this.blank();
  }

  private blank(): ViessmannState {
    const address = this.deps.setting<string | null>(SETTING, null);
    return { configured: !!address, address, connected: false, ident: null, model: null, known: false, lastOk: null, lastError: null, values: {}, activity: null, clockDriftMin: null, faults: [] };
  }

  state(): ViessmannState {
    return { ...this.st, values: { ...this.st.values }, faults: [...this.st.faults] };
  }

  /** Change l'adresse du relais (`null` : on arrête de lire la chaudière). */
  configure(address: string | null) {
    const clean = address && address.trim() ? address.trim() : null;
    if (clean) parseAddress(clean);
    this.deps.setSetting(SETTING, clean);
    const wasRunning = !this.stopped;
    this.halt();
    this.st = this.blank();
    this.refused.clear();
    if (wasRunning) this.start();
  }

  start() {
    this.stopped = false;
    if (!this.st.address) return;
    const run = ++this.run;
    this.failures = 0;
    void this.loop(run);
  }

  stop() {
    this.stopped = true;
    this.halt();
  }

  private halt() {
    this.run++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.drop();
  }

  private drop() {
    this.link?.close();
    this.link = null;
    this.socket?.destroy();
    this.socket = null;
    this.st.connected = false;
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      this.timer = setTimeout(resolve, ms);
      this.timer.unref?.();
    });
  }

  private async open(): Promise<P300Link> {
    const { host, port } = parseAddress(this.st.address!);
    const socket = (this.deps.connect ?? ((h, p) => netConnect({ host: h, port: p })))(host, port);
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Le relais ${host}:${port} ne répond pas`)), 8_000);
      socket.once("connect", () => (clearTimeout(t), resolve()));
      socket.once("error", (e: Error) => (clearTimeout(t), reject(new Error(`Relais ${host}:${port} injoignable (${e.message})`))));
    });
    (socket as Duplex & { setNoDelay?: (v: boolean) => void }).setNoDelay?.(true);
    const link = new P300Link(socket, { syncTimeoutMs: this.deps.syncTimeoutMs, readTimeoutMs: this.deps.readTimeoutMs });
    await link.open();
    return link;
  }

  /** Écrit une lecture si elle a bougé (au-delà de son seuil), ou toutes les dix minutes pour dire « toujours là ». */
  private keep(key: string, value: PointValue, time: number, deadband = 0) {
    this.st.values[key] = value;
    if (value === null) return;
    const last = this.recorded.get(key);
    const moved = !last || (typeof value === "number" && typeof last.value === "number" ? Math.abs(value - last.value) >= Math.max(deadband, 1e-9) : value !== last.value);
    if (!moved && time - last!.time < 10 * 60_000) return;
    this.recorded.set(key, { value, time });
    this.deps.record(VIESSMANN_DEVICE, key, value, time);
  }

  private async sweep(link: P300Link, slow: boolean) {
    for (const p of POINTS) {
      if (p.pace === "slow" && !slow) continue;
      if (this.refused.has(p.key)) continue;
      try {
        this.keep(p.key, p.decode(await link.read(p.address, p.length)), this.now(), p.deadband);
      } catch (e) {
        // Une adresse que ce régulateur ne connaît pas : on ne la redemande plus, le reste continue.
        if (e instanceof P300Error && e.kind === "refused") this.refused.add(p.key);
        else throw e;
      }
    }
    const t = this.now();
    const power = this.st.values.burnerPower;
    if (typeof power === "number") this.keep("burnerOn", power > 0, t);
    const activity = activityOf(this.st.values);
    this.st.activity = activity;
    this.keep("activity", activity, t);
    if (slow) {
      // Horloge et historique des défauts : en plus, si le régulateur les donne.
      const extra = async (address: number, length: number) => {
        try {
          return await link.read(address, length);
        } catch (e) {
          if (e instanceof P300Error && e.kind === "refused") return null;
          throw e;
        }
      };
      const clock = await extra(CLOCK.address, CLOCK.length);
      const at = clock ? decodeClock(clock) : null;
      this.st.clockDriftMin = at === null ? null : Math.round((at - this.now()) / 60_000);
      const faults: Fault[] = [];
      for (let i = 0; i < FAULTS.count; i++) {
        const raw = await extra(FAULTS.address + i * FAULTS.length, FAULTS.length);
        if (!raw) break;
        const f = decodeFault(raw);
        if (f) faults.push(f);
      }
      this.st.faults = faults;
      this.keep("lastFault", faults[0]?.code ?? "", t);
    }
    this.st.lastOk = t;
    this.st.lastError = null;
    // Même convention que le Z-Wave : c'est ce que lisent les cartes et la page Santé pour dire « ne répond plus ».
    this.keep("nodeStatus", "Alive", t);
  }

  private async loop(run: number) {
    const fastMs = this.deps.fastMs ?? 30_000;
    const slowMs = this.deps.slowMs ?? 5 * 60_000;
    while (run === this.run && !this.stopped) {
      try {
        const link = (this.link = await this.open());
        if (run !== this.run) return;
        const ident = await link.read(IDENT.address, IDENT.length);
        const family = familyOf(ident);
        const first = this.st.ident === null;
        Object.assign(this.st, { connected: true, ident: hex(ident), model: family.name, known: family.known });
        this.failures = 0;
        if (first) {
          this.deps.log?.("info", `Chaudière Viessmann : ${family.name} (${hex(ident)}) lue par ${this.st.address}`);
          try {
            this.deps.onFirstContact?.({ deviceId: VIESSMANN_DEVICE, address: this.st.address!, model: family.name });
          } catch {
            /* registre : facultatif */
          }
        }
        this.lastSlow = 0;
        while (run === this.run && !this.stopped) {
          const slow = this.now() - this.lastSlow >= slowMs;
          await this.sweep(link, slow);
          if (slow) this.lastSlow = this.now();
          await this.sleep(fastMs);
        }
      } catch (e) {
        if (run !== this.run) return;
        const message = (e as Error).message;
        if (this.st.lastError !== message) this.deps.log?.("warn", `Chaudière Viessmann : ${message}`);
        this.st.lastError = message;
        this.drop();
        if (this.st.lastOk !== null) this.keep("nodeStatus", "Dead", this.now());
        this.failures++;
        await this.sleep(Math.min(this.deps.retryMs ?? 5_000, 60_000) * Math.min(this.failures, 12));
      }
    }
  }

  /**
   * Change un réglage de la chaudière. La valeur est contrôlée (réglage connu, entier, dans ses bornes), écrite,
   * puis RELUE dans le régulateur : on ne dit « fait » que si la chaudière rend bien la valeur demandée.
   * Rien n'est écrit si la valeur y est déjà.
   */
  async set(key: string, value: unknown): Promise<{ key: string; value: number; changed: boolean }> {
    const setting = SETTINGS.find((s) => s.key === key);
    if (!setting) throw new SettingError("Ce réglage ne se change pas depuis NeoHome", 400);
    if (typeof value !== "number" || !Number.isInteger(value)) throw new SettingError(`${setting.label} : un nombre entier est attendu`, 400);
    if (setting.choices ? !setting.choices.includes(value) : value < setting.min || value > setting.max) {
      throw new SettingError(`${setting.label} : valeur hors des bornes (${setting.min} à ${setting.max})`, 400);
    }
    const link = this.link;
    if (!link || !this.st.connected) throw new SettingError("La chaudière n'est pas reliée", 409);
    const point = POINTS.find((p) => p.key === key)!;
    try {
      const before = point.decode(await link.read(setting.address, 1));
      if (before === value) return { key, value, changed: false };
      // Pas plus d'une écriture toutes les 2 s par réglage, ni plus de 40 par jour.
      const now = this.now();
      const recent = (this.written.get(key) ?? []).filter((t) => now - t < 86_400_000);
      if (recent.length && now - recent.at(-1)! < 2_000) throw new SettingError(`${setting.label} : un changement vient d'être fait, réessaie dans quelques secondes`, 429);
      if (recent.length >= 40) throw new SettingError(`${setting.label} : déjà 40 changements depuis 24 h, NeoHome s'arrête là pour ménager la mémoire de la chaudière`, 429);
      await link.write(setting.address, Buffer.from([value]));
      this.written.set(key, [...recent, now]);
      const after = point.decode(await link.read(setting.address, 1));
      if (after !== value) throw new SettingError(`${setting.label} : la chaudière n'a pas pris le réglage (elle répond ${String(after)})`, 502);
      this.deps.log?.("info", `Chaudière Viessmann : ${setting.label} ${String(before)} → ${value}`);
      this.keep(key, value, this.now());
      return { key, value, changed: true };
    } catch (e) {
      if (e instanceof SettingError) throw e;
      throw new SettingError(e instanceof P300Error && e.kind === "refused" ? `${setting.label} : la chaudière refuse ce réglage` : `${setting.label} : ${(e as Error).message}`, 502);
    }
  }

  /** Lecture brute d'une adresse (diagnostic, réservé à l'administrateur). Lecture seule. */
  async probe(address: number, length: number): Promise<string> {
    if (!this.link || !this.st.connected) throw new P300Error("La chaudière n'est pas reliée", "closed");
    return hex(await this.link.read(address, length));
  }
}
