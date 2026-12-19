import type { Device } from "../devices.js";
import type { HealthItem } from "./report.js";

/**
 * Surveillance des liaisons, toutes les minutes : ce qui empêche la maison d'être pilotée
 * sans que rien ne plante dans NeoHome (Z-Wave JS qui ne répond plus, clé USB bloquée…).
 * Une panne qui dure déclenche une alerte (téléphones abonnés), puis « de retour » quand ça repart.
 */

export interface WatchRoom {
  room: string;
  name: string;
  lastError: string | null;
  sensorName: string | null;
  /** Texte « la sonde n'a rien envoyé depuis… » quand la régulation par sonde est suspendue. */
  sensorFallback: string | null;
}

export interface WatchDeps {
  now?: () => number;
  startedAt: number;
  devices: () => Device[];
  /** Heure de la dernière valeur reçue d'un appareil (toutes clés confondues). */
  lastSeen: (deviceId: string) => number | null;
  rooms: () => WatchRoom[];
  notify: (n: { title: string; message: string; level: "alert" | "info"; source: string; url?: string }) => void;
  /** Niveau de pile d'une tête, en % (null : inconnu). Absent : pas d'alerte de pile. */
  battery?: (deviceId: string) => number | null;
  /** Réseaux Zigbee (clé principale, clés d'appoint comme celle du garage). Absent : pas de Zigbee. */
  zigbeeNetworks?: () => Array<{ label: string | null; connected: boolean; bridgeOnline: boolean }>;
  /** Nom lisible d'une pièce (les sondes s'appellent toutes « Sonde de température »). */
  roomName?: (roomId: string) => string;
  /** Alertes de pile déjà envoyées, gardées d'un redémarrage à l'autre pour ne pas les renvoyer. */
  memory?: { get: () => string[]; set: (ids: string[]) => void };
}

interface Check {
  id: string;
  /** Problème en cours (null : tout va bien). */
  problem: string | null;
  /** Délai avant l'alerte, une fois le problème vu. */
  delay: number;
  title: string;
  back: string;
  url?: string;
}

const MIN = 60e3;
/** Plus aucune valeur Z-Wave depuis… */
export const ZWAVE_SILENT_MS = 15 * MIN;
/**
 * Même chose quand la maison n'a que des appareils Z-Wave sur pile : ils dorment et ne parlent
 * qu'à leur réveil (une fois par heure pour un MultiSensor). Un peu plus d'une heure, sinon
 * l'alerte et son « réglé » partent à chaque réveil.
 */
export const ZWAVE_SLEEPY_SILENT_MS = 65 * MIN;
export const COMMAND_FAIL_MS = 10 * MIN;
export const SENSOR_SILENT_MS = 15 * MIN;
/** Réseau Zigbee injoignable depuis… (une machine qui redémarre revient en 2 à 3 min). */
export const ZIGBEE_DOWN_MS = 5 * MIN;
/** Sonde Zigbee sans nouvelle depuis… (elles sont réglées pour parler au moins toutes les 30 min). */
export const ZIGBEE_SENSOR_SILENT_MS = 2 * 60 * MIN;
/** Pile d'une tête sous ce niveau : alerte sur le téléphone (même seuil que la page Santé). */
export const HEAD_BATTERY_LOW = 20;
/** L'alerte ne se lève qu'une fois la pile remontée à ce niveau (une pile qui oscille n'alerte pas deux fois). */
export const HEAD_BATTERY_OK = 25;
const BATTERY_ID = "battery:";
/** Une alerte par sonde : une seconde sonde qui lâche s'annonce aussi, et chacune a son « de retour ». */
const SENSOR_ID = "zigbee-sensor-silent:";
/** Alertes gardées d'un redémarrage à l'autre : une mise à jour de NeoHome ne les renvoie pas. */
const kept = (id: string) => id.startsWith(BATTERY_ID) || id.startsWith(SENSOR_ID);

const ago = (ms: number) => (ms < 90 * MIN ? `${Math.round(ms / MIN)} min` : ms < 48 * 3600e3 ? `${Math.round(ms / 3600e3)} h` : `${Math.round(ms / 86400e3)} jours`);

export class LinkWatch {
  private readonly since = new Map<string, number>();
  private readonly alerted = new Set<string>();
  private readonly current = new Map<string, Check>();
  private timer: ReturnType<typeof setInterval> | null = null;
  /** Depuis quand tous les réseaux Zigbee répondent (null : l'un d'eux est coupé). */
  private zigbeeOkSince: number | null;

  constructor(private readonly deps: WatchDeps) {
    for (const id of deps.memory?.get() ?? []) if (kept(id)) this.alerted.add(id);
    this.zigbeeOkSince = deps.startedAt;
  }

