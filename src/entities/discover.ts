import type { DeviceKind } from "../devices.js";
import { valueKey, type NodeState, type ValueId, type ValueState } from "../zwave/zjs/protocol.js";

/**
 * Découverte automatique : à partir de ce que Z-Wave JS sait d'un appareil (chaque
 * valeur, son unité, si on peut l'écrire, ses états possibles), NeoHome fabrique les
 * « entités » de la fiche et choisit celles qui sont utiles par défaut. L'utilisateur
 * coche ou décoche ensuite ce qu'il veut garder.
 */

export type EntityCategory = "primary" | "control" | "sensor" | "diagnostic" | "config";

export interface EntitySpec {
  /** Clé stable dans NeoHome : sémantique (temperature, setpoint…) ou brute (« zw:49-0-Humidity »). */
  key: string;
  label: string;
  category: EntityCategory;
  enabled: boolean;
  writable: boolean;
  type: string;
  unit?: string;
  min?: number;
  max?: number;
  states?: Record<string, string>;
  /** Où se trouve la valeur dans le protocole. */
  ref: { protocol: "zwave"; valueId: ValueId };
  value?: unknown;
}

const lc = (s: unknown) => String(s ?? "").toLowerCase();

/** Libellés Z-Wave courants, en français. */
const FR_LABELS: Record<string, string> = {
  "low battery level": "Batterie faible",
  "battery level": "Batterie",
  "temperature offset": "Correction de température",
  "invert lcd": "Écran inversé",
  "led indicator": "Voyant lumineux",
  "pir timeout": "Durée de détection",
  "override schedule duration": "Durée du réglage temporaire",
  "additional functions": "Fonctions supplémentaires",
  "electric consumption [v]": "Tension",
  "electric consumption [a]": "Intensité",
  "target value": "Valeur demandée",
  "current value": "Valeur actuelle",
  "motion sensor status": "Mouvement",
  "cover status": "Capot",
};
const FR_STATES: Record<string, string> = {
  off: "Arrêt",
  heat: "Confort",
  "energy heat": "Éco",
  "full power": "Boost",
  "manufacturer specific": "Spécifique",
  idle: "Rien",
  "motion detection": "Mouvement détecté",
  yes: "Oui",
  no: "Non",
};
export const frLabel = (l: string) => FR_LABELS[l.toLowerCase()] ?? l;
const frStates = (st?: Record<string, string>) => (st ? Object.fromEntries(Object.entries(st).map(([k, v]) => [k, FR_STATES[v.toLowerCase()] ?? v])) : undefined);

/** Valeur « Power » du capteur multiniveau (CC 49), en watts. */
export const isSensorPower = (v: ValueId & { metadata?: { unit?: string } }) =>
  v.commandClass === 49 && /^power$/i.test(String(v.property)) && (v.metadata?.unit === undefined || /^w$/i.test(v.metadata.unit));

/** Puissance d'une prise au compteur (Meter CC 50, W). */
export const isMeterPower = (v: ValueId) => v.commandClass === 50 && String(v.propertyKey) === "66049";

/**
 * Valeurs qui disent la même chose que l'entité, sous un autre canal : la mesure les accepte aussi.
 * Une prise Fibaro adoptée sur le compteur reçoit ainsi la puissance que l'appareil envoie par le capteur.
 */
export function aliasesOf(key: string): ((v: ValueId) => boolean) | null {
  if (key === "powerW") return (v) => isMeterPower(v) || isSensorPower(v);
  return null;
}

interface Rule {
  match: (v: ValueState, ctx: Ctx) => boolean;
  key: string | ((v: ValueState, ctx: Ctx) => string);
  label: string;
  category: EntityCategory;
  enabled?: boolean | ((ctx: Ctx) => boolean);
}

interface Ctx {
  kind: DeviceKind;
  /** Endpoints portant une température (Fibaro : 1 = tête, 2 = capteur dans la pièce). */
  tempEndpoints: number[];
  batteryEndpoints: number[];
}

