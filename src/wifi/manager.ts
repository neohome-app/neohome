import { EventEmitter } from "node:events";
import type { Action, ActionSet, CommandBackend } from "../commands/types.js";
import type { Device, DeviceKind } from "../devices.js";
import type { Ingest } from "../ingest.js";
import type { Store } from "../store/db.js";
import { fromMdns, MDNS_TYPES, type Discovered, type MdnsScanner } from "./discovery.js";
import { assignKey, espEntity, esphomeKind, espValue, SseParser, type EspState, type SseEvent } from "./esphome.js";
import { HapError, type HapValue } from "../homekit/client.js";
import { normalizeId, type HomeKitHub } from "../homekit/hub.js";
import { homekitReadings, watched, type HomeKitProfile } from "../homekit/model.js";
import { baseUrl, HttpSession, isLanIPv4, parseHost, slug, WifiError, type FetchFn } from "./http.js";
import { wizActions, wizCaps, wizId, wizKelvinRange, wizKind, wizPilot, wizReadings, WIZ_PORT, type WizCaps, type WizSocket } from "./wiz.js";
import { CAMERA_GROUPS, cameraHasPtz, cameraInfo, cameraMove, cameraReadings, cameraSet, cameraSettings, nudgePlan, PTZ_SPAN_MS, type CameraInfo, type CameraSetting, type PtzDirection } from "./tuyaCamera.js";
import { PtzGlide } from "./ptzGlide.js";
import { coverTravel } from "../covers/travel.js";
import { lightExtras, NO_LIGHT_EXTRAS, optionDps, sceneDps, timerDps, type TuyaLightExtras } from "./tuyaLight.js";
import { TUYA_PORT, TuyaSession, tuyaActions, tuyaCommand, tuyaKind, tuyaProfile, tuyaReadings, type Dps, type TuyaProfile, type TuyaTarget, type TuyaVersion } from "./tuya.js";
import { isSleepy, mergeStatus, parseShellyInfo, shellyGen1Readings, shellyKind, shellyPowerTarget, shellyReadings, type ShellyInfo, type ShellyPowerTarget } from "./shelly.js";

export { WifiError } from "./http.js";

/** Ce que NeoHome garde de chaque appareil Wi-Fi ajouté (réglage `wifi.devices`). */
export type WifiType = "shelly" | "esphome" | "wiz" | "tuya" | "homekit";

export interface WifiDeviceConfig {
  id: string;
  type: WifiType;
  host: string;
  port: number;
  name: string | null;
  model: string | null;
  /** Génération Shelly (1, 2, 3, 4) ; null pour ESPHome. */
  gen: number | null;
  fw: string | null;
  mac: string | null;
  username?: string;
  password?: string;
  /** Sur pile, endormi la plupart du temps (Shelly H&T) : les valeurs arrivent quand il se réveille. */
  sleepy?: boolean;
  kind: DeviceKind;
  /** Shelly : ce que « marche / arrêt » commande. */
  power?: ShellyPowerTarget | null;
  /** ESPHome : clé de lecture de chaque entité (null = ignorée), et entité « marche / arrêt ». */
  esphome?: { keys: Record<string, string | null>; power: string | null };
  /** WiZ : adresse MAC, nom de module et ce que l'appareil sait régler. */
  wiz?: { mac: string; module: string | null; caps: WizCaps };
  /** Tuya : identifiant de l'appareil, clé locale (jamais renvoyée à l'interface), version du protocole, et ce qu'il sait faire. */
  tuya?: { devId: string; key: string; version: TuyaVersion; profile: TuyaProfile };
  /** HomeKit : le pont appairé qui porte l'appareil, son numéro derrière ce pont, et ce qu'il sait faire. */
  homekit?: { bridge: string; aid: number; profile: HomeKitProfile };
  addedAt: number;
}

/** Ce que l'interface montre d'une caméra Tuya : ses réglages, et si elle tourne. */
export interface TuyaCameraView {
  online: boolean | null;
  lastSeen: number | null;
  error: string | null;
  /** La caméra sait tourner (haut, bas, gauche, droite). */
  ptz: boolean;
  settings: CameraSetting[];
  info: CameraInfo[];
  groups: Record<string, string>;
}

export interface WifiDeviceView {
  id: string;
  type: WifiType;
  name: string;
  host: string;
  port: number;
  model: string | null;
  gen: number | null;
  fw: string | null;
  kind: DeviceKind;
  hasPassword: boolean;
  sleepy: boolean;
  online: boolean | null;
  lastSeen: number | null;
  error: string | null;
  readings: Record<string, number | boolean | string>;
  canSwitch: boolean;
  owner: { id: string; name: string } | null;
}

export interface WifiState {
  enabled: true;
  /** Recherche automatique (mDNS) disponible. */
  mdns: boolean;
  scanning: boolean;
  lastScan: { at: number; found: number; error: string | null } | null;
  discovered: Array<Discovered & { known: boolean }>;
  devices: WifiDeviceView[];
  events: Array<{ t: number; level: "info" | "ok" | "warn" | "error"; msg: string }>;
}

export interface WifiOptions {
  store: Store;
  devices: () => Device[];
  ingest?: Ingest;
  fetch?: FetchFn;
  mdns?: MdnsScanner;
  /** Canal UDP des appareils WiZ (absent : WiZ désactivé). */
  wiz?: WizSocket;
  /** Connexion à un appareil Tuya (remplacée dans les tests). */
  tuyaSession?: (target: TuyaTarget) => TuyaSession;
  /** Accessoires HomeKit appairés (absent : HomeKit désactivé). */
  homekit?: HomeKitHub;
  /** Relecture complète d'un pont HomeKit, en plus de ce qu'il pousse de lui-même (5 min par défaut). */
  homekitReadMs?: number;
  /** Volet HomeKit en mouvement : relu à ce rythme jusqu'à l'arrivée, pour sa vraie position (1 s par défaut). */
  homekitFollowMs?: number;
  /**
   * Arrêt d'un volet qui ne sait pas s'arrêter (« va là où tu es ») : on vise où il sera dans ce délai,
   * le temps que l'ordre lui parvienne. Mieux vaut qu'il finisse un poil plus loin que de le voir repartir
   * en arrière (1 s par défaut).
   */
  homekitStopLeadMs?: number;
  /** Suivi d'un volet abandonné au bout de ce temps sans arrivée (2 min par défaut). */
  homekitFollowForMs?: number;
  /** Pont injoignable : premier délai avant de réessayer, doublé à chaque échec jusqu'à 10 min (30 s par défaut). */
  homekitRetryMs?: number;
  /** Durée maximale d'une rotation de caméra sans ordre d'arrêt (8 s par défaut). */
  ptzMaxMs?: number;
  /** Relève des Shelly, et reconnexion des flux ESPHome (30 s par défaut). */
  pollMs?: number;
  /** Durée d'écoute du réseau lors d'une recherche. */
  scanMs?: number;
  /** Durée de lecture du flux ESPHome lors de l'ajout. */
  probeMs?: number;
  timeoutMs?: number;
  /** Une valeur inchangée n'est réenregistrée qu'après ce délai (pas d'historique gonflé par la relève). */
  repeatMs?: number;
  now?: () => number;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
}

interface Runtime {
  session: HttpSession;
  status: Record<string, unknown> | null;
  readings: Record<string, number | boolean | string>;
  lastSeen: number | null;
  error: string | null;
  fails: number;
  online: boolean | null;
  stream: AbortController | null;
}

const SETTING = "wifi.devices";
const OFFLINE_AFTER = 3; // relèves ratées d'affilée avant « ne répond pas »

/**
 * Intégration « Wi-Fi local » : Shelly (RPC HTTP, relève toutes les 30 s, notifications par
 * WebSocket sortant pour les modèles sur pile) et ESPHome (flux SSE du serveur web).
 * Découverte mDNS ou ajout par adresse IP, lectures NeoHome, pilotage marche/arrêt. Aucun cloud.
 */
