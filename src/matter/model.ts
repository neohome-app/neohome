import type { ActionSet, LightValue } from "../commands/types.js";
import type { DeviceKind } from "../devices.js";

/**
 * Un appareil Matter tel que matter-server le décrit : ses attributs sont rangés par chemin
 * « point/grappe/attribut » en numéros (« 1/6/0 » = marche/arrêt du point 1). Les structures
 * arrivent avec leurs champs numérotés (« 0 », « 1 »…), comme le faisait python-matter-server.
 */
export interface MatterNodeData {
  node_id: number;
  available: boolean;
  is_bridge?: boolean;
  date_commissioned?: string;
  last_interview?: string;
  attributes: Record<string, unknown>;
}

/** Grappes (clusters) Matter utiles à NeoHome. */
export const CL = {
  descriptor: 29,
  basic: 40,
  powerSource: 47,
  booleanState: 69,
  onOff: 6,
  level: 8,
  color: 768,
  cover: 258,
  thermostat: 513,
  illuminance: 1024,
  temperature: 1026,
  pressure: 1027,
  humidity: 1029,
  occupancy: 1030,
  co2: 1037,
  pm25: 1066,
  power: 144,
  energy: 145,
} as const;

/** Types d'appareil Matter (Descriptor → DeviceTypeList). */
const DT = {
  onOffLight: 0x0100,
  dimmableLight: 0x0101,
  colorTempLight: 0x010c,
  extendedColorLight: 0x010d,
  onOffPlug: 0x010a,
  dimmablePlug: 0x010b,
  mountedOnOff: 0x010f,
  mountedDimmer: 0x0110,
  cover: 0x0202,
  thermostat: 0x0301,
  contact: 0x0015,
  occupancy: 0x0107,
  lightSensor: 0x0106,
  temperature: 0x0302,
  humidity: 0x0307,
  pressure: 0x0305,
  leak: 0x0043,
  smoke: 0x0076,
  airQuality: 0x002c,
  aggregator: 0x000e,
  rootNode: 0x0016,
  powerSource: 0x0011,
  bridgedNode: 0x0013,
} as const;

const LIGHTS: number[] = [DT.onOffLight, DT.dimmableLight, DT.colorTempLight, DT.extendedColorLight];
const PLUGS: number[] = [DT.onOffPlug, DT.dimmablePlug];
const SWITCHES: number[] = [DT.mountedOnOff, DT.mountedDimmer];

const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "bigint" ? Number(v) : undefined);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** Champ d'une structure : numéroté (« 0 ») ou nommé, selon la version du serveur. */
function field(s: unknown, id: number, name: string): unknown {
  if (!s || typeof s !== "object") return undefined;
  const o = s as Record<string, unknown>;
  return o[String(id)] ?? o[name];
}

/** Vue pratique d'un nœud : ses points (endpoints) et les grappes de chacun. */
export class NodeView {
  readonly endpoints: number[];
  private readonly clusters = new Map<number, Set<number>>();

  constructor(readonly node: MatterNodeData) {
    for (const path of Object.keys(node.attributes)) {
      const [ep, cl] = path.split("/").map(Number) as [number, number];
      if (!Number.isInteger(ep) || !Number.isInteger(cl)) continue;
      let set = this.clusters.get(ep);
      if (!set) this.clusters.set(ep, (set = new Set()));
      set.add(cl);
    }
    this.endpoints = [...this.clusters.keys()].sort((a, b) => a - b);
  }

  attr(ep: number, cl: number, at: number): unknown {
    return this.node.attributes[`${ep}/${cl}/${at}`];
  }

  has(ep: number, cl: number): boolean {
    return this.clusters.get(ep)?.has(cl) ?? false;
  }

  /** Premier point fonctionnel (≥ 1) qui porte cette grappe. */
  find(cl: number): number | undefined {
    return this.endpoints.find((ep) => ep > 0 && this.has(ep, cl));
  }