const RULES: Rule[] = [
  {
    match: (v, c) => v.commandClass === 49 && /temperature/i.test(String(v.property)) && (v.endpoint ?? 0) === Math.max(...c.tempEndpoints),
    key: "temperature",
    label: "Température",
    category: "primary",
  },
  {
    match: (v) => v.commandClass === 49 && /temperature/i.test(String(v.property)),
    key: "headTemperature",
    label: "Température au radiateur",
    category: "diagnostic",
    enabled: false,
  },
  { match: (v) => v.commandClass === 49 && /humidity/i.test(String(v.property)), key: "humidity", label: "Humidité", category: "primary" },
  { match: (v) => v.commandClass === 49 && /illuminance/i.test(String(v.property)), key: "illuminance", label: "Luminosité", category: "sensor" },
  { match: (v) => v.commandClass === 49 && /ultraviolet/i.test(String(v.property)), key: "uv", label: "Indice UV", category: "sensor", enabled: false },
  { match: (v) => v.commandClass === 67 && lc(v.property) === "setpoint" && String(v.propertyKey) === "1", key: "setpoint", label: "Consigne", category: "control" },
  { match: (v) => v.commandClass === 67, key: (v) => `zw:${valueKey(v)}`, label: "", category: "config", enabled: false },
  { match: (v) => v.commandClass === 64 && lc(v.property) === "mode", key: "mode", label: "Mode", category: "control" },
  {
    match: (v, c) => v.commandClass === 38 && lc(v.property) === "currentvalue" && (c.kind === "trv" || c.kind === "thermostat"),
    key: "valvePosition",
    label: "Ouverture de la vanne",
    category: "sensor",
  },
  { match: (v) => v.commandClass === 38 && lc(v.property) === "currentvalue", key: "level", label: "Niveau", category: "primary" },
  { match: (v) => v.commandClass === 37 && lc(v.property) === "currentvalue", key: "on", label: "Marche / arrêt", category: "control" },
  {
    match: (v) => v.commandClass === 50 && String(v.propertyKey) === "66049",
    key: "powerW",
    label: "Puissance",
    category: "sensor",
    // La conso d'une tête de radiateur n'intéresse personne ; celle d'une prise, si.
    enabled: (c) => c.kind === "plug" || c.kind === "boiler-plug",
  },
  {
    match: (v) => v.commandClass === 50 && String(v.propertyKey) === "65537",
    key: "energyKWh",
    label: "Énergie cumulée",
    category: "sensor",
    enabled: (c) => c.kind === "plug" || c.kind === "boiler-plug",
  },
  {
    // Fibaro Wall Plug (FGWP-102) et d'autres : la puissance instantanée arrive par le capteur
    // multiniveau (« Power », en W) ; le compteur (Meter) ne se met à jour que sur demande.
    match: (v) => v.commandClass === 49 && isSensorPower(v),
    key: "powerW",
    label: "Puissance",
    category: "sensor",
    enabled: (c) => c.kind === "plug" || c.kind === "boiler-plug",
  },
  { match: (v) => v.commandClass === 50 && String(v.propertyKey) === "66561", key: "voltage", label: "Tension", category: "diagnostic", enabled: false },
  { match: (v) => v.commandClass === 50 && String(v.propertyKey) === "66817", key: "current", label: "Intensité", category: "diagnostic", enabled: false },
  {
    match: (v, c) => v.commandClass === 128 && lc(v.property) === "level" && (v.endpoint ?? 0) === Math.min(...c.batteryEndpoints),
    key: "battery",
    label: "Batterie",
    category: "diagnostic",
  },
  { match: (v) => v.commandClass === 128 && lc(v.property) === "level", key: "sensorBattery", label: "Pile du capteur", category: "diagnostic" },
  { match: (v) => v.commandClass === 113 && /motion/i.test(String(v.propertyKey)), key: "motion", label: "Mouvement", category: "primary" },
  { match: (v) => v.commandClass === 113 && /door|window|access/i.test(`${v.propertyKey} ${v.property}`), key: "contact", label: "Ouverture", category: "primary" },
  { match: (v) => v.commandClass === 113 && /cover|tamper/i.test(String(v.propertyKey)), key: "tamper", label: "Sabotage", category: "diagnostic" },
  { match: (v) => v.commandClass === 48, key: "contact", label: "Détection", category: "primary" },
  { match: (v) => v.commandClass === 112, key: (v) => `zw:${valueKey(v)}`, label: "", category: "config", enabled: false },
  /**
   * Rythme de réveil d'un appareil sur pile (secondes) : il n'envoie ses mesures et ne reçoit ses réglages
   * qu'à son réveil. Z-Wave JS le déclare non relisible : sans cette règle, il serait écarté.
   */
  { match: (v) => v.commandClass === 132 && lc(v.property) === "wakeupinterval", key: "wakeUpInterval", label: "Réveil toutes les", category: "config", enabled: false },
];


