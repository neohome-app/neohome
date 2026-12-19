import { EventEmitter } from "node:events";
import type { Store } from "../store/db.js";
import type { MdnsScanner, MdnsService } from "../wifi/discovery.js";
import { isLanIPv4 } from "../wifi/http.js";
import { HapClient, HapError, newController, type HapController, type HapTarget, type HapValue } from "./client.js";
import { describeAccessory, type HomeKitAccessoryInfo, describeDump, type DumpAccessory} from "./model.js";

/**
 * Les accessoires et ponts HomeKit appairés à NeoHome (passerelle de volets, pont d'éclairage…).
 * NeoHome garde une connexion chiffrée ouverte avec chacun : les ordres partent tout de suite,
 * et l'accessoire y pousse ses changements (volet fermé au mur, par exemple).
 */

export interface HomeKitBridgeConfig {
  /** Identifiant HomeKit de l'accessoire (AA:BB:CC:DD:EE:FF). */
  id: string;
  name: string;
  host: string;
  port: number;
  model: string | null;
  /** Clé publique durable de l'accessoire. */
  accessoryKey: string;
  /** Identifiant sous lequel l'accessoire signe, s'il diffère de celui qu'il annonce (rare). */
  pairingId?: string;
  addedAt: number;
}

export interface HomeKitFound {
  id: string;
  name: string;
  host: string;
  port: number;
  model: string | null;
  /** Pont (plusieurs appareils derrière lui) ou accessoire seul. */
  bridge: boolean;
  /** Déjà relié à un contrôleur HomeKit (NeoHome ou un autre) : il n'accepte plus d'appairage. */
  taken: boolean;
  /** Déjà appairé à ce NeoHome. */
  known: boolean;
}

export interface HomeKitBridgeView {
  id: string;
  name: string;
  host: string;
  model: string | null;
  online: boolean | null;
  error: string | null;
  accessories: HomeKitAccessoryInfo[];
}

export interface HomeKitState {
  scanning: boolean;
  /** Recherche automatique possible (mDNS). */
  mdns: boolean;
  found: HomeKitFound[];
  bridges: HomeKitBridgeView[];
}

