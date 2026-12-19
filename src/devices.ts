import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { z } from "zod";
import { CC } from "./zwave/commandClasses.js";
import type { StoredValue } from "./store/db.js";

/** Ce qu'est un appareil pour l'utilisateur, quel que soit son protocole. */
export const DeviceKind = z.enum([
  "trv", // vanne thermostatique
  "thermostat",
  "boiler-plug", // prise qui alimente la chaudière
  "boiler", // la chaudière elle-même, lue par son port de service (Viessmann Optolink)
  "plug",
  "switch",
  "light",
  "cover", // volet roulant, store, porte motorisée
  "gate", // porte de garage ou portail commandé par impulsion (contact sec)
  "button", // bouton ou télécommande sans fil
  "sensor", // température / humidité
  "contact", // ouverture de porte ou fenêtre
  "motion",
  "leak", // détecteur de fuite
  "smoke",
  "camera",
  "meter", // compteur électrique (Linky via ZLinky…)
  "ev-charger", // borne de recharge de voiture (OCPP)
  "home-battery", // batterie solaire de la maison (Zendure…)
  "repeater",
  "controller",
  "other",
]);
export type DeviceKind = z.infer<typeof DeviceKind>;

/** Protocole ou source par lequel NeoHome parle à l'appareil. */
export const IntegrationId = z.enum(["zwave", "zigbee", "wifi", "camera", "matter", "virtual", "ocpp", "zendure", "viessmann"]);
export type IntegrationId = z.infer<typeof IntegrationId>;

export const DeviceSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    name: z.string().min(1),
    kind: DeviceKind,
    room: z.string().min(1),
    integration: IntegrationId.optional(),
    /** Identifiant de l'appareil dans son protocole (nœud Z-Wave, adresse IEEE Zigbee, IP…). */
    externalId: z.string().nullable().optional(),
    /** Raccourci historique : nœud Z-Wave. */
    nodeId: z.number().int().positive().nullable().default(null),
    model: z.string().optional(),
    critical: z.boolean().default(false),
    /** Rang de sa carte dans la page de sa pièce, quand on les a rangées à la main. */
    sort: z.number().int().optional(),
    /** Volet : ce qu'il ferme (porte-fenêtre, fenêtre, petite fenêtre), pour le dessiner à sa forme. */
    opening: z.enum(["door", "window", "small"]).optional(),
    /** Volet dessiné à la taille d'un autre (le sien a un moteur à reprendre, par exemple). */
    coverLike: z.string().optional(),
  })
  .transform((d) => {
    const integration = d.integration ?? "zwave";
    const externalId = d.externalId ?? (d.nodeId !== null ? String(d.nodeId) : null);
    const nodeId = integration === "zwave" && externalId !== null && /^\d+$/.test(externalId) ? Number(externalId) : d.nodeId;
    return { ...d, integration, externalId, nodeId };
  });
export type Device = z.output<typeof DeviceSchema>;

const RegistrySchema = z
  .object({
    site: z.object({
      name: z.string(),
      latitude: z.number().min(-90).max(90).optional(),
      longitude: z.number().min(-180).max(180).optional(),
      /** Altitude de la maison (m), pour des températures justes en montagne. */
      elevation: z.number().optional(),
    }),
    devices: z.array(DeviceSchema),
  })
  .superRefine((reg, ctx) => {
    const ids = new Set<string>();
    const nodes = new Set<number>();
    for (const d of reg.devices) {
      if (ids.has(d.id)) ctx.addIssue({ code: "custom", message: `id en double : ${d.id}` });
      ids.add(d.id);
      if (d.nodeId !== null) {
        if (nodes.has(d.nodeId)) ctx.addIssue({ code: "custom", message: `nodeId en double : ${d.nodeId}` });
        nodes.add(d.nodeId);
      }
    }
  });
export type Registry = z.infer<typeof RegistrySchema>;

export function parseRegistry(text: string): Registry {
  return RegistrySchema.parse(parse(text));
}

export function loadRegistry(path: string): Registry {
  return parseRegistry(readFileSync(path, "utf8"));
}

/** Lecture « métier » d'un appareil, dérivée des valeurs Z-Wave brutes. */
export interface DeviceReadings {
  temperature?: number;
  setpoint?: number;
  mode?: number;
  valvePosition?: number;
  battery?: number;
  /** Pile du capteur de température séparé (Fibaro). */
  sensorBattery?: number;
  /** État de charge de la batterie intégrée (Fibaro) : 0 pas en charge, 12 en charge, 13 chargée. */
  charging?: number;
  /** La tête signale son capteur de température externe connecté et opérationnel (Fibaro, paramètre 3 bit 1). */
  sensorConnected?: boolean;
  on?: boolean;
  powerW?: number;
  energyKWh?: number;
  /** Statut du nœud Z-Wave (Alive, Dead…). */
  nodeStatus?: string;
}
export type ReadingKey = keyof DeviceReadings;
export type DatedReadings = { [K in ReadingKey]?: { value: NonNullable<DeviceReadings[K]>; time: number } };

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