export class WifiManager extends EventEmitter<{ change: [WifiState] }> implements CommandBackend {
  readonly id = "wifi";
  readonly connected = true;
  private configs = new Map<string, WifiDeviceConfig>();
  private rt = new Map<string, Runtime>();
  private discovered = new Map<string, Discovered>();
  private scanning = false;
  private lastScan: WifiState["lastScan"] = null;
  private events: WifiState["events"] = [];
  private recorded = new Map<string, { json: string; at: number }>();
  private timer: NodeJS.Timeout | null = null;
  /** Connexions gardées ouvertes avec les appareils Tuya : ils y poussent leurs changements. */
  private tuya = new Map<string, TuyaSession>();
  /** Arrêt automatique des rotations de caméra en cours. */
  private ptzGuard = new Map<string, ReturnType<typeof setTimeout>>();
  /** Dernier numéro d'ordre de rotation reçu par caméra. */
  private ptzSeq = new Map<string, number>();
  /** Glissement en cours par caméra : un nouvel ordre (glissement, flèche, arrêt) reprend la main. */
  private ptzRun = new Map<string, number>();
  /** Glissement suivi (la caméra tourne pendant le geste), par caméra. */
  private glides = new Map<string, PtzGlide>();
  /** Dernière relecture complète de chaque pont HomeKit. */
  private homekitRead = new Map<string, number>();
  /** Pont injoignable : échecs d'affilée et prochaine tentative (on ne le harcèle pas toutes les 30 s). */
  private homekitRetry = new Map<string, { fails: number; next: number }>();
  /** Volets HomeKit qui bougent (id → fin du suivi) : relus chaque seconde jusqu'à l'arrivée. */
  private following = new Map<string, number>();
  /** Relecture rapide en cours, par pont. */
  private followTimers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Dernier ordre donné à chaque volet HomeKit : d'où il partait, où il va, quand. Sert à l'arrêter au bon endroit. */
  private coverRuns = new Map<string, { from: number; to: number; at: number }>();
  private readonly fetchFn: FetchFn;
  private readonly now: () => number;

  constructor(private readonly opts: WifiOptions) {
    super();
    this.fetchFn = opts.fetch ?? ((url, init) => fetch(url, init));
    this.now = opts.now ?? Date.now;
    for (const c of opts.store.setting<WifiDeviceConfig[]>(SETTING, [])) this.configs.set(c.id, c);
    opts.wiz?.onPush((host, params) => this.onWizPush(host, params));
    const hk = opts.homekit;
    if (hk) {
      hk.on("values", (bridge, values) => this.onHomeKitValues(bridge, values));
      // Session (r)ouverte : on relit tout et on redemande au pont de pousser ses changements.
      hk.on("up", (bridge) => void this.syncHomeKit(bridge, true));
      hk.on("removed", (bridge) => {
        for (const c of this.homekitOf(bridge)) this.forget(c.id);
        this.changed();
      });
    }
  }

  get mdnsAvailable() {
    return Boolean(this.opts.mdns || this.opts.wiz);
  }

  /* ---------------- Cycle de vie ---------------- */

  start() {
    if (this.timer) return;
    void this.pollAll();
    this.timer = setInterval(() => void this.pollAll(), this.opts.pollMs ?? 30_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const r of this.rt.values()) r.stream?.abort();
    for (const t of this.ptzGuard.values()) clearTimeout(t);
    this.ptzGuard.clear();
    for (const g of this.glides.values()) g.drop();
    this.glides.clear();
    for (const s of this.tuya.values()) s.close();
    this.tuya.clear();
    this.opts.wiz?.close();
    for (const t of this.followTimers.values()) clearTimeout(t);
    this.followTimers.clear();
    this.following.clear();
    this.opts.homekit?.stop();
  }

  /** Relève tous les Shelly, (re)branche les flux ESPHome et les sessions HomeKit. */
  async pollAll(): Promise<void> {
    const bridges = new Set([...this.configs.values()].flatMap((c) => (c.homekit ? [normalizeId(c.homekit.bridge)] : [])));
    // Aussi les ponts appairés sans appareil suivi : la passerelle de volets qui revient sur le réseau
    // (débranchée après une association) est reprise toute seule, et ses nouveaux volets relus.
    for (const b of this.opts.homekit?.state().bridges ?? []) bridges.add(normalizeId(b.id));
    await Promise.allSettled([
      ...[...this.configs.values()].map((c) => {
        if (c.type === "shelly") return this.pollShelly(c.id);
        if (c.type === "wiz") return this.pollWiz(c.id);
        if (c.type === "tuya") return this.pollTuya(c.id);
        if (c.type === "esphome" && !this.runtime(c).stream) void this.streamEsphome(c.id);
        return undefined;
      }),
      ...[...bridges].map((b) => this.pollHomeKit(b)),
    ]);
  }

  /* ---------------- Persistance ---------------- */

  private save() {
    this.opts.store.setSetting(SETTING, [...this.configs.values()]);
  }

  private runtime(c: WifiDeviceConfig): Runtime {
    let r = this.rt.get(c.id);
    const base = baseUrl(c.host, c.port);
    if (!r || r.session.base !== base) {
      r?.stream?.abort();
      r = {
        session: new HttpSession(this.fetchFn, base, c.password ? { username: c.username, password: c.password } : undefined, "admin", this.opts.timeoutMs ?? 5_000),
        status: r?.status ?? null,
        readings: r?.readings ?? {},
        lastSeen: r?.lastSeen ?? null,
        error: null,
        fails: 0,
        online: r?.online ?? null,
        stream: null,
      };
      this.rt.set(c.id, r);
    }
    return r;
  }

  config(id: string): WifiDeviceConfig | undefined {
    return this.configs.get(id);
  }

  /* ---------------- Vue ---------------- */

  private ownerOf(id: string): Device | undefined {
    return this.opts.devices().find((d) => d.integration === "wifi" && d.externalId === id);
  }

  private knownHost(host: string) {
    return [...this.configs.values()].find((c) => c.host === host);
  }

  view(c: WifiDeviceConfig): WifiDeviceView {
    const r = this.rt.get(c.id);
    const owner = this.ownerOf(c.id);
    return {
      id: c.id,
      type: c.type,
      name: c.name ?? c.id,
      host: c.host,
      port: c.port,
      model: c.model,
      gen: c.gen,
      fw: c.fw,
      kind: c.kind,
      hasPassword: Boolean(c.password),
      sleepy: Boolean(c.sleepy),
      online: r?.online ?? null,
      lastSeen: r?.lastSeen ?? null,
      error: r?.error ?? null,
      readings: r?.readings ?? {},
      canSwitch: c.type === "wiz" ? true : c.type === "tuya" ? Boolean(c.tuya?.profile.power) : c.type === "homekit" ? c.homekit?.profile.on !== undefined : c.type === "shelly" ? Boolean(c.power) : Boolean(c.esphome?.power),
      owner: owner ? { id: owner.id, name: owner.name } : null,
    };
  }

  state(): WifiState {
    return {
      enabled: true,
      mdns: this.mdnsAvailable,
      scanning: this.scanning,
      lastScan: this.lastScan,
      discovered: [...this.discovered.values()].map((d) => ({ ...d, known: this.configs.has(d.id) || Boolean(this.knownHost(d.host)) })),
      devices: [...this.configs.values()].map((c) => this.view(c)).sort((a, b) => a.name.localeCompare(b.name, "fr")),
      events: [...this.events],
    };
  }

  private push(level: WifiState["events"][number]["level"], msg: string) {
    this.events.push({ t: this.now(), level, msg });
    if (this.events.length > 30) this.events.splice(0, this.events.length - 30);
    this.opts.log?.(level === "error" ? "error" : level === "warn" ? "warn" : "info", `Wi-Fi : ${msg}`);
  }

  private changed() {
    this.emit("change", this.state());
  }

  /* ---------------- Découverte ---------------- */

  async scan(): Promise<WifiState> {
    const { mdns, wiz } = this.opts;
    if (!mdns && !wiz) throw new WifiError("La recherche automatique n'est pas disponible ici : ajoute l'appareil par son adresse IP.", 409);
    if (this.scanning) return this.state();
    this.scanning = true;
    this.changed();
    try {
      const ms = this.opts.scanMs ?? 4_000;
      // Deux écoutes en même temps : annonces mDNS (Shelly, ESPHome) et appel UDP (WiZ).
      const [m, w] = await Promise.allSettled([mdns ? mdns(MDNS_TYPES, ms) : Promise.resolve([]), wiz ? wiz.discover(ms) : Promise.resolve([])]);
      const bulbs: Discovered[] = w.status === "fulfilled" ? w.value.filter((b) => isLanIPv4(b.host)).map((b) => ({ id: wizId(b.mac), type: "wiz", name: `WiZ ${b.mac.slice(-4)}`, host: b.host, port: WIZ_PORT, model: null, gen: null, via: "udp", seenAt: this.now() })) : [];
      // Si l'une des deux écoutes échoue, l'autre garde ses résultats ; les deux en échec = recherche impossible.
      if (m.status === "rejected" && (w.status === "rejected" || !wiz)) throw m.reason;
      if (w.status === "rejected" && !mdns) throw w.reason;
      const found = [...(m.status === "fulfilled" ? fromMdns(m.value, this.now()) : []), ...bulbs];
      for (const d of found) {
        this.discovered.set(d.id, d);
        // Adresse changée (DHCP) : on suit l'appareil.
        const c = this.configs.get(d.id);
        if (c && c.host !== d.host && isLanIPv4(d.host)) {
          this.push("info", `${c.name ?? c.id} a changé d'adresse : ${c.host} → ${d.host}`);
          c.host = d.host;
          this.save();
        }
      }
      this.lastScan = { at: this.now(), found: found.length, error: null };
    } catch (err) {
      this.lastScan = { at: this.now(), found: 0, error: (err as Error).message };
      this.push("error", `Recherche impossible : ${(err as Error).message}`);
    } finally {
      this.scanning = false;
    }
    this.changed();
    return this.state();
  }