  deviceTypes(ep: number): number[] {
    const list = this.attr(ep, CL.descriptor, 0);
    if (!Array.isArray(list)) return [];
    return list.map((e) => num(field(e, 0, "deviceType"))).filter((v): v is number => v !== undefined);
  }

  /** Tous les types d'appareil des points fonctionnels. */
  allDeviceTypes(): number[] {
    return this.endpoints.filter((ep) => ep > 0).flatMap((ep) => this.deviceTypes(ep));
  }

  /** Point qui porte l'un de ces types d'appareil. */
  findType(types: number[]): number | undefined {
    return this.endpoints.find((ep) => ep > 0 && this.deviceTypes(ep).some((t) => types.includes(t)));
  }

  basic(at: number): string | null {
    const v = this.attr(0, CL.basic, at);
    return typeof v === "string" && v.trim() ? v.trim() : null;
  }

  get vendor(): string | null {
    return this.basic(1);
  }
  get product(): string | null {
    return this.basic(3);
  }
  get label(): string | null {
    return this.basic(5);
  }
  /** Numéros du fabricant et du modèle (ceux que porte aussi le QR code). */
  get vendorId(): number | undefined {
    return num(this.attr(0, CL.basic, 2));
  }
  get productId(): number | undefined {
    return num(this.attr(0, CL.basic, 4));
  }
}

/** Ce qu'est probablement l'appareil, pour pré-remplir le type à l'ajout. */
export function suggestKind(v: NodeView): DeviceKind {
  const types = v.allDeviceTypes();
  const is = (list: number[]) => types.some((t) => list.includes(t));
  if (is([DT.cover])) return "cover";
  if (is([DT.thermostat])) return "thermostat";
  if (is(LIGHTS)) return "light";
  if (is(PLUGS)) return "plug";
  if (is(SWITCHES)) return "switch";
  if (is([DT.leak])) return "leak";
  if (is([DT.smoke])) return "smoke";
  if (is([DT.contact])) return "contact";
  if (is([DT.occupancy])) return "motion";
  if (is([DT.temperature, DT.humidity, DT.lightSensor, DT.pressure, DT.airQuality])) return "sensor";
  // Faute de type annoncé : d'après les grappes.
  if (v.find(CL.cover) !== undefined) return "cover";
  if (v.find(CL.thermostat) !== undefined) return "thermostat";
  if (v.find(CL.color) !== undefined || v.find(CL.level) !== undefined) return "light";
  if (v.find(CL.onOff) !== undefined) return v.find(CL.power) !== undefined ? "plug" : "switch";
  if (v.find(CL.occupancy) !== undefined) return "motion";
  if (v.find(CL.temperature) !== undefined || v.find(CL.humidity) !== undefined) return "sensor";
  return "other";
}

/** Titre lisible : « IKEA of Sweden KAJPLATS E27 », ou le nom donné dans l'appareil. */
export function nodeTitle(v: NodeView): string {
  const t = [v.vendor, v.product].filter(Boolean).join(" ");
  return t || v.label || `Appareil Matter ${v.node.node_id}`;
}

/** Couleur CIE x/y → #rrggbb (pour l'affichage). */
export function xyToHex(x: number, y: number): string {
  if (!(y > 0)) return "#ffffff";
  const X = x / y;
  const Z = (1 - x - y) / y;
  const r = X * 1.656492 - 0.354851 - Z * 0.255038;
  const g = -X * 0.707196 + 1.655397 + Z * 0.036152;
  const b = X * 0.051713 - 0.121364 + Z * 1.01153;
  const m = Math.max(r, g, b, 1e-6);
  const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(Math.max(0, c), 1 / 2.4) - 0.055);
  return "#" + [r, g, b].map((c) => Math.round(clamp(gamma(c / m), 0, 1) * 255).toString(16).padStart(2, "0")).join("");
}