  private now() {
    return this.deps.now?.() ?? Date.now();
  }

  start() {
    this.timer ??= setInterval(() => this.tick(), MIN);
  }
  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private checks(): Check[] {
    const now = this.now();
    const out: Check[] = [];

    // 1. Z-Wave : plus aucune valeur d'aucun appareil (Z-Wave JS arrêté, clé bloquée)
    const zw = this.deps.devices().filter((d) => d.integration === "zwave" && d.kind !== "controller" && d.kind !== "repeater");
    if (zw.length) {
      const last = Math.max(0, ...zw.map((d) => this.deps.lastSeen(d.id) ?? 0));
      const silent = now - Math.max(last, this.deps.startedAt);
      // Un appareil sur secteur parle souvent ; sans aucun, on attend le réveil horaire des appareils sur pile.
      const battery = this.deps.battery;
      const mains = !battery || zw.some((d) => battery(d.id) === null);
      const limit = mains ? ZWAVE_SILENT_MS : ZWAVE_SLEEPY_SILENT_MS;
      out.push({
        id: "zwave-silent",
        problem: silent > limit ? `Aucun appareil Z-Wave n'a rien envoyé depuis ${ago(now - (last || this.deps.startedAt))} : têtes, prises et chaudière ne sont plus suivies ni pilotées. Vérifie que la clé Z-Wave est branchée et que Z-Wave JS tourne.` : null,
        delay: 0,
        title: "Z-Wave muet",
        back: "Les appareils Z-Wave transmettent de nouveau.",
        url: "/#/sante",
      });
    }

    const rooms = this.deps.rooms();
    // 2. Chauffage : les ordres n'arrivent plus aux radiateurs
    const failing = rooms.filter((r) => r.lastError);
    out.push({
      id: "heating-commands",
      problem: failing.length ? `Les consignes n'arrivent plus aux radiateurs (${failing.map((r) => r.name).join(", ")}). ${failing[0]!.lastError}` : null,
      delay: COMMAND_FAIL_MS,
      title: "Chauffage non piloté",
      back: "Les consignes arrivent de nouveau aux radiateurs.",
      url: "/#/planning",
    });

    // 3. Sondes de pièce muettes : la régulation par sonde est suspendue
    const mute = rooms.filter((r) => r.sensorName && r.sensorFallback);
    out.push({
      id: "sensor-silent",
      problem: mute.length ? `${mute.map((r) => `${r.sensorName} (${r.name})`).join(", ")} : ${mute[0]!.sensorFallback}. Les radiateurs repassent à leur consigne normale, sans la sonde.` : null,
      delay: SENSOR_SILENT_MS,
      title: mute.length > 1 ? "Sondes muettes" : "Sonde muette",
      back: "Les sondes de pièce transmettent de nouveau.",
      url: "/#/sante",
    });

    // 4. Réseaux Zigbee : NeoHome ne reçoit plus une clé (machine éteinte, adresse changée, Zigbee2MQTT arrêté).
    // Vu en essai le 14/12 : le réseau du garage, coupé 6 h après un changement d'adresse, sans que rien ne le dise.
    for (const n of this.deps.zigbeeNetworks?.() ?? []) {
      const name = n.label ? `le réseau Zigbee « ${n.label} »` : "le réseau Zigbee";
      out.push({
        id: `zigbee-net:${n.label ?? "principal"}`,
        problem:
          n.connected && n.bridgeOnline
            ? null
            : `NeoHome ne reçoit plus ${name}${n.connected ? " : Zigbee2MQTT ne répond plus" : " : la liaison avec la machine qui porte la clé est coupée"}. Ses appareils ne sont plus suivis ni pilotés. Vérifie que cette machine est allumée et qu'elle n'a pas changé d'adresse.`,
        delay: ZIGBEE_DOWN_MS,
        title: n.label ? `Zigbee « ${n.label} » coupé` : "Zigbee coupé",
        back: `NeoHome reçoit de nouveau ${name}.`,
        url: "/#/reseau",
      });
    }

    // 5. Sondes Zigbee muettes, régulation ou pas (vu le 14/12 : la sonde de la cuisine du 21, muette depuis la veille).
    // Celles qui règlent un chauffage ont déjà leur alerte (3).
    // Une alerte par sonde (vu le 15/12 : la cuisine a lâché pendant que la chambre était déjà signalée, sans rien dire),
    // gardée d'un redémarrage à l'autre, et qui donne la vraie durée du silence.
    const netDown = (this.deps.zigbeeNetworks?.() ?? []).some((n) => !(n.connected && n.bridgeOnline));
    if (netDown) this.zigbeeOkSince = null;
    else this.zigbeeOkSince ??= now;
    // Le délai ne court ni pendant un arrêt de NeoHome, ni pendant une coupure du réseau (elle a déjà son alerte, 4).
    const base = Math.max(this.deps.startedAt, this.zigbeeOkSince ?? now);
    const regulating = new Set(mute.map((r) => r.room));
    const where = (d: Device) => (this.deps.roomName ? this.deps.roomName(d.room) : d.room);
    for (const d of this.deps.devices()) {
      if (d.integration !== "zigbee" || d.kind !== "sensor" || regulating.has(d.room)) continue;
      const id = `${SENSOR_ID}${d.id}`;
      const seen = this.deps.lastSeen(d.id);
      // Déjà signalée : elle le reste tant qu'elle n'a rien renvoyé, redémarrage ou pas.
      const still = this.alerted.has(id) && now - (seen ?? 0) > ZIGBEE_SENSOR_SILENT_MS;
      const fresh = !netDown && now - Math.max(seen ?? 0, base) > ZIGBEE_SENSOR_SILENT_MS;
      out.push({
        id,
        problem:
          still || fresh
            ? `${d.name} (${where(d)}) : ${seen === null ? "jamais rien reçu" : `plus rien reçu depuis ${ago(now - seen)}`}. Appuie brièvement sur le bouton de la sonde pour la réveiller ; si elle ne revient pas, réappaire-la (appui de 5 s, appairage ouvert). Si ça se répète, elle est sans doute en limite de portée : un appareil Zigbee sur secteur entre elle et la clé relaiera la radio.`
            : null,
        delay: 0,
        title: `Sonde muette : ${where(d)}`,
        back: `${d.name} (${where(d)}) transmet de nouveau.`,
        url: `/#/appareils/${d.id}`,
      });
    }

    // 6. Piles des têtes : une tête sans pile ne règle plus rien et reste dans sa dernière position
    if (this.deps.battery) {
      for (const d of this.deps.devices()) {
        if (d.kind !== "trv" && d.kind !== "thermostat") continue;
        const v = this.deps.battery(d.id);
        if (v === null) continue;
        const id = `${BATTERY_ID}${d.id}`;
        const low = v < HEAD_BATTERY_LOW || (this.alerted.has(id) && v < HEAD_BATTERY_OK);
        out.push({
          id,
          problem: low ? `${d.name} : il reste ${Math.round(v)} % de pile.${v <= 10 ? " Elle peut s'arrêter d'un jour à l'autre." : ""}` : null,
          delay: 30 * MIN,
          title: `Pile faible : ${d.name}`,
          back: `${d.name} : la pile est remplacée ou rechargée.`,
          url: `/#/appareils/${d.id}`,
        });
      }
    }
    return out;
  }