  /* ---------------- Ajout / retrait ---------------- */

  /**
   * Interroge l'adresse, reconnaît un Shelly (`/shelly`) ou un ESPHome (`/events`), lit son état
   * et l'ajoute à la liste suivie. Rajouter une adresse connue met à jour ses réglages (mot de passe).
   */
  async add(input: { host: string; username?: string; password?: string }): Promise<WifiDeviceView> {
    const { host, port } = parseHost(input.host);
    const creds = input.password ? { username: input.username || undefined, password: input.password } : undefined;
    const prev = this.knownHost(host);
    const keepCreds = creds ?? (prev?.password ? { username: prev.username, password: prev.password } : undefined);
    const session = new HttpSession(this.fetchFn, baseUrl(host, port), keepCreds, "admin", this.opts.timeoutMs ?? 5_000);
    const hinted = [...this.discovered.values()].find((d) => d.host === host);

    let cfg: WifiDeviceConfig | null = null;
    let readings: Record<string, number | boolean | string> = {};
    let status: Record<string, unknown> | null = null;
    // Une ampoule WiZ ne parle pas HTTP : on l'interroge d'abord en UDP (réponse en moins d'une seconde).
    if (this.opts.wiz && (!hinted || hinted.type === "wiz")) {
      const w = await this.probeWiz(host);
      if (w) {
        cfg = w.cfg;
        readings = w.readings;
      } else if (hinted?.type === "wiz") throw new WifiError("L'appareil WiZ ne répond pas. Vérifie « Autoriser la communication locale » dans l'appli WiZ.", 404);
    }
    if (!cfg && hinted?.type !== "esphome") {
      const info = await this.probeShelly(session);
      if (info) {
        status = await this.shellyStatus(session, info.gen);
        readings = info.gen === 1 ? shellyGen1Readings(status) : shellyReadings(status);
        cfg = {
          id: info.id,
          type: "shelly",
          host,
          port,
          name: info.name ?? hinted?.name ?? null,
          model: [info.app, info.model && info.model !== info.app ? info.model : null].filter(Boolean).join(" · ") || null,
          gen: info.gen,
          fw: info.fw,
          mac: info.mac,
          sleepy: isSleepy(status),
          kind: shellyKind(info.gen, status),
          power: shellyPowerTarget(info.gen, status),
          addedAt: this.now(),
        };
      }
    }
    if (!cfg) {
      const esp = await this.probeEsphome(session);
      if (!esp) throw new WifiError("Ni Shelly, ni ESPHome, ni WiZ ne répond à cette adresse. Pour un ESPHome, active « web_server: » dans sa configuration ; pour un WiZ, « Autoriser la communication locale » dans son appli.", 404);
      const id = hinted?.type === "esphome" ? hinted.id : `esphome-${slug(esp.title ?? host).replace(/_/g, "-")}`;
      cfg = { id, type: "esphome", host, port, name: esp.title ?? hinted?.name ?? null, model: hinted?.model ?? "ESPHome", gen: null, fw: null, mac: null, kind: esphomeKind(esp.keys), esphome: { keys: esp.keys, power: esp.power }, addedAt: this.now() };
      readings = esp.readings;
    }
    if (keepCreds) {
      cfg.username = keepCreds.username;
      cfg.password = keepCreds.password;
    }
    const existing = this.configs.get(cfg.id);
    if (existing) cfg = { ...existing, ...cfg, addedAt: existing.addedAt, name: existing.name ?? cfg.name, esphome: cfg.esphome ? { keys: { ...cfg.esphome.keys, ...existing.esphome?.keys }, power: existing.esphome?.power ?? cfg.esphome.power } : undefined };
    if (prev && prev.id !== cfg.id) this.forget(prev.id);
    this.configs.set(cfg.id, cfg);
    this.save();
    const r = this.runtime(cfg);
    r.session.setCredentials(keepCreds);
    if (status) r.status = status;
    this.seen(cfg, r, readings);
    this.push("ok", `${cfg.name ?? cfg.id} ajouté (${cfg.type === "shelly" ? `Shelly Gen${cfg.gen}` : cfg.type === "wiz" ? "WiZ" : "ESPHome"}, ${host}).`);
    if (cfg.type === "esphome") void this.streamEsphome(cfg.id);
    if (cfg.type === "wiz") this.opts.wiz?.register(host);
    this.changed();
    return this.view(cfg);
  }

  /** Oublie un appareil (plus de relève). L'appareil de la maison, s'il y en a un, garde son historique. */
  remove(id: string) {
    const c = this.configs.get(id);
    if (!c) throw new WifiError("Appareil Wi-Fi inconnu", 404);
    this.forget(id);
    this.push("info", `${c.name ?? c.id} retiré de la liste.`);
    this.changed();
  }

  private forget(id: string) {
    this.tuya.get(id)?.close();
    this.tuya.delete(id);
    clearTimeout(this.ptzGuard.get(id));
    this.ptzGuard.delete(id);
    this.glides.get(id)?.drop();
    this.glides.delete(id);
    this.rt.get(id)?.stream?.abort();
    this.rt.delete(id);
    this.configs.delete(id);
    this.save();
  }

  /** Après l'ajout à la maison : reprend les dernières valeurs connues. */
  replay(id: string) {
    const c = this.configs.get(id);
    const r = this.rt.get(id);
    const dev = this.ownerOf(id);
    if (!c || !r || !dev) return;
    this.recorded.clear();
    this.record(dev, r.readings, r.lastSeen ?? this.now());
    if (r.online !== null) this.opts.ingest?.recordReading(dev.id, "nodeStatus", r.online ? "Alive" : "Dead", this.now(), "wifi");
  }

  /** Lecture à la demande depuis la fiche de l'appareil. */
  async refresh(device: Device): Promise<{ refreshed: string[]; skipped?: string }> {
    const c = device.externalId ? this.configs.get(device.externalId) : undefined;
    if (!c) return { refreshed: [], skipped: "appareil Wi-Fi inconnu" };
    if (c.type === "esphome") return { refreshed: [], skipped: "les valeurs ESPHome arrivent en direct" };
    if (c.type === "wiz") await this.pollWiz(c.id);
    else if (c.type === "tuya") await this.pollTuya(c.id);
    else if (c.homekit) await this.syncHomeKit(c.homekit.bridge, false);
    else await this.pollShelly(c.id);
    const r = this.rt.get(c.id);
    return r?.error ? { refreshed: [], skipped: r.error } : { refreshed: Object.keys(r?.readings ?? {}) };
  }

  /* ---------------- Lectures ---------------- */

  private seen(c: WifiDeviceConfig, r: Runtime, readings: Record<string, number | boolean | string>, at = this.now()) {
    const wasOnline = r.online;
    r.readings = { ...r.readings, ...readings };
    r.lastSeen = at;
    r.error = null;
    r.fails = 0;
    r.online = true;
    const dev = this.ownerOf(c.id);
    if (dev) {
      this.record(dev, readings, at);
      if (wasOnline !== true) this.opts.ingest?.recordReading(dev.id, "nodeStatus", "Alive", at, "wifi");
    }
    if (wasOnline === false) this.push("ok", `${c.name ?? c.id} répond de nouveau.`);
  }

  private failed(c: WifiDeviceConfig, r: Runtime, err: Error) {
    r.error = err.message;
    r.fails++;
    // Un appareil sur pile dort : ne pas répondre est normal.
    if (c.sleepy || r.fails < OFFLINE_AFTER || r.online === false) return;
    r.online = false;
    const dev = this.ownerOf(c.id);
    if (dev) this.opts.ingest?.recordReading(dev.id, "nodeStatus", "Dead", this.now(), "wifi");
    this.push("warn", `${c.name ?? c.id} ne répond plus (${err.message}).`);
    this.changed();
  }

