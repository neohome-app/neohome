import { EventEmitter } from "node:events";
import type { Action, ActionSet, CommandBackend, CoverValue } from "../commands/types.js";
import type { Device, DeviceKind } from "../devices.js";
import type { Ingest } from "../ingest.js";
import type { Store } from "../store/db.js";
import { actionSetFromControls, buttonActionsFromExposes, controlsFromExposes, lightBody, readingKeysFromExposes, stateToReadings, suggestKind, type CoverMap, type Z2mDevice } from "./exposes.js";
import { isZlinky, parseZlinky, zlinkyInfoFromExposes } from "./zlinky.js";

/** Le strict nécessaire d'une connexion MQTT (remplacé par un faux client dans les tests). */
export interface ZigbeeTransport {
  readonly connected: boolean;
  publish(topic: string, payload: string): void;
  onMessage(handler: (topic: string, payload: Buffer | string, retained?: boolean) => void): void;
  close(): Promise<void> | void;
}

export class ZigbeeError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "ZigbeeError";
  }
}

export interface ZigbeeDeviceView {
  ieee: string;
  name: string;
  type: string;
  model: string | null;
  vendor: string | null;
  description: string | null;
  supported: boolean;
  interviewing: boolean;
  interviewCompleted: boolean;
  powerSource: string | null;
  battery: number | null;
  linkquality: number | null;
  lastSeen: number | null;
  available: boolean | null;
  kind: DeviceKind;
  readings: string[];
  /** Appareil NeoHome rattaché (null = pas encore ajouté à la maison). */
  owner: { id: string; name: string } | null;
  /** Sonde : compte rendu de température au moins toutes les… (secondes ; null = inconnu ou pas une sonde). */
  reportMaxS: number | null;
  /** Arrivé pendant la dernière ouverture du réseau. */
  isNew: boolean;
  /** Réseau Zigbee de l'appareil quand la maison en a plusieurs (« garage »), sinon null. */
  network: string | null;
}

/** Un réseau Zigbee (une clé coordinatrice et son Zigbee2MQTT), quand la maison en a plusieurs. */
/** Nom du réseau de la première clé (celle de NeoHome), qui n'a pas d'étiquette. */
export const MAIN_NETWORK = "principal";

export interface ZigbeeNetworkView {
  /** Par quel nom on le désigne pour ouvrir l'appairage : son étiquette, ou « principal ». */
  id: string;
  label: string | null;
  connected: boolean;
  bridgeOnline: boolean;
  version: string | null;
  coordinator: { type: string | null; ieee: string | null } | null;
  devices: number;
  /** L'appairage est-il ouvert sur ce réseau-là. */
  permitJoin: { active: boolean; endsAt: number | null };
}

export interface ZigbeeState {
  configured: true;
  connected: boolean;
  bridgeOnline: boolean;
  version: string | null;
  coordinator: { type: string | null; ieee: string | null } | null;
  permitJoin: { active: boolean; endsAt: number | null };
  events: Array<{ t: number; level: "info" | "ok" | "warn" | "error"; msg: string }>;
  devices: ZigbeeDeviceView[];
  /** Détail par réseau (un seul élément quand la maison n'a qu'une clé). */
  networks: ZigbeeNetworkView[];
}

export interface ZigbeeBridgeOptions {
  /** Nom du réseau quand la maison a plusieurs clés Zigbee (« garage ») ; absent pour le réseau principal. */
  label?: string;
  /** Topic de base de Zigbee2MQTT (`zigbee2mqtt` par défaut). */
  baseTopic?: string;
  devices: () => Device[];
  ingest?: Ingest;
  store?: Store;
  log?: (level: "info" | "warn" | "error", msg: string) => void;
  now?: () => number;
  /** Pause entre le OFF et le ON d'une impulsion (600 ms par défaut). */
  pulseGapMs?: number;
  /** Une valeur inchangée n'est réenregistrée qu'après ce délai (Zigbee2MQTT republie tout l'état à chaque message). */
  repeatMs?: number;
}

const MAX_JOIN_S = 254; // limite de Zigbee2MQTT

