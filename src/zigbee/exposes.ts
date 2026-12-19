import type { DeviceKind } from "../devices.js";
import type { ActionSet, LightValue } from "../commands/types.js";

/**
 * Description d'une capacité d'un appareil, telle que Zigbee2MQTT la publie dans
 * `bridge/devices` (`definition.exposes`). Voir https://www.zigbee2mqtt.io/guide/usage/exposes.html
 */
export interface Expose {
  type: string; // numeric · binary · enum · text · switch · light · climate · lock · cover · composite · list…
  name?: string;
  label?: string;
  property?: string;
  /** Bits : 1 = publié dans l'état, 2 = réglable (/set), 4 = relisible (/get). */
  access?: number;
  unit?: string;
  value_min?: number;
  value_max?: number;
  value_step?: number;
  value_on?: unknown;
  value_off?: unknown;
  values?: string[];
  endpoint?: string;
  description?: string;
  features?: Expose[];
}

/** Un appareil de `bridge/devices`. */
export interface Z2mDevice {
  ieee_address: string;
  friendly_name: string;
  type: "Coordinator" | "Router" | "EndDevice" | string;
  network_address?: number;
  supported?: boolean;
  disabled?: boolean;
  interview_completed?: boolean;
  interviewing?: boolean;
  interview_state?: string;
  power_source?: string;
  model_id?: string;
  manufacturer?: string;
  definition?: { model?: string; vendor?: string; description?: string; exposes?: Expose[] } | null;
  /** Par point de terminaison : grappes Zigbee et comptes rendus réglés (Zigbee2MQTT 1.30 et plus). */
  endpoints?: Record<string, Z2mEndpoint>;
}

export interface Z2mEndpoint {
  clusters?: { input?: string[]; output?: string[] };
  configured_reportings?: Array<{ cluster: string; attribute: string | number; minimum_report_interval: number; maximum_report_interval: number; reportable_change: number | number[] }>;
}

export const ACCESS_STATE = 1;
export const ACCESS_SET = 2;

/** Aplatit les exposes (les « switch », « climate »… regroupent des caractéristiques). */
export function flattenExposes(exposes: Expose[] = []): Expose[] {
  const out: Expose[] = [];
  const walk = (list: Expose[]) => {
    for (const x of list) {
      if (x.property) out.push(x);
      if (x.features?.length && x.type !== "composite" && x.type !== "list") walk(x.features);
    }
  };
  walk(exposes);
  return out;
}

const n = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);

/** Propriétés Zigbee2MQTT numériques → lecture NeoHome (mêmes clés que le Z-Wave quand elles existent). */
const NUMERIC: Record<string, string> = {
  temperature: "temperature",
  local_temperature: "temperature",
  humidity: "humidity",
  battery: "battery",
  linkquality: "linkquality",
  power: "powerW",
  energy: "energyKWh",
  current: "currentA",
  pressure: "pressure",
  co2: "co2",
  occupied_heating_setpoint: "setpoint",
  current_heating_setpoint: "setpoint",
  pi_heating_demand: "valvePosition",
};

/** Propriétés binaires → lecture booléenne. `contact` vaut true quand c'est FERMÉ : on publie `open`. */
const BINARY: Record<string, { key: string; invert?: boolean }> = {
  contact: { key: "open", invert: true },
  occupancy: { key: "occupancy" },
  water_leak: { key: "leak" },
  smoke: { key: "smoke" },
  battery_low: { key: "batteryLow" },
};

/**
 * Volet roulant, store, porte motorisée : l'expose « cover » de Zigbee2MQTT. La position va de
 * 0 (fermé) à 100 (ouvert), comme dans NeoHome ; certains volets n'ont que OPEN / CLOSE / STOP.
 */
export interface CoverMap {
  position?: string;
  state?: { property: string; open: string; close: string; stop?: string };
  moving?: string;
}