  private record(dev: Device, readings: Record<string, unknown>, at: number) {
    const repeat = this.opts.repeatMs ?? 10 * 60_000;
    for (const [key, value] of Object.entries(readings)) {
      const k = `${dev.id}\u0000${key}`;
      const json = JSON.stringify(value);
      const prev = this.recorded.get(k);
      if (prev && prev.json === json && at - prev.at < repeat) continue;
      this.recorded.set(k, { json, at });
      this.opts.ingest?.recordReading(dev.id, key, value, at, "wifi");
    }
  }

  /* ---------------- Shelly ---------------- */

  private async probeShelly(session: HttpSession): Promise<ShellyInfo | null> {
    try {
      const res = await session.request("/shelly");
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      return parseShellyInfo(await res.json().catch(() => null));
    } catch (err) {
      if (err instanceof WifiError && err.status !== 401) throw err; // injoignable : inutile d'essayer ESPHome
      return null;
    }
  }

  private async rpc<T = unknown>(session: HttpSession, method: string, params?: Record<string, unknown>): Promise<T> {
    const body = JSON.stringify({ id: 1, src: "neohome", method, ...(params ? { params } : {}) });
    const res = await session.json<{ result?: T; error?: { code?: number; message?: string } }>("/rpc", { method: "POST", body, headers: { "content-type": "application/json" } });
    if (res.error) throw new WifiError(`Shelly : ${res.error.message ?? `erreur ${res.error.code}`}`, 502);
    return res.result as T;
  }

  private async shellyStatus(session: HttpSession, gen: number): Promise<Record<string, unknown>> {
    return gen === 1 ? session.json<Record<string, unknown>>("/status") : this.rpc<Record<string, unknown>>(session, "Shelly.GetStatus");
  }

  async pollShelly(id: string): Promise<void> {
    const c = this.configs.get(id);
    if (!c || c.type !== "shelly") return;
    const r = this.runtime(c);
    try {
      const status = await this.shellyStatus(r.session, c.gen ?? 2);
      r.status = status;
      this.seen(c, r, c.gen === 1 ? shellyGen1Readings(status) : shellyReadings(status));
      this.changed();
    } catch (err) {
      this.failed(c, r, err as Error);
    }
  }

  /**
   * Trame reçue d'un Shelly par WebSocket sortant (réglage « Outbound WebSocket » de l'appareil) :
   * NotifyFullStatus (état complet) ou NotifyStatus (changements). Seul moyen d'avoir les mesures
   * d'un H&T, qui dort entre deux envois. Un Shelly inconnu apparaît dans la liste « trouvés ».
   */
  handleShellyFrame(frame: unknown, remoteAddress?: string): boolean {
    const f = frame as { src?: unknown; method?: unknown; params?: unknown };
    if (!f || typeof f.src !== "string" || (f.method !== "NotifyFullStatus" && f.method !== "NotifyStatus")) return false;
    const params = f.params && typeof f.params === "object" ? (f.params as Record<string, unknown>) : null;
    if (!params) return false;
    const id = f.src.toLowerCase();
    const c = this.configs.get(id);
    const at = typeof params.ts === "number" && params.ts > 1e9 ? Math.min(Math.round(params.ts * 1000), this.now()) : this.now();
    if (!c) {
      const ip = remoteAddress?.replace(/^::ffff:/, "");
      if (ip && isLanIPv4(ip) && !this.discovered.has(id)) {
        this.discovered.set(id, { id, type: "shelly", name: id, host: ip, port: 80, model: null, gen: 2, via: "websocket", seenAt: this.now() });
        this.push("info", `Shelly ${id} s'est signalé (${ip}) : tu peux l'ajouter.`);
        this.changed();
      }
      return false;
    }
    const r = this.runtime(c);
    r.status = f.method === "NotifyFullStatus" ? mergeStatus(null, params) : mergeStatus(r.status, params);
    // Lectures de l'état complet reconstitué (les valeurs inchangées ne sont pas réenregistrées).
    this.seen(c, r, shellyReadings(r.status), at);
    this.changed();
    return true;
  }

  /* ---------------- WiZ ---------------- */

  /** Interroge une adresse en UDP : identité (`getSystemConfig`), plage de blancs, état du moment. */
  private async probeWiz(host: string): Promise<{ cfg: WifiDeviceConfig; readings: Record<string, number | boolean | string> } | null> {
    const wiz = this.opts.wiz;
    if (!wiz) return null;
    const ask = (method: string, ms: number) => wiz.request(host, { method }, ms).then((r) => r.result ?? null, () => null);
    const sys = await ask("getSystemConfig", 1_500);
    if (!sys || typeof sys.mac !== "string") return null;
    // Firmwares récents : `getModelConfig` ; plus anciens : `getUserConfig`. Aucun des deux n'est indispensable.
    const model = await ask("getModelConfig", 1_200);
    const range = wizKelvinRange(model) ?? wizKelvinRange(await ask("getUserConfig", 1_200));
    const module = typeof sys.moduleName === "string" ? sys.moduleName : null;
    const caps = wizCaps(module, range);
    const pilot = (await ask("getPilot", 2_000)) ?? {};
    const mac = sys.mac.toLowerCase();
    const cfg: WifiDeviceConfig = {
      id: wizId(mac),
      type: "wiz",
      host,
      port: WIZ_PORT,
      name: `${caps.socket ? "Prise" : "Lumière"} WiZ ${mac.slice(-4)}`,
      model: module,
      gen: null,
      fw: typeof sys.fwVersion === "string" ? sys.fwVersion : null,
      mac,
      kind: wizKind(caps),
      wiz: { mac, module, caps },
      addedAt: this.now(),
    };
    return { cfg, readings: wizReadings(pilot) };
  }

  async pollWiz(id: string): Promise<void> {
    const c = this.configs.get(id);
    const wiz = this.opts.wiz;
    if (!c || c.type !== "wiz" || !wiz) return;
    const r = this.runtime(c);
    try {
      const res = await wiz.request(c.host, { method: "getPilot" }, this.opts.timeoutMs ?? 3_000);
      if (!res.result) throw new WifiError(res.error?.message ?? "réponse vide", 502);
      this.seen(c, r, wizReadings(res.result));
      // L'inscription expire : on la renouvelle à chaque relève pour recevoir les changements à la seconde.
      wiz.register(c.host);
      this.changed();
    } catch (err) {
      this.failed(c, r, err as Error);
    }
  }

  /** Changement poussé par un appareil WiZ (interrupteur mural, appli, télécommande). */
  private onWizPush(host: string, params: Record<string, unknown>) {
    const mac = typeof params.mac === "string" ? params.mac.toLowerCase() : null;
    const c = (mac ? this.configs.get(wizId(mac)) : undefined) ?? [...this.configs.values()].find((x) => x.type === "wiz" && x.host === host);
    if (!c || c.type !== "wiz") return;
    if (c.host !== host && isLanIPv4(host)) {
      this.push("info", `${c.name ?? c.id} a changé d'adresse : ${c.host} → ${host}`);
      c.host = host;
      this.save();
    }
    this.seen(c, this.runtime(c), wizReadings(params));
    this.changed();
  }

  /* ---------------- Tuya (Smart Life, LSC Smart Connect…) ---------------- */

  private tuyaSessionFor(c: WifiDeviceConfig): TuyaSession {
    const t = c.tuya!;
    let s = this.tuya.get(c.id);
    if (s && (s.target.host !== c.host || s.target.key !== t.key || s.target.version !== t.version)) {
      s.close();
      s = undefined;
    }
    if (!s) {
      s = (this.opts.tuyaSession ?? ((target) => new TuyaSession(target)))({ host: c.host, port: c.port, id: t.devId, key: t.key, version: t.version });
      this.watchTuya(c.id, s);
    }
    return s;
  }

  /** Les changements poussés par l'appareil (bouton de la prise, appli, mesure qui bouge) arrivent ici. */
  private watchTuya(id: string, s: TuyaSession) {
    this.tuya.set(id, s);
    s.on("dps", (dps) => {
      const c = this.configs.get(id);
      if (!c?.tuya || this.tuya.get(id) !== s) return;
      const r = this.runtime(c);
      r.status = { ...(r.status ?? {}), ...dps };
      this.seen(c, r, tuyaReadings(c.tuya.profile, dps));
      this.changed();
    });
  }

