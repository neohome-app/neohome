import { EventEmitter } from "node:events";
import { datedReadingsFor, type Device } from "./devices.js";
import { profileFor } from "./profiles.js";
import type { Store } from "./store/db.js";
import { parseZwaveTopic, type ZwaveMessage } from "./zwave/parse.js";

export interface IngestEvents {
  zwave: [ZwaveMessage];
  reading: [{ deviceId: string; key: string; value: unknown; time: number; source: string }];
  raw: [{ topic: string; payload: string; retained: boolean; receivedAt: number }];
}

/**
 * Point d'entrée de chaque message MQTT : journal brut, état Z-Wave,
 * puis lectures « métier » des appareils du registre.
 * Ne fait QUE lire — aucune décision, aucune commande.
 */
export class Ingest extends EventEmitter<IngestEvents> {
  stats = { received: 0, parsed: 0, unparsed: 0, lastMessageAt: null as number | null };
  private byNode = new Map<number, Device>();

  constructor(
    private readonly store: Store,
    private readonly zwavePrefix: string,
    devices: Device[] = [],
  ) {
    super();
    this.setDevices(devices);
  }

  /** Met à jour la correspondance nœud Z-Wave → appareil (après un ajout ou un retrait). */
  setDevices(devices: Device[]): void {
    this.byNode = new Map(devices.filter((d) => d.integration === "zwave" && d.nodeId !== null).map((d) => [d.nodeId!, d]));
  }

  /** Enregistre une lecture (toutes sources) et prévient les abonnés si elle est nouvelle. */
  recordReading(deviceId: string, key: string, value: unknown, time: number, source: string): void {
    if (this.store.upsertReading(deviceId, key, value, time, source)) {
      this.emit("reading", { deviceId, key, value, time, source });
    }
  }

  /** Sujet dont seul le dernier message compte : réponses d'API de la passerelle Z-Wave et statistiques. */
  private isSnapshot(topic: string): boolean {
    const p = `${this.zwavePrefix}/`;
    if (!topic.startsWith(p)) return false;
    const rest = topic.slice(p.length);
    return rest.startsWith("_CLIENTS/") || (rest.startsWith("_EVENTS/") && rest.endsWith("/statistics_updated"));
  }

  handle(topic: string, payload: Buffer | string, retained: boolean, receivedAt = Date.now()): ZwaveMessage | null {
    const text = typeof payload === "string" ? payload : payload.toString("utf8");
    this.stats.received++;
    this.stats.lastMessageAt = receivedAt;

    // Réponses de l'API de la passerelle (« _CLIENTS/…/api/getNodes » : la liste complète des nœuds, plusieurs Mo,
    // que NeoHome redemande au démarrage et pour les pages Réseau et Santé) et statistiques : des photos d'un état,
    // pas un historique. Une seule copie par sujet (une maison de 12 nœuds : 1 Go pour 115 copies de getNodes).
    if (this.isSnapshot(topic)) this.store.recordRawLatest(topic, text, retained, receivedAt);
    else this.store.recordRaw(topic, text, retained, receivedAt);
    this.emit("raw", { topic, payload: text, retained, receivedAt });

    const msg = parseZwaveTopic(this.zwavePrefix, topic, text, receivedAt);
    if (!msg) {
      this.stats.unparsed++;
      return null;
    }
    this.stats.parsed++;

    const device = msg.nodeId !== null ? this.byNode.get(msg.nodeId) : undefined;
    if (msg.kind === "value") {
      this.store.upsertValue(msg);
      if (device && msg.nodeId !== null) {
        const dated = datedReadingsFor(device.kind, this.store.valuesForNode(msg.nodeId), { externalSensor: profileFor(device)?.externalSensor });
        for (const [key, r] of Object.entries(dated)) if (r) this.recordReading(device.id, key, r.value, r.time, "zwave");
      }
    } else if (msg.nodeId !== null) {
      this.store.upsertNodeStatus(msg.nodeId, msg.status, msg.time);
      if (device && typeof msg.status === "string") this.recordReading(device.id, "nodeStatus", msg.status, msg.time, "zwave");
    }

    this.emit("zwave", msg);
    return msg;
  }
}