function find(values: StoredValue[], cc: number, match: (v: StoredValue) => boolean): StoredValue | undefined {
  // Endpoint 0 en priorité, puis le plus récent.
  return values
    .filter((v) => v.commandClass === cc && match(v))
    .sort((a, b) => a.endpoint - b.endpoint || b.time - a.time)[0];
}

const eq = (s: string, ...candidates: string[]) => candidates.some((c) => s.toLowerCase() === c.toLowerCase());

/** Lectures avec l'horodatage de la valeur Z-Wave dont chacune provient. */
export function datedReadingsFor(kind: DeviceKind, values: StoredValue[], opts: { externalSensor?: boolean } = {}): DatedReadings {
  const r: DatedReadings = {};
  const setNum = (key: "temperature" | "setpoint" | "mode" | "valvePosition" | "battery" | "sensorBattery" | "powerW" | "energyKWh", v?: StoredValue) => {
    const n = v ? num(v.value) : undefined;
    if (v && n !== undefined) r[key] = { value: n, time: v.time };
  };
  // Le plus haut endpoint d'abord (capteur séparé), puis le plus récent.
  const findLast = (cc: number, match: (v: StoredValue) => boolean) =>
    values.filter((v) => v.commandClass === cc && match(v)).sort((a, b) => b.endpoint - a.endpoint || b.time - a.time)[0];

  if (opts.externalSensor) {
    // Fibaro : batterie de la tête sur l'endpoint le plus bas, celle du capteur sur le plus haut (≥ 2).
    const batts = values.filter((v) => v.commandClass === CC.BATTERY && eq(v.property, "level")).sort((a, b) => a.endpoint - b.endpoint);
    setNum("battery", batts[0]);
    const sensor = batts.find((b) => b.endpoint >= 2);
    if (sensor && sensor !== batts[0]) setNum("sensorBattery", sensor);
  } else {
    setNum("battery", find(values, CC.BATTERY, (v) => eq(v.property, "level")));
  }

  if (kind === "trv" || kind === "thermostat") {
    const isTemp = (v: StoredValue) => /temperature/i.test(v.property);
    setNum("temperature", opts.externalSensor ? findLast(CC.SENSOR_MULTILEVEL, isTemp) : find(values, CC.SENSOR_MULTILEVEL, isTemp));
    setNum(
      "setpoint",
      find(
        values,
        CC.THERMOSTAT_SETPOINT,
        (v) => eq(v.property, "setpoint") && (v.propertyKey === "" || eq(v.propertyKey, "1", "heating")),
      ),
    );
    setNum("mode", find(values, CC.THERMOSTAT_MODE, (v) => eq(v.property, "mode")));
    setNum("valvePosition", find(values, CC.SWITCH_MULTILEVEL, (v) => eq(v.property, "currentValue")));
  }

  if (kind === "boiler-plug" || kind === "plug") {
    const sw = find(values, CC.SWITCH_BINARY, (v) => eq(v.property, "currentValue"));
    if (sw && typeof sw.value === "boolean") r.on = { value: sw.value, time: sw.time };
    // Meter CC : 66049 = puissance électrique (W), 65537 = énergie (kWh).
    // La puissance la plus récente, au compteur ou au capteur « Power » (prise Fibaro FGWP-102).
    const meterW = find(values, CC.METER, (v) => eq(v.property, "value") && v.propertyKey === "66049");
    const sensorW = find(values, CC.SENSOR_MULTILEVEL, (v) => eq(v.property, "power"));
    setNum("powerW", [meterW, sensorW].filter((v): v is StoredValue => v !== undefined).sort((a, b) => b.time - a.time)[0]);
    setNum("energyKWh", find(values, CC.METER, (v) => eq(v.property, "value") && v.propertyKey === "65537"));
  }

  return r;
}

export function readingsFor(kind: DeviceKind, values: StoredValue[], opts: { externalSensor?: boolean } = {}): DeviceReadings {
  return plainReadings(datedReadingsFor(kind, values, opts));
}

export function plainReadings(dated: DatedReadings): DeviceReadings {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(dated)) if (v) out[k] = v.value;
  return out as DeviceReadings;
}