  /**
   * Ajoute un appareil Tuya dont on connaît la clé locale (donnée par le compte Smart Life) et
   * l'adresse (vue sur le réseau). On lui parle tout de suite : une mauvaise clé est refusée ici.
   */
  async addTuya(input: { devId: string; key: string; host: string; versions: TuyaVersion[]; name?: string | null; model?: string | null }): Promise<WifiDeviceView> {
    if (!isLanIPv4(input.host)) throw new WifiError("Adresse hors du réseau local", 400);
    const id = `tuya-${input.devId.toLowerCase()}`;
    let session: TuyaSession | null = null;
    let dps: Dps | null = null;
    let lastError: Error | null = null;
    for (const version of input.versions) {
      const s = (this.opts.tuyaSession ?? ((target) => new TuyaSession(target)))({ host: input.host, port: TUYA_PORT, id: input.devId, key: input.key, version });
      try {
        dps = await s.status();
        session = s;
        break;
      } catch (err) {
        lastError = err as Error;
        s.close();
      }
    }
    if (!session || !dps) throw new WifiError(`L'appareil ne répond pas en local (${lastError?.message ?? "aucune réponse"}).`, 502);
    const profile = tuyaProfile(dps);
    if (!profile.power && profile.kind !== "camera") {
      session.close();
      throw new WifiError("NeoHome ne sait pas encore piloter ce type d'appareil Tuya (prises, lumières et caméras pour l'instant).", 422);
    }
    const existing = this.configs.get(id);
    const cfg: WifiDeviceConfig = {
      id,
      type: "tuya",
      host: input.host,
      port: TUYA_PORT,
      name: existing?.name ?? input.name ?? null,
      model: input.model ?? existing?.model ?? "Tuya",
      gen: null,
      fw: null,
      mac: null,
      kind: tuyaKind(profile),
      tuya: { devId: input.devId, key: input.key, version: session.target.version, profile },
      addedAt: existing?.addedAt ?? this.now(),
    };
    this.tuya.get(id)?.close();
    this.configs.set(id, cfg);
    this.save();
    this.watchTuya(id, session);
    const r = this.runtime(cfg);
    r.status = dps;
    this.seen(cfg, r, tuyaReadings(profile, dps));
    this.push("ok", `${cfg.name ?? cfg.id} ajouté (Tuya ${session.target.version}, ${input.host}).`);
    this.changed();
    return this.view(cfg);
  }

  async pollTuya(id: string): Promise<void> {
    const c = this.configs.get(id);
    if (!c?.tuya) return;
    const r = this.runtime(c);
    try {
      const dps = await this.tuyaSessionFor(c).status();
      r.status = { ...(r.status ?? {}), ...dps };
      this.seen(c, r, tuyaReadings(c.tuya.profile, dps));
      this.changed();
    } catch (err) {
      this.failed(c, r, err as Error);
    }
  }

  /** L'appareil s'est annoncé à une autre adresse (bail DHCP renouvelé) : on le suit. */
  tuyaMoved(devId: string, host: string) {
    const c = this.configs.get(`tuya-${devId.toLowerCase()}`);
    if (!c?.tuya || c.host === host || !isLanIPv4(host)) return;
    this.push("info", `${c.name ?? c.id} a changé d'adresse : ${c.host} → ${host}`);
    c.host = host;
    this.save();
    void this.pollTuya(c.id);
  }

  /* ---------------- Caméras Tuya : réglages et rotation ---------------- */

  private camera(device: Device): { c: WifiDeviceConfig; r: Runtime } {
    const c = device.externalId ? this.configs.get(device.externalId) : undefined;
    if (!c?.tuya || c.tuya.profile.kind !== "camera") throw new WifiError(`${device.name} n'est pas une caméra que NeoHome pilote`, 404);
    return { c, r: this.runtime(c) };
  }

  /** Adresse actuelle d'un appareil Wi-Fi de la maison sur le réseau (pour lire le flux d'une caméra). */
  hostOf(device: Device): string | null {
    return (device.externalId ? this.configs.get(device.externalId)?.host : null) ?? null;
  }

  /** Est-ce une caméra Tuya suivie par NeoHome ? */
  isCamera(device: Device): boolean {
    const c = device.externalId ? this.configs.get(device.externalId) : undefined;
    return c?.tuya?.profile.kind === "camera";
  }

  cameraView(device: Device): TuyaCameraView {
    const { r } = this.camera(device);
    const dps = r.status ?? {};
    return { online: r.online, lastSeen: r.lastSeen, error: r.error, ptz: cameraHasPtz(dps), settings: cameraSettings(dps), info: cameraInfo(dps), groups: CAMERA_GROUPS };
  }

  /** Change un réglage de la caméra (mode privé, vision de nuit, détection…). */
  async cameraSet(device: Device, key: string, value: unknown): Promise<TuyaCameraView> {
    const { c, r } = this.camera(device);
    const dps = cameraSet(r.status ?? {}, key, value);
    await this.tuyaSessionFor(c).set(dps);
    // La caméra a confirmé : on montre tout de suite la nouvelle valeur (elle la pousse aussi d'elle-même).
    r.status = { ...(r.status ?? {}), ...dps };
    this.seen(c, r, cameraReadings(r.status));
    this.changed();
    return this.cameraView(device);
  }

  /**
   * Fait tourner la caméra dans une direction, ou l'arrête. L'ordre part tout de suite, sans
   * attendre que la caméra en accuse réception (elle peut y mettre plusieurs secondes) : un arrêt
   * ne reste jamais bloqué derrière le départ. `seq` (numéro croissant donné par l'écran) écarte
   * un ordre arrivé après un plus récent. `ms` fait un pas : la caméra tourne ce temps-là, puis c'est
   * NeoHome qui l'arrête (un appui bref à l'écran ne dépend plus de deux ordres envoyés coup sur coup).
   */
  async cameraMove(device: Device, direction: PtzDirection | "stop", seq?: number, ms?: number): Promise<void> {
    const { c, r } = this.camera(device);
    const dps = cameraMove(r.status ?? {}, direction);
    if (seq !== undefined) {
      if (seq <= (this.ptzSeq.get(c.id) ?? -Infinity)) return;
      this.ptzSeq.set(c.id, seq);
    }
    clearTimeout(this.ptzGuard.get(c.id));
    this.ptzGuard.delete(c.id);
    // Un glissement en cours s'efface devant cet ordre.
    this.ptzRun.set(c.id, (this.ptzRun.get(c.id) ?? 0) + 1);
    this.glides.get(c.id)?.drop();
    await this.tuyaSessionFor(c).fire(dps);
    if (direction === "stop") return;
    // Filet de sécurité : si l'ordre d'arrêt se perd (écran fermé, réseau coupé), la caméra s'arrête quand même.
    const guard = setTimeout(() => {
      this.ptzGuard.delete(c.id);
      const now = this.configs.get(c.id);
      if (now?.tuya) void this.tuyaSessionFor(now).fire(cameraMove(r.status ?? {}, "stop")).catch(() => {});
    }, Math.min(ms ?? Infinity, this.opts.ptzMaxMs ?? 8_000));
    guard.unref?.();
    this.ptzGuard.set(c.id, guard);
  }

  /**
   * Glisser sur l'image : la caméra tourne de `pan` largeurs d'image et de `tilt` hauteurs d'image (positif :
   * à droite, en haut). Elle ne connaît pas sa position : on la fait tourner le temps qu'il faut, un axe après
   * l'autre, et c'est NeoHome qui l'arrête. Répond tout de suite avec les durées prévues ; le mouvement suit.
   */
  async cameraNudge(device: Device, pan: number, tilt: number, scale = 1, seq?: number): Promise<{ panMs: number; tiltMs: number }> {
    const { c, r } = this.camera(device);
    const status = r.status ?? {};
    cameraMove(status, "stop"); // refuse tout de suite une caméra qui ne tourne pas
    const none = { panMs: 0, tiltMs: 0 };
    if (seq !== undefined) {
      if (seq <= (this.ptzSeq.get(c.id) ?? -Infinity)) return none;
      this.ptzSeq.set(c.id, seq);
    }
    const plan = nudgePlan(pan, tilt, scale);
    if (!plan.length) return none;
    clearTimeout(this.ptzGuard.get(c.id));
    this.ptzGuard.delete(c.id);
    const token = (this.ptzRun.get(c.id) ?? 0) + 1;
    this.ptzRun.set(c.id, token);
    this.glides.get(c.id)?.drop();
    const mine = () => this.ptzRun.get(c.id) === token;
    const fire = (direction: PtzDirection | "stop") => {
      const now = this.configs.get(c.id);
      return now?.tuya ? this.tuyaSessionFor(now).fire(cameraMove(status, direction)) : Promise.resolve();
    };
    const wait = (ms: number) =>
      new Promise<void>((done) => {
        setTimeout(done, ms);
      });
    // Le premier départ part avant de répondre : une caméra injoignable se voit tout de suite à l'écran.
    await fire(plan[0]!.direction);
    void (async () => {
      for (const [i, step] of plan.entries()) {
        if (i > 0) {
          if (!mine()) return;
          await fire(step.direction);
        }
        await wait(step.ms);
        // Un autre ordre a pris la main entre-temps : c'est lui qui arrêtera la caméra.
        if (!mine()) return;
        await fire("stop");
        if (i < plan.length - 1) await wait(150);
      }
    })().catch(() => {});
    return { panMs: plan.find((s) => s.direction === "left" || s.direction === "right")?.ms ?? 0, tiltMs: plan.find((s) => s.direction === "up" || s.direction === "down")?.ms ?? 0 };
  }

