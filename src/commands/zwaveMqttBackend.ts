import type { Device } from "../devices.js";
import type { ZwaveAdmin } from "../zwave/admin.js";
import { CommandError } from "./service.js";
import type { Action, ActionSet, CommandBackend } from "./types.js";

/** Appareils Z-Wave qu'on allume et coupe en écrivant leur Binary Switch (CC 37). */
const POWER_KINDS = new Set<Device["kind"]>(["plug", "switch", "light"]);

/**
 * Pilotage Z-Wave par l'API MQTT de Z-Wave JS UI (mode ZWAVE_MODE=mqtt).
 */
export class ZwaveMqttBackend implements CommandBackend {
  readonly id = "zwave-mqtt";
  constructor(private readonly admin: ZwaveAdmin) {}

  async actionsFor(device: Device): Promise<ActionSet> {
    return POWER_KINDS.has(device.kind) && nodeOf(device) !== null ? { power: true } : {};
  }

  async send(device: Device, action: Action): Promise<void> {
    const node = nodeOf(device);
    if (node === null) throw new CommandError(`${device.name} : numéro de nœud Z-Wave inconnu`, 409);
    if (action.action !== "power") throw new CommandError(`${device.name} : seul marche / arrêt est pris en charge`, 409);
    await this.admin.writeValue(node, 37, "targetValue", action.value);
  }
}

function nodeOf(d: Device): number | null {
  const n = Number(d.externalId ?? d.nodeId);
  return Number.isInteger(n) && n > 1 ? n : null;
}