/** Devine le type d'appareil d'après ce qu'il sait faire. */
export function guessKind(node: NodeState): DeviceKind {
  const ccs = new Set(node.values.map((v) => v.commandClass));
  const label = `${node.deviceConfig?.description ?? ""} ${node.label ?? ""}`.toLowerCase();
  if (node.isControllerNode) return "controller";
  if (ccs.has(64) || ccs.has(67)) return /thermostat\b(?!ic)/.test(label) && !/valve|radiator|heat controller/.test(label) ? "thermostat" : "trv";
  if (/repeater|range extender/.test(label)) return "repeater";
  if (ccs.has(37) && ccs.has(50)) return "plug";
  if (ccs.has(37)) return "switch";
  if (ccs.has(38)) return "light";
  if (node.values.some((v) => v.commandClass === 113 && /motion/i.test(String(v.propertyKey)))) return "motion";
  if (ccs.has(48) || node.values.some((v) => v.commandClass === 113 && /door|window|access/i.test(`${v.propertyKey}`))) return "contact";
  if (ccs.has(49)) return "sensor";
  return "other";
}

/** Noms commerciaux plutôt que raisons sociales. */
export const brand = (m?: string | null) => (m ? ({ fibargroup: "Fibaro", "aeon labs": "Aeotec", "aeotec inc.": "Aeotec", "zooz": "Zooz" } as Record<string, string>)[m.toLowerCase()] ?? m : m);

export function suggestedName(node: NodeState): string {
  if (node.name) return node.name;
  const c = node.deviceConfig;
  const model = [brand(c?.manufacturer), c?.description ?? c?.label ?? node.label].filter(Boolean).join(" ");
  return model || `Appareil ${node.nodeId}`;
}

export function discoverEntities(node: NodeState, kind: DeviceKind = guessKind(node)): EntitySpec[] {
  const tempEndpoints = node.values.filter((v) => v.commandClass === 49 && /temperature/i.test(String(v.property))).map((v) => v.endpoint ?? 0);
  const batteryEndpoints = node.values.filter((v) => v.commandClass === 128 && lc(v.property) === "level").map((v) => v.endpoint ?? 0);
  const ctx: Ctx = { kind, tempEndpoints: tempEndpoints.length ? tempEndpoints : [0], batteryEndpoints: batteryEndpoints.length ? batteryEndpoints : [0] };
  const out = new Map<string, EntitySpec>();

  for (const v of node.values) {
    const rule = RULES.find((r) => r.match(v, ctx));
    const md = v.metadata ?? { type: "any" };
    // Valeurs sans règle : visibles en « diagnostic » si lisibles, masquées par défaut.
    const key = rule ? (typeof rule.key === "string" ? rule.key : rule.key(v, ctx)) : `zw:${valueKey(v)}`;
    if (out.has(key)) continue;
    if (!rule && (lc(v.property) === "targetvalue" || md.readable === false)) continue;
    const enabled = rule ? (typeof rule.enabled === "function" ? rule.enabled(ctx) : (rule.enabled ?? true)) : false;
    out.set(key, {
      key,
      label: rule?.label || frLabel(md.label || String(v.propertyName ?? v.property)),
      category: rule?.category ?? "diagnostic",
      enabled,
      writable: Boolean(md.writeable) || (rule?.category === "control" && key === "on"),
      type: md.type,
      unit: md.unit,
      min: md.min,
      max: md.max,
      states: frStates(md.states),
      // La prise se pilote sur targetValue mais se lit sur currentValue.
      ref: { protocol: "zwave", valueId: { commandClass: v.commandClass, endpoint: v.endpoint ?? 0, property: v.property, propertyKey: v.propertyKey } },
      value: v.value,
    });
  }
  const order: EntityCategory[] = ["primary", "control", "sensor", "diagnostic", "config"];
  return [...out.values()].sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
}

/** Où écrire pour piloter une entité (une prise se commande sur targetValue). */
export function writeTarget(spec: Pick<EntitySpec, "ref" | "key">): ValueId {
  const id = spec.ref.valueId;
  if (id.commandClass === 37 || id.commandClass === 38) {
    if (lc(id.property) === "currentvalue") return { ...id, property: "targetValue" };
  }
  return id;
}