  /**
   * Glissement suivi : l'écran envoie, pendant tout le geste `gesture`, la distance glissée depuis son début
   * (`pan` largeurs d'image, `tilt` hauteurs d'image ; positif : à droite, en haut). La caméra part dès que le
   * geste dépasse le seuil et s'arrête quand elle a tourné ce qu'il faut : l'image bouge pendant qu'on glisse.
   * `hold` : le geste est abandonné, elle s'arrête où elle est. Rend le temps de rotation qu'il reste.
   */
  async cameraGlide(device: Device, gesture: number | string, pan: number, tilt: number, scale = 1, opts: { seq?: number; hold?: boolean } = {}): Promise<{ leftMs: number }> {
    const { c, r } = this.camera(device);
    const status = r.status ?? {};
    cameraMove(status, "stop"); // refuse tout de suite une caméra qui ne tourne pas
    if (opts.seq !== undefined) {
      if (opts.seq <= (this.ptzSeq.get(c.id) ?? -Infinity)) return { leftMs: this.glides.get(c.id)?.leftMs() ?? 0 };
      this.ptzSeq.set(c.id, opts.seq);
    }
    clearTimeout(this.ptzGuard.get(c.id));
    this.ptzGuard.delete(c.id);
    // Un glissement « d'un coup » encore en route rend la main.
    this.ptzRun.set(c.id, (this.ptzRun.get(c.id) ?? 0) + 1);
    let g = this.glides.get(c.id);
    if (!g) {
      const fire = (direction: PtzDirection | "stop") => {
        const now = this.configs.get(c.id);
        return now?.tuya ? this.tuyaSessionFor(now).fire(cameraMove(status, direction)) : Promise.resolve();
      };
      g = new PtzGlide({ fire, now: this.now, onError: (e) => this.opts.log?.("warn", `Caméra ${c.id} : ordre de rotation perdu (${e.message})`) });
      this.glides.set(c.id, g);
    }
    if (opts.hold) await g.hold();
    else await g.aim(gesture, pan * PTZ_SPAN_MS.pan * scale, tilt * PTZ_SPAN_MS.tilt * scale);
    return { leftMs: Math.round(g.leftMs()) };
  }

  /* ---------------- Lampes Tuya : scènes, minuterie, options ---------------- */

  private lamp(device: Device): { c: WifiDeviceConfig; r: Runtime } | null {
    const c = device.externalId ? this.configs.get(device.externalId) : undefined;
    return c?.tuya?.profile.kind === "light" ? { c, r: this.runtime(c) } : null;
  }

  /** Ce que la lampe propose en plus des réglages communs (rien pour les autres lumières). */
  lightExtras(device: Device): TuyaLightExtras {
    const l = this.lamp(device);
    return l ? lightExtras(l.r.status ?? {}) : NO_LIGHT_EXTRAS;
  }

  private async lampWrite(device: Device, make: (dps: Dps) => Dps): Promise<TuyaLightExtras> {
    const l = this.lamp(device);
    if (!l) throw new WifiError(`${device.name} n'a pas ce réglage`, 409);
    const dps = make(l.r.status ?? {});
    await this.tuyaSessionFor(l.c).set(dps);
    l.r.status = { ...(l.r.status ?? {}), ...dps };
    this.seen(l.c, l.r, tuyaReadings(l.c.tuya!.profile, l.r.status));
    this.changed();
    return lightExtras(l.r.status);
  }

  lightScene(device: Device, id: string): Promise<TuyaLightExtras> {
    return this.lampWrite(device, (dps) => sceneDps(dps, id));
  }

  lightTimer(device: Device, seconds: number): Promise<TuyaLightExtras> {
    return this.lampWrite(device, (dps) => timerDps(dps, seconds));
  }

  lightOption(device: Device, key: string, value: boolean): Promise<TuyaLightExtras> {
    return this.lampWrite(device, (dps) => optionDps(dps, key, value));
  }

  /** L'identifiant Tuya est-il déjà suivi ? */
  hasTuya(devId: string): boolean {
    return this.configs.has(`tuya-${devId.toLowerCase()}`);
  }

  /* ---------------- HomeKit (passerelles de volets, ponts d'éclairage…) ---------------- */

  private homekitOf(bridge: string): WifiDeviceConfig[] {
    const key = normalizeId(bridge);
    return [...this.configs.values()].filter((c) => c.homekit?.bridge === key);
  }

  /** L'appareil numéro `aid` de ce pont est-il déjà suivi ? */
  hasHomeKit(bridge: string, aid: number): boolean {
    return this.configs.has(homekitId(bridge, aid));
  }

  /** Suit un appareil exposé par un pont HomeKit appairé (un volet de la passerelle, par exemple). */
  async addHomeKit(input: { bridge: string; aid: number }): Promise<WifiDeviceView> {
    const hk = this.opts.homekit;
    const bridge = hk?.bridge(input.bridge);
    if (!hk || !bridge) throw new WifiError("Pont HomeKit inconnu : appaire-le d'abord.", 404);
    const acc = hk.accessory(bridge.id, input.aid) ?? (await hk.refresh(bridge.id).catch(wifiFail)).find((a) => a.aid === input.aid);
    if (!acc) throw new WifiError("Cet appareil n'existe plus derrière le pont.", 404);
    if (!acc.profile) throw new WifiError("NeoHome ne sait pas encore piloter ce type d'accessoire HomeKit (volets, prises, interrupteurs, lumières et sondes pour l'instant).", 422);
    const id = homekitId(bridge.id, acc.aid);
    const existing = this.configs.get(id);
    const cfg: WifiDeviceConfig = {
      id,
      type: "homekit",
      host: bridge.host,
      port: bridge.port,
      name: existing?.name ?? acc.name,
      model: [acc.manufacturer, acc.model].filter(Boolean).join(" · ") || bridge.model || "HomeKit",
      gen: null,
      fw: acc.firmware,
      mac: null,
      kind: acc.profile.kind,
      homekit: { bridge: bridge.id, aid: acc.aid, profile: acc.profile },
      addedAt: existing?.addedAt ?? this.now(),
    };
    this.configs.set(id, cfg);
    this.save();
    this.push("ok", `${cfg.name ?? cfg.id} ajouté (HomeKit, par ${bridge.name}).`);
    await this.syncHomeKit(bridge.id, true);
    this.changed();
    return this.view(cfg);
  }

  /** Garde la session ouverte ; relit tout de temps en temps, le reste est poussé par le pont. */
  async pollHomeKit(bridge: string): Promise<void> {
    const hk = this.opts.homekit;
    if (!hk) return;
    if (!hk.connected(bridge)) {
      // Une passerelle qui ne répond plus (iDiamant figée, 21/12/2026) n'a pas besoin d'une tentative toutes
      // les 30 s : chaque essai lui laisse une connexion à moitié ouverte, de quoi l'empêcher de repartir.
      // On espace : 30 s, 1 min, 2, 4, 8, puis toutes les 10 min, jusqu'à ce qu'elle réponde.
      const key = normalizeId(bridge);
      const retry = this.homekitRetry.get(key);
      if (retry && this.now() < retry.next) return;
      // L'ouverture de session déclenche la relecture (événement « up ») et relit la liste des volets.
      await hk.session(bridge).then(
        () => this.homekitRetry.delete(key),
        (err: Error) => {
          const fails = (retry?.fails ?? 0) + 1;
          this.homekitRetry.set(key, { fails, next: this.now() + Math.min(10 * 60_000, (this.opts.homekitRetryMs ?? 30_000) * 2 ** (fails - 1)) });
          this.homeKitDown(bridge, err);
        },
      );
      return;
    }
    this.homekitRetry.delete(normalizeId(bridge));
    if (!this.homekitOf(bridge).length) return;
    if (this.now() - (this.homekitRead.get(bridge) ?? 0) >= (this.opts.homekitReadMs ?? 5 * 60_000)) await this.syncHomeKit(bridge, false);
  }