export interface HomeKitHubOptions {
  store: Store;
  mdns?: MdnsScanner;
  client?: (target: HapTarget) => HapClient;
  scanMs?: number;
  now?: () => number;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

const CONTROLLER = "homekit.controller";
const BRIDGES = "homekit.bridges";

export const normalizeId = (id: string) => id.trim().toUpperCase();

/** « 12345678 », « 123 45 678 » ou « 123-45-678 » → « 123-45-678 ». */
export function normalizePin(pin: string): string {
  const digits = pin.replace(/\D/g, "");
  if (digits.length !== 8) throw new HapError("Le code HomeKit fait 8 chiffres (sur l'étiquette de l'accessoire ou dans sa boîte).", 400);
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

/** Annonces mDNS `_hap._tcp` → accessoires HomeKit vus sur le réseau. */
export function fromHapMdns(services: MdnsService[]): Array<Omit<HomeKitFound, "known">> {
  const out = new Map<string, Omit<HomeKitFound, "known">>();
  for (const s of services) {
    if (s.type !== "hap" || !s.txt.id) continue;
    const host = s.addresses.find(isLanIPv4) ?? s.addresses[0];
    if (!host) continue;
    const id = normalizeId(s.txt.id);
    out.set(id, { id, name: s.name, host, port: s.port, model: s.txt.md || null, bridge: s.txt.ci === "2", taken: (Number(s.txt.sf ?? 0) & 1) === 0 });
  }
  return [...out.values()].sort((a, b) => a.name.localeCompare(b.name, "fr"));
}

interface Runtime {
  client: HapClient | null;
  opening: Promise<HapClient> | null;
  accessories: HomeKitAccessoryInfo[];
  online: boolean | null;
  error: string | null;
}

export class HomeKitHub extends EventEmitter<{ change: []; values: [bridge: string, values: HapValue[]]; up: [bridge: string]; removed: [bridge: string] }> {
  private controller: HapController;
  private bridges = new Map<string, HomeKitBridgeConfig>();
  private rt = new Map<string, Runtime>();
  private found = new Map<string, Omit<HomeKitFound, "known">>();
  private scanning: Promise<void> | null = null;
  private readonly now: () => number;

  constructor(private readonly opts: HomeKitHubOptions) {
    super();
    this.now = opts.now ?? Date.now;
    let c = opts.store.setting<HapController | null>(CONTROLLER, null);
    if (!c) {
      c = newController();
      opts.store.setSetting(CONTROLLER, c);
    }
    this.controller = c;
    for (const b of opts.store.setting<HomeKitBridgeConfig[]>(BRIDGES, [])) this.bridges.set(b.id, b);
  }

  get mdnsAvailable() {
    return Boolean(this.opts.mdns);
  }

  private save() {
    this.opts.store.setSetting(BRIDGES, [...this.bridges.values()]);
  }

  private runtime(id: string): Runtime {
    let r = this.rt.get(id);
    if (!r) {
      r = { client: null, opening: null, accessories: [], online: null, error: null };
      this.rt.set(id, r);
    }
    return r;
  }

  has(id: string) {
    return this.bridges.has(normalizeId(id));
  }

  bridge(id: string): HomeKitBridgeConfig | undefined {
    return this.bridges.get(normalizeId(id));
  }

  bridgeIds(): string[] {
    return [...this.bridges.keys()];
  }

  accessory(bridge: string, aid: number): HomeKitAccessoryInfo | undefined {
    return this.rt.get(normalizeId(bridge))?.accessories.find((a) => a.aid === aid);
  }

  /** La session chiffrée avec ce pont est-elle ouverte en ce moment ? */
  connected(bridge: string): boolean {
    return Boolean(this.rt.get(normalizeId(bridge))?.client?.secure);
  }

  state(): HomeKitState {
    return {
      scanning: this.scanning !== null,
      mdns: this.mdnsAvailable,
      found: [...this.found.values()].map((f) => ({ ...f, known: this.bridges.has(f.id) })),
      bridges: [...this.bridges.values()]
        .map((b) => {
          const r = this.rt.get(b.id);
          return { id: b.id, name: b.name, host: b.host, model: b.model, online: r?.online ?? null, error: r?.error ?? null, accessories: r?.accessories ?? [] };
        })
        .sort((a, b) => a.name.localeCompare(b.name, "fr")),
    };
  }

  /* ---------------- Recherche ---------------- */

  /** Écoute les annonces HomeKit du réseau ; suit au passage un pont connu qui a changé d'adresse ou de port. */
  async scan(): Promise<HomeKitState> {
    const mdns = this.opts.mdns;
    if (!mdns) throw new HapError("La recherche automatique n'est pas disponible ici.", 409);
    this.scanning ??= (async () => {
      this.emit("change");
      try {
        const seen = fromHapMdns(await mdns(["hap"], this.opts.scanMs ?? 4_000));
        this.found = new Map(seen.map((f) => [f.id, f]));
        let moved = false;
        for (const f of seen) {
          const b = this.bridges.get(f.id);
          if (b && isLanIPv4(f.host) && (b.host !== f.host || b.port !== f.port)) {
            this.opts.log?.("info", `HomeKit : ${b.name} a changé d'adresse (${b.host}:${b.port} → ${f.host}:${f.port})`);
            b.host = f.host;
            b.port = f.port;
            moved = true;
          }
        }
        if (moved) this.save();
      } finally {
        this.scanning = null;
        this.emit("change");
      }
    })();
    await this.scanning;
    return this.state();
  }

  /* ---------------- Appairage ---------------- */

  /** Appaire un accessoire vu sur le réseau, avec son code à 8 chiffres, puis lit ce qu'il expose. */
  async pair(input: { id: string; pin: string }): Promise<HomeKitBridgeView> {
    const id = normalizeId(input.id);
    const pin = normalizePin(input.pin);
    if (this.bridges.has(id)) throw new HapError("Cet accessoire est déjà relié à NeoHome.", 409);
    const f = this.found.get(id);
    if (!f) throw new HapError("Accessoire introuvable : relance la recherche.", 404);
    if (!isLanIPv4(f.host)) throw new HapError("Adresse hors du réseau local", 400);
    const target = { host: f.host, port: f.port };
    const pairing = await this.newClient(target).pairSetup(pin, this.controller);
    this.bridges.set(id, { id, name: f.name, host: f.host, port: f.port, model: f.model, accessoryKey: pairing.accessoryKey, ...(pairing.accessoryId !== id ? { pairingId: pairing.accessoryId } : {}), addedAt: this.now() });
    this.save();
    this.found.set(id, { ...f, taken: true });
    this.opts.log?.("info", `HomeKit : ${f.name} appairé`);
    try {
      await this.refresh(id);
    } catch {
      /* l'appairage est fait ; la lecture sera retentée à la prochaine relève */
    }
    this.emit("change");
    return this.state().bridges.find((b) => b.id === id)!;
  }

  private newClient(target: HapTarget): HapClient {
    return this.opts.client ? this.opts.client(target) : new HapClient(target);
  }

  /** Retire NeoHome de l'accessoire (qui redevient appairable ailleurs) et l'oublie. */
  async unpair(id: string): Promise<void> {
    const key = normalizeId(id);
    const b = this.bridges.get(key);
    if (!b) throw new HapError("Accessoire HomeKit inconnu", 404);
    try {
      await (await this.session(key)).unpair(this.controller);
    } catch (err) {
      // Injoignable : on l'oublie quand même. Il faudra le remettre à zéro pour l'appairer ailleurs.
      this.opts.log?.("warn", `HomeKit : ${b.name} n'a pas confirmé le retrait (${(err as Error).message})`);
    }
    this.rt.get(key)?.client?.close();
    this.rt.delete(key);
    this.bridges.delete(key);
    this.save();
    const f = this.found.get(key);
    if (f) this.found.set(key, { ...f, taken: false });
    this.emit("removed", key);
    this.emit("change");
  }

  /* ---------------- Session ---------------- */

  /** La connexion chiffrée avec ce pont, ouverte au besoin. */
  session(id: string): Promise<HapClient> {
    const key = normalizeId(id);
    const b = this.bridges.get(key);
    if (!b) return Promise.reject(new HapError("Accessoire HomeKit inconnu", 404));
    const r = this.runtime(key);
    if (r.client?.secure) return Promise.resolve(r.client);
    r.opening ??= this.open(b, r).finally(() => {
      r.opening = null;
    });
    return r.opening;
  }

  private async open(b: HomeKitBridgeConfig, r: Runtime): Promise<HapClient> {
    const attempt = async () => {
      const c = this.newClient({ host: b.host, port: b.port });
      await c.verify(this.controller, { accessoryId: b.pairingId ?? b.id, accessoryKey: b.accessoryKey });
      return c;
    };
    let c: HapClient;
    try {
      try {
        c = await attempt();
      } catch (err) {
        // Un accessoire HomeKit change de port à chaque redémarrage : on relit son annonce et on réessaie.
        const before = `${b.host}:${b.port}`;
        if (!(err instanceof HapError) || err.status !== 504 || !this.opts.mdns) throw err;
        await this.scan().catch(() => {});
        if (`${b.host}:${b.port}` === before) throw err;
        c = await attempt();
      }
    } catch (err) {
      const msg = (err as Error).message;
      const was = r.online;
      r.online = false;
      r.error = msg;
      if (was !== false) this.emit("change");
      throw err;
    }
    r.client?.close();
    r.client = c;
    r.online = true;
    r.error = null;
    c.on("values", (v) => r.client === c && this.emit("values", b.id, v));
    c.on("close", () => {
      if (r.client !== c) return;
      r.client = null;
    });
    this.emit("up", b.id);
    this.emit("change");
    // À chaque session rouverte, on relit ce que le pont expose (un volet a pu être ajouté entre-temps).
    void this.describe(b.id, c).catch(() => {});
    return c;
  }

  /** Relit la liste de ce que le pont expose (nouveau volet ajouté dans l'appli du fabricant…). */
  async refresh(id: string): Promise<HomeKitAccessoryInfo[]> {
    const key = normalizeId(id);
    return this.describe(key, await this.session(key));
  }

  /** Diagnostic : tous les services et caractéristiques bruts d'un pont (lecture seule). */
  async dump(id: string): Promise<DumpAccessory[]> {
    const c = await this.session(normalizeId(id));
    return (await c.accessories()).map(describeDump);
  }

  private async describe(key: string, c: HapClient): Promise<HomeKitAccessoryInfo[]> {
    const list = (await c.accessories()).map(describeAccessory);
    const r = this.runtime(key);
    r.accessories = list;
    const b = this.bridges.get(key);
    const self = list.find((a) => a.aid === 1);
    if (b && self?.model && b.model !== self.model) {
      b.model = self.model;
      this.save();
    }
    this.emit("change");
    return list;
  }

  stop() {
    for (const r of this.rt.values()) r.client?.close();
    this.rt.clear();
  }
}