/**
 * Sondes sur pile (SONOFF SNZB-02D…) : au moins un compte rendu toutes les 30 minutes, même quand la
 * pièce ne bouge pas (demande d'utilisateur : « au moins deux fois par heure »). Par défaut,
 * Zigbee2MQTT les règle à une heure et 1 °C d'écart, et une sonde dont le réglage a échoué à
 * l'appairage peut se taire des heures. Le réglage part quand la sonde parle (elle est alors
 * réveillée et l'entend) ; plus d'un compte rendu par minute, jamais.
 */
export const SENSOR_REPORTING = {
  maxS: 1800,
  minS: 60,
  /** Écarts qui déclenchent un compte rendu avant l'heure : 0,2 °C ; 2 % d'humidité. */
  attributes: [
    { cluster: "msTemperatureMeasurement", attribute: "measuredValue", change: 20 },
    { cluster: "msRelativeHumidity", attribute: "measuredValue", change: 200 },
  ],
  /** Un essai sans réponse (sonde rendormie) est retenté au réveil suivant, pas avant. */
  retryMs: 20 * 60_000,
} as const;

/** L'intervalle maximal de compte rendu de température réglé dans la sonde, d'après Zigbee2MQTT. */
export function reportMaxOf(z: Z2mDevice): number | null {
  for (const e of Object.values(z.endpoints ?? {})) {
    const r = (e.configured_reportings ?? []).find((c) => c.cluster === "msTemperatureMeasurement");
    if (r && r.maximum_report_interval > 0) return r.maximum_report_interval;
  }
  return null;
}

/** Ce qu'il reste à régler sur cette sonde sur pile (vide : rien, ou ce n'est pas une sonde sur pile). */
export function reportingNeeds(z: Z2mDevice | undefined): Array<{ endpoint: number; cluster: string; attribute: string; change: number }> {
  if (!z || z.type !== "EndDevice" || z.disabled) return [];
  const out: Array<{ endpoint: number; cluster: string; attribute: string; change: number }> = [];
  for (const [ep, e] of Object.entries(z.endpoints ?? {})) {
    const input = e.clusters?.input ?? [];
    for (const a of SENSOR_REPORTING.attributes) {
      if (!input.includes(a.cluster)) continue;
      const cur = (e.configured_reportings ?? []).find((c) => c.cluster === a.cluster && String(c.attribute) === a.attribute);
      if (cur && cur.maximum_report_interval > 0 && cur.maximum_report_interval <= SENSOR_REPORTING.maxS) continue;
      out.push({ endpoint: Number(ep), cluster: a.cluster, attribute: a.attribute, change: a.change });
    }
  }
  return out;
}

/**
 * Client Zigbee2MQTT : suit le pont (état, appareils, événements), traduit l'état de chaque
 * appareil en lectures NeoHome, ouvre et ferme le réseau, renomme, retire, et pilote
 * prises et têtes thermostatiques (`<base>/<appareil>/set`).
 */
/** Sujets du pont qui publient un état complet à chaque fois : inutile d'en empiler les copies dans le journal brut. */
const BRIDGE_SNAPSHOTS = new Set(["bridge/devices", "bridge/info", "bridge/groups", "bridge/definitions", "bridge/extensions", "bridge/converters", "bridge/health"]);

export class ZigbeeBridge extends EventEmitter<{ change: [ZigbeeState]; devices: []; bridge: ["online" | "offline"]; action: [{ deviceId: string; action: string }] }> implements CommandBackend {
  readonly id = "zigbee";
  readonly base: string;
  readonly label: string | null;
  private bridgeState: "online" | "offline" | null = null;
  private info: { version: string | null; coordinator: { type: string | null; ieee: string | null } | null } = { version: null, coordinator: null };
  private joinEndsAt: number | null = null;
  private z2m = new Map<string, Z2mDevice>(); // par IEEE
  private byName = new Map<string, string>(); // friendly_name → IEEE
  private last = new Map<string, { payload: Record<string, unknown>; at: number }>();
  private availability = new Map<string, boolean>();
  private recorded = new Map<string, { json: string; at: number }>();
  private joined = new Set<string>();
  /** Réglage des comptes rendus : dernier essai par sonde, et ce qui a été accepté. */
  private reportingTried = new Map<string, number>();
  private reportingDone = new Set<string>();
  private events: ZigbeeState["events"] = [];
  private seq = 0;
  private readonly now: () => number;