  /** Lit d'un coup les valeurs de tous les appareils suivis de ce pont. */
  private async syncHomeKit(bridge: string, subscribe: boolean): Promise<void> {
    const hk = this.opts.homekit;
    const list = this.homekitOf(bridge);
    if (!hk || !list.length) return;
    const ids = list.flatMap((c) => watched(c.homekit!.profile).map((iid) => ({ aid: c.homekit!.aid, iid })));
    try {
      const session = await hk.session(bridge);
      const values = await session.read(ids);
      if (subscribe) await session.subscribe(ids);
      this.homekitRead.set(normalizeId(bridge), this.now());
      const b = hk.bridge(bridge);
      let moved = false;
      for (const c of list) {
        if (b && (c.host !== b.host || c.port !== b.port)) {
          c.host = b.host;
          c.port = b.port;
          moved = true;
        }
        this.seen(c, this.runtime(c), homekitReadings(c.homekit!.profile, values.filter((v) => v.aid === c.homekit!.aid)));
      }
      if (moved) this.save();
      this.changed();
    } catch (err) {
      this.homeKitDown(bridge, err as Error);
    }
  }

  private homeKitDown(bridge: string, err: Error) {
    for (const c of this.homekitOf(bridge)) this.failed(c, this.runtime(c), err);
  }

  /** Changements poussés par le pont (volet manœuvré au mur, à la télécommande, depuis une autre appli). */
  private onHomeKitValues(bridge: string, values: HapValue[]) {
    let any = false;
    for (const c of this.homekitOf(bridge)) {
      const mine = values.filter((v) => v.aid === c.homekit!.aid);
      if (!mine.length) continue;
      const r = this.runtime(c);
      this.seen(c, r, homekitReadings(c.homekit!.profile, mine));
      // Un volet qui se met en route (au mur, à la télécommande) : on le suit jusqu'à l'arrivée.
      const { position, positionTarget, moving } = r.readings;
      const away = typeof position === "number" && typeof positionTarget === "number" && position !== positionTarget;
      if (c.homekit!.profile.cover && (moving === "opening" || moving === "closing" || away)) this.followCover(c);
      any = true;
    }
    if (any) this.changed();
  }

  /**
   * Volet en mouvement : beaucoup de passerelles (l'iDiamant pour la plupart des volets) ne poussent que la
   * position d'arrivée. On relit donc la position chaque seconde jusqu'à l'arrivée : les écrans montrent la
   * vraie position du volet pendant qu'il bouge, sans rien calculer.
   */
  private followCover(c: WifiDeviceConfig) {
    if (!c.homekit?.profile.cover) return;
    this.following.set(c.id, this.now() + (this.opts.homekitFollowForMs ?? 120_000));
    const bridge = normalizeId(c.homekit.bridge);
    if (!this.followTimers.has(bridge)) this.nextFollow(bridge);
  }

  private nextFollow(bridge: string) {
    this.followTimers.set(bridge, setTimeout(() => void this.followStep(bridge), this.opts.homekitFollowMs ?? 1_000));
  }

  private async followStep(bridge: string): Promise<void> {
    const hk = this.opts.homekit;
    const list = this.homekitOf(bridge).filter((c) => this.following.has(c.id));
    if (!hk || !list.length) {
      this.followTimers.delete(bridge);
      return;
    }
    let ended = false;
    try {
      const ids = list.flatMap((c) => {
        const cv = c.homekit!.profile.cover!;
        return [cv.position, cv.target, cv.moving].filter((i): i is number => i !== undefined).map((iid) => ({ aid: c.homekit!.aid, iid }));
      });
      const values = await (await hk.session(bridge)).read(ids);
      const now = this.now();
      for (const c of list) {
        const r = this.runtime(c);
        const before = r.readings.position;
        this.seen(c, r, homekitReadings(c.homekit!.profile, values.filter((v) => v.aid === c.homekit!.aid)));
        const { position, positionTarget, moving } = r.readings;
        // Arrivé : à destination, immobile d'une relecture à l'autre, et il ne se dit plus en route.
        const arrived = position === positionTarget && position === before && moving !== "opening" && moving !== "closing";
        if (arrived || now > (this.following.get(c.id) ?? 0)) {
          this.following.delete(c.id);
          ended = true;
        }
      }
    } catch {
      // Pont muet : la relève habituelle s'en occupe ; on arrête de relire ces volets.
      for (const c of list) this.following.delete(c.id);
      ended = true;
    }
    if (ended) this.changed();
    if (this.homekitOf(bridge).some((c) => this.following.has(c.id))) this.nextFollow(bridge);
    else this.followTimers.delete(bridge);
  }

  /**
   * Où en est vraiment un volet qui roule. Certaines passerelles (iDiamant) ne donnent la position qu'à
   * l'arrivée : en pleine descente, elles répondent encore la position de départ, et « va là où tu es »
   * le renverrait au départ. Si la position lue est encore celle du départ, on l'estime d'après le temps
   * écoulé depuis l'ordre et le temps de course mesuré du volet (30 s s'il n'est pas encore connu).
   */
  private coverNow(deviceId: string, read: number, now = Date.now(), leadMs = 0): number {
    const run = this.coverRuns.get(deviceId);
    if (!run || run.from === run.to || read !== run.from) return read;
    const since = now - 14 * 86_400_000;
    const travelS = coverTravel(this.opts.store.historyPoints(deviceId, "position", since), this.opts.store.historyPoints(deviceId, "positionTarget", since)).travelS ?? 30;
    const secs = Math.max(1, (travelS * Math.abs(run.to - run.from)) / 100);
    const done = Math.min(1, (now + leadMs - run.at) / 1000 / secs);
    const at = run.from + (run.to - run.from) * done;
    // Arrondi dans le sens de la course : jamais un pas en arrière.
    return run.to > run.from ? Math.min(run.to, Math.ceil(at)) : Math.max(run.to, Math.floor(at));
  }

  private async sendHomeKit(device: Device, c: WifiDeviceConfig, action: Action): Promise<void> {
    const hk = this.opts.homekit;
    const h = c.homekit;
    if (!hk || !h) throw new WifiError(`${device.name} : HomeKit n'est pas actif sur ce NeoHome`, 409);
    const p = h.profile;
    const at = (iid: number, value: unknown): HapValue => ({ aid: h.aid, iid, value });
    const writes: HapValue[] = [];
    const told: Record<string, number | boolean | string> = {};
    if (action.action === "cover" && p.cover) {
      if ("stop" in action.value) {
        if (p.cover.hold !== undefined) writes.push(at(p.cover.hold, true));
        else {
          // Pas d'ordre « stop » sur cet accessoire : lui demander d'aller là où il se trouve l'arrête.
          const session = await hk.session(h.bridge).catch(wifiFail);
          const read = (await session.read([{ aid: h.aid, iid: p.cover.position }]).catch(wifiFail))[0]?.value;
          if (typeof read !== "number") throw new WifiError(`${device.name} n'a pas donné sa position : arrêt impossible`, 502);
          const now = this.coverNow(device.id, read, Date.now(), this.opts.homekitStopLeadMs ?? 1_000);
          writes.push(at(p.cover.target, now));
          told.positionTarget = now;
        }
      } else {
        const last = this.opts.store.readingsFor(device.id).find((r) => r.key === "position")?.value;
        if (typeof last === "number") this.coverRuns.set(device.id, { from: this.coverNow(device.id, last), to: action.value.position, at: Date.now() });
        writes.push(at(p.cover.target, action.value.position));
        told.positionTarget = action.value.position;
      }
    } else if (action.action === "power" && p.on !== undefined) {
      writes.push(at(p.on, action.value));
    } else if (action.action === "light" && p.on !== undefined) {
      const v = action.value;
      if (v.brightness !== undefined && p.brightness !== undefined) writes.push(at(p.brightness, v.brightness));
      if (v.on !== undefined || v.brightness !== undefined) writes.push(at(p.on, v.on ?? true));
    }
    if (!writes.length) throw new WifiError(`${device.name} ne sait pas faire cela`, 409);
    const session = await hk.session(h.bridge).catch(wifiFail);
    await session.write(writes).catch(wifiFail);
    if (action.action === "cover") this.followCover(c);
    // Le pont a accepté : on montre tout de suite ce qui a été demandé ; il pousse ensuite l'état réel.
    if (action.action !== "cover") for (const w of writes) Object.assign(told, homekitReadings(p, [w]));
    if (Object.keys(told).length) {
      this.seen(c, this.runtime(c), told);
      this.changed();
    }
  }