  tick() {
    const now = this.now();
    const before = [...this.alerted].filter(kept).sort().join();
    this.run(now);
    const after = [...this.alerted].filter(kept).sort();
    if (after.join() !== before) this.deps.memory?.set(after);
  }

  private run(now: number) {
    const checks = this.checks();
    // Une sonde supprimée, ou qui s'est mise à régler un chauffage, n'a plus de ligne : on l'oublie sans « de retour ».
    const live = new Set(checks.map((c) => c.id));
    for (const id of [...this.current.keys(), ...this.alerted]) {
      if (!id.startsWith(SENSOR_ID) || live.has(id)) continue;
      this.current.delete(id);
      this.alerted.delete(id);
      this.since.delete(id);
    }
    for (const c of checks) {
      this.current.set(c.id, c);
      if (c.problem) {
        if (!this.since.has(c.id)) this.since.set(c.id, now);
        if (!this.alerted.has(c.id) && now - this.since.get(c.id)! >= c.delay) {
          this.alerted.add(c.id);
          this.deps.notify({ title: c.title, message: c.problem, level: "alert", source: "liaisons", url: c.url });
        }
      } else {
        this.since.delete(c.id);
        if (this.alerted.delete(c.id)) this.deps.notify({ title: `${c.title} : réglé`, message: c.back, level: "info", source: "liaisons", url: c.url });
      }
    }
  }

  /** Pour la page Santé : les problèmes en cours (sans attendre le délai d'alerte). */
  items(): HealthItem[] {
    if (!this.current.size) this.tick();
    const now = this.now();
    return [...this.current.values()]
      // Les piles ont déjà leur ligne détaillée dans le rapport de santé.
      .filter((c) => c.problem && !c.id.startsWith(BATTERY_ID))
      .map((c) => ({
        id: `watch:${c.id}`,
        group: "liaisons" as const,
        level: (this.alerted.has(c.id) ? "alert" : "warn") as HealthItem["level"],
        title: c.title,
        detail: `${c.problem}${this.since.has(c.id) ? ` (depuis ${ago(now - this.since.get(c.id)!)})` : ""}`,
        href: c.url?.replace("/", ""),
      }));
  }
}
