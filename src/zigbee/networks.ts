import { EventEmitter } from "node:events";
import type { Action, ActionSet, CommandBackend } from "../commands/types.js";
import type { Device } from "../devices.js";
import { ZigbeeError, type ZigbeeBridge, type ZigbeeState } from "./bridge.js";

/**
 * Plusieurs réseaux Zigbee vus comme un seul.
 *
 * Une maison peut avoir une seconde clé coordinatrice là où la première ne porte pas (une dalle
 * en béton armé, un garage) : chaque clé a son Zigbee2MQTT et son réseau, et NeoHome les suit tous.
 * Un appareil se repère par son adresse IEEE, unique au monde : l'ordre part vers le réseau qui le
 * connaît. Ouvrir l'appairage sans préciser ouvre tous les réseaux en ligne, et l'appareil rejoint celui
 * qu'il entend le mieux ; on peut aussi n'en ouvrir qu'un, pour décider soi-même où l'appareil ira.
 */
export class ZigbeeNetworks extends EventEmitter<{ change: [ZigbeeState]; devices: []; bridge: ["online" | "offline"]; action: [{ deviceId: string; action: string }] }> implements CommandBackend {
  readonly id = "zigbee";

  constructor(readonly bridges: ZigbeeBridge[]) {
    super();
    if (!bridges.length) throw new Error("ZigbeeNetworks : aucun réseau");
    for (const b of bridges) {
      b.on("change", () => this.emit("change", this.state()));
      b.on("devices", () => this.emit("devices"));
      b.on("bridge", (s) => this.emit("bridge", s));
      b.on("action", (e) => this.emit("action", e));
    }
  }

  get configured() {
    return true as const;
  }
  get connected(): boolean {
    return this.bridges.some((b) => b.connected);
  }
  get bridgeOnline(): boolean {
    return this.bridges.some((b) => b.bridgeOnline);
  }
  get permitJoinActive(): boolean {
    return this.bridges.some((b) => b.permitJoinActive);
  }

  /**
   * Le réseau qui connaît cet appareil (adresse IEEE). Un appareil passé d'un réseau à l'autre reste
   * listé par l'ancien tant qu'on ne l'y a pas retiré : on prend celui qui l'a entendu en dernier.
   */
  private of(ieee: string): ZigbeeBridge | undefined {
    const known = this.bridges.filter((b) => b.device(ieee));
    if (known.length < 2) return known[0];
    return known.reduce((best, b) => ((b.seenAt(ieee) ?? -1) > (best.seenAt(ieee) ?? -1) ? b : best));
  }
  private ofDevice(device: Device): ZigbeeBridge | undefined {
    return device.externalId ? this.of(device.externalId) : undefined;
  }
  private need(ieee: string): ZigbeeBridge {
    const b = this.of(ieee);
    if (!b) throw new ZigbeeError("Appareil Zigbee inconnu", 404);
    return b;
  }

  state(): ZigbeeState {
    const all = this.bridges.map((b) => b.state());
    const main = all[0]!;
    if (all.length === 1) return main;
    const ends = all.map((s) => s.permitJoin.endsAt).filter((e): e is number => e !== null);
    return {
      configured: true,
      connected: all.some((s) => s.connected),
      bridgeOnline: all.some((s) => s.bridgeOnline),
      version: main.version ?? all.find((s) => s.version)?.version ?? null,
      coordinator: main.coordinator,
      permitJoin: { active: all.some((s) => s.permitJoin.active), endsAt: ends.length ? Math.max(...ends) : null },
      events: all
        .flatMap((s) => s.events)
        .sort((a, b) => a.t - b.t)
        .slice(-30),
      devices: all.flatMap((s) => s.devices).sort((a, b) => Number(b.isNew) - Number(a.isNew) || a.name.localeCompare(b.name, "fr")),
      networks: all.flatMap((s) => s.networks),
    };
  }

  device(ieee: string) {
    return this.of(ieee)?.device(ieee);
  }

  /**
   * Ouvre l'appairage. Sans `network` : sur chaque réseau en ligne (échoue seulement si aucun ne l'a accepté).
   * Avec `network` (« principal », « garage »…) : sur celui-là seulement, et les autres sont refermés, pour
   * que l'appareil ne puisse rejoindre que le réseau choisi.
   */
  permitJoin(seconds = 120, network?: string) {
    if (network !== undefined) {
      const target = this.bridges.find((b) => b.networkId === network);
      if (!target) throw new ZigbeeError(`Réseau Zigbee inconnu : ${network}`, 404);
      target.permitJoin(seconds);
      for (const b of this.bridges) {
        if (b === target || !b.permitJoinActive) continue;
        try {
          b.stopJoin();
        } catch {
          /* ce réseau ne répond plus : il n'y a rien à refermer */
        }
      }
      return;
    }
    let first: Error | undefined;
    let ok = 0;
    for (const b of this.bridges) {
      try {
        b.permitJoin(seconds);
        ok++;
      } catch (err) {
        first ??= err as Error;
      }
    }
    if (!ok) throw first ?? new ZigbeeError("Aucun réseau Zigbee ne répond", 503);
  }

  stopJoin() {
    let first: Error | undefined;
    let ok = 0;
    for (const b of this.bridges) {
      try {
        b.stopJoin();
        ok++;
      } catch (err) {
        first ??= err as Error;
      }
    }
    if (!ok) throw first ?? new ZigbeeError("Aucun réseau Zigbee ne répond", 503);
  }

  rename(ieee: string, to: string) {
    return this.need(ieee).rename(ieee, to);
  }
  remove(ieee: string, force = false) {
    return this.need(ieee).remove(ieee, force);
  }
  replay(ieee: string) {
    this.of(ieee)?.replay(ieee);
  }
  buttonActions(dev: Device): string[] {
    return this.ofDevice(dev)?.buttonActions(dev) ?? [];
  }

  async actionsFor(device: Device): Promise<ActionSet> {
    return this.ofDevice(device)?.actionsFor(device) ?? {};
  }
  async send(device: Device, action: Action): Promise<void> {
    const b = this.ofDevice(device);
    if (!b) throw new ZigbeeError(`${device.name} est inconnu de Zigbee2MQTT`, 404);
    return b.send(device, action);
  }

  async close() {
    await Promise.all(this.bridges.map((b) => b.close()));
  }
}

/**
 * Réseaux Zigbee supplémentaires, réglage `ZIGBEE_EXTRA` :
 * « garage=mqtt://192.168.1.30:1883 » ; plusieurs séparés par des virgules ;
 * topic de base autre que `zigbee2mqtt` après un dièse (« garage=mqtt://…:1883#z2m-garage »).
 */
export function parseExtraNetworks(text: string | undefined): Array<{ label: string; url: string; baseTopic: string }> {
  if (!text?.trim()) return [];
  return text
    .split(",")
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const m = /^([\p{L}\p{N}_ -]{1,30})=(mqtts?:\/\/[^#\s]+)(?:#([^\s#+]+))?$/u.exec(p);
      if (!m) throw new Error(`ZIGBEE_EXTRA : « ${p} » illisible (attendu : nom=mqtt://adresse:1883)`);
      const [, label = "", raw = "", base] = m;
      const url = new URL(raw);
      if (url.username || url.password) throw new Error("ZIGBEE_EXTRA : pas d'identifiant dans l'adresse, utiliser ZIGBEE_EXTRA_USERNAME / ZIGBEE_EXTRA_PASSWORD");
      return { label: label.trim(), url: raw, baseTopic: base ?? "zigbee2mqtt" };
    });
}