  /* ---------------- ESPHome ---------------- */

  /** Lit le flux `/events` quelques secondes : titre (événement `ping`) et état de chaque entité. */
  private async probeEsphome(session: HttpSession): Promise<{ title: string | null; keys: Record<string, string | null>; power: string | null; readings: Record<string, number | boolean | string> } | null> {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), this.opts.probeMs ?? 3_000);
    let title: string | null = null;
    const keys: Record<string, string | null> = {};
    let power: string | null = null;
    const readings: Record<string, number | boolean | string> = {};
    try {
      const res = await session.request("/events", { signal: ctrl.signal, headers: { accept: "text/event-stream" } });
      if (!res.ok || !/text\/event-stream/i.test(res.headers.get("content-type") ?? "")) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      await readSse(res, ctrl.signal, (ev) => {
        if (ev.event === "ping" && ev.data.startsWith("{")) {
          try {
            title = (JSON.parse(ev.data) as { title?: string }).title || title;
          } catch {
            /* ping sans config */
          }
        } else if (ev.event === "state") {
          const s = parseState(ev.data);
          const ent = s && espEntity(s);
          if (!s || !ent) return;
          const { key } = assignKey(ent, s, keys);
          if (!power && (ent.domain === "switch" || ent.domain === "light")) power = ent.id;
          const v = espValue(ent, s, key);
          if (key && v !== undefined) readings[key] = v;
        }
      });
      return { title, keys, power, readings };
    } catch (err) {
      if ((err as Error).name === "AbortError") return { title, keys, power, readings };
      if (err instanceof WifiError && err.status === 401) throw err;
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  /** Suit le flux d'un ESPHome jusqu'à sa fin (coupure, retrait) ; la relève suivante le rebranche. */
  async streamEsphome(id: string): Promise<void> {
    const c = this.configs.get(id);
    if (!c || c.type !== "esphome") return;
    const r = this.runtime(c);
    if (r.stream) return;
    const ctrl = new AbortController();
    r.stream = ctrl;
    try {
      const res = await r.session.request("/events", { signal: ctrl.signal, headers: { accept: "text/event-stream" } });
      if (!res.ok) {
        await res.body?.cancel().catch(() => {});
        throw new WifiError(`flux refusé (${res.status})`, 502);
      }
      await readSse(res, ctrl.signal, (ev) => this.onEsphomeEvent(c, r, ev));
      if (!ctrl.signal.aborted) this.failed(c, r, new WifiError("flux interrompu"));
    } catch (err) {
      if ((err as Error).name !== "AbortError") this.failed(c, r, err as Error);
    } finally {
      if (r.stream === ctrl) r.stream = null;
    }
  }

  private onEsphomeEvent(c: WifiDeviceConfig, r: Runtime, ev: SseEvent) {
    if (ev.event === "ping") {
      this.seen(c, r, {});
      return;
    }
    if (ev.event !== "state") return;
    const s = parseState(ev.data);
    const ent = s && espEntity(s);
    if (!s || !ent) return;
    c.esphome ??= { keys: {}, power: null };
    const { key, added } = assignKey(ent, s, c.esphome.keys);
    if (!c.esphome.power && (ent.domain === "switch" || ent.domain === "light")) c.esphome.power = ent.id;
    if (added) this.save();
    const v = espValue(ent, s, key);
    if (key && v !== undefined) {
      this.seen(c, r, { [key]: v });
      this.changed();
    }
  }

  /* ---------------- Pilotage (moteur de commandes NeoHome) ---------------- */

  async actionsFor(device: Device): Promise<ActionSet> {
    const c = device.externalId ? this.configs.get(device.externalId) : undefined;
    if (!c) return {};
    if (c.type === "wiz") return c.wiz ? wizActions(c.wiz.caps) : {};
    if (c.type === "tuya") return c.tuya ? tuyaActions(c.tuya.profile) : {};
    if (c.type === "homekit") {
      const p = c.homekit?.profile;
      if (!p) return {};
      if (p.cover) return { cover: { stop: true } };
      if (p.on === undefined) return {};
      return p.kind === "light" && p.brightness !== undefined ? { power: true, light: { brightness: true, color: false } } : { power: true };
    }
    return (c.type === "shelly" ? c.power : c.esphome?.power) ? { power: true } : {};
  }

  async send(device: Device, action: Action): Promise<void> {
    const c = device.externalId ? this.configs.get(device.externalId) : undefined;
    if (!c) throw new WifiError(`${device.name} n'est plus dans la liste Wi-Fi`, 404);
    if (c.type === "wiz") {
      const wiz = this.opts.wiz;
      if (!wiz || !c.wiz) throw new WifiError(`${device.name} : WiZ n'est pas actif sur ce NeoHome`, 409);
      if (action.action !== "power" && action.action !== "light") throw new WifiError(`${device.name} ne sait pas faire cela`, 409);
      const res = await wiz.request(c.host, { method: "setPilot", params: wizPilot(action, c.wiz.caps) }, this.opts.timeoutMs ?? 3_000);
      if (res.error || res.result?.success === false) throw new WifiError(`L'appareil WiZ a refusé (${res.error?.message ?? "échec"})`, 502);
      // L'état réel revient tout de suite (et sera aussi poussé par l'appareil).
      void this.pollWiz(c.id);
      return;
    }
    if (c.type === "tuya") {
      if (!c.tuya) throw new WifiError(`${device.name} : réglages Tuya manquants, ajoute-le de nouveau`, 409);
      // L'appareil confirme, puis pousse son nouvel état sur la connexion gardée ouverte.
      await this.tuyaSessionFor(c).set(tuyaCommand(action, c.tuya.profile));
      return;
    }
    if (c.type === "homekit") return this.sendHomeKit(device, c, action);
    if (action.action !== "power") throw new WifiError(`${device.name} ne sait pas faire cela`, 409);
    const r = this.runtime(c);
    const on = action.value;
    if (c.type === "shelly") {
      const p = c.power;
      if (!p) throw new WifiError(`${device.name} n'a pas de sortie à commander`, 409);
      if (p.gen === 1) {
        const res = await r.session.request(`/relay/${p.relay}?turn=${on ? "on" : "off"}`);
        await res.body?.cancel().catch(() => {});
        if (!res.ok) throw new WifiError(`Le Shelly a refusé (${res.status})`, 502);
      } else {
        await this.rpc(r.session, `${p.component}.Set`, { id: p.id, on });
      }
      // La valeur réelle revient tout de suite.
      void this.pollShelly(c.id);
      return;
    }
    const target = c.esphome?.power;
    const ent = target ? espEntity({ id: target }) : null;
    if (!ent) throw new WifiError(`${device.name} n'a pas d'interrupteur à commander`, 409);
    const res = await r.session.request(`/${ent.path}/${on ? "turn_on" : "turn_off"}`, { method: "POST" });
    await res.body?.cancel().catch(() => {});
    if (!res.ok) throw new WifiError(`L'ESPHome a refusé (${res.status})`, 502);
    // Le flux SSE renvoie le nouvel état ; s'il est coupé, on le rebranche.
    if (!r.stream) void this.streamEsphome(c.id);
  }
}

/** Identifiant NeoHome d'un appareil HomeKit : pont + numéro derrière le pont. */
export const homekitId = (bridge: string, aid: number) => `homekit-${normalizeId(bridge).replace(/[^0-9A-F]/g, "").toLowerCase()}-${aid}`;

/** Erreur HomeKit → erreur Wi-Fi (même message, même code HTTP). */
function wifiFail(err: unknown): never {
  throw err instanceof HapError ? new WifiError(err.message, err.status) : err;
}

function parseState(data: string): EspState | null {
  try {
    const s = JSON.parse(data) as EspState;
    return s && typeof s.id === "string" ? s : null;
  } catch {
    return null;
  }
}

/** Lit un flux SSE jusqu'à sa fin ou l'arrêt demandé. */
export async function readSse(res: Response, signal: AbortSignal, onEvent: (e: SseEvent) => void): Promise<void> {
  if (!res.body) return;
  const parser = new SseParser();
  const decoder = new TextDecoder();
  const reader = res.body.getReader();
  const stop = () => void reader.cancel().catch(() => {});
  signal.addEventListener("abort", stop, { once: true });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      for (const ev of parser.push(decoder.decode(value, { stream: true }))) onEvent(ev);
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
  if (signal.aborted) {
    const e = new Error("arrêté");
    e.name = "AbortError";
    throw e;
  }
}