/** #rrggbb → couleur CIE x/y (gamut large, comme les ampoules). */
export function hexToXy(hex: string): { x: number; y: number } {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error("Couleur invalide");
  const lin = (i: number) => {
    const c = parseInt(m[1]!.slice(i, i + 2), 16) / 255;
    return c > 0.04045 ? Math.pow((c + 0.055) / 1.055, 2.4) : c / 12.92;
  };
  const r = lin(0);
  const g = lin(2);
  const b = lin(4);
  const X = r * 0.664511 + g * 0.154324 + b * 0.162028;
  const Y = r * 0.283881 + g * 0.668433 + b * 0.047685;
  const Z = r * 0.000088 + g * 0.07231 + b * 0.986039;
  const s = X + Y + Z;
  if (s === 0) return { x: 0.3127, y: 0.329 };
  return { x: X / s, y: Y / s };
}

function hsToHex(h: number, s: number): string {
  const sat = clamp(s, 0, 100) / 100;
  const f = (n: number) => {
    const k = (n + h / 60) % 6;
    return 1 - sat * Math.max(0, Math.min(k, 4 - k, 1));
  };
  return "#" + [f(5), f(3), f(1)].map((c) => Math.round(c * 255).toString(16).padStart(2, "0")).join("");
}

/**
 * Lectures NeoHome d'un nœud Matter (mêmes clés que le Zigbee et le Z-Wave) : marche, luminosité,
 * blanc ou couleur, position de volet, mesures, pile, puissance.
 */