  constructor(
    private readonly transport: ZigbeeTransport,
    private readonly opts: ZigbeeBridgeOptions,
  ) {
    super();
    this.base = (opts.baseTopic ?? "zigbee2mqtt").replace(/\/+$/, "");
    this.label = opts.label?.trim() || null;
    this.now = opts.now ?? Date.now;
    transport.onMessage((topic, payload, retained) => {
      try {
        this.handle(topic, payload, retained ?? false);
      } catch (err) {
        opts.log?.("error", `Zigbee : message illisible sur ${topic} (${(err as Error).message})`);
      }
    });
  }

  /** Topics à écouter. */
  static topics(base = "zigbee2mqtt"): string[] {
    return [`${base.replace(/\/+$/, "")}/#`];
  }

  get configured() {
    return true as const;
  }
  get connected(): boolean {
    return this.transport.connected;
  }
  get bridgeOnline(): boolean {
    return this.transport.connected && this.bridgeState === "online";
  }
  /** Le nom par lequel on choisit ce réseau (son étiquette, ou « principal »). */
  get networkId(): string {
    return this.label ?? MAIN_NETWORK;
  }
  get permitJoinActive(): boolean {
    return this.joinEndsAt !== null && this.joinEndsAt > this.now();
  }

  /* ---------------- Réception ---------------- */

  handle(topic: string, payload: Buffer | string, retained = false): void {
    if (!topic.startsWith(`${this.base}/`)) return;
    const text = typeof payload === "string" ? payload : payload.toString("utf8");
    const rest = topic.slice(this.base.length + 1);
    const at = this.now();
    if (rest.startsWith("bridge/")) {
      // Les « photos » du pont (liste complète des appareils, fiche du pont, santé…) reviennent sans arrêt :
      // on n'en garde que la dernière. Le reste (événements, état, réponses) garde son historique.
      if (BRIDGE_SNAPSHOTS.has(rest)) this.opts.store?.recordRawLatest(topic, text, retained, at);
      else if (rest !== "bridge/logging") this.opts.store?.recordRaw(topic, text, retained, at);
      return this.onBridge(rest.slice(7), text, at);
    }
    if (/\/(set|get)(\/.*)?$/.test(rest)) return; // nos propres ordres, ou ceux d'autres clients
    this.opts.store?.recordRaw(topic, text, retained, at);
    if (rest.endsWith("/availability")) return this.onAvailability(rest.slice(0, -"/availability".length), text, at);
    const ieee = this.byName.get(rest) ?? (/^0x[0-9a-f]{16}$/i.test(rest) ? rest.toLowerCase() : undefined);
    if (!ieee || !text.startsWith("{")) return;
    this.onDeviceState(ieee, JSON.parse(text) as Record<string, unknown>, at, retained);
  }

  private parseJson(text: string): unknown {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }

  private onBridge(sub: string, text: string, at: number) {
    const data = this.parseJson(text);
    switch (sub) {
      case "state": {
        // Zigbee2MQTT 2.x publie {"state":"online"} ; les anciennes versions, le texte seul.
        const s = typeof data === "object" && data ? (data as { state?: string }).state : String(data);
        const prev = this.bridgeState;
        this.bridgeState = s === "online" ? "online" : "offline";
        if (prev !== this.bridgeState) {
          this.push(this.bridgeState === "online" ? "ok" : "warn", this.bridgeState === "online" ? "Zigbee2MQTT est en ligne" : "Zigbee2MQTT est arrêté");
          this.emit("bridge", this.bridgeState);
        }
        break;
      }
      case "info": {
        const i = data as { version?: string; permit_join?: boolean; permit_join_end?: number; permit_join_timeout?: number; coordinator?: { type?: string; ieee_address?: string } };
        this.info = { version: i.version ?? null, coordinator: i.coordinator ? { type: i.coordinator.type ?? null, ieee: i.coordinator.ieee_address ?? null } : null };
        if (i.permit_join === false) this.joinEndsAt = null;
        else if (i.permit_join === true) {
          if (typeof i.permit_join_end === "number") this.joinEndsAt = i.permit_join_end;
          else if (typeof i.permit_join_timeout === "number") this.joinEndsAt = at + i.permit_join_timeout * 1000;
          else this.joinEndsAt ??= at + MAX_JOIN_S * 1000;
        }
        break;
      }
      case "devices": {
        if (!Array.isArray(data)) return;
        this.z2m = new Map((data as Z2mDevice[]).map((d) => [d.ieee_address.toLowerCase(), d]));
        this.byName = new Map((data as Z2mDevice[]).map((d) => [d.friendly_name, d.ieee_address.toLowerCase()]));
        this.emit("devices");
        break;
      }
      case "event": {
        const e = data as { type?: string; data?: { friendly_name?: string; ieee_address?: string; status?: string; supported?: boolean; definition?: { vendor?: string; model?: string } } };
        const ieee = e.data?.ieee_address?.toLowerCase();
        const name = e.data?.friendly_name ?? ieee ?? "?";
        if (e.type === "device_joined" && ieee) {
          this.joined.add(ieee);
          this.push("ok", `Nouvel appareil détecté (${name}). Lecture de ses capacités…`);
        } else if (e.type === "device_interview") {
          if (ieee) this.joined.add(ieee);
          if (e.data?.status === "successful") {
            const what = [e.data.definition?.vendor, e.data.definition?.model].filter(Boolean).join(" ");
            this.push(e.data.supported === false ? "warn" : "ok", e.data.supported === false ? `${name} a rejoint le réseau, mais ce modèle n'est pas reconnu par Zigbee2MQTT.` : `${what || name} est prêt.`);
          } else if (e.data?.status === "failed") this.push("error", `${name} : lecture échouée. Rapproche-le du dongle et recommence l'appairage.`);
        } else if (e.type === "device_leave") this.push("warn", `${name} a quitté le réseau.`);
        else return;
        break;
      }
      default:
        if (sub === "response/device/configure_reporting") {
          // Réponse au réglage des comptes rendus d'une sonde : retenu si accepté ; un refus (sonde
          // rendormie, modèle qui ne sait pas) est seulement noté, sans alarmer l'écran Réseau.
          const r = data as { status?: string; error?: string; data?: { id?: string; endpoint?: number | string; cluster?: string } };
          const id = typeof r?.data?.id === "string" ? (this.byName.get(r.data.id) ?? r.data.id.toLowerCase()) : null;
          if (r?.status === "ok" && id && r.data?.cluster) this.reportingDone.add(`${id}|${Number(r.data.endpoint ?? 1)}|${r.data.cluster}`);
          else if (r?.status === "error") this.opts.log?.("info", `Zigbee : réglage des comptes rendus refusé (${r.error ?? "sans détail"}) ; nouvel essai au prochain réveil`);
          return;
        }
        if (sub.startsWith("response/")) {
          const r = data as { status?: string; error?: string };
          if (r?.status === "error") this.push("error", `Zigbee2MQTT a refusé : ${r.error ?? sub.slice(9)}`);
          else return;
        } else return;
    }
    this.changed();
  }

  private onAvailability(name: string, text: string, at: number) {
    const ieee = this.byName.get(name);
    if (!ieee) return;
    const d = this.parseJson(text);
    const online = (typeof d === "object" && d ? (d as { state?: string }).state : String(d)) === "online";
    if (this.availability.get(ieee) === online) return;
    this.availability.set(ieee, online);
    const dev = this.ownerOf(ieee);
    if (dev) this.opts.ingest?.recordReading(dev.id, "nodeStatus", online ? "Alive" : "Dead", at, "zigbee");
    this.changed();
  }

  private onDeviceState(ieee: string, payload: Record<string, unknown>, at: number, retained = false) {
    this.last.set(ieee, { payload, at });
    // Au redémarrage, Zigbee2MQTT republie le dernier état connu (last_seen ancien) : ce n'est pas une
    // nouvelle mesure. L'enregistrer « maintenant » ferait croire à une chute de température
    // (fausse fenêtre ouverte) quand la vraie mesure arrive juste après.
    const seen = typeof payload.last_seen === "string" ? Date.parse(payload.last_seen) : typeof payload.last_seen === "number" ? payload.last_seen : NaN;
    if (Number.isFinite(seen) && at - seen > 5 * 60_000) return;
    const dev = this.ownerOf(ieee);
    if (dev) this.record(dev, this.readingsFor(ieee, payload), at);
    // La sonde vient de parler : elle est réveillée, c'est le moment de lui régler ses comptes rendus.
    if (dev && !retained) this.tuneReporting(ieee, at);
    // Appui sur un bouton : un évènement, jamais rejoué. Un message gardé en mémoire par le serveur MQTT
    // (ou republié au redémarrage, écarté plus haut) ne doit pas rouvrir une porte.
    if (dev && !retained && typeof payload.action === "string" && payload.action) this.emit("action", { deviceId: dev.id, action: payload.action });
  }