export function coverFromExposes(exposes: Expose[] = []): CoverMap | undefined {
  const cover = exposes.find((x) => x.type === "cover");
  if (!cover) return undefined;
  const f = cover.features ?? [];
  const pos = f.find((x) => x.type === "numeric" && (x.name === "position" || x.property?.startsWith("position")));
  const st = f.find((x) => x.type === "enum" && (x.name === "state" || x.property?.startsWith("state")));
  const values = (st?.values ?? []).map((v) => String(v));
  const pick = (re: RegExp) => values.find((v) => re.test(v));
  const map: CoverMap = {};
  if (pos?.property) map.position = pos.property;
  if (st?.property) {
    const open = pick(/^open$/i) ?? "OPEN";
    const close = pick(/^close$/i) ?? "CLOSE";
    const stop = pick(/^stop$/i);
    map.state = { property: st.property, open, close, ...(stop ? { stop } : {}) };
  }
  const moving = flattenExposes(exposes).find((x) => x.property === "moving");
  if (moving) map.moving = "moving";
  return map.position || map.state ? map : undefined;
}

/**
 * Lumière : l'expose « light » de Zigbee2MQTT (ampoules TRÅDFRI, Hue, Lidl…). Luminosité de 0 à 254,
 * blanc en mireds (1 000 000 / kelvins), couleur en x/y ou teinte/saturation.
 */
export interface LightMap {
  brightness?: { property: string; max: number };
  colorTemp?: { property: string; min: number; max: number };
  color?: string;
}

export function lightFromExposes(exposes: Expose[] = []): LightMap | undefined {
  const light = exposes.find((x) => x.type === "light" && !x.endpoint) ?? exposes.find((x) => x.type === "light");
  if (!light) return undefined;
  const f = light.features ?? [];
  const settable = (x: Expose) => ((x.access ?? ACCESS_SET) & ACCESS_SET) !== 0;
  const map: LightMap = {};
  const b = f.find((x) => x.name === "brightness" && x.property && settable(x));
  if (b) map.brightness = { property: b.property!, max: b.value_max ?? 254 };
  const t = f.find((x) => x.name === "color_temp" && x.property && settable(x));
  if (t) map.colorTemp = { property: t.property!, min: t.value_min ?? 153, max: t.value_max ?? 500 };
  const c = f.find((x) => (x.name === "color_xy" || x.name === "color_hs") && x.property);
  if (c) map.color = c.property!;
  return map;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Couleur CIE x/y (luminosité pleine) → #rrggbb, pour l'affichage. */
export function xyToHex(x: number, y: number): string {
  if (!(y > 0)) return "#ffffff";
  const Y = 1;
  const X = (Y / y) * x;
  const Z = (Y / y) * (1 - x - y);
  const r = X * 1.656492 - Y * 0.354851 - Z * 0.255038;
  const g = -X * 0.707196 + Y * 1.655397 + Z * 0.036152;
  const b = X * 0.051713 - Y * 0.121364 + Z * 1.01153;
  const m = Math.max(r, g, b, 1e-6);
  const gamma = (v: number) => (v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(Math.max(0, v), 1 / 2.4) - 0.055);
  return "#" + [gamma(r / m), gamma(g / m), gamma(b / m)].map((v) => Math.round(clamp(v, 0, 1) * 255).toString(16).padStart(2, "0")).join("");
}

function hsToHex(h: number, s: number): string {
  const sat = clamp(s, 0, 100) / 100;
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 1 - sat * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return "#" + [f(5), f(3), f(1)].map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("");
}

/** Ordre « light » NeoHome → message Zigbee2MQTT. */
export function lightBody(state: ControlMap["state"], light: LightMap, value: LightValue): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (value.on === false) {
    if (state) body[state.property] = state.off;
    return body;
  }
  if (state) body[state.property] = state.on;
  if (typeof value.brightness === "number" && light.brightness) body[light.brightness.property] = clamp(Math.round((value.brightness * light.brightness.max) / 100), 1, light.brightness.max);
  if (typeof value.kelvin === "number" && light.colorTemp) body[light.colorTemp.property] = clamp(Math.round(1e6 / value.kelvin), light.colorTemp.min, light.colorTemp.max);
  else if (typeof value.color === "string" && light.color) body[light.color] = { hex: value.color };
  return body;
}