export function nodeReadings(v: NodeView): Record<string, number | boolean | string> {
  const out: Record<string, number | boolean | string> = {};
  const types = v.allDeviceTypes();

  const onEp = v.find(CL.onOff);
  if (onEp !== undefined) {
    const on = v.attr(onEp, CL.onOff, 0);
    if (typeof on === "boolean") out.on = on;
  }
  const lvEp = v.find(CL.level);
  if (lvEp !== undefined) {
    const lv = num(v.attr(lvEp, CL.level, 0));
    if (lv !== undefined) out.brightness = clamp(Math.round((lv / 254) * 100), 0, 100);
  }
  const colEp = v.find(CL.color);
  if (colEp !== undefined) {
    const mode = num(v.attr(colEp, CL.color, 8)); // 0 teinte/saturation · 1 x/y · 2 blanc
    const mired = num(v.attr(colEp, CL.color, 7));
    if (mode === 2 || (mode === undefined && mired)) {
      if (mired && mired > 0) {
        out.colorTemp = Math.round(1e6 / mired);
        out.lightMode = "white";
      }
    } else if (mode === 1) {
      const x = num(v.attr(colEp, CL.color, 3));
      const y = num(v.attr(colEp, CL.color, 4));
      if (x !== undefined && y !== undefined) {
        out.color = xyToHex(x / 65536, y / 65536);
        out.lightMode = "color";
      }
    } else if (mode === 0) {
      const h = num(v.attr(colEp, CL.color, 0));
      const s = num(v.attr(colEp, CL.color, 1));
      if (h !== undefined && s !== undefined) {
        out.color = hsToHex((h / 254) * 360, (s / 254) * 100);
        out.lightMode = "color";
      }
    }
  }

  const coverEp = v.find(CL.cover);
  if (coverEp !== undefined) {
    // Matter compte la fermeture : 0 = grand ouvert, 10 000 = fermé. NeoHome : 100 = ouvert.
    const p100 = num(v.attr(coverEp, CL.cover, 14));
    const p = p100 !== undefined ? p100 / 100 : num(v.attr(coverEp, CL.cover, 8));
    if (p !== undefined) out.position = clamp(Math.round(100 - p), 0, 100);
    const op = num(v.attr(coverEp, CL.cover, 10));
    if (op !== undefined) out.moving = (op & 3) === 1 ? "opening" : (op & 3) === 2 ? "closing" : "stopped";
  }

  const thEp = v.find(CL.thermostat);
  if (thEp !== undefined) {
    const t = num(v.attr(thEp, CL.thermostat, 0));
    if (t !== undefined) out.temperature = t / 100;
    const sp = num(v.attr(thEp, CL.thermostat, 18));
    if (sp !== undefined) out.setpoint = sp / 100;
  }

  const tEp = v.find(CL.temperature);
  if (tEp !== undefined) {
    const t = num(v.attr(tEp, CL.temperature, 0));
    if (t !== undefined) out.temperature = Math.round(t) / 100;
  }
  const hEp = v.find(CL.humidity);
  if (hEp !== undefined) {
    const h = num(v.attr(hEp, CL.humidity, 0));
    if (h !== undefined) out.humidity = Math.round(h / 10) / 10;
  }
  const lEp = v.find(CL.illuminance);
  if (lEp !== undefined) {
    const raw = num(v.attr(lEp, CL.illuminance, 0));
    // Valeur logarithmique : 10 000 × log10(lux) + 1 (0 = trop sombre pour mesurer).
    if (raw !== undefined) out.illuminance = raw <= 0 ? 0 : Math.round(Math.pow(10, (raw - 1) / 10000));
  }
  const pEp = v.find(CL.pressure);
  if (pEp !== undefined) {
    const p = num(v.attr(pEp, CL.pressure, 0)); // en kPa × 10, soit des hPa
    if (p !== undefined) out.pressure = p;
  }
  const oEp = v.find(CL.occupancy);
  if (oEp !== undefined) {
    const o = num(v.attr(oEp, CL.occupancy, 0));
    if (o !== undefined) out.occupancy = (o & 1) === 1;
  }
  const bEp = v.find(CL.booleanState);
  if (bEp !== undefined) {
    const s = v.attr(bEp, CL.booleanState, 0);
    if (typeof s === "boolean") {
      if (types.includes(DT.leak)) out.leak = s;
      else out.open = !s; // détecteur d'ouverture : vrai = contact fermé
    }
  }
  const co2Ep = v.find(CL.co2);
  if (co2Ep !== undefined) {
    const c = num(v.attr(co2Ep, CL.co2, 0));
    if (c !== undefined) out.co2 = Math.round(c);
  }
  const pmEp = v.find(CL.pm25);
  if (pmEp !== undefined) {
    const c = num(v.attr(pmEp, CL.pm25, 0));
    if (c !== undefined) out.pm25 = Math.round(c * 10) / 10;
  }
  const pwEp = v.find(CL.power);
  if (pwEp !== undefined) {
    const mw = num(v.attr(pwEp, CL.power, 8));
    if (mw !== undefined) out.powerW = Math.round(mw / 100) / 10;
  }
  const enEp = v.find(CL.energy);
  if (enEp !== undefined) {
    const mwh = num(field(v.attr(enEp, CL.energy, 1), 0, "energy"));
    if (mwh !== undefined) out.energyKWh = Math.round(mwh / 1000) / 1000;
  }
  // Pile : le point « source d'alimentation » qui annonce un pourcentage (en demi-points).
  for (const ep of v.endpoints) {
    if (!v.has(ep, CL.powerSource)) continue;
    const pct = num(v.attr(ep, CL.powerSource, 12));
    if (pct !== undefined) {
      out.battery = clamp(Math.round(pct / 2), 0, 100);
      break;
    }
  }
  return out;
}

/** Ce que NeoHome sait piloter sur ce nœud, et où (numéro de point). */
export interface MatterControls {
  onOff?: number;
  light?: { ep: number; level: boolean; colorEp?: number; mireds?: { min: number; max: number }; color: boolean };
  cover?: { ep: number; positionAware: boolean };
  thermostat?: { ep: number; min: number; max: number; modes: boolean };
}