  /** Demande à la sonde un compte rendu au moins toutes les 30 minutes (voir SENSOR_REPORTING). */
  private tuneReporting(ieee: string, at: number) {
    const needs = reportingNeeds(this.z2m.get(ieee)).filter((n) => !this.reportingDone.has(`${ieee}|${n.endpoint}|${n.cluster}`));
    if (!needs.length) return;
    const last = this.reportingTried.get(ieee);
    if (last !== undefined && at - last < SENSOR_REPORTING.retryMs) return;
    if (!this.transport.connected || this.bridgeState === "offline") return;
    this.reportingTried.set(ieee, at);
    for (const n of needs) {
      try {
        this.request("device/configure_reporting", {
          id: ieee,
          endpoint: n.endpoint,
          cluster: n.cluster,
          attribute: n.attribute,
          minimum_report_interval: SENSOR_REPORTING.minS,
          maximum_report_interval: SENSOR_REPORTING.maxS,
          reportable_change: n.change,
        });
      } catch {
        return;
      }
    }
    this.opts.log?.("info", `Zigbee : comptes rendus toutes les 30 min demandés à ${this.z2m.get(ieee)?.friendly_name ?? ieee}`);
  }

  /** Appuis possibles d'un bouton sans fil rangé dans la maison (vide si l'appareil n'en a pas). */
  buttonActions(dev: Device): string[] {
    if (dev.integration !== "zigbee" || !dev.externalId) return [];
    return buttonActionsFromExposes(this.z2m.get(dev.externalId.toLowerCase())?.definition?.exposes ?? []);
  }

  /** Lectures NeoHome d'un appareil Zigbee, d'après son dernier état. */
  readingsFor(ieee: string, payload: Record<string, unknown>): Record<string, number | boolean | string> {
    const z = this.z2m.get(ieee);
    if (isZlinky(z)) return parseZlinky(payload, z?.definition?.exposes ? zlinkyInfoFromExposes(z.definition.exposes) : {});
    return stateToReadings(payload, z?.definition?.exposes ?? []);
  }

  private record(dev: Device, readings: Record<string, unknown>, at: number) {
    const repeat = this.opts.repeatMs ?? 10 * 60_000;
    for (const [key, value] of Object.entries(readings)) {
      const k = `${dev.id}\u0000${key}`;
      const json = JSON.stringify(value);
      const prev = this.recorded.get(k);
      if (prev && prev.json === json && at - prev.at < repeat) continue;
      this.recorded.set(k, { json, at });
      this.opts.ingest?.recordReading(dev.id, key, value, at, "zigbee");
    }
  }

  /** Après l'ajout d'un appareil à la maison : reprend son dernier état connu. */
  replay(ieee: string): void {
    const l = this.last.get(ieee.toLowerCase());
    const dev = this.ownerOf(ieee);
    if (l && dev) this.record(dev, this.readingsFor(ieee.toLowerCase(), l.payload), l.at);
    const av = this.availability.get(ieee.toLowerCase());
    if (dev && av !== undefined) this.opts.ingest?.recordReading(dev.id, "nodeStatus", av ? "Alive" : "Dead", this.now(), "zigbee");
  }

  private ownerOf(ieee: string): Device | undefined {
    const id = ieee.toLowerCase();
    return this.opts.devices().find((d) => d.integration === "zigbee" && d.externalId?.toLowerCase() === id);
  }

  private push(level: ZigbeeState["events"][number]["level"], text: string) {
    const msg = this.label ? `Réseau ${this.label} : ${text}` : text;
    this.events.push({ t: this.now(), level, msg });
    if (this.events.length > 30) this.events.splice(0, this.events.length - 30);
    this.opts.log?.(level === "error" ? "error" : level === "warn" ? "warn" : "info", `Zigbee : ${msg}`);
  }

  private changed() {
    this.emit("change", this.state());
  }

  /* ---------------- Vue ---------------- */