/** Appuis qu'un bouton sans fil annonce (« single », « double », « long »…) ; vide si l'appareil n'a pas de bouton. */
export function buttonActionsFromExposes(exposes: Expose[] = []): string[] {
  const action = flattenExposes(exposes).find((x) => x.property === "action" && x.type === "enum");
  return (action?.values ?? []).filter((v): v is string => typeof v === "string" && v.length > 0);
}

/** Clés de lecture qu'un appareil fournira, d'après ses exposes (aperçu avant l'ajout). */
export function readingKeysFromExposes(exposes: Expose[] = []): string[] {
  const keys = new Set<string>();
  if (coverFromExposes(exposes)) keys.add("position");
  for (const x of flattenExposes(exposes)) {
    const p = x.property!;
    if (NUMERIC[p]) keys.add(NUMERIC[p]);
    else if (p === "illuminance" || p === "illuminance_lux") keys.add("illuminance");
    else if (p === "state" && (x.type === "binary" || x.value_on !== undefined)) keys.add("on");
    else if (BINARY[p]) keys.add(BINARY[p].key);
  }
  return [...keys];
}

/** Convertit un état publié sur `<base>/<appareil>` en lectures NeoHome (appareils génériques). */
export function stateToReadings(payload: Record<string, unknown>, exposes: Expose[] = []): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  const flat = flattenExposes(exposes);
  for (const [prop, key] of Object.entries(NUMERIC)) {
    const v = n(payload[prop]);
    // Une consigne « occupied » prime sur « current » quand les deux existent.
    if (v !== undefined && !(key === "setpoint" && prop === "current_heating_setpoint" && n(payload.occupied_heating_setpoint) !== undefined)) out[key] = v;
  }
  const lux = n(payload.illuminance_lux) ?? n(payload.illuminance);
  if (lux !== undefined) out.illuminance = lux;

  if (payload.state !== undefined) {
    const st = flat.find((x) => x.property === "state");
    const on = st?.value_on ?? "ON";
    const off = st?.value_off ?? "OFF";
    if (payload.state === on) out.on = true;
    else if (payload.state === off) out.on = false;
  }
  for (const [prop, { key, invert }] of Object.entries(BINARY)) {
    const v = payload[prop];
    if (typeof v === "boolean") out[key] = invert ? !v : v;
  }
  const light = lightFromExposes(exposes);
  if (light) {
    const b = light.brightness ? n(payload[light.brightness.property]) : undefined;
    if (b !== undefined) out.brightness = clamp(Math.round((b / light.brightness!.max) * 100), 0, 100);
    const mired = light.colorTemp ? n(payload[light.colorTemp.property]) : undefined;
    const mode = typeof payload.color_mode === "string" ? payload.color_mode : null;
    const col = light.color && payload[light.color] && typeof payload[light.color] === "object" ? (payload[light.color] as Record<string, unknown>) : null;
    if (mired !== undefined && mired > 0 && mode !== "xy" && mode !== "hs") {
      out.colorTemp = Math.round(1e6 / mired);
      out.lightMode = "white";
    } else if (col && (mode === "xy" || mode === "hs" || mired === undefined)) {
      const x = n(col.x);
      const y = n(col.y);
      const h = n(col.hue);
      const sat = n(col.saturation);
      if (x !== undefined && y !== undefined) out.color = xyToHex(x, y);
      else if (h !== undefined && sat !== undefined) out.color = hsToHex(h, sat);
      if (out.color) out.lightMode = "color";
    }
  }
  const cover = coverFromExposes(exposes);
  if (cover) {
    const p = cover.position ? n(payload[cover.position]) : undefined;
    if (p !== undefined) out.position = Math.min(100, Math.max(0, Math.round(p)));
    else if (cover.state && payload[cover.state.property] === cover.state.open) out.position = 100;
    else if (cover.state && payload[cover.state.property] === cover.state.close) out.position = 0;
    const m = typeof payload.moving === "string" ? payload.moving.toUpperCase() : null;
    if (m === "UP") out.moving = "opening";
    else if (m === "DOWN") out.moving = "closing";
    else if (m === "STOP") out.moving = "stopped";
  }
  return out;
}