export function nodeControls(v: NodeView): MatterControls {
  const c: MatterControls = {};
  const onEp = v.find(CL.onOff);
  if (onEp !== undefined) c.onOff = onEp;
  const kind = suggestKind(v);
  if (kind === "light" && onEp !== undefined) {
    const lvEp = v.find(CL.level);
    const colEp = v.find(CL.color);
    const light: NonNullable<MatterControls["light"]> = { ep: onEp, level: lvEp !== undefined, color: false };
    if (colEp !== undefined) {
      const caps = num(v.attr(colEp, CL.color, 16394)) ?? 0; // bit 0 teinte · bit 3 x/y · bit 4 blancs
      const min = num(v.attr(colEp, CL.color, 16395));
      const max = num(v.attr(colEp, CL.color, 16396));
      light.colorEp = colEp;
      if (caps & 0x10 || (caps === 0 && min && max)) light.mireds = { min: min && min > 0 ? min : 153, max: max && max > 0 ? max : 500 };
      // Une ampoule « blancs seulement » (type 0x010C) annonce souvent x/y sans savoir faire de couleur :
      // la couleur n'est proposée qu'aux lampes déclarées couleur (type 0x010D) ou sans type connu.
      const types = v.allDeviceTypes();
      const declaredColor = types.includes(DT.extendedColorLight);
      const whiteOnly = types.includes(DT.colorTempLight) || types.includes(DT.dimmableLight) || types.includes(DT.onOffLight);
      light.color = (caps & 0x09) !== 0 && (declaredColor || !whiteOnly);
    }
    c.light = light;
  }
  const coverEp = v.find(CL.cover);
  if (coverEp !== undefined) {
    const features = num(v.attr(coverEp, CL.cover, 65532)) ?? 0;
    c.cover = { ep: coverEp, positionAware: (features & 0x04) !== 0 }; // PositionAwareLift
  }
  const thEp = v.find(CL.thermostat);
  if (thEp !== undefined) {
    const min = num(v.attr(thEp, CL.thermostat, 21)) ?? num(v.attr(thEp, CL.thermostat, 3)) ?? 700;
    const max = num(v.attr(thEp, CL.thermostat, 22)) ?? num(v.attr(thEp, CL.thermostat, 4)) ?? 3000;
    c.thermostat = { ep: thEp, min: min / 100, max: max / 100, modes: v.attr(thEp, CL.thermostat, 28) !== undefined };
  }
  return c;
}

export function actionSet(c: MatterControls): ActionSet {
  const set: ActionSet = {};
  if (c.onOff !== undefined) set.power = true;
  if (c.light) {
    const m = c.light.mireds;
    set.light = { brightness: c.light.level, color: c.light.color, ...(m ? { kelvin: { min: Math.round(1e6 / m.max), max: Math.round(1e6 / m.min) } } : {}) };
  }
  if (c.cover) set.cover = { stop: true };
  if (c.thermostat) {
    set.setpoint = { min: c.thermostat.min, max: c.thermostat.max, step: 0.5 };
    if (c.thermostat.modes) set.modes = ["off", "heat"];
  }
  return set;
}

/** Un ordre Matter : une commande sur une grappe, ou l'écriture d'un attribut. */
export type MatterOp =
  | { type: "command"; ep: number; cluster: number; command: string; payload?: Record<string, unknown> }
  | { type: "write"; path: string; value: unknown };

const TRANSITION = 5; // dixièmes de seconde : un fondu court, plus doux qu'un saut
const OPTS = { optionsMask: 0, optionsOverride: 0 };