  /** Dernier message reçu de cet appareil (null si aucun depuis le démarrage). */
  seenAt(ieee: string): number | null {
    return this.last.get(ieee.toLowerCase())?.at ?? null;
  }

  device(ieee: string): Z2mDevice | undefined {
    return this.z2m.get(ieee.toLowerCase());
  }

  state(): ZigbeeState {
    const t = this.now();
    const devices = [...this.z2m.values()]
      .filter((d) => d.type !== "Coordinator")
      .map((d): ZigbeeDeviceView => {
        const ieee = d.ieee_address.toLowerCase();
        const l = this.last.get(ieee);
        const owner = this.ownerOf(ieee);
        const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
        return {
          ieee,
          name: d.friendly_name,
          type: d.type,
          model: d.definition?.model ?? d.model_id ?? null,
          vendor: d.definition?.vendor ?? d.manufacturer ?? null,
          description: d.definition?.description ?? null,
          supported: d.supported !== false && Boolean(d.definition),
          interviewing: Boolean(d.interviewing),
          interviewCompleted: d.interview_completed !== false,
          powerSource: d.power_source ?? null,
          battery: num(l?.payload.battery),
          linkquality: num(l?.payload.linkquality),
          lastSeen: l?.at ?? null,
          available: this.availability.get(ieee) ?? null,
          kind: suggestKind(d),
          readings: isZlinky(d) ? Object.keys(l ? parseZlinky(l.payload, zlinkyInfoFromExposes(d.definition?.exposes)) : {}) : readingKeysFromExposes(d.definition?.exposes),
          owner: owner ? { id: owner.id, name: owner.name } : null,
          reportMaxS: reportMaxOf(d),
          isNew: this.joined.has(ieee),
          network: this.label,
        };
      })
      .sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.name.localeCompare(b.name, "fr"));
    return {
      configured: true,
      connected: this.connected,
      bridgeOnline: this.bridgeOnline,
      version: this.info.version,
      coordinator: this.info.coordinator,
      permitJoin: { active: this.joinEndsAt !== null && this.joinEndsAt > t, endsAt: this.joinEndsAt !== null && this.joinEndsAt > t ? this.joinEndsAt : null },
      events: [...this.events],
      devices,
      networks: [
        {
          id: this.networkId,
          label: this.label,
          connected: this.connected,
          bridgeOnline: this.bridgeOnline,
          version: this.info.version,
          coordinator: this.info.coordinator,
          devices: devices.length,
          permitJoin: { active: this.joinEndsAt !== null && this.joinEndsAt > t, endsAt: this.joinEndsAt !== null && this.joinEndsAt > t ? this.joinEndsAt : null },
        },
      ],
    };
  }

  /* ---------------- Administration du réseau ---------------- */

  private request(path: string, body: Record<string, unknown>): { topic: string; payload: Record<string, unknown> } {
    if (!this.transport.connected) throw new ZigbeeError("Le serveur MQTT de Zigbee2MQTT ne répond pas.", 503);
    if (this.bridgeState === "offline") throw new ZigbeeError("Zigbee2MQTT est arrêté : vérifie que le dongle est branché et que le service tourne.", 503);
    const topic = `${this.base}/bridge/request/${path}`;
    const payload = { ...body, transaction: `neohome-${this.now().toString(36)}-${++this.seq}` };
    this.transport.publish(topic, JSON.stringify(payload));
    return { topic, payload };
  }

  /** Ouvre le réseau pour `seconds` secondes (120 conseillé). */
  permitJoin(seconds = 120) {
    if (!Number.isInteger(seconds) || seconds < 1 || seconds > MAX_JOIN_S) throw new ZigbeeError(`Durée invalide (1 à ${MAX_JOIN_S} s)`);
    // `time` seul suffit à Zigbee2MQTT 2.x ; `value` garde la compatibilité 1.x.
    const r = this.request("permit_join", { time: seconds, value: true });
    this.joined.clear();
    this.joinEndsAt = this.now() + seconds * 1000;
    this.push("info", `Réseau Zigbee ouvert pendant ${seconds} s : mets l'appareil en mode appairage.`);
    this.changed();
    return r;
  }

  stopJoin() {
    const r = this.request("permit_join", { time: 0, value: false });
    this.joinEndsAt = null;
    this.push("info", "Réseau Zigbee refermé.");
    this.changed();
    return r;
  }

  rename(ieee: string, to: string) {
    const d = this.need(ieee);
    const name = to.trim();
    if (!name || name.length > 80 || /(^\/|\/$|\/(set|get)$|^bridge(\/|$)|[#+])/.test(name)) throw new ZigbeeError("Nom invalide pour Zigbee2MQTT");
    return this.request("device/rename", { from: d.ieee_address, to: name });
  }

  remove(ieee: string, force = false) {
    const d = this.need(ieee);
    const r = this.request("device/remove", { id: d.ieee_address, force });
    this.push("info", `Retrait de ${d.friendly_name} demandé${force ? " (forcé)" : ""}.`);
    this.changed();
    return r;
  }

  private need(ieee: string): Z2mDevice {
    const d = this.z2m.get(ieee.toLowerCase());
    if (!d || d.type === "Coordinator") throw new ZigbeeError("Appareil Zigbee inconnu", 404);
    return d;
  }

  /* ---------------- Pilotage (moteur de commandes NeoHome) ---------------- */

  async actionsFor(device: Device): Promise<ActionSet> {
    const z = device.externalId ? this.z2m.get(device.externalId.toLowerCase()) : undefined;
    if (!z) return {};
    const c = controlsFromExposes(z.definition?.exposes);
    // Porte à impulsion : un relais marche/arrêt n'offre plus que l'impulsion.
    if (device.kind === "gate") return c.state ? { pulse: true } : {};
    return actionSetFromControls(c);
  }

  async send(device: Device, action: Action): Promise<void> {
    const z = device.externalId ? this.z2m.get(device.externalId.toLowerCase()) : undefined;
    if (!z) throw new ZigbeeError(`${device.name} est inconnu de Zigbee2MQTT`, 404);
    if (!this.transport.connected) throw new ZigbeeError("Le serveur MQTT de Zigbee2MQTT ne répond pas.", 503);
    const c = controlsFromExposes(z.definition?.exposes);
    let body: Record<string, unknown>;
    if (action.action === "power" && c.state) body = { [c.state.property]: action.value ? c.state.on : c.state.off };
    else if (action.action === "setpoint" && c.setpoint) body = { [c.setpoint.property]: action.value };
    else if (action.action === "mode" && c.systemMode?.values.includes(action.value)) body = { [c.systemMode.property]: action.value };
    else if (action.action === "cover" && c.cover) body = coverBody(c.cover, action.value);
    else if (action.action === "pulse" && c.state) {
      // OFF puis ON : certains relais (Sonoff MINI-ZBD) retombent seuls après leur impulsion sans le dire,
      // et Zigbee2MQTT les croit encore « ON ». Le relais doit être réglé en impulsion (inching).
      const topic = `${this.base}/${z.friendly_name}/set`;
      this.transport.publish(topic, JSON.stringify({ [c.state.property]: c.state.off }));
      await new Promise((r) => setTimeout(r, this.opts.pulseGapMs ?? 600));
      this.transport.publish(topic, JSON.stringify({ [c.state.property]: c.state.on }));
      return;
    }
    else if (action.action === "light" && c.light) body = lightBody(c.state, c.light, action.value);
    else throw new ZigbeeError(`${device.name} ne sait pas faire cela`, 409);
    this.transport.publish(`${this.base}/${z.friendly_name}/set`, JSON.stringify(body));
  }

  close() {
    return this.transport.close();
  }
}

/** Ordre de volet → message Zigbee2MQTT : la position quand le volet la connaît, sinon OPEN / CLOSE. */
export function coverBody(cover: CoverMap, value: CoverValue): Record<string, unknown> {
  if ("stop" in value) {
    if (!cover.state?.stop) throw new ZigbeeError("Ce volet ne sait pas s'arrêter en cours de route", 409);
    return { [cover.state.property]: cover.state.stop };
  }
  const p = Math.min(100, Math.max(0, Math.round(value.position)));
  if (cover.position) return { [cover.position]: p };
  if (!cover.state) throw new ZigbeeError("Ce volet ne se pilote pas", 409);
  if (p !== 0 && p !== 100) throw new ZigbeeError("Ce volet ne sait que s'ouvrir ou se fermer en entier", 409);
  return { [cover.state.property]: p === 0 ? cover.state.close : cover.state.open };
}