/** Ce qu'est probablement l'appareil, pour pré-remplir le type à l'ajout. */
export function suggestKind(d: Pick<Z2mDevice, "type" | "definition">): DeviceKind {
  const def = d.definition;
  if (!def) return d.type === "Router" ? "repeater" : "other";
  if (/zlinky/i.test(def.model ?? "")) return "meter";
  const top = def.exposes ?? [];
  const props = new Set(flattenExposes(top).map((x) => x.property));
  if (top.some((x) => x.type === "climate")) return "trv";
  if (top.some((x) => x.type === "cover")) return "cover";
  if (top.some((x) => x.type === "light")) return "light";
  if (top.some((x) => x.type === "switch")) return props.has("power") || props.has("energy") ? "plug" : "switch";
  if (props.has("water_leak")) return "leak";
  if (props.has("smoke")) return "smoke";
  if (props.has("contact")) return "contact";
  if (props.has("occupancy")) return "motion";
  if (props.has("temperature") || props.has("humidity")) return "sensor";
  return d.type === "Router" ? "repeater" : "other";
}

/** Propriétés réglables utiles au pilotage NeoHome (marche/arrêt, consigne, mode). */
export interface ControlMap {
  state?: { property: string; on: unknown; off: unknown };
  setpoint?: { property: string; min: number; max: number; step: number };
  systemMode?: { property: string; values: string[] };
  cover?: CoverMap;
  light?: LightMap;
}

export function controlsFromExposes(exposes: Expose[] = []): ControlMap {
  const flat = flattenExposes(exposes).filter((x) => ((x.access ?? 0) & ACCESS_SET) !== 0 && !x.endpoint);
  const c: ControlMap = {};
  const st = flat.find((x) => x.property === "state" && x.type === "binary");
  if (st) c.state = { property: "state", on: st.value_on ?? "ON", off: st.value_off ?? "OFF" };
  const sp = flat.find((x) => x.property === "occupied_heating_setpoint") ?? flat.find((x) => x.property === "current_heating_setpoint");
  if (sp) c.setpoint = { property: sp.property!, min: sp.value_min ?? 5, max: sp.value_max ?? 30, step: sp.value_step ?? 0.5 };
  const sm = flat.find((x) => x.property === "system_mode" && x.type === "enum");
  if (sm?.values?.length) c.systemMode = { property: "system_mode", values: sm.values };
  const cover = coverFromExposes(exposes);
  if (cover) c.cover = cover;
  const light = lightFromExposes(exposes);
  if (light) c.light = light;
  return c;
}

export function actionSetFromControls(c: ControlMap): ActionSet {
  const set: ActionSet = {};
  if (c.state) set.power = true;
  if (c.setpoint) set.setpoint = { min: c.setpoint.min, max: c.setpoint.max, step: c.setpoint.step };
  const modes = (c.systemMode?.values ?? []).filter((v): v is "off" | "heat" => v === "off" || v === "heat");
  if (modes.length) set.modes = modes;
  if (c.cover) set.cover = { stop: Boolean(c.cover.state?.stop) };
  if (c.light) {
    const t = c.light.colorTemp;
    set.light = { brightness: Boolean(c.light.brightness), color: Boolean(c.light.color), ...(t ? { kelvin: { min: Math.round(1e6 / t.max), max: Math.round(1e6 / t.min) } } : {}) };
  }
  return set;
}