/** Réglage « light » NeoHome → commandes Matter, dans l'ordre. */
export function lightOps(c: MatterControls, value: LightValue, isOn?: boolean): MatterOp[] {
  const l = c.light;
  const ep = l?.ep ?? c.onOff;
  if (ep === undefined) throw new Error("Cet appareil ne s'allume pas");
  if (value.on === false) return [{ type: "command", ep, cluster: CL.onOff, command: "Off" }];
  const ops: MatterOp[] = [];
  if (typeof value.brightness === "number" && l?.level) {
    ops.push({ type: "command", ep, cluster: CL.level, command: "MoveToLevelWithOnOff", payload: { level: clamp(Math.round((value.brightness * 254) / 100), 1, 254), transitionTime: TRANSITION, ...OPTS } });
  } else if (isOn !== true || value.on === true) ops.push({ type: "command", ep, cluster: CL.onOff, command: "On" });
  if (typeof value.kelvin === "number" && l?.mireds && l.colorEp !== undefined) {
    const mireds = clamp(Math.round(1e6 / value.kelvin), l.mireds.min, l.mireds.max);
    ops.push({ type: "command", ep: l.colorEp, cluster: CL.color, command: "MoveToColorTemperature", payload: { colorTemperatureMireds: mireds, transitionTime: TRANSITION, ...OPTS } });
  } else if (typeof value.color === "string" && l?.color && l.colorEp !== undefined) {
    const { x, y } = hexToXy(value.color);
    ops.push({ type: "command", ep: l.colorEp, cluster: CL.color, command: "MoveToColor", payload: { colorX: Math.round(x * 65536), colorY: Math.round(y * 65536), transitionTime: TRANSITION, ...OPTS } });
  }
  return ops;
}

/** Ordre de volet → commande Matter (position si le volet la connaît, sinon ouvrir / fermer). */
export function coverOps(c: MatterControls, value: { position: number } | { stop: true }): MatterOp[] {
  const cv = c.cover;
  if (!cv) throw new Error("Ce n'est pas un volet");
  if ("stop" in value) return [{ type: "command", ep: cv.ep, cluster: CL.cover, command: "StopMotion" }];
  const p = clamp(Math.round(value.position), 0, 100);
  if (cv.positionAware) return [{ type: "command", ep: cv.ep, cluster: CL.cover, command: "GoToLiftPercentage", payload: { liftPercent100thsValue: (100 - p) * 100 } }];
  if (p === 100) return [{ type: "command", ep: cv.ep, cluster: CL.cover, command: "UpOrOpen" }];
  if (p === 0) return [{ type: "command", ep: cv.ep, cluster: CL.cover, command: "DownOrClose" }];
  throw new Error("Ce volet ne sait que s'ouvrir ou se fermer en entier");
}

/** Le code « MT:… » rangé dans un texte plus long (une adresse web), s'il y en a un. */
export function embeddedPairingCode(text: string): string | null {
  let t = text;
  try {
    t = decodeURIComponent(text);
  } catch {
    /* pas une adresse encodée : on cherche dans le texte tel quel */
  }
  // « MT: » doit commencer un mot : pas la fin de « GMT: ».
  for (const m of t.matchAll(/(?<![0-9A-Za-z])MT:([0-9A-Za-z.\-]{10,})/gi)) return `MT:${m[1]!.toUpperCase()}`;
  return null;
}

/**
 * Code d'appairage Matter : le texte du QR code (« MT:… ») ou le code à 11 ou 21 chiffres
 * imprimé dessous (tirets et espaces acceptés).
 */
export function normalizePairingCode(code: string): string {
  const t = code.trim();
  if (/^MT:[0-9A-Z.\-]{10,}$/i.test(t)) return t.toUpperCase();
  // Le QR code d'une boîte peut être une adresse web qui contient le code (IKEA : « …?r=LED2407G8%2CMT%3A… »).
  const inside = embeddedPairingCode(t);
  if (inside) return inside;
  const digits = t.replace(/[\s-]/g, "");
  if (/^\d{11}$/.test(digits) || /^\d{21}$/.test(digits)) return digits;
  throw new Error("Code Matter invalide : 11 chiffres (sous le QR code) ou le texte du QR code (MT:…).");
}

/** Clés de lecture qu'un nœud fournira (aperçu avant l'ajout). */
export function readingKeys(v: NodeView): string[] {
  const keys = new Set(Object.keys(nodeReadings(v)));
  if (v.find(CL.onOff) !== undefined) keys.add("on");
  if (v.find(CL.cover) !== undefined) keys.add("position");
  if (v.find(CL.temperature) !== undefined) keys.add("temperature");
  if (v.find(CL.humidity) !== undefined) keys.add("humidity");
  return [...keys];
}
